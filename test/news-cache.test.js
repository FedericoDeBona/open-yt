import test from 'node:test'
import assert from 'node:assert/strict'
import { newsCache } from '../src/news-cache.js'
import { compressedMemory } from '../src/compressed-memory.js'
import { buildHighlights } from '../src/news-highlights.js'

test('News reopens compressed extractions, bounds their total disk footprint and expires stale entries', () => {
  let disk, time = 10, writes = 0
  const options = { limit: 1024, now: () => time, load: () => disk, persist(_, data) { writes++; disk = data } }
  const cache = newsCache(options)
  const entry = { expires: 20, value: { record: { notes: [[10, 'una nota '.repeat(400)]] }, clips: [{ model: 'Prova' }] } }
  for (let i = 0; i < 40; i++) cache.set('account/prompt/' + i, entry)
  assert.equal(writes, 0)
  cache.flush()
  cache.flush()
  assert.equal(writes, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(disk)) <= options.limit)
  assert.doesNotMatch(JSON.stringify(disk), /account|prompt|una nota/)
  const reopened = newsCache(options)
  assert.equal(reopened.get('account/prompt/0'), undefined)
  assert.deepEqual(reopened.get('account/prompt/39'), entry)
  assert.equal(reopened.get('other/prompt/39'), undefined)
  disk.at(-1)[2] = 'broken'
  assert.equal(newsCache(options).get('account/prompt/39'), undefined)
  time = 20
  assert.equal(reopened.get('account/prompt/39'), undefined)
  reopened.flush()
  assert.deepEqual(disk, [])
})

test('Oversized results, damaged cache files and failed writes cannot interrupt News', () => {
  const cache = newsCache({ now: () => 1, load() { throw Error() }, persist() { throw Error() } })
  cache.set('long', { value: { record: { notes: 'x'.repeat(33000) }, clips: [] }, expires: 100 })
  assert.equal(cache.get('long'), undefined)
  cache.set('ok', { value: { record: {}, clips: [] }, expires: 100 })
  cache.flush()
  assert.ok(cache.get('ok'))
})

test('Caption memory evicts by compressed bytes and releases expired records', () => {
  let time = 10
  const cache = compressedMemory(() => time, 60)
  const video = { cues: ['test'.repeat(400)] }
  cache.set('a', video, 20)
  assert.deepEqual(cache.get('a'), video)
  cache.set('b', video, 20)
  assert.equal(cache.get('a'), undefined)
  assert.deepEqual(cache.get('b'), video)
  time = 20
  assert.equal(cache.get('b'), undefined)
})

test('Only selected stories receive a second pass and unsupported details stay out of the edition', async () => {
  const evidence = 'Le prime osservazioni inizieranno entro il prossimo mese'
  const context = [evidence + ' e dureranno per tutta la stagione invernale secondo il calendario del centro di ricerca.']
  const web = Array.from({ length: 18 }, (_, i) => ({
    model: 'Studio ' + i, headline: 'Un nuovo studio ' + i, label: 'Inizia una ricerca ' + i, videoIds: [], context
  }))
  const ids = [], detail = 'Il centro avvierà le osservazioni entro il mese prossimo.'
  const ai = { generate: async (_, { selected }) => {
    if (!selected) return { assignments: [] }
    assert.ok(selected.length <= 4)
    ids.push(...selected.map(s => s.id))
    if (selected[0].id === 8) throw Error()
    return { articles: selected.map(({ id }) => ({ id, detail, evidence: id === 1 ? 'una frase senza alcun riscontro nel testo' : evidence })) }
  } }
  const story = await buildHighlights({ roundup: { topic: 'Scienza', category: 'Scienza', candidates: [] },
    prefs: { interests: 'Scienza', exclude: '' }, search: async () => [], rules: [], previous: [], now: 1, ai, web })
  assert.deepEqual(ids.sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i))
  assert.equal(story.clips[0].detail, detail)
  assert.equal(story.clips[1].detail, undefined)
  assert.equal(story.clips[8].detail, undefined)
  assert.equal(story.clips.length, 16)
  assert.ok(story.clips.every(c => !('context' in c)))
})

test('A failed extraction skips caching its video and keeps successful batches reusable', async () => {
  const spoken = 'Aurora misura le nuove orbite con grande precisione'
  const candidates = Array.from({ length: 9 }, (_, i) => ({ id: 'public_ID-' + i, title: 'Aurora', duration: 90 }))
  const cached = []
  const ai = { generate: async (_, { videos, findings }) => {
    if (findings) return { stories: [{ best: 0 }] }
    if (!videos || videos[0].video === 8) throw Error()
    return { clips: videos.map(({ video }) => ({ video, model: 'Aurora', feature: 'Misure',
      novelty: 'Nuovi dati', start: 5, evidence: spoken })) }
  } }
  const story = await buildHighlights({ roundup: { topic: 'Scienza', category: 'Scienza', candidates },
    prefs: { interests: 'Scienza', exclude: '' }, rules: [], previous: [], now: 1, ai,
    search: async () => [], lookup: async () => [], documents: async () => [],
    account: { transcript: async () => ({ cues: [{ start: 5, text: spoken }] }) },
    reuse: { get() {}, set(video, value) { cached.push(video.id); assert.equal(value.record.cues, undefined) } } })
  assert.equal(story.incomplete, true)
  assert.deepEqual(cached, candidates.slice(0, 8).map(v => v.id))
})
