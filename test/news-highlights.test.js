import test from 'node:test'
import assert from 'node:assert/strict'
import { chapters, modelHighlights, selectClips } from '../src/news-highlights.js'
import { makeEdition } from '../src/news.js'
import { sameEvent } from '../src/news-feed.js'
import { newsFilter } from '../public/news.js'

const text = 'Thanks to our sponsor AdBot.\n00:00 Intro\n1:05 Aurora 3\n02:00 AdBot\n02:50 Nebula\n02:50 duplicate\n01:30 old\n12:00 end'
const video = { id: 'm0delDEMO12', title: 'AI news', duration: 600, author: 'AI Search' }
const prefs = { international: true, interests: 'IA e nuovi modelli, AI Search', exclude: 'Sport, gossip' }
const quote = 'Aurora can now turn text into music'
const sources = [{ url: 'https://blog.google/news/aurora', title: 'Aurora 3', text: quote }]
const demo = 'Listen to this new track'
const cues = [[0, 'Intro'], [75, demo], [100, demo], [130, 'Look at this new sponsor'], [185, 'Look at the generated avatar']]
const data = { text, chapters: chapters(text, video.duration), duration: video.duration, sources, cues }
const row = { model: 'Aurora 3', novelty: 'Crea brani da un testo.', start: 75, end: 100, source: 0, quote, demo }
const chapter = { ...row, start: 65, demo: '' }
const other = { model: 'Nebula', start: 185, end: 211, demo: cues.at(-1)[1], novelty: 'Genera un avatar.' }
const clips = (...rows) => selectClips(rows, data, prefs, [])

test('One recap retains distinct models, prioritizes actual demos and stops before ads', () => {
  assert.deepEqual(data.chapters.map(c => c[0]), [0, 65, 120, 170])
  const list = clips({ ...row, start: 100, end: 150 }, row, other)
  assert.deepEqual(list.map(c => [c.model, c.start, c.end, c.demo]), [['Aurora 3', 100, 120, true], ['Nebula', 185, 211, true]])
  assert.equal(list[0].source.quote, quote)
  assert.equal(list[1].source, undefined)
  assert.equal(clips(row, row).length, 1)
  assert.deepEqual(clips(chapter, other).map(c => [c.start, c.end, c.demo]), [[185, 211, true], [65, 100, false]])
})

test('Rejects guessed times, wrong models, ungrounded chapters, promotions and excluded topics', () => {
  for (const change of [{ start: 0 }, { start: 73 }, { start: 130 }, { start: 120 }, { start: 595 },
    { demo: 'not said in the video' }, { model: 'Unrelated' }, { novelty: 'Calcio' }, { end: 77 }]) {
    assert.deepEqual(clips({ ...row, ...change }), [])
  }
  assert.deepEqual(clips({ ...chapter, source: -1 }, { ...chapter, quote: 'fake unsupported quote from a page' }), [])
  assert.deepEqual(selectClips([row], { ...data, cues: [...cues, [80, 'Sponsor']] }, prefs, []), [])
  assert.deepEqual(selectClips([row], data, prefs, [{ action: 'hide', topic: 'Aurora' }]), [])
})

test('A complete weekly recap can be the sole news item, with chapters when captions are missing', async () => {
  const calls = []
  const edition = await makeEdition({
    settings: prefs, feed: async () => ({}), index: async () => async () => [],
    search: async (...args) => { calls.push(args); return args[2] ? [video] : [] },
    account: { transcript: async () => { throw Error('unavailable') } },
    describe: async () => ({ text, links: [] }), documents: async () => sources,
    ai: { generate: async (_, input) => input.items ? { keep: [0] } : input.chapters ? { clips: [chapter] } : {} }
  })
  assert.ok(calls.some(([q, en, weekly]) => q.includes('AI Search') && en && weekly))
  assert.equal(edition.articles.length, 1)
  const [article] = newsFilter(edition, 'AI e tech')
  assert.equal(article.clip.demo, false)
  assert.equal(article.clip.start, 65)
  assert.equal(article.sources[0].url, sources[0].url)
  assert.equal(sameEvent(article, { title: 'Aurora', videos: [], sources }), false)
})

test('Full timeline is used, recap selection respects preferences, and unrelated profiles make no requests', async () => {
  let searches = 0
  const opts = { prefs, rules: [], previous: [], now: Date.now(),
    search: async () => { searches++; return [video] }, describe: async () => ({ text, links: [] }),
    account: { transcript: async () => ({ cues: Array.from({ length: 600 }, (_, start) =>
      ({ start, text: start === 75 ? demo : 'other' })) }) }, documents: async () => sources,
    ai: { generate: async (_, input) => {
      assert.deepEqual(input.cues[75], [75, demo])
      return { clips: [row] }
    } }
  }
  await modelHighlights({ ...opts, prefs: { interests: 'Cinema' } })
  await modelHighlights({ ...opts, rules: [{ action: 'hide', topic: 'Modelli IA' }] })
  assert.equal(searches, 0)
  const article = await modelHighlights(opts)
  assert.equal(article.clip.demo, true)
  assert.equal(article.videos[0].cues, undefined)
  assert.equal(article.clip.start, 75)
})
