import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pullToClose, queuePress, swipeBrowse, swipeToRemove, trackpadHistory } from '../public/gestures.js'

test('dragging the comments heading closes the sheet unless cancelled', () => {
  const sheet = Object.assign(new EventTarget(), {
    open: true, scrollTop: 140,
    classList: { add() {}, remove() {} },
    style: { removeProperty(name) { delete this[name] } },
    close() { this.open = false; this.dispatchEvent(new Event('close')) }
  })
  const handlers = {}
  const heading = {
    addEventListener(type, handler) { handlers[type] = handler },
    setPointerCapture() {}
  }
  pullToClose(sheet, heading)
  function fire(type, y) {
    handlers[type]({ type, isPrimary: true, pointerId: 1, button: 0, target: { closest: () => false },
      clientX: 10, clientY: y, timeStamp: 300 })
  }
  fire('pointerdown', 40)
  fire('pointermove', 140)
  fire('pointercancel', 140)
  assert.ok(sheet.open)

  fire('pointerdown', 40)
  fire('pointermove', 140)
  fire('pointerup', 140)
  assert.ok(!sheet.open)
})

function queueRow() {
  const handlers = {}
  let removals = 0
  const row = {
    addEventListener(type, handler) { handlers[type] = handler },
    classList: { add() {}, toggle() {}, remove() {} },
    style: { removeProperty(name) { delete this[name] } },
    dataset: {},
    setPointerCapture() {},
    closest() { return null }
  }
  swipeToRemove(row, () => removals++)
  const fire = (type, x = 0, y = 0, target = row) => handlers[type]({
    type, target, isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y
  })
  return { row, fire, count: () => removals }
}

test('queue swipes remove an item only on release, never on scroll or cancellation', () => {
  const { fire, count } = queueRow()
  fire('pointerdown')
  fire('pointermove', 8, 80)
  fire('pointerup')
  fire('pointerdown')
  fire('pointermove', 110)
  fire('pointercancel')
  assert.equal(count(), 0)

  for (const sign of [-1, 1]) {
    const { fire, count, row } = queueRow()
    fire('pointerdown')
    fire('pointermove', sign * 18)
    fire('lostpointercapture', 0, 0, { parentElement: row })
    fire('pointermove', sign * 90)
    assert.equal(count(), 0)
    fire('pointerup')
    assert.equal(count(), 1)
  }
})

function channelView(t) {
  globalThis.window = { innerWidth: 390 }
  t.after(() => { delete globalThis.window })
  const steps = [], handlers = {}
  const tab = {
    nextElementSibling: { click: () => steps.push('next') },
    previousElementSibling: { click: () => steps.push('previous') }
  }
  const view = {
    addEventListener(type, handler) { handlers[type] = handler },
    querySelector(selector) { return selector === '#list' ? null : tab }
  }
  return { steps, handlers, view }
}

test('channel swipes distinguish tab changes, edge back, scroll and cancellation', t => {
  const { handlers, steps, view } = channelView(t)
  const page = { section: 'channel' }
  swipeBrowse(view, () => page, () => steps.push('back'))
  const fire = (type, clientX, clientY) => {
    const touches = [{ clientX, clientY }]
    handlers[type]({ touches, changedTouches: touches, cancelable: true, preventDefault() {} })
  }
  for (const [x, dx, dy, cancel] of [
    [180, -80, 5], [180, 95, 10], [180, 20, 2], [180, -88, 140], [5, 120, 0], [380, -110, 0], [180, 90, 2, true]
  ]) {
    fire('touchstart', x, 300)
    fire('touchmove', x + dx, 300 + dy)
    if (cancel) fire('touchcancel', x, 300)
    fire('touchend', x + dx, 300 + dy)
  }
  assert.deepEqual(steps, ['next', 'previous', 'back'])
})

