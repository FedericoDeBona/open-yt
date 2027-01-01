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

async function setup(t, respond, url = origin + '/file') {
  resetStreams()
  const upstream = t.mock.method(globalThis, 'fetch', respond)
  const log = t.mock.method(console, 'warn', () => {})
  const account = {
    preferAccount: true,
    getStream: t.mock.fn(async () => ({ url, headers: { 'user-agent': 'Test' } }))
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
  const play = (mode = 'visual', method = 'GET', range = 'bytes=10-11', headers = {}) => clientFetch('http://127.0.0.1:' + server.address().port + '/' + mode, {
    method, headers: { ...headers, ...(range && { range }) }
  })
  return { play, upstream, account, log }
}

const primary = 'https://rr3---sn-first.googlevideo.com/file?mn=sn-first%2Csn-next-5a&fvip=4&sig=test%2Babc'
const secondary = primary.replace('rr3---sn-first', 'rr4---sn-next-5a')

test('a responsive CDN streams the prefix and remaining chunks once without a second request', async t => {
  const { play, upstream } = await setup(t, () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.alloc(32768, 1))
      controller.enqueue(Buffer.alloc(4096, 2))
      controller.close()
    }
  }), { status: 206, headers: { 'content-range': 'bytes 0-36863/40000' } }), primary)
  const response = await play('visual/0-36863.m4s')
  assert.equal(response.status, 200)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.concat([Buffer.alloc(32768, 1), Buffer.alloc(4096, 2)]))
  assert.equal(upstream.mock.callCount(), 1)
})

test('a stalled body loses to the listed CDN without mixing bytes and the next segment reuses the winner', async t => {
  let slow
  const { play, upstream, log } = await setup(t, (url, { signal }) => {
    if (url.href === primary) {
      slow = signal
      return interruptedResponse(signal)
    }
    return url.href === secondary ? redirect(next) : partial()
  }, primary)
  assert.equal(await (await play('audio/10-11.m4s')).text(), 'ab')
  assert.ok(slow.aborted)
  assert.equal(await (await play('audio/10-11.m4s')).text(), 'ab')
  assert.deepEqual(upstream.mock.calls.map(call => call.arguments[0].href), [primary, secondary, next, secondary, next])
  for (const { arguments: [, options] } of upstream.mock.calls) {
    assert.equal(options.headers.range, 'bytes=10-11')
    assert.equal(options.redirect, 'manual')
  }
  assert.equal(log.mock.callCount(), 0)
})

test('a wrong range or an unsafe redirect on the alternate cannot displace the original response', async t => {
  let pending
  const invalid = [
    new Response('xx', { status: 206, headers: { 'content-range': 'bytes 11-12/1234' } }),
    redirect('https://invalid.example/file')
  ]
  const { play, upstream } = await setup(t, url => {
    if (url.href === primary) {
      pending = Promise.withResolvers()
      return pending.promise
    }
    setTimeout(() => pending.resolve(partial()), 20)
    return invalid.shift()
  }, primary)
  for (let i = 0; i < 2; i++) assert.equal(await (await play()).text(), 'ab')
  assert.deepEqual(upstream.mock.calls.map(call => call.arguments[0].href), [primary, secondary, primary, secondary])
})

test('an untrusted node name cannot create an alternate destination', async t => {
  const { play, upstream } = await setup(t, async () => {
    await new Promise(resolve => setTimeout(resolve, 300))
    return partial()
  }, primary.replace('sn-next-5a', 'sn-next.example%2F'))
  assert.equal(await (await play()).text(), 'ab')
  assert.equal(upstream.mock.callCount(), 1)
})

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

const block = 1024 * 1024
function rangeResponse(start, end, total, etag = '"one"') {
  return new Response(Buffer.alloc(end - start + 1, start / block), {
    status: 206, headers: { 'content-range': 'bytes ' + start + '-' + end + '/' + total, etag }
  })
}

