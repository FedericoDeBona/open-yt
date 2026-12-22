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
export const listened = item => item.musicListen || item.watchedPercent >= 50 || item.resumeSeconds >= 90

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

// Keep an anchor, a recent listen and rotating artists. Preserve the profile's
// order (likes, repeat listens and breadth) instead of sorting it by song count again.
export function musicSources(shelves, history, round = 0, favourites = []) {
  const artists = new Map()
  function add(track) {
    if (!song(track)) return
    const { name, key } = identity(track)
    if (!name) return
    if (!artists.has(name)) artists.set(name, new Map())
    if (!artists.get(name).has(key)) artists.get(name).set(key, track)
    return name
  }
  for (const track of favourites) add(track)
  const preferred = [...artists.keys()]
  const recent = new Map()
  for (const track of history) {
    if (!track.isMusic || !listened(track)) continue
    const name = add(track)
    if (name && !recent.has(name)) recent.set(name, track)
  }
  const ranked = [...recent.keys()].sort((a, b) => artists.get(b).size - artists.get(a).size)
  const ids = new Set(history.map(item => item.id))
  for (const row of shelves) {
    if (!replays(row)) continue
    for (const track of row.items) {
      if (!ids.has(track.id) && (!watched(track) || listened(track))) add(track)
    }
  }

  const order = new Set()
  const anchor = preferred.length ? preferred[round % Math.min(3, preferred.length)] : ranked[0]
  if (anchor) order.add(anchor)
  const latest = [...recent.keys()].filter(name => name !== anchor).slice(0, 4)
  const current = latest.length ? latest[round % latest.length] : null
  if (current) order.add(current)
  const rest = [...artists.keys()].filter(name => !order.has(name))
  // Move two places per refresh, with an extra step on each anchor cycle.
  const offset = round * 2 + Math.floor(round / 3)
  for (let i = 0; i < rest.length && order.size < 5; i++) order.add(rest[(offset + i) % rest.length])
  return [...order].map(name => {
    const songs = artists.get(name)
    const track = name === current ? recent.get(name) : [...songs.values()][round % songs.size]
    return { ...track, radio: 'RD' + track.id }
  })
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
export function musicHighlights(shelves, sources, stations) {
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
  const slots = 6
  const seen = new Set()
  const names = new Set()
  const groups = [personal, radios, artists, playlists, genres]
  function take(group) {
    while (group.length && highlights.length < slots) {
      const item = group.shift()
      const name = item.title.trim().toLowerCase()
      if (seen.has(item.id) || names.has(name)) continue
      highlights.push(item)
      seen.add(item.id)
      names.add(name)
      break
    }
  }
  while (highlights.length < slots && groups.some(group => group.length)) groups.forEach(take)
  return highlights
}
