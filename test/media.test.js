import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { relayMedia, resetStreams } from '../src/media.js'

const clientFetch = globalThis.fetch
const origin = 'https://first.googlevideo.com'
const next = 'https://next.googlevideo.com/file?signature=private'
const redirect = (location, status = 302) => new Response(null, { status, headers: { location } })
const partial = () => new Response('ab', {
  status: 206, headers: { 'content-range': 'bytes 10-11/1234', 'content-length': '2' }
})

async function setup(t, respond) {
  resetStreams()
  const upstream = t.mock.method(globalThis, 'fetch', respond)
  const log = t.mock.method(console, 'warn', () => {})
  const account = {
    preferAccount: true,
    getStream: t.mock.fn(async () => ({ url: origin + '/file', headers: { 'user-agent': 'Test' } }))
  }
  const app = express()
  app.get(['/:mode', '/:mode/:segment.m4s'], async (req, res) => {
    await relayMedia(req, res, 'example1234', req.params.mode, account)
  })
  app.use((error, req, res, next) => res.status(error.status || 500).end(error.code))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  const play = (mode = 'visual', method = 'GET') => clientFetch('http://127.0.0.1:' + server.address().port + '/' + mode, {
    method, headers: { range: 'bytes=10-11' }
  })
  return { play, upstream, account, log }
}

test('one HLS fragment maps to exactly one validated range on the CDN', async t => {
  const { play, upstream } = await setup(t, partial)
  const response = await play('audio/10-11.m4s')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-length'), '2')
  assert.equal(response.headers.get('content-range'), null)
  assert.equal(response.headers.get('content-type'), 'audio/mp4')
  assert.equal(await response.text(), 'ab')
  assert.equal(upstream.mock.calls[0].arguments[1].headers.range, 'bytes=10-11')
  assert.equal((await play('audio/not-a-range.m4s')).status, 416)
  assert.equal((await play('audio/12-13.m4s')).status, 502)
  assert.equal(upstream.mock.callCount(), 2)
})

test('a redirected video preserves byte ranges, signed URLs and playback headers', async t => {
  const destinations = [origin + '/file', next, 'https://next.googlevideo.com/part']
  const responses = [redirect(next), redirect('/part', 307), partial()]
  const { play, upstream, log } = await setup(t, () => responses.shift())
  const response = await play()
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), 'bytes 10-11/1234')
  assert.equal(response.headers.get('content-type'), 'video/mp4')
  assert.equal(await response.text(), 'ab')
  assert.deepEqual(upstream.mock.calls.map(call => call.arguments[0].href), destinations)
  for (const { arguments: [, options] } of upstream.mock.calls) {
    assert.equal(options.redirect, 'manual')
    assert.deepEqual(options.headers, { range: 'bytes=10-11', 'user-agent': 'Test', 'accept-encoding': 'identity' })
  }
  assert.equal(log.mock.callCount(), 0)
})

test('each redirect is validated before fetching and logs omit signed URLs', async t => {
  const invalid = [
    'http://first.googlevideo.com/file', 'https://first.googlevideo.com.example.org/',
    'https://user:pass@first.googlevideo.com/', 'https://first.googlevideo.com:8443/',
    '//example.org/file', 'https://[', ''
  ]
  const { play, upstream, log } = await setup(t, url => redirect(url.origin === origin ? next : invalid.shift()))
  const count = invalid.length
  for (let i = 0; i < count; i++) assert.equal((await play()).status, 502)
  assert.equal(upstream.mock.callCount(), count * 2)
  assert.equal(log.mock.callCount(), count)
  assert.deepEqual(log.mock.calls.map(call => call.arguments.slice(1)), [
    ...Array(count - 1).fill(['visual', 'media_url']), ['visual', 'media_redirect']
  ])
})

test('a redirect loop or a missing destination stops with a bounded error', async t => {
  const { play, upstream } = await setup(t, () => redirect(next, 308))
  const response = await play()
  assert.equal(response.status, 502)
  assert.equal(await response.text(), 'media_redirect')
  assert.equal(upstream.mock.callCount(), 6)
  upstream.mock.mockImplementation(() => new Response(null, { status: 301 }))
  assert.equal((await play()).status, 502)
  assert.equal(upstream.mock.callCount(), 7)
})

test('an expired redirected URL is renewed once and supports audio HEAD requests', async t => {
  const responses = [redirect(next, 301), new Response(null, { status: 403 }), redirect(next, 303), partial()]
  const { play, account } = await setup(t, () => responses.shift())
  const response = await play('audio', 'HEAD')
  assert.equal(account.getStream.mock.callCount(), 2)
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-type'), 'audio/mp4')
  assert.equal(response.headers.get('content-length'), '2')
  assert.equal(await response.text(), '')
})

