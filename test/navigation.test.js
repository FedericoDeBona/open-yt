import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNavigation, navigationProgress } from '../public/navigation.js'
import { trackpadHistory } from '../public/gestures.js'

test('Back and Forward restore player size and pages without serializing the feed', () => {
  const home = { section: 'home', reveal() {} }
  const channel = { section: 'channel' }
  const start = { pages: [home], expanded: false }
  const watch = { pages: [home], expanded: true }
  const visit = { pages: [home, channel], expanded: false }
  const entries = []
  let index = 0
  const browser = new EventTarget()
  function move(delta, hasUAVisualTransition = false) {
    index += delta
    browser.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[index], hasUAVisualTransition }))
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
  move(1, true)
  move(-1, true)
  assert.deepEqual(restored.slice(-2), [[visit, 0], [watch, 0]])
  navigation.back()
  navigation.back()
  assert.equal(index, 0)
  navigation.push(visit)
  assert.equal(entries.length, 2)
  assert.equal(navigation.current, visit)
})

test('gestures traverse native history once and discard forward entries after a new visit', () => {
  const browser = new EventTarget()
  const entries = []
  const moves = []
  let index = 0
  browser.history = {
    replaceState(state) { entries[index] = state },
    pushState(state) { entries.splice(++index, Infinity, state) },
    back() { moves.push(-1) },
    forward() { moves.push(1) }
  }
  function arrive() {
    index += moves.shift()
    browser.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[index] }))
  }
  const home = { pages: [{ section: 'home' }] }
  const search = { pages: [...home.pages, { section: 'search', query: 'example' }] }
  const watch = { ...search, expanded: true }
  let restored
  const nav = createNavigation(browser, home, (...args) => { restored = args })
  assert.equal(nav.back(), false)
  assert.equal(nav.forward(), false)
  nav.push(search)
  nav.push(watch)
  assert.equal(nav.back(), true)
  assert.equal(nav.back(), false)
  arrive()
  assert.deepEqual(restored, [search, -1, watch])
  assert.equal(nav.forward(), true)
  assert.equal(nav.forward(), false)
  arrive()
  assert.deepEqual(restored, [watch, 1, search])
  nav.back()
  arrive()
  nav.push({ pages: [{ section: 'music' }] })
  assert.equal(nav.forward(), false)
  assert.deepEqual(moves, [])
  assert.equal(JSON.stringify(entries).includes('example'), false)
})

test('successive trackpad gestures can leave a restored player in either direction', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const browser = new EventTarget()
  const states = []
  let index = 0
  function traverse(delta) {
    index += delta
    browser.dispatchEvent(Object.assign(new Event('popstate'), { state: states[index] }))
  }
  browser.history = {
    replaceState(state) { states[index] = state },
    pushState(state) { states.splice(++index, Infinity, state) },
    back() { traverse(-1) },
    forward() { traverse(1) }
  }
  const feed = { pages: [{ section: 'home' }] }
  const watch = { ...feed, expanded: true }
  const channel = { pages: [...feed.pages, { section: 'channel' }] }
  const visits = []
  const nav = createNavigation(browser, feed, page => visits.push(page))
  nav.push(watch)
  nav.push(channel)
  browser.document = Object.assign(new EventTarget(), {
    onscrollend: null,
    documentElement: { classList: { toggle() {} }, style: { setProperty() {} } }
  })
  browser.matchMedia = () => Object.assign(new EventTarget(), { matches: true })
  browser.scrollTo = ({ left }) => { browser.scrollX = left }
  trackpadHistory(browser, nav, dir => dir < 0 ? nav.back() : nav.forward(), () => true)
  function swipe(...deltas) {
    const initial = nav.current
    for (const deltaX of deltas) {
      const event = new Event('wheel', { cancelable: true })
      browser.dispatchEvent(Object.assign(event, { deltaX, deltaY: 0 }))
      browser.scrollX = Math.max(0, Math.min(120 * (!!nav.previous + !!nav.next), browser.scrollX + deltaX))
      browser.document.dispatchEvent(new Event('scroll'))
      t.mock.timers.tick(500)
      assert.equal(nav.current, initial)
    }
    browser.document.dispatchEvent(new Event('scrollend'))
  }
  swipe(-120, -70, -44, -15, -6, -2, -1)
  assert.deepEqual(visits, [watch])
  assert.equal(nav.previous, feed)
  assert.equal(nav.next, channel)
  swipe(145, -110)
  swipe(-180, 100)
  assert.deepEqual(visits, [watch])
  swipe(115, -85, 30)
  swipe(-125, -34, -9, -4, -1)
  swipe(-35, -80)
  swipe(120)
  swipe(120)
  assert.deepEqual(visits, [watch, channel, watch, feed, watch, channel])
  assert.equal(states.length, 3)
})

