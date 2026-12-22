import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTagRecap, normalizeTags, createNews } from '../src/news.js'
import { citations, deskItems } from '../public/news-model.js'

const tag = { name: 'Scienza', queries: 'scienza, aurora' }
const settings = { mode: 'manual', times: ['08:00'], hours: 2, engine: 'default', tags: [tag] }
const video = { id: 'public_ID-0', title: 'Aurora sulle Alpi', duration: 180, author: 'Orbita', views: 10000 }
const headline = 'Aurora sulle Alpi'
const quote = 'Aurora visibile sulle Alpi dopo una tempesta solare'
const page = { url: 'https://www.ansa.it/aurora', title: headline, text: quote, time: 1000, tags: new Set(['aurora']) }
const article = { model: 'Aurora', headline, summary: quote, detail: 'Il picco è atteso nella notte.', refs: [{ id: 0, quote }] }
const lookup = Object.assign(async () => [page], { headlines: [page] })
const options = { tag, settings, rules: [], previous: [], now: 3000,
  search: async () => [], index: async () => lookup, account: {}, documents: async () => [],
  ai: { generate: async (_, data) => {
    if (data.web) return { articles: [article, { ...article, headline: 'Errore', refs: [{ id: 0, quote: 'Citazione inventata senza nessuna corrispondenza nel testo' }] }] }
    if (data.findings) return { stories: [{ best: 0, related: [1] }] }
    return { clips: [{ video: 0, model: 'Aurora', feature: headline, novelty: quote, start: 5, evidence: quote }] }
  } }
}

test('A tag can publish cited news and a draft with no YouTube results', async () => {
  let draft
  const story = await makeTagRecap({ ...options, progress: (_, partial) => { if (partial) draft = partial } })
  for (const result of [draft, story]) {
    assert.equal(result.clips.length, 1)
    assert.deepEqual(result.videos, [])
    const [item] = deskItems(result, tag)
    assert.equal(item.videoFirst, false)
    assert.equal(item.published, page.time)
    assert.equal(item.parts[0].clip.detail, article.detail)
    assert.deepEqual(citations(item.parts[0]).map(s => s.url), [page.url])
  }
})

test('Web-only drafts and final editions also omit demo steps even when cited', async () => {
  let draft
  const story = await makeTagRecap({ ...options, progress: (_, partial) => { if (partial) draft = partial },
    ai: { generate: async () => ({ articles: [
      { ...article, focus: 'esempio', headline: 'Un esempio' }, { ...article, focus: 'lancio' }
    ] }) } })
  for (const result of [draft, story]) {
    assert.deepEqual(result.clips.map(c => c.headline), [headline])
    assert.equal(result.clips[0].launch, true)
  }
})

test('Matching articles and videos share one headline, even with a web lead', async () => {
  const story = await makeTagRecap({ ...options, search: async () => [video],
    account: { transcript: async () => ({ cues: [{ start: 5, text: quote }] }) } })
  assert.equal(story.clips.length, 1)
  assert.equal(story.clips[0].detail, article.detail)
  assert.equal(story.clips[0].imageTime, 5)
  assert.equal(story.clips[0].videoId, video.id)
  assert.equal(story.clips[0].start, undefined)
  const [item] = deskItems(story, tag)
  assert.deepEqual(citations(item.parts[0]).map(s => s.url), [page.url, 'https://www.youtube.com/watch?v=' + video.id])
})

test('Video mode defaults, overrides and old story migration survive saving and reloading', () => {
  assert.deepEqual(normalizeTags([tag, { name: 'Film' }, { name: 'Xbox', theme: 'Videogiochi' },
    { name: 'Cinema', videoFirst: false }]).map(t => t.videoFirst), [false, true, true, false])
  assert.throws(() => normalizeTags([{ ...tag, videoFirst: 'true' }]), { status: 400 })
  let state = { settings, articles: [{ tag: tag.name, title: headline, clip: { start: 5 },
    sources: [], videos: [{ ...video, board: {} }], clips: [{ model: 'Aurora', label: quote, videoId: video.id,
      start: 5, end: 15, demo: true, passages: [{ videoId: video.id, start: 5 }] }] }] }
  const load = () => createNews({ engine: () => ({}), load: () => structuredClone(state), persist: (_, data) => { state = data } })
  load().configure({ ...settings, tags: [{ ...tag, videoFirst: true }] })
  const view = load().view()
  const [story] = view.articles
  assert.equal(deskItems(story, view.settings.tags[0])[0].videoFirst, true)
  assert.equal(story.clip, undefined)
  assert.deepEqual(story.videos, [video])
  assert.deepEqual(story.clips[0], { model: 'Aurora', label: quote, videoId: video.id, passages: [{ videoId: video.id }] })
})
