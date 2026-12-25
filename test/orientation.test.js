import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browseScroll, phoneOrientation, uiPoint, uiRect } from '../public/orientation.js'

function device(t, phone) {
  const browser = Object.assign(new EventTarget(), { orientation: 0 })
  const landscape = Object.assign(new EventTarget(), { matches: false })
  const locks = []
  const orientation = {
    lock(mode) {
      locks.push(mode)
      return Promise.reject(new Error('Unsupported'))
    },
    unlock() { locks.push('auto') }
  }
  const main = { scrollTop: 0 }
  const page = { body: { dataset: {} }, scrollingElement: { scrollTop: 350 },
    querySelector: selector => selector === 'main' ? main : page.news }
  const globals = {
    window: browser, document: page, innerWidth: 844, innerHeight: 390,
    screen: { width: 844, height: 390, orientation },
    navigator: { userAgent: phone ? 'iPhone' : 'Macintosh' },
    matchMedia: query => query.includes('landscape') ? landscape : { matches: phone }
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name])
  }
  return { locks, main, page, rotate(angle) {
    browser.orientation = angle
    landscape.matches = !!angle
    browser.dispatchEvent(new Event('orientationchange'))
  } }
}

test('portrait fallback follows both handset directions and preserves taps, drag bounds and scroll', t => {
  const { rotate, main, page, locks } = device(t, true)
  const setOrientation = phoneOrientation()
  assert.deepEqual(locks, ['portrait'])
  rotate(90)
  assert.equal(page.body.dataset.upright, 'left')
  assert.equal(main.scrollTop, 350)
  const point = { clientX: 100, clientY: 30 }
  assert.deepEqual(uiPoint(point), { clientX: 360, clientY: 100 })
  const card = { getBoundingClientRect: () => ({ left: 100, top: 30, right: 180, bottom: 150, width: 80, height: 120 }) }
  assert.deepEqual(uiRect(card), { left: 240, top: 100, width: 120, height: 80, right: 360, bottom: 180 })
  rotate(-90)
  assert.equal(page.body.dataset.upright, 'right')
  assert.deepEqual(uiPoint(point), { clientX: 30, clientY: 744 })
  main.scrollTop = 500
  setOrientation('auto')
  assert.equal(page.body.dataset.upright, undefined)
  assert.equal(page.scrollingElement.scrollTop, 500)
  assert.equal(uiPoint(point), point)
  setOrientation('landscape')
  setOrientation('portrait')
  assert.deepEqual(locks, ['portrait', 'auto', 'landscape', 'auto', 'portrait'])
  rotate(0)
  assert.equal(page.body.dataset.upright, undefined)
})

test('returning to portrait does not briefly flip a landscape mini-player to the other side', t => {
  const { rotate, page, locks } = device(t, true)
  const setOrientation = phoneOrientation()
  setOrientation('auto')
  rotate(-90)
  setOrientation('portrait')
  assert.equal(page.body.dataset.upright, 'right')
  window.orientation = 0
  window.dispatchEvent(new Event('orientationchange'))
  assert.equal(page.body.dataset.upright, 'right')
  matchMedia('(orientation: landscape)').matches = false
  window.dispatchEvent(new Event('resize'))
  assert.equal(page.body.dataset.upright, undefined)
  assert.deepEqual(locks, ['portrait', 'auto', 'portrait'])
})

test('desktop windows never change the screen orientation', t => {
  const { locks } = device(t, false)
  assert.equal(phoneOrientation(), undefined)
  assert.deepEqual(locks, [])
})

test('news keeps the same mobile scroll container across portrait fallback and releases it on exit', t => {
  const { rotate, page } = device(t, true)
  page.news = { scrollTop: 2300 }
  phoneOrientation()
  rotate(90)
  assert.equal(browseScroll(), page.news)
  rotate(0)
  assert.equal(browseScroll().scrollTop, 2300)
  delete page.news
  assert.equal(browseScroll(), page.scrollingElement)
})
