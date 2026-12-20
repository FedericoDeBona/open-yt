import test from 'node:test'
import assert from 'node:assert/strict'
import { bulletin, deskItems, newsUpdate } from '../public/news-model.js'
import { clipRange } from '../public/news-player.js'
import { createNews, makeTagRecap } from '../src/news.js'
import { groupHighlights } from '../src/news-highlights.js'

const tag = { name: 'Scienza', queries: 'stelle, universo' }
const settings = { mode: 'manual', times: ['08:00'], hours: 2, engine: 'default', tags: [tag] }
const video = { id: 'public_ID-0', title: 'Aurora', author: 'Orbita', views: 10000, duration: 90 }
const clip = { model: 'Aurora', headline: 'Aurora sulle Alpi', label: 'Guarda a nord. Picco alle 20.', videoId: video.id, start: 5, end: 22 }
const items = clips => deskItems({ videos: [video], sources: [], clips }, tag)

test('The bulletin keeps distinct timed excerpts, skips long or missing clips and does not add context', () => {
  const [lead] = items([clip])
  const list = items([{}, { start: 4, end: 90 }, { start: 22, end: 40 }, { start: 41, end: 100 }]
    .map((range, i) => ({ videoId: video.id, model: 'Clip ' + i, ...range })))
  assert.deepEqual(bulletin([lead, lead, ...list], new Map()).map(row => row.seconds), [17, 18])
  assert.deepEqual(clipRange(video, { ...clip, exact: true }), { start: 5, end: 22 })
})

test('An update reports changed sentences or new video coverage without conflating them', () => {
  const [first] = items([clip])
  const [updated] = items([{ ...clip, label: 'Guarda a nord. Picco alle 22.' }])
  assert.deepEqual(newsUpdate(updated, first.version), { index: 0, text: 'Picco alle 22.', earlier: clip.label })
  const other = { ...video, id: 'public_ID-1', author: 'Cielo' }
  const [covered] = deskItems({ videos: [video, other], sources: [], clips: [{ ...clip, videoIds: [other.id] }] }, tag)
  assert.equal(newsUpdate(covered, first.version).text, 'Nuovo video · Cielo')
  assert.equal(newsUpdate(covered, covered.version), undefined)
  assert.equal(newsUpdate(covered, 'corrupt'), undefined)
})

test('A link to a previous headline requires compatible evidence', async () => {
  const prior = [{ ...clip, model: 'Aurora · Prima stima' }]
  const current = [{ ...clip, model: 'Aurora · Seconda stima', label: 'Guarda a nord. Picco alle 22.' }]
  const ai = { generate: async () => ({ assignments: [{ id: 0, prior: 0, section: '' }] }) }
  const grouped = await groupHighlights(ai, current, tag.name, {}, [], prior)
  assert.equal(grouped[0].previousTitle, clip.headline)
  const other = await groupHighlights(ai, current, tag.name, {}, [], [{ model: 'Cometa', label: 'Annunciata la scoperta' }])
  assert.equal(other[0].previousTitle, undefined)
})

test('Two simultaneous tags have independent drafts and lightweight progress polls', async () => {
  const names = [tag, { name: 'Cinema' }, { name: 'Giochi' }]
  const unlock = Promise.withResolvers()
  const started = []
  const news = createNews({
    account: () => ({ version: 1 }), engine: () => ({}), load: () => ({ settings: { ...settings, tags: names }, articles: [] }),
    persist: (_, state) => assert.equal(state.active, undefined),
    async recap({ tag, progress }) {
      started.push(tag.name)
      const story = { id: tag.name, tag: tag.name, title: tag.name, clips: [clip], videos: [video], sources: [] }
      progress({ stage: 'extract' }, story)
      await unlock.promise
      return story
    }
  })
  const job = news.refresh()
  await Promise.resolve()
  const view = news.view()
  assert.deepEqual(started, ['Scienza', 'Cinema'])
  assert.deepEqual(view.active.map(j => j.draft.tag), started)
  const small = news.view(view.revision)
  assert.equal(small.progressOnly, true)
  assert.equal(small.articles, undefined)
  assert.equal(small.active[1].draft, undefined)
  unlock.resolve()
  await job
  const final = news.view(view.revision)
  assert.equal(final.articles.length, 3)
  assert.equal(final.active.length, 0)
  assert.equal(final.updating, false)
})

test('Queries and descriptions overlap, and successful extractions expire and respect account, scope and view count', async () => {
  let searches = 0, reads = 0, descriptions = 0, generated = 0, views = video.views
  const text = 'Aurora misura le nuove orbite con grande precisione'
  const extractions = new Map()
  const board = { url: 'https://i.ytimg.com/sb/example' }
  const firstSearch = Promise.withResolvers()
  const opts = { tag, settings, rules: [], previous: [], now: 1, extractions,
    async search(q) {
      searches++
      if (q === 'stelle') await firstSearch.promise
      else firstSearch.resolve()
      return [{ ...video, views }]
    },
    account: { version: 1, async transcript() {
      reads++
      await Promise.resolve()
      assert.equal(descriptions, reads)
      return { cues: [{ start: 5, text }] }
    } },
    describe: async () => { descriptions++; return { board } },
    index: async () => async () => [], documents: async () => [],
    ai: { generate: async (_, data) => {
      if (data.findings) return { stories: [{ best: 0 }] }
      generated++
      return { clips: [{ video: 0, start: 5, end: 18, model: 'Aurora', feature: 'Misure', novelty: 'Nuovi dati', evidence: text }] }
    } }
  }
  await makeTagRecap(opts)
  const cached = await makeTagRecap(opts)
  assert.equal(cached.videos[0].board, board)
  assert.equal(cached.transcribed, 1)
  assert.equal(searches, 4)
  assert.deepEqual([reads, generated], [1, 1])
  await makeTagRecap({ ...opts, tag: { ...tag, scope: 'Altre misure' } })
  await makeTagRecap({ ...opts, now: 1 + 4 * 3600000 })
  opts.account.version++
  await makeTagRecap(opts)
  assert.deepEqual([reads, generated], [4, 4])
  views = 9999
  await assert.rejects(makeTagRecap(opts), /10.000/)
  assert.equal(reads, 4)
})
