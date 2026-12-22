import test from 'node:test'
import assert from 'node:assert/strict'
import { newsTranscriptFallback } from '../src/news-transcripts.js'

const apifyToken = 'dummy-test-only-token'
const id = 'public_ID-1'
const account = 'https://api.apify.com/v2/users/me'
const free = () => Response.json({ data: { plan: { id: 'FREE', monthlyBasePriceUsd: 0 } } })
const missing = () => new Response(null, { status: 404 })
const rows = videoId => Response.json([{ status: 'ok', videoId, segmentCount: 1,
  segments: [{ text: 'Una frase', start: 5, duration: 5 }] }])

test('No Apify calls without a key or when an anonymous provider already delivered captions', async () => {
  const calls = []
  const request = async url => {
    calls.push(url)
    return missing()
  }
  await newsTranscriptFallback({ request })(id, 10)
  assert.equal(calls.length, 5)
  await newsTranscriptFallback({ apifyToken, request: async url => {
    calls.push(url)
    return Response.json({ transcript: [{ text: 'Una frase', start: 5, duration: 5 }] })
  } })(id, 10)
  assert.equal(calls.length, 6)
  assert.equal(calls.some(url => url.includes('apify.com')), false)
})

test('Unconfirmed or paid plans prevent any Actor runs and logs do not include credentials', async () => {
  for (const response of [
    Response.json({ error: apifyToken }, { status: 401 }),
    Response.json({ data: {} }),
    Response.json({ data: { plan: { id: 'STARTER', monthlyBasePriceUsd: 39 } } })
  ]) {
    const reports = []
    const calls = []
    const get = newsTranscriptFallback({ apifyToken, request: async url => {
      if (!url.startsWith('https://api.apify.com/')) return missing()
      calls.push(url)
      return response
    } })
    let runs = 0
    assert.equal(await get(id, 10, (...args) => reports.push(args), () => runs++), null)
    assert.equal(runs, 0)
    assert.deepEqual(calls, [account])
    assert.deepEqual(reports.at(-1), ['Apify', response.ok ? 'free_plan_unconfirmed' : 'account_http_401'])
    assert.equal(JSON.stringify(reports).includes(apifyToken), false)
  }
})

test('Apify is last, capped, validates segments and never forwards credentials to anonymous sources', async () => {
  const calls = []
  let answer = rows
  const request = async (url, opts) => {
    calls.push({ url, opts })
    if (url === account) return free()
    if (url.startsWith('https://api.apify.com/')) return answer(new URL(JSON.parse(opts.body).videos[0]).searchParams.get('v'))
    return missing()
  }
  const get = newsTranscriptFallback({ apifyToken, request })
  const record = await get(id, 10)
  assert.equal(record.provider, 'Apify')
  assert.deepEqual(record.cues, [{ start: 5, end: 10, text: 'Una frase' }])
  assert.deepEqual(await get(id, 10), record)
  assert.equal(calls.length, 7)
  assert.equal(calls[5].url, account)
  for (const { url, opts } of calls) {
    assert.equal(url.includes(apifyToken), false)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers?.Authorization, new URL(url).hostname === 'api.apify.com' ? 'Bearer ' + apifyToken : undefined)
  }
  const last = calls.at(-1)
  assert.equal(new URL(last.url).pathname, '/v2/acts/openkrill~youtube-transcripts/run-sync-get-dataset-items')
  assert.equal(new URL(last.url).searchParams.get('maxTotalChargeUsd'), '0.003')
  assert.equal(last.opts.method, 'POST')
  assert.deepEqual(JSON.parse(last.opts.body), { videos: ['https://www.youtube.com/watch?v=' + id],
    languages: ['it', 'en'], outputFormat: 'segments' })
  answer = () => rows(id)
  assert.equal(await get('public_ID-2', 10), null)
  answer = () => new Response(null, { status: 402 })
  assert.equal(await get('public_ID-3', 10), null)
  const runCount = () => calls.filter(c => c.url.includes('apify.com')).length
  const used = runCount()
  await get('public_ID-4', 10)
  assert.equal(runCount(), used)
})

test('Only dispatched Actor runs notify each live consumer once, including failures but excluding cache hits', async () => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let runs = 0
  const get = newsTranscriptFallback({ apifyToken, request: async url => {
    if (url === account) return free()
    if (!url.startsWith('https://api.apify.com/')) return missing()
    runs++
    return runs === 1 ? finish.promise : missing()
  } })
  let news = 0, summaries = 0
  const onNews = () => { news++; started.resolve() }
  const onSummary = () => { summaries++ }
  const first = get(id, 10, undefined, onNews)
  await started.promise
  assert.equal(runs, 1)
  const shared = get(id, 10, undefined, onSummary)
  const same = get(id, 10, undefined, onNews)
  assert.deepEqual([news, summaries], [1, 1])
  finish.resolve(rows(id))
  await Promise.all([first, shared, same])
  assert.equal((await get(id, 10, undefined, onSummary)).provider, 'Apify')
  assert.deepEqual([runs, news, summaries], [1, 1, 1])
  assert.equal(await get('public_ID-2', 10, undefined, onNews), null)
  assert.deepEqual([runs, news, summaries], [2, 2, 1])
})

test('News stops only on explicit disabled captions for this video and rechecks after six hours', async () => {
  for (const host of ['transcribeyoutube.com', 'api.openkrill.app']) {
    let now = 0, calls = [], notices = 0
    const get = newsTranscriptFallback({ apifyToken, now: () => now, request: async url => {
      const current = new URL(url).hostname
      calls.push(current)
      if (current !== host) return missing()
      if (current === 'transcribeyoutube.com') {
        return Response.json({ videoId: id, error: 'NO_CAPTIONS', ok: false, transcript: [], languages: [] })
      }
      return Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [
        { videoId: id, status: 'error', error: { code: 'TranscriptsDisabled', retryable: false } }
      ] } } })
    } })
    const news = () => get(id, 10, undefined, () => notices++, true)
    assert.equal(await news(), null)
    assert.equal(calls.at(-1), host)
    calls = []
    now = 90_000
    await news()
    assert.deepEqual(calls, [])
    now = 6 * 3600000
    await news()
    assert.equal(calls.at(-1), host)
    assert.equal(notices, 0)
  }
})

test('Ambiguous, mismatched and retryable caption errors still allow the last fallback', async () => {
  for (const error of [{ videoId: id, retryable: true }, { videoId: 'public_ID-9', retryable: false }]) {
    const get = newsTranscriptFallback({ apifyToken, request: async url => {
      if (url === account) return free()
      if (url.startsWith('https://api.apify.com/')) return rows(id)
      if (url.includes('transcribeyoutube.com')) {
        return Response.json({ videoId: id, error: 'NO_CAPTIONS', ok: false, languages: ['es'] })
      }
      if (!url.includes('openkrill.app')) return missing()
      return Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [
        { videoId: error.videoId, status: 'error', error: { code: 'TranscriptsDisabled', retryable: error.retryable } }
      ] } } })
    } })
    let notices = 0
    assert.equal((await get(id, 10, undefined, () => notices++, true)).provider, 'Apify')
    assert.equal(notices, 1)
  }
})
