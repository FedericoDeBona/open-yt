import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keepPlace } from '../public/briefing-position.js'

function page() {
  const view = { scrollTop: 1080, clientHeight: 600 }
  const root = { isConnected: true, get childElementCount() { return this.children.length } }
  const card = () => ({ height: 190, parentElement: root })
  root.children = Array.from({ length: 30 }, card)
  const rect = row => {
    const above = root.children.slice(0, root.children.indexOf(row))
    const top = above.reduce((n, item) => n + item.height, 0) - view.scrollTop
    return { top, bottom: top + row.height }
  }
  return { view, root, card, rect, change: update => keepPlace(root, update, view, rect) }
}

test('new headlines and delayed cover layout preserve the article at the centre of the viewport', () => {
  const { root, view, card, rect, change } = page()
  const current = root.children[7]
  const before = rect(current)
  change(() => root.children.unshift(card(), card()))
  assert.deepEqual(rect(current), before)
  change(() => { root.children[2].height -= 65 })
  assert.deepEqual(rect(current), before)
  change(() => {
    root.children.unshift(card())
    view.scrollTop += 190 // The browser has already anchored this insertion.
  })
  assert.deepEqual(rect(current), before)
})

test('expiring or promoting the visible article anchors the surrounding stories instead of jumping to the top', () => {
  for (const promote of [false, true]) {
    const { root, rect, view, change } = page()
    view.scrollTop = 1175 // the next card is closer than the preceding one
    const neighbour = root.children[8]
    const before = rect(neighbour)
    change(() => {
      const [moved] = root.children.splice(7, 1)
      if (promote) root.children.unshift(moved)
      else moved.parentElement = null
    })
    assert.deepEqual(rect(neighbour), before)
  }
})

test('a reader at the top sees new stories immediately and total replacement leaves no stale position', () => {
  const { root, view, change, card } = page()
  view.scrollTop = 0
  change(() => root.children.unshift(card()))
  assert.equal(view.scrollTop, 0)
  view.scrollTop = 900
  change(() => {
    for (const c of root.children) c.parentElement = null
    root.children = [card()]
    view.scrollTop = 0
  })
  assert.equal(view.scrollTop, 0)
})
