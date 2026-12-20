import test from 'node:test'
import assert from 'node:assert/strict'
import { archivedVideos, newsVideoAllowed, newsViews } from '../public/news-quality.js'
import { newsVideos } from '../src/account.js'
import { makeTagRecap, screenNewsStory } from '../src/news.js'
import { chooseTrailer } from '../src/news-trailers.js'

test('News requires at least 10,000 exact views across English and Italian labels', () => {
  for (const views of [10000, '10000', '10.000 visualizzazioni', '10,000 views', '10\u00a0000 visualizzazioni']) {
    assert.equal(newsViews(views), 10000)
    assert.equal(newsVideoAllowed({ views }), true)
  }
  assert.equal(newsViews('1.234.567 visualizzazioni'), 1234567)
  for (const views of [0, 16, '9.999 visualizzazioni', 9999, '10K views', undefined, '10,1', 'live', 'Nessuna visualizzazione']) {
    assert.equal(newsVideoAllowed({ views }), false)
  }
})

test('Search checks full counts before taking the shortlist, even when the displayed counts round up', () => {
  const item = { id: 'public_ID-1', title: 'Missione', short_view_count: '10K views' }
  const low = { ...item, view_count: '9,999 views' }
  const enough = { ...item, id: 'public_ID-2', view_count: '10,000 views' }
  const videos = newsVideos([item, ...Array(12).fill(low), enough])
  assert.deepEqual(videos.map(v => [v.id, v.views]), [[enough.id, 10000]])
})

test('A tag never sends excluded candidates to Ask, transcription or paid fallbacks', async () => {
  const calls = []
  const record = async () => { calls.push('called') }
  await assert.rejects(makeTagRecap({
    tag: { name: 'Scienza', queries: 'scienza' }, settings: {}, rules: [],
    search: async () => [{ id: 'low', views: 16 }, { id: 'unknown' }, { id: 'almost', views: 9999 }],
    account: { askGuide: record, transcript: record }, fallback: record, onApify: record, index: async () => async () => [], ai: {}, previous: []
  }), /10\.000 visualizzazioni/)
  assert.deepEqual(calls, [])
})

test('A small Italian trailer cannot outrank an eligible original or bypass the threshold alone', () => {
  const low = { title: 'Aurora trailer ufficiale italiano', author: 'Italia', duration: 100, views: 16 }
  const original = { ...low, author: 'Studio', title: 'Aurora official trailer', views: 10000 }
  assert.equal(chooseTrailer([low, original], 'Aurora', 'film').video, original)
  assert.equal(chooseTrailer([low, { ...low, views: undefined }], 'Aurora', 'film'), null)
})

test('Cached recaps drop stale citations, clips and links without transferring their timestamps', () => {
  const a = { id: 'a', views: 16 }, b = { id: 'b', views: 10000 }
  const story = { tag: 'Scienza', videos: [a, b], sources: [], clips: [
    { videoId: 'a', videoIds: ['a', 'b'], start: 5, label: 'Scartato' },
    { videoId: 'b', videoIds: ['b', 'a'], start: 50, label: 'Valido', passages: [{ videoId: 'a', start: 10 }] }
  ] }
  const result = screenNewsStory(story)
  assert.deepEqual(result.videos, [b])
  assert.equal(result.clips.length, 1)
  assert.equal(result.clips[0].start, 50)
  assert.deepEqual(result.clips[0].videoIds, ['b'])
  assert.deepEqual(result.clips[0].passages, [])
  assert.equal(result.summary, 'Valido')
  assert.equal(screenNewsStory({ ...story, videos: [a] }), null)
  const saved = [{ id: 'a' }, { id: 'b' }, { id: 'unknown' }]
  assert.deepEqual(archivedVideos(saved, new Map([['a', 16], ['b', 10000]])), [b])
  assert.equal(saved[1].views, undefined)
})
