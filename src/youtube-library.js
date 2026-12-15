import { AppError } from './state.js'
import { videoId, youtubeThumb } from './media.js'

const playlistPattern = /^[A-Za-z0-9_-]{2,100}$/

export const validPlaylistId = id => typeof id === 'string' && playlistPattern.test(id)
export const specialPlaylist = id => ['WL', 'LL'].includes(id)

function tvText(node) {
  if (typeof node === 'string') return node
  if (typeof node?.simpleText === 'string') return node.simpleText
  return node?.runs?.map(run => run.text || '').join('') || ''
}

function tvSeconds(value) {
  if (!/^\d{1,3}(?::\d{2}){1,2}$/.test(value)) return null
  return value.split(':').reduce((seconds, field) => seconds * 60 + Number(field), 0)
}

function tvTile(node) {
  const tile = node?.tileRenderer
  if (!tile) return null
  const metadata = tile.metadata?.tileMetadataRenderer
  const title = tvText(metadata?.title)
  if (tile.contentType === 'TILE_CONTENT_TYPE_PLAYLIST') {
    const id = (tile.onSelectCommand?.browseEndpoint?.browseId || tile.contentId || '').replace(/^VL/, '')
    if (!validPlaylistId(id)) return null
    return { kind: 'playlist', id, title: title || 'Playlist YouTube' }
  }
  const watched = tile.onSelectCommand?.watchEndpoint
  const id = videoId(watched?.videoId || tile.contentId)
  if (!id) return null
  const firstLine = metadata?.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer
  const overlays = tile.header?.tileHeaderRenderer?.thumbnailOverlays
  const duration = overlays?.find(item => item.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text
  return {
    kind: 'video', id, title: title || 'Video YouTube', author: tvText(firstLine?.text),
    duration: tvSeconds(tvText(duration)), thumbnail: youtubeThumb(id)
  }
}

export function parseTvLibrary(data) {
  const surface = data?.contents?.tvBrowseRenderer?.content?.tvSurfaceContentRenderer
  const layout = surface?.content
  const columns = layout?.twoColumnRenderer
  const contents = data?.continuationContents
  const grid = contents?.gridContinuation || layout?.gridRenderer
  const playlist = contents?.playlistVideoListContinuation || columns?.rightColumn?.playlistVideoListRenderer
  const list = playlist || grid
  if (!list) throw new AppError(502, 'YouTube ha restituito una libreria in un formato inatteso.')
  const title = tvText(surface?.header?.tvSurfaceHeaderRenderer?.title || columns?.leftColumn?.entityMetadataRenderer?.title)
  return {
    title,
    editable: playlist?.isEditable,
    items: (list.items || list.contents || []).map(tvTile).filter(Boolean),
    cursor: list.continuations?.find(entry => entry.nextContinuationData?.continuation)?.nextContinuationData?.continuation || null
  }
}

export function googleVideoItem(item) {
  const id = videoId(item.contentDetails?.videoId || item.snippet?.resourceId?.videoId)
  if (!id) return null
  return {
    id, title: item.snippet?.title || 'Video YouTube',
    author: item.snippet?.videoOwnerChannelTitle || '',
    thumbnail: youtubeThumb(id), entryId: item.id
  }
}

export async function youtubeData(account, resource, parameters, { method = 'GET', body } = {}) {
  const url = new URL('https://youtube.googleapis.com/youtube/v3/' + resource)
  url.search = new URLSearchParams(parameters)
  const headers = { Authorization: 'Bearer ' + account.tokens.access_token }
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(url, {
    method, headers, body: body && JSON.stringify(body), redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  })
  if (!response.ok) {
    if (response.status === 401) throw new AppError(401, 'YouTube richiede di collegare di nuovo l’account Google.', 'youtube_login')
    if (response.status === 403) throw new AppError(403, 'YouTube non consente questa operazione sulla playlist.')
    if (response.status === 404) throw new AppError(404, 'YouTube non trova questa playlist o il suo contenuto.')
    throw new AppError(502, 'L’API YouTube non ha completato la richiesta.')
  }
  return response.status === 204 ? null : response.json()
}
