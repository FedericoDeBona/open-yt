import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyQuickChange, quickLinks, quickTracks, sameShortcut, shortcut, shortcutId } from '../public/quick.js'
import { createQuickSync } from '../public/quick-sync.js'

function browser(t) {
  const data = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: {
      getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)
    }
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
}

const video = { kind: 'video', id: 'abcdefghijk', title: 'Film', author: 'Autore', duration: 123 }
const playlist = { kind: 'playlist', source: 'library', id: video.id, title: 'Viaggi', author: '' }
const mix = { kind: 'playlist', source: 'music', id: 'RDfake', seed: video.id,
  title: 'Mix', author: 'Radio', thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg' }

test('quick playback follows library pages in order, preserves duplicates and stops at the queue limit', async () => {
  const second = { ...video, id: 'bcdefghijkl' }
  const paths = []
  const tracks = await quickTracks(playlist, async path => {
    paths.push(path)
    return paths.length === 1 ? { items: [video, playlist], next: 'more' }
      : { items: [second, video, second], next: 'unused' }
  }, 3)
  assert.deepEqual(paths, ['/library/playlists/abcdefghijk', '/library/playlists/abcdefghijk?cursor=more'])
  assert.deepEqual(tracks, [video, second, video])
})

test('direct mixes keep the seed and Music context without changing cached videos', async () => {
  for (const source of ['home', 'music', 'search']) {
    const tracks = await quickTracks({ ...mix, source }, async path => {
      assert.equal(path, '/' + source + '/collections/RDfake?seed=abcdefghijk')
      return { items: [video] }
    }, 100)
    assert.deepEqual(tracks, [source === 'music' ? { ...video, fromMusic: true } : video])
  }
  assert.equal(video.fromMusic, undefined)
})

test('empty quick playlists stop after two empty pages and request errors reach the caller', async () => {
  let requests = 0
  assert.deepEqual(await quickTracks(playlist, async () => ({ items: [], next: ++requests }), 100), [])
  assert.equal(requests, 2)
  await assert.rejects(quickTracks(playlist, async () => { throw new Error('offline') }, 100), /offline/)
})

test('import keeps only shortcut metadata, including mix source and seed', t => {
  browser(t)
  localStorage.setItem('a', 'broken')
  assert.deepEqual(quickLinks('a'), [])
  localStorage.setItem('a', JSON.stringify([null, {}, { ...mix, id: '../' }, mix,
    { ...video, ticket: 'private', url: 'stream', canDismiss: true }]))
  assert.deepEqual(quickLinks('a'), [mix, video])
  assert.deepEqual(quickLinks('b'), [])
  assert.deepEqual(shortcut({ ...mix, source: '../', seed: '?', thumbnail: '/api/session' }),
    { kind: 'playlist', id: mix.id, title: 'Mix', author: 'Radio', source: 'home' })
})

test('shortcuts retain music context across devices without saving a bookmark', () => {
  for (const item of [{ ...video, fromMusic: true }, { ...video, isMusic: true }, { ...mix, fromMusic: true }]) {
    assert.deepEqual(shortcut(shortcut({ ...item, resumeSeconds: 60, watchedPercent: 50 })), item)
  }
  assert.deepEqual(shortcut({ ...video, fromMusic: 'false', isMusic: 1 }), video)
})

test('reordering is relative, distinguishes equal ids and never restores a deleted item', () => {
  const initial = [video, mix, playlist]
  assert.ok(!sameShortcut(video, playlist))
  const moved = applyQuickChange(initial, { action: 'move', item: video, before: shortcutId(playlist) })
  assert.deepEqual(moved, [mix, video, playlist])
  assert.deepEqual(initial, [video, mix, playlist])
  assert.deepEqual(applyQuickChange(moved, { action: 'move', item: mix, before: null }), [video, playlist, mix])
  assert.deepEqual(applyQuickChange([playlist], { action: 'move', item: video, before: null }), [playlist])
  assert.deepEqual(applyQuickChange([playlist, mix], { action: 'move', item: playlist, before: shortcutId(video) }), [mix, playlist])
})

test('migration waits for confirmation and a failed edit restores the confirmed order', async t => {
  browser(t)
  localStorage.setItem('old', JSON.stringify([video, playlist]))
  const errors = []
  const sync = createQuickSync(async (url, options) => {
    if (!options.body) return new Promise(resolve => options.signal.addEventListener('abort', () => resolve(null)))
    if (options.body.action === 'import') return { revision: 1, entries: [mix, ...options.body.items] }
    throw new Error('offline')
  }, () => {}, message => errors.push(message))
  t.after(() => sync.show(false))
  sync.connect('old')
  sync.show(true)
  assert.deepEqual(sync.entries(), [video, playlist])
  await t.waitFor(() => assert.equal(localStorage.getItem('old'), undefined))
  assert.deepEqual(sync.entries(), [mix, video, playlist])
  sync.edit({ action: 'move', item: mix, before: null })
  assert.deepEqual(sync.entries(), [video, playlist, mix])
  await t.waitFor(() => assert.ok(errors.length))
  assert.deepEqual(sync.entries(), [mix, video, playlist])
  assert.deepEqual(quickLinks('old-shared'), [mix, video, playlist])
})
