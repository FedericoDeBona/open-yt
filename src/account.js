import { historyControls, rememberRemoval } from './watch-history.js'
import { bookmark, playlistInfo as googlePlaylistDetails } from './library-actions.js'
import { storyboard } from './storyboards.js'
import { timelineDetails } from './replay.js'
import { createFeedback } from './feedback.js'
import { offerTranslations, translateComment } from './discussion.js'
import { commentRatings, offerCommentLike, submitCommentLike } from './comment-likes.js'
import { youtubeLanguage } from '../public/language.js'
import { streamSelection } from './formats.js'
import { listeningProfile, musicCatalog } from './music-shelves.js'
import { createReleaseLookup } from './music-releases.js'
import { musicCandidates, songRadio } from './music-discovery.js'
import { createMusicHistory, musicSources, musicHighlights, song, seedCandidates } from './discovery.js'
import { isShort, shortsLabel } from './shorts.js'
import { Innertube, ClientType, Log, Misc, Platform, UniversalCache } from 'youtubei.js'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError, read, write, secret } from './state.js'
import { accountFile, currentAccount, renewTokens, webClient } from './google.js'
import { videoId, youtubeThumb } from './media.js'
import { createFeedCache, musicItem, musicRail, parseTvFeed, tvMix, tvRelated, webCollection } from './feeds.js'
import { evaluatePlayerScript } from './player-runtime.js'
import { getCaptions, transcriptQueue } from './transcript.js'
import { askYouTube } from './youtube-guide.js'
import { cover, durationSeconds, googleVideoItem, musicEndpoint, parseTvLibrary, saveWatchLater, specialPlaylist, validPlaylistId, tvText, videoDescription, videoLabels, youtubeData } from './youtube-library.js'

Platform.shim.eval = evaluatePlayerScript
Log.setLevel(Log.Level.NONE)

const libraryPages = new Map()
const feeds = createFeedCache()
const musicHistory = createMusicHistory()
let musicRound
const feedback = createFeedback()
const commentPages = new Map()
const publicClients = new Map()

export const labelOf = (value) => typeof value === 'string' ? value : value?.toString?.() || ''
const labelTitle = node => labelOf(node.title || node.metadata?.title)
const authError = () => new AppError(401, 'Accedi di nuovo con Google.', 'youtube_login')
const playbackCache = new UniversalCache(false)
let refreshInFlight

function options(extra = {}) {
  return {
    lang: 'it',
    location: 'IT',
    generate_session_locally: true,
    retrieve_innertube_config: false,
    fetch: (input, init = {}) => {
      const url = new URL(input.url || input)
      const headers = new Headers(init.headers ?? input.headers)
      // The public suggestions client sets an empty Cookie header.
      if (headers.get('Cookie') === '') headers.delete('Cookie')
      const authenticated = headers.has('Authorization') || headers.has('Cookie')
      if (authenticated && (url.protocol !== 'https:' || !['www.youtube.com', 'music.youtube.com', 'youtubei.googleapis.com'].includes(url.hostname))) {
        throw new AppError(502, 'YouTube ha richiesto una destinazione non valida per la sessione.')
      }
      return fetch(input, { ...init, headers, ...(authenticated && { redirect: 'error' }), signal: init.signal || AbortSignal.timeout(12_000) })
    },
    ...extra
  }
}

export function connectionState() {
  const account = currentAccount()
  return { connected: Boolean(account), name: account?.email, progressKey: account?.progressKey }
}

async function refresh(account) {
  if (Date.parse(account.tokens.expiry_date) > Date.now() + 60_000) return account
  if (refreshInFlight?.version === account.version) return refreshInFlight.promise
  const promise = renewTokens(account).then(tokens => {
    if (currentAccount()?.version !== account.version) throw authError()
    const updated = { ...account, tokens }
    write(accountFile, updated)
    return updated
  }).finally(() => {
    if (refreshInFlight?.promise === promise) refreshInFlight = undefined
  })
  refreshInFlight = { promise, version: account.version }
  return promise
}

async function clientFor(account, retrievePlayer = false, clientType = ClientType.TV, lang = 'it') {
  const config = retrievePlayer ? { retrieve_player: true, cache: playbackCache } : { retrieve_player: false }
  const client = await Innertube.create(options({ ...config, client_type: clientType, lang: youtubeLanguage(lang) }))
  await client.session.signIn({ ...account.tokens, client: webClient() })
  return client
}

export function invalidateFeeds() { feeds.clear() }

export async function withAccount(action, { player = false } = {}) {
  let account = currentAccount()
  if (!account) throw authError()
  try {
    account = await refresh(account)
    const result = await action(await clientFor(account, player), account)
    if (account.version !== currentAccount()?.version) throw authError()
    return result
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(502, 'YouTube non ha completato la richiesta per questo account. Verifica la connessione e riprova.', 'youtube_account')
  }
}

function normalizeVideo(node) {
  const id = videoId(node?.id || node?.video_id || node?.content_id || node?.endpoint?.payload?.videoId || node?.on_tap_endpoint?.payload?.videoId)
  if (!id) return null
  const title = labelTitle(node) || labelOf(node.overlay_metadata?.primary_text)
  if (isShort(node, title)) return null
  const parts = node.metadata?.metadata?.metadata_rows?.flatMap(row => row.metadata_parts?.map(part => labelOf(part.text)) || []) || []
  const overlays = node.thumbnail_overlays || node.content_image?.overlays || []
  const duration = overlays.flatMap(overlay => overlay.badges || []).map(badge => durationSeconds(labelOf(badge.text))).find(Boolean)
  const author = labelOf(node.author?.name || node.short_byline || node.long_byline) ||
    (videoLabels(parts.slice(0, 1)).views ? '' : parts[0] || '')
  const progress = overlays.find(item => item.percent_duration_watched != null || item.progress_bar)
  const endpoint = node.renderer_context?.command_context?.on_tap?.payload || node.endpoint?.payload
  return {
    id, title: title || 'Video YouTube',
    ...(musicEndpoint(endpoint) && { isMusic: true }),
    ...(validChannel(node.author?.id) && { channel: { id: node.author.id, avatar: channelImage(node.author.thumbnails) } }),
    author,
    ...videoLabels([labelOf(node.short_view_count || node.view_count), labelOf(node.published),
      ...parts, ...labelOf(node.video_info).split(/\s*[·•]\s*/)], endpoint?.startTimeSeconds,
      progress?.percent_duration_watched ?? progress?.progress_bar?.start_percent),
    thumbnail: youtubeThumb(id), duration: node.duration?.seconds || duration || null,
    ...(node.set_video_id && { entryId: node.set_video_id })
  }
}

