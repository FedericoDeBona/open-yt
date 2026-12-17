import test from 'node:test'
import assert from 'node:assert/strict'
import { chapters, buildHighlights, chooseVideos, selectClips } from '../src/news-highlights.js'
import { makeEdition } from '../src/news.js'
import { sameEvent } from '../src/news-feed.js'
import { newsFilter } from '../public/news.js'

const text = 'Thanks to our sponsor AdBot.\n00:00 Intro\n1:05 Aurora 3\n02:00 AdBot\n02:50 Nebula\n02:50 duplicate\n01:30 old\n12:00 end'
const video = { id: 'm0delDEMO12', title: 'AI news', duration: 600, author: 'A' }
const prefs = { international: true, interests: 'ia', exclude: 'Sport, gossip' }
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

const roundup = { topic: 'Novità', category: 'AI e tech', english: ['Recent releases'], italian: ['Rassegne'] }
const second = { id: 'm0delDEMO13', title: 'Two new releases', duration: 720, author: 'B' }
const third = { id: 'm0delDEMO14', title: 'Other video', duration: 800, author: 'C' }

test('One short interest drives planning, title selection, full transcripts and comparison across different channels', async () => {
  const calls = [], transcribed = []
  const edition = await makeEdition({
    settings: prefs, feed: async () => ({}), index: async () => async () => [],
    search: async (...args) => { calls.push(args); return args[2] ? [video, second, third] : [] },
    account: { transcript: async id => {
      transcribed.push(id)
      return { cues: Array.from({ length: 600 }, (_, start) => ({ start,
        text: start === 75 ? demo : start === 185 ? other.demo : 'other' })) }
    } },
    describe: async () => ({ text, links: [] }), documents: async () => sources,
    ai: { generate: async (_, input) => {
      if (input.items) return { decisions: [{ id: 0, keep: true }] }
      if (input.titles) {
        assert.equal(input.titles.length, 3)
        assert.equal(input.titles[0].cues, undefined)
        assert.deepEqual(transcribed, [])
        return { selected: [video, second, video, { title: 'Never offered' }] }
      }
      if (input.videos) {
        assert.equal(input.videos.length, 2)
        assert.deepEqual(input.videos[1].cues[75], [75, demo])
        return { clips: [{ ...chapter, video: 0 }, { ...other, video: 0 }, { ...row, video: 1 }, { ...other, video: 9 }] }
      }
      if (input.findings) {
        assert.equal(input.findings.length, 3)
        const best = input.findings.find(f => f.model === row.model && !f.demo)
        const next = input.findings.find(f => f.model === other.model)
        return { stories: [{ best: best.id, related: [99] }, { best: next.id, related: [] }] }
      }
      assert.equal(input.interests, 'ia')
      return { roundup }
    } }
  })
  assert.deepEqual(calls, [['Recent releases', true, true], ['Rassegne', false, true]])
  assert.deepEqual(transcribed, [video.id, second.id])
  const [article] = newsFilter(edition, 'AI e tech')
  assert.equal(article.compared, 2)
  assert.equal(article.transcribed, 2)
  assert.equal(article.clips.length, 2)
  assert.equal(article.clip.demo, true)
  assert.equal(article.clip.start, 75)
  assert.deepEqual(article.clips.map(c => c.videoId), [second.id, video.id])
  assert.equal(article.clips[0].videoIds.length, 2)
  assert.equal(article.videos[0].id, second.id)
  assert.equal(article.sources[0].url, sources[0].url)
  assert.equal(article.videos[0].cues, undefined)
  assert.equal(sameEvent(article, { title: 'Aurora', videos: [], sources }), false)
})

test('Selection works for other subjects, rejects unknown and repeated channels and respects exclusions', async () => {
  const chosen = await chooseVideos({
    roundup: { topic: 'Computer', queries: [['new builds', false]] },
    prefs: { ...prefs, interests: 'Computer' }, rules: [],
    search: async () => [video, { ...second, author: video.author }, { ...third, title: 'Sport' }],
    ai: { generate: async (_, input) => {
      assert.equal(input.titles.length, 2)
      return { selected: [{ title: 'Unseen' }, second, video] }
    } }
  })
  assert.deepEqual(chosen.map(v => v.id), [second.id])
})

test('Missing subtitles allow documented chapters and text without fake timings, even after an individual failure', async () => {
  const evidence = 'Nebula can generate this avatar from a sketch'
  const article = await buildHighlights({
    roundup: { ...roundup, queries: [['q', true]] }, prefs, rules: [], previous: [], now: Date.now(),
    search: async () => [video, second, third],
    account: { transcript: async () => { throw Error('unavailable') } },
    describe: async id => {
      if (id === third.id) throw Error()
      return { text: id === video.id ? text : evidence, links: [] }
    },
    lookup: async () => [], documents: async () => sources,
    ai: { generate: async (_, input) => {
      if (input.titles) return { selected: input.titles }
      if (input.findings) throw Error('comparison unavailable')
      return { clips: [{ ...chapter, video: 0 }, { ...other, video: 1, start: -1, evidence }] }
    } }
  })
  assert.equal(article.transcribed, 0)
  assert.equal(article.compared, 2)
  assert.equal(article.clip.demo, false)
  assert.equal(article.clip.start, 65)
  assert.equal(article.clips[1].start, undefined)
  assert.equal(article.clips[1].source, undefined)
})