test('offline transfer prefetches three ranges and streams a single ordered file with an exact tail', { timeout: 5000 }, async t => {
  const size = block * 4 + 17
  const third = Promise.withResolvers()
  const { play, upstream } = await setup(t, async (_, { headers }) => {
    const [start, end] = headers.range.slice(6).split('-').map(Number)
    if (start === block) await third.promise
    if (start === block * 2) third.resolve()
    return rangeResponse(start, end, size)
  })
  const response = await play('visual?download=1', 'GET', null)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-length'), String(size))
  assert.equal(response.headers.get('content-range'), null)
  const data = Buffer.from(await response.arrayBuffer())
  assert.equal(data.length, size)
  for (let i = 0; i < 5; i++) {
    const end = Math.min(size, (i + 1) * block)
    assert.deepEqual(data.subarray(i * block, end), Buffer.alloc(end - i * block, i))
    assert.equal(upstream.mock.calls[i].arguments[1].headers.range, 'bytes=' + i * block + '-' + (end - 1))
  }
  assert.equal(upstream.mock.callCount(), 5)
})

test('offline download handles short tracks, a server ignoring Range and an explicit player range', async t => {
  const { play, upstream } = await setup(t, () => partial())
  upstream.mock.mockImplementationOnce(() => rangeResponse(0, 3, 4))
  const short = await play('audio?download=1', 'GET', null)
  assert.equal(short.status, 200)
  assert.equal((await short.arrayBuffer()).byteLength, 4)
  upstream.mock.mockImplementationOnce(() => new Response('body', { headers: { 'content-length': 4 } }), 1)
  assert.equal(await (await play('audio?download=1', 'GET', null)).text(), 'body')
  assert.equal((await play('visual?download=1')).status, 206)
  assert.equal(upstream.mock.calls[2].arguments[1].headers.range, 'bytes=10-11')
  assert.equal(upstream.mock.callCount(), 3)
})

test('offline ranges reject an incorrect start, changed length or changed representation', async t => {
  const size = block + 2
  const { play, upstream } = await setup(t, () => rangeResponse(0, block - 1, size))
  upstream.mock.mockImplementationOnce(partial)
  assert.equal((await play('audio?download=1', 'GET', null)).status, 502)
  for (const bad of [rangeResponse(block - 1, size - 1, size), rangeResponse(block, size - 1, size + 1),
    rangeResponse(block, size - 1, size, '"two"')]) {
    upstream.mock.mockImplementationOnce(() => bad, upstream.mock.callCount() + 1)
    await assert.rejects(async () => (await play('visual?download=1', 'GET', null)).arrayBuffer())
  }
})

test('cancelling an offline download aborts the bounded prefetch window', { timeout: 5000 }, async t => {
  const waiting = []
  const { play, upstream } = await setup(t, (_, { headers, signal }) => {
    if (headers.range.startsWith('bytes=0-')) return rangeResponse(0, block - 1, 50 * block)
    waiting.push(signal)
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  const response = await play('visual?download=1', 'GET', null)
  assert.ok(waiting.length >= 2 && waiting.length <= 3)
  const stopped = waiting.map(signal => once(signal, 'abort'))
  await response.body.cancel()
  await Promise.all(stopped)
  assert.ok(upstream.mock.callCount() <= 4)
})

test('resuming a download validates the representation and prefetches only the requested suffix', async t => {
  const size = block * 3 + 9
  let version = '"initial"'
  const { play, upstream } = await setup(t, (_, { headers }) => {
    const [start, end] = headers.range.slice(6).split('-').map(Number)
    return rangeResponse(start, Math.min(end, size - 1), size, version)
  })
  const full = await play('visual?download=1', 'GET', null)
  const tag = full.headers.get('etag')
  assert.match(tag, /^"[0-9a-f]{64}"$/)
  const data = Buffer.from(await full.arrayBuffer())
  const calls = upstream.mock.callCount()
  const resume = () => play('visual?download=1', 'GET', 'bytes=' + block + '-', { 'If-Match': tag })
  const suffix = await resume()
  assert.equal(suffix.status, 206)
  assert.equal(suffix.headers.get('content-length'), String(size - block))
  assert.equal(suffix.headers.get('content-range'), 'bytes ' + block + '-' + (size - 1) + '/' + size)
  assert.equal(suffix.headers.get('etag'), tag)
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), data.subarray(block))
  assert.deepEqual(upstream.mock.calls.slice(calls).map(c => c.arguments[1].headers.range), [
    'bytes=1048576-2097151', 'bytes=2097152-3145727', 'bytes=3145728-3145736'
  ])
  version = '"changed"'
  assert.equal((await resume()).status, 412)
  assert.equal(upstream.mock.callCount(), calls + 4)
})
