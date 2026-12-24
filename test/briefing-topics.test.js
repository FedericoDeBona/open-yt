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
  { category: 'Scienza', section: 'Ambiente', topic: 'Glaciologia', subjects: ['Clima', 'Riscaldamento globale'] }
]

function fixture(options = {}) {
  let saved = { edited: true, revision: 1, channels: [channel], videos: [video], groups,
    exclusions: ['Sport', 'Clima', 'Sponsor', 'Pubblicità'] }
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
    assert.equal(articles[0].section, 'Esteri')
    assert.deepEqual(known, ['Energia'])
    assert.ok(!JSON.stringify(articles).includes(video.id))
    const topics = ['Gaza', 'Politica italiana', 'Ucraina – Russia', 'energia', 'Palestina/Israele']
    return { items: topics.map((topic, id) => ({ id, topic, category: 'Politica', subjects: ['Tema', 'Tema', 1, 'https://fake'] })).reverse() }
  })
  assert.deepEqual(result.map(r => r.topic), ['Gaza', 'Politica italiana', 'Ucraina – Russia', 'Energia', 'Palestina/Israele'])
  assert.deepEqual(result[0].subjects, ['Tema'])
})

test('incomplete or ambiguous AI output leaves the affected articles eligible for a retry', async () => {
  const row = { category: 'Politica', topic: 'Italia', subjects: [], id: 0 }
  const index = await classifyTopics(groups, [], async () => ({ items: [row, row, { ...row, id: 1, category: 'Unrecognized' }] }))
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
  for (const title of ['Pubblicità online', 'Lo sponsor', 'Il Consiglio ONU']) {
    assert.equal(hidden({ ...groups[0], title }), true)
  }
  assert.equal(hidden({ ...groups[0], title: 'Bonus e detrazioni' }), false)
  assert.equal(hidden({ ...groups[0], title: 'Attacco a Kiev' }), false)
  assert.equal(hidden({ ...groups[0], title: 'Attacco a Kiev', index: { ...indices[0], category: 'Russia/Ucraina' } }), true)
  assert.equal(hidden({ ...groups[0], title: 'Il codice sconto', index: { ...indices[0], subjects: ['Pubblicità'] } }), true)
  assert.equal(hidden({ ...groups[0], title: 'Il clima politico', index: indices[0] }), false)
})

test('changing preferences during grouping keeps the new edition and defers only hidden insights', async () => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const written = []
  const feed = createBriefing({
    load: () => ({ revision: 1, channels: [channel], videos: [video], groups: [], exclusions: ['Sport', 'Clima'] }),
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

test('only recognised model labels are used, without overriding them by a specific subject', async () => {
  const batch = Array(4).fill(groups[0])
  const index = await classifyTopics(batch, [], async () => ({ items: [
    { id: 0, category: 'Politica', topic: 'ONU', subjects: [] },
    { id: 1, category: 'Mondo', topic: 'Italia', subjects: [] },
    { id: 2, category: 'tecnologia', topic: 'Robotica', subjects: [] },
    { id: 3, category: 'Altre notizie', topic: 'Gaza', subjects: [] }
  ] }))
  assert.deepEqual(index.map(row => row?.category), ['Politica', 'Mondo', 'Tecnologia', undefined])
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
  assert.equal(feed.view().stories.at(-1).section, 'In classificazione')
})

test('uncategorised headlines keep the provisional label until a contextual index arrives', () => {
  for (const title of ['Aiuti a Gaza', 'Colloqui a Kiev', 'Guterres lascia le Nazioni Unite', 'Notizie su OpenAI']) {
    assert.equal(categoryFor({ title, section: 'Esteri' }), 'In classificazione')
    assert.equal(categoryFor({ title, section: 'Mondo' }), 'Mondo')
    assert.equal(categoryFor({ title, section: 'Tecnologia' }), 'Tecnologia')
  }
})

test('an unfamiliar product and a well-known brand can each have technical or financial coverage', () => {
  for (const title of ['Esce il modello ZYX-12', 'Anthropic cala al debutto nel Nasdaq 100', 'Nuovi agenti IA', 'Dadaismo e AI slop']) {
    for (const category of ['Economia', 'AI News', 'Società', 'Cultura']) {
      const article = { title, section: 'Tecnologia', index: { section: 'Tecnologia', category, topic: 'Imprese' } }
      assert.equal(categoryFor(article), category)
    }
  }
})

test('the category can change when the same place is mentioned and an unrelated stale index is ignored', () => {
  const title = 'Tensioni tra Stati Uniti, Israele e Iran spingono il greggio oltre 93 dollari'
  const index = { section: 'Economia', category: 'Iran', topic: 'Energia' }
  assert.equal(categoryFor({ section: 'Economia', title, index }), 'Iran')
  assert.equal(categoryFor({ section: 'Economia', title, index: { ...index, category: 'Economia' } }), 'Economia')
  assert.equal(categoryFor({ section: 'Scienza', title, index }), 'Scienza')
})

test('new feeds have no default exclusions and arbitrary semantic subjects use identical matching', async () => {
  const feed = createBriefing({ load: () => undefined, persist: () => {} })
  assert.deepEqual(feed.view().exclusions, [])
  const article = { ...groups[0], index: { ...indices[0], subjects: ['Caffè', 'Reti/Trasporti'] } }
  assert.ok(exclusionFilter(['caffe'])(article))
  assert.ok(exclusionFilter(['Trasporti/Reti'])(article))
  assert.ok(!exclusionFilter(['Rete'])(article))
})

test('domestic ministry news stays in Politics with a descriptive index topic', () => {
  assert.equal(categoryFor({ section: 'Politica', title: 'Dimissioni al ministero della Cultura',
    index: { category: 'Politica', section: 'Politica', topic: 'Ministero della Cultura' } }), 'Politica')
})

test('an indexed technical AI release keeps its label even without a generic technology keyword', () => {
  assert.equal(categoryFor({ section: 'AI News', title: 'Kling 4.5 migliora la sincronizzazione labiale',
    index: { section: 'AI News', category: 'AI News', topic: 'Video' } }), 'AI News')
})

test('automatic index retries retain the visible edition and resume after provider cooldown without an upload', async () => {
  let time = 10, calls = 0
  const open = fixture({ now: () => time, classify: async () => {
    if (!calls++) throw Object.assign(new Error('busy'), { status: 429 })
    return indices
  } })
  const feed = open()
  await feed.refresh()
  assert.equal(feed.view().stories.length, 3)
  await feed.refresh()
  assert.equal(calls, 1)
  time += 60_000
  await feed.refresh()
  assert.equal(calls, 2)
  assert.deepEqual(feed.view().stories.map(s => s.title), [groups[0].title])
})

test('truncated classification is retried in smaller batches without losing articles', async () => {
  const batches = []
  const feed = fixture({ classify: async articles => {
    batches.push(articles.length)
    if (articles.length > 1) throw Object.assign(new Error(), { code: 'model_error' })
    return articles.map(a => indices[groups.findIndex(g => a.title === g.title)])
  } })()
  await feed.refresh()
  assert.deepEqual(batches, [3, 2, 1, 1, 1])
  assert.equal(feed.view().hiddenCount, 2)
})
