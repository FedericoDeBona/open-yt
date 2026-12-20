import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadingCards, loadingLayout } from '../public/loading.js'
import { readPage, skipLoaded, watchEnd } from '../public/pagination.js'

test('pagination retries expired cursors once and stops on a repeated cursor', async () => {
  const calls = []
  const page = await readPage('old', async cursor => {
    calls.push(cursor)
    if (cursor) throw { status: 410 }
    return { items: [], next: 'new' }
  })
  assert.deepEqual(calls, ['old', null])
  assert.deepEqual(page, { items: [], next: 'new', restarted: true })
  const failed = async () => { throw { status: 410 } }
  await assert.rejects(readPage('old', failed), { status: 410 })
  await assert.rejects(readPage(null, failed), { status: 410 })
  await assert.rejects(readPage('old', async () => { throw { status: 503 } }), { status: 503 })

  const last = await readPage('loop', async () => ({ items: [1], next: 'loop' }))
  assert.deepEqual(last, { items: [1], next: null })
})

test('recovery skips loaded rows across shifted pages and preserves repeated playlist entries', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c', entryId: 'original' }
  const keep = skipLoaded([{ items: [a, b] }, { items: [b, c] }])
  const extra = { ...c, entryId: 'another' }
  assert.deepEqual([extra, a, b].filter(keep), [extra])
  assert.deepEqual([b, c, b].filter(keep), [b])
  const post = { text: 'Una novità', published: 'oggi' }
  assert.deepEqual([post, { text: 'Altro' }].filter(skipLoaded([{ posts: [post] }])), [{ text: 'Altro' }])
})

test('an end marker fires once per page and ignores stale callbacks after navigation', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const observers = []
  class Observer {
    constructor(callback) { this.emit = value => callback([{ isIntersecting: value }]) }
    observe() { observers.push(this) }
    disconnect() { this.closed = true }
  }
  globalThis.window = Object.assign(new EventTarget(), { IntersectionObserver: Observer })
  globalThis.IntersectionObserver = Observer
  t.after(() => { delete globalThis.window; delete globalThis.IntersectionObserver })
  let calls = 0
  const load = () => calls++
  watchEnd({}, load)
  t.mock.timers.tick(0)
  observers[0].emit(false)
  assert.equal(calls, 0)
  observers[0].emit(true)
  observers[0].emit(true)
  assert.ok(observers[0].closed)
  assert.equal(calls, 1)
  const stop = watchEnd({}, load, { delay: 500 })
  t.mock.timers.tick(500)
  stop()
  observers[1].emit(true)
  watchEnd({}, load, { delay: 500 })()
  t.mock.timers.tick(500)
  assert.equal(observers.length, 2)
  assert.equal(calls, 1)
})

test('each page announces loading once, including when more items are appended', t => {
  globalThis.document = { createElement: () => ({ append() {}, setAttribute(name, value) { this[name] = value } }) }
  t.after(() => { delete globalThis.document })
  for (const section of ['home', 'music', 'library', 'history']) {
    for (const more of [false, true]) {
      const cards = loadingCards(loadingLayout({ section }), more)
      const status = cards.filter(card => card.role === 'status')
      assert.equal(status.length, 1, section)
      assert.ok(status[0]['aria-label'])
    }
  }
})
