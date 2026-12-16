import { test } from 'node:test'
import assert from 'node:assert/strict'

const layout = Object.assign(new EventTarget(), { matches: true })
globalThis.matchMedia = query => query.includes('min-width') ? layout : { matches: false }
const { setupVolume } = await import('../public/desktop.js')

function browser(t, saved = null) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = {
    reads: 0,
    getItem() { this.reads++; return saved },
    setItem(key, value) { saved = value }
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  globalThis.document = { createElementNS: () => ({ setAttribute() {}, append() {} }) }
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
    delete globalThis.document
    layout.matches = true
  })
  return storage
}

function player(isIOS = false) {
  const audio = { volume: 1, muted: false }
  const button = Object.assign(new EventTarget(), { dataset: {}, setAttribute() {}, replaceChildren() {} })
  const slider = Object.assign(new EventTarget(), { style: { setProperty() {} }, setAttribute() {} })
  const group = { hidden: true, querySelector: id => id === '#mute' ? button : slider }
  setupVolume(audio, group, isIOS)
  function drag(...values) {
    for (const value of values) {
      slider.valueAsNumber = value
      slider.dispatchEvent(new Event('input'))
    }
    slider.dispatchEvent(new Event('change'))
  }
  return { audio, group, slider, drag, toggle: () => button.dispatchEvent(new Event('click')) }
}

test('desktop mute remembers the previous volume even after dragging to zero and reloading', t => {
  browser(t)
  const first = player()
  first.drag(64)
  first.drag(32, 1, 0)
  assert.equal(first.audio.muted, true)
  const next = player()
  assert.equal(next.slider.value, '0')
  next.toggle()
  assert.deepEqual(next.audio, { volume: .64, muted: false })
  assert.equal(next.slider.value, '64')
  next.toggle()
  next.drag(22)
  assert.deepEqual(player().audio, { volume: .22, muted: false })
})

test('iOS never reads desktop preferences even when the viewport grows', t => {
  const storage = browser(t, '{"level":14,"muted":true}')
  layout.matches = false
  const phone = player(true)
  const computer = player()
  assert.equal(storage.reads, 0)
  layout.matches = true
  layout.dispatchEvent(new Event('change'))
  assert.equal(player(true).group.hidden, true)
  assert.equal(phone.group.hidden, true)
  assert.deepEqual(phone.audio, { volume: 1, muted: false })
  assert.equal(storage.reads, 1)
  assert.equal(computer.group.hidden, false)
  assert.deepEqual(computer.audio, { volume: .14, muted: true })
})
