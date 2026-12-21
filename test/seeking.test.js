import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chapterBar, frameTime, sampleFrameRate, previewTile } from '../public/seeking.js'
import { createReplayCurve } from '../public/replay.js'
import { replaySegments, timelineDetails } from '../src/replay.js'
import { storyboard } from '../src/storyboards.js'

const url = 'https://i.ytimg.com/sb/example1234/storyboard3_L2/M$M.jpg?sigh=mock'
const grid = {
  template_url: url, thumbnail_width: 160, thumbnail_height: 90,
  columns: 5, rows: 5, thumbnail_count: 28, interval: 5000
}

test('frame stepping uses the measured rate, ignores seeks and stays inside the stream', () => {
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
  const next = frameTime(5, 1, rate, 10)
  assert.equal(next, 5 + 1 / rate)
  assert.equal(frameTime(next, -1, rate, 10), 5)
  assert.equal(frameTime(0, -1, rate, 10), 0)
  assert.ok(frameTime(10, 1, rate, 10) < 10)
})

test('both playback sources provide the same previews across sheets and at the end', () => {
  const board = storyboard({ storyboards: { boards: [{ ...grid, thumbnail_width: 80 }, grid] } })
  const fragments = [0, 1].map(n => ({ url: url.replace('$M', n) }))
  const extracted = storyboard({ duration: 140, formats: [
    { protocol: 'mhtml', columns: 5, rows: 5, width: 160, height: 90, fps: .2, fragments }
  ] })
  assert.deepEqual(extracted, board)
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

const marker = (start, duration, intensity) => ({
  time_range_start_millis: start, marker_duration_millis: duration,
  heat_marker_intensity_score_normalized: intensity
})
const expected = [[0, 2.5, .2], [2.5, 6, 1], [6, 7, 0]]

const chapters = [{ start: 0, title: 'Introduzione' }, { start: 60.25, title: 'Esempio' }]
const playerInfo = markers_map => ({
  player_overlays: { decorated_player_bar: { player_bar: { markers_map } } }
})
const list = (marker_key, rows = chapters) => ({
  marker_key, value: { chapters: rows.map(({ start, title }) => ({
    time_range_start_millis: start * 1000, title: { text: title }
  })) }
})

test('only timed player chapters are used, with creator chapters taking priority', () => {
  const auto = list('AUTO_CHAPTERS', [chapters[0], { start: 30, title: 'Automatico' }])
  const creator = list('DESCRIPTION_CHAPTERS')
  assert.deepEqual(timelineDetails(playerInfo([auto, creator])), { chapters })
  assert.equal(timelineDetails(playerInfo([auto])).chapters[1].start, 30)
  const markersMap = [{ key: 'DESCRIPTION_CHAPTERS', value: { chapters: chapters.map(({ start, title }) => ({
    chapterRenderer: { title: { simpleText: title }, timeRangeStartMillis: start * 1000 }
  })) } }]
  const playerBar = { multiMarkersPlayerBarRenderer: { markersMap } }
  const playerOverlayRenderer = { decoratedPlayerBarRenderer: { decoratedPlayerBarRenderer: { playerBar } } }
  assert.deepEqual(timelineDetails(null, { playerOverlays: { playerOverlayRenderer } }), { chapters })
})

test('missing, malformed and unrelated markers leave a continuous timeline', () => {
  assert.deepEqual(timelineDetails({ basic_info: { short_description: '0:00 Intro\n1:00 Esempio' } }), {})
  assert.deepEqual(timelineDetails(playerInfo([list('TIMESTAMPS')])), {})
  for (const rows of [[chapters[0]], chapters.toReversed(), [chapters[0], chapters[0]],
    [chapters[0], { title: 'Senza orario' }], [chapters[0], { start: 2, title: '   ' }]]) {
    assert.deepEqual(timelineDetails(playerInfo([list('DESCRIPTION_CHAPTERS', rows)])), {})
  }
})

test('chapter taps seek exactly, dragging stays free and switching videos clears the gaps', () => {
  const style = { setProperty(k, v) { this[k] = v }, removeProperty(k) { delete this[k] } }
  const seek = Object.assign(new EventTarget(), {
    parentElement: { style }, value: '59', max: 120,
    getBoundingClientRect: () => ({ left: 0, width: 253, height: 32 })
  })
  const button = { setAttribute() {} }
  const jumps = []
  const bar = chapterBar(seek, button, { setting: () => () => {} }, time => jumps.push(time), String)
  const pointer = (type, x) => seek.dispatchEvent(Object.assign(new Event(type), {
    clientX: x, clientY: 16, pointerType: 'touch', button: 0
  }))
  bar.set(chapters)
  assert.equal(bar.update(0, undefined), undefined)
  assert.ok(button.hidden)
  assert.equal(bar.update(60, 120), chapters[0])
  assert.match(style['--chapters'], /linear-gradient/)
  assert.equal(bar.update(60.25, 120), chapters[1])
  pointer('pointerdown', 120)
  bar.commit()
  pointer('pointerdown', 127)
  pointer('pointermove', 134)
  seek.value = '63.8'
  bar.commit()
  pointer('pointerdown', 127)
  pointer('pointercancel', 127)
  seek.value = '70'
  bar.commit()
  assert.deepEqual(jumps, [60.25, 63.8, 70])
  bar.set()
  assert.equal(bar.update(0, 120), undefined)
  assert.ok(button.hidden)
  assert.equal(style['--chapters'], undefined)
})

test('direct and fallback heatmaps return the same replay segments and ignore chapters', () => {
  const heat = { heat_markers: [marker(0, 2500, .2), marker(2500, 3500, 1), marker(6000, 1000, 0)] }
  assert.deepEqual(replaySegments(heat), expected)

  const row = (markerType, markers) => ({ payload: { macroMarkersListEntity: { markersList: { markerType, markers } } } })
  const mutations = [row('MARKER_TYPE_CHAPTERS', [{ startMillis: '0' }])]
  const data = { frameworkUpdates: { entityBatchUpdate: { mutations } } }
  assert.equal(replaySegments(null, data), undefined)
  mutations.push(row('MARKER_TYPE_HEATMAP', [
    { startMillis: '0', durationMillis: '2500', intensityScoreNormalized: .2 },
    { startMillis: '2500', durationMillis: '3500', intensityScoreNormalized: 1 },
    { startMillis: '6000', durationMillis: '1000', intensityScoreNormalized: 0 }
  ]))
  assert.deepEqual(replaySegments(null, data), expected)
})

test('the timeline announces the most replayed moment and clears it when data is invalid', t => {
  const element = () => ({
    append() {}, before() {}, remove() {},
    setAttribute(name, value) { this[name] = value },
    removeAttribute(name) { delete this[name] }
  })
  globalThis.document = { createElementNS: element }
  t.after(() => { delete globalThis.document })
  const seek = element()
  const show = createReplayCurve(seek, new EventTarget())
  show(expected)
  assert.match(seek['aria-description'], /\b2\b/)
  const first = marker(0, 1000, 0)
  for (const second of [null, first, marker(1000, 0, .5), marker(1000, 1000, 1.1)]) {
    const segments = replaySegments({ heat_markers: [first, second] })
    assert.equal(segments, undefined)
    show(segments)
    assert.equal(seek['aria-description'], undefined)
  }
})
