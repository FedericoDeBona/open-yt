import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PlayQueue, limit, similarItem } from '../public/queue.js'

const tracks = ['a', 'b', 'c', 'd'].map(id => ({ id }))
const ids = queue => queue.items.map(item => item.id)

test('shuffle preserves duplicates and restoring the original order skips played entries', t => {
  t.mock.method(Math, 'random', () => 0)
  const queue = new PlayQueue([...tracks, tracks[0]])
  queue.setShuffle(true)
  assert.deepEqual(ids(queue), ['b', 'c', 'd', 'a', 'a'])
  const first = queue.next(null)
  assert.equal(queue.items[0], first)
  queue.consume(first)
  queue.add({ id: 'e' })
  const restored = new PlayQueue(JSON.parse(JSON.stringify(queue.items)), true)
  restored.setShuffle(false)
  assert.deepEqual(ids(restored), ['a', 'c', 'd', 'a', 'e'])
})

test('repeat one affects automatic advance only and previous puts the current item back first', () => {
  const queue = new PlayQueue(tracks.slice(1), false, 'one')
  assert.equal(queue.next(tracks[0], true), tracks[0])
  assert.deepEqual(ids(queue), ['b', 'c', 'd'])
  const next = queue.next(tracks[0])
  queue.consume(next)
  assert.equal(queue.previous(next), tracks[0])
  assert.deepEqual(ids(queue), ['b', 'c', 'd'])
})

test('repeat all cycles through the selection, stopping at the end when disabled', () => {
  const queue = new PlayQueue(tracks, false, 'all')
  let current = null
  for (const id of ['a','b','c','d','a','b','c','d']) {
    current = queue.next(current, true)
    assert.equal(current.id, id)
    queue.consume(current)
  }
  queue.repeat = 'off'
  assert.equal(queue.next(current, true), undefined)
})

test('a new selection clears the old playback history and respects capacity', () => {
  const queue = new PlayQueue([], false, 'invalid')
  assert.equal(queue.repeat, 'off')
  queue.remember(tracks[0])
  queue.replace(Array(limit + 1).fill(tracks[1]), true)
  assert.equal(queue.history.length, 0)
  assert.equal(queue.items.length, limit)
  assert.equal(queue.add(tracks[2]), false)
})

test('clearing the queue drops the playlist and playback history while preserving playback settings', () => {
  const queue = new PlayQueue(tracks.slice(1), true, 'all')
  queue.playlist = { id: 'list', title: 'Playlist' }
  queue.remember(tracks[0])
  queue.clear()
  assert.deepEqual(queue.items, [])
  assert.deepEqual(queue.history, [])
  assert.equal(queue.playlist, null)
  assert.equal(queue.shuffle, true)
  assert.equal(queue.repeat, 'all')
})

test('play next promotes the selected occurrence without starting or losing any other tracks', () => {
  const queue = new PlayQueue([...tracks, tracks[1]])
  const [a, b, c, d, duplicate] = queue.items
  queue.moveToFront(duplicate)
  assert.equal(queue.items[0], duplicate)
  assert.deepEqual(queue.items, [duplicate, a, b, c, d])
  queue.moveToFront(duplicate)
  queue.moveToFront({ id: 'unknown' })
  assert.equal(queue.next(null), duplicate)
  queue.consume(duplicate)
  assert.deepEqual(queue.items, [a, b, c, d])
})

test('automatic playback skips previous tracks, the current video and playlists and keeps the Music origin', () => {
  const history = [tracks[0]]
  const current = { ...tracks[1], fromMusic: true }
  const candidates = [{ kind: 'playlist', id: 'list' }, ...tracks]
  assert.deepEqual(similarItem(candidates, current, history), { id: 'c', fromMusic: true })
  assert.equal(similarItem(tracks.slice(0, 2), current, history), null)
  assert.deepEqual(similarItem(candidates, tracks[0], []), { id: 'b', fromMusic: false })
  assert.equal(tracks[2].fromMusic, undefined)
})

test('choosing a played row restores the intervening tracks in playback order', () => {
  const queue = new PlayQueue([tracks[3]])
  queue.history = tracks.slice(0, 2)
  assert.equal(queue.rewind(tracks[2], 0), tracks[0])
  assert.deepEqual(queue.history, [])
  assert.deepEqual(ids(queue), ['b', 'c', 'd'])
})

test('rewinding past the queue limit leaves both lists intact', () => {
  const queue = new PlayQueue(Array(limit - 1).fill(tracks[3]))
  queue.history = tracks.slice(0, 2)
  assert.equal(queue.rewind(tracks[2], 0), null)
  assert.deepEqual(queue.history, tracks.slice(0, 2))
  assert.equal(queue.items.length, limit - 1)
})
