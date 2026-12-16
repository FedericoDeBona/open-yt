import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ahead, loadingReason, playableRanges } from '../public/buffer.js'

function buffered(...slices) {
  return { length: slices.length, start: i => slices[i][0], end: i => slices[i][1] }
}

test('video buffer includes only the ranges playable on both tracks, including after a seek', () => {
  const audio = buffered([0, 19], [33, 56], [88, 110])
  const video = buffered([0, 7], [9, 40], [45, 50], [62, 70], [85, 109])
  const ranges = playableRanges(audio, video, 100)
  assert.deepEqual(ranges, [[0, 7], [9, 19], [33, 40], [45, 50], [88, 100]])
  assert.equal(ahead(ranges, 4), 3)
  assert.equal(ahead(ranges, 7), 0)
  assert.equal(ahead(ranges, 30), 0)
  assert.equal(ahead(ranges, 45), 5)
  assert.equal(ahead(ranges, 100), 0)
})

test('audio-only playback needs no picture, but video waits for a buffered picture', () => {
  const audio = buffered([0, 15], [20, 36])
  assert.deepEqual(playableRanges(audio, null, 30), [[0, 15], [20, 30]])
  assert.deepEqual(playableRanges(audio, buffered(), 30), [])
  for (const duration of [NaN, Infinity, 0]) assert.deepEqual(playableRanges(audio, null, duration), [])
})

test('buffer status reflects startup, stalls, seeks, alignment and reconnection', () => {
  const loading = { readyState: 2 }, ready = { readyState: 4 }
  const now = { wantsPlayback: true }
  assert.equal(loadingReason(now, loading), 'Caricamento audio…')
  assert.equal(loadingReason(now, loading, ready), 'Caricamento video…')
  now.mediaStarted = 1
  assert.equal(loadingReason(now, ready), '')
  assert.equal(loadingReason(now, ready, ready), 'Caricamento video…')
  now.visualStarted = 2
  assert.equal(loadingReason(now, ready, ready), '')
  assert.equal(loadingReason(now, ready, loading), 'Caricamento video…')
  assert.equal(loadingReason(now, ready, { seeking: true }), 'Sincronizzazione…')
  assert.equal(loadingReason({ ...now, alignTimer: 1 }, ready, ready), 'Sincronizzazione…')
  assert.equal(loadingReason({ ...now, mediaRetry: 1 }, loading), 'Riconnessione…')
  assert.equal(loadingReason({ ...now, visualRetry: 1 }, ready, loading), 'Riconnessione…')
  assert.equal(loadingReason({ ...now, visualRetry: 1 }, ready), '')
})

test('no loading prompt during pause, restoration, interruption, end or terminal error', () => {
  for (const changes of [{ wantsPlayback: false }, { restored: true }, { recovery: { pending: true } }, { exhausted: true }]) {
    assert.equal(loadingReason({ wantsPlayback: true, ...changes }, { readyState: 0 }), '')
  }
  assert.equal(loadingReason({ wantsPlayback: true }, { ended: true }), '')
  assert.equal(loadingReason(null, {}), '')
  const failed = { wantsPlayback: true, mediaStarted: 5, visualFailed: true }
  assert.equal(loadingReason(failed, { readyState: 4 }, { seeking: true }), '')
  assert.equal(loadingReason(failed, { readyState: 2 }, { seeking: true }), 'Caricamento audio…')
  assert.equal(loadingReason({ ...failed, visualRetry: 1 }, { readyState: 4 }, { seeking: true }), 'Riconnessione…')
})
