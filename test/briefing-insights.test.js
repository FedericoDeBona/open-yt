import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange, proofread, proofVersion } from '../src/briefing-proofread.js'
import { insightWriter } from '../src/briefing-insights.js'
import { createBriefing } from '../src/briefing.js'

const id = 'a1234567890'
const channelId = 'UC' + 'a'.repeat(22)
const summary = 'Il porto di Genova ha riaperto.'
const detail = 'I tecnici hanno sostituito le paratoie della diga.'
const source = { start: 5, title: 'Porto', summary }
const video = { id, channelId, published: 1, duration: 150, parts: [source, { ...source, start: 70, summary: 'Altro tema.' }] }
const article = { title: 'Riapre il porto', section: 'Cronaca', tags: ['Genova'], summary, keys: [id + '.0.0'] }
const insight = { title: 'Come si è intervenuti?', text: detail }
const row = { ...insight, proof: 'hanno sostituito le paratoie della diga' }
const lead = { title: article.title, summary }
const reviewed = (...ids) => ({ title: true, summary: true, esiti: ids.map(id => ({ id, approva: true })) })
const track = { cues: [{ start: 10, text: detail }, { start: 85, text: 'Notizia diversa.' }] }

test('AI disclosures use the matching chapter, require a real excerpt and retain only reviewed answers', async () => {
  let reads = 0
  const get = async () => { reads++; return track }
  const writer = insightWriter([video], { get }, async (_, data) => {
    if (!data.materials) return lead
    assert.deepEqual(data.materials, [summary, detail])
    if (data.proposte) {
      assert.deepEqual(data.proposte.map(p => p.title), [insight.title, 'Quando sono iniziati i lavori?'])
      return reviewed(0, 55)
    }
    return { insights: [
      { ...row, proof: 'Un frammento che non esiste nel testo' },
      { ...row, text: summary },
      { ...row, title: 'https://fake/link?' },
      row, row, { ...row, title: 'Quando sono iniziati i lavori?', text: 'I lavori sono iniziati a novembre.' }
    ] }
  })
  assert.deepEqual(await writer(article), { ...lead, insights: [insight] })
  assert.deepEqual(await writer(article), { ...lead, insights: [insight] })
  assert.equal(reads, 1)
  await assert.rejects(writer({ ...article, keys: ['unknown'] }), /Missing passage/)
})

test('verified excerpts can supply a detail when captions are incomplete, without exposing URLs', async () => {
  const part = { ...source, check: { verdict: 'confirmed', claim: summary, evidence: [{ quote: detail, url: 'https://example.org' }] } }
  let calls = 0
  const writer = insightWriter([{ ...video, parts: [part] }], { get: async () => ({ ...track, captionsUntil: 100 }) }, async (_, data) => {
    if (!data.materials) return lead
    if (data.proposte) return reviewed(0)
    assert.deepEqual(data.materials, calls ? [detail] : [summary, detail])
    return { insights: ++calls === 1 ? [] : [row] }
  })
  assert.deepEqual(await writer(article), { ...lead, insights: [insight] })
  assert.equal(calls, 2)
})

test('insufficient and refuted material does not produce invented disclosures', async () => {
  const writer = insightWriter([video], { get: async () => track }, async (_, data) => !data.materials ? lead : data.proposte ? reviewed() : { insights: [row] })
  assert.deepEqual(await writer(article), { ...lead, insights: [] })
  const part = { ...source, check: { claim: summary, verdict: 'false' } }
  const disputed = insightWriter([{ ...video, parts: [part] }], null, assert.fail)
  assert.deepEqual(await disputed(article), { ...lead, insights: [] })
})

function savedFeed(writer) {
  let saved = { edited: true, revision: 1, channels: [{ id: channelId, attempt: 1 }], videos: [video], groups: [article] }
  return () => createBriefing({ writer, now: () => 10, account: () => ({}), load: () => structuredClone(saved),
    persist: (_, data) => { saved = structuredClone(data) }, uploads: async () => [video], analyze: assert.fail, group: assert.fail })
}