function items(nodes) {
  return (nodes || []).map(normalizeVideo).filter(Boolean)
}

function publicClient(lang = 'it') {
  const code = youtubeLanguage(lang)
  if (!publicClients.has(code)) {
    if (publicClients.size >= 8) publicClients.delete(publicClients.keys().next().value)
    const pending = Innertube.create(options({ retrieve_player: false, lang: code })).catch(error => {
      if (publicClients.get(code) === pending) publicClients.delete(code)
      throw error
    })
    publicClients.set(code, pending)
  }
  return publicClients.get(code)
}

const searchPages = new Map()

export async function searchSuggestions(query) {
  const client = await publicClient()
  const suggestions = await client.getSearchSuggestions(query)
  return [...new Set(suggestions.filter(value => typeof value === 'string' && value.trim() && value.length <= 200 && !shortsLabel(value)))].slice(0, 8)
}

function searchPlaylists(feed) {
  return feed.playlists.map(webCollection).filter(Boolean).map(item => ({
    ...item, seed: item.id.startsWith('RD') ? item.seed : undefined
  }))
}

export async function searchYouTube(query, sessionId, cursor, type = 'all', date = 'all', duration = 'all') {
  if (!['all', 'video', 'playlist', 'channel'].includes(type) ||
      !['all', 'today', 'week', 'month', 'year'].includes(date) ||
      !['all', 'under_three_mins', 'three_to_twenty_mins', 'over_twenty_mins'].includes(duration)) throw new AppError(400, 'Filtro di ricerca non valido.')
  const results = await loadPage(searchPages, [type, date, duration, query].join(':'), sessionId, cursor, async () => {
    const client = await publicClient()
    if (type === 'channel') {
      return sdkPage(await client.search(query, { type }), feed => ({
        items: feed.channels.filter(row => validChannel(row.id)).map(row => ({
          kind: 'channel', id: row.id, name: labelOf(row.author?.name), avatar: channelImage(row.author?.thumbnails)
        }))
      }))
    }
    if (type === 'playlist') {
      return sdkPage(await client.search(query, { type }), feed => ({ items: searchPlaylists(feed) }))
    }
    const [feed, lists] = await Promise.all([
      client.search(query, { type: 'video', upload_date: date, duration }),
      type === 'all' ? client.search(query, { type: 'playlist' }).then(searchPlaylists).catch(() => []) : []
    ])
    const page = sdkPage(feed, results => ({ items: items(results.videos) }))
    // Unfiltered YouTube searches frequently omit playlists entirely.
    for (const [index, list] of lists.slice(0, 4).entries()) page.items.splice(2 + index * 6, 0, list)
    return page
  })
  // Some video-only searches return watch endpoints even for vertical clips.
  const brief = results.items.filter(item => item.duration > 0 && item.duration <= 180)
  if (brief.length && currentAccount()) {
    const hidden = await withAccount((_, account) => fillVideoDetails(account, brief)).catch(() => null)
    if (hidden?.size) results.items = results.items.filter(item => !hidden.has(item.id))
  }
  return results
}

export async function relatedVideos(id, music) {
  let matches = []
  if (currentAccount()) {
    matches = await withAccount(async (client, account) => {
      if (music) return (await discovery(client, { id, radio: 'RD' + id })).filter(song)
      const { data } = await client.actions.execute('/next', { videoId: id })
      return tvRelated(data, feedback.remember.bind(null, account.version))
    }).catch(() => [])
  }
  if (!matches.some(item => item.id !== id)) {
    const client = await publicClient()
    if (music) matches = await discovery(client, { id }).then(items => items.filter(song)).catch(() => [])
    else matches = await webRelated(client, id)
  }
  const seen = new Set([id])
  return matches.filter(item => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  }).slice(0, 20)
}

async function webRelated(client, id) {
  const info = await client.getInfo(id)
  return items((info.watch_next_feed || []).filter(node =>
    ['Video', 'CompactVideo'].includes(node.type) || node.content_type === 'VIDEO'))
}

