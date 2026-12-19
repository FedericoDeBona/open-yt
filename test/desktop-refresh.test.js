import test from 'node:test'
import assert from 'node:assert/strict'

const layout = { matches: true }
globalThis.matchMedia = () => layout
const { setupPlaybackRefresh } = await import('../public/desktop.js')

function browser(t) {
  globalThis.document = new EventTarget()
  t.after(() => {
    delete globalThis.document
    layout.matches = true
  })
  const audio = { paused: false, ended: false }
  const state = { now: {} }
  const refresh = t.mock.fn()
  setupPlaybackRefresh(audio, state, refresh)
  function press({ cancelable = true, ...keys } = {}) {
    const event = new Event('keydown', { cancelable })
    Object.assign(event, { key: 'r', metaKey: true }, keys)
    document.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { audio, state, refresh, press }
}

test('Cmd+R refreshes in place once per press, including during picture alignment', t => {
  const { audio, state, refresh, press } = browser(t)
  assert.equal(press(), true)
  assert.equal(press({ repeat: true }), true)
  assert.equal(refresh.mock.callCount(), 1)
  audio.paused = true
  state.now.alignTimer = 1
  assert.equal(press({ key: 'R' }), true)
  assert.equal(refresh.mock.callCount(), 2)
})

test('paused, ended and closed players leave Cmd+R to the browser', t => {
  const { audio, state, refresh, press } = browser(t)
  audio.paused = true
  assert.equal(press(), false)
  audio.paused = false
  audio.ended = true
  assert.equal(press(), false)
  audio.ended = false
  state.now = null
  assert.equal(press(), false)
  assert.equal(refresh.mock.callCount(), 0)
})

test('hard reload, other keys and mobile layouts keep their native behavior', t => {
  const { refresh, press } = browser(t)
  for (const keys of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: false },
    { key: 't' }, { isComposing: true }, { cancelable: false }]) {
    assert.equal(press(keys), false)
  }
  layout.matches = false
  assert.equal(press(), false)
  assert.equal(refresh.mock.callCount(), 0)
})
