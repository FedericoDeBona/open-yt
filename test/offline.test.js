import { test } from 'node:test'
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
