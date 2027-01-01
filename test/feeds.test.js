import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFeedCache, musicItem, parseTvFeed, tvMix, tvRelated, webCollection } from '../src/feeds.js'

const id = 'dQw4w9WgXcQ'
const track = {
  tileRenderer: {
    contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: id,
    onSelectCommand: { watchEndpoint: { videoId: id, playlistId: 'RD' + id } },
    metadata: { tileMetadataRenderer: { title: { simpleText: 'Brano' } } }
  }
}
const mix = {
  tileRenderer: {
    contentType: 'TILE_CONTENT_TYPE_PLAYLIST',
    onSelectCommand: { watchEndpoint: { playlistId: 'RDEMtest', videoId: id } },
    header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: 'https://example.net/unsafe.jpg' }] } } },
    metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Il mio mix' }] } } }
  }
}
const list = {
  contents: [{ adSlotRenderer: {} }, {
    shelfRenderer: {
      headerRenderer: { shelfHeaderRenderer: { avatarLockup: { avatarLockupRenderer: { title: { simpleText: 'Per te' } } } } },
      content: { horizontalListRenderer: { items: [track, mix, { tileRenderer: { contentType: 'TILE_CONTENT_TYPE_CHANNEL' } }] } }
    }
  }],
  continuations: [{ nextContinuationData: { continuation: 'more' } }]
}
const surface = { tvSurfaceContentRenderer: { content: { sectionListRenderer: list } } }
const browse = content => ({ contents: { tvBrowseRenderer: { content } } })

test('recommendations and subscribed videos use the selected surface and ignore unrelated content', () => {
  const tabs = [{ tabRenderer: { content: {} } }, { tabRenderer: { selected: true, content: surface } }]
  const subscriptions = browse({ tvSecondaryNavRenderer: { sections: [{ tvSecondaryNavSectionRenderer: { tabs } }] } })
  const home = parseTvFeed(browse(surface))
  const subscribed = parseTvFeed(subscriptions, 'subscriptions')
  assert.deepEqual(subscribed.shelves[0].items.map(t => t.id), [id])
  assert.equal(subscribed.cursor, 'more')
  assert.deepEqual(parseTvFeed({ continuationContents: { sectionListContinuation: list } }), home)
  assert.equal(home.cursor, 'more')
  assert.equal(home.shelves[0].title, 'Per te')
  assert.deepEqual(home.shelves[0].items.map(t => t.id), [id, 'RDEMtest'])
  assert.equal(home.shelves[0].items[1].seed, id)
  assert.equal(home.shelves[0].items[1].kind, 'playlist')
  assert.throws(() => parseTvFeed({}), { status: 502 })
})

