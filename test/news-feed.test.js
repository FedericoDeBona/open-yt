import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews, makeEdition, newsArticle, newsSettings } from '../src/news.js'
import { collectNews, identify, newsView, profileDefaults, reviewEdition, sameEvent, selectGroups } from '../src/news-feed.js'
import { localFeeds, newsEntries } from '../src/sources.js'
import { newsFilter } from '../public/news.js'

const settings = { mode: 'daily', hours: 2, times: ['09:00'], engine: 'default', ...profileDefaults }
const now = Date.parse('2026-03-21T11:30Z')
const title = 'Udine inaugura il nuovo museo della fotografia'
const quote = 'Il museo della fotografia apre sabato a Udine'
const source = { title, text: quote, url: 'https://www.ansa.it/udine', time: now }
const video = { id: '0123456789A', title, author: 'Notizie', duration: 52 }
const story = (i, extra = {}) => ({ id: 's'+i, title: 'Evento '+i, topic: 'Tema '+i,
  importance: 100 - i, sources: [], videos: [], ...extra })
const webStory = () => {
  const item = newsArticle({ videos: [], sources: [source] },
    { title, summary: quote, category: 'Italia', sources: [{ id: 0, quote }] })
  identify(item, [], now)
  return item
}

test('Personal mix fills 6/3/1 slots, stays unique and keeps independent subject and headline views', () => {
  const all = Array.from({ length: 16 }, (_, i) => story(i, { interest: i < 8 ? 90 : 0, discovery: i === 15,
    category: i < 8 ? 'AI e tech' : 'Mondo', local: i === 2 }))
  const view = newsView(all, settings, [])
  assert.equal(view.forYou.length, 10)
  assert.equal(new Set(view.forYou).size, 10)
  assert.equal(newsFilter(view, 'Per te').filter(a => a.interest).length, 6)
  assert.ok(view.forYou.includes('s15'))
  assert.deepEqual(newsFilter(view, 'Principali'), all.slice(0, 8))
  assert.equal(newsFilter(view, 'AI e tech').length, 8)
  assert.deepEqual(newsFilter(view, 'Locali'), [all[2]])
  assert.deepEqual(newsFilter(view, '#Tema 3'), [all[3]])
  assert.equal(newsFilter(view, 'Tutte').length, 16)
  assert.deepEqual(newsView(all, { ...settings, personal: 100 }, []), view)
  assert.deepEqual(newsView(all, { ...settings, personal: 0 }, []), view)
})

test('Profile limits, old settings, feedback and undo persist without accepting invented topics', () => {
  const legacy = { mode: 'manual', hours: 2, times: ['09:00'], engine: 'default' }
  let disk = { settings: { ...legacy, personal: 25 }, articles: [story(1), story(2), story(3, { title: 'Calcio e sport' })] }
  const opts = { load: () => structuredClone(disk), persist: (_, state) => { disk = structuredClone(state) }, engine: () => ({}) }
  const news = createNews(opts)
  assert.equal('personal' in news.view().settings, false)
  for (const bad of [{ international: 1 }, { interests: {} }, { exclude: 'a'.repeat(401) },
    { location: 'a'.repeat(91) }, { international: 'no' }]) assert.throws(() => newsSettings({ ...settings, ...bad }), { status: 400 })
  news.configure({ ...settings, interests: '  Spazio ', exclude: 'gossip, CALCIO' })
  news.configure(legacy)
  assert.equal(news.view().settings.interests, 'Spazio')
  assert.equal(news.view().articles.length, 2)
  assert.throws(() => news.feedback({ id: 'fake', action: 'more' }), { status: 400 })
  assert.throws(() => news.feedback({ id: 's2', action: 'bogus' }), { status: 400 })
  assert.equal(news.feedback({ id: 's2', topic: 'fake', action: 'follow' }).rules[0].topic, 'Tema 2')
  assert.equal(news.feedback({ id: 's2', action: 'more' }).forYou[0], 's2')
  assert.equal(news.feedback({ id: 's2', action: 'less' }).forYou.at(-1), 's2')
  news.feedback({ id: 's2', action: 'hide' })
  const reloaded = createNews(opts)
  assert.deepEqual(reloaded.view().forYou, ['s1'])
  assert.equal(reloaded.feedback({ topic: 'Tema 2', action: 'clear' }).articles.length, 2)
})

test('RSS and Atom discovery requires a recent timestamp and an allowlisted HTTPS publisher', () => {
  const entry = (url, time = now) => '<item><title>Museo</title><link>' + url + '</link><pubDate>' +
    new Date(time).toUTCString() + '</pubDate><description><![CDATA[<b>Aperto</b>]]></description></item>'
  const atom = '<entry><title>News</title><updated>2026-03-20T15:00Z</updated><link href="https://www.apple.com/newsroom/update"/></entry>'
  const xml = '<feed>' + entry(source.url) + entry('https://localhost/a') + entry('http://www.ansa.it/a') +
    entry('https://www.ansa.it/stale', now - 80 * 3600000) + entry('https://www.ansa.it/future', now + 86400000) + atom + '</feed>'
  const hits = newsEntries(xml, now)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].text, 'Aperto')
  assert.equal(hits[1].url, 'https://www.apple.com/newsroom/update')
})

