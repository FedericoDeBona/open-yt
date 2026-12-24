import { AppError } from './state.js'
import { uploadDetails, validChannel, withAccount } from './account.js'
import { cover, specialPlaylist, validPlaylistId, youtubeData } from './youtube-library.js'

export const playlistId = id => validPlaylistId(id) && !specialPlaylist(id) && !validChannel(id) && !id.startsWith('RD')

const playlistFields = 'nextPageToken,items(id,snippet(title,channelId,channelTitle,thumbnails),status(privacyStatus,podcastStatus),contentDetails(itemCount))'

function requestUsingAccount(run) {
  return withAccount((_, account) => run((resource, params) => youtubeData(account, resource, params)))
}

async function * pages(request, resource, params) {
  let pageToken
  const seen = new Set()
  do {
    if (seen.has(pageToken)) throw new AppError(502, 'Paginazione YouTube incompleta.')
    seen.add(pageToken)
    const page = await request(resource, { ...params, maxResults: 50, ...(pageToken && { pageToken }) })
    if (!Array.isArray(page.items)) throw new AppError(502, 'Pagina YouTube incompleta.')
    yield page.items
    pageToken = page.nextPageToken
  } while (pageToken)
}

// Never trust titles, ownership or podcast labels received from the browser.
export async function playlists({ channelId, ids }, request) {
  if (channelId ? !validChannel(channelId) : !Array.isArray(ids) || !ids.every(playlistId)) {
    throw new AppError(400, 'Identificativo della raccolta non valido.')
  }
  if (!request) return requestUsingAccount(read => playlists({ channelId, ids }, read))
  const rows = new Map()
  const wanted = new Set(ids)
  const selectors = []
  if (channelId) selectors.push({ channelId })
  else {
    const all = [...wanted]
    for (let i = 0; i < all.length; i += 50) selectors.push({ id: all.slice(i, i + 50).join(',') })
  }
  for (const selector of selectors) {
    const params = { ...selector, part: 'snippet,status,contentDetails', fields: playlistFields }
    for await (const items of pages(request, 'playlists', params)) {
      for (const { id, snippet, status, contentDetails } of items) {
        if (!playlistId(id) || !validChannel(snippet?.channelId) || !snippet.title || status?.privacyStatus !== 'public') continue
        if (channelId ? snippet.channelId !== channelId : !wanted.has(id)) continue
        rows.set(id, { id, kind: 'playlist', name: snippet.title, channelId: snippet.channelId,
          channelName: snippet.channelTitle, podcast: status.podcastStatus === 'enabled',
          avatar: cover(Object.values(snippet.thumbnails || {})), itemCount: contentDetails?.itemCount })
      }
    }
  }
  return channelId ? [...rows.values()] : [...wanted].map(id => rows.get(id)).filter(Boolean)
}

export async function resolvePlaylist(id, request) {
  const [list] = await playlists({ ids: [id] }, request)
  if (!list) throw new AppError(404, 'Playlist o podcast pubblico non trovato.')
  return list
}

// Playlist order is editorial. A page entirely made of old episodes says
// nothing about the next page. Only the videos API confirms public access.
export async function playlistUploads(id, since, known, initial, request) {
  if (!request) return requestUsingAccount(read => playlistUploads(id, since, known, initial, read))
  await resolvePlaylist(id, request)
  const current = new Set(), older = new Map()
  const params = { playlistId: id, part: 'contentDetails', fields: 'nextPageToken,items(contentDetails(videoId,videoPublishedAt))' }
  for await (const items of pages(request, 'playlistItems', params)) {
    for (const { contentDetails: item } of items) {
      if (!item?.videoId) continue
      const time = Date.parse(item.videoPublishedAt)
      if (time < since && !known.has(item.videoId)) {
        if (initial) older.set(item.videoId, time)
      } else current.add(item.videoId)
    }
  }
  const videos = await uploadDetails(null, current, request)
  const recent = videos.filter(v => v.published >= since || known.has(v.id))
  if (!initial || recent.length) return recent
  const candidates = [...older].sort((a, b) => b[1] - a[1])
  // Continue past private, live or unavailable episodes, including ties
  // across a metadata page boundary.
  for (let i = 0; i < candidates.length; i += 50) {
    const latest = Math.max(0, ...videos.map(v => v.published))
    if (latest > candidates[i][1]) break
    videos.push(...await uploadDetails(null, candidates.slice(i, i + 50).map(([key]) => key), request))
  }
  const latest = Math.max(0, ...videos.map(v => v.published))
  return videos.filter(v => v.published === latest)
}
