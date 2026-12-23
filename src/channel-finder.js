import { AppError } from './state.js'
import { resolveSource, searchYouTube, validChannel } from './account.js'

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

export async function findChannels({ q, mode } = {}, session, search = searchYouTube, resolve = resolveSource) {
  const query = typeof q === 'string' ? q.trim() : ''
  if (!query || query.length > 200 || !['topic', 'channel'].includes(mode)) throw new AppError(400, 'Inserisci un tema o un canale.')
  const ref = reference(query)
  if (ref) return [await resolve(ref)]
  const { items } = await search(query, session, null, mode === 'topic' ? 'video' : 'channel')
  const candidates = new Map()
  for (const item of items) {
    const channel = mode === 'topic' ? { ...item.channel, name: item.author } : item
    if (!validChannel(channel.id) || !channel.name) continue
    if (!candidates.has(channel.id)) candidates.set(channel.id, { ...channel, examples: [] })
    if (mode === 'topic') candidates.get(channel.id).examples.push(item.title)
  }
  // Prefer authors with several relevant videos, breaking ties in YouTube order.
  return [...candidates.values()].sort((a, b) => b.examples.length - a.examples.length)
    .slice(0, 10).map(row => ({ ...row, examples: row.examples.slice(0, 2) }))
}