test('personalized music keeps radio and playlist metadata separate from playable tracks', async () => {
  const [song, playlist] = parseTvFeed(browse(surface), 'music').shelves[0].items
  assert.equal(song.radio, 'RD' + id)
  assert.equal(playlist.kind, 'playlist')
  assert.equal(playlist.id, 'RDEMtest')
  assert.equal(playlist.seed, id)
  assert.equal(playlist.thumbnail, 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg')
  const client = { actions: { execute: async (path, args) => {
    assert.equal(path, '/next')
    assert.deepEqual(args, { playlistId: playlist.id, videoId: id })
    return { data: { contents: { singleColumnWatchNextResults: { playlist: { playlist: { title: 'Mix' } }, pivot: { sectionListRenderer: list } } } } }
  } } }
  const radio = await tvMix(client, playlist.id, playlist.seed)
  assert.equal(radio.title, 'Mix')
  assert.deepEqual(radio.items.map(t => t.id), [id])
  // An unrelated first rail can still be displayed by the playlist viewer,
  // but must never become the source of a personalized recommendation.
  await assert.rejects(tvMix(client, playlist.id, playlist.seed, { requireMatch: true }), { status: 502 })
})

test('Music discovery uses only the requested radio even when YouTube mixes rails', async () => {
  const other = structuredClone(track)
  other.tileRenderer.onSelectCommand.watchEndpoint = { videoId: 'aaaaaaaaaaa', playlistId: 'RDother' }
  const rails = [[other], [track, other]].map(items => ({ shelfRenderer: { content: { horizontalListRenderer: { items } } } }))
  const client = { actions: { execute: async () => ({
    data: { contents: { singleColumnWatchNextResults: { pivot: { sectionListRenderer: { contents: rails } } } } }
  }) } }
  const radio = await tvMix(client, 'RD' + id, id, { requireMatch: true })
  assert.deepEqual(radio.items.map(t => t.id), [id])
})

test('Music uses high-resolution Mix images, square cover art and only trusted sources', async () => {
  const music = structuredClone(list)
  const [song, playlist] = music.contents[1].shelfRenderer.content.horizontalListRenderer.items
  const wide = [320, 960, 444, 640].map(width => ({
    url: 'https://music.youtube.com/image/test?r=' + width, width, height: Math.round(width * 9 / 16)
  }))
  const square = [384, 1200, 576].map(width => ({
    url: 'https://lh3.googleusercontent.com/cover-' + width, width, height: width
  }))
  const thumbnails = [...wide, ...square, { url: 'https://example.net/fake', width: 1200, height: 1200 }]
  song.tileRenderer.header = { tileHeaderRenderer: { thumbnail: { thumbnails } } }
  playlist.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails = wide
  const feed = { continuationContents: { sectionListContinuation: music } }
  const covers = source => parseTvFeed(feed, source).shelves[0].items.map(t => t.thumbnail)
  assert.deepEqual(covers('music'), [square[1].url, wide[1].url])
  assert.equal(covers('home')[1], wide[0].url)
  const radio = await tvMix({ actions: { execute: async () => ({
    data: { contents: { singleColumnWatchNextResults: { pivot: { sectionListRenderer: music } } } }
  }) } }, 'RDEMtest', id)
  assert.equal(radio.items[0].thumbnail, square[1].url)
  const items = [
    { title: 'Brano', id, thumbnails },
    { item_type: 'album', id: 'MPREtest', thumbnail: { contents: square } }
  ].map(musicItem)
  assert.deepEqual(items.map(t => t.thumbnail), [square[1].url, square[1].url])
})

test('YouTube Music items preserve playlists, albums and artists on tracks', () => {
  const items = [
    { item_type: 'song', title: 'Brano', id, artists: [{ name: 'Artista' }] },
    { item_type: 'playlist', title: 'Mix', id: 'VLRDtest' },
    { item_type: 'album', title: 'Disco', id: 'MPREtest' },
    { item_type: 'artist', id: 'UCtest' }
  ].map(musicItem).filter(Boolean)
  assert.equal(items[0].author, 'Artista')
  assert.deepEqual(items.map(t => t.id), [id, 'RDtest', 'MPREtest'])
})

test('web recommendations retain Mix endpoints, thumbnails, and regular playlists', () => {
  const url = 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg'
  const item = webCollection({
    content_id: 'RDMix',
    renderer_context: { command_context: { on_tap: { payload: { videoId: id, playlistId: 'RDMix' } } } },
    content_image: { primary_thumbnail: { image: [{ url, width: 320 }] } },
    metadata: { title: 'Mix suggerito', metadata: { metadata_rows: [{ metadata_parts: [{ text: 'Canale' }] }] } }
  })
  assert.deepEqual(item, { kind: 'playlist', id: 'RDMix', seed: id, title: 'Mix suggerito', author: 'Canale', thumbnail: url })
  assert.equal(webCollection({ id: 'VLPLtest', title: 'Playlist' }).id, 'PLtest')
  assert.equal(webCollection({ id: 'https://example.net' }), null)
})

test('feed cache coalesces in-flight requests and respects refresh, expiration and account changes', async t => {
  const cache = createFeedCache()
  let calls = 0
  let now = 100
  t.mock.method(Date, 'now', () => now)
  const load = async () => ++calls
  const get = (source = 'home', version = 'one', refresh = false) => cache.get(source, version, refresh, load)
  assert.deepEqual(await Promise.all([get(), get(), get('music')]), [1, 1, 2])
  assert.equal(await get(), 1)
  assert.equal(await get('home', 'one', true), 3)
  assert.equal(await get('home', 'two'), 4)
  now += 121000
  assert.equal(await get('home', 'two'), 5)
  cache.clear()
  assert.equal(await get('home', 'two'), 6)
  await assert.rejects(cache.get('subscriptions', 'two', false, async () => { throw Error('offline') }))
  assert.equal(await get('subscriptions', 'two'), 7)
})

test('Home keeps the recommended order and skips collections already in the main row', () => {
  const page = structuredClone(list)
  const rail = page.contents[1].shelfRenderer.content.horizontalListRenderer
  rail.continuations = [{ nextContinuationData: { continuation: 'recommended' } }]
  const music = structuredClone(page.contents[1])
  music.shelfRenderer.content.horizontalListRenderer.items = [mix, mix, mix]
  page.contents.push(music)
  const data = browse({ tvSurfaceContentRenderer: { content: { sectionListRenderer: page } } })
  const home = parseTvFeed(data)
  assert.equal(home.cursor, 'recommended')
  assert.equal(home.sectionsCursor, 'more')
  assert.deepEqual(home.shelves.flatMap(row => row.items.map(i => i.id)), [id, 'RDEMtest'])
  const next = parseTvFeed({ continuationContents: { horizontalListContinuation: { items: [mix, track] } } })
  assert.equal(next.cursor, undefined)
  assert.deepEqual(next.shelves[0].items.map(i => i.id), ['RDEMtest', id])
  assert.equal(parseTvFeed(data, 'music').cursor, 'more')
  delete rail.continuations
  assert.equal(parseTvFeed(data).cursor, 'more')
  page.contents[1].shelfRenderer = { title: 'Consigliati', content: { horizontalListRenderer: rail } }
  assert.equal(parseTvFeed(data).cursor, undefined)
})

test('Home includes only new mix and playlist cards from other rows and subsequent sections', () => {
  const rail = (title, items) => ({ shelfRenderer: {
    title, content: { horizontalListRenderer: { items, continuations: list.continuations } }
  } })
  const playlist = structuredClone(mix)
  playlist.tileRenderer.onSelectCommand = { browseEndpoint: { browseId: 'VLPLtest' } }
  const other = structuredClone(mix)
  other.tileRenderer.onSelectCommand.watchEndpoint.playlistId = 'RDother'
  const rows = [
    rail('Consigliati', [track, mix]),
    rail('Mix per te', [track, mix, other, other, playlist]),
    rail('Shorts', [playlist, mix])
  ]
  const sectionListRenderer = { contents: rows, continuations: list.continuations }
  const offers = []
  const home = parseTvFeed(browse({ tvSurfaceContentRenderer: { content: { sectionListRenderer } } }),
    'home', id => offers.push(id))
  assert.deepEqual(offers, [id])
  assert.deepEqual(home.shelves[0].items.map(item => item.id), [id, 'RDEMtest'])
  const extra = home.shelves[1]
  assert.equal(extra.collections, true)
  assert.equal(extra.title, 'Mix per te')
  assert.deepEqual(extra.items.map(item => [item.id, item.seed]), [['RDother', id], ['PLtest', undefined]])
  const next = parseTvFeed({ continuationContents: { horizontalListContinuation: { items: [other, track] } } },
    'home', undefined, { continuationContents: { sectionListContinuation: {
      contents: [rail('Shorts', [mix]), rail('Playlist', [track, playlist, other])]
    } } })
  assert.deepEqual(next.shelves.map(row => row.items.map(i => i.id)), [['PLtest'], ['RDother', id]])
  assert.equal(next.sectionsCursor, undefined)
})

test('related videos prioritize YouTube autoplay and skip playlists', () => {
  const pivot = structuredClone(list)
  const preferred = structuredClone(track)
  preferred.tileRenderer.contentId = 'aaaaaaaaaaa'
  preferred.tileRenderer.onSelectCommand.watchEndpoint.videoId = 'aaaaaaaaaaa'
  pivot.contents[1].shelfRenderer.content.horizontalListRenderer.items.push(preferred)
  const endpoint = { watchEndpoint: { videoId: 'aaaaaaaaaaa' } }
  const autoplay = { autoplay: { sets: [{ autoplayVideoRenderer: { autonavEndpointRenderer: { endpoint } } }] } }
  const data = { contents: { singleColumnWatchNextResults: { autoplay, pivot: { sectionListRenderer: pivot } } } }
  assert.deepEqual(tvRelated(data).map(i => i.id), ['aaaaaaaaaaa', id])
  assert.deepEqual(tvRelated({}), [])
})

test('Shorts cannot enter feeds, playlists or autoplay via TV rails, reels or Music', () => {
  const entries = [
    { tileRenderer: { ...track.tileRenderer, contentType: 'TILE_CONTENT_TYPE_SHORTS' } },
    { tileRenderer: { ...track.tileRenderer, onSelectCommand: { reelWatchEndpoint: { videoId: id } } } }
  ]
  const rail = { items: entries, continuations: list.continuations }
  const shortPage = parseTvFeed({ continuationContents: { horizontalListContinuation: rail } })
  assert.deepEqual(shortPage.shelves[0].items, [])
  assert.equal(shortPage.cursor, 'more')
  const onlyShorts = structuredClone(list)
  onlyShorts.contents[1].shelfRenderer.headerRenderer.shelfHeaderRenderer.avatarLockup.avatarLockupRenderer.title.simpleText = 'Ascoltati su Shorts'
  assert.deepEqual(parseTvFeed({ continuationContents: { sectionListContinuation: onlyShorts } }, 'music').shelves, [])
  assert.deepEqual(tvRelated({ contents: { singleColumnWatchNextResults: { pivot: { sectionListRenderer: onlyShorts } } } }), [])
  assert.equal(musicItem({ title: 'Clip', id, endpoint: { name: 'reelWatchEndpoint' } }), null)
  assert.equal(webCollection({ title: 'Shorts', id: 'PLtest' }), null)
})
