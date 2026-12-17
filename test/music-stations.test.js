import test from 'node:test'
import assert from 'node:assert/strict'
import { musicHighlights } from '../src/discovery.js'
import { selectSuggestions } from '../public/related.js'
import { tvTile } from '../src/youtube-library.js'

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
  assert.equal(shelves[2].items.length, 4)
})

test('empty or repetitive stations and individual videos cannot become featured collections', () => {
  const songs = [{ title: 'Consigliati', items: station }]
  assert.deepEqual(musicHighlights(songs, [source], [[]]), [])
  assert.deepEqual(musicHighlights(songs, [source], [[source, source, source]]), [])
  assert.deepEqual(musicHighlights([{ title: 'Classifiche', items: [list('PLtop')] }], [], []), [list('PLtop')])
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

test('a TV carousel can supply the actual track name and artist on focus', () => {
  const metadata = { title: { runs: [{ text: 'Song' }] }, bylines: [{ lineRenderer: { items: [
    { lineItemRenderer: {} }, { lineItemRenderer: { text: { simpleText: 'Band' } } }
  ] } }] }
  const action = { updateCarouselHeaderCommand: { spotlight: { entityMetadataRenderer: metadata } } }
  const item = tvTile({ tileRenderer: {
    contentId: 'abc12345678', contentType: 'TILE_CONTENT_TYPE_VIDEO',
    onFocusCommand: { commandExecutorCommand: { commands: [{}, action] } }
  } })
  assert.equal(item.title, 'Song')
  assert.equal(item.author, 'Band')
})
