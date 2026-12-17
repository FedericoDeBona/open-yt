import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews, makeTagRecap, normalizeTags } from '../src/news.js'
import { newsTags, taggedStories } from '../public/news.js'

const tags = normalizeTags([{ name: ' Ricerca ', queries: 'spazio, ricerca, spazio', scope: 'Scoperte recenti' },
  { name: 'Città', theme: 'Locali' }])
const settings = { mode: 'manual', times: ['09:00'], hours: 2, engine: 'default', tags }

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
    duration: 40, author: 'Laboratorio' }))
  const story = await makeTagRecap({
    settings: { ...settings, exclude: 'Sport' }, tag: tags[0], rules: [], previous: [], now: 100,
    index: async () => async () => [], documents: async () => [],
    search: async (...args) => { calls.push(args); return [...videos, { id: 'skip', title: 'Sport' }] },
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
  assert.equal(story.clip.videoId, videos[1].id)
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
