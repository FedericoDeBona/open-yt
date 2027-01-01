import { test } from 'node:test'
import { downloadTracks, transferStatus } from '../public/downloads.js'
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
