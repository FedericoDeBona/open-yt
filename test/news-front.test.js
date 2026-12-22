import test from 'node:test'
import assert from 'node:assert/strict'
import { citations, sourcesFor, deskItems, newsCardTitle, newsLead, newsUpdate } from '../public/news-model.js'
import { newsCache } from '../src/news-cache.js'
import { createNews, makeTagRecap, newsPayload } from '../src/news.js'
import { groupHighlights } from '../src/news-highlights.js'

const tag = { name: 'Scienza', queries: 'stelle, universo' }
const settings = { mode: 'manual', times: ['08:00'], hours: 2, engine: 'default', tags: [tag] }
const video = { id: 'public_ID-0', title: 'Aurora', author: 'Orbita', views: 10000, duration: 90 }
const clip = { model: 'Aurora', headline: 'Aurora sulle Alpi', label: 'Guarda a nord. Picco alle 20.', videoId: video.id, start: 5, end: 22 }
const items = clips => deskItems({ videos: [video], sources: [], clips }, tag)

test('Legacy timestamps never enter source links. Coverage counts publishers per fact', () => {
  const [lead] = items([clip])
  const part = lead.parts[0]
  part.sources = ['https://www.ansa.it/one', 'https://www.ansa.it/two', 'javascript:alert(1)'].map(url => ({ url }))
  assert.deepEqual(citations(part).map(c => c.url), ['https://www.ansa.it/one', 'https://www.ansa.it/two',
    'https://www.youtube.com/watch?v=' + video.id])
  assert.deepEqual(sourcesFor(lead).publishers, ['ansa.it', 'Orbita'])
})

test('A product launch leads over a better covered demo, keeping each claim with its own sources', () => {
  const demo = 'Aurora sposta una riunione a domani'
  const clips = [
    { model: 'Aurora', headline: demo, label: demo + '.', videoIds: [video.id, 'public_ID-1'] },
    { model: 'Aurora', headline: 'Aurora controlla il PC con la voce', label: 'Può gestire più finestre.', videoId: 'public_ID-2' }
  ]
  const videos = [video, { ...video, id: 'public_ID-1', author: 'Due' }, { ...video, id: 'public_ID-2', author: 'Tre' }]
  const [item] = deskItems({ videos, sources: [], clips }, { name: 'IA e modelli', theme: 'IA' })
  assert.equal(sourcesFor(item).index, 0)
  assert.equal(newsLead(item).index, 1) // edition from before the launch flag
  assert.equal(newsLead({ ...item, parts: [item.parts[0]] }).summary, '')
  clips[0].label = 'La funzione aggiorna anche gli inviti.'
  assert.equal(newsLead(item).index, 0)
  clips[1].launch = true
  const lead = newsLead(item, { index: 0, text: 'Nuova fonte' })
  assert.equal(lead.part.title, clips[1].headline)
  assert.equal(lead.summary, clips[1].label)
  assert.deepEqual(lead.part.videos, [videos[2]])
  assert.equal(item.parts.length, 2)
})

