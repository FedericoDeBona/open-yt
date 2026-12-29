import { test } from 'node:test'
import assert from 'node:assert/strict'
import { floatingPlayer, nearestCorner, shouldFoldVideo, stashEdge } from '../public/floating.js'

test('only a fast outward push hides the card on the dominant edge', () => {
  const flick = (overX, overY, x, y, time) => stashEdge(overX, overY, [{ x: 0, y: 0, time: 0 }, { x, y, time }])
  assert.equal(flick(45, 0, 60, 12, 70), 'right')
  assert.equal(flick(-32, 0, -48, 0, 50), 'left')
  assert.equal(flick(-26, -40, -36, -52, 65), 'top')
  assert.equal(flick(0, 50, 0, 100, 90), 'bottom')
  assert.equal(flick(12, 0, 80, 0, 60), null)
  assert.equal(flick(60, 0, 22, 0, 90), null)
  assert.equal(flick(60, 0, -48, 0, 55), null)
})

test('the card snaps by its centre within the usable area, including an open queue', () => {
  const bounds = { left: 16, top: 80, width: 1200, height: 720 }
  const card = { width: 400, height: 300, left: 400, top: 200 }
  assert.equal(nearestCorner(card, bounds), 'top-left')
  assert.equal(nearestCorner({ ...card, left: 500 }, bounds), 'top-right')
  assert.equal(nearestCorner({ ...card, height: 530 }, bounds), 'bottom-left')
  assert.equal(nearestCorner({ ...card, height: 530, left: 500 }, bounds), 'bottom-right')
})

test('a deliberate pull docks the video unless reversed', () => {
  assert.ok(shouldFoldVideo(110, 1500, 110))
  assert.ok(shouldFoldVideo(54, 100, 54))
  assert.ok(!shouldFoldVideo(22, 30, 22))
  assert.ok(!shouldFoldVideo(50, 90, 110))
})

function setupPlayer(t) {
  const frames = new Map()
  const rect = { left: 0, top: 40, width: 390, height: 219.375 }
  const stageClasses = new Set()
  const stage = { getBoundingClientRect: () => rect, classList: { contains: name => stageClasses.has(name) } }
  const style = () => ({ removeProperty(key) { delete this[key] } })
  const details = { style: style() }, shade = { style: style() }
  const panel = { hidden: false }
  const parts = { '#stage': stage, '#mini': { hidden: true }, '#queue-panel': panel, '.deck': new EventTarget() }
  parts['#mini-restore'] = new EventTarget()
  parts['#mini-resize'] = new EventTarget()
  parts['#watch-body'] = details
  parts['#pull-shade'] = shade
  const classes = new Set()
  const player = {
    style: style(), dataset: {}, classList: {
      add: name => classes.add(name), remove: name => classes.delete(name),
      contains: name => classes.has(name), toggle: (name, value) => value ? classes.add(name) : classes.delete(name)
    },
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

  const floating = floatingPlayer(player, () => {})
  return { floating, player, stageClasses, mini: parts['#mini'], deck: parts['.deck'], frames }
}

test('minimizing in audio mode reveals the Music bar and switching back restores the video card', t => {
  const { floating, player, stageClasses, mini, deck } = setupPlayer(t)
  deck.classList = { remove() {} }
  deck.style = { removeProperty() {} }
  mini.hidden = false
  player.classList.add('floating')
  player.dataset.stashed = 'left'
  deck.inert = true
  stageClasses.add('audio')
  floating.show(true)
  assert.ok(player.classList.contains('music-bar'))
  assert.equal(player.dataset.stashed, undefined)
  assert.equal(deck.inert, false)
  stageClasses.delete('audio')
  floating.show(true)
  assert.equal(player.classList.contains('music-bar'), false)
  assert.equal(mini.hidden, false)
})

test('dragging a video to the dock changes its corner and resets the drag', t => {
  const { floating, player, frames } = setupPlayer(t)
  assert.equal(player.dataset.corner, 'top-left')
  floating.pull(220, -30)
  const [paint] = frames.values()
  paint()
  assert.equal(floating.pullTarget().corner, 'bottom-right')
  floating.resetPull()
  assert.equal(player.style.transform, undefined)
})
