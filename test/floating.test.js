import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nearestCorner } from '../public/floating.js'

test('the card snaps by its centre within the usable area, including an open queue', () => {
  const bounds = { left: 16, top: 80, width: 1200, height: 720 }
  const card = { width: 400, height: 300, left: 400, top: 200 }
  assert.equal(nearestCorner(card, bounds), 'top-left')
  assert.equal(nearestCorner({ ...card, left: 500 }, bounds), 'top-right')
  assert.equal(nearestCorner({ ...card, height: 530 }, bounds), 'bottom-left')
  assert.equal(nearestCorner({ ...card, height: 530, left: 500 }, bounds), 'bottom-right')
})
