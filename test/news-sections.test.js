import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews, newsPayload } from '../src/news.js'
import { categorize, sectionInput } from '../src/news-sections.js'
import { deskItems, newsPage, rankNews, sectionGroups } from '../public/news-model.js'

const tags = [{ name: 'Esteri' }, { name: 'Economia' }]
const settings = { mode: 'manual', times: ['09:00'], hours: 2, engine: 'luna', tags }
const story = (tag, titles) => ({ id: tag, title: tag, tag, videos: [], sources: [],
  clips: titles.map((headline, i) => ({ model: headline, headline, label: headline + ' in sintesi', publishedAt: i * 86400000 })) })
const articles = [story(tags[0].name, ['La delegazione arriva al vertice', 'La Camera approva la riforma', 'Riparte il dialogo']),
  story(tags[1].name, ['Nuovi dazi al centro del negoziato', 'Il governo presenta il bilancio', 'Una nuova scoperta'])]
const state = { settings, articles }
const entries = articles.flatMap((story, i) => deskItems(story, tags[i]))

test('NVIDIA groups cards across tags in the background without changing headlines, settings or sources', async () => {
  const wait = Promise.withResolvers()
  let saved, calls = 0
  const news = createNews({ load: () => structuredClone(state), persist: (_, data) => { saved = structuredClone(data) },
    engine: name => ({ generate: async (_, data) => {
      calls++
      assert.equal(name, 'nvidia')
      assert.deepEqual(Object.keys(data), ['headlines'])
      assert.ok(!JSON.stringify(data).includes('Esteri'))
      const id = i => data.headlines.find(h => h.title === entries[i].title).id
      await wait.promise
      return { groups: [
        { title: 'Negoziati commerciali', ids: [id(3), id(2), id(0)] },
        { title: 'Politica interna', ids: [id(4), id(1)] }
      ] }
    } }) })
  const jobs = [news.organize(), news.organize()]
  assert.equal(news.view().organizing, true)
  assert.equal(news.view().updating, false)
  assert.equal(news.view().articles.length, 2)
  assert.deepEqual(newsPayload(news.view()).articles, [])
  wait.resolve()
  await Promise.all(jobs)
  await news.organize()
  assert.equal(calls, 1)
  assert.equal(newsPayload(news.view()).articles.length, 6)
  assert.equal(saved.settings.engine, 'luna')
  assert.deepEqual(saved.articles, articles)
  const { labels } = saved.sections
  const groups = sectionGroups(entries, labels, true)
  assert.deepEqual(groups.map(g => g.title), ['Negoziati commerciali', 'Politica interna', ''])
  assert.deepEqual(groups.flatMap(g => g.items), [0, 2, 3, 1, 4, 5].map(i => entries[i]))
  assert.deepEqual(sectionGroups(entries.slice(0, 3), labels).map(g => g.title), ['Negoziati commerciali', ''])
  assert.deepEqual(sectionGroups(entries.slice(0, 2), labels), [{ title: '', items: entries.slice(0, 2) }])
  assert.equal(sectionInput({ ...state, articles: [...articles].reverse() }).version, saved.sections.version)
})

test('Untrusted labels, repeated or unknown IDs cannot duplicate, lose or invent a story', async () => {
  const input = sectionInput(state)
  input.headlines.slice(0, 3).forEach(h => { h.hint = 'Una vicenda comune' })
  const result = await categorize({ generate: async () => ({ groups: [
    { title: 'https://example.org', ids: [0, 1] }, { title: 'Sport', ids: [1, 4] },
    { title: 'Da scartare', ids: [0, 0, '1', -1, 9] },
    { title: 'Tema comune', ids: [0, 1] }, { title: 'Altro tema', ids: [1, 3, 4] }
  ] }) }, input, { exclude: 'Sport' }, [])
  assert.deepEqual(input.keys.map(k => result.labels[k]), ['Tema comune', 'Tema comune', 'Tema comune', 'Altro tema', 'Altro tema', undefined])
  const displayed = sectionGroups(entries, result.labels).flatMap(g => g.items)
  assert.equal(displayed.length, entries.length)
  assert.equal(new Set(displayed).size, entries.length)
})

