import { playlistId, playlists, shortsId } from './briefing-playlists.js'
import { AppError } from './state.js'
import { resolveSource, searchYouTube, validChannel } from './account.js'

function playlistReference(query) {
  if (/^PL[\w-]{10,}$/.test(query) && playlistId(query)) return query
  const url = URL.parse(/^(?:(?:www|m|music)\.)?youtube\.com\/|^youtu\.be\//i.test(query) ? 'https://' + query : query)
  if (!url || url.username || url.password || !url.searchParams.has('list')) return
  const youtube = ['https://youtube.com', 'https://www.youtube.com', 'https://music.youtube.com', 'https://m.youtube.com']
  if ((youtube.includes(url.origin) && /^\/(?:playlist|watch|live\/[\w-]+|shorts\/[\w-]+)\/?$/.test(url.pathname)) ||
      (url.origin === 'https://youtu.be' && /^\/[\w-]+$/.test(url.pathname))) {
    const id = url.searchParams.get('list')
    if (playlistId(id)) return id
    throw new AppError(400, 'Usa il link di una playlist o di un podcast pubblico.')
  }
  throw new AppError(400, 'Link YouTube non valido.')
}

function reference(query) {
  const url = URL.parse(/^((www|m)\.)?youtube\.com\//i.test(query) ? 'https://' + query : query)
  if (url) {
    const path = /^\/(?:channel\/(UC[\w-]{22})|(@[^/]+))(?:\/(?:videos|featured|shorts|streams|podcasts|playlists))?\/?$/.exec(url.pathname)
    if (!['https://youtube.com', 'https://m.youtube.com', 'https://www.youtube.com'].includes(url.origin) ||
        url.username || url.password || !path) throw new AppError(400, 'Usa il link del canale YouTube o il suo @handle.')
    try { query = decodeURIComponent(path[1] || path[2]) } catch { throw new AppError(400, 'Link non valido.') }
  }
  if (validChannel(query)) return query
  if (query.startsWith('@')) {
    if (!/^@[\p{L}\p{M}\p{N}_.·-]{1,60}$/u.test(query)) throw new AppError(400, 'Handle YouTube non valido.')
    return query
  }
}

export async function findChannels({ q, mode } = {}, session, search = searchYouTube, resolve = resolveSource, catalog = playlists) {
  const query = typeof q === 'string' ? q.trim() : ''
  if (!query || !['topic', 'channel', 'playlist', 'shorts', 'catalog'].includes(mode)) throw new AppError(400, 'Inserisci un tema o una fonte.')
  if (mode === 'catalog') {
    if (!validChannel(query)) throw new AppError(400, 'Canale non valido.')
    // The channel's public playlist catalogue normally omits generated lists.
    const [shorts, lists] = await Promise.all([
      catalog({ ids: [shortsId(query)] }).catch(error => {
        if (error.status === 404) return []
        throw error
      }),
      catalog({ channelId: query })
    ])
    return [...shorts, ...lists.filter(c => !c.shorts)]
  }
  const id = playlistReference(query)
  if (id) {
    const rows = await catalog({ ids: [id] })
    if (!rows.length || (mode === 'shorts' && !rows[0].shorts)) throw new AppError(404, 'Raccolta pubblica non trovata.')
    return rows
  }
  const ref = reference(query)
  if (ref) {
    const channel = await resolve(ref)
    if (mode === 'shorts' || /\/shorts\/?(?:[?#]|$)/.test(query)) return catalog({ ids: [shortsId(channel.id)] })
    if (mode === 'playlist' || /\/(?:podcasts|playlists)\/?(?:[?#]|$)/.test(query)) return [{ ...channel, browseSeries: true }]
    return [channel]
  }
  if (query.length > 200) throw new AppError(400, 'Usa una ricerca più breve.')
  if (mode === 'playlist') {
    const { items } = await search(query, session, null, 'playlist')
    const ids = [...new Set(items.map(item => item.id).filter(playlistId))]
    return ids.length ? catalog({ ids }) : []
  }
  const { items } = await search(query, session, null, mode === 'topic' ? 'video' : 'channel')
  const candidates = new Map()
  for (const item of items) {
    const channel = mode === 'topic' ? { ...item.channel, name: item.author } : item
    if (!validChannel(channel.id) || !channel.name) continue
    if (!candidates.has(channel.id)) candidates.set(channel.id, { ...channel, examples: [] })
    if (mode === 'topic') candidates.get(channel.id).examples.push(item.title)
  }
  // Prefer authors with several relevant videos, breaking ties in YouTube order.
  const channels = [...candidates.values()].sort((a, b) => b.examples.length - a.examples.length)
    .slice(0, 10).map(row => ({ ...row, examples: row.examples.slice(0, 2) }))
  if (mode === 'shorts' && channels.length) return catalog({ ids: channels.map(c => shortsId(c.id)) })
  return channels
}
