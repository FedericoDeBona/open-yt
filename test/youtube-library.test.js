import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleVideoItem, parseTvLibrary } from '../src/youtube-library.js'

const videoId = 'dQw4w9WgXcQ'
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