export const validChannel = id => typeof id === 'string' && /^UC[\w-]{22}$/.test(id)
function channelImage(images, minWidth = 120) {
  if (!Array.isArray(images)) return
  const sources = images.filter(image => /^https:\/\/(?:yt3\.(?:googleusercontent\.com|ggpht\.com)|lh3\.googleusercontent\.com)\//.test(image?.url))
  sources.sort((a, b) => a.width - b.width)
  return (sources.find(image => image.width >= minWidth) || sources.at(-1))?.url
}

// Look up the canonical identity on YouTube. Never persist client-supplied names or images.
export async function resolveSource(ref) {
  const selector = validChannel(ref) ? { id: ref } : { forHandle: ref }
  return withAccount(async (_, account) => {
    const data = await youtubeData(account, 'channels', {
      ...selector, part: 'snippet', fields: 'items(id,snippet(title,customUrl,thumbnails))'
    })
    const row = data.items?.[0]
    if (!validChannel(row?.id) || (selector.id && row.id !== selector.id) || !row.snippet?.title) {
      throw new AppError(404, 'Canale non trovato su YouTube.')
    }
    const { title, customUrl, thumbnails } = row.snippet
    return { id: row.id, name: title, handle: customUrl, avatar: channelImage(Object.values(thumbnails || {})) }
  })
}

// Use the channel's uploads playlist, including Shorts and completed broadcasts.
// Page size is a YouTube API constraint, never a limit on the number of uploads.
export async function sourceUploads(channelId, since, pending, initial) {
  if (!validChannel(channelId)) throw new AppError(400, 'Identificativo del canale non valido.')
  return withAccount((_, account) => listUploads(channelId, since, pending,
    (resource, params) => youtubeData(account, resource, params), initial))
}

// A short provider cooldown must not trigger another channel scan.
export async function confirmUpload(channelId, id) {
  const rows = await withAccount((_, account) => uploadDetails(channelId, [id],
    (resource, params) => youtubeData(account, resource, params)))
  return rows.length > 0
}

export async function listUploads(channelId, since, pending, request, initial = false) {
  const channels = await request('channels', {
    id: channelId, part: 'contentDetails', fields: 'items(contentDetails/relatedPlaylists/uploads)'
  })
  const playlistId = channels.items?.[0]?.contentDetails?.relatedPlaylists?.uploads
  if (!playlistId) throw new AppError(502, 'Elenco dei video non disponibile.')
  const ids = new Set(pending)
  const olderIds = new Set()
  const pages = new Set()
  let pageToken
  do {
    if (pages.has(pageToken)) throw new AppError(502, 'Paginazione YouTube incompleta.')
    pages.add(pageToken)
    const page = await request('playlistItems', {
      playlistId, part: 'contentDetails', maxResults: 50, ...(pageToken && { pageToken }),
      fields: 'nextPageToken,items(contentDetails(videoId,videoPublishedAt))'
    })
    if (!Array.isArray(page.items)) throw new AppError(502, 'Pagina YouTube incompleta.')
    let older = !!page.items.length
    for (const { contentDetails } of page.items) {
      // Unknown dates need authoritative video metadata. A mixed page, an
      // empty page or a single out-of-order upload cannot end the scan.
      if (Date.parse(contentDetails?.videoPublishedAt) < since) {
        if (initial && contentDetails.videoId) olderIds.add(contentDetails.videoId)
        continue
      }
      older = false
      if (contentDetails?.videoId) ids.add(contentDetails.videoId)
    }
    pageToken = page.nextPageToken
    if (!older && pageToken) continue

    // Validate the full window before looking back. An upcoming broadcast
    // or a private upload at the head of the playlist is not a public issue.
    const videos = await uploadDetails(channelId, ids, request)
    const recent = videos.filter(v => v.published >= since || pending?.has(v.id))
    if (recent.length || !initial) return recent

    const olderVideos = await uploadDetails(channelId, olderIds, request)
    const available = [...videos, ...olderVideos].sort((a, b) => b.published - a.published)
    if (available.length) return available.filter(v => v.published === available[0].published)
    // All candidates were inaccessible. Keep paging for the first public release.
    ids.clear()
    olderIds.clear()
  } while (pageToken)
  return []
}

// Revalidate visibility even on retries outside the discovery window.
export async function uploadDetails(channelId, ids, request) {
  const videos = []
  const all = [...ids]
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50)
    const data = await request('videos', {
      id: batch.join(','), part: 'snippet,contentDetails,status',
      fields: 'items(id,status(privacyStatus),snippet(channelId,channelTitle,title,publishedAt,liveBroadcastContent),contentDetails(duration))'
    })
    videos.push(...publicUploads(data.items, batch, channelId))
  }
  return videos.sort((a, b) => b.published - a.published)
}

export function publicUploads(rows, ids, channelId) {
  return rows.flatMap(({ id, snippet, status, contentDetails }) => {
    const duration = isoDuration(contentDetails?.duration)
    if (!ids.includes(id) || !duration || status?.privacyStatus !== 'public' ||
        (channelId === null ? !validChannel(snippet?.channelId) : snippet?.channelId !== channelId) ||
        snippet.liveBroadcastContent !== 'none' || !Date.parse(snippet.publishedAt)) return []
    const video = { id, title: snippet.title, duration, published: Date.parse(snippet.publishedAt) }
    if (channelId === null) Object.assign(video, { channelId: snippet.channelId, channelName: snippet.channelTitle })
    return [video]
  }).sort((a, b) => b.published - a.published)
}

// TV recommendations omit channel links. Resolve a page separately so the
// thumbnails and playback never wait for the avatars.
export async function videoChannels(ids) {
  if (!ids.length || ids.length > 50 || ids.some(id => !id || videoId(id) !== id)) throw new AppError(400, 'Video non validi.')
  return withAccount(async (_, account) => {
    const videos = await youtubeData(account, 'videos', {
      part: 'snippet', id: ids.join(','), fields: 'items(id,snippet(channelId,channelTitle,categoryId))'
    })
    const rows = (videos.items || []).filter(row => validChannel(row.snippet?.channelId))
    if (!rows.length) return {}
    const channels = await youtubeData(account, 'channels', {
      part: 'snippet', id: [...new Set(rows.map(row => row.snippet.channelId))].join(','),
      fields: 'items(id,snippet(thumbnails))'
    }).catch(() => ({}))
    const avatars = new Map((channels.items || []).map(row => [row.id, channelImage(Object.values(row.snippet?.thumbnails || {}))]))
    return Object.fromEntries(rows.map(({ id, snippet }) => [id, {
      id: snippet.channelId, name: snippet.channelTitle, avatar: avatars.get(snippet.channelId),
      isMusic: snippet.categoryId === '10'
    }]))
  })
}

const channelTabs = {
  home: ['Home', 'getHome'], videos: ['Video', 'getVideos'],
  live_streams: ['Live', 'getLiveStreams'], podcasts: ['Podcast', 'getPodcasts'],
  releases: ['Uscite', 'getReleases'], playlists: ['Playlist', 'getPlaylists'], community: ['Post', 'getCommunity']
}
const channelPages = new Map()

export function channelPage(id, tab, sessionId, cursor) {
  if ((!validChannel(id) && videoId(id) !== id) || !Object.hasOwn(channelTabs, tab)) {
    throw new AppError(400, 'Canale o sezione non validi.')
  }
  return loadPage(channelPages, id + ':' + tab, sessionId, cursor, async () => {
    const client = await publicClient()
    const video = validChannel(id) ? null : await client.getInfo(id)
    const channelId = video ? video.secondary_info?.owner?.author?.id || video.basic_info.channel_id : id
    if (!validChannel(channelId)) throw new AppError(404, 'Canale non disponibile.')
    const channel = await client.getChannel(channelId)
    const tabs = Object.entries(channelTabs).filter(([key]) => key === 'home' || channel['has_' + key])
      .map(([key, [title]]) => ({ key, title }))
    if (!tabs.some(entry => entry.key === tab)) throw new AppError(404, 'Sezione non disponibile.')
    const info = {
      id: channelId, name: channel.metadata.title || 'Canale', avatar: channelImage(channel.metadata.avatar),
      handle: channel.metadata.vanity_channel_url?.split('/').at(-1), tabs
    }
    const feed = tab === 'home' ? channel : await channel[channelTabs[tab][1]]()
    return sdkPage(feed, page => {
      if (tab === 'community') {
        const posts = page.posts.map(post => {
          const image = channelImage(post.attachment?.images?.flat?.(), 640)
          return {
            text: labelOf(post.content), published: labelOf(post.published), image,
            video: post.attachment && normalizeVideo(post.attachment)
          }
        }).filter(post => post.text || post.image || post.video)
        return { channel: info, posts }
      }
      const collections = page.playlists.map(webCollection).filter(Boolean).map(item => ({ ...item, seed: undefined }))
      const videos = items(page.videos)
      for (const video of videos) video.author ||= info.name
      const entries = ['podcasts', 'releases', 'playlists'].includes(tab) && collections.length
        ? collections : [...videos, ...collections]
      return { channel: info, items: [...new Map(entries.map(item => [item.id, item])).values()] }
    })
  }).catch(error => {
    if (error instanceof AppError) throw error
    throw new AppError(502, 'YouTube non ha restituito il canale. Riprova.')
  })
}

