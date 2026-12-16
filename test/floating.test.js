import { test } from 'node:test'
import assert from 'node:assert/strict'
import { floatingPlayer, nearestCorner, pullFrame } from '../public/floating.js'

test('the card snaps by its centre within the usable area, including an open queue', () => {
  const bounds = { left: 16, top: 80, width: 1200, height: 720 }
  const card = { width: 400, height: 300, left: 400, top: 200 }
  assert.equal(nearestCorner(card, bounds), 'top-left')
  assert.equal(nearestCorner({ ...card, left: 500 }, bounds), 'top-right')
  assert.equal(nearestCorner({ ...card, height: 530 }, bounds), 'bottom-left')
  assert.equal(nearestCorner({ ...card, height: 530, left: 500 }, bounds), 'bottom-right')
})

test('the mobile picture follows the pull over the full distance to the dock', () => {
  const rect = { top: 47, width: 390, height: 219.375 }
  const travel = 560
  const bottom = rect.top + rect.height * (1 + .64) / 2 + travel
  for (const distance of [0, 60, 210, 280, 400, 520, 560, 280, 0]) {
    const { y, scale, progress } = pullFrame(distance, rect, bottom)
    assert.equal(progress, distance / travel)
    assert.ok(Math.abs(scale - (1 - .36 * progress)) < 1e-10)
    assert.ok(Math.abs(y + rect.height * scale / 2 - (distance + rect.height / 2)) < 1e-10)
  }
  assert.deepEqual(pullFrame(900, rect, bottom), pullFrame(travel, rect, bottom))
  assert.ok(pullFrame(210, rect, bottom - 100).scale < pullFrame(210, rect, bottom).scale)
})

test('a long vertical pull stays centred and leaves room for the mini title and dock', () => {
  const rect = { top: 26, width: 320, height: 180 }
  const bottom = 444
  const { x, y, scale } = pullFrame(520, rect, bottom)
  assert.equal(x + rect.width * scale / 2, rect.width / 2)
  assert.equal(rect.top + y + rect.height * scale, bottom)
  assert.equal(pullFrame(520, rect, bottom, -220).x, 0)
  assert.equal(pullFrame(520, rect, bottom, 220).x + rect.width * scale, rect.width)
})

function setupPlayer(t, animate = () => {}) {
  const frames = new Map()
  let reads = 0
  const rect = { left: 0, top: 40, width: 390, height: 219.375 }
  const stage = { getBoundingClientRect() { reads++; return rect } }
  const style = () => ({ removeProperty(key) { delete this[key] } })
  const details = { style: style() }, shade = { style: style() }
  const panel = { hidden: false }
  const parts = { '#stage': stage, '#mini': { hidden: true }, '#queue-panel': panel, '.deck': new EventTarget() }
  parts['#watch-body'] = details
  parts['#pull-shade'] = shade
  const player = {
    style: style(), dataset: {}, classList: { add() {}, remove() {} },
    querySelector: key => parts[key]
  }
  const env = {
    window: new EventTarget(),
    localStorage: { getItem: () => 'top-left' },
    document: { querySelector: () => ({ getBoundingClientRect: () => ({ top: 780 }) }) },
    requestAnimationFrame(fn) { frames.set(fn, fn); return fn },
    cancelAnimationFrame(fn) { frames.delete(fn) }
  }
  for (const [key, value] of Object.entries(env)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key])
  }

  const floating = floatingPlayer(player, animate)
  return { floating, player, mini: parts['#mini'], deck: parts['.deck'], frames, rect, panel, details, shade, get reads() { return reads } }
}

test('a viewport resize settles only the floating card width without moving its corner', t => {
  const { player, mini, deck } = setupPlayer(t)
  const finished = []
  deck.getAnimations = () => ['width', 'transform'].map(transitionProperty => ({
    transitionProperty, finish() { finished.push(transitionProperty) }
  }))
  window.dispatchEvent(new Event('resize'))
  assert.deepEqual(finished, [])
  mini.hidden = false
  window.dispatchEvent(new Event('resize'))
  assert.deepEqual(finished, ['width'])
  assert.equal(player.dataset.corner, 'top-left')
})

test('closing the mini-player fades the whole card towards the current corner', t => {
  const { floating, player, mini } = setupPlayer(t, (element, frames) => ({ element, frames }))
  assert.equal(floating.exit(), undefined)
  mini.hidden = false
  for (const corner of ['bottom-right', 'top-left', 'top-right', 'bottom-left']) {
    player.dataset.corner = corner
    const { element, frames } = floating.exit()
    assert.equal(element, player)
    assert.equal(frames[0].opacity, 1)
    assert.equal(frames.at(-1).opacity, 0)
    assert.ok(frames.every(frame => frame.transformOrigin === corner.replace('-', ' ')))
  }
})

test('pulling from a saved top-left corner batches moves and lands bottom-right', t => {
  const fixture = setupPlayer(t)
  const { floating, player, frames, rect, panel, details, shade } = fixture
  assert.equal(player.dataset.corner, 'top-left')
  for (const y of [15, 55, 125]) floating.pull(y, 0)
  assert.equal(fixture.reads, 1)
  assert.equal(frames.size, 1)
  const [paint] = frames.values()
  frames.clear()
  paint()
  assert.match(player.style.transform, /^translate3d/)
  assert.equal(details.style.opacity, 0)
  assert.ok(shade.style.opacity > 0 && shade.style.opacity < 1)
  floating.pull(220, -30)
  const target = floating.pullTarget()
  assert.equal(target.corner, 'bottom-right')
  assert.equal(target.width, rect.width * pullFrame(220, rect, 712).scale)
  floating.resetPull()
  assert.equal(frames.size, 0)
  assert.equal(player.style.transform, undefined)
  assert.equal(details.style.opacity, undefined)
  assert.equal(shade.style.opacity, undefined)
  assert.equal(floating.pullTarget().corner, 'bottom-right')

  // A one-item mini-player has no summary bar below the video.
  floating.pull(850, 0)
  const withQueue = floating.pullTarget()
  floating.resetPull()
  panel.hidden = true
  floating.pull(850, 0)
  const single = floating.pullTarget()
  assert.equal(single.top - withQueue.top, 58)
  assert.equal(single.top + single.width * 9 / 16, 770)
  floating.resetPull()
})
