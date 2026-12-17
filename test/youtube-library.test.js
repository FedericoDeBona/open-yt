import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleVideoItem, parseTvLibrary, saveWatchLater, videoDescription } from '../src/youtube-library.js'

const videoId = 'dQw4w9WgXcQ'
test('Watch Later targets the signed-in WL list and requires confirmation', async () => {
  const client = data => ({ actions: { execute: async (path, body) => {
    assert.equal(path, '/browse/edit_playlist')
    assert.deepEqual(body, { playlistId: 'WL', actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: videoId }] })
    return { data }
  } } })
  assert.deepEqual(await saveWatchLater(client({ status: 'STATUS_SUCCEEDED' }), videoId), { saved: true })
  const playlistEditResults = [{ playlistEditVideoAddedResultData: { videoId } }]
  assert.deepEqual(await saveWatchLater(client({ playlistEditResults }), videoId), { saved: true })
  await assert.rejects(saveWatchLater(client({}), videoId), { status: 502 })
  await assert.rejects(saveWatchLater(client({ status: 'STATUS_FAILED', playlistEditResults }), videoId), { status: 502 })
})

const tile = (type, contentId, title) => ({
  tileRenderer: {
    contentType: 'TILE_CONTENT_TYPE_' + type,
    contentId,
    metadata: {
      tileMetadataRenderer: {
        title: { simpleText: title },
        lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: 'Canale di prova' }] } } }] } }]
      }
    }
  }
})

test('parses personalized history tiles and their TV API continuation', () => {
  const grid = {
    items: [tile('VIDEO', videoId, 'Video di prova')],
    continuations: [{ nextContinuationData: { continuation: 'next-page' } }]
  }
  const first = parseTvLibrary({ contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: { gridRenderer: grid } } } } } })
  const next = parseTvLibrary({ continuationContents: { gridContinuation: grid } })
  assert.deepEqual(first, next)
  assert.equal(first.cursor, 'next-page')
  assert.deepEqual(first.items[0], {
    kind: 'video', id: videoId, title: 'Video di prova', author: 'Canale di prova',
    duration: null, thumbnail: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg'
  })
})

test('parses saved TV playlists and continuation pages of their videos', () => {
  const saved = tile('PLAYLIST', 'WL', 'Guarda più tardi')
  saved.tileRenderer.onSelectCommand = { browseEndpoint: { browseId: 'VLWL' } }
  const first = parseTvLibrary({ contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: { gridRenderer: { items: [saved] } } } } } } })
  assert.deepEqual(first.items, [{ kind: 'playlist', id: 'WL', title: 'Guarda più tardi' }])
  const detail = parseTvLibrary({ continuationContents: { playlistVideoListContinuation: { contents: [tile('VIDEO', videoId, 'Voce nella playlist')] } } })
  assert.equal(detail.items[0].id, videoId)
  assert.equal(detail.cursor, null)
  assert.throws(() => parseTvLibrary({ contents: {} }), /formato inatteso/)
})

test('keeps the YouTube playlist entry ID separate from its video ID', () => {
  const entry = googleVideoItem({ id: 'entry_83', contentDetails: { videoId }, snippet: { title: 'Voce', videoOwnerChannelTitle: 'Canale' } })
  assert.equal(entry.id, videoId)
  assert.equal(entry.entryId, 'entry_83')
})

test('TV videos carry the actual resume time, progress overlay, views and age', () => {
  const row = tile('VIDEO', videoId, 'Test')
  row.tileRenderer.onSelectCommand = { watchEndpoint: { videoId, startTimeSeconds: '158' } }
  row.tileRenderer.header = { tileHeaderRenderer: { thumbnailOverlays: [
    { thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 10 } },
    { thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '49:35' } } }
  ] } }
  row.tileRenderer.metadata.tileMetadataRenderer.lines.push({ lineRenderer: { items:
    ['3,5K visualizzazioni', '•', '51 minuti fa'].map(simpleText => ({ lineItemRenderer: { text: { simpleText } } }))
  } })
  const [item] = parseTvLibrary({ continuationContents: { gridContinuation: { items: [row] } } }).items
  assert.equal(item.resumeSeconds, 158)
  assert.equal(item.watchedPercent, 10)
  assert.equal(item.duration, 2975)
  assert.equal(item.views, '3,5K visualizzazioni')
  assert.equal(item.published, '51 minuti fa')
})

test('TV endpoints flag tracks and official music videos but leave generic uploads alone', () => {
  const items = ['ATV', 'OMV', 'UGC'].map(type => {
    const row = tile('VIDEO', videoId, 'Test')
    row.tileRenderer.onSelectCommand = { watchEndpoint: {
      watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: 'MUSIC_VIDEO_TYPE_' + type } }
    } }
    return row
  })
  const page = parseTvLibrary({ continuationContents: { gridContinuation: { items } } })
  assert.deepEqual(page.items.map(item => item.isMusic), [true, true, undefined])
})

test('TV history and Google playlists hide marked Shorts but keep brief ordinary videos', () => {
  const items = [tile('SHORTS', videoId, 'Clip'), tile('VIDEO', videoId, 'Clip #Shorts'), tile('VIDEO', videoId, 'Intro')]
  const page = parseTvLibrary({ continuationContents: { gridContinuation: { items } } })
  assert.deepEqual(page.items.map(item => item.title), ['Intro'])
  assert.equal(googleVideoItem({ contentDetails: { videoId }, snippet: { title: 'Trailer #ytshorts' } }), null)
})

test('description links retain their full targets, including identical shortened labels after emoji', () => {
  const label = 'https://example.org/...'
  const first = '🎵 '
  const runs = [
    { text: first },
    { text: label, endpoint: { payload: { url: '/redirect?q=https%3A%2F%2Fexample.org%2Fa%3Fx%3D1%26y%3D2' } } },
    { text: ' ' },
    { text: label, endpoint: { metadata: { url: 'https://example.org/b' } } },
    { text: '0:10', endpoint: { metadata: { url: '/watch?v=video&t=10' } } },
    { text: 'unsafe', endpoint: { payload: { url: '/redirect?q=javascript%3Aalert(1)' } } }
  ]
  const text = runs.map(run => run.text).join('')
  const result = videoDescription({ text, runs }, 'Alternative plain text')
  assert.equal(result.description, text)
  assert.deepEqual(result.descriptionLinks.map(({ start, end, href }) => [text.slice(start, end), href]), [
    [label, 'https://example.org/a?x=1&y=2'], [label, 'https://example.org/b']
  ])
})
