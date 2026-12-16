// Shortcuts are browser-only. Keep just enough information to open the
// original video, library playlist or feed collection (including seeded mixes).
const videoId = /^[\w-]{11}$/
const playlistId = /^[\w-]{2,100}$/
const cover = /^https:\/\/(?:i\.ytimg\.com|(?:yt3|lh3)\.googleusercontent\.com|music\.youtube\.com\/image)\//

function shortcut(item) {
  const playlist = item?.kind === 'playlist'
  if (typeof item?.id !== 'string' || !(playlist ? playlistId : videoId).test(item.id)) return
  const entry = {
    kind: playlist ? 'playlist' : 'video', id: item.id,
    title: typeof item.title === 'string' ? item.title : '',
    author: typeof item.author === 'string' ? item.author : ''
  }
  if (playlist) {
    entry.source = ['library', 'search', 'music', 'home'].includes(item.source) ? item.source : 'home'
    if (typeof item.seed === 'string' && videoId.test(item.seed)) entry.seed = item.seed
    if (typeof item.thumbnail === 'string' && cover.test(item.thumbnail)) entry.thumbnail = item.thumbnail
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

export function setQuickLink(key, item, add) {
  const entry = shortcut(item)
  if (!entry) throw new Error('Contenuto non valido')
  const entries = quickLinks(key).filter(other => !sameShortcut(other, entry))
  if (add) entries.unshift(entry)
  localStorage.setItem(key, JSON.stringify(entries))
}