test('an ignored traversal releases the preview and leaves the history cursor intact', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const browser = new EventTarget()
  browser.history = { replaceState() {}, pushState() {}, back() {} }
  const first = { pages: [{}] }
  const second = { pages: [{}] }
  let cancelled = 0
  const nav = createNavigation(browser, first, () => assert.fail('unexpected traversal'), () => cancelled++)
  nav.push(second)
  assert.equal(nav.back(true), true)
  assert.equal(nav.canMove(-1), false)
  t.mock.timers.tick(1000)
  assert.equal(cancelled, 1)
  assert.equal(nav.current, second)
  assert.equal(nav.canMove(-1), true)
})

function progressBar(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const effects = []
  const line = {
    animate(frames) {
      const motion = { frames, cancel() { this.cancelled = true } }
      effects.push(motion)
      return motion
    }
  }
  globalThis.getComputedStyle = () => ({ transform: 'scaleX(.5)' })
  t.after(() => { delete globalThis.getComputedStyle })
  const preference = { matches: false }
  const desktop = { matches: true }
  const show = navigationProgress(line, preference, desktop)
  return { show, effects, preference, desktop }
}

test('fast and instantaneous navigations never show a loading or completion animation', async t => {
  const { show, effects } = progressBar(t)
  show()
  const page = Promise.withResolvers()
  const rendering = show(() => page.promise)
  t.mock.timers.tick(499)
  assert.equal(effects.length, 0)
  page.resolve('page')
  assert.equal(await rendering, 'page')
  t.mock.timers.tick(1000)
  assert.equal(effects.length, 0)
})

test('only the latest navigation can reveal and finish a partially filled bar', async t => {
  const { show, effects } = progressBar(t)
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const a = show(() => first.promise)
  t.mock.timers.tick(300)
  const b = show(() => second.promise)
  t.mock.timers.tick(499)
  assert.equal(effects.length, 0)
  t.mock.timers.tick(1)
  assert.equal(effects[0].frames[0].transform, 'scaleX(.4)')
  first.resolve()
  await a
  assert.equal(effects.length, 1)
  assert.ok(!effects[0].cancelled)
  second.resolve()
  await b
  assert.ok(effects[0].cancelled)
  assert.equal(effects.length, 2)
  assert.equal(effects[1].frames[0].transform, 'scaleX(.5)')
  assert.equal(effects[1].frames.at(-1).opacity, 0)
})

test('trackpad release and popstate share a single 500 ms delay and pending swipes can be cancelled', async t => {
  const { show, effects } = progressBar(t)
  show.start()
  t.mock.timers.tick(400)
  show.cancelStart()
  t.mock.timers.tick(500)
  assert.equal(effects.length, 0)
  show.start()
  t.mock.timers.tick(350)
  const page = Promise.withResolvers()
  const rendering = show(() => page.promise)
  t.mock.timers.tick(149)
  assert.equal(effects.length, 0)
  t.mock.timers.tick(1)
  assert.equal(effects.length, 1)
  page.resolve()
  await rendering
  assert.equal(effects.length, 2)
})

test('mobile and reduced motion skip the bar even for slow navigations', async t => {
  const { show, effects, desktop, preference } = progressBar(t)
  for (const mobile of [true, false]) {
    desktop.matches = !mobile
    preference.matches = !mobile
    const page = Promise.withResolvers()
    const rendering = show(() => page.promise)
    t.mock.timers.tick(2000)
    page.resolve('loaded')
    assert.equal(await rendering, 'loaded')
    assert.equal(effects.length, 0)
  }
})
