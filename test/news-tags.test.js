import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews, makeTagRecap, newsPayload, normalizeTags } from '../src/news.js'
import { newsTags, taggedStories, tagFeed } from '../public/news.js'

const tags = normalizeTags([{ name: ' Ricerca ', queries: 'spazio, ricerca, spazio', scope: 'Scoperte recenti' },
  { name: 'Città', theme: 'Locali' }])
const settings = { mode: 'manual', times: ['09:00'], hours: 2, engine: 'default', tags }

test('Configured tags show recaps without appending or falling back to old standalone articles', () => {
  const [tag, other] = tags
  const old = { tag: tag.name, title: 'Articolo precedente' }
  const recap = { tag: tag.name, clips: [{ model: 'Aurora' }] }
  const listing = { tag: other.name, listing: true, clips: [{ model: 'Orbite' }] }
  const edition = { settings, articles: [old, recap, listing] }
  assert.deepEqual(tagFeed(edition, tag), [recap])
  assert.deepEqual(tagFeed(edition, other), [listing])
  const draft = { ...recap, provisional: true }
  assert.deepEqual(tagFeed({ ...edition, draft }, tag), [draft])
  assert.deepEqual(tagFeed({ ...edition, articles: [old] }, tag), [])
  assert.deepEqual(tagFeed({ settings: {}, articles: [old] }, tag), [old])
  assert.deepEqual(edition.articles, [old, recap, listing])
})

test('The News bar uses the saved tags in order, even when a topic has no recap yet', () => {
  assert.deepEqual(newsTags({ settings, articles: [] }).map(t => t.name), ['Ricerca', 'Città'])
  assert.equal(tags[0].queries, 'spazio, ricerca')
  assert.equal(tags[1].queries, 'Città')
  const local = { title: 'Città, nuovi mezzi', local: true }
  const stories = [local, { title: 'Altra zona', local: true }, { tag: 'Ricerca', title: 'Città', local: true }]
  assert.deepEqual(taggedStories(stories, tags[1]), [local])
  assert.deepEqual(taggedStories(stories, tags[0]), [stories[2]])
  for (const bad of [[], [null], [{ name: 'x', queries: 'a@b.c' }], [{ name: 'Salvate' }],
    [{ name: 'a' }, { name: 'A' }], [{ name: 'a', queries: 'a,b,c,d,e' }]]) {
    assert.throws(() => normalizeTags(bad), { status: 400 })
  }
})

test('A weekly recap reads unique search results including repeated authors and skips missing subtitles', async () => {
  const calls = [], read = []
  const text = 'Aurora misura le nuove orbite con grande precisione'
  const videos = Array.from({ length: 9 }, (_, i) => ({ id: '0123456789' + i, title: 'Aurora ' + i,
    duration: 40, views: 10000, author: 'Laboratorio' }))
  const story = await makeTagRecap({
    settings: { ...settings, exclude: 'Sport' }, tag: tags[0], rules: [], previous: [], now: 100,
    index: async () => async () => [], documents: async () => [],
    search: async (...args) => { calls.push(args); return [...videos, { id: 'skip', title: 'Sport', views: 50000 }] },
    account: { transcript: async id => {
      read.push(id)
      return id === videos[0].id ? null : { cues: [{ start: 5, text }] }
    } },
    ai: { generate: async (_, data) => {
      if (data.items) return { decisions: [{ id: 0, keep: true }] }
      if (data.findings) return { stories: [{ best: 0 }] }
      assert.equal(data.videos.length, 8)
      assert.ok(data.videos.every(v => v.cues[0][1] === text))
      return { clips: [{ video: 1, start: 5, end: 15, model: 'Aurora', feature: 'Orbite', novelty: 'Nuove misure', evidence: text }] }
    } }
  })
  assert.deepEqual(calls, [['spazio', false, true], ['ricerca', false, true]])
  assert.deepEqual(read, videos.map(v => v.id))
  assert.equal(story.tag, tags[0].name)
  assert.equal(story.transcribed, 8)
  assert.equal(story.compared, 9)
  assert.equal(story.clips[0].videoId, videos[1].id)
  assert.equal(story.videos[0].cues, undefined)
})

