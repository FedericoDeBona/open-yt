import test from 'node:test'
import assert from 'node:assert/strict'
import { discoveryRadios } from '../src/music-discovery.js'
import { musicHighlights } from '../src/discovery.js'
import { freshStation, musicArtists } from '../public/music.js'

const song = (id, author = id, title = id) => ({ kind: 'video', id, author, title, duration: 210 })
const mix = (id, title = id) => ({ kind: 'playlist', id, title, seed: id + '-seed' })
const seed = song('seed', 'Bandmetal')
const canonical = song('seed', 'Band')
const input = {
  shelves: [], history: [song('old', 'Known - Topic', 'Hit')], liked: [], sources: [seed],
  previous: new Set(), round: 0, stations: [[canonical, song('one'), song('two')]]
}
const songs = Array.from({ length: 28 }, (_, i) => song('artist' + i))
const load = async id => id === 'seed' ? [canonical, song('one'), song('two'), ...songs]
  : [song(id), ...songs.slice(0, 4), song('neighbour'), song('unrelated' + id)]

test('both slots stay connected to the listener and ignore seasonal and generic shelves', async () => {
  const shelves = [
    { title: 'Mix per mood e genere', items: [mix('RDGholiday')] },
    { title: 'Musica', items: [{ ...song('mistletoe', 'Justin Bieber'), radio: 'RDholiday' }] },
    { title: 'Classifiche', items: [mix('PLtop')] }
  ]
  const requests = []
  const radios = await discoveryRadios({ ...input, shelves }, id => { requests.push(id); return load(id) })
  assert.deepEqual(requests, ['seed', 'one', 'two'])
  assert.deepEqual(radios.map(row => row.discovery), ['similar', 'explore'])
  assert.equal(radios[0].seed, 'artist0')
  assert.equal(radios[1].seed, 'neighbour')
  const all = radios.flatMap(row => row.selection)
  assert.equal(all.length, 20)
  assert.equal(new Set(all.flatMap(musicArtists)).size, 20)
  assert(all.every(item => songs.includes(item) || item.id === 'neighbour'))
  const grid = musicHighlights([{ title: 'Mix', items: [1, 2, 3, 4, 5].map(i => mix('RDT' + i)) }], [], [], radios)
  assert.deepEqual(grid.map(item => item.id), ['RDT1', 'RDT2', 'RDartist0', 'RDT3', 'RDT4', 'RDneighbour'])
})

test('both queues exclude familiar artists, other uploads, likes, aliases, collaborations and partial plays', async () => {
  const shelves = [
    { title: 'Ascolta di nuovo', items: [song('replay', 'Repeat')] },
    { title: 'Mix', items: [mix('RDE123', 'Personal')] }
  ]
  const known = [
    song('old', 'Label'), song('mv', 'Label', 'Known – Hit (Official Video)'), song('album', 'KnownVEVO'),
    song('feat', 'Someone, Known'), song('other', 'Band'), song('alias', 'Bandmetal'),
    song('duet', 'Somebody e Repeat'), song('liked', 'Liked'), song('personal', 'Personal'),
    { ...song('seen'), watchedPercent: 1 }, song('different', 'seen')
  ]
  const radios = await discoveryRadios({ ...input, shelves, liked: [song('like', 'Liked - Topic')] },
    async id => id === 'seed' ? [canonical, ...known, ...songs] : [])
  assert.equal(radios.length, 2)
  assert(radios.flatMap(row => row.selection).every(item => songs.includes(item)))
})

test('a disconnected neighbouring radio cannot supply even a shared holiday hit', async () => {
  const radios = await discoveryRadios(input, async id => id === 'seed' ? load(id)
    : [song(id), song('mistletoe'), song('christmas'), song('lastChristmas')])
  assert.equal(radios.length, 2)
  assert(radios.flatMap(row => row.selection).every(item => songs.includes(item)))
})

test('refresh favours different artists and Nuovi per te prefers lower play counts within the radio', async () => {
  const counts = async ids => new Map(ids.map(id => [id, id === 'artist5' ? 100 : 2000000]))
  const radios = await discoveryRadios(input, load, counts)
  assert.equal(radios[0].seed, 'artist5')
  const previous = new Set(radios.map(row => row.selection[0]).flatMap(musicArtists))
  const next = await discoveryRadios({ ...input, previous }, load, counts)
  assert(!next.flatMap(row => row.selection).flatMap(musicArtists).some(name => previous.has(name)))
})

test('missing or mismatched radios never fall back to generic recommendations', async () => {
  assert.deepEqual(await discoveryRadios({ ...input, sources: [] }, load), [])
  assert.deepEqual(await discoveryRadios(input, async () => { throw Error('unavailable') }), [])
  assert.deepEqual(await discoveryRadios(input, async () => songs), [])
  const small = await discoveryRadios(input, async id => id === 'seed' ? [canonical, ...songs.slice(0, 4)] : [])
  assert.equal(small.length, 1)
  assert.equal(small[0].selection.length, 4)
})

test('a cached card never restores played songs and is retitled when the device knows the first artist', () => {
  const positions = { local: new Set(['artist1']), remote: new Set(['artist2']) }
  const item = { id: 'RDartist0', seed: 'artist0', selection: songs.slice(0, 5) }
  const artists = new Set(['artist0'])
  const played = new Set(['artist3'])
  const fresh = freshStation(item, played, artists, positions)
  assert.equal(fresh.seed, 'artist4')
  assert.equal(fresh.title, 'artist4')
  assert.deepEqual(fresh.selection, [songs[4]])
  played.add('artist4')
  assert.equal(freshStation(item, played, artists, positions), null)
  assert.equal(item.selection.length, 5)
})

test('agreement across seeds outranks low views and single-radio tails are excluded', async () => {
  const second = song('second')
  const shared = song('shared')
  const other = song('other')
  const tail = song('tail')
  const radios = await discoveryRadios({ ...input, sources: [seed, second], stations: [[], []] },
    async id => id === seed.id ? [seed, other, shared, ...songs.slice(0, 10), tail]
      : id === second.id ? [second, shared, ...songs.slice(11, 22)] : [],
    async ids => new Map(ids.map(id => [id, id === 'shared' ? 2000000 : 100])))
  assert.equal(radios[0].seed, shared.id)
  assert.ok(!radios.flatMap(row => row.selection).includes(tail))
})
