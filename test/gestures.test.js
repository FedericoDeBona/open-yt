import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pullToClose, queuePress, swipeBrowse, swipeToRemove, trackpadHistory } from '../public/gestures.js'

test('only a downward drag or flick on the open comments heading closes the sheet', () => {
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
  function fire(type, y, { x = 10, time = 300, button = false } = {}) {
    handlers[type]({ type, isPrimary: true, pointerId: 1, button: 0, target: { closest: () => button },
      clientX: x, clientY: y, timeStamp: type === 'pointerdown' ? 0 : time })
  }
  for (const end of ['pointercancel', 'lostpointercapture', 'pointerup']) {
    fire('pointerdown', 40)
    fire('pointermove', 140)
    assert.equal(sheet.style.transform, 'translateY(100px)')
    if (end === 'pointerup') fire('pointermove', 50)
    fire(end, end === 'pointerup' ? 50 : 140)
    assert.ok(sheet.open)
    assert.equal(sheet.style.transform, undefined)
  }
  fire('pointerdown', 40, { button: true })
  fire('pointermove', 145)
  fire('pointerup', 145)
  fire('pointerdown', 40)
  fire('pointermove', 60, { x: 100 })
  fire('pointerup', 150)
  assert.ok(sheet.open)
  for (const [distance, time] of [[85, 400], [35, 100]]) {
    sheet.open = true
    fire('pointerdown', 40)
    fire('pointermove', 40 + distance, { time })
    fire('pointerup', 40 + distance, { time })
    assert.ok(!sheet.open)
    assert.equal(sheet.scrollTop, 140)
    assert.equal(sheet.style.transform, undefined)
  }
  fire('pointerdown', 40)
  fire('pointermove', 140)
  assert.equal(sheet.style.transform, undefined)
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

test('queue swipes survive transfer of touch capture and remove on release in either direction', () => {
  for (const sign of [-1, 1]) {
    const { fire, count, row } = queueRow()
    fire('pointerdown')
    fire('pointermove', sign * 18)
    fire('lostpointercapture', 0, 0, { parentElement: row })
    fire('pointermove', sign * 90)
    assert.equal(count(), 0)
    assert.equal(row.style.translate, sign * 90 + 'px')
    fire('pointerup')
    assert.equal(count(), 1)
    assert.equal(row.style.translate, undefined)
  }
})

test('scrolling, reversing, cancelling and pressing queue controls keep the item', () => {
  const { fire, count } = queueRow()
  fire('pointerdown')
  fire('pointermove', 8, 24)
  fire('pointermove', 110, 30)
  fire('pointerup')
  fire('pointerdown')
  fire('pointermove', 100)
  fire('pointermove', 40)
  fire('pointerup')
  fire('pointerdown')
  fire('pointermove', 95)
  fire('pointercancel')
  fire('pointerdown', 0, 0, { closest: () => true })
  fire('pointermove', 130)
  fire('pointerup')
  assert.equal(count(), 0)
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
  return { steps, handlers, tab, view }
}

test('channel swipes distinguish tab changes, edge back, scroll and cancellation', t => {
  const { handlers, steps, tab, view } = channelView(t)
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

  // Even on the first tab, only the left edge can dismiss the channel.
  tab.previousElementSibling = null
  fire('touchstart', 124, 280)
  fire('touchmove', 233, 280)
  fire('touchend', 240, 280)
  assert.deepEqual(steps, ['next', 'previous', 'back'])
  fire('touchstart', 124, 280)
  fire('touchmove', 22, 280)
  fire('touchmove', 245, 280)
  fire('touchend', 245, 280)
  assert.equal(steps.length, 3)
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

function trackpad(t, { supported = true, safari = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const steps = [], pulls = []
  const desktop = Object.assign(new EventTarget(), { matches: true })
  const document = new EventTarget()
  if (supported) document.onscrollend = null
  let span = 0
  const classes = new Set()
  document.documentElement = {
    classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name) } },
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
  trackpadHistory(view, nav, dir => steps.push(dir), () => true,
    (dir, progress) => pulls.push([dir, progress]))
  function scroll(delta = 0) {
    view.scrollX += delta
    document.dispatchEvent(new Event('scroll'))
  }
  function input(deltaX, { timeStamp, ...keys } = {}) {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaX, deltaY: 0, ...keys })
    if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    view.dispatchEvent(event)
    return event
  }
  function wheel(deltaX, keys, prevented = false) {
    const event = input(deltaX, keys)
    assert.equal(event.defaultPrevented, prevented)
    if (event.defaultPrevented) return
    view.scrollX = Math.max(0, Math.min(span, view.scrollX + deltaX))
    document.dispatchEvent(new Event('scroll'))
  }
  const end = () => document.dispatchEvent(new Event('scrollend'))
  return { view, desktop, classes, steps, pulls, nav, input, wheel, scroll, end }
}

test('trackpad pauses and deceleration cannot commit before the browser signals release', t => {
  const { classes, steps, pulls, wheel, end } = trackpad(t)
  assert.equal(classes.has('webkit-trackpad'), false)
  for (const x of [44, 35, 29, 18, 12, 8, 3, 1]) {
    wheel(-x)
    t.mock.timers.tick(12)
  }
  t.mock.timers.tick(60000)
  assert.deepEqual(pulls.at(-1), [-1, 1])
  assert.deepEqual(steps, [])
  end()
  end()
  assert.deepEqual(steps, [-1])
})

test('native momentum commits immediately once, with no second step at scrollend', t => {
  const { steps, wheel, end } = trackpad(t)
  wheel(-58)
  assert.deepEqual(steps, [])
  wheel(-16, { momentum: true })
  assert.deepEqual(steps, [-1])
  wheel(-12, { momentum: true })
  wheel(-4, { momentum: true })
  end()
  assert.deepEqual(steps, [-1])
  wheel(68)
  wheel(-58)
  wheel(35, { momentum: true })
  end()
  assert.deepEqual(steps, [-1])
  wheel(90)
  wheel(10, { momentum: true })
  assert.deepEqual(steps, [-1, 1])
})

test('Safari stays away from both viewport edges even with no previous or next entry', t => {
  const { view, nav, wheel, end, steps, pulls } = trackpad(t, { safari: true })
  nav.previous = null
  nav.next = null
  nav.sync()
  const origin = view.scrollX
  assert.ok(origin > 0)
  wheel(-140, {}, true)
  wheel(140, {}, true)
  assert.equal(view.scrollX, origin)
  assert.deepEqual(pulls, [])

  nav.previous = {}
  nav.sync()
  assert.equal(view.scrollX, origin)
  wheel(85, {}, true)
  wheel(-70)
  end()
  nav.previous = null
  nav.next = {}
  nav.sync()
  assert.equal(view.scrollX, origin)
  wheel(-85, {}, true)
  wheel(70)
  end()
  assert.deepEqual(steps, [-1, 1])
  assert.equal(view.scrollX, origin)
})

test('Safari leaves vertical scrolling, rails and modified wheels alone at history boundaries', t => {
  const { view, nav, wheel, end, steps } = trackpad(t, { safari: true })
  nav.previous = null
  nav.sync()
  wheel(-10, { deltaY: 110 })
  end()
  wheel(-50, { ctrlKey: true })
  end()
  view.closest = () => ({ scrollWidth: 200, clientWidth: 80 })
  wheel(-50)
  end()
  assert.deepEqual(steps, [])
})

test('Safari uses an unsnapped viewport and limits the rail workaround to desktop WebKit', t => {
  const { desktop, classes, nav } = trackpad(t, { safari: true })
  assert.equal(classes.has('history-pan'), true)
  assert.equal(classes.has('history-snap'), false)
  assert.equal(classes.has('webkit-trackpad'), true)
  desktop.matches = false
  desktop.dispatchEvent(new Event('change'))
  assert.equal(classes.has('webkit-trackpad'), false)
  desktop.matches = true
  nav.sync()
  assert.equal(classes.has('history-snap'), false)
  assert.equal(classes.has('webkit-trackpad'), true)
})

test('Safari responds to wheel input before layout reports any movement and never counts a delta twice', t => {
  const { input, scroll, steps, end } = trackpad(t, { safari: true })
  input(-15, { timeStamp: 10 })
  scroll(-15)
  assert.deepEqual(steps, [])
  input(-10, { timeStamp: 20 })
  assert.deepEqual(steps, [-1])
  scroll(-10)
  end()
  input(160, { timeStamp: 300 })
  assert.deepEqual(steps, [-1, 1])
  scroll(120)
  end()
  assert.deepEqual(steps, [-1, 1])
})

test('Safari accepts a new swipe if popstate cancelled scrolling before any scrollend', t => {
  const { input, nav, steps } = trackpad(t, { safari: true })
  input(-70, { timeStamp: 10 })
  nav.current = {}
  nav.sync()
  input(-40, { timeStamp: 30 })
  input(-32, { timeStamp: 50 })
  assert.deepEqual(steps, [-1])
  input(65, { timeStamp: 290 })
  assert.deepEqual(steps, [-1, 1])
})

test('Safari distinguishes identical quick and slow pulls by timing, in both directions', t => {
  const { wheel, pulls, steps, end } = trackpad(t, { safari: true })
  for (const dir of [-1, 1]) {
    const before = steps.length
    wheel(14 * dir, { timeStamp: 10 })
    wheel(18 * dir, { timeStamp: 26 })
    assert.equal(steps.length, before + 1)
    end()
    wheel(14 * dir, { timeStamp: 200 })
    wheel(18 * dir, { timeStamp: 350 })
    assert.ok(pulls.at(-1)[1] > 0 && pulls.at(-1)[1] < 1)
    t.mock.timers.tick(60000)
    assert.equal(steps.length, before + 1)
    end()
    end()
    assert.equal(steps.length, before + 2)
  }
  assert.deepEqual(steps, [-1, -1, 1, 1])
})

test('Safari slow swipes commit on native rebound before scrollend, once in either direction', t => {
  const { view, wheel, scroll, steps, pulls, nav, end } = trackpad(t, { safari: true })
  const origin = view.scrollX
  assert.ok(origin > 0 && origin < 24)
  for (const dir of [-1, 1]) {
    const before = steps.length
    for (let i = 0; i < 10; i++) wheel(dir * 5, { timeStamp: i * 30 })
    const arrow = pulls.at(-1)
    // The test viewport clamps at its edge. Simulate Safari stretching past it.
    scroll(dir * 12)
    scroll(-dir)
    scroll() // Vertical scroll or stationary fingers.
    t.mock.timers.tick(60000)
    assert.equal(steps.length, before)
    assert.deepEqual(pulls.at(-1), arrow)
    scroll(-dir * 2)
    assert.equal(steps.length, before + 1)
    nav.current = {}
    nav.sync()
    assert.notEqual(view.scrollX, origin)
    scroll(-dir * 4)
    wheel(dir * 40)
    end()
    end()
    assert.equal(steps.length, before + 1)
    assert.equal(view.scrollX, origin)
  }
  assert.deepEqual(steps, [-1, 1])
})

test('Safari distinguishes a manual reversal beyond the edge from rebound in both event orders', t => {
  const { input, scroll, steps, pulls, end, view } = trackpad(t, { safari: true })
  for (const scrollFirst of [true, false]) {
    input(-10, { timeStamp: 10 })
    input(-40, { timeStamp: 150 })
    scroll(-view.scrollX - 30)
    for (let i = 0; i < 6; i++) {
      if (scrollFirst) scroll(3)
      input(5, { timeStamp: 200 + i * 20 })
      if (!scrollFirst) scroll(3)
    }
    assert.deepEqual(pulls.at(-1), [-1, 0])
    scroll(2)
    scroll(2)
    end()
    assert.deepEqual(steps, [])
  }
})

test('Safari accepts an explicit momentum signal immediately but never reactivates a cancelled pull', t => {
  const { wheel, steps, end } = trackpad(t, { safari: true })
  for (const cancel of [true, false]) {
    wheel(-10, { timeStamp: 10 })
    wheel(-36, { timeStamp: 160 })
    if (cancel) wheel(32, { timeStamp: 220 })
    wheel(-10, { momentum: true })
    assert.deepEqual(steps, cancel ? [] : [-1])
    end()
  }
  assert.deepEqual(steps, [-1])
})

test('Safari keeps a slow pull reversible past full travel, even after a pause or acceleration', t => {
  const { wheel, steps, pulls, end, view } = trackpad(t, { safari: true })
  const origin = view.scrollX
  for (const dir of [-1, 1]) {
    for (let i = 0; i < 40; i++) wheel(dir * 5, { timeStamp: i * 25 })
    assert.deepEqual(pulls.at(-1), [dir, 1])
    t.mock.timers.tick(60000)
    assert.deepEqual(steps, [])
    wheel(-dir * 100, { timeStamp: 61000 })
    assert.deepEqual(pulls.at(-1), [dir, 0])
    wheel(dir * 78, { timeStamp: 61008 })
    assert.ok(pulls.at(-1)[1] > 0)
    wheel(-dir * 90, { timeStamp: 61024 })
    assert.deepEqual(pulls.at(-1), [dir, 0])
    end()
    assert.deepEqual(steps, [])
    assert.equal(view.scrollX, origin)
  }
})

test('Safari small deltas delivered together never trigger a flick, and partial reversals stay armed', t => {
  const { wheel, steps, pulls, end } = trackpad(t, { safari: true })
  for (let i = 0; i < 12; i++) wheel(-4, { timeStamp: 10 + i })
  const arrow = pulls.at(-1)[1]
  wheel(12, { timeStamp: 25 })
  assert.ok(pulls.at(-1)[1] > 0 && pulls.at(-1)[1] < arrow)
  assert.deepEqual(steps, [])
  end()
  assert.deepEqual(steps, [-1])
})

test('Safari slow manual reversals can cancel with either wheel/scroll event order', t => {
  const { view, wheel, scroll, pulls, steps, end } = trackpad(t, { safari: true })
  for (const scrollFirst of [true, false]) {
    for (let i = 0; i < 10; i++) wheel(-5, { timeStamp: i * 20 })
    for (let i = 0; i < 10; i++) {
      if (scrollFirst) {
        scroll(3)
        view.dispatchEvent(Object.assign(new Event('wheel'), { deltaX: 3, deltaY: 0 }))
      } else wheel(3)
    }
    assert.deepEqual(pulls.at(-1), [-1, 0])
    end()
    assert.deepEqual(steps, [])
  }
})

test('Safari ignores short pulls that never reveal the arrow', t => {
  const { wheel, pulls, steps, end, view } = trackpad(t, { safari: true })
  const origin = view.scrollX
  wheel(-23)
  end()
  assert.deepEqual(pulls, [])
  assert.deepEqual(steps, [])
  assert.equal(view.scrollX, origin)
})

test('Safari commits a fast flick immediately and ignores its tail across popstate', t => {
  const { view, wheel, scroll, steps, pulls, nav, end } = trackpad(t, { safari: true })
  const origin = view.scrollX
  for (const dir of [-1, 1]) {
    const before = steps.length
    wheel(dir * 180)
    assert.equal(steps.length, before + 1)
    assert.deepEqual(pulls.at(-1), [dir, 1])
    nav.current = {}
    nav.sync()
    assert.equal(view.scrollX, origin + dir * origin)
    scroll(-dir * 7)
    wheel(dir * 32)
    wheel(dir * 64, { momentum: true })
    wheel(dir * 24)
    wheel(-dir * 80)
    assert.equal(steps.length, before + 1)
    end()
    end()
    assert.equal(view.scrollX, origin)
    assert.equal(steps.length, before + 1)
  }
  assert.deepEqual(steps, [-1, 1])
})

test('Safari cancels a partial gesture if the page changes before activation', t => {
  const { view, wheel, nav, pulls, steps, end } = trackpad(t, { safari: true })
  const origin = view.scrollX
  wheel(-16, { timeStamp: 10 })
  wheel(-20, { timeStamp: 120 })
  nav.current = {}
  nav.sync()
  end()
  assert.equal(view.scrollX, origin)
  assert.deepEqual(pulls.at(-1), [-1, 0])
  assert.deepEqual(steps, [])
})

test('Safari rechecks the destination on release of a slow pull', t => {
  const { wheel, nav, steps, end } = trackpad(t, { safari: true })
  wheel(-15, { timeStamp: 10 })
  wheel(-60, { timeStamp: 160 })
  nav.previous = null
  end()
  assert.deepEqual(steps, [])
})

test('slow gestures can cross the visibility threshold repeatedly and cancel on release', t => {
  const { steps, pulls, wheel, end } = trackpad(t)
  for (let i = 0; i < 10; i++) {
    wheel(-4)
    t.mock.timers.tick(2000)
  }
  for (let i = 0; i < 3; i++) {
    assert.ok(pulls.at(-1)[1] > 0)
    wheel(22)
    assert.deepEqual(pulls.at(-1), [-1, 0])
    t.mock.timers.tick(5000)
    wheel(-22)
  }
  wheel(30)
  end()
  assert.deepEqual(steps, [])
  wheel(85)
  t.mock.timers.tick(5000)
  assert.deepEqual(steps, [])
  end()
  assert.deepEqual(steps, [1])
})

test('ignore browser shortcuts, horizontal controls, layout changes and interrupted pulls', t => {
  const { view, steps, pulls, nav, wheel, end, desktop } = trackpad(t)
  for (const keys of [{ deltaY: 180 }, { ctrlKey: true }, { momentum: true }]) {
    wheel(-90, keys)
    end()
  }
  view.closest = () => ({ scrollWidth: 200, clientWidth: 80 })
  wheel(-90)
  end()
  delete view.closest
  assert.deepEqual(pulls, [])
  for (const type of ['blur', 'pointerdown', 'keydown']) {
    wheel(-90)
    view.dispatchEvent(new Event(type))
    end()
    assert.deepEqual(pulls.at(-1), [-1, 0])
  }
  wheel(-90)
  nav.current = {}
  nav.previous = null
  nav.sync()
  end()
  assert.equal(view.scrollX, 0)
  wheel(75)
  desktop.matches = false
  desktop.dispatchEvent(new Event('change'))
  end()
  assert.deepEqual(steps, [])
  assert.equal(view.scrollX, 0)
})

test('no estimated trackpad release on browsers without scrollend', t => {
  const { steps, pulls, wheel } = trackpad(t, { supported: false })
  wheel(-100)
  t.mock.timers.tick(60000)
  assert.deepEqual(steps, [])
  assert.deepEqual(pulls, [])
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

test('playlist back requires a rightward swipe from the left edge, ignoring scrolls and page changes', () => {
  const handlers = {}
  let count = 0
  let page = { section: 'library' }
  swipeBrowse({ addEventListener(type, handler) { handlers[type] = handler } }, () => page, () => count++)
  function fire(type, clientX, clientY) {
    const touches = [{ clientX, clientY }]
    handlers[type]({ touches, changedTouches: touches, cancelable: true, preventDefault() {} })
  }
  for (const [x, dx, dy, action] of [
    [385, -220, 3], [230, -80, 3], [35, -30, 2], [10, 95, 10], [10, 20, 2], [12, 80, 140],
    [180, 95, 4], [15, 90, 2, 'cancel'], [15, 90, 2, 'change']
  ]) {
    fire('touchstart', x, 300)
    fire('touchmove', x + dx, 300 + dy)
    if (action === 'cancel') fire('touchcancel', x, 300)
    if (action === 'change') page = {}
    fire('touchend', x + dx, 300 + dy)
  }
  assert.equal(count, 1)
})

test('playlist back reveals the underlying page until the opaque foreground settles', t => {
  const handlers = {}
  let backs = 0
  let reduce = false
  let revealed = false
  let motion
  globalThis.matchMedia = () => ({ matches: reduce })
  t.after(() => { delete globalThis.matchMedia })
  const page = {
    section: 'library',
    reveal() {
      revealed = true
      return () => { revealed = false }
    }
  }
  const view = {
    addEventListener(type, handler) { handlers[type] = handler },
    classList: { add() {}, remove() {} },
    style: { removeProperty(name) { delete this[name] } },
    clientWidth: 390,
    getAnimations: () => [],
    animate(frames) {
      motion = { frames, cancel() {} }
      return motion
    }
  }
  const cancel = swipeBrowse(view, () => page, () => {
    backs++
    return true
  })
  function fire(type, clientX) {
    const touches = [{ clientX, clientY: 200 }]
    handlers[type]({ touches, changedTouches: touches, cancelable: true, preventDefault() {} })
  }
  for (const [from, to] of [[384, 120], [210, 115], [120, 240]]) {
    fire('touchstart', from)
    fire('touchmove', to)
    assert.equal(view.style.translate, undefined)
    assert.equal(revealed, false)
    fire('touchend', to)
    assert.equal(motion, undefined)
    assert.equal(backs, 0)
  }

  fire('touchstart', 12)
  fire('touchmove', 44)
  assert.equal(view.style.translate, '32px')
  assert.equal(view.style.opacity, undefined)
  fire('touchcancel', 44)
  assert.equal(revealed, true)
  assert.deepEqual(motion.frames, [{ translate: '32px' }, { translate: '0px' }])
  motion.onfinish()
  assert.equal(revealed, false)
  assert.equal(view.style.translate, undefined)
  assert.equal(backs, 0)

  fire('touchstart', 12)
  fire('touchmove', 118)
  fire('touchend', 118)
  assert.equal(revealed, true)
  assert.equal(motion.frames[1].translate, '390px')
  motion.onfinish()
  // Keep the destination visible while waiting for the browser's popstate.
  assert.equal(revealed, true)
  assert.equal(backs, 1)
  cancel()
  assert.equal(revealed, false)
  assert.equal(backs, 1)

  fire('touchstart', 10)
  fire('touchmove', 115)
  fire('touchend', 115)
  cancel()
  motion.oncancel()
  assert.equal(revealed, false)
  assert.equal(backs, 1)

  reduce = true
  fire('touchstart', 12)
  fire('touchmove', 118)
  assert.equal(view.style.translate, undefined)
  assert.equal(revealed, false)
  fire('touchend', 118)
  assert.equal(backs, 2)
})

test('queue exit finishes before closing the gap and ignores a replaced row', t => {
  globalThis.matchMedia = () => ({ matches: false })
  t.after(() => { delete globalThis.matchMedia })
  for (const connected of [true, false]) {
    const { fire, row, count } = queueRow()
    const exit = {}
    row.offsetWidth = 340
    row.animate = frames => {
      assert.equal(frames[0].translate, '-105px')
      assert.equal(frames[1].translate, '-340px')
      return exit
    }
    fire('pointerdown')
    fire('pointermove', -105)
    fire('pointerup')
    assert.equal(count(), 0)
    row.isConnected = connected
    exit.onfinish()
    assert.equal(count(), connected ? 1 : 0)
    assert.equal(row.style.translate, undefined)
  }
})

test('back works before the channel loads and leaves native horizontal controls alone', () => {
  const handlers = {}
  let backs = 0
  const page = { section: 'channel' }
  const view = {
    addEventListener(type, fn) { handlers[type] = fn },
    querySelector() { return null }
  }
  swipeBrowse(view, () => page, () => backs++)
  function drag(x, selector) {
    const target = { closest: selectors => selector && selectors.includes(selector) }
    const touches = [{ clientX: x, clientY: 210 }]
    handlers.touchstart({ target, touches })
    touches[0].clientX += 90
    handlers.touchmove({ touches })
    handlers.touchend({ changedTouches: touches })
  }
  drag(120)
  drag(20, '.channel-tabs')
  assert.equal(backs, 0)
  drag(20)
  assert.equal(backs, 1)
  page.section = 'search'
  drag(20, 'input')
  drag(20, '#search-filters')
  drag(120)
  assert.equal(backs, 1)
  drag(24)
  assert.equal(backs, 2)
  page.section = 'history'
  drag(18)
  assert.equal(backs, 3)
})

test('queue taps append once, a 600 ms hold plays next and a drag cancels both', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let indicators = 0
  const button = Object.assign(new EventTarget(), {
    isConnected: true, getClientRects: () => [{}], title: 'Aggiungi alla coda',
    setAttribute(name, value) { this[name] = value },
    removeAttribute(name) { delete this[name] },
    classList: { add() { indicators++ }, remove() {} }
  })
  const calls = []
  queuePress(button, next => calls.push(next))
  assert.equal(button.title, undefined)
  assert.match(button['aria-description'], /0,6 s/)
  const fire = (type, options) => button.dispatchEvent(Object.assign(new Event(type), {
    isPrimary: true, button: 0, pointerId: 1, clientX: 0, clientY: 0, detail: 1, ...options
  }))
  fire('pointerdown')
  t.mock.timers.tick(199)
  fire('pointerup')
  fire('click')
  t.mock.timers.tick(600)
  assert.equal(indicators, 0)
  assert.deepEqual(calls, [false])
  calls.length = 0
  fire('pointerdown')
  t.mock.timers.tick(200)
  assert.equal(indicators, 1)
  t.mock.timers.tick(399)
  fire('pointerup')
  fire('click')
  assert.deepEqual(calls, [false])
  fire('pointerdown')
  t.mock.timers.tick(600)
  assert.deepEqual(calls, [false, true])
  fire('pointerup')
  fire('click')
  for (const type of ['pointermove', 'pointercancel', 'pointerleave', 'lostpointercapture']) {
    fire('pointerdown')
    fire(type, { clientY: 15 })
    t.mock.timers.tick(900)
    fire('click')
  }
  assert.equal(indicators, 2)
  assert.deepEqual(calls, [false, true])
  fire('click', { detail: 0 })
  assert.deepEqual(calls, [false, true, false])
})
