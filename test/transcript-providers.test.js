import test from 'node:test'
import assert from 'node:assert/strict'
import { getCaptions, transcriptQueue } from '../src/transcript.js'
import { transcriptFallback } from '../src/transcript-providers.js'

const id = 'public_ID-1'
const cues = [{ start: 0, end: 4, text: 'Prima frase' }, { start: 58, end: 60, text: 'Fine' }]
const transcript = [{ text: 'Prima frase', start: 0.1, duration: 3.5 }, { text: 'Fine', start: 58, duration: 2 }]
const backup = (videoId = id) => Response.json({
  ok: true, videoId, transcript: transcript.map(({ text, start, duration }) => ({ text, start, dur: duration }))
})

test('Only public video IDs reach anonymous transcript endpoints, sharing requests and caching successes', async () => {
  let calls = 0, now = 0
  const get = transcriptFallback({ now: () => now, request: async (url, options) => {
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
  assert.deepEqual(await get(id, 60), a)
  assert.equal(calls, 1)
  now += 6 * 3600000
  assert.deepEqual((await get(id, 60)).cues, cues)
  assert.equal(calls, 2)
})

test('Retry-After suspends only the limited service, then restores its priority', async () => {
  let now = 0, primary = 0, secondary = 0
  const get = transcriptFallback({ now: () => now, request: async (url, options) => {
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
    const get = transcriptFallback({ request: async () => ++calls === 1 ? bad() : backup() })
    assert.equal((await get(id, 60)).provider, 'TranscribeYouTube')
    assert.equal(calls, 2)
  }
  const empty = transcriptFallback({ request: async () => Response.json({ transcript: [] }) })
  assert.equal(await empty(id, 60), null)
})

test('Free request budgets are enforced across videos and recover as the window rolls', async () => {
  let now = 0
  const calls = new Map()
  const get = transcriptFallback({ now: () => now, request: async url => {
    const host = new URL(url).hostname
    calls.set(host, (calls.get(host) || 0) + 1)
    return new Response(null, { status: 404 })
  } })
  await Promise.all(Array.from({ length: 28 }, (_, n) => get(String(n).padStart(11, '0'), 60)))
  assert.deepEqual(Object.fromEntries(calls), {
    'api.freetranscriptapi.com': 20, 'transcribeyoutube.com': 5, 'api.openkrill.app': 20,
    'scripthaul.com': 5, 'subtextapi.com': 2
  })
  now = 60000
  await get(id, 60)
  assert.deepEqual([...calls.values()], [20, 6, 21, 6, 2])
  now = 3600000
  await get(id, 60)
  assert.deepEqual([...calls.values()], [21, 7, 22, 7, 2])
})

const rpc = result => Response.json({ jsonrpc: '2.0', id: 1, result })
const krill = (videoId = id) => rpc({ structuredContent: { results: [
  { status: 'ok', videoId, segments: transcript, segmentCount: 2 }
] } })
const haul = (videoId = id) => rpc({ structuredContent: { video_id: id }, isError: false,
  content: [{ type: 'text', text: JSON.stringify({ format: 'scripthaul.cues.v1', video: { id: videoId },
    cueCount: 2, cues: transcript.map(({ start, duration, text }) => ({ start, end: start + duration, text })) }) }] })

test('Anonymous providers accept only timed responses for the requested ID and send no credentials', async () => {
  for (const [provider, host, answer] of [
    ['OpenKrill', 'api.openkrill.app', krill],
    ['ScriptHaul', 'scripthaul.com', haul],
    ['Subtext', 'subtextapi.com', () => Response.json({ video_id: id, segments: transcript })]
  ]) {
    const get = transcriptFallback({ request: async (url, options) => {
      if (new URL(url).hostname !== host) return new Response(null, { status: 404 })
      assert.equal(options.redirect, 'error')
      if (provider === 'Subtext') {
        assert.equal(url, 'https://subtextapi.com/api/v1/transcript?video=' + id + '&format=json')
        assert.equal(options.headers, undefined)
      } else {
        assert.equal(options.method, 'POST')
        assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Content-Type'])
        const body = JSON.parse(options.body)
        assert.equal(body.method, 'tools/call')
        assert.equal(body.params.name, 'get_transcript')
        assert.deepEqual(body.params.arguments, provider === 'OpenKrill'
          ? { video: id, languages: ['it', 'en'] } : { video_url: id, format: 'json', language: 'it' })
      }
      return answer()
    } })
    const record = await get(id, 60)
    assert.equal(record.provider, provider)
    assert.deepEqual(record.cues, cues)
  }
})

test('A mismatched transcript, partial delivery or paid response cannot supply captions', async () => {
  let payments = 0
  const get = transcriptFallback({ request: async url => {
    switch (new URL(url).hostname) {
      case 'api.openkrill.app': return krill('public_ID-9')
      case 'scripthaul.com': return haul('public_ID-9')
      case 'subtextapi.com':
        payments++
        return new Response(null, { status: 402 })
      default: return new Response(null, { status: 404 })
    }
  } })
  assert.equal(await get(id, 60), null)
  assert.equal(await get('public_ID-2', 60), null)
  assert.equal(payments, 1)
  const short = transcriptFallback({ request: async () => Response.json({ video_id: id, segments: transcript }) })
  assert.equal(await short(id, 600), null)
})

test('YouTube caption requests share results and honor Retry-After across restarts', async () => {
  let now = 1000000, stored, calls = 0
  const queue = transcriptQueue({ save: value => { stored = value }, now: () => now })
  const track = { base_url: 'https://www.youtube.com/api/timedtext?v=video', language_code: 'en' }
  const fetchLimit = onLimit => getCaptions('video', { captions: { caption_tracks: [track] } }, async () => {
    calls++
    return new Response(null, { status: 429, headers: { 'Retry-After': '300' } })
  }, { onLimit })
  const fetchVideo = async () => ({ cues: [1] })
  const cached = queue('account:video', fetchVideo)
  assert.deepEqual(await queue('account:video', assert.fail), await cached)
  const pending = [queue('account:a', fetchLimit), queue('account:b', fetchLimit)]
  await Promise.all(pending.map(task => assert.rejects(task, { code: 'caption_limit' })))
  assert.equal(calls, 1)
  assert.deepEqual(await queue('account:video', assert.fail), await cached)
  assert.equal(stored.all, now + 300000)
  const restarted = transcriptQueue({ load: () => stored, now: () => now })
  now += 299000
  await assert.rejects(restarted('account:c', fetchVideo), { code: 'caption_limit' })
  now += 2000
  assert.ok(await restarted('account:c', fetchVideo))
})
