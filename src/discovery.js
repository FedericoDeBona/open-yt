import { musicIdentity as identity } from '../public/music.js'

export function song(item) {
  return item.kind === 'video' && item.title && item.author?.trim() &&
    (!item.duration || (item.duration >= 60 && item.duration <= 900)) &&
    !/\b(podcast|intervista|interview|reaction|tutorial)\b/i.test(item.author + ' ' + item.title) &&
    !/\b(full album|album completo|full concert|concerto completo|compilation|full ep|dj set)\b/i.test(item.title)
}

export function replays(row) {
  return /preferiti|ascolta di nuovo|riprodotti di recente|riascolta|listen again|recently played|forgotten favorites/i.test(row.title)
}

const watched = item => Boolean(item.watchedPercent || item.resumeSeconds)
export const listened = item => item.watchedPercent >= 50 || item.resumeSeconds >= 90

// Keep the full history for exclusion. Only classify plausible, substantial
// listens as potential seeds, in one batch within the Data API limit.
export function seedCandidates(history) {
  return history.filter(item => song(item) && listened(item)).slice(0, 50)
}

// TV history is paginated in small batches. Keep the older pages in memory
// for this account, but always read the newest page, including on pull-to-refresh.
export function createMusicHistory() {
  let cache
  return async (version, client, load) => {
    const previous = cache?.version === version && cache.expires > Date.now() ? cache : null
    const entries = new Map()
    const deadline = Date.now() + 4500
    let page = await load(client).catch(() => null)
    if (!page) return previous?.items || []
    for (let index = 0; index < 20; index++) {
      for (const item of page.items) if (!entries.has(item.id)) entries.set(item.id, item)
      if (!page.more) break
      if (previous && page.items.some(item => previous.ids.has(item.id))) {
        for (const item of previous.items) if (!entries.has(item.id)) entries.set(item.id, item)
        break
      }
      if (index === 19 || Date.now() >= deadline) break
      page = await page.more(client).catch(() => null)
      if (!page) break
    }
    const items = [...entries.values()].slice(0, 500)
    if (page && items.length) cache = {
      version, items, ids: new Set(items.map(item => item.id)),
      expires: previous?.expires || Date.now() + 15 * 60_000
    }
    return items
  }
}

// A history entry is evidence that a video was seen, not that the viewer
// likes its channel. Only verified music and Music replays can start a radio.
export function musicSources(shelves, history, round = 0, favourites = []) {
  const artists = new Map()
  for (const track of history) {
    if (!track.isMusic || !song(track) || !listened(track)) continue
    const { name, key } = identity(track)
    if (!artists.has(name)) artists.set(name, new Map())
    if (!artists.get(name).has(key)) artists.get(name).set(key, track)
  }
  // Keep the most listened-to artists and vary the songs that start their
  // radios on subsequent requests, even when history hasn't changed.
  const preferred = new Set()
  for (const track of favourites) {
    const { name, key } = identity(track)
    preferred.add(name)
    if (!artists.has(name)) artists.set(name, new Map())
    if (!artists.get(name).has(key)) artists.get(name).set(key, track)
  }
  const ranked = [...artists].sort(([a, first], [b, second]) =>
    preferred.has(b) - preferred.has(a) || second.size - first.size).map(([, songs]) => songs)
  const sources = ranked.map(songs => [...songs.values()][round % songs.size])
  const used = new Set(artists.keys())
  const ids = new Set(history.map(item => item.id))
  for (const row of shelves) {
    if (!replays(row)) continue
    for (const track of row.items) {
      if (!song(track) || ids.has(track.id) || (watched(track) && !listened(track))) continue
      const { name } = identity(track)
      if (used.has(name)) continue
      used.add(name)
      sources.push(track)
    }
  }
  return sources.slice(0, 5).map(track => ({ ...track, radio: 'RD' + track.id }))
}

