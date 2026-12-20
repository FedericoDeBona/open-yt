import { isShort } from './shorts.js'
import { AppError } from './state.js'
import { videoId, youtubeThumb } from './media.js'

const playlistPattern = /^[A-Za-z0-9_-]{2,100}$/

export const validPlaylistId = id => typeof id === 'string' && playlistPattern.test(id)
export const specialPlaylist = id => ['WL', 'LL'].includes(id)

// Watch Later belongs to the signed-in YouTube client, not the list of
// user-created playlists returned by the Data API.
export async function saveWatchLater(client, id) {
  const { data } = await client.actions.execute('/browse/edit_playlist', {
    playlistId: 'WL', actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: id }]
  })
  if (data?.status !== 'STATUS_SUCCEEDED' &&
      (data?.status || !data?.playlistEditResults?.some(result => result.playlistEditVideoAddedResultData?.videoId === id))) {
    throw new AppError(502, 'YouTube non ha confermato il salvataggio in Guarda più tardi.')
  }
  return { saved: true }
}

export function cover(thumbnails, music = false) {
  const sources = (Array.isArray(thumbnails) ? thumbnails : []).filter(t =>
    /^https:\/\/(?:i\.ytimg\.com|yt3\.googleusercontent\.com|lh3\.googleusercontent\.com|music\.youtube\.com\/image)\//.test(t?.url) &&
    !t.url.includes('/img/no_thumbnail'))
  if (music) {
    // Keep album art when the same item also has a video still. A 3x display
    // needs about 500px for a tile and up to 1200px in the audio player.
    const square = sources.filter(t => t.width >= 300 && t.width === t.height)
    const choices = square.length ? square : sources
    choices.sort((a, b) => (a.width || 0) - (b.width || 0))
    return (choices.find(t => t.width >= 1200) || choices.at(-1))?.url
  }
  return (sources.find(t => t.width >= 300) || sources.at(-1))?.url
}

export function tvText(node) {
  if (typeof node === 'string') return node
  if (typeof node?.simpleText === 'string') return node.simpleText
  return node?.runs?.map(run => run.text || '').join('') || ''
}

export function durationSeconds(value) {
  if (!/^\d{1,3}(?::\d{2}){1,2}$/.test(value)) return null
  return value.split(':').reduce((seconds, field) => seconds * 60 + Number(field), 0)
}

// TV and web use different layouts for the same labels, with optional badges
// and separators. Do not treat the second field as a view count by default.
export function videoLabels(parts, start, percent) {
  const views = parts.find(text => /\b(?:visualizzazion[ei]|views?)\b/i.test(text))
  const published = parts.find(text => /\b(?:fa|ago|oggi|ieri|today|yesterday)$/i.test(text))
  const resumeSeconds = Number(start)
  const watchedPercent = Number(percent)
  return {
    ...(views && { views }),
    ...(published && { published }),
    ...(Number.isFinite(resumeSeconds) && resumeSeconds > 0 && { resumeSeconds }),
    ...(watchedPercent > 0 && watchedPercent <= 100 && { watchedPercent })
  }
}

export function musicEndpoint(watch) {
  const type = watch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType
  return type === 'MUSIC_VIDEO_TYPE_ATV' || type === 'MUSIC_VIDEO_TYPE_OMV'
}

