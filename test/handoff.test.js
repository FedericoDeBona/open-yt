import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHandoff } from '../public/handoff.js'

function browser(t) {
  const storage = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }
  })
  globalThis.window = new EventTarget()
  globalThis.document = new EventTarget()
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    delete globalThis.window
    delete globalThis.document
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
}

const remote = { owner: crypto.randomUUID(), device: 'iPhone', revision: 'r1', data: { item: { id: 'abcdefghijk' } } }

test('a local video hides the offer immediately, even if the start request fails', async t => {
  browser(t)
  let state, offer
  const start = Promise.withResolvers()
  const player = createHandoff({
    api: (path, { method }) => method === 'POST' ? start.promise : Promise.resolve(remote),
    read: () => state, display: value => { offer = value }, notify() {}
  })
  player.connect()
  await Promise.resolve()
  assert.equal(offer.owner, remote.owner)
  state = { id: '12345678901', playing: true }
  const request = player.started()
  assert.equal(offer, null)
  start.reject(new Error('offline'))
  await request
  assert.equal(offer, null)
  assert.equal(player.take(), undefined)
  state.playing = false
  player.changed()
  assert.equal(offer.owner, remote.owner)
  state.playing = true
  player.changed()
  assert.equal(offer, null)
})

test('a browser remembers its own playback across login renewal and still accepts a different owner', async t => {
  browser(t)
  let offer, snapshot
  const first = createHandoff({
    api: async (path, { body }) => {
      if (body) snapshot = { ...remote, owner: body.owner }
      return snapshot
    },
    read: () => ({ id: remote.data.item.id, playing: true, data: remote.data }), display() {}
  })
  first.connect()
  await first.started()
  window.dispatchEvent(new Event('pagehide'))

  // With a new login cookie the server returns the full previous snapshot.
  globalThis.window = new EventTarget()
  globalThis.document = new EventTarget()
  const player = createHandoff({
    api: async () => snapshot, read: () => null, display: value => { offer = value }
  })
  player.connect()
  await Promise.resolve()
  assert.equal(offer, null)
  assert.equal(player.take(), undefined)
  snapshot = remote
  document.dispatchEvent(new Event('visibilitychange'))
  await Promise.resolve()
  assert.equal(player.take().owner, remote.owner)
  assert.equal(offer, null)
})

test('desktop claims the offered audio session before publishing its video mode', async t => {
  browser(t)
  const source = { ...remote, data: { ...remote.data, mode: 'audio' } }
  const sent = []
  let local, resumedAt
  const player = createHandoff({
    api: async (path, { body }) => {
      if (!body) return source
      sent.push(body)
      return { data: source.data, position: 23 }
    },
    read: () => local, display() {}, notify() {},
    receive(data, position) { resumedAt = position }
  })
  player.connect()
  await Promise.resolve()
  const { data } = player.take()
  local = { id: data.item.id, playing: true, data: { ...data, mode: 'video' } }
  await player.started()
  assert.equal(sent[0].action, 'take')
  assert.equal(sent[0].mode, 'audio')
  assert.equal(resumedAt, 23)
  assert.equal(sent[1].action, 'update')
  assert.equal(sent[1].data.mode, 'video')
})

test('opening a Safari video link can take only the matching video session', async t => {
  browser(t)
  const player = createHandoff({
    api: async () => ({ ...remote, data: { ...remote.data, mode: 'video' } }),
    read: () => null, display() {}
  })
  player.connect()
  await Promise.resolve()
  assert.equal(player.take('12345678901'), undefined)
  assert.equal(player.take(remote.data.item.id).owner, remote.owner)
})