test('native edge navigation never starts a second preview or history traversal, while channel tabs still swipe', t => {
  const { handlers, steps, view } = channelView(t)
  globalThis.matchMedia = () => ({ matches: false })
  t.after(() => { delete globalThis.matchMedia })
  const page = { section: 'channel', reveal() { assert.fail('duplicate history preview') } }
  view.getAnimations = () => []
  view.animate = () => assert.fail('duplicate navigation animation')
  swipeBrowse(view, () => page, () => steps.push('back'), {
    interceptEdge: true, canMove: () => true, forward: () => steps.push('forward')
  })
  function drag(from, to, end = 'touchend') {
    for (const [type, clientX] of [['touchstart', from], ['touchmove', to], [end, to]]) {
      const touches = [{ clientX, clientY: 210 }]
      handlers[type]({ touches, changedTouches: touches, cancelable: type !== 'touchstart', preventDefault() { steps.push('prevented') } })
    }
  }
  drag(8, 160, 'touchcancel')
  drag(12, 280)
  drag(382, 150)
  assert.deepEqual(steps, [])
  drag(180, 90)
  drag(180, 290)
  assert.deepEqual(steps.filter(step => step !== 'prevented'), ['next', 'previous'])
})

test('iOS edges are claimed at touchstart only for available history destinations', t => {
  globalThis.window = { innerWidth: 390 }
  t.after(() => { delete globalThis.window })
  const view = new EventTarget()
  const page = {}
  const steps = []
  let allowed = -1
  swipeBrowse(view, () => page, () => steps.push(-1), {
    interceptEdge: true, canMove: dir => dir === allowed, forward: () => steps.push(1)
  })
  function drag(from, to, end = 'touchend', releaseAt = to) {
    function fire(type, clientX) {
      const touches = [{ clientX, clientY: 210 }]
      const event = Object.assign(new Event(type, { cancelable: true }), { touches, changedTouches: touches })
      view.dispatchEvent(event)
      return event.defaultPrevented
    }
    const before = steps.length
    const claimed = fire('touchstart', from)
    fire('touchmove', to)
    assert.equal(steps.length, before)
    fire(end, releaseAt)
    return claimed
  }
  view.closest = () => null
  assert.equal(drag(382, 200), false)
  assert.equal(drag(8, 148, 'touchcancel'), true)
  assert.equal(drag(8, 180, 'touchend', 20), true)
  assert.deepEqual(steps, [])
  assert.equal(drag(8, 180, 'touchend', 125), true)
  allowed = 1
  assert.equal(drag(382, 220), true)
  assert.deepEqual(steps, [-1, 1])
})

function trackpad(t, { safari = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const steps = []
  const desktop = Object.assign(new EventTarget(), { matches: true })
  const document = new EventTarget()
  document.onscrollend = null
  let span = 0
  document.documentElement = {
    classList: { toggle() {} },
    style: { setProperty(key, value) { if (key === '--history-span') span = parseInt(value) } }
  }
  const view = Object.assign(new EventTarget(), {
    document, matchMedia: () => desktop, scrollX: 0,
    scrollTo({ left }) { this.scrollX = left }
  })
  const nav = {
    current: {}, previous: {}, next: {},
    onChange(fn) { this.sync = fn },
    canMove(dir) { return !!(dir < 0 ? this.previous : this.next) }
  }
  if (safari) Object.assign(view, { GestureEvent: Event, WheelEvent: Event })
  trackpadHistory(view, nav, dir => steps.push(dir), () => true)
  function scroll(delta = 0) {
    view.scrollX += delta
    document.dispatchEvent(new Event('scroll'))
  }
  function wheel(deltaX, { timeStamp, ...keys } = {}, prevented = false) {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaX, deltaY: 0, ...keys })
    if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    view.dispatchEvent(event)
    assert.equal(event.defaultPrevented, prevented)
    if (event.defaultPrevented) return
    view.scrollX = Math.max(0, Math.min(span, view.scrollX + deltaX))
    document.dispatchEvent(new Event('scroll'))
  }
  const end = () => document.dispatchEvent(new Event('scrollend'))
  return { view, steps, nav, wheel, scroll, end }
}

test('trackpad gestures navigate once on release or momentum', t => {
  const { steps, wheel, end } = trackpad(t)
  wheel(-90)
  t.mock.timers.tick(1000)
  assert.deepEqual(steps, [])
  end()
  assert.deepEqual(steps, [-1])
  wheel(90)
  wheel(10, { momentum: true })
  assert.deepEqual(steps, [-1, 1])
  end()
  assert.deepEqual(steps, [-1, 1])
})

