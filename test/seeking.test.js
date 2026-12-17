import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameTime, sampleFrameRate, previewTile } from '../public/seeking.js'
import { storyboard } from '../src/storyboards.js'

const url = 'https://i.ytimg.com/sb/example1234/storyboard3_L2/M$M.jpg?sigh=mock'
const grid = {
  template_url: url, thumbnail_width: 160, thumbnail_height: 90,
  columns: 5, rows: 5, thumbnail_count: 28, interval: 5000
}

test('frame steps follow the selected video rate and stay inside the stream', () => {
  for (const fps of [23.976, 24, 25, 30, 50, 59.94, 60]) {
    const next = frameTime(5, 1, fps, 10)
    assert.ok(Math.abs((next - 5) * fps - 1) < 1e-10)
    assert.ok(Math.abs(frameTime(next, -1, fps, 10) - 5) < 1e-10)
  }
  assert.equal(frameTime(0, -1, 24, 60), 0)
  assert.ok(frameTime(60, 1, 24, 60) < 60)
  assert.equal(frameTime(0, 1, undefined, 60), 1 / 30)
})

test('fallback frame timing avoids measuring across seeks', () => {
  let callback, rate
  const video = Object.assign(new EventTarget(), {
    requestVideoFrameCallback(fn) { callback = fn; return 0 },
    cancelVideoFrameCallback() { callback = null }
  })
  sampleFrameRate(video, fps => { rate = fps })
  video.dispatchEvent(new Event('playing'))
  callback(0, { mediaTime: 0, presentedFrames: 1 })
  callback(0, { mediaTime: .08, presentedFrames: 3 })
  assert.equal(rate, 25)
  video.dispatchEvent(new Event('seeking'))
  assert.equal(callback, null)
  video.dispatchEvent(new Event('playing'))
  callback(0, { mediaTime: 60, presentedFrames: 4 })
  assert.equal(rate, 25)
  callback(0, { mediaTime: 60.5, presentedFrames: 16 })
  assert.equal(rate, 24)
})

test('preview selects the larger grid and handles row, sheet and end boundaries', () => {
  const board = storyboard({ storyboards: { boards: [{ ...grid, thumbnail_width: 80 }, grid] } })
  assert.equal(board.width, 160)
  assert.equal(board.interval, 5)
  assert.deepEqual(previewTile(board, 29.99), { url: url.replace('$M', 0), x: 0, y: 90 })
  assert.deepEqual(previewTile(board, 124), { url: url.replace('$M', 0), x: 640, y: 360 })
  assert.deepEqual(previewTile(board, 125), { url: url.replace('$M', 1), x: 0, y: 0 })
  assert.deepEqual(previewTile(board, 140), { url: url.replace('$M', 1), x: 320, y: 0 })
})

test('single sheets can derive their interval, invalid grids and external URLs are skipped', () => {
  const single = { ...grid, thumbnail_count: 20, interval: 0, template_url: url.replace('M$M', 'default') }
  const parse = changes => storyboard({ basic_info: { duration: 80 }, storyboards: { boards: [{ ...single, ...changes }] } })
  assert.equal(parse({}).interval, 4)
  assert.equal(parse({ columns: 0 }), undefined)
  assert.equal(parse({ thumbnail_count: 26 }), undefined)
  assert.equal(parse({ template_url: url.replace('i.ytimg.com', 'other.test') }), undefined)
  assert.equal(storyboard({}), undefined)
})

test('yt-dlp image fragments share the same grid as signed-in playback', () => {
  const fragments = [0, 1].map(n => ({ url: url.replace('$M', n) }))
  const board = storyboard({ duration: 140, formats: [
    { protocol: 'mhtml', columns: 5, rows: 5, width: 160, height: 90, fps: .2, fragments }
  ] })
  assert.deepEqual(board, storyboard({ storyboards: { boards: [grid] } }))
})