export function discoveryTracks(shelves, history, sources, stations) {
  const seen = [...history, ...sources, ...shelves.flatMap(row =>
    row.items.filter(item => replays(row) || watched(item))), ...stations.flat().filter(watched)]
  const ids = new Set(seen.map(item => item.id))
  const songs = new Set(seen.filter(item => item.kind === 'video').map(item => identity(item).key))
  const known = new Set([...sources, ...history.filter(item => item.isMusic && listened(item))].map(item => identity(item).name))

  // Count artists shared by distinct listening-based stations, even if they
  // recommend different songs. Generic shelves never supply discovery slots.
  const support = new Map()
  const candidates = []
  for (const [station, pool] of stations.entries()) {
    const artists = new Set()
    for (const [rank, track] of pool.entries()) {
      if (!song(track) || ids.has(track.id)) continue
      const { name, key } = identity(track)
      if (songs.has(key)) continue
      if (!artists.has(name)) support.set(name, (support.get(name) || 0) + 1)
      artists.add(name)
      candidates.push({ track, name, key, station, rank })
    }
  }

  // For an unfamiliar artist supported by only one station, stay close to
  // the seed. Never fill unused slots with the tail of an unrelated mix.
  const score = item => item.rank - (known.has(item.name) ? 12 : 0) - 5 * (support.get(item.name) - 1)
  candidates.sort((a, b) => score(a) - score(b))
  const picks = []
  const perArtist = new Map()
  const counts = stations.map(() => 0)
  for (const { track, name, key, station, rank } of candidates) {
    if (ids.has(track.id) || songs.has(key) || perArtist.get(name) >= 4) continue
    if (!known.has(name) && support.get(name) === 1) {
      if (rank >= 8 || counts[station] >= 3 || perArtist.has(name)) continue
      counts[station]++
    }
    picks.push(track)
    ids.add(track.id)
    songs.add(key)
    perArtist.set(name, (perArtist.get(name) || 0) + 1)
    if (picks.length === 40) break
  }
  return picks
}

export function musicRadio(seed) {
  const parts = seed.title.split(/\s+[-–—]\s+/)
  const name = parts.length > 1 ? parts.shift() : seed.author.replace(/(?:\s*-\s*topic|vevo)$/i, '')
  return {
    kind: 'playlist', id: 'RD' + seed.id, seed: seed.id, title: name.trim() || seed.author,
    author: parts.join(' - '), thumbnail: seed.thumbnail, station: true
  }
}

// Feature real collections, not a row of variations on the same station.
// The radios reuse the verified stations already fetched for discovery.
export function musicHighlights(shelves, sources, stations, discoveries = []) {
  const radios = []
  for (const [index, seed] of sources.entries()) {
    const tracks = stations[index].filter(song)
    if (new Set(tracks.map(track => identity(track).key)).size < 3) continue
    radios.push(musicRadio(seed))
  }
  const personal = [], artists = [], playlists = [], genres = []
  for (const row of shelves) {
    for (const item of row.items) {
      if (item.kind !== 'playlist' || !item.title || item.id.startsWith('OLAK')) continue
      if (/classifiche|charts|tendenz/i.test(row.title + ' ' + item.author)) continue
      else if (item.id.startsWith('RDT')) personal.push(item)
      else if (item.id.startsWith('RDE')) artists.push(item)
      else if (item.id.startsWith('RD')) genres.push(item)
      else playlists.push(item)
    }
  }
  const highlights = []
  const slots = 6 - discoveries.length
  const seen = new Set(discoveries.map(item => item.id))
  const names = new Set(discoveries.map(item => item.title.toLowerCase()))
  const groups = [personal, radios, artists, playlists, genres]
  function take(group) {
    while (group.length && highlights.length < slots) {
      const item = group.shift()
      const name = item.title.trim().toLowerCase()
      if (seen.has(item.id) || names.has(name) || discoveries.some(radio => radio.seed === item.seed)) continue
      highlights.push(item)
      seen.add(item.id)
      names.add(name)
      break
    }
  }
  while (highlights.length < slots && groups.some(group => group.length)) groups.forEach(take)
  for (const radio of discoveries) highlights.splice(radio.discovery === 'similar' ? 2 : 5, 0, radio)
  return highlights
}