test('Search planning respects language, exclusions, location and followed topics, and sends only bounded terms', async () => {
  const searches = [], regions = []
  const args = {
    ai: { generate: async (_, data) => data.headlines ? { events: [{ items: [0], topic: 'Robotica' }] }
      : { italian: ['robotica', 'calcio', 'https://example.net/', 'x@domain.it'], english: ['robotics'], region: 'Veneto' } },
    index: async params => { assert.equal(params.location, 'Verona'); return async () => [] },
    feed: async world => { regions.push(world); return [] }, parseFeed: data => data,
    search: async (q, world) => { searches.push([q, world]); return [video] },
    rules: [{ action: 'follow', topic: 'Spazio' }], previous: [], now,
    settings: { ...settings, international: false, location: 'Verona', exclude: 'calcio' }
  }
  await collectNews(args)
  assert.deepEqual(regions, [false])
  assert.deepEqual(searches, [['Verona notizie', false], ['Spazio', false], ['robotica', false]])
  args.settings.international = true
  await collectNews(args)
  assert.equal(regions.at(-1), true)
  assert.deepEqual(searches.at(-1), ['robotics', true])
})

test('Clustering drops out-of-range IDs and unrelated clips, and deduplicates reports of the same event', () => {
  const other = { ...video, title: 'Udine cambia allenatore', author: 'Sport', id: '1123456789A' }
  const report = { ...other, id: '2123456789A', title: 'Udine, fotografie e inaugurazione del museo della fotografia' }
  const rows = [video, other, report].map(v => ({ topic: v.title, videos: [v] }))
  const groups = selectGroups(rows, [{ items: [0, -1, 1, 2, 20, 0], topic: 'Fotografia' }, { items: [0] }],
    { ...settings, rules: [] })
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].videos, [video, report])
  assert(!sameEvent(story(0, rows[0]), story(1, rows[1])))
})

test('A web-only edition survives YouTube failure, rejects fabricated sources and can be queried by stable ID', async () => {
  const lookup = async () => [source]
  lookup.headlines = [{ ...source, tags: new Set(['udine']) }]
  const ai = { generate: async (_, data) => {
    if (data.headlines) return { events: [{ items: [0], topic: 'Fotografia' }] }
    if (data.question) { assert.deepEqual(data.videos, []); return { answer: 'Sabato' } }
    return { articles: [{ group: 0, title, summary: quote, video: '', sources: [{ id: 0, quote }] }] }
  } }
  const edition = await makeEdition({ ai, index: async () => lookup, feed: async () => { throw Error('offline') },
    progress() {}, settings, now })
  const [article] = edition.articles
  assert.match(article.id, /^web-[a-f0-9]{20}$/)
  assert.deepEqual(article.videos, [])
  assert.equal(newsArticle({ videos: [], sources: [source] }, { title, summary: quote, sources: [{ id: 0, quote: 'Una frase mai comparsa nella fonte' }] }), null)
  const service = createNews({ load: () => ({ ...edition, settings }), engine: () => ai })
  assert.deepEqual(await service.ask({ id: article.id, question: 'Quando?' }), { answer: 'Sabato' })
  assert.deepEqual(newsFilter({ articles: [article, story(1)], main: [article.id] }, 'Principali'), [article])
})

test('A later video attaches to the same web story, with no false update for a rewrite', async () => {
  const old = webStory()
  const rewrite = webStory()
  identify(rewrite, [old], now + 1, 'Cambio di stile')
  assert.equal(rewrite.change, undefined)
  const changed = { ...old, sources: [...old.sources, { url: 'https://www.rainews.it/a' }] }
  identify(changed, [old], now + 2, 'Annunciata la data')
  assert.equal(changed.id, old.id)
  assert.equal(changed.change, 'Annunciata la data')
  const result = await makeEdition({ previous: [old], settings, now: now + 10000, progress() {},
    search: async () => [video], feed: async () => null, index: async () => async () => [], ai: {} })
  assert.equal(result.articles[0].id, old.id)
  assert.equal(result.articles[0].videos[0].id, video.id)
  assert.match(result.articles[0].change, /video/)
  assert.equal(old.videos.length, 0)
})

test('Saving new interests during an automatic refresh reruns once with the latest settings', async () => {
  const calls = []
  const news = createNews({ load: () => null, persist() {}, account: () => ({ version: 1 }), engine: () => ({}),
    build: async ({ settings }) => {
      calls.push(settings.interests)
      return { articles: [story(1)] }
    } })
  const pending = news.refresh()
  news.configure({ ...settings, interests: 'Sport' })
  news.configure({ ...settings, interests: 'Scienza' })
  await pending
  assert.deepEqual(calls, ['', 'Scienza'])
  assert.equal(news.view().updating, false)
})