test('Manual updates replace only one tag, failed searches retain results, and scheduling covers all tags', async () => {
  const calls = []
  const story = tag => ({ id: tag, tag, title: tag, videos: [], sources: [] })
  const store = { settings, articles: [story('Città')] }
  const news = createNews({
    account: () => ({ version: 1 }), engine: () => ({}), load: () => store, persist() {},
    recap: async ({ tag }) => {
      calls.push(tag.name)
      if (tag.name === 'Città') throw new Error('offline')
      return story(tag.name)
    }
  })
  assert.throws(() => news.refresh('Other'), { status: 400 })
  const request = news.refresh('Ricerca')
  assert.equal(news.view().activeTag, 'Ricerca')
  await request
  assert.deepEqual(calls, ['Ricerca'])
  assert.equal(news.view().articles.length, 2)
  await news.refresh()
  assert.deepEqual(calls, ['Ricerca', 'Ricerca', 'Città'])
  assert.equal(news.view().articles.length, 2)
  assert.match(news.view().warning, /Città/)
  news.configure({ ...settings, tags: [tags[1]] })
  assert.deepEqual(news.view().articles, [story('Città')])
})

test('News counts Apify requests across tags in the current refresh and resets on the next one', async () => {
  let useApify = true
  const news = createNews({
    account: () => ({ version: 1 }), engine: () => ({}), load: () => ({ settings, articles: [] }), persist() {},
    recap: async ({ onApify }) => {
      if (useApify) onApify()
      throw new Error('offline')
    }
  })
  const job = news.refresh()
  assert.equal(news.view().apifyRequests, 1)
  await job
  assert.equal(news.view().apifyRequests, 2)
  useApify = false
  await news.refresh('Ricerca')
  assert.equal(news.view().apifyRequests, undefined)
})

test('A tag publishes reviewed passages while other batches are running, without saving a partial edition', async () => {
  const spoken = 'Aurora misura le nuove orbite con grande precisione'
  const video = { id: '01234567890', title: 'Aurora', views: 10000, duration: 1200 }
  const old = { id: 'previous', tag: 'Ricerca', title: 'Precedente', sources: [], videos: [] }
  const store = { settings: { ...settings, exclude: 'Sport' }, articles: [old] }
  const ready = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const stages = new Set()
  const persisted = []
  const news = createNews({
    account: () => ({ version: 1, transcript: async () => ({ cues: Array.from({ length: 950 }, (_, start) =>
      ({ start, text: start === 4 ? spoken : 'Il relatore prosegue con la presentazione.' })) }) }),
    load: () => store, persist: (_, state) => persisted.push(structuredClone(state)),
    search: async () => [video],
    recap: args => makeTagRecap({ ...args, index: async () => async () => [], documents: async () => [],
      progress(status, draft) {
        stages.add(status.stage)
        args.progress(status, draft)
        if (draft) ready.resolve()
      }
    }),
    engine: () => ({ generate: async (_, data) => {
      if (data.items) return { decisions: data.items.map(item => ({ id: item.id, keep: item.title !== 'Aurora · Esclusa' })) }
      if (data.findings) return { stories: [{ best: 0 }] }
      if (data.videos[0].cues[0][0]) {
        await resume.promise
        return { clips: [] }
      }
      const clip = { video: 0, model: 'Aurora', novelty: 'Nuove misure', start: 4, end: 15, feature: 'Orbite', evidence: spoken }
      return { clips: [clip, { ...clip, start: -1, feature: 'Esclusa' }] }
    } })
  })
  const job = news.refresh('Ricerca')
  await ready.promise
  const view = news.view()
  assert.equal(view.updating, true)
  assert.equal(view.progress.stage, 'extract')
  assert.equal(view.progress.done, 1)
  assert.ok(view.progress.total > 1)
  assert.deepEqual(view.articles, [old])
  assert.equal(view.draft.tag, 'Ricerca')
  assert.deepEqual(view.draft.clips.map(c => c.model), ['Aurora · Orbite'])
  assert.equal(view.draft.videos[0].id, video.id)
  assert.equal(view.draft.videos[0].cues, undefined)
  resume.resolve()
  await job
  assert.deepEqual([...stages], ['search', 'captions', 'sources', 'extract', 'compare', 'review'])
  assert.equal(news.view().articles[0].clips[0].start, undefined)
  assert.equal(news.view().draft, undefined)
  assert.equal(news.view().progress, undefined)
  assert.ok(persisted.every(state => !state.draft && !state.progress && !state.articles.some(a => a.provisional)))
})

