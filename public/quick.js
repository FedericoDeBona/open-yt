// Shared by the browser and server. Strip all fields unrelated to reopening an item.
const videoId = /^[\w-]{11}$/
const playlistId = /^[\w-]{2,100}$/
const cover = /^https:\/\/(?:i9\.ytimg\.com\/s_p|i\.ytimg\.com|(?:yt3|lh3)\.googleusercontent\.com|music\.youtube\.com\/image)\//

export function shortcut(item) {
  const playlist = item?.kind === 'playlist'
  if (typeof item?.id !== 'string' || !(playlist ? playlistId : videoId).test(item.id)) return
  const entry = {
    kind: playlist ? 'playlist' : 'video', id: item.id,
    title: typeof item.title === 'string' ? item.title.slice(0, 360) : '',
    author: typeof item.author === 'string' ? item.author.slice(0, 160) : ''
  }
  if (item.fromMusic === true) entry.fromMusic = true
  if (item.isMusic === true) entry.isMusic = true
  if (playlist) {
    entry.source = ['library', 'search', 'music', 'home'].includes(item.source) ? item.source : 'home'
    if (typeof item.seed === 'string' && videoId.test(item.seed)) entry.seed = item.seed
    if (typeof item.thumbnail === 'string' && item.thumbnail.length <= 2048 && cover.test(item.thumbnail)) entry.thumbnail = item.thumbnail
  } else if (Number.isFinite(item.duration)) entry.duration = item.duration
  return entry
}

export function sameShortcut(a, b) {
  return a.id === b.id && (a.kind === 'playlist') === (b.kind === 'playlist')
}

export function quickLinks(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(saved) ? saved.map(shortcut).filter(Boolean) : []
  } catch { return [] }
}

export const shortcutId = item => item.kind + ':' + item.id

export function playlistPath(id, source = 'library') {
  const prefix = source === 'library' ? '/library/playlists/' : '/' + source + '/collections/'
  return prefix + encodeURIComponent(id)
}

export async function quickTracks(item, fetchPage, limit) {
  const path = playlistPath(item.id, item.source)
  const params = new URLSearchParams()
  if (item.seed) params.set('seed', item.seed)
  const music = item.source === 'music' || item.fromMusic
  const tracks = []
  const cursors = new Set()
  let emptyPages = 0
  while (tracks.length < limit) {
    const { items, next } = await fetchPage(path + (params.size ? '?' + params : ''))
    const videos = items.filter(track => track.kind !== 'playlist')
    for (const track of videos) {
      tracks.push(music ? { ...track, fromMusic: true } : track)
      if (tracks.length === limit) break
    }
    emptyPages = videos.length ? 0 : emptyPages + 1
    // A full offline collection can contain pages of unavailable tracks.
    if (!next || (Number.isFinite(limit) && emptyPages >= 2)) break
    if (cursors.has(next)) throw new Error('YouTube ha ripetuto una pagina della playlist. Riprova.')
    cursors.add(next)
    params.set('cursor', next)
  }
  return tracks
}

// Move relative to a neighbour instead of overwriting another device's list.
export function applyQuickChange(entries, { action, item, before }) {
  const index = entries.findIndex(entry => sameShortcut(item, entry))
  if (action === 'move' && index < 0) return entries
  const result = entries.slice()
  if (index >= 0) result.splice(index, 1)
  if (action === 'add') result.unshift(item)
  if (action === 'move') {
    const target = result.findIndex(entry => shortcutId(entry) === before)
    result.splice(target < 0 ? result.length : target, 0, entries[index])
  }
  return result
}