async function loadPage(pages, scope, sessionId, cursor, load, client, account) {
  const now = Date.now()
  for (const [key, page] of pages) {
    if (page.expires < now) pages.delete(key)
  }
  const handler = cursor ? pages.get(cursor) : null
  if (cursor && (!handler || handler.scope !== scope || handler.sessionId !== sessionId || handler.version !== account?.version)) {
    throw new AppError(410, 'La pagina è scaduta. Ricarica l’elenco.')
  }
  const { more, ...page } = await (handler?.more || load)(client, account)
  if (cursor) pages.delete(cursor)
  if (more) {
    if (pages.size >= 80) pages.delete(pages.keys().next().value)
    const key = secret()
    pages.set(key, { scope, sessionId, version: account?.version, expires: Date.now() + 2 * 60 * 60_000, more })
    page.next = key
  }
  return page
}

function libraryPage(scope, sessionId, cursor, load) {
  return withAccount(async (client, account) => {
    const page = await loadPage(libraryPages, scope, sessionId, cursor, load, client, account)
    if (scope === 'feed:home') {
      page.shelves = page.shelves.map(shelf => ({
        ...shelf, items: shelf.items.filter(item => item.kind === 'playlist' || item.isMusic || item.watchedPercent !== 100)
      }))
    }
    if (!scope.startsWith('music:')) {
      const entries = scope === 'feed:subscriptions' ? page.shelves.flatMap(row => row.items) : page.items
      if (entries) {
        const hidden = await fillVideoDetails(account, entries).catch(() => null)
        if (hidden?.size) {
          if (page.items) page.items = page.items.filter(item => !hidden.has(item.id))
          else page.shelves = page.shelves.map(row => ({ ...row, items: row.items.filter(item => !hidden.has(item.id)) }))
        }
      }
    }
    return page
  })
}

function isoDuration(value) {
  const time = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value)
  if (time) return Number(time[1] || 0) * 3600 + Number(time[2] || 0) * 60 + Number(time[3] || 0)
}

// Playlist entries can lack a Shorts marker. Get the aspect ratio along with
// the dates, views and durations in the same YouTube Data API request.
async function fillVideoDetails(account, videos) {
  const missing = videos.filter(item => !item.published || item.views == null || !item.duration || item.duration <= 180)
  if (!missing.length) return
  const id = [...new Set(missing.map(item => item.id))].slice(0, 50).join(',')
  const data = await youtubeData(account, 'videos', {
    part: 'snippet,statistics,contentDetails,player', id, maxWidth: '640',
    fields: 'items(id,snippet(publishedAt,categoryId),statistics(viewCount),contentDetails(duration),player(embedHeight,embedWidth))'
  })
  const hidden = new Set()
  const details = new Map(data.items.map(item => [item.id, item]))
  for (const item of missing) {
    const row = details.get(item.id)
    if (!row) continue
    item.published ||= row.snippet?.publishedAt
    if (row.snippet?.categoryId === '10') item.isMusic = true
    if (row.statistics?.viewCount != null) item.views = Number(row.statistics.viewCount)
    item.duration ||= isoDuration(row.contentDetails?.duration)
    const width = Number(row.player?.embedWidth)
    if (item.duration > 0 && item.duration <= 180 && width > 0 && Number(row.player.embedHeight) > width) hidden.add(item.id)
  }
  return hidden
}

function sdkPage(feed, format) {
  return {
    ...format(feed),
    more: feed.has_continuation ? async () => sdkPage(await feed.getContinuation(), format) : null
  }
}

export function notInterested(id, channel) {
  return withAccount(async (client, account) => {
    const result = await feedback.submit(client, account.version, id, channel)
    if (result.sent) feeds.clear()
    return result
  })
}

export function videoLike(id, rating) {
  if (rating !== undefined && !['like', 'dislike', 'none'].includes(rating)) throw new AppError(400, 'Voto non valido.')
  return withAccount(async (_, account) => {
    if (rating) await youtubeData(account, 'videos/rate', { id, rating }, { method: 'POST' })
    else {
      const data = await youtubeData(account, 'videos/getRating', { id })
      rating = data.items?.find(row => row.videoId === id)?.rating
    }
    return { liked: rating === 'like', ...(rating === 'dislike' && { disliked: true }) }
  })
}

export async function videoDetails(id, lang) {
  const client = await publicClient(lang)
  try {
    const video = await client.getInfo(id)
    const { basic_info: info, primary_info, secondary_info } = video
    return {
      ...(lang && { title: labelOf(primary_info?.title) || info.title }),
      ...videoDescription(secondary_info?.description, info.short_description),
      published: labelOf(primary_info?.published) || info.publish_date?.slice(0, 10),
      views: info.view_count ?? (labelOf(primary_info?.view_count?.view_count) || primary_info?.view_count?.original_view_count),
      ...timelineDetails(video),
      likes: info.like_count
    }
  } catch {
    // The watch page can still expose the description if the player is unavailable.
    const { data } = await client.actions.execute('/next', { videoId: id })
    const rows = data.contents?.twoColumnWatchNextResults?.results?.results?.contents || []
    const primary = rows.find(row => row.videoPrimaryInfoRenderer)?.videoPrimaryInfoRenderer
    const secondary = rows.find(row => row.videoSecondaryInfoRenderer)?.videoSecondaryInfoRenderer
    if (!secondary) throw new AppError(502, 'Dettagli non disponibili.')
    return {
      ...(lang && { title: tvText(primary?.title) }),
      ...videoDescription(secondary.attributedDescription && Misc.Text.fromAttributed(secondary.attributedDescription)),
      ...timelineDetails(null, data),
      published: primary?.dateText?.simpleText,
      views: primary?.viewCount?.videoViewCountRenderer?.viewCount?.simpleText
    }
  }
}