test('Multiple cities have independent searches and regional feeds, even when the planner only recognizes one region', async () => {
  const calls = []
  const args = {
    ai: { generate: async () => ({ region: 'Veneto' }) },
    feed: async () => [], parseFeed: data => data,
    index: async ({ location, region, sport }) => {
      const links = localFeeds(location, region)
      assert.ok(links.some(link => link.includes('/veneto/')))
      assert.ok(links.some(link => link.includes('/friuliveneziagiulia/')))
      assert.equal(sport, false)
      return async () => []
    },
    search: async q => { calls.push(q); return [] },
    settings: { ...settings, location: 'Trieste, Verona', exclude: 'Sport' },
    rules: [], previous: [], now
  }
  await collectNews(args)
  assert.deepEqual(calls, ['Trieste notizie', 'Verona notizie'])
  assert.deepEqual(localFeeds('', 'Veneto'), [])
})

test('Excluded topics cannot return through general headlines, related videos, local news or a followed topic', async () => {
  const all = [
    story(1, { category: 'Sport' }), story(2, { title: 'Torneo di tennis', local: true }),
    story(3, { summary: 'Nuovo record alle Paralimpiadi' }),
    story(4, { videos: [{ title: 'Grand Prix F1 highlights' }] }),
    story(5, { title: 'La nuova fiamma di un attore' }),
    story(6, { title: 'Il trailer del nuovo film' }),
    story(7, { title: 'Tecnologie per il trasporto pubblico' }),
    story(8, { title: 'La guida al livello finale' })
  ]
  const prefs = { ...settings, interests: 'Solo nuovi titoli', exclude: 'Sport, gossip' }
  const rules = [{ topic: 'tennis', action: 'follow' }]
  const view = newsView(all, prefs, rules)
  assert.deepEqual(view.main, ['s6', 's7', 's8'])
  const ai = { generate: async (_, data) => {
    assert.equal(data.items.length, 3)
    assert.equal(data.exclude, prefs.exclude)
    return { decisions: [0, 1, 2, 200].map(id => ({ id, keep: id !== 2 })) }
  } }
  assert.deepEqual(await reviewEdition(all, prefs, rules, ai), all.slice(5, 7))
  await assert.rejects(reviewEdition(all, prefs, rules, { generate: async () => ({}) }), { status: 502 })
})

test('A busy local edition leaves room for other interests without removing news from Locali', () => {
  const local = Array.from({ length: 10 }, (_, i) => story(i, { local: true, interest: 95 }))
  const other = Array.from({ length: 7 }, (_, i) => story(i + 10, { category: 'AI e tech', interest: 0 }))
  const prefs = { ...settings, interests: 'Seguo la tecnologia e le mie città' }
  const view = newsView([...local, ...other], prefs, [])
  assert.equal(newsFilter(view, 'Locali').length, 10)
  assert.equal(newsFilter(view, 'Per te').filter(a => a.local).length, 4)
  assert.equal(newsView(local, prefs, []).forYou.length, 10)
  const mix = newsView([story(20), story(21, { category: 'AI e tech' })], prefs, [])
  assert.equal(mix.forYou[0], 's21')
})

test('A partial exclusion response cannot silently replace a full edition with its first two cards', async () => {
  const articles = [story(1), story(2), story(3, { category: 'Mondo' }), story(4, { local: true })]
  const prefs = { ...settings, exclude: 'Gossip' }
  const calls = []
  const reviewed = await reviewEdition(articles, prefs, [], { generate: async (_, { items }) => {
    calls.push(items.map(i => i.id))
    return { decisions: items.slice(0, 2).map(({ id }) => ({ id, reason: '', keep: true })) }
  } })
  assert.deepEqual(reviewed, articles)
  assert.deepEqual(calls, [[0, 1, 2, 3], [2, 3]])
  await assert.rejects(reviewEdition(articles, prefs, [], { generate: async () => ({ decisions: [] }) }), { status: 502 })
})

test('A provider failure can retry selection without discarding ordinary news for filtered readers', async () => {
  let attempts = 0
  const args = {
    ai: { generate: async () => {
      if (++attempts === 1) throw Error()
      return { events: [{ items: [0], topic: 'Museo' }] }
    } },
    feed: async () => [{ topic: 'Museo', videos: [video] }], parseFeed: data => data,
    index: async () => async () => [], search: async () => [],
    settings: { ...settings, international: false, exclude: 'Sport' },
    rules: [], previous: [], now
  }
  const retried = await collectNews(args)
  assert.equal(attempts, 2)
  assert.equal(retried.limited, false)
  assert.equal(retried.groups.length, 1)
  args.ai.generate = async () => { throw Error() }
  const fallback = await collectNews(args)
  assert.equal(fallback.limited, true)
  assert.equal(fallback.groups.length, 1)
})