test('existing stories stay readable during enrichment and reuse the result after a restart', async () => {
  let calls = 0
  const gate = Promise.withResolvers()
  const open = savedFeed(() => async () => { calls++; return gate.promise })
  const feed = open()
  const update = feed.refresh()
  assert.equal(feed.view().stories[0].summary, summary)
  assert.deepEqual(feed.view().stories[0].insights, [])
  gate.resolve([insight])
  await update
  const restored = open()
  await restored.refresh(true)
  assert.deepEqual(restored.view().stories[0].insights, [insight])
  assert.equal(calls, 1)
})

test('an unsuccessful model call can retry, and removing the source discards a pending result', async () => {
  let attempts = 0
  const gate = Promise.withResolvers()
  const start = Promise.withResolvers()
  const open = savedFeed(() => async () => {
    if (!attempts++) throw new Error('Temporary error')
    start.resolve()
    return gate.promise
  })
  const feed = open()
  await feed.refresh()
  assert.equal(feed.view().stories[0].title, article.title)
  const retry = feed.refresh(true)
  await start.promise
  feed.remove(channelId)
  gate.resolve([insight])
  await retry
  assert.deepEqual(open().view().stories, [])
})

test('caption evidence cannot cross the previous topic, a close new timestamp or a chapter boundary', async () => {
  const part = { ...source, start: 5, chapter: { start: 7, end: 15 } }
  const short = { ...video, parts: [part, { start: 13, summary: 'Altro tema.' }] }
  const cues = [4, 6, 8, 13, 16].map(start => ({ start, text: start === 8 ? detail : 'Dettaglio di un’altra notizia.' }))
  for (const recording of [short, { ...short, parts: [part] }]) {
    const writer = insightWriter([recording], { get: () => ({ cues: cues.filter(c => recording === short || c.start !== 13) }) },
      async (_, data) => {
        if (!data.materials) return lead
        assert.deepEqual(data.materials, [summary, detail])
        return data.proposte ? reviewed(0) : { insights: [row] }
      })
    assert.deepEqual((await writer(article)).insights, [insight])
  }
})

test('the opening and previous answers must leave a specific detail in the quoted source', async () => {
  const other = { ...row, title: 'Che cosa è cambiato?', text: 'Sono state sostituite le paratoie della diga.' }
  const repeated = { title: 'Che cosa ha riaperto?', text: 'Il porto di Genova avrebbe riaperto.', proof: summary }
  const writer = insightWriter([video], { get: () => track }, async (_, data) => {
    if (!data.materials) return lead
    if (data.proposte) return reviewed(0, 1, 2)
    return { insights: [repeated, row, other] }
  })
  assert.deepEqual((await writer(article)).insights, [insight])
})

test('omitted quantities survive a rejected section and new numbers cannot enter the headline', async () => {
  const original = { ...article, summary: 'Il porto riapre dopo 12 giorni di lavori.' }
  const writer = insightWriter([video], { get: () => track }, async (_, data) => {
    if (!data.materials) return { title: 'Il porto riapre dopo 18 giorni', summary }
    if (data.proposte) return { title: true, summary: true, esiti: [] }
    return { insights: [row] }
  })
  assert.deepEqual(await writer(original), { title: article.title, summary: original.summary, insights: [] })
})

test('feature editing protects the scope, headline and quantities and never regenerates the source passages', async () => {
  const feature = { ...article, summary: 'Gli appunti descrivono 2 fasi.', chapters: [{ title: 'Prima fase', keys: article.keys }] }
  const write = (summary, approva) => insightWriter([video], { get: assert.fail }, async (_, data) =>
    data.originale ? { approva } : { summary })(feature)
  assert.equal((await write('Ci sono 3 fasi.', true)).summary, feature.summary)
  assert.equal((await write('Ci sono 2 fasi.', false)).summary, feature.summary)
  assert.deepEqual(await write('Ci sono 2 fasi.', true), { title: article.title, summary: 'Ci sono 2 fasi.', insights: [] })
})

test('an editorial copy expires when a verdict changes and cannot renew the underlying story', async () => {
  let saved = { edited: true, revision: 1, channels: [{ id: channelId, attempt: 1 }], videos: [structuredClone(video)],
    groups: [{ ...article, cachedAt: 1, published: 1, insights: [insight] }] }
  const open = () => createBriefing({ writer: () => async () => ({ title: 'Il porto riapre', summary: 'Ora entrano le navi.', insights: [] }),
    now: () => 10, account: () => ({}), load: () => structuredClone(saved), persist: (_, data) => { saved = structuredClone(data) } })
  const feed = open()
  await feed.refresh()
  assert.equal(feed.view().stories[0].summary, 'Ora entrano le navi.')
  assert.equal(saved.groups[0].cachedAt, 1)
  assert.equal(saved.groups[0].title, article.title)
  saved.videos[0].parts[0].check = { verdict: 'false', claim: summary }
  assert.equal(open().view().stories[0].summary, article.summary)
})