function commentImage(attachment) {
  const image = attachment?.image?.find(image => /^https:\/\/i\.ytimg\.com\//.test(image.url))
  if (!image) return
  return {
    url: image.url, width: image.width, height: image.height,
    label: attachment.image_format_hint === 'IMAGE_FORMAT_ANIMATED_WEBP' ? 'GIF' : 'Immagine'
  }
}

async function commentPage(feed, id, sessionId, version, continuation) {
  const token = continuation || feed.header?.sort_menu?.sub_menu_items?.find(item => item.selected)?.endpoint?.payload?.token
  const ratings = version && token
    ? await withAccount(client => commentRatings(client, token)).catch(() => null) : null
  const next = feed.page?.on_response_received_endpoints?.[1]?.contents?.find(item => item.type === 'ContinuationItem')
  return {
    count: labelOf(feed.header?.comments_count),
    more: feed.has_continuation ? async () => commentPage(await feed.getContinuation(), id, sessionId, version, next?.endpoint?.payload?.token) : null,
    items: feed.contents.flatMap(({ comment }) => {
      if (!comment) return []
      // Text.toString() substitutes "N/A" for an empty caption.
      const text = (comment.content?.text ?? labelOf(comment.content)).trim()
      const image = commentImage(comment.image_attachment)
      const liked = ratings?.has(comment.comment_id) || false
      return [{
        ...(comment.comment_id && { id: comment.comment_id }),
        author: comment.author?.name || 'Utente YouTube',
        ...(validChannel(comment.author?.id) && { channelId: comment.author.id }),
        avatar: channelImage(comment.author?.thumbnails, 64),
        text: text || (image ? '' : comment.voice_reply_container ? 'Messaggio vocale' : 'Allegato non disponibile.'),
        ...(image && { image }),
        published: labelOf(comment.published_time),
        likes: labelOf(liked ? comment.like_count_liked : comment.like_count),
        ...(version && comment.comment_id && { liked, likeKey: offerCommentLike(sessionId, version, id, comment.comment_id) })
      }]
    })
  }
}

export async function videoComments(id, sessionId, cursor, sort, lang) {
  const account = currentAccount()
  const page = await loadPage(commentPages, [id, sort, lang].join(':'), sessionId, cursor, async () => {
    const client = await publicClient(lang)
    return commentPage(await client.getComments(id, sort), id, sessionId, account?.version)
  }, undefined, account)
  offerTranslations(page.items, sessionId, account?.version, lang)
  return page
}

export function commentTranslation(key, sessionId) {
  return translateComment(key, sessionId, currentAccount()?.version, publicClient)
}

export function commentLike(id, sessionId, key, remove) {
  return withAccount((client, account) => submitCommentLike(client, sessionId, account.version, id, key, remove))
}

const feedIds = { home: 'FEwhat_to_watch', subscriptions: 'FEsubscriptions', music: 'FEtopics_music' }

async function tvFeedPage(client, source, remember, continuation, sections) {
  const request = continuation ? { continuation } : { browseId: feedIds[source] }
  // Load both pages together. Slow or unavailable topic rows must not
  // prevent scrolling through the primary recommendations.
  const [main, extra] = await Promise.all([
    client.actions.execute('/browse', request),
    sections && Promise.race([
      client.actions.execute('/browse', { continuation: sections }).catch(() => null),
      delay(1500, null, { ref: false })
    ])
  ])
  const { shelves, cursor, sectionsCursor } = parseTvFeed(main.data, source, remember, extra?.data)
  return { shelves, more: cursor ? nextClient => tvFeedPage(nextClient, source, remember, cursor, sectionsCursor) : null }
}

async function discovery(client, seed) {
  if (seed.radio) return (await tvMix(client, seed.radio, seed.id, { requireMatch: true })).items
  const queue = await client.music.getUpNext(seed.id)
  return queue.contents.map(musicItem).filter(item => item?.kind === 'video')
}

async function musicListens(client, account, listens) {
  // Music playback has no resume bookmark. Only accept device listens that
  // also appear in this account's history and pass the music category check.
  const entries = await musicHistory(account.version, client, tvHistory)
  const history = entries.map(track => listens.has(track.id) ? { ...track, musicListen: true } : track)
  const candidates = seedCandidates(history)
  if (!candidates.length) return history
  // TV history doesn't reliably include the Music flag. Do not use the
  // duration alone to turn a non-music video into a recommendation seed.
  const data = await youtubeData(account, 'videos', {
    part: 'snippet', id: candidates.map(track => track.id).join(','),
    fields: 'items(id,snippet(categoryId))'
  }).catch(() => null)
  const music = new Set(data?.items?.filter(row => row.snippet?.categoryId === '10').map(row => row.id))
  return history.map(track => music.has(track.id) ? { ...track, isMusic: true } : track)
}

// A like is a reason to exclude a recording from discovery even if it
// has already fallen out of the visible watch history.
async function likedMusic(account) {
  const data = await youtubeData(account, 'videos', {
    part: 'snippet', myRating: 'like', maxResults: '50',
    fields: 'items(id,snippet(title,channelTitle,categoryId))'
  }).catch(() => null)
  return (data?.items || []).filter(row => row.snippet.categoryId === '10')
    .map(({ id, snippet }) => ({ kind: 'video', id, title: snippet.title, author: snippet.channelTitle }))
}

async function topTracks(client, mix) {
  if (!mix) return []
  const tracks = []
  let page = await tvPlaylist(client, mix.id).catch(() => null)
  for (let i = 1; page; i++) {
    tracks.push(...page.items)
    if (!page.more || i >= 3) break
    page = await page.more(client).catch(() => null)
  }
  return tracks
}

async function firstMusicPage(client, account, remember, listens) {
  const likes = likedMusic(account)
  const recent = musicListens(client, account, listens)
  const page = await tvFeedPage(client, 'music', remember)
  const native = await musicCatalog(page, client, async continuation => {
    const { data } = await client.actions.execute('/browse', { continuation })
    return musicRail(data)
  })
  const [history, liked, replay] = await Promise.all([recent, likes, topTracks(client, native.replay)])
  const profile = listeningProfile({ history, liked, replay, shelves: native.shelves })
  if (musicRound?.version !== account.version) musicRound = { version: account.version, index: 0 }
  const round = musicRound.index++
  const sources = musicSources(native.shelves, history, round, [...profile.values()])
  const publicMusic = await publicClient().catch(() => null)
  const [stations, radios] = await Promise.all([
    Promise.all(sources.map(seed => discovery(client, seed).catch(() => []))),
    Promise.all(sources.map(seed => songRadio(seed, id => discovery(publicMusic, { id }))))
  ])
  const candidates = musicCandidates({ shelves: native.shelves, history, liked, replay, sources, stations, radios, videos: native.videos })
  const highlights = musicHighlights(native.mixes, sources, stations)
  const shelves = native.playlists.length ? [{ title: 'Playlist', items: native.playlists }] : []
  return { candidates, highlights, shelves }
}

export function personalFeed(source, sessionId, cursor, refresh = false, listens = new Set()) {
  if (!Object.hasOwn(feedIds, source)) throw new AppError(400, 'Sezione non valida.')
  return libraryPage('feed:' + source, sessionId, cursor, (client, account) =>
    feeds.get(source, account.version, refresh, () => {
      const remember = feedback.remember.bind(null, account.version)
      return source === 'music' ? firstMusicPage(client, account, remember, listens) : tvFeedPage(client, source, remember)
    }))
}

const lookupReleases = createReleaseLookup()

export function musicReleases(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 12 ||
      ids.some(id => typeof id !== 'string' || videoId(id) !== id)) {
    throw new AppError(400, 'Elenco di brani non valido.')
  }
  return withAccount(async (_, account) => lookupReleases([...new Set(ids)], (await publicClient()).music, account))
}

