import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listeningProfile, musicCatalog } from '../src/music-shelves.js'
import { musicRail, parseTvFeed } from '../src/feeds.js'
import { tvTile } from '../src/youtube-library.js'
import { shortcut } from '../public/quick.js'

const album = (id, author) => ({ kind: 'playlist', id, author, title: id })
const track = (id, author) => ({ kind: 'video', id, author, title: id })

test('find personal mixes and recommended playlists even after releases and community', async () => {
  const mix = (id, title) => ({ ...album(id, 'YouTube Music'), title, seed: 'abc12345678' })
  const discovery = mix('RDTdiscover', 'Mix da scoprire')
  const replay = mix('RDTreplay', 'Mix dei brani più ascoltati')
  const recommended = mix('RDCLone', 'One')
  const shared = mix('PLshared', 'From listeners')
  const cursors = []
  const first = { shelves: [{ title: 'Classifiche', items: [album('PLchart', 'Chart')] }], more: async () => ({
    shelves: [{ title: 'Nuove uscite', items: ['a'], cursor: 'albums' }],
    more: async () => ({
      shelves: [{ title: 'Dalla community', items: [shared, mix('PLalias', '  one '), recommended], cursor: 'lists' }],
      more: async () => ({
        shelves: [
          { title: 'Mixtape per te', items: [mix('RDTfirst', 'Il tuo supermix')], cursor: 'mixes' },
          { title: 'Playlist consigliate', items: [recommended, mix('RDCLtwo', 'One'), mix('RDEband', 'Other')] }
        ],
        more: async () => assert.fail('already found all three')
      })
    })
  }) }
  const result = await musicCatalog(first, {}, async cursor => {
    cursors.push(cursor)
    if (cursor === 'lists') throw Error('unavailable')
    if (cursor === 'mixes') return { items: [replay], cursor: 'next' }
    if (cursor === 'next') return { items: [discovery] }
  })
  assert(!cursors.includes('albums'))
  assert.deepEqual(result.playlists, [{ ...recommended, seed: undefined }, { ...shared, seed: undefined }])
  assert.deepEqual(result.mixes[0], { ...discovery, seed: undefined, discovery: 'youtube' })
  assert.deepEqual(result.mixes.map(item => item.id), ['RDTdiscover', 'RDTfirst', 'RDTreplay', 'RDEband'])
  assert.equal(result.replay.id, replay.id)
  assert.equal(first.shelves.length, 1)
})

test('only likes, the replay mix and distinct repeat listens establish radio seeds', () => {
  const listen = (id, author) => ({ ...track(id, author), watchedPercent: 80, isMusic: true })
  const profile = listeningProfile({
    replay: [track('top', 'Band & Friends')], liked: [track('like', 'SoloVEVO')],
    history: [listen('first', 'Regular'), listen('second', 'Regular - Topic'), listen('third', 'Once'),
      listen('third', 'Once'), { ...listen('skip', 'Once'), watchedPercent: 1 }, track('news', 'Once')],
    shelves: [{ title: 'Video musicali consigliati', items: [listen('fourth', 'Once')] }]
  })
  assert.deepEqual([...profile.keys()].sort(), ['bandfriends', 'regular', 'solo'])
})

test('a playlist shared between native rows and an artist mix only appears once', async () => {
  const item = { ...album('RDEone', 'A'), title: 'Mixed  Artists' }
  const duplicate = { ...album('PLtwo', 'B'), title: ' mixed artists ' }
  const { mixes, playlists } = await musicCatalog({ shelves: [
    { title: 'Mix per te', items: [item, item] },
    { title: 'Playlist per te', items: [duplicate, album('PLthree', 'C')] },
    { title: 'Dalla community', items: [duplicate, album('PLthree', 'C')] }
  ] })
  assert.deepEqual(mixes, [item])
  assert.deepEqual(playlists.map(row => row.id), ['PLthree'])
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
  const recommended = JSON.parse(JSON.stringify(data).replaceAll(id, 'RDCLtest'))
  assert.equal(parseTvFeed(recommended, 'music').shelves[0].items[0].thumbnail, url.replace(id, 'RDCLtest'))
  assert.equal(shortcut(item).thumbnail, url)
  assert.deepEqual(musicRail({ continuationContents: { horizontalListContinuation: rail } }).items, [item])
  const song = tvTile({ tileRenderer: { contentId: '01234567890', header: {
    trackTileHeaderRenderer: { title: { simpleText: 'Intro' }, duration: { simpleText: '2:17' } }
  } } })
  assert.equal(song.title, 'Intro')
  assert.equal(song.duration, 137)
})
