import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectSuggestions } from '../public/related.js'
import { PlayQueue, limit, queueEntry, similarItem } from '../public/queue.js'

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

test('replacing or clearing a queue resets history and preserves the capacity limit', () => {
  const queue = new PlayQueue([], true, 'all')
  queue.remember(tracks[0])
  queue.replace(Array(limit + 1).fill(tracks[1]), true)
  assert.equal(queue.history.length, 0)
  assert.equal(queue.items.length, limit)
  assert.equal(queue.add(tracks[2]), false)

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

test('rewinding past the queue limit leaves both lists intact', () => {
  const queue = new PlayQueue(Array(limit - 1).fill(tracks[3]))
  queue.history = tracks.slice(0, 2)
  assert.equal(queue.rewind(tracks[2], 0), null)
  assert.deepEqual(queue.history, tracks.slice(0, 2))
  assert.equal(queue.items.length, limit - 1)
})

test('only explicit entries participate in queue history, rewind and repeat all', () => {
  const queue = new PlayQueue(tracks.slice(1, 3), false, 'all')
  const outside = queueEntry(tracks[0])
  assert.equal(outside, null)
  assert.equal(queue.view({ item: tracks[0] }).current, null)
  const first = queue.next(outside, true)
  queue.consume(first)
  const second = queue.next(queueEntry(first))
  queue.consume(second)
  assert.deepEqual(queue.history, [first])
  queue.remember(second)
  assert.deepEqual(queue.view({ item: tracks[3] }).entries, [first, second])
  assert.equal(queue.rewind(outside, 0), first)
  assert.deepEqual(ids(queue), ['c'])
  const last = queue.next(first)
  queue.consume(last)
  queue.remember(last)
  assert.equal(queue.next(outside, true).id, 'b')
  assert.deepEqual(ids(queue), ['b', 'c'])
})

const video = (id, title, author) => ({ id, title, author })
const start = video('a', 'Mauro da Mantova dichiara guerra alla Zanzara', 'Canale A')
const match = video('b', 'MAURO DA MANTOVA in studio – La Zanzara')
const other = video('c', 'Un nuovo gioco per console')
const programme = video('d', 'Il meglio della Zanzara')

test('autoplay and visible suggestions favour the same person, then programme, then channel', () => {
  const channel = video('e', 'Un altro programma', 'canale a')
  const items = Object.freeze([other, channel, programme, match])
  const first = selectSuggestions(items, start, null, [])
  assert.deepEqual(first.suggestions, [match, programme, channel, other])
  assert.equal(first.related.id, match.id)
  const skipped = selectSuggestions(items, start, null, [match])
  assert.deepEqual(skipped.suggestions, [programme, channel, other, match])
  assert.equal(skipped.related.id, programme.id)
  assert.equal(selectSuggestions(items, start, null, items).related, null)
  assert.deepEqual(selectSuggestions(items, { id: 'a', title: null }, null, []).suggestions, items)
})

test('the first title keeps autoplay on topic across a change of guest, until a fresh selection', () => {
  const guest = video('e', 'Donato al telefono')
  const items = [video('f', 'Donato interviene'), programme, other]
  assert.equal(selectSuggestions(items, guest, start, [start, match]).related.id, programme.id)
  assert.equal(selectSuggestions(items, guest, null, [start, match]).related.id, 'f')
})
