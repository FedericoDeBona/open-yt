import test from 'node:test'
import assert from 'node:assert/strict'
import { archivedVideos } from '../public/news-quality.js'
import { newsVideos } from '../src/account.js'
import { createNews, due, makeEdition, makeTagRecap, newsArticle, newsGroups, newsSettings, screenNewsStory } from '../src/news.js'
import { newsMatch } from '../src/sources.js'

const settings = { mode: 'daily', hours: 3, times: ['08:00', '19:00'], engine: 'default' }
const id = 'aBC34567890'
const video = { videoId: id, title: { simpleText: 'La demo del simulatore' }, ownerText: { simpleText: 'Tech' },
  viewCountText: { simpleText: '10,000 views' }, lengthText: { simpleText: '4:03' } }
function feed(...videos) {
  const contents = videos.map(videoRenderer => ({ richItemRenderer: { content: { videoRenderer } } }))
  const shelf = { richSectionRenderer: { content: { richShelfRenderer: { title: 'Notizie su Simulatore', contents } } } }
  const richGridRenderer = { contents: [shelf, shelf] }
  return { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { selected: true, content: { richGridRenderer } } }] } }
}
const quote = 'La dimostrazione inizia con una mappa interattiva'
const source = { title: 'Il simulatore nella demo', url: 'https://www.ansa.it/articolo', text: quote + ' del simulatore.' }
const row = { group: 0, title: 'Il simulatore', summary: 'Una nuova mappa.', detail: 'Il test.', video: id,
  start: 17, seconds: 40, label: 'La mappa', category: 'AI e tech', sources: [{ id: 0, quote }], check: 'La mappa è interattiva.' }

test('News uses the public topic groups, ignores live, shorts and repeated videos', () => {
  const groups = newsGroups(feed({ ...video, lengthText: undefined }, { ...video, navigationEndpoint: { reelWatchEndpoint: {} } },
    video, video, { ...video, videoId: '01234567890', ownerText: 'Secondo', viewCountText: '16 visualizzazioni' },
    { ...video, videoId: '01234567890', ownerText: 'Secondo' }))
  assert.equal(groups.length, 1)
  assert.equal(groups[0].topic, 'Simulatore')
  assert.deepEqual(groups[0].videos.map(v => v.id), [id, '01234567890'])
  assert.equal(groups[0].videos[0].duration, 243)
})

test('News ignores playback instructions and rejects unsupported citations', () => {
  const [group] = newsGroups(feed(video))
  group.videos[0].cues = [[17, 'Ecco la mappa']]
  group.sources = [source]
  const article = newsArticle(group, row)
  assert.equal(article.clip, undefined)
  assert.equal(article.sources[0].url, source.url)
  assert.equal(article.check, row.check)
  assert.equal(article.videos[0].cues, undefined)
  for (const ref of [{ id: -1, quote }, { id: 0, quote: 'Una citazione del tutto inventata dal modello' }, { url: 'https://example.org' }]) {
    const changed = newsArticle(group, { ...row, sources: [ref] })
    assert.deepEqual(changed.sources, [])
    assert.equal(changed.check, '')
  }
})

test('News requires meaningful overlap with the actual publisher page', () => {
  assert.equal(newsMatch('La demo del simulatore mappa', source), true)
  assert.equal(newsMatch('Manovra, in pensione dopo 40 anni', { title: '40 anni di cinema', text: 'Prima e dopo gli anni del cinema.' }), false)
})

test('News schedules use Italian wall time, cross midnight and survive a missed slot', () => {
  const check = (a, b, options = settings) => due(options, Date.parse(a), Date.parse(b))
  assert.equal(check('2026-01-03T06:59Z', '2026-01-03T07:00Z'), true)
  assert.equal(check('2026-01-03T07:00Z', '2026-01-03T17:59Z'), false)
  assert.equal(check('2026-07-03T05:30Z', '2026-07-03T06:00Z'), true)
  assert.equal(check('2026-01-03T17:00Z', '2026-01-04T00:01Z'), true)
  assert.equal(check('2026-01-03T18:01Z', '2026-01-04T00:01Z'), false)
  assert.equal(due({ ...settings, mode: 'manual' }, 0, 86400000), false)
  assert.equal(due({ ...settings, mode: 'interval' }, 0, 10800000), true)
  assert.equal(due({ ...settings, mode: 'interval' }, 1, 10800000), false)
  assert.deepEqual(newsSettings({ ...settings, times: ['19:00', '08:00', '19:00'] }), settings)
  for (const change of [{ hours: 0 }, { hours: '1' }, { times: [] }, { times: ['24:30'] }, { engine: 'cli:custom' }]) {
    assert.throws(() => newsSettings({ ...settings, ...change }), { status: 400 })
  }
})

test('News sends only text for synthesis and falls back to original items on model failure', async () => {
  const input = {
    feed: async () => feed(video),
    index: async () => async () => [source],
    account: { transcript: async () => ({ cues: [{ start: 17, text: 'La mappa' }] }) },
    progress: items => assert.equal(items[0].original, true),
    ai: { generate: async (_, data) => {
      assert.deepEqual(data.groups[0].videos[0].cues, [[17, 'La mappa']])
      assert.doesNotMatch(JSON.stringify(data), /https:|thumbnail|avatar/)
      return { articles: [row] }
    } }
  }
  assert.equal((await makeEdition(input)).articles[0].sources.length, 1)
  input.ai.generate = async () => { throw Error('failed') }
  assert.equal((await makeEdition(input)).articles[0].original, true)
})

test('Simultaneous refreshes share one job and outages keep the previous edition', async () => {
  let runs = 0, stored, clock = 0
  const news = createNews({ load: () => stored, persist: (_, data) => { stored = structuredClone(data) },
    account: () => ({ version: 1 }), engine: () => ({}), now: () => clock, build: async () => {
      if (++runs > 1) throw Error('offline')
      return { articles: [{ title: 'Prima edizione' }] }
    } })
  news.configure({ ...settings, mode: 'interval' })
  clock += 10800000
  assert.equal(news.tick(), news.refresh())
  assert.equal(news.view().updating, true)
  await news.refresh()
  assert.equal(runs, 1)
  await news.tick()
  assert.equal(runs, 1)
  await news.refresh()
  assert.equal(stored.articles[0].title, 'Prima edizione')
  assert.ok(stored.error)
  assert.equal(news.view().updating, false)
})

test('News uses exact view counts in either language and ignores rounded labels', () => {
  const item = { id: 'public_ID-1', title: 'Missione', short_view_count: '10K views' }
  const low = { ...item, view_count: '9,999 views' }
  const enough = { ...item, id: 'public_ID-2', view_count: '10,000 views' }
  const italian = { ...item, id: 'public_ID-3', view_count: '10.000 visualizzazioni' }
  const videos = newsVideos([item, ...Array(12).fill(low), enough, italian])
  assert.deepEqual(videos.map(v => [v.id, v.views]), [[enough.id, 10000], [italian.id, 10000]])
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
