import { test } from 'node:test'
import { downloadTracks, startupSession, transferStatus } from '../public/downloads.js'
import assert from 'node:assert/strict'
import { byteRange, writeTrack } from '../public/offline-store.js'

test('local playback accepts full, open, bounded and suffix ranges, including the Safari probe', () => {
  for (const [header, expected] of [
    [null, [0, 999]], ['bytes=0-1', [0, 1]], ['bytes=800-', [800, 999]],
    ['bytes=555-900', [555, 900]], ['bytes=999-1024', [999, 999]],
    ['bytes=-42', [958, 999]], ['bytes=-2000', [0, 999]]
  ]) assert.deepEqual(byteRange(header, 1000), expected)
  for (const header of ['bytes=-', 'bytes=1000-', 'bytes=1-0', 'bytes=-0', 'bytes=2-5,8-10', 'bytes=1-a']) {
    assert.equal(byteRange(header, 1000), null, header)
  }
})

test('downloads assemble bounded, ordered chunks independent of the network framing', async () => {
  const size = 2 ** 21 + 7
  const source = new Uint8Array(size).map((_, i) => i % 251)
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(source.subarray(0, 500))
      controller.enqueue(source.subarray(500, size - 3))
      controller.enqueue(source.subarray(size - 3))
      controller.close()
    }
  }), { status: 206, headers: {
    'content-length': size, 'content-type': 'video/webm', 'content-range': 'bytes 0-' + (size - 1) + '/' + size
  } })
  let offset = 0, index = 0, last = 0
  const result = await writeTrack(response, 'visual', async (i, data) => {
    assert.equal(i, index++)
    assert.ok(data.length <= 1024 * 1024)
    assert.deepEqual(data, source.slice(offset, offset + data.length))
    offset += data.length
  }, (bytes, total) => {
    assert.equal(total, size)
    assert.ok(bytes >= last)
    last = bytes
  })
  assert.equal(offset, size)
  assert.equal(last, size)
  assert.deepEqual(result, { size, type: 'video/webm' })
})

test('partial, malformed and truncated downloads cannot become playable', async () => {
  const headers = { 'content-length': 3, 'content-type': 'audio/mp4' }
  for (const response of [
    new Response('abc', { status: 206, headers: { ...headers, 'content-range': 'bytes 0-2/10' } }),
    new Response('abc', { headers: { ...headers, 'content-type': 'text/html' } }),
    new Response('abc', { status: 403, headers }), new Response('ab', { headers }),
    new Response('abcd', { headers }), new Response('abc')
  ]) await assert.rejects(writeTrack(response, 'audio', assert.fail, () => {}), /non disponibile|incompleto|non valida/)
})

test('storage exhaustion stops the transfer and releases the reader', async () => {
  let cancelled = false
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([1, 2])) },
    cancel() { cancelled = true }
  }), { headers: { 'content-length': 2, 'content-type': 'audio/mp4' } })
  const error = new DOMException('Full', 'QuotaExceededError')
  await assert.rejects(writeTrack(response, 'audio', async () => { throw error }, () => {}), { name: error.name })
  assert.equal(cancelled, true)
})


test('audio and video open concurrently with a single total and monotonic progress', { timeout: 2000 }, async t => {
  const ready = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'audio') await ready.promise
    else ready.resolve()
    return new Response(url, { headers: { 'content-length': url.length, 'x-video-height': '720',
      'content-type': url === 'audio' ? 'audio/mp4' : 'video/mp4' } })
  })
  const entry = { height: 720 }
  const progress = []
  const store = (_, kind, response, report) => writeTrack(response, kind, () => {}, report)
  await downloadTracks(entry, { audio: 'audio', visual: 'visual' }, new AbortController(),
    (bytes, total) => progress.push([bytes, total]), store)
  assert.equal(entry.size, 11)
  assert.equal(entry.audio.size, 5)
  assert.equal(entry.visual.size, 6)
  assert.deepEqual(progress.at(-1), [11, 11])
  assert.ok(progress.every(([bytes, total], i) => total === 11 && (!i || progress[i - 1][0] <= bytes)))
})

test('a failed track aborts its sibling and waits for outstanding writes before cleanup', async t => {
  const controller = new AbortController()
  let finished = false
  t.mock.method(globalThis, 'fetch', async () => new Response('ok', { headers: {
    'content-length': 2, 'x-video-height': 360
  } }))
  async function store(_, kind) {
    if (kind === 'visual') throw new Error('test failure')
    await new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true }))
    await new Promise(resolve => setImmediate(resolve))
    finished = true
  }
  await assert.rejects(downloadTracks({ height: 360 }, { audio: 'a', visual: 'v' }, controller, () => {}, store), /test failure/)
  assert.equal(finished, true)
})

test('the progress label shows one percentage, speed and time remaining', () => {
  assert.equal(transferStatus({ stage: 'Preparazione…' }), 'Preparazione…')
  assert.equal(transferStatus({ bytes: 1e6, total: 4e6, rate: 50000 }), '25% · 1 MB di 4 MB · 50 kB/s · circa 1 min')
  assert.match(transferStatus({ bytes: 1e6, total: 4e6, rate: 1e6 }), /1 MB\/s · circa 3 s/)
  assert.match(transferStatus({ bytes: 4e6, total: 4e6, rate: 1e6 }), /Salvataggio/)
})

