import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNavigation } from '../public/navigation.js'

test('Back and Forward restore player size and pages without serializing the feed', () => {
  const home = { section: 'home', reveal() {} }
  const channel = { section: 'channel' }
  const start = { pages: [home], expanded: false }
  const watch = { pages: [home], expanded: true }
  const visit = { pages: [home, channel], expanded: false }
  const entries = []
  let index = 0
  const browser = new EventTarget()
  function move(delta) {
    index += delta
    browser.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[index] }))
  }
  browser.history = {
    replaceState(state) { entries[index] = structuredClone(state) },
    pushState(state) { entries.splice(++index, Infinity, structuredClone(state)) },
    back() { move(-1) }
  }
  const restored = []
  const navigation = createNavigation(browser, start, (view, direction) => restored.push([view, direction]))
  assert.equal(navigation.previous, undefined)
  assert.equal(navigation.back(true), false)
  navigation.push(watch)
  navigation.push({ ...watch })
  navigation.push(visit)
  assert.equal(entries.length, 3)
  assert.equal(navigation.previous, watch)
  move(-1)
  assert.equal(navigation.current, watch)
  assert.equal(navigation.previous, start)
  move(-1)
  assert.equal(navigation.current, start)
  move(1)
  move(1)
  assert.equal(navigation.back(true), true)
  assert.deepEqual(restored, [[watch, -1], [start, -1], [watch, 1], [visit, 1], [watch, 0]])
  navigation.back()
  navigation.back()
  assert.equal(index, 0)
  navigation.push(visit)
  assert.equal(entries.length, 2)
  assert.equal(navigation.current, visit)
})
