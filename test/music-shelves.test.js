import { test } from 'node:test'
import assert from 'node:assert/strict'
import { musicCatalog, datedTracks, musicShelvesForYou } from '../src/music-shelves.js'
import { musicRail, parseTvFeed } from '../src/feeds.js'
import { tvTile } from '../src/youtube-library.js'
import { shortcut } from '../public/quick.js'

const album = (id, author) => ({ kind: 'playlist', id, author, title: id })
const track = (id, author) => ({ kind: 'video', id, author, title: id })

test('collect only native releases and community, including late pages and horizontal continuations', async () => {
  const first = { shelves: [{ title: 'Classifiche', items: [album('PLchart', 'Chart')] }], more: async () => ({
    shelves: [{ title: 'Nuove uscite', items: ['a'], cursor: 'albums' }],
    more: async () => ({
      shelves: [{ title: 'Dalla community', items: ['c'], cursor: 'lists' }],
      more: async () => assert.fail('already found both')
    })
  }) }
  const result = await musicCatalog(first, {}, async cursor => {
    if (cursor === 'lists') throw Error('unavailable')
    assert.equal(cursor, 'albums')
    return { items: ['b'] }
  })
  assert.deepEqual(result, [['a', 'b'], ['c']])
  assert.equal(first.shelves.length, 1)
  let calls = 0
  const loop = { shelves: [], more: async () => { calls++; return loop } }
  assert.deepEqual(await musicCatalog(loop, {}), [[], []])
  assert.equal(calls, 5)
})

test('prioritize familiar artists and their radios, keep distinct community curators and omit featured lists', () => {
  const shelves = musicShelvesForYou({
    albums: [album('OLAK1', 'Explore'), album('OLAK2', 'Similar'), album('OLAK3', 'Known'), album('OLAK4', 'Known')],
    highlights: [album('PLtop', 'Creator')],
    playlists: [album('PLtop', 'Creator'), album('RDE', 'DJ'), album('PL1', 'YouTube Music'),
      album('PL2', 'Creator'), album('PL2', 'Other'), album('PL3', 'Creator'), album('PL4', 'Second')],
    sources: [track('seed', 'Known - Topic')], stations: [[track('new', 'Similar')]]
  })
  assert.deepEqual(shelves.map(row => row.title), ['Novità', 'Playlist della community'])
  assert.deepEqual(shelves.map(row => row.items.map(i => i.id)), [['OLAK3', 'OLAK2', 'OLAK1'], ['PL2', 'PL4']])
})

test('an upload date cannot turn an old recording or a future release into a new song', () => {
  const tracks = ['old', 'unknown', 'future', 'wrong', 'fresh'].map(id => track(id, id))
  const details = tracks.map(({ id }, index) => ({ id, snippet: {
    categoryId: id === 'wrong' ? '22' : '10', publishedAt: '2026-03-15',
    description: 'Provided to YouTube\nReleased on: ' + ['2020-03-14', '', '2026-03-16', '2026-03-12', '2026-03-14'][index]
  } }))
  assert.deepEqual(datedTracks(tracks, details, Date.parse('2026-03-15')), [tracks.at(-1)])
})

test('Music albums retain artwork, format and track titles and open as albums even with a video seed', () => {
  const id = 'OLAK5uy_test'
  const url = 'https://i9.ytimg.com/s_p/' + id + '/sddefault.jpg'
  const tile = { tileRenderer: {
    contentType: 'TILE_CONTENT_TYPE_PLAYLIST',
    onSelectCommand: { watchEndpoint: { playlistId: id, videoId: '01234567890' } },
    header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url, width: 640, height: 640 }] } } },
    metadata: { tileMetadataRenderer: { title: { simpleText: 'EP' }, lines: ['Artist', 'Album • 4 brani'].map(simpleText =>
      ({ lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText } } }] } })) } }
  } }
  const rail = { items: [tile], continuations: [{ nextContinuationData: { continuation: 'next' } }] }
  const data = { continuationContents: { sectionListContinuation: { contents: [
    { shelfRenderer: { title: { simpleText: 'Nuove uscite' }, content: { horizontalListRenderer: rail } } }
  ] } } }
  const [row] = parseTvFeed(data, 'music').shelves
  assert.equal(row.cursor, 'next')
  const [item] = row.items
  assert.equal(item.seed, undefined)
  assert.equal(item.format, 'Album • 4 brani')
  assert.equal(shortcut(item).thumbnail, url)
  assert.deepEqual(musicRail({ continuationContents: { horizontalListContinuation: rail } }).items, [item])
  const song = tvTile({ tileRenderer: { contentId: '01234567890', header: {
    trackTileHeaderRenderer: { title: { simpleText: 'Intro' }, duration: { simpleText: '2:17' } }
  } } })
  assert.equal(song.title, 'Intro')
  assert.equal(song.duration, 137)
})
