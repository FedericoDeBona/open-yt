export const minimumNewsViews = 10_000

// Use YouTube's full count. Short labels like "10K" can be rounded.
export function newsViews(value) {
  if (Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value !== 'string') return
  const digits = value.trim().replace(/\s+(?:visualizzazion[ei]|views?)$/i, '')
  if (!/^(?:\d+|\d{1,3}([.,\s])\d{3}(?:\1\d{3})*)$/.test(digits)) return
  const count = Number(digits.replace(/\D/g, ''))
  if (Number.isSafeInteger(count)) return count
}

export const newsVideoAllowed = video => newsViews(video?.views) >= minimumNewsViews

// A saved story can predate view counts. Reuse an exact count for the same
// video from the current edition without changing the saved copy.
export function archivedVideos(videos, counts) {
  return videos.map(v => counts.has(v.id) ? { ...v, views: counts.get(v.id) } : v).filter(newsVideoAllowed)
}

export function entertainmentKind(tag) {
  const name = [tag.theme, tag.name].join(' ')
  if (/\b(videogiochi|videogame[s]?|gaming|games|giochi)\b/i.test(name)) return 'game'
  if (/\b(cinema|film|serie tv|cortometraggi)\b/i.test(name)) return 'film'
  return ''
}

export const videoFirst = tag => tag.videoFirst ?? !!entertainmentKind(tag)
