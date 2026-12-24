import { test } from 'node:test'
import assert from 'node:assert/strict'
import { categoryFor, classifyTopics, changeExclusions, exclusionFilter } from '../src/briefing-topics.js'
import { createBriefing } from '../src/briefing.js'

const channel = { id: 'UC' + 'a'.repeat(22), attempt: 1 }
const video = { id: 'a1234567890', channelId: channel.id, published: 1,
  parts: [{ start: 5, title: 'Rassegna', summary: 'Cambia la legge. Inizia il torneo. Si sciolgono i ghiacciai.' }] }
const groups = ['La Camera approva la riforma', 'Al via il torneo', 'Arretrano i ghiacciai'].map((title, i) => ({
  section: ['Politica', 'Cronaca', 'Ambiente'][i], title, summary: title, tags: [], keys: [video.id + '.0.' + i]
}))
const indices = [
  { category: 'Politica', section: 'Politica', topic: 'Italia', subjects: ['Riforma fiscale'] },
  { category: 'Sport', section: 'Cronaca', topic: 'Calcio', subjects: ['Campionato'] },
  { category: 'Scienza', section: 'Ambiente', topic: 'Glaciologia', subjects: ['Riscaldamento globale'] }
]

function fixture(options = {}) {
  let saved = { edited: true, revision: 1, channels: [channel], videos: [video], groups }
  return () => createBriefing({
    now: () => 10, account: () => ({}), load: () => structuredClone(saved),
    persist: (_, data) => { saved = structuredClone(data) }, uploads: assert.fail,
    group: assert.fail, analyze: assert.fail, classify: async () => indices, ...options
  })
}

test('small editions share political topics across sections without disclosing video or source IDs', async () => {
  const batch = ['Esteri', 'Politica', 'Politica estera', 'Economia', 'Politica'].map(section => ({ ...groups[0], section }))
  const result = await classifyTopics(batch, ['Energia'], async (_, { articles, known }) => {
    assert.equal(articles.length, 5)
    assert.equal(articles[0].section, 'Politica')
    assert.deepEqual(known, ['Energia'])
    assert.ok(!JSON.stringify(articles).includes(video.id))
    const topics = ['Gaza', 'Politica italiana', 'Ucraina – Russia', 'energia', 'Palestina/Israele']
    return { items: topics.map((topic, id) => ({ id, topic, subjects: ['Tema', 'Tema', 1, 'https://fake'] })).reverse() }
  })
  assert.deepEqual(result.map(r => r.topic), ['Israele/Palestina', 'Italia', 'Russia/Ucraina', 'Energia', 'Israele/Palestina'])
  assert.deepEqual(result[0].subjects, ['Tema'])
})

test('incomplete or ambiguous AI output leaves the affected articles eligible for a retry', async () => {
  const row = { topic: 'Italia', subjects: [], id: 0 }
  const index = await classifyTopics(groups, [], async () => ({ items: [row, row, { ...row, id: 1, topic: 'Cronaca' }] }))
  assert.deepEqual(index, [undefined, undefined, undefined])
  await assert.rejects(classifyTopics(groups, [], async () => ({})))
})

test('thematic exclusions are reversible across restarts and never remove a mixed video or leak its hidden notes', async () => {
  let calls = 0
  const open = fixture({ classify: async () => { calls++; return indices } })
  let feed = open()
  await feed.refresh()
  const view = feed.view()
  assert.deepEqual(view.exclusions, ['Sport', 'Clima', 'Sponsor', 'Pubblicità'])
  assert.equal(view.hiddenCount, 2)
  assert.deepEqual(view.stories.map(s => s.topic), ['Italia'])
  assert.equal(view.stories[0].parts[0].summary, 'Cambia la legge.')
  assert.equal(view.stories[0].index, undefined)
  assert.equal(view.videos.length, 1)
  assert.equal(view.channels.length, 1)
  feed.setExcluded('  Riforma   Fiscale ', true)
  assert.equal(feed.view().stories.length, 0)
  assert.equal(feed.view().hiddenCount, 3)
  feed = open()
  await feed.refresh()
  assert.equal(calls, 1)
  assert.equal(feed.view().hiddenCount, 3)
  for (const term of [...feed.view().exclusions]) feed.setExcluded(term, false)
  assert.deepEqual(open().view().exclusions, [])
  assert.equal(open().view().stories.length, 3)
  feed.setExcluded('italia', true)
  assert.deepEqual(feed.view().stories.map(s => s.topic), ['Calcio', 'Glaciologia'])
})

