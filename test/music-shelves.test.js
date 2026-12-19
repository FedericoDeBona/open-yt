import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listeningProfile, musicCatalog, musicShelvesForYou } from '../src/music-shelves.js'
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
  const first = { shelves: [{ title: 'Classifiche', items: [album('PLchart', 'Chart')] }], more: async () => ({
    shelves: [{ title: 'Nuove uscite', items: ['a'], cursor: 'albums' }],
    more: async () => ({
      shelves: [{ title: 'Dalla community', items: ['c'], cursor: 'lists' }],
      more: async () => ({
        shelves: [
          { title: 'Mixtape per te', items: [mix('RDTfirst', 'Il tuo supermix')], cursor: 'mixes' },
          { title: 'Playlist consigliate', items: [recommended, mix('RDCLtwo', 'One'), mix('RDEband', 'Other')] }
        ],
        more: async () => assert.fail('already found all four')
      })
    })
  }) }
  const result = await musicCatalog(first, {}, async cursor => {
    if (cursor === 'lists') throw Error('unavailable')
    if (cursor === 'mixes') return { items: [replay], cursor: 'next' }
    if (cursor === 'next') return { items: [discovery] }
    assert.equal(cursor, 'albums')
    return { items: ['b'] }
  })
  assert.deepEqual(result.albums, ['a', 'b'])
  assert.deepEqual(result.community, ['c'])
  assert.deepEqual(result.playlists, [{ ...recommended, seed: undefined, format: 'Playlist' }])
  assert.deepEqual(result.discovery, { ...discovery, seed: undefined, discovery: 'youtube' })
  assert.deepEqual(result.mixes.map(item => item.id), ['RDTfirst', 'RDTreplay'])
  assert.equal(result.replay.id, replay.id)
  assert.equal(first.shelves.length, 1)
  let calls = 0
  const loop = { shelves: [], more: async () => { calls++; return loop } }
  const empty = await musicCatalog(loop, {})
  assert.deepEqual(empty.playlists, [])
  assert.equal(empty.discovery, undefined)
  assert.equal(calls, 7)
})

test('only likes, the replay mix and distinct repeat listens establish release artists', () => {
  const listen = (id, author) => ({ ...track(id, author), watchedPercent: 80, isMusic: true })
  const profile = listeningProfile({
    replay: [track('top', 'Band & Friends')], liked: [track('like', 'SoloVEVO')],
    history: [listen('first', 'Regular'), listen('second', 'Regular - Topic'), listen('third', 'Once'),
      listen('third', 'Once'), { ...listen('skip', 'Once'), watchedPercent: 1 }, track('news', 'Once')],
    shelves: [{ title: 'Video musicali consigliati', items: [listen('fourth', 'Once')] }]
  })
  assert.deepEqual([...profile.keys()].sort(), ['bandfriends', 'regular', 'solo'])
  assert.equal(profile.get('solo').reason, 'Dai tuoi Mi piace')
  assert.equal(profile.get('regular').reason, 'Dai tuoi ascolti')
  assert.equal(profile.get('bandfriends').reason, 'Tra i tuoi più ascoltati')
})

const now = Date.parse('2026-03-15')
const artist = track('seed', 'Known - Topic')
const profile = listeningProfile({ history: [], replay: [artist], liked: [], shelves: [] })
const input = { profile, stations: [[track('new', 'Similar')], [track('more', 'Similar')]], playlists: [] }
const detail = (id, date) => ({ id, snippet: {
  categoryId: '10', publishedAt: '2026-03-15', description: 'Provided to YouTube\nReleased on: ' + date
} })