const block = 1024 * 1024
const checkpoint = () => ({ height: 720, parts: {
  audio: { type: 'audio/mp4', bytes: 42, size: 42 },
  visual: { type: 'video/mp4', bytes: block, size: block + 3, tag: '"first"' }
} })
const tail = (extra = {}) => new Response('end', { status: 206, headers: {
  'content-length': 3, 'content-type': 'video/mp4', 'x-video-height': 720, etag: '"first"',
  'content-range': 'bytes 1048576-1048578/1048579', ...extra
} })

test('resume reuses finished audio, reports committed bytes and writes the video suffix at its original index', async t => {
  const entry = checkpoint()
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    assert.equal(url, 'v')
    assert.deepEqual(headers, { Range: 'bytes=1048576-', 'If-Match': '"first"' })
    return tail()
  })
  const progress = [], chunks = []
  await downloadTracks(entry, { audio: 'a', visual: 'v' }, new AbortController(),
    (bytes, total) => progress.push([bytes, total]), (_, kind, response, report, part) =>
      writeTrack(response, kind, (i, data) => chunks.push([i, Buffer.from(data).toString()]), report, part.bytes))
  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(progress[0], [block + 42, block + 45])
  assert.deepEqual(progress.at(-1), [block + 45, block + 45])
  assert.deepEqual(chunks, [[1, 'end']])
  assert.deepEqual(entry.audio, { type: 'audio/mp4', size: 42 })
  assert.equal(entry.visual.size, block + 3)
})

test('a replaced source restarts only the affected track from byte zero', async t => {
  for (const status of [412, 416, 200]) {
    const entry = checkpoint()
    const fetch = t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
      assert.equal(url, 'v')
      if (headers?.Range && status !== 200) return new Response(null, { status })
      return new Response('fresh', { headers: {
        'content-length': 5, 'content-type': 'video/mp4', 'x-video-height': 720, etag: '"new"'
      } })
    })
    await downloadTracks(entry, { audio: 'a', visual: 'v' }, new AbortController(), () => {},
      (_, kind, response, report, part) => writeTrack(response, kind, i => assert.equal(i, 0), report, part.bytes))
    assert.equal(fetch.mock.callCount(), status === 200 ? 1 : 2)
    assert.equal(entry.visual.size, 5)
    assert.equal(entry.size, 47)
    fetch.mock.restore()
  }
})

test('a mismatched suffix never appends to a checkpoint', async t => {
  const fetch = t.mock.method(globalThis, 'fetch')
  for (const headers of [{ etag: '"new"' }, { 'content-length': 4 }, { 'content-type': 'video/webm' },
    { 'content-range': 'bytes 1048575-1048577/1048579' }]) {
    fetch.mock.mockImplementation(async () => tail(headers))
    await assert.rejects(downloadTracks(checkpoint(), { visual: 'v' }, new AbortController(), () => {},
      (_, kind, response, report, part) => writeTrack(response, kind, assert.fail, report, part.bytes)),
    /cambiato|non disponibile/)
  }
})

test('a hung fetch times out without waiting for the browser to detect a broken connection', async t => {
  const timer = global.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    assert.equal(ms, 45000)
    return timer(callback, 1)
  })
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
  }))
  await assert.rejects(downloadTracks({}, { audio: 'a' }, new AbortController(), assert.fail), { name: 'TimeoutError' })
})

test('cold start opens the cached collection immediately when the browser is offline', async () => {
  assert.deepEqual(await startupSession(assert.fail, 'device-owner', false), { offlineKey: 'device-owner' })
  const failed = async () => { throw new TypeError('Network failure') }
  await assert.rejects(startupSession(failed, null, false), /Network failure/)
  assert.deepEqual(await startupSession(failed, 'device-owner', true), { offlineKey: 'device-owner' })
})

test('login denial cannot be mistaken for an outage, even with cached media', async () => {
  const request = status => async () => { throw Object.assign(new Error('unavailable'), { status }) }
  for (const status of [401, 403]) {
    await assert.rejects(startupSession(request(status), 'old', true), { status })
  }
  for (const session of [{ authenticated: false }, { authenticated: true, account: { progressKey: 'new' } }]) {
    assert.equal(await startupSession(async () => session, 'old', true), session)
  }
  assert.deepEqual(await startupSession(request(502), 'old', true), { offlineKey: 'old' })
  await assert.rejects(startupSession(request(502), null, true), { status: 502 })
})

test('a stalled session request falls back to local downloads after a short timeout', async t => {
  const timer = global.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    assert.equal(ms, 3500)
    return timer(callback, 1)
  })
  const session = await startupSession((path, { signal }) => new Promise((resolve, reject) => {
    assert.equal(path, '/session?account=1')
    signal.addEventListener('abort', () => reject(signal.reason))
  }), 'saved', true)
  assert.deepEqual(session, { offlineKey: 'saved' })
})
