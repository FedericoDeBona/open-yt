import { test } from 'node:test'
import assert from 'node:assert/strict'
import { musicPicks } from '../public/music.js'
import { discoveryTracks, musicSources } from '../src/discovery.js'

const song = (id, author, overrides = {}) => ({ kind: 'video', id, title: id, author, duration: 225, ...overrides })

test('personal mixes and different song radios provide independent sources', () => {
  const mixes = ['RDTM1', 'RDTM1', 'RDTM2'].map(id => ({ id, kind: 'playlist' }))
  const songs = [song('a', 'A', { radio: 'RDa' }), song('b', 'A - Topic'), song('c', 'B'), song('d', 'C')]
  const shelves = [{ items: mixes }, { items: songs }]
  const sources = musicSources(shelves, true)
  assert.deepEqual(new Set(sources.map(item => item.id)), new Set(['RDTM1', 'RDTM2', 'a']))
  const web = musicSources(shelves, false)
  assert.equal(web.length, 3)
  assert.ok(web.every(item => item.kind === 'video'))
  assert.ok(web.some(item => item.author === 'C'))
  assert.ok(web.some(item => item.author === 'B'))
})

test('a replay radio beats an arbitrary seed and duplicate stations are skipped', () => {
  const shelves = [
    { title: 'Consigliati', items: [song('other', 'Other', { radio: 'RDother' })] },
    { title: 'Riascolta', items: [
      song('podcast', 'Podcast', { radio: 'RDpod' }),
      song('known', 'Known - Topic', { radio: 'RDknown' }),
      song('duplicate', 'Duplicate', { radio: 'RDknown' }),
      song('same', 'KnownVEVO', { radio: 'RDsame' })
    ] }
  ]
  assert.deepEqual(musicSources(shelves, true).map(item => item.id), ['known', 'other'])
})

test('discoveries exclude exact replays, watched songs, seeds and albums while alternating sources', () => {
  const shelves = [{ title: 'Preferiti che non ascolti da un po’', items: [song('favorite', 'Distant Dream')] }]
  const history = [song('watched', 'Band')]
  const stations = [[
    song('favorite', 'Distant Dream - Topic'), song('watched', 'Artist'), song('seed', 'Seed'),
    song('played', 'Played', { watchedPercent: 40 }), song('start', 'Seen', { resumeSeconds: 100 }),
    song('long', 'Long', { duration: 3800 }), song('Clip', 'News Podcast'), song('Full Album', 'Collection'),
    song('A', 'One'), song('A2', 'One - Topic')
  ], [song('B', 'Two'), song('C', 'Three'), song('played', 'Played')]]
  const picks = discoveryTracks(shelves, history, [song('seed', 'Seed')], stations)
  assert.deepEqual(picks.map(item => item.id), ['A', 'B', 'C'])
})

test('a different song by a familiar artist can lead, but the same recording cannot re-enter via a label', () => {
  const history = [song('old', 'Band - Topic', { title: 'First Song' })]
  const station = [song('other', 'Other'), song('video', 'Label', { title: 'Band – First Song (Official Music Video)' }),
    song('new', 'BandVEVO', { title: 'Second Song' }), song('more', 'Label', { title: 'Band - Third Song' })]
  const picks = discoveryTracks([], history, [], [station])
  assert.deepEqual(picks.map(item => item.id), ['new', 'other'])
})

test('multiple independent recommendations count more than duplicate entries within one radio', () => {
  const a = song('a', 'One')
  const b = song('b', 'Two')
  const c = song('c', 'Three')
  const stations = [[a, a, a, b], [c, b]]
  assert.deepEqual(discoveryTracks([], [], [], stations), [b, c, a])
  assert.deepEqual(stations[0], [a, a, a, b])
})

test('refresh puts unseen picks first in server order and fills from the least recently shown', () => {
  const items = ['latest', 'played', 'new1', 'local', 'older', 'remote', 'new2'].map(id => ({ id }))
  const positions = { local: new Set(['local']), remote: new Set(['remote']) }
  const picks = musicPicks(items, new Set(['played']), ['latest', 'older'], positions)
  assert.deepEqual(picks.map(item => item.id), ['new1', 'new2', 'older', 'latest'])
})

test('three visits to a cached selection show 39 distinct tracks before recycling', () => {
  const items = Array.from({ length: 48 }, (_, i) => song('song' + i, 'artist' + i))
  const candidates = discoveryTracks([], [], [], [items])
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

test('recommendations still work if the mixes are unavailable', () => {
  const fresh = song('track', 'New')
  const rows = [{ title: 'Ascolta di nuovo', items: [song('earlier', 'Old')] },
    { title: 'Video musicali consigliati', items: [fresh, fresh] }]
  assert.deepEqual(discoveryTracks(rows, [], [], [[], []]), [fresh])
})
