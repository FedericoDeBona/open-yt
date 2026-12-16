import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nearestCorner, pullFrame } from '../public/floating.js'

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
  const pull = distance => pullFrame(distance, rect, 844, false)
  const half = pull(75)
  const small = pull(220)
  assert.ok(1 > half.scale && half.scale > small.scale)
  assert.equal(half.y + rect.height * half.scale / 2, 75 + rect.height / 2)
  assert.equal(small.scale, pull(360).scale)
  assert.ok(pull(360).y > small.y)
  assert.deepEqual(pull(0), { x: 0, y: 0, scale: 1, fold: 0 })
})

test('a long pull mirrors the saved side and keeps the picture visible above the viewport edge', () => {
  const rect = { top: 26, width: 320, height: 180 }
  const left = pullFrame(520, rect, 568, true)
  const right = pullFrame(520, rect, 568, false)
  assert.ok(left.x > 0 && left.x < right.x)
  assert.ok(Math.abs(left.x + right.x + rect.width * left.scale - rect.width) < .001)
  assert.ok(rect.top + left.y + rect.height * left.scale < 568)
})
