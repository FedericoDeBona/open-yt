import test from 'node:test'
import assert from 'node:assert/strict'
import { musicHighlights } from '../src/discovery.js'
import { radioTracks, selectSuggestions } from '../public/related.js'
import { musicCandidates, playlistEvidence, songRadio } from '../src/music-discovery.js'
import { musicArtists, musicMemory, musicSignal, personalRows, songLabel } from '../public/music.js'

const song = (id, author = id, title = id) => ({ kind: 'video', id, author, title, duration: 210 })
const sources = [song('a'), song('b'), song('c')]
const input = { shelves: [], history: [], liked: [], replay: [], sources,
  stations: sources.map(seed => [seed]), radios: sources.map(seed => [seed]) }
const positions = { local: new Set(), remote: new Set() }
const candidates = overrides => musicCandidates({ ...input, ...overrides })

test('Music displays concise credits and keeps version names and original metadata', () => {
  const clip = song('clip', 'Label', 'Band – Hit (Live) [Official Music Video]')
  assert.deepEqual(songLabel(clip), { title: 'Hit (Live)', author: 'Band' })
  assert.equal(clip.title, 'Band – Hit (Live) [Official Music Video]')
  assert.deepEqual(songLabel(song('audio', 'Band - Topic', 'Part I - Intro')), { title: 'Part I - Intro', author: 'Band' })
  assert.deepEqual(songLabel(song('video', 'BandVEVO', 'Band - Hit')), { title: 'Hit', author: 'Band' })
})

test('track radio starts with the selected recording and preserves the order of distinct songs', () => {
  const seed = song('seed', 'Band - Topic', 'Hit')
  const other = song('other', 'Guest', 'Song')
  const items = [other, { ...seed, author: 'Band' }, song('copy', 'Label', 'Band - Hit (Official Video)'),
    other, song('audio', 'GuestVEVO', 'Song'), song('live', 'Band', 'Hit (Live)')]
  const tracks = radioTracks(seed, items)
  assert.deepEqual(tracks.map(track => track.id), ['seed', 'other', 'live'])
  assert.equal(tracks[0].author, seed.author)
  assert(tracks.every(track => track.fromMusic))
  assert(!seed.fromMusic && !other.fromMusic)
})

test('a different station, a lone seed or unsuitable tracks cannot replace the queue', () => {
  const seed = song('seed')
  assert.deepEqual(radioTracks(seed, sources), [])
  assert.deepEqual(radioTracks(seed, [seed]), [])
  assert.deepEqual(radioTracks(seed, [seed, seed, song('interview'), { ...song('long'), duration: 3600 },
    { ...song('short'), duration: 20 }, { ...song('list'), kind: 'playlist' }]), [])
})

test('personal suggestions strengthen matches without making artists familiar', () => {
  const shared = song('shared', 'Discovery')
  const other = song('other', 'DiscoveryVEVO')
  const radios = sources.map(seed => [seed, shared, song('near' + seed.id)])
  const stations = sources.map(seed => [seed, other])
  const result = candidates({ radios, stations })
  const pick = result.find(track => track.id === shared.id)
  assert.equal(pick.familiar, false)
  assert.equal(pick.supported, true)
  assert.equal(pick.score, result[0].score)
  assert.match(pick.reason, /a e b/)
  assert.equal(candidates({ stations: [[sources[0], shared], [], []], radios: [radios[0], [], []] })[0].supported, false)
})

test('recordings, aliases and actual plays are excluded while other songs by a favourite remain available', () => {
  const history = [song('played', 'Band - Topic', 'Hit'), song('short', 'Skipped')]
  const liked = [song('liked', 'Band')]
  const replay = [song('repeat')]
  const tracks = [...history, ...liked, ...replay, song('mv', 'Label', 'Band – Hit (Official Video)'),
    song('new', 'BandVEVO'), song('skip2', 'Skipped'), { ...song('seen'), watchedPercent: 2 }]
  const picks = candidates({ history, liked, replay, radios: sources.map(seed => [seed, ...tracks]) })
  assert.deepEqual(picks.map(item => [item.id, item.familiar]), [['new', true], ['skip2', false]])
})

