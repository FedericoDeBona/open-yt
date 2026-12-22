import test from 'node:test'
import assert from 'node:assert/strict'
import { musicHighlights } from '../src/discovery.js'
import { radioTracks, selectSuggestions } from '../public/related.js'
import { musicCandidates, songRadio } from '../src/music-discovery.js'
import { musicArtists, musicMemory, musicSignal, personalTracks, songLabel } from '../public/music.js'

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
  assert.equal(pick.score, result[0].score)
  assert.match(pick.reason, /a e b/)
  assert(pick.score > candidates({ stations: [[sources[0], shared], [], []], radios: [radios[0], [], []] })[0].score)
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

test('native videos fill the selection without repeating songs, watched items or lessons', () => {
  const pick = song('one', 'Band - Topic', 'Hit')
  const result = candidates({ stations: [[pick], [], []], videos: [
    song('video', 'Label', 'Band – Hit (Official Video)'), { ...song('old'), watchedPercent: 50 },
    song('lesson', 'Artist', 'How to play guitar'), song('new')
  ] })
  assert.deepEqual(result.map(track => track.id), ['one', 'new'])
})

test('one ordered selection alternates known artists and discoveries without repeating credits', () => {
  const tracks = Array.from({ length: 20 }, (_, i) => ({ ...song('item' + i), score: 30 - i, familiar: i < 4 }))
  tracks.push({ ...song('duet', 'Guest, item0'), score: 28 })
  const all = personalTracks(tracks, [], positions)
  assert.equal(all.length, 12)
  assert.deepEqual(all.slice(0, 4).map(track => track.id), ['item0', 'item4', 'item1', 'item5'])
  assert.equal(all.length, new Set(all.flatMap(musicArtists)).size)
  assert(!all.some(track => track.id === 'duet'))
})

test('one discovery does not get its own row and the displayed artist is unique for covers', () => {
  const tracks = [
    song('one', 'Player', 'Game A - Intro'), song('two', 'Player', 'Game B - Title'),
    song('three', 'Other')
  ].map((track, i) => ({ ...track, score: 10 - i, familiar: i < 2 }))
  assert.deepEqual(personalTracks(tracks, [], positions).map(row => row.id), ['one', 'three'])
  assert.deepEqual(personalTracks(tracks.slice(2), [], positions).map(row => row.id), ['three'])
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
  assert.equal(personalTracks(pair, taste.active(), positions)[0].id, 'second')
  assert.deepEqual(taste.listens(), [])
  taste.record(pair[1], 'played')
  assert.deepEqual(taste.listens(), ['second'])
  assert.deepEqual(personalTracks(pair, taste.active(), positions), [])
})

test('local feedback is reversible and shown tracks give way to unseen suggestions', () => {
  const taste = musicMemory('test')
  const tracks = [song('a1','A'), song('b1','B'), song('a2','A')].map((track,i) => ({ ...track, score: 15-i }))
  const first = () => personalTracks(tracks, taste.active(), positions)[0].id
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

test('one mix selection deduplicates working radios and artist mixes by name or ID', () => {
  const mixes = [list('RDT1'), list('RDT1'), list('RDT2'), list('RDE1', 'Band'), list('RDE2'), list('PL1')]
  const highlights = musicHighlights(mixes, [source], [station])
  assert.deepEqual(highlights.map(item => item.id), ['RDT1', 'RDsource', 'RDE2', 'RDT2'])
  assert.deepEqual([highlights[1].seed, highlights[1].title, highlights[1].author], ['source', 'Band', 'Song'])
  assert.deepEqual(musicHighlights([], [source], [[]]), [])
  assert.deepEqual(musicHighlights([], [source], [[source, source, source]]), [])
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
  const seen = { ...song('popular', 'First'), score: 80 }
  taste.record(seen, 'shown')
  const fresh = Array.from({ length: 6 }, (_, index) => ({ ...song('artist' + index), score: 15 }))
  const picks = personalTracks([seen, ...fresh], taste.active(), positions)
  assert.equal(picks.length, 6)
  assert(!picks.some(item => item.id === seen.id))
  assert.equal(personalTracks([seen], taste.active(), positions)[0].id, seen.id)
})

test('personal suggestions exclude both device and remote progress and allow alternate tracks', () => {
  const positions = { local: new Set(['local']), remote: new Set(['remote']) }
  const tracks = ['local', 'remote', 'new'].map(id => ({ ...song(id, 'Same'), score: 15 }))
  assert.equal(personalTracks(tracks, [], positions)[0].id, 'new')
})
