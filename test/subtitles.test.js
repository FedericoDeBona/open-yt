import { test } from 'node:test'
import assert from 'node:assert/strict'
import { playerSubtitles, subtitleAt } from '../public/subtitles.js'
import { parseCaptions } from '../src/transcript.js'

const cues = parseCaptions([
  { tStartMs: 1250, dDurationMs: 2000, segs: [{ utf8: 'Prima' }] },
  { tStartMs: 1750, dDurationMs: 1500, segs: [{ utf8: 'Seconda' }] },
  { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: 'Fine' }] }
], true)

test('player captions keep subsecond timing, including overlapping cues, gaps and backwards seeks', () => {
  assert.equal(subtitleAt(cues, 1.24), '')
  assert.equal(subtitleAt(cues, 1.25), 'Prima')
  assert.equal(subtitleAt(cues, 1.75), 'Seconda')
  assert.equal(subtitleAt(cues, 3.25), '')
  assert.equal(subtitleAt(cues, 6), 'Fine')
  assert.equal(subtitleAt(cues, 1.5), 'Prima')
})

test('subtitles start off, load on demand and ignore late responses after toggling or changing videos', async t => {
  const button = Object.assign(new EventTarget(), { setAttribute(key, value) { this[key] = value } })
  const line = {}
  const audio = Object.assign(new EventTarget(), { currentTime: 1.5, readyState: 4 })
  const pending = []
  const notify = t.mock.fn()
  const reset = playerSubtitles(button, line, audio, (path, { signal }) => {
    const request = Promise.withResolvers()
    pending.push({ ...request, path, signal })
    return request.promise
  }, notify)
  const click = () => button.dispatchEvent(new Event('click'))
  reset('example1234')
  assert.equal(button['aria-checked'], 'false')
  assert.equal(pending.length, 0)
  click()
  assert.equal(pending[0].path, '/videos/example1234/subtitles')
  click()
  assert.equal(pending[0].signal.aborted, true)
  click()
  reset('another1234')
  assert.equal(pending[1].signal.aborted, true)
  pending[1].resolve({ cues })
  await Promise.resolve()
  assert.equal(line.hidden, true)
  assert.equal(button['aria-checked'], 'false')
  click()
  pending[2].reject(new Error())
  await Promise.resolve()
  assert.equal(notify.mock.callCount(), 1)
  assert.equal(button['aria-checked'], 'false')
  click()
  pending[3].resolve({ cues })
  await Promise.resolve()
  assert.equal(line.textContent, 'Prima')
  audio.currentTime = 6
  audio.dispatchEvent(new Event('seeked'))
  assert.equal(line.textContent, 'Fine')
  click()
  assert.equal(line.hidden, true)
  click()
  assert.equal(line.textContent, 'Fine')
  assert.equal(pending.length, 4)
  reset('another1234', 'fr', true)
  assert.equal(button['aria-checked'], 'true')
  assert.equal(pending[4].path, '/videos/another1234/subtitles?lang=fr')
  assert.equal(line.hidden, true)
  reset('nextvideo01', 'fr')
  assert.equal(pending[4].signal.aborted, true)
  assert.equal(button['aria-checked'], 'false')
  reset()
  assert.equal(line.textContent, '')
})
