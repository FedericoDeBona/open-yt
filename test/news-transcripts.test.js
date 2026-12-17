import test from 'node:test'
import assert from 'node:assert/strict'
import { newsTranscriptFallback } from '../src/news-transcripts.js'
import { makeEdition } from '../src/news.js'

const id = 'public_ID-1'
const cues = [{ start: 0, end: 4, text: 'Prima frase' }, { start: 58, end: 60, text: 'Fine' }]
const transcript = [{ text: 'Prima frase', start: 0.1, duration: 3.5 }, { text: 'Fine', start: 58, duration: 2 }]
const backup = (videoId = id) => Response.json({
  ok: true, videoId, transcript: transcript.map(({ text, start, duration }) => ({ text, start, dur: duration }))
})

test('Only public video IDs reach anonymous News endpoints, sharing requests and caching successes', async () => {
  let calls = 0, now = 0
  const get = newsTranscriptFallback({ now: () => now, request: async (url, options) => {
    calls++
    assert.equal(url, 'https://api.freetranscriptapi.com/v1/transcript?video_url=' + id)
    assert.equal(options.headers, undefined)
    assert.equal(options.redirect, 'error')
    return Response.json({ transcript })
  } })
  assert.equal(await get('bad&token=secret', 60), null)
  const [a, b] = await Promise.all([get(id, 60), get(id, 60)])
  assert.deepEqual(a.cues, cues)
  assert.equal(b, a)
  assert.equal(await get(id, 60), a)
  assert.equal(calls, 1)
  now += 6 * 3600000
  assert.deepEqual((await get(id, 60)).cues, cues)
  assert.equal(calls, 2)
})

test('Retry-After suspends only the limited service, then restores its priority', async () => {
  let now = 0, primary = 0, secondary = 0
  const get = newsTranscriptFallback({ now: () => now, request: async (url, options) => {
    if (url.startsWith('https://api.freetranscriptapi.com/')) {
      if (++primary === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '300' } })
      return Response.json({ transcript })
    }
    secondary++
    assert.equal(url, 'https://transcribeyoutube.com/api/transcript')
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
    assert.equal(options.method, 'POST')
    const value = JSON.parse(options.body)
    const key = value.url.slice(-11)
    assert.deepEqual(value, { url: 'https://www.youtube.com/watch?v=' + key })
    return backup(key)
  } })
  assert.deepEqual((await get(id, 60)).cues, cues)
  now = 299999
  assert.equal((await get('public_ID-2', 60)).provider, 'TranscribeYouTube')
  now++
  assert.equal((await get('public_ID-3', 60)).provider, 'FreeTranscriptAPI')
  assert.deepEqual([primary, secondary], [2, 2])
})

test('Partial, malformed, oversized, mismatched and unavailable responses fail closed', async () => {
  for (const bad of [() => Response.json({ transcript: transcript.slice(0, 1) }), () => new Response('html'),
    () => new Response(' '.repeat(1500001)), () => Response.json({ transcript: transcript.toReversed() }),
    () => backup('public_ID-2'), () => { throw Error('timeout') }]) {
    let calls = 0
    const get = newsTranscriptFallback({ request: async () => ++calls === 1 ? bad() : backup() })
    assert.equal((await get(id, 60)).provider, 'TranscribeYouTube')
    assert.equal(calls, 2)
  }
  const empty = newsTranscriptFallback({ request: async () => Response.json({ transcript: [] }) })
  assert.equal(await empty(id, 60), null)
})

test('Free request budgets are enforced across videos and recover as the window rolls', async () => {
  let now = 0, primary = 0, backupCalls = 0
  const get = newsTranscriptFallback({ now: () => now, request: async (url, options) => {
    if (options.method === 'POST') backupCalls++
    else primary++
    return new Response(null, { status: 404 })
  } })
  await Promise.all(Array.from({ length: 28 }, (_, n) => get(String(n).padStart(11, '0'), 60)))
  assert.deepEqual([primary, backupCalls], [20, 5])
  now = 60000
  await get(id, 60)
  assert.deepEqual([primary, backupCalls], [20, 6])
  now = 3600000
  await get(id, 60)
  assert.deepEqual([primary, backupCalls], [21, 7])
})

test('News prefers YouTube and never sends untranscribed public video descriptions to synthesis', async () => {
  const renderer = { videoId: id, title: { simpleText: 'Un annuncio' }, ownerText: 'Editore', lengthText: '1:00' }
  const contents = [{ richItemRenderer: { content: { videoRenderer: renderer } } }]
  const shelf = { richSectionRenderer: { content: { richShelfRenderer: { title: 'Notizie su Scienza', contents } } } }
  const feed = async () => ({ twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: {
    selected: true, content: { richGridRenderer: { contents: [shelf] } }
  } }] } })
  let calls = 0, syntheses = 0
  const args = { feed, index: async () => async () => [], account: { transcript: async () => ({ cues }) },
    fallback: async (key, duration) => {
      calls++
      assert.equal(key, id)
      assert.equal(duration, 60)
      return { cues }
    },
    ai: { generate: async (_, data) => {
      if (data.headlines) return { events: [{ items: [0], topic: 'Scienza' }] }
      syntheses++
      assert.deepEqual(data.groups[0].videos[0].cues, [[0, 'Prima frase'], [58, 'Fine']])
      return { articles: [{ group: 0, title: 'Titolo', summary: 'Testo' }] }
    } }
  }
  await makeEdition(args)
  assert.equal(calls, 0)
  args.account.transcript = async () => { throw Object.assign(Error(), { code: 'caption_limit' }) }
  await makeEdition(args)
  assert.equal(calls, 1)
  args.fallback = async () => null
  await assert.rejects(makeEdition(args))
  assert.equal(syntheses, 2)
})

test('An unavailable transcript cannot create a topic roundup from release articles', async () => {
  const title = 'Una nuova tecnica per la stampa tridimensionale'
  const source = { title, url: 'https://www.ansa.it/scienza/prova', text: title }
  const lookup = async () => [source]
  lookup.headlines = [{ ...source, time: Date.now(), tags: new Set(['stampa']) }]
  const edition = await makeEdition({
    feed: async () => ({}), index: async () => lookup, settings: { interests: 'Stampa' },
    search: async (_, __, weekly) => weekly ? [{ id, title, author: 'A', duration: 60 }] : [],
    account: { transcript: async () => { throw Error('limited') } },
    fallback: async () => null,
    ai: { generate: async (_, data) => {
      if (data.titles) return { selected: data.titles }
      if (data.headlines) return { events: [{ items: [0], topic: 'Stampa' }] }
      if (data.groups) return { articles: [{ group: 0, title, summary: title, collection: 'Stampa', release: 'Stampa',
        sources: [{ id: 0, quote: title }] }] }
      return { italian: ['stampa'], roundup: { topic: 'Stampa', category: 'Scienza', italian: ['stampa'] } }
    } }
  })
  assert.equal(edition.articles.length, 1)
  assert.equal(edition.articles[0].clips, undefined)
  assert.deepEqual(edition.articles[0].videos, [])
})