test('unmatched queues, generic charts, non-songs and a single long tail cannot fill discovery', async () => {
  assert.deepEqual(await songRadio(sources[0], async () => [sources[1]]), [])
  assert.deepEqual(await songRadio(sources[0], async () => { throw Error('unavailable') }), [])
  const tracks = Array.from({ length: 31 }, (_, i) => ({ ...song('item' + i), views: i === 30 ? 2000 : 5000000 }))
  const shelves = [{ title: 'Classifiche', items: [song('chart')] }]
  const result = candidates({ shelves, radios: [[sources[0], ...tracks], [], []] })
  assert.equal(result[0].id, 'item0')
  assert.equal(result.length, 7)
  assert.deepEqual(candidates({ shelves, stations: [[song('interview')], [], []] }), [])
})

test('community reinforces a radio candidate and never adds unrelated tracks', () => {
  const [pick] = candidates({ stations: [[song('one')], [], []] })
  const result = playlistEvidence([pick], [{ tracks: [song('album', 'one'), song('other')] }])
  assert.equal(result.length, 1)
  assert.equal(result[0].supported, true)
  assert(result[0].score > pick.score)
  assert.equal(pick.supported, false)
})

test('device ranking shares the pool across the three rows and respects individual credits', () => {
  const tracks = Array.from({ length: 20 }, (_, i) => ({ ...song('item' + i), score: 30 - i, familiar: i < 4, supported: i < 12 }))
  tracks.push({ ...song('duet', 'Guest, item0'), score: 1 })
  const rows = personalRows(tracks, [], positions)
  assert.deepEqual(rows.map(row => row.title), ['Per te', 'Nuovi per te', 'Esplora'])
  assert.equal(rows[0].items[0].id, 'item0')
  assert.equal(rows[1].items[0].id, 'item4')
  assert.equal(rows[2].items[0].id, 'item12')
  const all = rows.flatMap(row => row.items)
  assert.equal(all.length, new Set(all.flatMap(musicArtists)).size)
  assert(!all.some(track => track.id === 'duet'))
})

test('brief starts and pauses do not exclude an artist, skips suppress only one recording', () => {
  assert.equal(musicSignal(0, 180, true), undefined)
  assert.equal(musicSignal(4, 180), undefined)
  assert.equal(musicSignal(4, 180, true), 'skip')
  assert.equal(musicSignal(60, 120), 'played')
  assert.equal(musicSignal(90, 300), 'played')
  const taste = musicMemory('test')
  const pair = [song('first', 'Artist'), song('second', 'Artist')].map(track => ({ ...track, score: 12 }))
  taste.record(pair[0], 'skip')
  assert.equal(personalRows(pair, taste.active(), positions)[0].items[0].id, 'second')
  assert.deepEqual(taste.listens(), [])
  taste.record(pair[1], 'played')
  assert.deepEqual(taste.listens(), ['second'])
  assert.deepEqual(personalRows(pair, taste.active(), positions), [])
})

test('local feedback is reversible and shown tracks give way to unseen suggestions', () => {
  const taste = musicMemory('test')
  const tracks = [song('a1','A'), song('b1','B'), song('a2','A')].map((track,i) => ({ ...track, score: 15-i }))
  const first = () => personalRows(tracks, taste.active(), positions)[0].items[0].id
  assert.equal(first(), 'a1')
  taste.record(tracks[0], 'less')
  assert.equal(first(), 'b1')
  taste.record(tracks[0], 'reset')
  assert.equal(first(), 'a1')
  taste.record(tracks[0], 'shown')
  assert.equal(first(), 'b1')
  taste.record(tracks[0], 'more')
  assert.equal(first(), 'a2')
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

test('visible suggestions stay out on refresh when at least six other artists remain', () => {
  const taste = musicMemory('test')
  const seen = { ...song('popular', 'First'), score: 80, supported: true }
  taste.record(seen, 'shown')
  const fresh = Array.from({ length: 6 }, (_, index) => ({ ...song('artist' + index), score: 15 }))
  const picks = personalRows([seen, ...fresh], taste.active(), positions).flatMap(row => row.items)
  assert.equal(picks.length, 6)
  assert(!picks.some(item => item.id === seen.id))
  assert.equal(personalRows([seen], taste.active(), positions)[0].items[0].id, seen.id)
})

test('personal suggestions exclude both device and remote progress and allow alternate tracks', () => {
  const positions = { local: new Set(['local']), remote: new Set(['remote']) }
  const tracks = ['local', 'remote', 'new'].map(id => ({ ...song(id, 'Same'), score: 15 }))
  assert.equal(personalRows(tracks, [], positions)[0].items[0].id, 'new')
})