async function webMix(client, playlistId, videoId) {
  const response = await client.actions.execute('/next', { playlistId, videoId, parse: true })
  const list = response.contents?.item()?.playlist
  const tracks = (list?.contents || []).map(node => musicItem(node.primary || node)).filter(item => item?.kind === 'video')
  if (!tracks.length) throw new AppError(502, 'Questo mix non è disponibile al momento.')
  return { title: labelOf(list.title), items: tracks }
}

export function feedCollection(source, id, seed, sessionId, cursor) {
  if (!validPlaylistId(id) || (seed !== undefined && (!seed || videoId(seed) !== seed))) {
    throw new AppError(400, 'Raccolta non valida.')
  }
  if (source === 'search') {
    return loadPage(searchPages, 'collection:' + id + ':' + (seed || ''), sessionId, cursor, async () => {
      const client = await publicClient()
      if (seed && id.startsWith('RD')) return webMix(client, id, seed)
      return sdkPage(await client.getPlaylist(id), page => ({ items: items(page.videos) }))
    })
  }
  return libraryPage(source + ':' + id + ':' + (seed || ''), sessionId, cursor,
    async (client, account) => {
      if (seed) return tvMix(client, id, seed, { requireMatch: source === 'music' && id.startsWith('RD') })
      return tvPlaylist(client, id)
    })
}

async function tvPage(client, browseId, cursor) {
  const response = await client.actions.execute('/browse', cursor ? { continuation: cursor } : { browseId })
  const page = parseTvLibrary(response.data)
  const button = bookmark(response.data)
  if (button) page.saved = !!button.isToggled
  return page
}

// Fetch just the playlist metadata and a fallback, without allocating a
// continuation or spending a Data API request on the videos' statistics.
export function playlistCover(id) {
  if (!validPlaylistId(id)) throw new AppError(400, 'Playlist non valida.')
  return withAccount(async client => {
    const page = await tvPage(client, 'VL' + id)
    return {
      thumbnail: cover(page.thumbnails),
      fallback: page.items.find(item => item.kind === 'video')?.thumbnail
    }
  })
}

async function tvHistory(client, cursor, version) {
  const { data } = await client.actions.execute('/browse', cursor ? { continuation: cursor } : { browseId: 'FEhistory' })
  const controls = historyControls(data)
  const content = data.contents?.tvBrowseRenderer?.content?.tvSurfaceContentRenderer?.content
  if (content && !content.gridRenderer && controls.paused != null) return { ...controls, items: [] }
  const page = parseTvLibrary(data, version && rememberRemoval.bind(null, version))
  return {
    items: page.items.filter(item => item.kind === 'video'),
    ...controls,
    more: page.cursor ? nextClient => tvHistory(nextClient, page.cursor, version) : null
  }
}

export function history(sessionId, cursor) {
  return libraryPage('history', sessionId, cursor, (client, account) => tvHistory(client, undefined, account.version))
}

async function googlePlaylists(client, account, pageToken) {
  const params = { part: 'snippet', mine: 'true', maxResults: '50', ...(pageToken && { pageToken }) }
  const data = await youtubeData(account, 'playlists', params)
  const playlists = (data.items || []).filter(item => !shortsLabel(item.snippet?.title)).map(item => ({
    id: item.id, title: item.snippet?.title || 'Playlist YouTube', editable: true,
    thumbnail: cover(Object.values(item.snippet?.thumbnails || {}))
  }))
  if (!pageToken) {
    const tv = await tvPage(client, 'FEplaylist_aggregation').catch(() => null)
    for (const tile of tv?.items || []) {
      if (tile.kind !== 'playlist') continue
      const existing = playlists.find(playlist => playlist.id === tile.id)
      if (existing) existing.thumbnail ||= tile.thumbnail
      else playlists.push({ id: tile.id, title: tile.title, editable: false, thumbnail: tile.thumbnail })
    }
  }
  return {
    playlists,
    more: data.nextPageToken ? (nextClient, nextAccount) => googlePlaylists(nextClient, nextAccount, data.nextPageToken) : null
  }
}

export function playlists(sessionId, cursor) {
  return libraryPage('playlists', sessionId, cursor, googlePlaylists)
}

