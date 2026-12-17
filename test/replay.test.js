import test from 'node:test'
import assert from 'node:assert/strict'
import { replaySegments } from '../src/replay.js'
import { replayPath } from '../public/replay.js'

const marker = (start, duration, intensity) => ({
  time_range_start_millis: start, marker_duration_millis: duration,
  heat_marker_intensity_score_normalized: intensity
})
const expected = [[0, 2.5, .2], [2.5, 6, 1], [6, 7, 0]]

test('replays keep the time boundaries and relative scores, without other metadata', () => {
  const heat = { heat_markers: [marker(0, 2500, .2), marker(2500, 3500, 1), marker(6000, 1000, 0)] }
  assert.deepEqual(replaySegments(heat), expected)
})

test('the watch page fallback reads only heatmap markers, never chapters', () => {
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

test('unavailable and malformed data leave the player without a replay curve', () => {
  assert.equal(replaySegments(null), undefined)
  const first = marker(0, 1000, 0)
  for (const second of [null, first, marker(1000, 0, .5), marker(1000, 1000, NaN),
    marker(1000, 1000, 1.1), marker(1000, 1000, 0), marker(-10, 1000, .5)]) {
    assert.equal(replaySegments({ heat_markers: [first, second] }), undefined)
  }
})

test('the SVG positions peaks by actual timestamps even with uneven intervals', () => {
  const path = replayPath(expected)
  assert.match(path, /^M0 100 V77 H1\.25 /)
  assert.match(path, / 4\.25 3 C/)
  assert.match(path, / 6\.5 95 H7 V100 Z$/)
})
