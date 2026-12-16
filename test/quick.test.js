import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quickLinks, sameShortcut, setQuickLink } from '../public/quick.js'

function browser(t) {
  const data = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) }
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  t.mock.method(globalThis, 'fetch', () => assert.fail('Shortcuts must not contact the server'))
}

test('quick links stay local and distinguish playlists from videos with the same id', t => {
  browser(t)
  const item = { id: 'abcdefghijk', title: 'Film', author: 'Autore', duration: 123 }
  const playlist = { kind: 'playlist', source: 'library', id: item.id, title: 'Viaggi', author: '' }
  setQuickLink('a', { ...item, ticket: 'private', url: 'stream', canDismiss: true }, true)
  setQuickLink('a', item, true)
  setQuickLink('a', playlist, true)
  assert.deepEqual(quickLinks('a'), [playlist, { kind: 'video', ...item }])
  assert.deepEqual(quickLinks('b'), [])
  assert.ok(sameShortcut(item, quickLinks('a')[1]))
  setQuickLink('a', item, false)
  assert.deepEqual(quickLinks('a'), [playlist])
  setQuickLink('a', playlist, false)
  assert.deepEqual(quickLinks('a'), [])
})

test('mixes keep the seed and source, invalid local entries are ignored', t => {
  browser(t)
  const mix = { kind: 'playlist', source: 'music', id: 'RDfake', seed: 'abcdefghijk',
    title: 'Mix', author: 'Radio', thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg' }
  localStorage.setItem('a', 'broken')
  assert.deepEqual(quickLinks('a'), [])
  localStorage.setItem('a', JSON.stringify([null, {}, { ...mix, id: '../' }]))
  setQuickLink('a', mix, true)
  assert.deepEqual(quickLinks('a'), [mix])
  setQuickLink('a', { ...mix, source: '../', seed: '?', thumbnail: '/api/session' }, true)
  assert.deepEqual(quickLinks('a'), [{ kind: 'playlist', id: mix.id, title: 'Mix', author: 'Radio', source: 'home' }])
})
