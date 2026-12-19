import { test } from 'node:test'
import assert from 'node:assert/strict'
import { musicPicks } from '../public/music.js'
import { createMusicHistory, discoveryTracks, musicSources, seedCandidates } from '../src/discovery.js'

const song = (id, author, overrides = {}) => ({ kind: 'video', id, title: id, author, duration: 225, ...overrides })

const listened = (id, author) => song(id, author, { isMusic: true, watchedPercent: 80 })
const positions = { local: new Map(), remote: new Map() }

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
  assert.deepEqual(discoveryTracks([], refreshed, [], [[old, song('fresh', 'D')]]).map(t => t.id), ['fresh'])
  const offline = async () => { throw Error('offline') }
  assert.deepEqual(await history('one', 'client', offline), refreshed)
  assert.deepEqual(await history('two', 'client', offline), [])
  assert.deepEqual(await history('two', 'client', async () => ({ items: [next], more: offline })), [next])
})

test('history is bounded even when YouTube keeps sending continuations', async () => {
  const history = createMusicHistory()
  let reads = 0
  const load = async () => ({ items: [song('id' + reads++, 'A')], more: load })
  assert.equal((await history('one', null, load)).length, 20)
  assert.equal(reads, 20)
})

test('discoveries exclude exact replays, watched songs, seeds, albums and unrelated radio tails', () => {
  const shelves = [{ title: 'Preferiti che non ascolti da un po’', items: [song('favorite', 'Distant Dream')] }]
  const history = [song('watched', 'Band')]
  const stations = [[
    song('favorite', 'Distant Dream - Topic'), song('watched', 'Artist'), song('seed', 'Seed'),
    song('played', 'Played', { watchedPercent: 40 }), song('start', 'Seen', { resumeSeconds: 100 }),
    song('long', 'Long', { duration: 3800 }), song('Clip', 'News Podcast'), song('Full Album', 'Collection'),
    song('A', 'One'), song('A2', 'One - Topic')
  ], [song('B', 'Two'), song('C', 'Three'), song('played', 'Played')]]
  const picks = discoveryTracks(shelves, history, [song('seed', 'Seed')], stations)
  assert.deepEqual(picks.map(item => item.id), ['B', 'C'])
})

test('a different song by a familiar artist can lead, but the same recording cannot re-enter via a label', () => {
  const history = [song('old', 'Band - Topic', { title: 'First Song', isMusic: true, watchedPercent: 100 })]
  const station = [song('other', 'Other'), song('video', 'Label', { title: 'Band – First Song (Official Music Video)' }),
    song('new', 'BandVEVO', { title: 'Second Song' }), song('more', 'Label', { title: 'Band - Third Song' })]
  const picks = discoveryTracks([], history, [], [station])
  assert.deepEqual(musicPicks(picks, new Set(), [], positions).map(item => item.id), ['new', 'other'])
  assert.deepEqual(musicPicks(picks, new Set(['new']), [], positions).map(item => item.id), ['more', 'other'])
  assert.deepEqual(musicPicks(picks, new Set(), ['new'], positions).map(item => item.id), ['more', 'other'])
})

test('multiple independent recommendations count more than duplicate entries within one radio', () => {
  const a = song('a', 'One')
  const b = song('b', 'Two')
  const c = song('c', 'Three')
  const stations = [[a, a, a, b], [c, b]]
  assert.deepEqual(discoveryTracks([], [], [], stations), [b, a, c])
  assert.deepEqual(stations[0], [a, a, a, b])
})

test('refresh puts unseen picks first in server order and fills from the least recently shown', () => {
  const items = ['latest', 'played', 'new1', 'local', 'older', 'remote', 'new2'].map(id => ({ id }))
  const positions = { local: new Set(['local']), remote: new Set(['remote']) }
  const picks = musicPicks(items, new Set(['played']), ['latest', 'older'], positions)
  assert.deepEqual(picks.map(item => item.id), ['new1', 'new2', 'older', 'latest'])
})

test('a shorter fresh selection is preferable to padding it with recently shown tracks', () => {
  const songs = Array.from({ length: 14 }, (_, i) => song('s' + i, 'artist' + i))
  const recent = songs.slice(0, 7).map(item => item.id)
  assert.deepEqual(musicPicks(songs, new Set(), recent, positions), songs.slice(7))
  assert.equal(musicPicks(songs, new Set(), songs.map(item => item.id), positions).length, 5)
})

test('three visits to a cached selection show 39 distinct tracks before recycling', () => {
  const items = Array.from({ length: 48 }, (_, i) => song('song' + i, 'artist' + i))
  const candidates = discoveryTracks([], [], [], [items, items])
  assert.equal(candidates.length, 40)
  const positions = { local: new Map(), remote: new Map() }
  let shown = []
  for (let visit = 0; visit < 3; visit++) {
    const picks = musicPicks(candidates, new Set(), shown, positions)
    assert.equal(picks.length, 13)
    assert.equal(picks[0].id, items[visit * 13].id)
    shown = [...picks.map(item => item.id), ...shown]
  }
  assert.equal(new Set(shown).size, 39)
  assert.equal(musicPicks(candidates, new Set(), shown, positions)[0].id, 'song39')
})

test('a failed radio never lets a generic shelf fill Scopri', () => {
  const fresh = song('track', 'New')
  const rows = [{ title: 'Ascolta di nuovo', items: [song('earlier', 'Old')] },
    { title: 'Video musicali consigliati', items: [fresh, fresh] }]
  assert.deepEqual(discoveryTracks(rows, [], [], [[], []]), [])
})

test('favourite artists can anchor radios ahead of isolated history entries', () => {
  const history = [listened('once', 'Other'), listened('a', 'Band')]
  const sources = musicSources([], history, 0, [song('b', 'Band - Topic'), song('c', 'Favourite')])
  assert.deepEqual(sources.map(t => t.id), ['a', 'c', 'once'])
})
