import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exclusiveFiles, localTrack, playlistPlan, remaining, saveTracks, withCooldown } from '../public/download-playlists.js'

const song = n => ({ id: 'song' + String(n).padStart(7, '0'), title: 'Brano ' + n, duration: 30 })
const a = song(1), b = song(2), c = song(3)
const playlist = { id: 'PLtest', source: 'library', kind: 'playlist' }

test('a full playlist follows fresh pages beyond the playback limit and across empty pages', async () => {
  const requests = []
  const pages = [
    { items: Array.from({ length: 100 }, (_, i) => song(i)), next: 'a' },
    { items: [playlist], next: 'b' }, { items: [], next: 'c' },
    { items: [song(100), a] }
  ]
  const tracks = await playlistPlan(playlist, async path => {
    requests.push(path)
    return pages.shift()
  })
  assert.deepEqual(requests, ['', '?cursor=a', '?cursor=b', '?cursor=c'].map(q => '/library/playlists/PLtest' + q))
  assert.equal(tracks.length, 102)
  assert.equal(tracks[101].id, a.id)
  assert.equal(remaining(tracks, new Map([[b.id, {}]])).length, 100)
})

test('album downloads preserve the artist and omit watch seeds, transient links and private metadata', async () => {
  const item = { ...playlist, id: 'OLAKtest', author: 'Autore', source: 'music', seed: a.id }
  const tracks = await playlistPlan(item, async path => {
    assert.equal(path, '/music/collections/OLAKtest')
    return { items: [{ ...a, thumbnail: 'private', entryId: 'private' }, { id: 'bad' }] }
  })
  assert.deepEqual(tracks, [{ ...a, author: 'Autore', fromMusic: true, isMusic: false }])
  await playlistPlan({ ...item, id: 'RDfake' }, async path => {
    assert.equal(path, '/music/collections/RDfake?seed=' + a.id)
    return { items: [a] }
  })
})

test('a repeated continuation fails instead of saving a truncated or endless collection', async () => {
  await assert.rejects(playlistPlan(playlist, async () => ({ items: [a], next: 'same' })), /ripetuto/)
})

test('completed songs are reused and unavailable songs do not block later ones', async () => {
  const tracks = [a, b, b, c]
  const saved = new Map([[a.id, {}]])
  const calls = []
  const failed = await saveTracks(remaining(tracks, saved), new AbortController().signal, async item => {
    calls.push(item)
    if (item === b) throw new Error('unavailable')
    saved.set(item.id, {})
  })
  assert.deepEqual(calls, [b, c])
  assert.deepEqual(failed, [b])
  assert.deepEqual(remaining(tracks, saved), [b])
})

test('a user cancellation or exhausted storage stops the playlist immediately', async () => {
  for (const reason of ['AbortError', 'QuotaExceededError']) {
    const controller = new AbortController()
    let count = 0
    await assert.rejects(saveTracks([a, b, c], controller.signal, async () => {
      count++
      if (reason === 'AbortError') controller.abort()
      throw new DOMException('stop', reason)
    }), { name: reason })
    assert.equal(count, 1)
  }
})

test('a temporary rate limit waits and retries the same track, and can be cancelled', async t => {
  const controller = new AbortController()
  let calls = 0
  const get = async () => {
    if (++calls === 2) return a
    throw Object.assign(new Error('rate'), { status: 429 })
  }
  const timer = global.setTimeout
  t.mock.method(global, 'setTimeout', (callback, ms) => {
    assert.equal(ms, 61000)
    return timer(callback, 1)
  })
  assert.equal(await withCooldown(get, controller.signal, () => {}), a)
  await assert.rejects(withCooldown(get, controller.signal, () => controller.abort()), { name: 'AbortError' })
  assert.equal(calls, 3)
})

test('offline playback skips missing files, preserves duplicate positions and uses only the saved audio', () => {
  const saved = new Map([[a.id, { visual: {}, height: 720 }], [c.id, {}]])
  const group = { tracks: [a, b, a, c] }
  assert.equal(localTrack(group, saved).visual, null)
  assert.equal(localTrack(group, saved, 1).index, 2)
  assert.equal(localTrack(group, saved, 1, -1).index, 0)
  assert.equal(localTrack(group, saved, 4), undefined)
})

test('removing a group keeps personal downloads and files referenced by another collection', () => {
  const group = { tracks: [a, b, c], key: 'first', owner: 'demo' }
  const other = { tracks: [b], key: 'second', owner: 'demo' }
  const files = [a, b, c].map(item => ({ item, playlistOnly: item !== c, owner: 'demo' }))
  const foreign = { ...files[0], owner: 'other' }
  assert.deepEqual(exclusiveFiles(group, [group, other, ...files, foreign]), [files[0]])
})