test('only remove a duplicate after a second review of an earlier quote from the same story', async () => {
  const fact = { title: 'Che cosa è successo a Genova?', text: 'Il porto è di nuovo aperto.' }
  const dated = { ...insight, text: 'I lavori sono durati 12 giorni.' }
  const first = { ...article, reading: { ...lead, organized: true, insights: [fact, dated, insight] } }
  const second = { ...article, reading: { ...lead, insights: [insight] } }
  const rounds = []
  const generate = async (_, data) => {
    if (data.testi) return { modifiche: [] }
    if (data.righe) {
      rounds.push(data.righe.map(q => q.id))
      if (rounds.length === 1) {
        assert.deepEqual(data.righe[0], { id: 2, domanda: fact.title, testo: [lead.title, summary] })
        assert.deepEqual(data.righe.at(-1).testo, [lead.title, summary])
      }
      return { esiti: [
        { id: '2', prova: 'ha riaperto' }, { id: 3, prova: summary }, { id: 4, prova: summary }, { id: 7, prova: detail }
      ] }
    }
    assert.deepEqual(data.candidati.map(item => item.id), [2, 4])
    assert.equal(data.candidati[1].testo.includes(fact.text), false)
    return { esiti: [{ id: '2', ripetuta: true }, { id: 4, ripetuta: false }] }
  }
  for await (const apply of proofread([first, second], new Map(), generate)) apply()
  assert.deepEqual(rounds, [[2, 7], [3], [4]])
  assert.deepEqual(first.reading.insights, [dated, insight])
  assert.deepEqual(second.reading.insights, [insight])
})

test('collapse adjacent copies of the opening without touching source text, later corrections or a date in a question', async () => {
  const passage = summary + ' ' + detail
  const correction = 'Il costo è stato di 30 milioni.'
  const original = [passage, passage, correction].join(' ')
  const dated = { title: 'Cosa è avvenuto nel 2024?', text: summary }
  const story = { ...article, summary: original, reading: { ...lead, summary: original, insights: [dated] } }
  const generate = async (_, data) => {
    if (data.testi) return { modifiche: [] }
    assert.deepEqual(data.righe[0].testo, [lead.title, summary, detail, correction])
    return { esiti: [{ id: 2, prova: summary }] }
  }
  for await (const apply of proofread([story], new Map(), generate)) apply()
  assert.equal(story.reading.summary, passage + ' ' + correction)
  assert.deepEqual(story.reading.insights, [dated])
  assert.equal(story.summary, original)
})

test('a short answer embedded in a longer sentence needs confirmation against the actual wording', async () => {
  const opening = 'Le operazioni sono durate circa due ore senza ritardi.'
  const duration = { title: 'Quanto sono durate le operazioni?', text: 'Circa due ore.' }
  const story = { ...article, reading: { ...lead, summary: opening, insights: [duration] } }
  const generate = async (_, data) => {
    if (data.testi) return { modifiche: [] }
    if (data.righe) return { esiti: [{ id: 2, prova: 'Due ore di operazioni.' }] }
    assert.equal(data.candidati[0].estratto, opening)
    return { esiti: [{ id: 2, ripetuta: true }] }
  }
  for await (const apply of proofread([story], new Map(), generate)) apply()
  assert.deepEqual(story.reading.insights, [])
})

test('do not discard an answer based on pre-edit wording or conflicting votes', async () => {
  const other = { title: 'Chi è intervenuto?', text: 'I tecnici del porto.' }
  const story = { ...article, reading: { ...lead, organized: true, insights: [insight, other] } }
  const generate = async (_, data) => {
    if (data.testi) return { modifiche: [{ id: 1, testo: 'I traghetti possono attraccare.' }] }
    if (data.modifiche) return { approvate: [1] }
    if (data.righe) return { esiti: [{ id: 2, prova: summary }, { id: 3, prova: 'I tecnici' }] }
    assert.deepEqual(data.candidati.map(c => c.id), [3])
    return { esiti: [{ id: 3, ripetuta: true }, { id: 3, ripetuta: false }] }
  }
  for await (const apply of proofread([story], new Map(), generate)) apply()
  assert.deepEqual(story.reading.insights, [insight, other])
})

