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
  const videos = ['Aurora', 'Juno', 'Artemis'].map((title, i) => ({ id: 'public_ID-' + i, title, duration: 120 }))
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
  assert.equal(story.clip.start, 5)
  assert.equal(story.clip.demo, false)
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