test('A late classification cannot overwrite a newer edition and per-tag labels still work without it', async () => {
  const wait = Promise.withResolvers()
  const news = createNews({ load: () => structuredClone(state), persist() {},
    engine: () => ({ generate: () => wait.promise }) })
  const job = news.organize()
  news.configure({ ...settings, tags: [tags[0]] })
  wait.resolve({ groups: [{ title: 'Etichetta superata', ids: [0, 1] }] })
  await job
  assert.equal(news.view().sections, undefined)
  assert.equal(news.view().organizing, false)
  const copy = structuredClone(entries)
  copy[0].parts[0].clip.section = 'Incontro bilaterale'
  copy[2].parts[0].clip.section = 'incontro bilaterale'
  assert.deepEqual(sectionGroups(copy)[0].items, [copy[0], copy[2]])
})

const fresh = tag => story(tag.name, Array.from({ length: 6 }, (_, id) => 'Notizia ' + tag.name + ' ' + id))

function sections(headlines, page) {
  const ids = headlines.filter(h => h.page === page).map(h => h.id)
  return { groups: [], panels: [{ page, sections: [
    { title: 'Politica interna', ids: ids.slice(0, 3) },
    { title: 'Accordi internazionali', ids: ids.slice(3) }
  ] }] }
}

test('A single tag stays in loading until its sections and headlines can be published together', async () => {
  const wait = Promise.withResolvers(), started = Promise.withResolvers()
  let calls = 0
  const news = createNews({ load: () => structuredClone(state), persist() {}, account: () => ({ version: 1 }),
    engine: () => ({ generate: async (_, { headlines }) => {
      calls++
      started.resolve()
      await wait.promise
      return sections(headlines, 0)
    } }), recap: async ({ tag }) => fresh(tag) })
  const job = news.refresh(tags[0].name)
  await started.promise
  const pending = newsPayload(news.view())
  assert.equal(pending.updating, true)
  assert.deepEqual(pending.waiting, ['Esteri'])
  assert.equal(pending.active[0].progress.stage, 'categorize')
  assert.ok(pending.articles.every(a => a.tag === 'Economia'))
  assert.deepEqual(news.view().articles, articles)
  assert.equal(news.view(pending.revision).progressOnly, true)
  wait.resolve()
  await job
  const complete = newsPayload(news.view(pending.revision))
  assert.equal(complete.updating, false)
  assert.equal(complete.organizing, false)
  const items = rankNews(complete.articles.filter(item => item.tag === 'Esteri'))
  assert.deepEqual(newsPage(items, complete.sections.panels, 'Esteri').map(g => g.items.length), [3, 3])
  await news.organize()
  await news.refresh('Esteri')
  assert.equal(calls, 1)
})

test('Parallel tabs keep independent section labels even when classification finishes in reverse order', async () => {
  const gates = tags.map(() => Promise.withResolvers()), started = tags.map(() => Promise.withResolvers())
  const published = Promise.withResolvers()
  const news = createNews({ load: () => structuredClone(state), account: () => ({ version: 1 }),
    persist: (_, data) => { if (data.articles[0].tag === 'Economia') published.resolve() },
    recap: async ({ tag }) => fresh(tag),
    engine: () => ({ generate: async (_, { headlines }) => {
      const page = headlines.find(h => h.page !== undefined).page
      started[page].resolve()
      await gates[page].promise
      return sections(headlines, page)
    } }) })
  const job = news.refresh()
  await Promise.all(started.map(s => s.promise))
  assert.deepEqual(newsPayload(news.view()).articles, [])
  gates[1].resolve()
  await published.promise
  const interim = newsPayload(news.view())
  assert.deepEqual(interim.waiting, ['Esteri'])
  assert.equal(interim.articles.length, 6)
  assert.ok(interim.articles.every(a => a.tag === 'Economia' && interim.sections.panels[a.id]))
  gates[0].resolve()
  await job
  const done = newsPayload(news.view())
  assert.equal(Object.keys(done.sections.panels).length, 12)
  for (const item of interim.articles) assert.equal(done.sections.panels[item.id], interim.sections.panels[item.id])
  assert.equal(done.sections.version, sectionInput(news.view()).version)
})

