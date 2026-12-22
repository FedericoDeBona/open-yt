import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews } from '../src/news.js'
import { categorize, sectionInput } from '../src/news-sections.js'
import { deskItems, sectionGroups } from '../public/news-model.js'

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
  wait.resolve()
  await Promise.all(jobs)
  await news.organize()
  assert.equal(calls, 1)
  assert.equal(saved.settings.engine, 'luna')
  assert.deepEqual(saved.articles, articles)
  const { labels } = saved.sections
  const groups = sectionGroups(entries, labels, true)
  assert.deepEqual(groups.map(g => g.title), ['Negoziati commerciali', 'Politica interna', 'Economia'])
  assert.deepEqual(groups.flatMap(g => g.items), [0, 2, 3, 1, 4, 5].map(i => entries[i]))
  assert.deepEqual(sectionGroups(entries.slice(0, 3), labels).map(g => g.title), ['Negoziati commerciali', 'Altre notizie'])
  assert.deepEqual(sectionGroups(entries.slice(0, 2), labels), [])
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

test('A refresh can finish while the new edition is being categorized', async () => {
  const wait = Promise.withResolvers()
  const news = createNews({ load: () => structuredClone(state), persist() {}, account: () => ({ version: 1 }),
    engine: () => ({ generate: () => wait.promise }), recap: async () => articles[0] })
  await news.refresh(tags[0].name)
  assert.equal(news.view().updating, false)
  assert.equal(news.view().organizing, true)
  wait.resolve({ groups: [{ title: 'Nuova sezione', ids: [0, 1] }] })
  await news.organize()
  assert.equal(Object.keys(news.view().sections.labels).length, 2)
})

test('Classify only the popular cards, isolating each tab from the front page and other tabs', async () => {
  const rows = tags.map(tag => story(tag.name, Array.from({ length: 12 }, (_, i) => 'Titolo ' + i)))
  const input = sectionInput({ settings, articles: rows })
  const { headlines, keys } = input
  assert.equal(headlines.length, 12)
  assert.equal(headlines.filter(row => row.front).length, 8)
  const indices = page => headlines.filter(row => row.page === page).map(row => row.id)
  const a = indices(0), b = indices(1)
  assert.equal(a.length, 6)
  assert.ok(headlines.every(row => Number(row.title.split(' ')[1]) >= 6))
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
  assert.deepEqual(a.map(id => result.panels[keys[id]]), Array(3).fill('Prima sezione').concat(Array(3).fill('Seconda sezione')))
  assert.ok(b.every(id => !result.panels[keys[id]]))
})
