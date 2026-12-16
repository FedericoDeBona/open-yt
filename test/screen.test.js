import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchVideoScreen } from '../public/screen.js'

function sentinel() {
  const lock = new EventTarget()
  lock.release = async () => {
    lock.released = true
    lock.dispatchEvent(new Event('release'))
  }
  return lock
}

function setup(t, request = async () => sentinel()) {
  const audio = new EventTarget()
  const video = new EventTarget()
  const state = { expanded: true, now: { visual: true } }
  let intersect
  globalThis.window = new EventTarget()
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  window.IntersectionObserver = globalThis.IntersectionObserver = class {
    constructor(callback) { intersect = callback }
    observe(element) { assert.equal(element, video) }
  }
  const calls = []
  navigator.wakeLock = { async request(type) {
    calls.push(type)
    return request()
  } }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.IntersectionObserver
    delete navigator.wakeLock
  })
  const update = watchVideoScreen({ audio, video }, state)
  const visible = ratio => intersect([{ isIntersecting: ratio > 0, intersectionRatio: ratio }])
  return { audio, video, state, update, visible, calls }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('only visible playback keeps the display awake, even across alignment and fullscreen changes', async t => {
  const locks = []
  const { audio, state, update, visible, calls } = setup(t, () => {
    locks.push(sentinel())
    return locks.at(-1)
  })
  await update()
  assert.equal(locks.length, 0)
  visible(.25)
  await settle()
  document.dispatchEvent(new Event('fullscreenchange'))
  audio.paused = true
  state.now.alignTimer = 15
  audio.dispatchEvent(new Event('pause'))
  assert.deepEqual(calls, ['screen'])
  assert.ok(!locks[0].released)
  state.now.alignTimer = null
  await update()
  assert.ok(locks[0].released)
  audio.paused = false
  audio.dispatchEvent(new Event('play'))
  await settle()
  visible(0)
  assert.ok(locks[1].released)
  visible(1)
  await settle()
  state.now.visual = false
  await update()
  assert.ok(locks[2].released)
  state.now.visual = true
  await update()
  audio.ended = true
  audio.dispatchEvent(new Event('ended'))
  assert.ok(locks[3].released)
  assert.equal(locks.length, 4)
})

test('a late lock is released after minimizing and simultaneous requests are coalesced', async t => {
  const deferred = Promise.withResolvers()
  const lock = sentinel()
  const { visible, update, state, calls } = setup(t, () => deferred.promise)
  visible(1)
  await update()
  state.expanded = false
  await update()
  deferred.resolve(lock)
  await settle()
  assert.ok(lock.released)
  assert.deepEqual(calls, ['screen'])
})

test('denial is nonfatal and returning to the page renews a lost lock', async t => {
  const lock = sentinel()
  const { visible, calls, update } = setup(t, () => {
    if (calls.length === 1) throw new Error('denied')
    return calls.length === 2 ? lock : sentinel()
  })
  visible(1)
  await settle()
  await update()
  assert.equal(calls.length, 1)
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(calls.length, 2)
  await lock.release()
  await settle()
  assert.equal(calls.length, 3)
})