test('Safari handles fast and slow swipes once, even across a page change', t => {
  const { wheel, nav, steps, end } = trackpad(t, { safari: true })
  wheel(-100)
  assert.deepEqual(steps, [-1])
  nav.current = {}
  nav.sync()
  wheel(-30, { momentum: true })
  end()
  assert.deepEqual(steps, [-1])

  wheel(10, { timeStamp: 500 })
  wheel(40, { timeStamp: 700 })
  assert.deepEqual(steps, [-1])
  end()
  assert.deepEqual(steps, [-1, 1])
})

test('Safari distinguishes a cancelled swipe from the native bounce on release', t => {
  const { wheel, scroll, steps, end } = trackpad(t, { safari: true })
  function pull() {
    for (let i = 0; i < 10; i++) wheel(-5, { timeStamp: i * 30 })
    scroll(-12) // Safari lets the viewport stretch past the edge.
  }
  pull()
  wheel(60, { timeStamp: 400 })
  end()
  assert.deepEqual(steps, [])
  pull()
  scroll(1)
  scroll(3)
  assert.deepEqual(steps, [-1])
  end()
  assert.deepEqual(steps, [-1])
})

test('Safari ignores swipes without a history destination', t => {
  const { wheel, nav, steps, end } = trackpad(t, { safari: true })
  nav.previous = null
  nav.sync()
  wheel(-90, {}, true)
  wheel(10, { timeStamp: 10 })
  wheel(50, { timeStamp: 160 })
  nav.next = null
  end()
  assert.deepEqual(steps, [])
})

test('scrolling, shortcuts and interrupted gestures leave the current page open', t => {
  const { view, steps, wheel, end } = trackpad(t)
  for (const keys of [{ deltaY: 180 }, { ctrlKey: true }, { momentum: true }]) {
    wheel(-90, keys)
    end()
  }
  view.closest = () => ({ scrollWidth: 200, clientWidth: 80 })
  wheel(-90)
  end()
  delete view.closest
  wheel(-90)
  view.dispatchEvent(new Event('blur'))
  end()
  assert.deepEqual(steps, [])
})

test('touch navigation uses the right edge to go forward without intercepting rails or vertical scrolls', t => {
  globalThis.window = { innerWidth: 390 }
  t.after(() => { delete globalThis.window })
  const handlers = {}
  const steps = []
  const page = { section: 'home' }
  const view = { addEventListener(type, handler) { handlers[type] = handler } }
  swipeBrowse(view, () => page, () => steps.push('back'), { forward: () => steps.push('forward') })
  function drag(from, to, dy = 0, target = null) {
    const touches = [{ clientX: from, clientY: 210 }]
    handlers.touchstart({ target, touches })
    touches[0] = { clientX: to, clientY: 210 + dy }
    handlers.touchmove({ touches })
    handlers.touchend({ changedTouches: touches })
  }
  drag(370, 340)
  drag(240, 40)
  drag(370, 280, 150)
  drag(370, 230, 0, { closest: selectors => selectors.includes('.rail') && { scrollWidth: 600, clientWidth: 390 } })
  assert.deepEqual(steps, [])
  drag(370, 230)
  drag(24, 170)
  assert.deepEqual(steps, ['forward', 'back'])
})

test('queue taps append once, a hold plays next and a drag cancels both', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const button = Object.assign(new EventTarget(), {
    isConnected: true, getClientRects: () => [{}], title: 'Aggiungi alla coda',
    setAttribute(name, value) { this[name] = value },
    removeAttribute(name) { delete this[name] },
    classList: { add() {}, remove() {} }
  })
  const calls = []
  queuePress(button, next => calls.push(next))
  const fire = (type, options) => button.dispatchEvent(Object.assign(new Event(type), {
    isPrimary: true, button: 0, pointerId: 1, clientX: 0, clientY: 0, detail: 1, ...options
  }))
  fire('pointerdown')
  fire('pointerup')
  fire('click')
  assert.deepEqual(calls, [false])

  fire('pointerdown')
  t.mock.timers.tick(800)
  fire('pointerup')
  fire('click')
  assert.deepEqual(calls, [false, true])

  fire('pointerdown')
  fire('pointermove', { clientY: 30 })
  t.mock.timers.tick(800)
  fire('click')
  assert.deepEqual(calls, [false, true])
})
