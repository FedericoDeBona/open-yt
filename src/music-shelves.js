import { musicIdentity, recentRelease } from '../public/music.js'
import { listened, replays, song } from './discovery.js'

const sections = {
  albums: /^(?:nuove uscite|novità|new releases)(?: per te| for you)?$/i,
  community: /^(?:dalla community|playlist della community|from the community|community playlists)$/i,
  playlists: /^(?:playlist consigliate(?: per te)?|recommended playlists(?: for you)?|playlist per te|playlists for you)$/i,
  mixes: /^(?:mixtape per te|mix per te|i tuoi mix|mixed for you|mixes for you|your mixes)$/i
}

// The signed-in feed paginates both vertically and inside each row.
// Start each horizontal request as soon as its row arrives.
export async function musicCatalog(first, client, moreItems) {
  async function expand(row) {
    const items = [...row.items]
    let cursor = row.cursor
    for (let i = 0; i < 2 && cursor; i++) {
      const rail = await moreItems(cursor).catch(() => null)
      if (!rail) break
      items.push(...rail.items)
      cursor = rail.cursor
    }
    return items
  }
  const pending = {}
  const shelves = []
  let page = first
  for (let i = 0; page && i < 8; i++) {
    for (const row of page.shelves) {
      shelves.push(row)
      for (const [key, pattern] of Object.entries(sections)) {
        if (!pending[key] && pattern.test(row.title.trim())) pending[key] = expand(row)
      }
    }
    if (!page.more || i === 7 || Object.keys(sections).every(key => pending[key])) break
    page = await page.more(client).catch(() => null)
  }
  const [albums = [], community = [], playlists = [], mixes = []] = await Promise.all([
    pending.albums, pending.community, pending.playlists, pending.mixes
  ])
  const personal = [...mixes, ...shelves.flatMap(row => row.items)]
    .filter(item => item.kind === 'playlist' && item.id.startsWith('RDT'))
    .map(item => ({ ...item, seed: undefined }))
  const unique = items => {
    const seen = new Set()
    return items.filter(item => {
      const name = item.title.trim().toLowerCase()
      if (!name || seen.has(item.id) || seen.has(name)) return false
      seen.add(item.id)
      seen.add(name)
      return true
    })
  }
  const videos = shelves.find(row => /^(?:video musicali consigliati|recommended music videos)$/i.test(row.title.trim()))
  const discovery = personal.find(item => /^(?:mix da scoprire|discover(?:y)? mix)$/i.test(item.title.trim()))
  const replay = personal.find(item => /^(?:mix dei brani più ascoltati|replay mix|on repeat)$/i.test(item.title.trim()))
  return {
    shelves, albums, community, replay,
    videos: videos?.items.filter(song) || [],
    discovery: discovery && { ...discovery, discovery: 'youtube' },
    mixes: unique(personal).filter(item => item.id !== discovery?.id),
    playlists: unique(playlists.filter(item => item.kind === 'playlist' && /^(?:RDCL|PL)/.test(item.id)))
      .map(item => ({ ...item, seed: undefined, format: 'Playlist' }))
  }
}

// Never promote an unrelated guest, a partial band name or a radio neighbour
// to a favourite. Compare the full primary credit, including names with "&".
export function artistKey(name) {
  return musicIdentity({ author: name }).name.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '')
}

function artistLabel(track) {
  const parts = track.title.split(/\s+[-–—]\s+/)
  return (parts.length > 1 ? parts[0] : track.author).replace(/(?:\s*-\s*topic|vevo)$/i, '').trim()
}

export function listeningProfile({ history, liked, replay, shelves }) {
  const artists = new Map()
  function add(track, signal) {
    if (!song(track)) return
    const name = artistLabel(track)
    const key = artistKey(name)
    if (!key) return
    if (!artists.has(key)) artists.set(key, { name, key, track, songs: new Set(), signals: new Set() })
    const artist = artists.get(key)
    artist.songs.add(musicIdentity(track).key)
    artist.signals.add(signal)
  }
  for (const track of replay) add(track, 'top')
  for (const track of liked) add(track, 'like')
  for (const track of history) if (track.isMusic && listened(track)) add(track, 'history')
  for (const row of shelves) {
    if (!replays(row)) continue
    for (const track of row.items) {
      if (listened(track) || (!track.watchedPercent && !track.resumeSeconds)) add(track, 'replay')
    }
  }
  const profile = new Map()
  const score = item => item.songs.size + item.signals.size + 2 * item.signals.has('like')
  for (const artist of [...artists.values()].sort((a, b) => score(b) - score(a))) {
    const { signals, songs, key, name, track } = artist
    const reason = signals.has('like') ? 'Dai tuoi Mi piace' : signals.has('top') ? 'Tra i tuoi più ascoltati'
      : songs.size > 1 ? 'Dai tuoi ascolti' : ''
    if (reason) profile.set(key, { name, track, reason })
  }
  return profile
}

