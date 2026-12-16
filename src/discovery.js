function artist(name) {
  return (name || '').toLowerCase().replace(/(?:\s*-\s*topic|vevo)$/i, '').trim()
}

// Music videos can be uploaded by a label while the audio track is on Topic.
function identity(track) {
  const title = (track.title || '').toLowerCase().trim()
  const parts = title.split(/\s+[-–—]\s+/)
  const name = artist(parts.length > 1 ? parts.shift() : track.author)
  const song = parts.join(' - ').replace(/\s*[(\[](?:(?:official|ufficiale)\s+)?(?:music video|video|audio|lyrics?|lyric video|visualizer)(?: ufficiale)?[)\]]/g, '').trim()
  return { name, key: name + '\n' + (song || title) }
}

function song(item) {
  return item.kind === 'video' && item.title && artist(item.author) &&
    (!item.duration || (item.duration >= 60 && item.duration <= 900)) &&
    !/\b(podcast|intervista|interview|reaction|tutorial)\b/i.test(item.author + ' ' + item.title) &&
    !/\b(full album|album completo|full concert|concerto completo|compilation|full ep|dj set)\b/i.test(item.title)
}

export function replays(row) {
  return /preferiti|ascolta di nuovo|riprodotti di recente|riascolta|listen again|recently played|forgotten favorites/i.test(row.title)
}

const watched = item => Boolean(item.watchedPercent || item.resumeSeconds)

// Preserve YouTube's ordering of personal mixes. Prefer a radio based on
// something the listener actually played over a seed from a generic shelf.
export function musicSources(shelves, tv) {
  const sources = []
  const radios = new Set()
  const artists = new Set()
  if (tv) {
    for (const item of shelves.flatMap(row => row.items)) {
      if (item.kind !== 'playlist' || !/^RDTM/.test(item.id) || radios.has(item.id)) continue
      sources.push(item)
      radios.add(item.id)
      if (sources.length === 2) break
    }
  }
  for (const familiar of [true, false]) {
    for (const row of shelves) {
      for (const track of row.items) {
        if ((tv && !track.radio) || (replays(row) || watched(track)) !== familiar || !song(track)) continue
        const name = identity(track).name
        if (artists.has(name) || (track.radio && radios.has(track.radio))) continue
        sources.push(track)
        artists.add(name)
        if (track.radio) radios.add(track.radio)
        if (sources.length === 3) return sources
      }
    }
  }
  return sources
}

export function discoveryTracks(shelves, history, sources, stations) {
  const suggestions = shelves.filter(row => !replays(row)).flatMap(row => row.items)
  const pools = [...stations, suggestions]
  const familiar = [...history, ...shelves.filter(replays).flatMap(row => row.items), ...pools.flat().filter(watched)]
  const ids = new Set()
  const songs = new Set()
  const knownArtists = new Set(familiar.filter(song).map(track => identity(track).name))
  for (const track of [...familiar, ...sources]) {
    if (track.kind === 'playlist') continue
    ids.add(track.id)
    songs.add(identity(track).key)
  }

  // Agreement across independent radios is useful, repeats within one are not.
  const support = new Map()
  const candidates = pools.map(pool => {
    const seen = new Set()
    const tracks = []
    for (const track of pool) {
      if (!song(track) || ids.has(track.id)) continue
      const { name, key } = identity(track)
      if (songs.has(key) || seen.has(key)) continue
      seen.add(key)
      support.set(key, (support.get(key) || 0) + 1)
      tracks.push({ track, name, key, rank: tracks.length })
    }
    return tracks
  })

  // Keep the original ranking as the baseline. A familiar artist or a
  // second recommendation can move a track up a few places, not an entire list.
  const score = item => item.rank - (knownArtists.has(item.name) ? 4 : 0) - 3 * (support.get(item.key) - 1)
  for (const pool of candidates) pool.sort((a, b) => score(a) - score(b))
  const picks = []
  const artists = new Set()
  while (candidates.some(pool => pool.length)) {
    for (const pool of candidates) {
      while (pool.length) {
        const { track, name } = pool.shift()
        if (ids.has(track.id) || artists.has(name)) continue
        ids.add(track.id)
        artists.add(name)
        picks.push(track)
        if (picks.length === 40) return picks
        break
      }
    }
  }
  return picks
}
