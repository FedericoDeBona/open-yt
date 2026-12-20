import test from 'node:test'
import assert from 'node:assert/strict'
import { musicHighlights } from '../src/discovery.js'
import { selectSuggestions } from '../public/related.js'
import { discoveryRadios } from '../src/music-discovery.js'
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
  const all = radios.flatMap(row => row.selection)
  assert.ok(all.length > 0)
  assert.equal(new Set(all.flatMap(musicArtists)).size, all.length)
  assert(all.every(item => songs.includes(item) || item.id === 'neighbour'))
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

const track = (id, title, author = 'Band - Topic') => ({ id, kind: 'video', title, author, duration: 180 })
const list = (id, title = id) => ({ id, title, kind: 'playlist' })
const source = { ...track('source', 'Song'), radio: 'RDsource' }
const station = [source, track('b', 'Song 2'), track('c', 'Song 3')]

test('Music leads with distinct personal mixes, working radios, artist mixes, playlists and genres', () => {
  const shelves = [
    { title: 'Classifiche', items: [list('PLchart')] },
    { title: 'Mix', items: [list('RDG1'), list('RDE1', 'Band'), list('RDE2'), list('PL1'), list('OLAKalbum')] },
    { title: 'Mixtape per te', items: [list('RDT1'), list('RDT1'), list('RDT2'), list('RDT3')] }
  ]
  const highlights = musicHighlights(shelves, [source], [station])
  assert.deepEqual(highlights.map(item => item.id), ['RDT1', 'RDsource', 'RDE2', 'PL1', 'RDG1', 'RDT2'])
  assert.deepEqual([highlights[1].seed, highlights[1].title, highlights[1].author], ['source', 'Band', 'Song'])

  const songs = [{ title: 'Consigliati', items: station }]
  assert.deepEqual(musicHighlights(songs, [source], [[]]), [])
  assert.deepEqual(musicHighlights(songs, [source], [[source, source, source]]), [])
  assert.deepEqual(musicHighlights([{ title: 'Classifiche', items: [list('PLtop')] }], [], []), [])
})

test('Music autoplay skips matched recordings across uploads and keeps the remaining station order', () => {
  const items = [track('mv', 'Band - Song (Official Music Video)', 'Label'), ...station,
    track('another', 'Band – Song 2 (Audio)', 'Label'), track('last', 'Song 4')]
  const result = selectSuggestions(items, { ...source, fromMusic: true }, null, [station[2]])
  assert.deepEqual(result.suggestions.map(item => item.id), ['b', 'last'])
  assert.equal(result.related.id, 'b')
  assert.equal(result.related.fromMusic, true)
  assert.equal(items.length, 6)
})
