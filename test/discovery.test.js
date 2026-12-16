import { test } from 'node:test'
import assert from 'node:assert/strict'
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

test('discoveries exclude replays, watched songs, seed artists and albums while alternating sources', () => {
  const familiar = song('album', 'Distant Dream', { duration: 2486 })
  const history = [song('watched', 'Band')]
  const shelves = [{ title: 'Preferiti che non ascolti da un po’', items: [familiar] }]
  const stations = [[
    song('another', 'Distant Dream - Topic'), song('watched', 'Artist'), song('cover', 'Label', { title: 'Distant Dream - Cover' }),
    song('old', 'BandVEVO'), song('played', 'Played', { watchedPercent: 40 }), song('start', 'Seen', { resumeSeconds: 100 }),
    song('long', 'Long', { duration: 3800 }), song('Clip', 'News Podcast'), song('Full Album', 'Collection'), song('radio', 'Seed'),
    song('A', 'One'), song('A2', 'One - Topic')
  ], [song('B', 'Two'), song('C', 'Three')]]
  const picks = discoveryTracks(shelves, history, [song('seed', 'Seed')], stations)
  assert.equal(picks.length, 3)
  assert.ok(picks.slice(0, 2).some(item => item.author.startsWith('One')))
  assert.ok(picks.some(item => item.id === 'B'))
  assert.ok(picks.some(item => item.id === 'C'))
})

test('recommendations still work if the mixes are unavailable', () => {
  const fresh = song('track', 'New')
  const rows = [{ title: 'Ascolta di nuovo', items: [song('earlier', 'Old')] },
    { title: 'Video musicali consigliati', items: [fresh, fresh] }]
  assert.deepEqual(discoveryTracks(rows, [], [], [[], []]), [fresh])
})