export function releaseDates(details, now) {
  const dates = new Map()
  for (const { id, snippet } of details) {
    if (snippet?.categoryId !== '10') continue
    const date = snippet.description?.match(/^Released on: (\d{4}-\d{2}-\d{2})\s*$/m)?.[1]
    if (!date || !Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date)) continue
    if (now === undefined || recentRelease(date, now)) dates.set(id, date)
  }
  return dates
}

// Public playlists don't expose their curator's private history. Measure
// affinity from distinct artists and the share of matching tracks instead.
function communityPicks(playlists, profile, neighbours) {
  const picks = []
  for (const item of playlists) {
    if (item.kind !== 'playlist' || !item.id.startsWith('PL') || !item.author?.trim() || /^YouTube(?: Music)?$/i.test(item.author)) continue
    const tracks = [...new Map(item.tracks.map(track => [track.id, track])).values()].slice(0, 50)
    const matches = new Set()
    const artists = new Set()
    let count = 0
    const direct = new Set()
    for (const track of tracks) {
      const name = artistKey(musicIdentity(track).name)
      if (!name) continue
      artists.add(name)
      const artist = profile.get(name)
      if (artist) direct.add(artist.name)
      else if (!neighbours.has(name)) continue
      matches.add(artist?.name || neighbours.get(name))
      count++
    }
    const share = count / tracks.length
    if (tracks.length < 5 || artists.size < 3 || !direct.size || matches.size < 2 || (share < 0.2 && direct.size < 4)) continue
    const card = { ...item, tracks: item.tracks.slice(0, 100) }
    picks.push({ card: { ...card, matches: [...new Set([...direct, ...matches])].slice(0, 3) },
      score: direct.size * 2 + matches.size + 5 * share, ids: new Set(tracks.map(track => track.id)) })
  }
  const selected = []
  for (const pick of picks.sort((a, b) => b.score - a.score)) {
    if (selected.some(other => other.card.author.toLowerCase() === pick.card.author.toLowerCase() ||
      other.card.id === pick.card.id || [...pick.ids].filter(id => other.ids.has(id)).length >= 0.8 * Math.min(pick.ids.size, other.ids.size))) continue
    selected.push(pick)
    if (selected.length === 10) break
  }
  return selected.map(row => row.card)
}

export function musicShelvesForYou({ albums = [], tracks = [], details = [], playlists, profile, stations }, now = Date.now()) {
  // Adjacent artists can support a playlist only with independent evidence.
  const support = new Set()
  const neighbours = new Map()
  for (const station of stations) {
    const seen = new Set()
    for (const track of station.slice(0, 12).filter(song)) {
      const name = artistLabel(track)
      const key = artistKey(name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      if (support.has(key)) neighbours.set(key, name)
      support.add(key)
    }
  }
  const dates = releaseDates(details, now)
  const releases = []
  for (const album of albums) {
    const key = artistKey(album.author)
    const artist = profile.get(key)
    if (!artist) continue
    // Artist pages sometimes include compilations and guest appearances.
    const credited = album.tracks.filter(track => track.author)
    if (credited.length && !credited.some(track => artistKey(track.author) === key ||
      artistKey(track.author.split(', ')[0]) === key)) continue
    const released = album.tracks.map(track => dates.get(track.id)).filter(Boolean).sort().at(-1)
    if (!released) continue
    const count = album.tracks.length
    releases.push({ ...album, released, reason: artist.reason, format: count === 1 ? 'Singolo' : 'Album • ' + count + ' brani',
      tracks: album.tracks.map(track => ({ ...track, author: track.author || album.author, thumbnail: album.thumbnail })) })
  }
  if (!releases.length) {
    for (const track of tracks) {
      const artist = profile.get(artistKey(musicIdentity(track).name))
      if (dates.has(track.id) && artist) {
        releases.push({ ...track, released: dates.get(track.id), reason: artist.reason })
      }
    }
  }
  const seen = new Set()
  const latest = releases.sort((a, b) => b.released.localeCompare(a.released)).filter(item => {
    const name = artistKey(item.kind === 'playlist' ? item.author : musicIdentity(item).name)
    if (seen.has(name)) return false
    seen.add(name)
    return true
  }).slice(0, 12)
  return [{ title: 'Novità', items: latest }, { title: 'Playlist della community', items: communityPicks(playlists, profile, neighbours) }]
}