export function tvTile(node) {
  const tile = node?.tileRenderer
  if (!tile) return null
  const metadata = tile.metadata?.tileMetadataRenderer
  // Music carousel titles and bylines can be stored in the TV focus command.
  const carousel = !metadata && tile.onFocusCommand?.commandExecutorCommand?.commands
    ?.find(command => command.updateCarouselHeaderCommand)?.updateCarouselHeaderCommand.spotlight?.entityMetadataRenderer
  const track = tile.header?.trackTileHeaderRenderer
  const title = tvText(metadata?.title || carousel?.title || track?.title)
  if (isShort(tile, title)) return null
  const watched = tile.onSelectCommand?.watchEndpoint
  if (tile.contentType === 'TILE_CONTENT_TYPE_PLAYLIST') {
    const id = (tile.onSelectCommand?.browseEndpoint?.browseId || watched?.playlistId || tile.contentId || '').replace(/^VL/, '')
    if (!validPlaylistId(id)) return null
    const seed = videoId(watched?.videoId)
    const thumbnail = cover(tile.header?.tileHeaderRenderer?.thumbnail?.thumbnails || carousel?.thumbnail?.thumbnails)
      || (seed && youtubeThumb(seed))
    return { kind: 'playlist', id, title: title || 'Playlist YouTube', ...(thumbnail && { thumbnail }) }
  }
  const id = videoId(watched?.videoId || tile.contentId)
  if (!id) return null
  const [author = '', ...parts] = (metadata?.lines || carousel?.bylines || []).flatMap(line =>
    (line.lineRenderer?.items || []).map(item => tvText(item.lineItemRenderer?.text).trim()).filter(Boolean))
  const overlays = tile.header?.tileHeaderRenderer?.thumbnailOverlays
  const duration = overlays?.find(item => item.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text
  const progress = overlays?.find(item => item.thumbnailOverlayResumePlaybackRenderer)?.thumbnailOverlayResumePlaybackRenderer
  return {
    kind: 'video', id, title: title || 'Video YouTube', author,
    ...(musicEndpoint(watched) && { isMusic: true }),
    ...videoLabels(parts, watched?.startTimeSeconds, progress?.percentDurationWatched),
    duration: durationSeconds(tvText(duration || track?.duration)),
    thumbnail: track?.thumbnail?.thumbnails?.find(t => t.width >= 300 && t.url?.startsWith('https://yt3.googleusercontent.com/'))?.url || youtubeThumb(id)
  }
}

export function parseTvLibrary(data, visit) {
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
    thumbnails: columns?.leftColumn?.entityMetadataRenderer?.thumbnail?.thumbnails,
    editable: playlist?.isEditable,
    items: (list.items || list.contents || []).map(node => {
      const item = tvTile(node)
      if (item) visit?.(item, node.tileRenderer)
      return item
    }).filter(Boolean),
    cursor: list.continuations?.find(entry => entry.nextContinuationData?.continuation)?.nextContinuationData?.continuation || null
  }
}

export function googleVideoItem(item) {
  const id = videoId(item.contentDetails?.videoId || item.snippet?.resourceId?.videoId)
  if (!id || isShort(item, item.snippet?.title)) return null
  return {
    id, title: item.snippet?.title || 'Video YouTube',
    author: item.snippet?.videoOwnerChannelTitle || '',
    published: item.contentDetails?.videoPublishedAt,
    thumbnail: youtubeThumb(id), entryId: item.id, ...(Number.isInteger(item.snippet?.position) && { position: item.snippet.position })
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
    if (resource === 'videos/rate' || resource === 'videos/getRating') {
      throw new AppError([403, 404, 429].includes(response.status) ? response.status : 502,
        'YouTube non ha confermato il Mi piace. Riprova più tardi.')
    }
    if (resource === 'subscriptions') throw new AppError(502, 'YouTube non ha completato la richiesta di iscrizione.')
    if (response.status === 403 && method === 'POST' && ['comments', 'commentThreads'].includes(resource)) {
      const error = (await response.json().catch(() => null))?.error
      if (error?.errors?.some(entry => entry.reason === 'insufficientPermissions') ||
          error?.details?.some(entry => entry.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) throw new AppError(403, 'Autorizza Google a pubblicare commenti.', 'comment_consent')
    }
    if (resource === 'comments' || resource === 'commentThreads') throw new AppError(502, 'Commenti non disponibili. Verifica le autorizzazioni YouTube.')
    if (response.status === 403) throw new AppError(403, 'YouTube non consente questa operazione sulla playlist.')
    if (response.status === 404) throw new AppError(404, 'YouTube non trova questa playlist o il suo contenuto.')
    throw new AppError(502, 'L’API YouTube non ha completato la richiesta.')
  }
  return response.status === 204 ? null : response.json()
}

// YouTube often shortens the visible URL. Keep its destination paired with
// the exact text that supplied the offsets, including repeated labels.
export function videoDescription(text, plain = '') {
  const descriptionLinks = []
  let offset = 0
  for (const { text: label, endpoint } of text?.runs || []) {
    const start = offset
    offset += label.length
    if (!endpoint || !label.trim() || /^(?:\d+:)?\d+:\d\d$/.test(label.trim())) continue
    const target = endpoint.payload?.url || endpoint.metadata?.url
    if (!target) continue
    let url = URL.parse(target, 'https://www.youtube.com')
    if (url?.hostname === 'www.youtube.com' && url.pathname === '/redirect') {
      url = URL.parse(url.searchParams.get('q'))
    }
    if (url && ['https:', 'http:'].includes(url.protocol)) {
      descriptionLinks.push({ start, end: offset, href: url.href })
    }
  }
  if (!descriptionLinks.length) return { description: plain || text?.text || '' }
  return { description: text.text, descriptionLinks }
}