test('exclusion names are bounded and deduplicated independently of case, punctuation and diacritics', () => {
  const terms = ['Pubblicità', 'Israele/Palestina']
  for (const value of ['Pubblicita', 'Israele - Palestina']) assert.equal(changeExclusions(terms, value, true), terms)
  for (const value of [null, 1, '     ', '!!!', 'https://example.org', 'a'.repeat(49)]) {
    assert.throws(() => changeExclusions(terms, value, true), { status: 400 })
  }
  assert.throws(() => changeExclusions(terms, 'Lavoro', 'false'), { status: 400 })
  assert.deepEqual(changeExclusions(terms, 'PUBBLICITA', false), ['Israele/Palestina'])
})

test('filters cover ads, unedited news and canonical conflict names without substring matches', () => {
  const hidden = exclusionFilter(['Pubblicita', 'Sponsor', 'Ucraina/Russia', 'ONU', 'Clima'])
  for (const title of ['Il codice sconto', 'La sponsorizzazione', 'Il Consiglio ONU', 'Attacco a Kiev']) {
    assert.equal(hidden({ ...groups[0], title }), true)
  }
  assert.equal(hidden({ ...groups[0], title: 'Bonus e detrazioni' }), false)
  assert.equal(hidden({ ...groups[0], title: 'Il clima politico', index: indices[0] }), false)
})

test('changing preferences during grouping keeps the new edition and defers only hidden insights', async () => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const written = []
  const feed = createBriefing({
    load: () => ({ revision: 1, channels: [channel], videos: [video], groups: [] }),
    account: () => ({}), now: () => 10, uploads: assert.fail, persist: () => {},
    group: async () => { started.resolve(); return gate.promise },
    classify: async () => indices,
    writer: () => async article => { written.push(article.title); return [] }
  })
  const job = feed.refresh()
  await started.promise
  feed.setExcluded('Italia', true)
  gate.resolve(structuredClone(groups))
  await job
  assert.deepEqual(written, [])
  assert.equal(feed.view().hiddenCount, 3)
  feed.setExcluded('Sport', false)
  await feed.refresh()
  assert.deepEqual(written, [groups[1].title])
  assert.equal(feed.view().stories[0].topic, 'Calcio')
})

test('only missing subtopics are retried and valid topics can be reused', async () => {
  const calls = []
  const open = fixture({ classify: async (batch, known) => {
    calls.push([batch.length, known])
    return known.length ? [indices[1]] : [indices[0], undefined, indices[2]]
  } })
  await open().refresh()
  assert.deepEqual(calls, [[3, []], [1, ['Italia', 'Glaciologia']]])
  assert.equal(open().view().hiddenCount, 2)
})

test('indexed international topics become flat labels even with an inconsistent preliminary section', async () => {
  const batch = Array(4).fill(groups[0])
  const index = await classifyTopics(batch, [], async () => ({ items: [
    { id: 0, category: 'Politica', topic: 'ONU', subjects: [] },
    { id: 1, category: 'Mondo', topic: 'Italia', subjects: [] },
    { id: 2, category: 'tecnologia', topic: 'Robotica', subjects: [] },
    { id: 3, category: 'Altre notizie', topic: 'Gaza', subjects: [] }
  ] }))
  assert.deepEqual(index.map(row => row.category), ['ONU', 'Politica', 'Tecnologia', 'Israele/Palestina'])
})

test('unassigned passages get a cached category using only the remaining sentences and respect exclusions', async () => {
  const saved = { edited: true, channels: [channel], revision: 1, exclusions: [], videos: [structuredClone(video)],
    groups: [{ ...groups[0], index: indices[0] }] }
  let calls = 0
  const open = () => createBriefing({
    now: () => 10, account: () => ({}), load: () => saved, persist: () => {}, uploads: assert.fail,
    classify: async batch => {
      calls++
      assert.equal(batch.length, 1)
      assert.equal(batch[0].summary, 'Inizia il torneo. Si sciolgono i ghiacciai.')
      return [{ section: 'Altre notizie', category: 'Sport', topic: 'Calcio', subjects: ['Campionato'] }]
    }
  })
  const feed = open()
  await feed.refresh()
  assert.deepEqual(feed.view().stories.map(s => s.section), ['Politica', 'Sport'])
  await open().refresh()
  assert.equal(calls, 1)
  feed.setExcluded('Campionato', true)
  assert.deepEqual(feed.view().stories.map(s => s.section), ['Politica'])
  saved.groups.push({ ...groups[1], index: indices[1] })
  assert.equal(feed.view().stories.at(-1).parts[0].summary, 'Si sciolgono i ghiacciai.')
  assert.equal(feed.view().stories.at(-1).section, 'Società')
})