test('a transient network error is retried once and a persistent failure stops', async t => {
  const { play, upstream } = await setup(t, () => new Response(null, { status: 503 }))
  upstream.mock.mockImplementationOnce(() => { throw new TypeError('fetch failed') })
  upstream.mock.mockImplementationOnce(partial, 1)
  assert.equal(await (await play('video')).text(), 'ab')
  assert.equal((await play('video')).status, 502)
  assert.equal(upstream.mock.callCount(), 4)
})

test('slow headers are retried within the original 15 second budget', async t => {
  const { play, upstream } = await setup(t, (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  // Keep the HTTP client's own connection timers on the real clock.
  const timer = globalThis.setTimeout
  const deadlines = []
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (![6000, 9000].includes(ms)) return timer(callback, ms, ...args)
    deadlines.push(ms)
    return timer(callback, 1, ...args)
  })
  const response = await play()
  assert.deepEqual(deadlines, [6000, 9000])
  assert.equal(response.status, 504)
  assert.equal(await response.text(), 'media_timeout')
  assert.equal(upstream.mock.callCount(), 2)
})

test('an unsatisfiable range stays a 416 after a redirect without another attempt', async t => {
  const { play, upstream } = await setup(t, () => new Response(null, {
    status: 416, headers: { 'content-range': 'bytes */8' }
  }))
  upstream.mock.mockImplementationOnce(() => redirect(next))
  const response = await play()
  assert.equal(response.status, 416)
  assert.equal(response.headers.get('content-range'), 'bytes */8')
  assert.equal(await response.text(), '')
  assert.equal(upstream.mock.callCount(), 2)
})

function interruptedResponse(signal) {
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from('a'))
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
    }
  }), { status: 206, headers: { 'content-range': 'bytes 10-11/1234', 'content-length': '2', etag: '"one"' } })
}

test('mid-stream failure resumes from the first missing byte on the same connection', async t => {
  const interruption = new AbortController()
  const info = t.mock.method(console, 'info', () => {})
  const { play, upstream, log } = await setup(t, () => new Response('b', {
    status: 206, headers: { 'content-range': 'bytes 11-11/1234', 'content-length': '1', etag: '"one"' }
  }))
  upstream.mock.mockImplementationOnce(() => interruptedResponse(interruption.signal))
  const response = await play('audio')
  interruption.abort()
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), 'bytes 10-11/1234')
  assert.equal(await response.text(), 'ab')
  assert.deepEqual(upstream.mock.calls.map(call => call.arguments[1].headers.range), ['bytes=10-11', 'bytes=11-11'])
  assert.deepEqual(info.mock.calls[0].arguments, ['Stream YouTube:', 'audio', 'media_resumed'])
  assert.equal(log.mock.callCount(), 0)
})

test('a different file or an overlapping range cannot be appended to a partial stream', async t => {
  const { play, upstream, log } = await setup(t, () => partial())
  for (const [range, etag] of [['bytes 10-10/1234', '"one"'], ['bytes 11-11/1234', '"two"'], ['bytes 11-11/1235', '"one"']]) {
    const interruption = new AbortController()
    upstream.mock.mockImplementationOnce(() => interruptedResponse(interruption.signal))
    upstream.mock.mockImplementationOnce(() => new Response('X', {
      status: 206, headers: { 'content-range': range, 'content-length': '1', etag }
    }), upstream.mock.callCount() + 1)
    const response = await play()
    interruption.abort()
    await assert.rejects(response.text())
  }
  assert.equal(upstream.mock.callCount(), 6)
  assert.equal(log.mock.callCount(), 3)
  for (const call of log.mock.calls) assert.equal(call.arguments[2], 'media_range_mismatch')
})

test('a browser closing its range cancels the upstream without retrying or logging a failure', { timeout: 3000 }, async t => {
  const { play, upstream, log } = await setup(t, (url, { signal }) => interruptedResponse(signal))
  const response = await play()
  const { signal } = upstream.mock.calls[0].arguments[1]
  const aborted = once(signal, 'abort')
  await response.body.cancel()
  await aborted
  assert.equal(upstream.mock.callCount(), 1)
  assert.equal(log.mock.callCount(), 0)
})

test('a short response can be repaired once, including a full-file request', async t => {
  const { play, upstream, log } = await setup(t, () => new Response('cd', {
    status: 206, headers: { 'content-range': 'bytes 2-3/4' }
  }))
  upstream.mock.mockImplementationOnce(() => new Response('ab', { headers: { 'content-length': '4' } }))
  const response = await play('video')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'abcd')
  assert.equal(upstream.mock.calls[1].arguments[1].headers.range, 'bytes=2-3')
  assert.equal(log.mock.callCount(), 0)
})