test('A failed tag update clears its preview and restores the last complete recap', async () => {
  const story = { id: 'previous', tag: 'Ricerca', title: 'Precedente', sources: [], videos: [] }
  const news = createNews({
    account: () => ({ version: 1 }), engine: () => ({}), load: () => ({ settings, articles: [story] }), persist() {},
    recap: async ({ progress }) => {
      progress({ stage: 'compare' }, { ...story, title: 'Anteprima' })
      throw new Error('offline')
    }
  })
  const job = news.refresh('Ricerca')
  assert.equal(news.view().draft.title, 'Anteprima')
  await job
  assert.equal(news.view().draft, undefined)
  assert.equal(news.view().progress, undefined)
  assert.deepEqual(news.view().articles, [story])
})

test('News exposes individual cards and never opens a whole tag as an article', async () => {
  const sources = [{ url: 'https://www.esa.int/one' }, { url: 'https://www.nasa.gov/two' }]
  const collection = { id: 'batch', title: 'Whole edition', summary: 'Aggregate', tag: tags[0].name, fetched: 100,
    sources, videos: [], clips: [
      { model: 'Aurora', label: 'New orbit', source: sources[0] },
      { model: 'Nebula', label: 'New images', source: sources[1] }
    ] }
  const news = createNews({ load: () => ({ settings, articles: [collection] }), persist() {} })
  const view = news.view()
  const response = newsPayload(view)
  assert.deepEqual(response.articles.map(item => item.title), ['Aurora', 'Nebula'])
  assert.deepEqual(response.articles.map(item => item.parts[0].sources), [[sources[0]], [sources[1]]])
  assert.equal(response.articles[1].parts[0].photo, '/api/news/photo/batch/1')
  assert.equal(response.articles[1].fetched, 100)
  assert.doesNotMatch(JSON.stringify(response), /Whole edition|Aggregate/)
  assert.equal(view.articles[0].clips.length, 2)
  assert.throws(() => news.feedback({ id: collection.id, action: 'hide' }), { status: 400 })
  await assert.rejects(news.ask({ id: collection.id, question: 'What happened?' }), { status: 400 })
  const progress = { progressOnly: true, active: [] }
  assert.equal(newsPayload(progress), progress)
})

test('Only empty tags use checked previews and no raw draft reaches the reader', () => {
  const batch = (tag, model) => ({ id: model, tag, title: 'Batch', sources: [], videos: [], clips: [{ model, label: model }] })
  const articles = [batch(tags[0].name, 'Published')]
  const active = tags.map(tag => ({ tag: tag.name, progress: { stage: 'extract' },
    draft: { ...batch(tag.name, 'Preview ' + tag.name), provisional: true } }))
  const data = newsPayload({ settings, articles, active, draft: active[0].draft })
  assert.deepEqual(data.articles.map(i => i.title), ['Published', 'Preview Città'])
  assert.equal(data.articles[1].provisional, true)
  assert.ok(!('draft' in data) && data.active.every(job => !('draft' in job)))
  assert.deepEqual(data.active[0].progress, active[0].progress)
})