test('chapter editing is scoped to the article, retains figures and requires approval before publishing', async () => {
  const key = article.keys[0]
  const chapter = { ...article, chapters: [{ title: 'Porto', keys: [key] }], reading: { ...lead, insights: [] } }
  const notes = new Map([[key, { source: id, text: detail, part: { summary: detail + ' Altro.' } }]])
  const generate = async (_, data) => {
    if (data.testi) {
      assert.equal(data.testi[2].testo, detail)
      return { elimina: [], modifiche: [
        { id: 0, testo: 'Si riapre' }, { id: 1, testo: 'Sono passati 30 giorni.' }, { id: '2', testo: 'Sostituite le paratoie della diga.' }
      ] }
    }
    assert.deepEqual(data.modifiche.map(m => m.id), [0, 2])
    return { approvate: [2] }
  }
  for await (const apply of proofread([chapter], notes, generate)) apply()
  assert.deepEqual(chapter.reading, { ...lead, insights: [], proofread: proofVersion, passages: { [key]: 'Sostituite le paratoie della diga.' } })
  assert.equal(notes.get(key).text, detail)
})

test('combine related fragments only after review, restoring the scope of a narrowed article', async () => {
  const opening = { title: 'Riapre un molo', summary: 'Passano i traghetti.' }
  const dated = { title: 'Quanto tempo è servito?', text: 'I lavori hanno richiesto 14 giorni.' }
  const side = { title: 'Chi era in studio?', text: 'Un ospite.' }
  const story = { ...article, reading: { ...opening, insights: [insight, dated, side] } }
  const combined = { title: insight.title, text: detail + ' ' + dated.text }
  const verdict = { ripristina: true, approvate: [0], scartiConfermati: [2] }
  const ask = (data, review = verdict) => arrange(story, async (_, input) =>
    input.proposta ? review : { sezioni: [{ ids: [0, 1], ...data }], scarti: [{ id: 2, motivo: 'Fuori tema' }] })
  const copy = await ask(combined)
  assert.deepEqual(copy, { ...lead, insights: [combined], organized: true })
  assert.deepEqual((await ask(insight)).insights, [insight, dated])
  assert.deepEqual((await ask({ ...combined, ids: [0, 0] })).insights, story.reading.insights)
  assert.deepEqual((await ask(combined, { ...verdict, approvate: [], scartiConfermati: [] })).insights, story.reading.insights)
  assert.equal(story.reading.title, opening.title)
})

test('organization is a restart point and a stale result cannot replace a new reading', async () => {
  const old = { ...lead, insights: [insight, insight] }
  const story = { ...article, reading: old }
  const generator = async (_, data) => data.proposta ? { approvate: [0], scartiConfermati: [] } :
    { sezioni: [{ ...insight, ids: [0, 1] }], scarti: [] }
  const take = () => proofread([story], new Map(), generator).next()
  const first = await take()
  story.reading = { ...old }
  first.value()
  assert.equal(story.reading.organized, undefined)
  const second = await take()
  second.value()
  assert.equal(story.reading.organized, true)
  assert.equal(story.reading.proofread, false)
  assert.deepEqual(story.reading.insights, [insight])
})

test('after changing the lead, remove literal sentences while retaining added details', async () => {
  const extra = { ...insight, text: detail + ' Seguono lavori in banchina.' }
  const short = { title: 'Che cosa si è sostituito?', text: 'Le paratoie.' }
  const story = { ...article, reading: { ...lead, organized: true, insights: [insight, extra, short] } }
  const generate = async (_, data) => data.testi ? { modifiche: [{ id: 1, testo: summary + ' ' + detail }] } :
    data.righe || data.candidati ? { esiti: [] } : { approvate: [1] }
  for await (const apply of proofread([story], new Map(), generate)) apply()
  assert.deepEqual(story.reading.insights, [extra, short])
})