test('existing articles and those awaiting the model have immediate topic labels', () => {
  const abroad = (title, topic) => ({ title, section: 'Esteri', tags: [],
    index: topic && { section: 'Politica', category: 'Mondo', topic } })
  for (const [title, topic, label] of [
    ['Aiuti a Gaza', undefined, 'Israele/Palestina'],
    ['Colloqui a Kiev', undefined, 'Russia/Ucraina'],
    ['Israele e Stati Uniti attaccano l’Iran', undefined, 'Iran'],
    ['Guterres lascia le Nazioni Unite', undefined, 'ONU'],
    ['Conflitti spingono russi e ucraini in Armenia', 'Armenia', 'Asia'],
    ['La diplomazia riprende i colloqui', 'Gaza', 'Israele/Palestina'],
    ['La Camera vota gli aiuti per Kiev', 'Italia', 'Politica']
  ]) assert.equal(categoryFor(abroad(title, topic)), label)
  assert.ok(exclusionFilter(['Mondo'])(abroad('Guterres lascia le Nazioni Unite', 'ONU')))
})

test('AI News is content based, covers model releases, and avoids matching the Italian preposition', () => {
  const tech = title => ({ title, summary: title, tags: [], section: 'Tecnologia' })
  for (const title of ['Nuovi agenti IA', 'OpenAI, arriva GPT-6', 'Nuova versione di Claude', 'Kling genera video', 'DeepSeek apre il modello']) {
    assert.equal(categoryFor(tech(title)), 'AI News')
  }
  assert.equal(categoryFor(tech('Aggiornamento ai dispositivi mobili')), 'Tecnologia')
  assert.equal(categoryFor({ ...tech('Un modello più veloce'), index: {
    section: 'Tecnologia', category: 'Tecnologia', topic: 'Intelligenza artificiale'
  } }), 'AI News')
  assert.ok(exclusionFilter(['Intelligenza artificiale'])(tech('DeepSeek apre il modello')))
})

test('conflicts stay identifiable when indexed by economic impact or a broad region', () => {
  const index = { section: 'Politica', category: 'Economia', topic: 'Energia' }
  const title = 'Tensioni tra Stati Uniti, Israele e Iran spingono il greggio oltre 93 dollari'
  assert.equal(categoryFor({ section: 'Esteri', title, index }), 'Iran')
  assert.equal(categoryFor({ section: 'Esteri', title: 'Riaperti i valichi a Gaza',
    index: { ...index, category: 'Mondo', topic: 'Medio Oriente' } }), 'Israele/Palestina')
  assert.equal(categoryFor({ section: 'Esteri', title: 'La delegazione usa il veto' }), 'Mondo')
})

test('international tabs are stable and incidental AI references stay in the appropriate sector', () => {
  const indexed = (category, topic, title) => categoryFor({ section: 'Esteri', title, tags: [],
    index: { section: 'Politica', category, topic } })
  for (const topic of ['Afghanistan Pakistan', 'Pakistan / Afghanistan']) {
    assert.equal(indexed('Mondo', topic, 'Raid aerei al confine'), 'Afghanistan/Pakistan')
  }
  assert.equal(indexed('Mondo', 'Energia', 'Rincara il gas'), 'Economia')
  assert.equal(indexed('Mondo', 'Al Salam', 'Accordo sul cessate il fuoco'), 'Mondo')
  for (const [title, expected] of [['Anthropic cala al debutto nel Nasdaq 100', 'Economia'],
    ['Protesta contro l’IA a Londra', 'Società'], ['IA e truffe online', 'Società'],
    ['Dadaismo e AI slop', 'Cultura'], ['Agenti di OpenAI testano Hugging Face', 'AI News']]) {
    assert.equal(indexed('AI News', 'Intelligenza artificiale', title), expected)
  }
})

test('domestic ministry news stays in Politics with a descriptive index topic', () => {
  assert.equal(categoryFor({ section: 'Politica', title: 'Dimissioni al ministero della Cultura',
    index: { category: 'Politica', section: 'Politica', topic: 'Ministero della Cultura' } }), 'Politica')
})

test('an indexed technical AI release keeps its label even without a generic technology keyword', () => {
  assert.equal(categoryFor({ section: 'AI News', title: 'Kling 4.5 migliora la sincronizzazione labiale',
    index: { section: 'AI News', category: 'AI News', topic: 'Video' } }), 'AI News')
})