async function googlePlaylist(account, id, details, pageToken) {
  const data = await youtubeData(account, 'playlistItems', { part: 'snippet,contentDetails', playlistId: id, maxResults: '50', ...(pageToken && { pageToken }) })
  return {
    id, ...details, items: (data.items || []).map(googleVideoItem).filter(Boolean),
    more: data.nextPageToken ? (_, nextAccount) => googlePlaylist(nextAccount, id, details, data.nextPageToken) : null
  }
}

async function tvPlaylist(client, id, cursor, title) {
  const page = await tvPage(client, 'VL' + id, cursor)
  const displayTitle = title || page.title || { WL: 'Guarda più tardi', LL: 'Video piaciuti' }[id] || 'Playlist YouTube'
  return {
    id, title: displayTitle, editable: false, saved: page.saved, items: page.items.filter(item => item.kind === 'video'),
    more: page.cursor ? nextClient => tvPlaylist(nextClient, id, page.cursor, displayTitle) : null
  }
}

export function playlist(id, sessionId, cursor) {
  if (!validPlaylistId(id)) throw new AppError(400, 'Playlist non valida.')
  return libraryPage('playlist:' + id, sessionId, cursor, async (client, account) => {
    const details = specialPlaylist(id) ? null : await googlePlaylistDetails(account, id)
    return details ? googlePlaylist(account, id, details) : tvPlaylist(client, id)
  })
}

async function editGooglePlaylist(account, id, item, removed) {
  const details = specialPlaylist(id) ? null : await googlePlaylistDetails(account, id)
  if (!details?.editable) throw new AppError(403, 'Questa playlist non è modificabile in NanniTube.')
  if (removed) {
    const result = await youtubeData(account, 'playlistItems', { part: 'snippet', id: item })
    if (!result.items?.some(row => row.id === item && row.snippet?.playlistId === id)) {
      throw new AppError(404, 'La voce non è più presente in questa playlist.')
    }
    await youtubeData(account, 'playlistItems', { id: item }, { method: 'DELETE' })
  } else {
    const current = await youtubeData(account, 'playlistItems', { part: 'id', playlistId: id, videoId: item, maxResults: '1' })
    if (!current.items?.length) await youtubeData(account, 'playlistItems', { part: 'snippet' }, {
      method: 'POST', body: { snippet: { playlistId: id, resourceId: { kind: 'youtube#video', videoId: item } } }
    })
  }
  return { saved: true }
}

export function editPlaylist(id, item, removed) {
  if (!validPlaylistId(id)) throw new AppError(400, 'Playlist non valida.')
  if (removed ? typeof item !== 'string' || !/^[a-zA-Z0-9_-]{4,150}$/.test(item) : !item || videoId(item) !== item) {
    throw new AppError(400, 'Voce della playlist non valida.')
  }
  return withAccount(async (client, account) => {
    if (id === 'WL' && !removed) return saveWatchLater(client, item)
    return editGooglePlaylist(account, id, item, removed)
  })
}

function trackingUrl(tracking) {
  const destination = URL.parse(tracking)
  if (destination?.protocol !== 'https:' || !['s.youtube.com', 'www.youtube.com'].includes(destination.hostname) ||
      destination.username || destination.password || destination.port || !destination.pathname.startsWith('/api/stats/')) {
    throw new AppError(502, 'YouTube ha indicato una destinazione non valida per la cronologia.')
  }
  destination.hostname = 'www.youtube.com'
  return destination.href
}

async function recordTvHistory(info, client, mode) {
  const player = info.page[0]
  const tracking = player?.playback_tracking?.videostats_playback_url
  if (!tracking) throw new AppError(502, 'YouTube non ha fornito i dati per registrare questa visione.', 'history_unavailable')
  const format = mode === 'audio'
    ? player.streaming_data?.adaptive_formats?.find(fmt => fmt.has_audio && !fmt.has_video && fmt.mime_type?.startsWith('audio/mp4'))
    : player.streaming_data?.formats?.find(fmt => fmt.has_audio && fmt.has_video && fmt.mime_type?.startsWith('video/mp4'))
  return client.actions.stats(trackingUrl(tracking), {
    client_name: client.session.client_name, client_version: client.session.client_version
  }, { cpn: info.cpn, ...(format && { fmt: format.itag }), rtn: 0, rt: 0 })
}

async function startHistory(client, account, id, mode, { complete = false } = {}) {
  let playbackClient = client
  let info = await client.getBasicInfo(id)
  if (!info.page[0]?.playback_tracking?.videostats_playback_url) {
    playbackClient = await clientFor(account, true, ClientType.TV_SIMPLY)
    info = await playbackClient.getBasicInfo(id)
  }
  const url = info.page[0]?.playback_tracking?.videostats_watchtime_url
  const tracking = url && {
    url, cpn: info.cpn, duration: Number(info.basic_info?.duration),
    client_name: playbackClient.session.client_name, client_version: playbackClient.session.client_version
  }
  if (complete) {
    if (!tracking?.cpn || info.basic_info?.is_live || !Number.isFinite(tracking.duration) || tracking.duration <= 0) {
      throw new AppError(502, 'YouTube non ha fornito i dati per segnare il video come visto.')
    }
    trackingUrl(tracking.url)
  }
  if (account.version !== currentAccount()?.version) throw authError()
  const result = await recordTvHistory(info, playbackClient, mode)
  if (!result.ok) throw new Error('YouTube ha rifiutato la registrazione')
  return tracking
}

export async function reportHistory(id, mode) {
  return withAccount(async (client, account) => {
    const position = async () => (await tvHistory(client)).items.findIndex(item => item.id === id)
    const before = await position().catch(() => null)
    const tracking = await startHistory(client, account, id, mode)
    if (before === null || before === 0) return { submitted: true, verified: false, tracking }
    await delay(800)
    const after = await position().catch(() => null)
    const verified = after !== null && after >= 0 && (before < 0 || after < before)
    return { submitted: true, verified, tracking }
  }, { player: true })
}

// Use the original playback nonce across checkpoints, just like
// youtubei.js updateWatchTime, without retaining a player or account tokens.
async function sendPosition(client, tracking, seconds) {
  const time = Math.min(seconds, tracking.duration || seconds).toFixed(3)
  const result = await client.actions.stats(trackingUrl(tracking.url), tracking, {
    cpn: tracking.cpn, st: time, et: time, cmt: time, final: '1'
  })
  return result.ok
}

export function reportPosition(tracking, seconds, version) {
  return withAccount((client, account) => {
    if (account.version !== version) throw authError()
    return sendPosition(client, tracking, seconds)
  })
}