test('An update reports changed sentences or new video coverage without conflating them', () => {
  const [first] = items([clip])
  const [updated] = items([{ ...clip, label: 'Guarda a nord. Picco alle 22.' }])
  assert.deepEqual(newsUpdate(updated, first.version), { index: 0, text: 'Picco alle 22.', earlier: clip.label })
  const other = { ...video, id: 'public_ID-1', author: 'Cielo' }
  const [covered] = deskItems({ videos: [video, other], sources: [], clips: [{ ...clip, videoIds: [other.id] }] }, tag)
  assert.equal(newsUpdate(covered, first.version).text, 'Nuova fonte · Cielo')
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

test('Three concurrent tags share a queue with lightweight progress polls', async () => {
  const names = [tag, { name: 'Cinema' }, { name: 'Giochi' }, { name: 'Arte' }]
  const unlock = Promise.withResolvers()
  const first = Promise.withResolvers(), fourth = Promise.withResolvers()
  const started = []
  const news = createNews({
    account: () => ({ version: 1 }), engine: () => ({}), load: () => ({ settings: { ...settings, tags: names }, articles: [] }),
    persist: (_, state) => assert.equal(state.active, undefined),
    async recap({ tag, progress }) {
      started.push(tag.name)
      const story = { id: tag.name, tag: tag.name, title: tag.name, clips: [clip], videos: [video], sources: [] }
      progress({ stage: 'extract' })
      if (tag.name === 'Arte') fourth.resolve()
      await (tag.name === 'Cinema' ? first.promise : unlock.promise)
      return story
    }
  })
  const job = news.refresh()
  await Promise.resolve()
  const view = news.view()
  assert.deepEqual(started, ['Scienza', 'Cinema', 'Giochi'])
  assert.deepEqual(view.waiting, [...started, 'Arte'])
  assert.deepEqual(view.active.map(j => j.tag), started)
  const small = news.view(view.revision)
  assert.equal(small.progressOnly, true)
  assert.equal(small.articles, undefined)
  assert.equal(small.active[1].draft, undefined)
  first.resolve()
  await fourth.promise
  const partial = newsPayload(news.view(view.revision))
  assert.deepEqual(partial.articles.map(item => item.tag), ['Cinema'])
  assert.deepEqual(partial.waiting, ['Scienza', 'Giochi', 'Arte'])
  unlock.resolve()
  await job
  const final = news.view(view.revision)
  assert.equal(final.articles.length, 4)
  assert.equal(final.active.length, 0)
  assert.equal(final.updating, false)
})

test('Queries and descriptions overlap, and successful extractions expire and respect account, scope and view count', async () => {
  let searches = 0, reads = 0, descriptions = 0, generated = 0, views = video.views
  const text = 'Aurora misura le nuove orbite con grande precisione'
  let disk
  const reopen = () => newsCache({ now: () => 1, load: () => disk, persist: (_, data) => { disk = data } })
  const extractions = reopen()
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
  extractions.flush()
  opts.extractions = reopen()
  const cached = await makeTagRecap(opts)
  assert.equal(cached.videos[0].board, undefined)
  assert.equal(cached.transcribed, 1)
  assert.equal(searches, 4)
  assert.deepEqual([reads, generated], [1, 1])
  await makeTagRecap({ ...opts, tag: { ...tag, scope: 'Altre misure' } })
  await makeTagRecap({ ...opts, now: 1 + 24 * 3600000 })
  opts.account.version++
  await makeTagRecap(opts)
  assert.deepEqual([reads, generated], [4, 4])
  views = 9999
  await assert.rejects(makeTagRecap(opts), /10.000/)
  assert.equal(reads, 4)
})

test('Video-first works use only their original titles on the card, preserving the full headline in the reader', () => {
  const title = 'iO: A New World II'
  const headline = 'Arriva ' + title + ' su PC a maggio'
  const story = { videos: [{ ...video, title: 'Tutti i trailer della settimana' }], sources: [],
    clips: [{ ...clip, model: title + ' · ' + headline, headline }] }
  for (const name of ['Videogiochi', 'Cinema e TV']) {
    const [item] = deskItems(story, { name })
    const { part } = newsLead(item)
    assert.equal(newsCardTitle(item, part), title)
    assert.equal(newsCardTitle(item, { ...part, videos: [] }), title)
    assert.equal(newsCardTitle({ ...item, videoFirst: false }, part), headline)
    assert.equal(part.title, headline)
  }
})

test('Other video-first cards use the original title of the selected video when available', () => {
  const [item] = items([clip])
  const part = item.parts[0]
  item.videoFirst = true
  part.videos.unshift({ ...video, id: 'public_ID-1', title: 'Other source' })
  assert.equal(newsCardTitle(item, part), video.title)
  assert.equal(newsCardTitle(item, { ...part, videos: [] }), clip.headline)
})
