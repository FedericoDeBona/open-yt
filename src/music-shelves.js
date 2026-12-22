import { musicIdentity } from '../public/music.js'
import { listened, replays, song } from './discovery.js'

const sections = {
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
  const [playlists = [], community = [], mixes = []] = await Promise.all([
    pending.playlists, pending.community, pending.mixes
  ])
  const ids = new Set()
  const names = new Set()
  function distinct(item) {
    const name = item.title?.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!name || ids.has(item.id) || names.has(name)) return false
    ids.add(item.id)
    names.add(name)
    return true
  }
  const personal = [...mixes, ...shelves.filter(row => !/classifiche|charts|tendenz/i.test(row.title)).flatMap(row => row.items)]
    .filter(item => item.kind === 'playlist' && /^RD[TE]/.test(item.id) && distinct(item))
    .map(item => item.id.startsWith('RDT') ? { ...item, seed: undefined } : item)
  const videos = shelves.find(row => /^(?:video musicali consigliati|recommended music videos)$/i.test(row.title.trim()))
  const discovery = personal.find(item => /^(?:mix da scoprire|discover(?:y)? mix)$/i.test(item.title.trim()))
  const replay = personal.find(item => /^(?:mix dei brani più ascoltati|replay mix|on repeat)$/i.test(item.title.trim()))
  return {
    shelves, replay, videos: videos?.items.filter(song) || [],
    mixes: discovery ? [{ ...discovery, discovery: 'youtube' }, ...personal.filter(item => item !== discovery)] : personal,
    playlists: [...playlists, ...community]
      .filter(item => item.kind === 'playlist' && /^(?:RDCL|PL)/.test(item.id) && distinct(item))
      .map(item => ({ ...item, seed: undefined }))
  }
}

// Never promote an unrelated guest, a partial band name or a radio neighbour
// to a favourite. Compare the full primary credit, including names with "&".
function artistKey(name) {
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
    if (!artists.has(key)) artists.set(key, { key, track, songs: new Set(), signals: new Set() })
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
    const { signals, songs, key, track } = artist
    if (signals.has('like') || signals.has('top') || songs.size > 1) profile.set(key, track)
  }
  return profile
}
