import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMusicHistory, musicSources, seedCandidates } from '../src/discovery.js'

const song = (id, author, overrides = {}) => ({ kind: 'video', id, title: id, author, duration: 225, ...overrides })

const listened = (id, author) => song(id, author, { isMusic: true, watchedPercent: 80 })

test('radios use actual listens, favor repeated artists and ignore generic mixes and early skips', () => {
  const history = [listened('a', 'One'), listened('b', 'Two'), listened('c', 'Two - Topic'),
    song('skip', 'Skipped', { watchedPercent: 3, isMusic: true }),
    song('news', 'News', { watchedPercent: 100 })]
  const shelves = [{ title: 'Consigliati', items: [{ id: 'RDTM1', kind: 'playlist' },
    song('hit', 'Famous', { radio: 'RDhit' })] }]
  const sources = musicSources(shelves, history)
  assert.deepEqual(sources.map(t => t.radio), ['RDb', 'RDa'])
  assert.deepEqual(musicSources(shelves, history, 1).map(t => t.radio), ['RDc', 'RDa'])
  assert.equal(history[1].radio, undefined)
  assert.deepEqual(musicSources(shelves, []), [])
  assert.equal(seedCandidates(Array(55).fill(history[0])).length, 50)
  assert.ok(!seedCandidates(history).some(t => t.id === 'skip'))
})

test('fallback only uses replay shelves with valid, distinct songs', () => {
  const shelves = [
    { title: 'Consigliati', items: [song('other', 'Other', { radio: 'RDother' })] },
    { title: 'Riascolta', items: [
      song('podcast', 'Podcast'), song('known', 'Known - Topic'), song('same', 'KnownVEVO'),
      song('skip', 'Skipped', { watchedPercent: 1 }), song('recent', 'Recent')
    ] }
  ]
  assert.deepEqual(musicSources(shelves, []).map(item => item.id), ['known', 'recent'])
})

test('history follows continuations, refreshes the head and isolates accounts', async () => {
  const history = createMusicHistory()
  const first = song('first', 'A')
  const old = song('older', 'B')
  const next = song('next', 'C')
  let reads = 0
  const load = async () => ({ items: [first], more: async client => {
    assert.equal(client, 'client')
    reads++
    return { items: [first, old] }
  } })
  assert.deepEqual(await history('one', 'client', load), [first, old])
  const refreshed = await history('one', 'client', async () => ({ items: [next, first], more: load }))
  assert.deepEqual(refreshed, [next, first, old])
  assert.equal(reads, 1)
  assert(refreshed.includes(old))
  const offline = async () => { throw Error('offline') }
  assert.deepEqual(await history('one', 'client', offline), refreshed)
  assert.deepEqual(await history('two', 'client', offline), [])
  assert.deepEqual(await history('two', 'client', async () => ({ items: [next], more: offline })), [next])
})

test('history is bounded even when YouTube keeps sending continuations', async () => {
  const history = createMusicHistory()
  let reads = 0
  const load = async () => {
    if (++reads > 20) throw Error('unbounded pagination')
    return { items: [song('id' + reads, 'A')], more: load }
  }
  const items = await history('one', null, load)
  assert.ok(items.length > 0 && reads <= 20)
})

test('each refresh rotates artists, retains a recent listen and respects the profile order', () => {
  const favourites = Array.from({ length: 10 }, (_, i) => song('s' + i, 'artist' + i))
  const history = [listened('recent', 'New')]
  const rounds = favourites.map((_, i) => musicSources([], history, i, favourites).map(track => track.id))
  assert.deepEqual(rounds[0].slice(0, 2), ['s0', 'recent'])
  assert(rounds.every(ids => ids.length === 5 && new Set(ids).size === 5 && ids.includes('recent')))
  assert.equal(new Set(rounds.flat()).size, 11)
  assert.equal(new Set(rounds.map(ids => ids.slice(0, 3).join())).size, 10)
})

test('device progress can restore a missing bookmark, never bypass category verification', () => {
  const track = song('music', 'Artist', { musicListen: true })
  assert.deepEqual(seedCandidates([track]), [track])
  assert.deepEqual(musicSources([], [track]), [])
  assert.equal(musicSources([], [{ ...track, isMusic: true }])[0].id, 'music')
})