export function markWatched(id) {
  return withAccount(async (client, account) => {
    const lookup = async () => (await tvHistory(client)).items.find(item => item.id === id)
    const confirmed = { id, verified: true, watchedPercent: 100 }
    const before = await lookup()
    if (before?.watchedPercent === 100) return confirmed

    // A final position alone does not add a video to FEhistory. Use the same
    // playback nonce for both requests and wait for YouTube's own progress.
    const tracking = await startHistory(client, account, id, 'video', { complete: true })
    if (account.version !== currentAccount()?.version) throw authError()
    if (!await sendPosition(client, tracking, tracking.duration)) {
      throw new AppError(502, 'YouTube ha rifiutato la posizione finale del video. Riprova tra poco.')
    }
    let inHistory = false
    for (const wait of [0, 1000, 2500, 4000]) {
      if (wait) await delay(wait)
      if (account.version !== currentAccount()?.version) throw authError()
      const entry = await lookup()
      if (entry?.watchedPercent === 100) {
        feeds.clear()
        return confirmed
      }
      if (entry) inHistory = true
    }
    throw new AppError(502, inHistory
      ? 'Il video è in Cronologia, ma YouTube non ha ancora confermato il 100%. Riprova tra poco.'
      : 'Il video non risulta nella Cronologia di YouTube. Verifica che sia attiva e riprova.')
  }, { player: true })
}

// Audio and picture normally start together. Share the in-flight metadata
// request without holding on to signed URLs after a refresh.
const opening = new Map()
function streamInfo(account, id, lang = 'it') {
  const key = [account.version, id, lang].join(':')
  if (!opening.has(key)) {
    const request = refresh(account).then(async latest => {
      const client = await clientFor(latest, true, ClientType.TV_SIMPLY, lang)
      return { client, info: await client.getBasicInfo(id) }
    })
    opening.set(key, request.finally(() => opening.delete(key)))
  }
  return opening.get(key)
}

const captions = transcriptQueue({
  load: () => read('caption-pause.json'),
  save: pause => write('caption-pause.json', pause)
})

export async function subtitles(id, language, lang) {
  if (language && (typeof language !== 'string' || !/^[a-zA-Z0-9_-]{1,45}$/.test(language))) {
    throw new AppError(400, 'Lingua non valida.')
  }
  const account = currentAccount()
  if (!account) throw authError()
  const { info } = await streamInfo(account, id)
  const tracks = info.captions?.caption_tracks || []
  const options = tracks.map((track, i) => ({
    id: track.language_code + '_' + i, label: labelOf(track.name) || track.language_code
  }))
  const index = options.findIndex(option => option.id === language)
  if (language && index < 0) throw new AppError(400, 'Lingua non disponibile.')
  const key = account.version + ':subtitles:' + (lang || 'it') + ':' + id + (language ? ':' + language : '')
  const result = await captions(key, onLimit => getCaptions(id, index < 0 ? info : {
    captions: { caption_tracks: [tracks[index]] }, basic_info: info.basic_info
  }, fetch, { onLimit, precise: true, lang }))
  if (currentAccount()?.version !== account.version) throw authError()
  const selected = index < 0 ? tracks.findIndex(track => track.language_code === result.language && (track.kind === 'asr') === result.automatic) : index
  return { tracks: options, selected: options[selected]?.id, cues: result.cues, partial: !!result.captionsUntil }
}

export function activeMediaAccount(lang) {
  const account = currentAccount()
  if (!account) return undefined
  return {
    version: account.version, lang,
    async askGuide(id, onUnavailable) {
      const client = await clientFor(await refresh(account))
      if (currentAccount()?.version !== account.version) throw authError()
      const answer = await askYouTube(client, id, onUnavailable)
      if (currentAccount()?.version !== account.version) throw authError()
      return answer
    },
    async summaryMetadata(id) {
      // Only YouTube may establish visibility. Never trust a client-supplied duration or public flag.
      const data = await refresh(account).then(latest => youtubeData(latest, 'videos', {
        id, part: 'status,snippet,contentDetails',
        fields: 'items(id,status(privacyStatus),snippet(title,channelTitle,publishedAt,liveBroadcastContent),contentDetails(duration))'
      }))
      if (currentAccount()?.version !== account.version) throw authError()
      const row = data.items?.[0]
      if (row?.id !== id || row.status?.privacyStatus !== 'public' || row.snippet?.liveBroadcastContent !== 'none') return
      const duration = isoDuration(row.contentDetails?.duration)
      if (duration) return { duration, title: row.snippet.title, author: row.snippet.channelTitle, published: row.snippet.publishedAt }
    },
    async transcript(id, options = {}) {
      const result = await captions(account.version + ':' + id, async onLimit => {
        const { info } = await streamInfo(account, id)
        const result = await getCaptions(id, info, fetch, { onLimit })
        result.published ||= options.published
        if (!result.published) {
          const metadata = await refresh(account).then(latest => youtubeData(latest, 'videos', {
            id, part: 'snippet', fields: 'items(snippet(publishedAt))'
          })).catch(() => null)
          result.published = metadata?.items?.[0]?.snippet?.publishedAt
        }
        return result
      })
      if (account.version !== currentAccount()?.version) throw authError()
      return result
    },
    async previewBoard(id) {
      const { info } = await streamInfo(account, id)
      if (account.version !== currentAccount()?.version) throw authError()
      return storyboard(info)
    },
    async getStream(id, mode, profile, height, track) {
      const { client, info } = await streamInfo(account, id, lang)
      const { format, qualities, audioTracks, audioTrack } = streamSelection(info, mode, profile, height, track)
      if (!format) throw new Error('Formato incompatibile')
      const url = new URL(await format.decipher(client.session.player))
      if (info.cpn) url.searchParams.set('cpn', info.cpn)
      const basic = info.basic_info
      return {
        audioTracks, audioTrack, hasSubtitles: !!info.captions?.caption_tracks?.length,
        url, headers: {}, type: format.mime_type.split(';')[0],
        fps: format.fps, storyboard: mode === 'audio' ? undefined : storyboard(info),
        item: { id, title: basic.title || 'Video YouTube', author: basic.author || '', duration: basic.duration || null, thumbnail: youtubeThumb(id), height: format.height, qualities }
      }
    }
  }
}
