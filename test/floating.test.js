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

test('the mobile picture shrinks around its moving centre and can retrace the pull', () => {
  const rect = { top: 47, width: 390, height: 219.375 }
  const pull = distance => pullFrame(distance, rect, 844)
  const half = pull(75)
  const small = pull(220)
  assert.ok(1 > half.scale && half.scale > small.scale)
  assert.equal(half.y + rect.height * half.scale / 2, 75 + rect.height / 2)
  assert.equal(small.scale, pull(360).scale)
  assert.ok(pull(360).y > small.y)
  assert.deepEqual(pull(0), { x: 0, y: 0, scale: 1 })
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

test('pulling from a saved top-left corner batches moves and lands bottom-right', t => {
  const frames = new Map()
  let reads = 0
  const rect = { left: 0, top: 40, width: 390, height: 219.375 }
  const stage = {
    getBoundingClientRect() { reads++; return rect },
    style: { removeProperty(key) { delete this[key] } }
  }
  const panel = { hidden: false }
  const parts = { '#stage': stage, '#mini': { hidden: true }, '#queue-panel': panel, '.deck': new EventTarget() }
  const player = {
    dataset: {}, classList: { add() {}, remove() {} },
    querySelector: key => parts[key]
  }
  const env = {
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

  const floating = floatingPlayer(player, () => {})
  assert.equal(player.dataset.corner, 'top-left')
  for (const y of [15, 55, 180]) floating.pull(y, 0)
  assert.equal(reads, 1)
  assert.equal(frames.size, 1)
  const [paint] = frames.values()
  frames.clear()
  paint()
  assert.match(stage.style.transform, /^translate3d/)
  floating.pull(220, -30)
  const target = floating.pullTarget()
  assert.equal(target.corner, 'bottom-right')
  assert.equal(target.width, rect.width * .64)
  floating.resetPull()
  assert.equal(frames.size, 0)
  assert.equal(stage.style.transform, undefined)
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
