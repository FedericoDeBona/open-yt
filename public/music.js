export const releaseWindow = 20 * 86_400_000
const italianDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' })

// Distributor dates have no time of day. Keep the whole twentieth day,
// including when the clocks change or a cached feed crosses midnight.
export function recentRelease(date, now = Date.now()) {
  const released = Date.parse(date)
  if (!Number.isFinite(released) || !new Date(released).toISOString().startsWith(date)) return false
  const age = Date.parse(italianDate.format(now)) - released
  return age >= 0 && age <= releaseWindow
}

export function song(item) {
  return item.kind === 'video' && item.title && item.author?.trim() &&
    (!item.duration || (item.duration >= 60 && item.duration <= 900)) &&
    !/\b(podcast|intervista|interview|reaction|tutorial)\b/i.test(item.author + ' ' + item.title) &&
    !/\b(full album|album completo|full concert|concerto completo|compilation|full ep|dj set)\b/i.test(item.title)
}

function artist(name) {
  return (name || '').toLowerCase().replace(/(?:\s*-\s*topic|vevo)$/i, '').trim()
}

// Shorten display labels only. Keep the original credits on queued items.
export function songLabel(track) {
  const author = (track.author || '').replace(/(?:\s*-\s*topic|vevo)$/i, '').trim()
  const original = (track.title || '').trim()
  const parts = original.split(/\s+[-–—]\s+/)
  const video = /\s*[(\[](?:(?:official|ufficiale)\s+)?(?:music video|video|audio|lyrics?|lyric video|visualizer)(?: ufficiale)?[)\]]$/i
  const prefix = parts.length > 1 && (artist(parts[0]) === artist(author) ||
    (!/ - topic$/i.test(track.author) && video.test(original)))
  const credit = prefix ? parts.shift() : author
  return { title: (prefix ? parts.join(' – ') : original).replace(video, '').trim() || original, author: credit }
}

// Music videos can be uploaded by a label while the audio track is on Topic.
export function musicIdentity(track) {
  const title = (track.title || '').toLowerCase().trim()
  const parts = title.split(/\s+[-–—]\s+/)
  const name = artist(parts.length > 1 ? parts.shift() : track.author)
  const song = parts.join(' - ').replace(/\s*[(\[](?:(?:official|ufficiale)\s+)?(?:music video|video|audio|lyrics?|lyric video|visualizer)(?: ufficiale)?[)\]]/g, '').trim()
  return { name, key: name + '\n' + (song || title) }
}

// Compare the individual credits of a collaboration, including channel
// aliases such as "ArtistVEVO" and "Artist - Topic".
export function musicArtists(track) {
  const { name } = musicIdentity(track)
  return name.split(/,\s+|\s+(?:feat\.?|ft\.?|featuring|e|&|x)\s+/i)
    .map(part => part.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
}

const day = 86_400_000

// Store only the information needed for ranking, bounded per browser/account.
// Starting playback, pausing and seeking are not listening signals.
export function musicSignal(seconds, duration, skipped = false) {
  if (seconds >= 90 || (duration >= 60 && seconds >= duration / 2)) return 'played'
  if (skipped && seconds > 0 && seconds < 15) return 'skip'
}

export function musicMemory(account) {
  const key = 'openyt-music-taste-' + account
  let records = []
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    if (Array.isArray(saved)) records = saved.filter(row => row?.id && Array.isArray(row.artists))
  } catch { /* Storage is optional. */ }

  function active() {
    const now = Date.now()
    return records.filter(row => now - row.at < day * (row.action === 'skip' ? 7 : row.action === 'shown' ? 3 : 90))
  }

  return {
    active,
    listens: () => active().filter(row => row.action === 'played').slice(0, 12).map(row => row.id),
    record(track, action) {
      const artists = musicArtists(track)
      const preference = ['more', 'less', 'reset'].includes(action)
      const match = row => preference ? ['more', 'less'].includes(row.action) && row.artists[0] === artists[0]
        : row.action === action && row.id === track.id
      records = active().filter(row => !match(row))
      if (action !== 'reset') records.unshift({ id: track.id, key: musicIdentity(track).key, artists, action, at: Date.now() })
      const counts = new Map()
      records = records.filter(row => {
        const count = (counts.get(row.action) || 0) + 1
        counts.set(row.action, count)
        return count <= (row.action === 'played' ? 500 : 100)
      })
      try { localStorage.setItem(key, JSON.stringify(records)) } catch {}
    }
  }
}

export function musicPreference(records, track) {
  const artist = musicArtists(track)[0]
  return records.find(row => ['more', 'less'].includes(row.action) && row.artists[0] === artist)?.action
}

// Allocate all rows together. An artist or a collaboration can occupy just
// one slot. Freshness adjusts relevance without overriding every other signal.
export function personalRows(candidates, records, positions) {
  const omitted = new Set()
  const heard = new Set()
  const recent = new Set()
  const shown = new Set()
  const preferences = new Map()
  for (const row of records) {
    if (row.action === 'shown') {
      shown.add(row.key)
      for (const name of row.artists) recent.add(name)
    } else if (row.action === 'played' || row.action === 'skip') {
      omitted.add(row.id)
      omitted.add(row.key)
      if (row.action === 'played') for (const name of row.artists) heard.add(name)
    } else if (row.action === 'more' || row.action === 'less') {
      preferences.set(row.artists[0], row.action)
      if (row.action === 'less') omitted.add(row.key)
    }
  }

  const options = []
  for (const track of candidates) {
    const { key } = musicIdentity(track)
    if (omitted.has(track.id) || omitted.has(key) || positions.local.has(track.id) || positions.remote.has(track.id)) continue
    const names = musicArtists(track)
    if (!names.length) continue
    const preference = preferences.get(names[0])
    const familiar = track.familiar || preference === 'more' || names.some(name => heard.has(name))
    const novelty = names.some(name => recent.has(name)) ? -8 : 0
    const boost = preference === 'more' ? 12 : preference === 'less' ? -20 : 0
    options.push({ track, names, key, familiar, repeat: shown.has(key), score: track.score + novelty + boost })
  }
  options.sort((a, b) => a.repeat - b.repeat || b.score - a.score)
  const unseen = options.filter(row => !row.repeat)
  // Use previously visible recordings only if we cannot fill even a short
  // row. Do not trade weaker songs from the radio tail for more variety.
  const pool = new Set(unseen.map(row => row.names[0])).size >= 6 ? unseen : options
  const known = pool.filter(row => row.familiar)
  const fresh = pool.filter(row => !row.familiar)
  const close = fresh.filter(row => row.track.supported)
  const explore = fresh.filter(row => !row.track.supported)
  const used = new Set()
  const ids = new Set()
  const rows = [
    { title: 'Per te', layout: 'list', items: [] },
    { title: 'Nuovi per te', layout: 'covers', items: [] },
    { title: 'Esplora', layout: 'list', items: [] }
  ]
  function take(index, pool) {
    const pick = pool.find(row => !ids.has(row.track.id) && !ids.has(row.key) && !row.names.some(name => used.has(name)))
    if (!pick) return false
    ids.add(pick.track.id)
    ids.add(pick.key)
    for (const name of pick.names) used.add(name)
    const { score, familiar, supported, ...track } = pick.track
    rows[index].items.push(track)
    return true
  }
  for (let i = 0; i < 12; i++) {
    // Give the strongest discoveries a place even with a small catalog.
    if (!take(0, i % 2 === 0 ? known : close)) take(0, pool)
    if (close.length) {
      take(1, close)
      take(2, explore)
    } else take(1, fresh)
  }
  return rows.filter(row => row.items.length)
}
