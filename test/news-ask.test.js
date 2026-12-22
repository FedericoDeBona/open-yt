import test from 'node:test'
import assert from 'node:assert/strict'
import { createNews, makeTagRecap } from '../src/news.js'
import { parseNewsNotes } from '../src/youtube-guide.js'

const text = 'Aurora pubblica nuove immagini della superficie della Luna'
const answer = 'NEWS|00:05|' + text
const tag = { name: 'Ricerca', queries: 'spazio' }

test('News accepts timed notes only in chronological order and within the video', () => {
  assert.deepEqual(parseNewsNotes(answer + '\nNEWS|1:00:15|' + text, 3700), [[5, text], [3615, text]])
  for (const invalid of [undefined, 'BREVE|Tema', answer + ' ' + answer, answer + ' https://example.org',
    answer.replace('00:05', '00:65'), answer.replace('00:05', '0:60:05')]) {
    assert.equal(parseNewsNotes(invalid, 7200), undefined)
  }
  assert.equal(parseNewsNotes(answer, 12), undefined)
  assert.equal(parseNewsNotes(answer, 4), undefined)
})

test('News asks first per video, falls back independently and keeps generated notes out of captions and sources', async () => {
  const videos = ['Aurora', 'Juno', 'Artemis'].map((title, i) => ({ id: 'public_ID-' + i, title, views: 10000, duration: 120 }))
  const calls = []
  let input, apify = 0
  const story = await makeTagRecap({
    tag, settings: {}, rules: [], previous: [], now: 1,
    search: async () => videos, index: async () => async () => [], documents: async () => [],
    account: {
      async askGuide(id, purpose) {
        calls.push([id, purpose])
        if (id === videos[2].id) throw Error('timeout')
        return id === videos[0].id ? answer : 'Testo privo di tempi'
      },
      async transcript(id) {
        calls.push([id, 'captions'])
        if (id === videos[1].id) return { cues: [{ start: 5, text: 'Juno misura il campo magnetico di Giove' }] }
      }
    },
    fallback: async (id, duration, report, onApify) => {
      calls.push([id, 'fallback'])
      onApify()
      return { cues: [{ start: 1, text: 'Artemis effettua una nuova prova di lancio' }] }
    },
    onApify: () => apify++,
    ai: { generate: async (_, data) => {
      if (data.findings) return { stories: data.findings.map(({ id }) => ({ best: id })) }
      input = data.videos
      const valid = { video: 0, model: 'Aurora', feature: 'Nuove immagini', novelty: 'Fotografie lunari',
        start: 5, end: 27, demo: text, evidence: text, source: 0, quote: text }
      return { clips: [
        { ...valid, feature: 'Tempo errato', start: 45, end: 62 },
        { ...valid, feature: 'Testo inventato', evidence: 'Aurora descrive anche le orbite dei satelliti' },
        valid
      ] }
    } }
  })
  const steps = videos.map(v => calls.filter(([id]) => id === v.id).map(([, step]) => step))
  assert.deepEqual(steps, [['news'], ['news', 'captions'], ['news', 'captions', 'fallback']])
  assert.equal(apify, 1)
  assert.deepEqual(input[0].notes, [[5, text]])
  assert.equal(input[0].cues, undefined)
  assert.ok(input.slice(1).every(v => v.cues.length && !v.notes))
  assert.equal(story.analyzed, 3)
  assert.equal(story.transcribed, 2)
  assert.equal(story.clips.length, 1)
  assert.equal(story.clip, undefined)
  assert.equal(story.clips[0].approximate, true)
  assert.deepEqual(story.sources, [])
  assert.equal(story.videos[0].notes, undefined)
})

test('A scheduled refresh shares a fixed News question across tags only for that refresh', async () => {
  const calls = []
  const settings = { mode: 'manual', engine: 'default', times: ['08:00'], hours: 3, tags: [tag, { name: 'Luna' }] }
  const news = createNews({
    account: () => ({ version: 1, async askGuide(id, purpose) { calls.push([id, purpose]); return answer } }),
    engine: () => ({}), load: () => ({ settings, articles: [] }), persist() {},
    recap: async ({ tag, account }) => {
      await account.askGuide('public_ID-0', 'news')
      return { id: tag.name, tag: tag.name, title: tag.name, videos: [], sources: [] }
    }
  })
  await news.refresh()
  assert.equal(news.view().articles.length, 2)
  assert.deepEqual(calls, [['public_ID-0', 'news']])
  await news.refresh(tag.name)
  assert.equal(calls.length, 2)
})

test('A slow video does not block the next reads or extraction, and final comparison waits for it', async () => {
  const slow = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const videos = Array.from({ length: 10 }, (_, n) => ({ id: 'public_ID-' + n, title: 'Aurora ' + n, views: 10000, duration: 60 }))
  const read = [], extracted = []
  let active = 0, peak = 0, compared = false
  const job = makeTagRecap({
    tag, settings: {}, rules: [], previous: [], now: 1,
    search: async () => videos, index: async () => async () => [], documents: async () => [],
    account: { async askGuide(id) {
      read.push(id)
      peak = Math.max(peak, ++active)
      if (id === videos[0].id) await slow.promise
      else await Promise.resolve()
      active--
      return answer
    } },
    ai: { generate: async (_, data) => {
      if (data.findings) {
        compared = true
        return { stories: [{ best: 0, related: [1] }] }
      }
      extracted.push(...data.videos.map(v => v.video))
      return { clips: [{ video: data.videos[0].video, model: 'Aurora', feature: 'Nuove immagini',
        novelty: 'Fotografie lunari', start: 5, end: 27, evidence: text }] }
    } },
    progress(status, partial) {
      assert.equal(partial, undefined)
      if (status.extracting && extracted.length) ready.resolve(status)
    }
  })
  const status = await ready.promise
  assert.equal(peak, 4)
  assert.equal(read.length, 10)
  assert.ok(status.extracting && status.done < status.total)
  assert.equal(compared, false)
  assert.ok(extracted.includes(1))
  slow.resolve()
  const story = await job
  assert.equal(compared, true)
  assert.equal(story.analyzed, 10)
  assert.deepEqual(extracted.sort(), videos.map((_, i) => i))
  assert.equal(story.clips[0].videoId, videos[0].id)
})

test('An incomplete model response retries smaller groups without repeating reads or accepting foreign video IDs', async () => {
  const calls = [], reads = []
  const videos = ['public_ID-0', 'public_ID-1'].map(id => ({ id, title: 'Aurora', views: 10000, duration: 60 }))
  const story = await makeTagRecap({
    tag, settings: {}, rules: [], previous: [], now: 1,
    search: async () => videos, index: async () => async () => [], documents: async () => [],
    account: { async askGuide(id) { reads.push(id); return answer } },
    ai: { generate: async (_, data) => {
      if (data.findings) return { stories: [{ best: 0 }] }
      calls.push(data.videos.map(v => v.video))
      if (data.videos.length > 1 || data.videos[0].video === 0) throw Object.assign(Error(), { code: 'model_error' })
      return { clips: [0, 1].map(video => ({ video, model: 'Aurora', feature: 'Nuove immagini',
        novelty: 'Fotografie lunari', start: 5, end: 27, evidence: text })) }
    } }
  })
  assert.deepEqual(reads, videos.map(v => v.id))
  assert.deepEqual(calls, [[0, 1], [0], [1]])
  assert.equal(story.incomplete, true)
  assert.deepEqual(story.clips[0].videoIds, [videos[1].id])
})
