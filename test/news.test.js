import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews, due, makeEdition, newsArticle, newsGroups, newsSettings } from '../src/news.js'
import { newsMatch } from '../src/sources.js'
import { createAI } from '../src/ai.js'
import { newsSuggestions } from '../public/news.js'

const settings = { mode: 'daily', hours: 3, times: ['08:00', '19:00'], engine: 'default' }
const id = 'aBC34567890'
const video = { videoId: id, title: { simpleText: 'La demo del simulatore' }, ownerText: { simpleText: 'Tech' },
  lengthText: { simpleText: '4:03' } }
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

test('News reader groups the existing edition by category and skips the open story even from bookmarks', () => {
  const story = (id, category) => ({ videos: [{ id }], category })
  const current = story('first', 'Italia')
  const other = story('second', 'Mondo')
  const related = story('third', 'Italia')
  const edition = [other, current, related]
  const groups = newsSuggestions(structuredClone(current), edition)
  assert.deepEqual(groups.map(g => g.items), [[related], [other]])
  assert.deepEqual(newsSuggestions(other, edition).map(g => g.items), [[current, related]])
  assert.deepEqual(newsSuggestions(current, [current]), [])
  assert.deepEqual(edition, [other, current, related])
})

test('News uses the public topic groups, ignores live, shorts and repeated videos', () => {
  const groups = newsGroups(feed({ ...video, lengthText: undefined }, { ...video, navigationEndpoint: { reelWatchEndpoint: {} } },
    video, video, { ...video, videoId: '01234567890', ownerText: 'Secondo' }))
  assert.equal(groups.length, 1)
  assert.equal(groups[0].topic, 'Simulatore')
  assert.deepEqual(groups[0].videos.map(v => v.id), [id, '01234567890'])
  assert.equal(groups[0].videos[0].duration, 243)
})

test('News accepts only caption timestamps, limits previews and rejects unsupported citations', () => {
  const [group] = newsGroups(feed(video))
  group.videos[0].cues = [[17, 'Ecco la mappa']]
  group.sources = [source]
  const article = newsArticle(group, row)
  assert.deepEqual(article.clip, { start: 17, end: 42, label: 'La mappa' })
  assert.equal(article.sources[0].url, source.url)
  assert.equal(article.check, row.check)
  assert.equal(article.videos[0].cues, undefined)
  for (const change of [{ start: 12 }, { video: '12345678901' }, { start: 0 }, { seconds: -1 }]) {
    assert.equal(newsArticle(group, { ...row, ...change }).clip, undefined)
  }
  for (const ref of [{ id: -1, quote }, { id: 0, quote: 'Una citazione del tutto inventata dal modello' }, { url: 'https://example.org' }]) {
    const changed = newsArticle(group, { ...row, sources: [ref] })
    assert.deepEqual(changed.sources, [])
    assert.equal(changed.check, '')
  }
})

test('News can suggest the beginning of a short explicitly titled clip without captions', () => {
  const [group] = newsGroups(feed({ ...video, lengthText: '0:13' }))
  group.sources = []
  assert.equal(newsArticle(group, { ...row, start: -1 }).clip.end, 13)
  group.videos[0].title = 'Le notizie di questa sera'
  assert.equal(newsArticle(group, { ...row, start: -1 }).clip, undefined)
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

test('News engine inherits the global choice or selects a fixed provider', () => {
  const env = { OPEN_YT_AI: 'nvidia:test-model', NVIDIA_API_KEY: 'test' }
  assert.equal(createAI(env, 'default').id, env.OPEN_YT_AI)
  assert.equal(createAI(env, 'luna').id, 'cli:gpt-6-luna:low')
  assert.match(createAI({ ...env, OPEN_YT_AI: 'cli:test' }, 'nvidia').id, /^nvidia:/)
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