test('A classifier outage releases the topic with its own section hints and no late redraw', async () => {
  const next = fresh(tags[0])
  next.clips.forEach((clip, i) => { clip.section = i < 3 ? 'Tema locale' : 'Tema estero' })
  const news = createNews({ load: () => structuredClone(state), persist() {}, account: () => ({ version: 1 }),
    engine: () => ({ generate: async () => { throw Error('offline') } }), recap: async () => next })
  await news.refresh('Esteri')
  const complete = newsPayload(news.view())
  assert.equal(complete.updating, false)
  assert.equal(complete.organizing, false)
  const items = rankNews(complete.articles.filter(item => item.tag === 'Esteri'))
  assert.deepEqual(newsPage(items, complete.sections.panels, 'Esteri').map(g => g.items.length), [3, 3])
})

test('Classify the full tag independently of the eight newest front-page stories', async () => {
  const rows = tags.map(tag => story(tag.name, Array.from({ length: 12 }, (_, i) => 'Titolo ' + i)))
  const input = sectionInput({ settings, articles: rows })
  const { headlines, keys } = input
  assert.equal(headlines.length, 24)
  assert.equal(headlines.filter(row => row.front).length, 8)
  const indices = page => headlines.filter(row => row.page === page).map(row => row.id)
  const a = indices(0), b = indices(1)
  assert.equal(a.length, 12)
  assert.ok(headlines.filter(row => row.front).every(row => Number(row.title.split(' ')[1]) >= 8))
  const front = headlines.filter(row => row.front).map(row => row.id)
  const result = await categorize({ generate: async () => ({
    groups: [{ title: 'Apertura', ids: front }, { title: 'Fuori pagina', ids: [...a, ...b] }],
    panels: [{ page: 0, sections: [
      { title: 'Mescolate', ids: [a[1], b[0]] },
      { title: 'Prima sezione', ids: a.slice(0, 3) },
      { title: 'Seconda sezione', ids: a.slice(3) }
    ] }]
  }) }, input, {}, [])
  assert.equal(Object.keys(result.labels).length, 8)
  assert.ok(front.every(id => result.labels[keys[id]] === 'Apertura'))
  assert.deepEqual(a.map(id => result.panels[keys[id]]), Array(3).fill('Prima sezione').concat(Array(9).fill('Seconda sezione')))
  assert.ok(b.every(id => !result.panels[keys[id]]))
})

test('Two related stories form a group even when a third is unrelated', async () => {
  const next = story('Esteri', ['Prima', 'Seconda', 'Terza'])
  const news = createNews({ load: () => ({ settings: { ...settings, tags: [tags[0]] }, articles: [] }),
    account: () => ({ version: 1 }), persist() {}, recap: async () => next,
    engine: () => ({ generate: async (_, { headlines }) => {
      const ids = headlines.filter(h => h.title !== 'Seconda').map(h => h.id)
      return { groups: [], panels: [{ page: 0, sections: [{ title: 'Vertice europeo', ids }] }] }
    } }) })
  await news.refresh('Esteri')
  const complete = newsPayload(news.view())
  const groups = newsPage(rankNews(complete.articles), complete.sections.panels, 'Esteri')
  assert.deepEqual(groups.map(g => g.title), ['Vertice europeo', ''])
  assert.deepEqual(groups.map(g => g.items.map(i => i.title)), [['Terza', 'Prima'], ['Seconda']])
})
