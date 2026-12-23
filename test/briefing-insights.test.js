import { test } from 'node:test'
import assert from 'node:assert/strict'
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
const track = { cues: [{ start: 10, text: detail }, { start: 85, text: 'Notizia diversa.' }] }

test('AI disclosures use the matching chapter, require a real excerpt and retain only reviewed answers', async () => {
  let reads = 0
  const get = async () => { reads++; return track }
  const writer = insightWriter([video], { get }, async (_, data) => {
    assert.deepEqual(data.materials, [summary, detail])
    if (data.proposte) {
      assert.deepEqual(data.proposte.map(p => p.title), [insight.title, 'Quando sono iniziati i lavori?'])
      return { approved: [0, 55] }
    }
    return { insights: [
      { ...row, proof: 'Un frammento che non esiste nel testo' },
      { ...row, text: summary },
      { ...row, title: 'https://fake/link?' },
      row, row, { ...row, title: 'Quando sono iniziati i lavori?', text: 'I lavori sono iniziati a novembre.' }
    ] }
  })
  assert.deepEqual(await writer(article), [insight])
  assert.deepEqual(await writer(article), [insight])
  assert.equal(reads, 1)
  await assert.rejects(writer({ ...article, keys: ['unknown'] }), /Missing passage/)
})

test('verified excerpts can supply a detail when captions are incomplete, without exposing URLs', async () => {
  const part = { ...source, check: { verdict: 'confirmed', claim: summary, evidence: [{ quote: detail, url: 'https://example.org' }] } }
  let calls = 0
  const writer = insightWriter([{ ...video, parts: [part] }], { get: async () => ({ ...track, captionsUntil: 100 }) }, async (_, data) => {
    assert.deepEqual(data.materials, [summary, detail])
    if (data.proposte) return { approved: [0] }
    return { insights: ++calls === 1 ? [] : [row] }
  })
  assert.deepEqual(await writer(article), [insight])
  assert.equal(calls, 2)
})

test('insufficient and refuted material does not produce invented disclosures', async () => {
  const writer = insightWriter([video], { get: async () => track }, async (_, data) => data.proposte ? { approved: [] } : { insights: [row] })
  assert.deepEqual(await writer(article), [])
  const part = { ...source, check: { claim: summary, verdict: 'false' } }
  const disputed = insightWriter([{ ...video, parts: [part] }], null, assert.fail)
  assert.deepEqual(await disputed(article), [])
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
