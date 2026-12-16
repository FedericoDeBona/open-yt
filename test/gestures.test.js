import { test } from 'node:test'
import assert from 'node:assert/strict'
import { swipeChannel, swipePlaylist, swipeToRemove } from '../public/gestures.js'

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

test('channel swipes advance one available tab and ignore scrolls, edges and cancelled gestures', t => {
  const handlers = {}
  const steps = []
  const tab = {
    nextElementSibling: { click: () => steps.push('next') },
    previousElementSibling: { click: () => steps.push('previous') }
  }
  globalThis.window = { innerWidth: 390 }
  t.after(() => { delete globalThis.window })
  swipeChannel({ addEventListener(type, handler) { handlers[type] = handler } }, () => tab)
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
  assert.deepEqual(steps, ['next', 'previous'])
})

test('playlist back supports left swipes and a swipe from the left edge, ignoring scrolls and page changes', () => {
  const handlers = {}
  let count = 0
  let page = {}
  swipePlaylist({ addEventListener(type, handler) { handlers[type] = handler } }, () => page, () => count++)
  function fire(type, clientX, clientY) {
    const touches = [{ clientX, clientY }]
    handlers[type]({ touches, changedTouches: touches, cancelable: true, preventDefault() {} })
  }
  for (const [x, dx, dy, action] of [
    [230, -80, 3], [10, 95, 10], [180, -20, 2], [180, -80, 140],
    [180, 95, 4], [150, -90, 2, 'cancel'], [150, -90, 2, 'change']
  ]) {
    fire('touchstart', x, 300)
    fire('touchmove', x + dx, 300 + dy)
    if (action === 'cancel') fire('touchcancel', x, 300)
    if (action === 'change') page = {}
    fire('touchend', x + dx, 300 + dy)
  }
  assert.equal(count, 2)
})

test('playlist back reveals the underlying page until the opaque foreground settles', t => {
  const handlers = {}
  const directions = []
  let reduce = false
  let revealed = false
  let motion
  globalThis.matchMedia = () => ({ matches: reduce })
  t.after(() => { delete globalThis.matchMedia })
  const page = {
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
  const cancel = swipePlaylist(view, () => page, direction => directions.push(direction))
  function fire(type, clientX) {
    const touches = [{ clientX, clientY: 200 }]
    handlers[type]({ touches, changedTouches: touches, cancelable: true, preventDefault() {} })
  }
  fire('touchstart', 210)
  fire('touchmove', 178)
  assert.equal(view.style.translate, '-32px')
  assert.equal(view.style.opacity, undefined)
  fire('touchcancel', 178)
  assert.equal(revealed, true)
  assert.deepEqual(motion.frames, [{ translate: '-32px' }, { translate: '0px' }])
  motion.onfinish()
  assert.equal(revealed, false)
  assert.equal(view.style.translate, undefined)
  assert.deepEqual(directions, [])

  for (const [from, to, end] of [[210, 115, '-390px'], [12, 118, '390px']]) {
    fire('touchstart', from)
    fire('touchmove', to)
    fire('touchend', to)
    assert.equal(revealed, true)
    assert.equal(motion.frames[1].translate, end)
    motion.onfinish()
    assert.equal(revealed, false)
  }
  assert.deepEqual(directions, [1, -1])

  fire('touchstart', 210)
  fire('touchmove', 115)
  fire('touchend', 115)
  cancel()
  motion.oncancel()
  assert.equal(revealed, false)
  assert.deepEqual(directions, [1, -1])

  reduce = true
  fire('touchstart', 12)
  fire('touchmove', 118)
  assert.equal(view.style.translate, undefined)
  assert.equal(revealed, false)
  fire('touchend', 118)
  assert.deepEqual(directions, [1, -1, -1])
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
