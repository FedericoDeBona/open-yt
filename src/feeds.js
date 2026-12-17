import { isShort, shortsLabel } from './shorts.js'
import { videoId, youtubeThumb } from './media.js'
import { tvText, tvTile, validPlaylistId } from './youtube-library.js'
import { AppError } from './state.js'

export function cover(thumbnails, music = false) {
  const sources = (Array.isArray(thumbnails) ? thumbnails : []).filter(t => /^https:\/\/(?:i\.ytimg\.com|yt3\.googleusercontent\.com|lh3\.googleusercontent\.com|music\.youtube\.com\/image)\//.test(t?.url))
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

function tvFeedItem(row, source, remember) {
  const tile = row.tileRenderer
  if (!tile) return null
  const watch = tile.onSelectCommand?.watchEndpoint
  const thumbnails = tile.header?.tileHeaderRenderer?.thumbnail?.thumbnails
  if (source !== 'subscriptions' && source !== 'radio' && tile.contentType === 'TILE_CONTENT_TYPE_PLAYLIST') {
    const id = (tile.onSelectCommand?.browseEndpoint?.browseId || watch?.playlistId || tile.contentId || '').replace(/^VL/, '')
    if (!validPlaylistId(id)) return null
    const metadata = tile.metadata?.tileMetadataRenderer
    const album = source === 'music' && id.startsWith('OLAK')
    const format = album && tvText(metadata?.lines?.[1]?.lineRenderer?.items?.[0]?.lineItemRenderer?.text)
    const artwork = album && thumbnails?.find(t => t.width >= 300 && t.width === t.height &&
      t.url?.startsWith('https://i9.ytimg.com/s_p/' + id + '/'))?.url
    if (isShort(tile, tvText(metadata?.title))) return null
    const seed = videoId(watch?.videoId)
    return {
      kind: 'playlist', id, title: tvText(metadata?.title) || 'Playlist YouTube',
      author: tvText(metadata?.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer?.text),
      ...(format && { format }),
      seed: album ? undefined : seed, thumbnail: artwork || cover(thumbnails, source === 'music') || (seed ? youtubeThumb(seed) : undefined)
    }
  }
  if (tile.contentType !== 'TILE_CONTENT_TYPE_VIDEO') return null
  const item = tvTile(row)
  if (item && remember?.(item.id, tile.onLongPressCommand)) item.canDismiss = true
  if (item && (source === 'music' || source === 'radio')) item.thumbnail = cover(thumbnails, true) || item.thumbnail
  if (item && source === 'music' && validPlaylistId(watch?.playlistId)) item.radio = watch.playlistId
  return item
}

function shelfTitle(shelf) {
  return tvText(shelf.headerRenderer?.shelfHeaderRenderer?.avatarLockup?.avatarLockupRenderer?.title || shelf.title)
}

function tvShelves(list, source, remember) {
  const shelves = []
  for (const row of list.contents || []) {
    const shelf = row.shelfRenderer
    const rail = shelf?.content?.horizontalListRenderer
    if (!rail) continue
    const title = shelfTitle(shelf)
    if (shortsLabel(title)) continue
    const items = (rail.items || []).map(item => tvFeedItem(item, source, remember)).filter(Boolean)
    const cursor = source === 'music' && rail.continuations?.[0]?.nextContinuationData?.continuation
    if (items.length) shelves.push({ title, items, ...(cursor && { cursor }) })
  }
  return shelves
}

export function musicRail(data) {
  const rail = data.continuationContents?.horizontalListContinuation
  return {
    items: (rail?.items || []).map(row => tvFeedItem(row, 'music')).filter(Boolean),
    cursor: rail?.continuations?.[0]?.nextContinuationData?.continuation
  }
}

export function parseTvFeed(data, source = 'home', remember) {
  const horizontal = data.continuationContents?.horizontalListContinuation
  if (source === 'home' && horizontal) return recommendations(horizontal, remember)
  const content = data.contents?.tvBrowseRenderer?.content
  // Iscrizioni has a secondary navigation with a separate tab for every channel.
  const tabs = content?.tvSecondaryNavRenderer?.sections?.flatMap(section => section.tvSecondaryNavSectionRenderer?.tabs || [])
  const selected = tabs?.find(tab => tab.tabRenderer?.selected) || tabs?.find(tab => tab.tabRenderer?.content)
  const surface = (selected?.tabRenderer?.content || content)?.tvSurfaceContentRenderer?.content
  const list = data.continuationContents?.sectionListContinuation || surface?.sectionListRenderer
  if (!list) throw new AppError(502, 'YouTube non ha restituito le sezioni richieste. Riprova.')
  // The vertical cursor leads to entire topic shelves (including Music).
  // Follow the horizontal cursor of the actual recommendations instead.
  if (source === 'home' && !data.continuationContents) {
    const rails = (list.contents || []).map(row => row.shelfRenderer).filter(shelf =>
      shelf?.content?.horizontalListRenderer && !shortsLabel(shelfTitle(shelf)))
    const primary = rails.find(shelf => /^(consigliati|recommended)( per te| for you)?$/i.test(shelfTitle(shelf))) || rails[0]
    const rail = primary?.content.horizontalListRenderer
    if (rail?.continuations?.length) {
      const page = recommendations(rail, remember)
      if (page.cursor) return page
    }
  }
  const cursor = list.continuations?.find(c => c.nextContinuationData?.continuation)?.nextContinuationData.continuation
  return { shelves: tvShelves(list, source, remember), cursor }
}

function recommendations(rail, remember) {
  const items = (rail.items || []).map(row => tvFeedItem(row, 'home', remember)).filter(Boolean)
  const cursor = rail.continuations?.find(c => c.nextContinuationData?.continuation)?.nextContinuationData.continuation
  return { shelves: [{ items }], cursor }
}

export function tvRelated(data, remember) {
  const next = data.contents?.singleColumnWatchNextResults
  const pivot = next?.pivot?.sectionListRenderer
  if (!pivot) return []
  const preferred = next.autoplay?.autoplay?.sets?.[0]?.autoplayVideoRenderer?.autonavEndpointRenderer?.endpoint?.watchEndpoint?.videoId
  const items = tvShelves(pivot, 'radio', remember).flatMap(row => row.items)
  const index = items.findIndex(item => item.id === preferred)
  if (index > 0) items.unshift(...items.splice(index, 1))
  return items
}

export async function tvMix(client, playlistId, seed, { requireMatch = false } = {}) {
  const { data } = await client.actions.execute('/next', { playlistId, videoId: seed })
  const results = data.contents?.singleColumnWatchNextResults
  const list = results?.pivot?.sectionListRenderer
  // Only the playlist rail belongs to the mix. Other pivot rails contain
  // general watch-page recommendations, even for a Music request.
  const rails = (list?.contents || []).map(row => row.shelfRenderer?.content?.horizontalListRenderer).filter(Boolean)
  const matches = item => item.tileRenderer?.onSelectCommand?.watchEndpoint?.playlistId === playlistId
  const rail = rails.find(row => row.items?.some(matches)) || (!requireMatch && rails[0])
  const items = (rail?.items || []).filter(item => !requireMatch || matches(item))
    .map(item => tvFeedItem(item, 'radio')).filter(Boolean)
  if (!items.length) throw new AppError(502, 'Questo mix non è disponibile al momento.')
  return { title: tvText(results.playlist?.playlist?.title), items }
}

export function webCollection(node) {
  const title = (node.title || node.metadata?.title)?.toString()
  if (isShort(node, title)) return null
  const target = node.renderer_context?.command_context?.on_tap?.payload || node.endpoint?.payload
  const id = (target?.playlistId || node.content_id || node.id || target?.browseId || '').replace(/^VL/, '')
  if (!validPlaylistId(id)) return null
  const seed = videoId(target?.videoId)
  const thumbnail = node.content_image?.primary_thumbnail || node.content_image
  const byline = node.metadata?.metadata?.metadata_rows?.[0]?.metadata_parts?.[0]?.text
  return {
    kind: 'playlist', id, seed,
    title: title || 'Playlist YouTube',
    author: node.author?.name || byline?.toString() || '',
    thumbnail: cover(thumbnail?.image || node.thumbnails) || (seed ? youtubeThumb(seed) : undefined)
  }
}

// Cache only normalized first pages. loadPage issues independent cursors per browser.
export function createFeedCache() {
  const pages = new Map()
  return {
    clear: () => pages.clear(),
    get(source, version, refresh, load) {
      const current = pages.get(source)
      if (!refresh && current?.version === version && current.expires > Date.now()) return current.request
      const entry = { version, expires: Date.now() + 120_000 }
      entry.request = load().catch(error => {
        if (pages.get(source) === entry) pages.delete(source)
        throw error
      })
      pages.set(source, entry)
      return entry.request
    }
  }
}

export function musicItem(node) {
  const title = node.title?.toString()
  if (isShort(node, title)) return null
  const author = node.artists?.map(artist => artist.name).join(', ') || node.author?.name || (typeof node.author === 'string' && node.author) || node.subtitle?.toString() || ''
  const target = node.endpoint?.payload
  const thumbnail = cover(node.thumbnail?.contents || node.thumbnail || node.thumbnails, true)
  if (['album', 'playlist'].includes(node.item_type)) {
    const id = (node.id || target?.browseId || '').replace(/^VL/, '')
    if (!validPlaylistId(id)) return null
    return { kind: 'playlist', id, title, author, thumbnail }
  }
  const id = videoId(node.id || node.video_id || target?.videoId)
  if (!id || !title) return null
  return { kind: 'video', id, title, author, duration: node.duration?.seconds, thumbnail: thumbnail || youtubeThumb(id) }
}

export function musicShelves(feed) {
  return (feed.sections || []).map(section => ({
    title: section.header?.title?.toString() || '',
    items: (section.contents || []).map(musicItem).filter(Boolean)
  })).filter(section => section.items.length && !shortsLabel(section.title))
}
