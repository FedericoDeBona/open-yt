import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pullToClose, swipeBrowse, swipeToRemove } from '../public/gestures.js'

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

test('channel swipes distinguish tab changes, edge back, scroll and cancellation', t => {
  const handlers = {}
  const steps = []
  const tab = {
    nextElementSibling: { click: () => steps.push('next') },
    previousElementSibling: { click: () => steps.push('previous') }
  }
  globalThis.window = { innerWidth: 390 }
  t.after(() => { delete globalThis.window })
  const page = { section: 'channel' }
  const view = {
    addEventListener(type, handler) { handlers[type] = handler },
    querySelector(selector) { return selector === '#list' ? null : tab }
  }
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
  const handlers = {}
  const steps = []
  globalThis.window = { innerWidth: 390 }
  globalThis.matchMedia = () => ({ matches: false })
  t.after(() => { delete globalThis.window; delete globalThis.matchMedia })
  const page = { section: 'channel', reveal() { assert.fail('duplicate history preview') } }
  const tab = {
    nextElementSibling: { click: () => steps.push('next') },
    previousElementSibling: { click: () => steps.push('previous') }
  }
  const view = {
    addEventListener(type, handler) { handlers[type] = handler },
    querySelector(selector) { return selector === '#list' ? null : tab },
    getAnimations: () => [],
    animate() { assert.fail('duplicate navigation animation') }
  }
  swipeBrowse(view, () => page, () => steps.push('back'), { nativeEdgeSwipe: true })
  function drag(from, to, end = 'touchend') {
    for (const [type, clientX] of [['touchstart', from], ['touchmove', to], [end, to]]) {
      const touches = [{ clientX, clientY: 210 }]
      handlers[type]({ touches, changedTouches: touches, cancelable: true, preventDefault() { steps.push('prevented') } })
    }
  }
  drag(8, 160, 'touchcancel')
  drag(23, 280)
  drag(365, 150)
  assert.deepEqual(steps, [])
  drag(180, 90)
  drag(180, 290)
  assert.deepEqual(steps.filter(step => step !== 'prevented'), ['next', 'previous'])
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