test('only primary artists with direct evidence can supply releases, even when radios agree', () => {
  const release = (id, author) => ({ ...album(id, author), tracks: [track(id + 'a', ''), track(id, '')] })
  const albums = [release('OLAK1', 'Explore'), release('OLAK2', 'Similar'), release('OLAK3', 'Known'),
    release('OLAK4', 'Known'), release('OLAK5', 'Other & Known'),
    { ...album('OLAK6', 'Known'), tracks: [track('OLAK6', 'Other, Known')] }]
  const details = [detail('OLAK1', '2026-03-15'), detail('OLAK2', '2026-03-14'), detail('OLAK3', '2026-03-01'),
    detail('OLAK4', '2026-02-20'), detail('OLAK2a', '2026-02-01'), detail('OLAK5', '2026-03-05'), detail('OLAK6', '2026-03-12')]
  const shelves = musicShelvesForYou({ ...input, albums, details }, now)
  assert.deepEqual(shelves.map(row => row.title), ['Novità', 'Playlist della community'])
  const releases = shelves[0].items
  assert.deepEqual(releases.map(item => item.id), ['OLAK3'])
  assert.equal(releases[0].released, '2026-03-01')
  assert.deepEqual(releases[0].tracks.map(item => item.id), ['OLAK3a', 'OLAK3'])
  assert.equal(releases[0].tracks[0].author, 'Known')
})

test('albums and individual tracks expire at Italian midnight after day 20', () => {
  const tracks = [track('single', 'Known')]
  const albums = [{ ...album('OLAKnew', 'Known'), tracks }]
  const details = [detail('single', '2026-03-15')]
  // The change to summer time falls between the release and the cutoff.
  for (const items of [{ tracks }, { albums }]) {
    const releases = time => musicShelvesForYou({ ...input, ...items, details }, Date.parse(time))[0].items
    assert.equal(releases('2026-04-04T21:59:59Z').length, 1)
    assert.deepEqual(releases('2026-04-04T22:00:00Z'), [])
  }
})

test('old, invalid, future or unknown dates cannot be replaced by upload dates', () => {
  const tracks = ['old', 'unknown', 'future', 'wrong', 'fresh', 'invalid', 'unrelated'].map(id =>
    track(id, id === 'unrelated' ? 'Other' : 'Known'))
  const details = tracks.map(({ id }, index) => detail(id,
    ['2025-11-30', '', '2026-03-16', '2026-03-12', '2026-03-14', '2026-02-31', '2026-03-15'][index]))
  details[3].snippet.categoryId = '22'
  assert.deepEqual(musicShelvesForYou({ ...input, tracks, details }, now)[0].items,
    [{ ...tracks[4], released: '2026-03-14', reason: 'Tra i tuoi più ascoltati' }])
})

test('recommend varied user playlists by their tracks, never by title or a single familiar artist', () => {
  const list = (id, curator, artists) => ({ ...album(id, curator), title: 'Known Similar',
    tracks: artists.map((name, i) => track(id + i, name)) })
  const fit = ['Known', 'Similar', 'Third', 'Fourth', 'Fifth']
  const first = list('PLgood', 'Fan', fit)
  const playlists = [
    list('PLunrelated', 'First', Array(6).fill('Other')), list('PLsolo', 'Second', Array(10).fill('Known')),
    list('PLdiluted', 'Third', [...fit, ...Array(25).fill('Other')]), list('RDauto', 'Auto', fit),
    list('PLstaff', 'YouTube Music', fit), first, list('PLsame', 'Fan', fit),
    { ...first, id: 'PLclone', author: 'Copy' }, list('PLanother', 'Curator', fit)
  ]
  const lists = musicShelvesForYou({ ...input, playlists }, now)[1].items
  assert.deepEqual(lists.map(item => item.id), ['PLgood', 'PLanother'])
  assert.deepEqual(lists[0].matches, ['Known', 'Similar'])
  assert.deepEqual(musicShelvesForYou({ ...input, playlists, stations: [[...input.stations.flat()]] }, now)[1].items, [])
  assert.deepEqual(musicShelvesForYou({ ...input, playlists, profile: new Map() }, now)[1].items, [])
  assert.deepEqual(lists[0].tracks, first.tracks)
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
