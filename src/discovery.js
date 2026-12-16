function shuffle(entries) {
  const result = [...entries]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

function artist(track) {
  return (track.author || '').toLowerCase().replace(/(?:\s*-\s*topic|vevo)$/i, '').trim()
}

function song(item) {
  return item.kind === 'video' && artist(item) && !item.watchedPercent && !item.resumeSeconds &&
    (!item.duration || (item.duration >= 60 && item.duration <= 900)) &&
    !/\b(podcast|intervista|interview)\b/i.test(item.author + ' ' + item.title) &&
    !/\b(full album|album completo|full concert|compilation|full ep)\b/i.test(item.title)
}

export function replays(row) {
  return /preferiti|ascolta di nuovo|riprodotti di recente|riascolta|listen again|recently played|forgotten favorites/i.test(row.title)
}

// Pick several independent sources. TV provides personal mixes with no seed
// video, while the Music web client exposes song radios via getUpNext.
export function musicSources(shelves, tv) {
  const all = shelves.flatMap(row => row.items)
  const mixes = tv ? shuffle(all.filter(item => item.kind === 'playlist' && /^RDTM/.test(item.id))) : []
  const sources = [...new Map(mixes.map(item => [item.id, item])).values()].slice(0, 2)
  const songs = all.filter(item => item.kind === 'video' && (!tv || item.radio))
  const artists = new Set()
  for (const track of shuffle(songs).sort((a, b) => Number(!song(a)) - Number(!song(b)))) {
    if (artists.has(artist(track))) continue
    sources.push(track)
    artists.add(artist(track))
    if (sources.length === 3) break
  }
  return sources
}

export function discoveryTracks(shelves, history, sources, stations) {
  const familiar = [...history, ...sources, ...shelves.flatMap(row =>
    row.items.filter(item => replays(row) || item.watchedPercent || item.resumeSeconds))]
  const ids = new Set(familiar.map(track => track.id))
  const artists = new Set(familiar.filter(item => item.kind !== 'playlist').map(artist))
  artists.delete('')
  const knownNames = [...artists].filter(name => name.length >= 4)
  const suggestions = shelves.filter(row => !replays(row)).flatMap(row => row.items)
  const pools = shuffle([...stations, suggestions].map(pool => shuffle(pool.filter(song))))
  const picks = []
  // Round-robin across stations. An artist repeated by multiple mixes still
  // gets at most one slot, including VEVO and Topic variations.
  while (pools.some(pool => pool.length)) {
    for (const pool of pools) {
      while (pool.length) {
        const track = pool.pop()
        const name = artist(track)
        if (ids.has(track.id) || artists.has(name) ||
            knownNames.some(known => track.title.toLowerCase().startsWith(known + ' - '))) continue
        ids.add(track.id)
        artists.add(name)
        picks.push(track)
        break
      }
    }
  }
  return picks.slice(0, 40)
}
