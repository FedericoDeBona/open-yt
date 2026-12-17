import { musicArtists, musicIdentity } from '../public/music.js'

const releases = /^(?:nuove uscite|novità|new releases)(?: per te| for you)?$/i
const community = /^(?:dalla community|playlist della community|from the community|community playlists)$/i

// These two shelves usually arrive several pages after the stations. Never
// expose the continuation of the unfiltered feed to the browser.
export async function musicCatalog(first, client, moreItems) {
  const shelves = [...first.shelves]
  let page = first
  const find = pattern => shelves.find(row => pattern.test(row.title.trim()))
  for (let i = 0; i < 5 && page.more && !(find(releases) && find(community)); i++) {
    page = await page.more(client).catch(() => null)
    if (!page) break
    shelves.push(...page.shelves)
  }
  async function expand(row) {
    const items = [...(row?.items || [])]
    let cursor = row?.cursor
    for (let i = 0; i < 2 && cursor; i++) {
      const rail = await moreItems(cursor).catch(() => null)
      if (!rail) break
      items.push(...rail.items)
      cursor = rail.cursor
    }
    return items
  }
  return Promise.all([expand(find(releases)), expand(find(community))])
}

export const releaseWindow = 90 * 86400000

function releaseDates(details, now) {
  const dates = new Map()
  for (const { id, snippet } of details) {
    if (snippet?.categoryId !== '10') continue
    const date = snippet.description?.match(/^Released on: (\d{4}-\d{2}-\d{2})\s*$/m)?.[1]
    const age = now - Date.parse(date)
    if (age >= 0 && age < releaseWindow && new Date(date).toISOString().startsWith(date)) dates.set(id, date)
  }
  return dates
}

// Public playlists don't expose their curator's private history. Measure
// affinity from distinct artists and the share of matching tracks instead.
function communityPicks(playlists, profile) {
  const picks = []
  for (const item of playlists) {
    if (item.kind !== 'playlist' || !item.id.startsWith('PL') || !item.author?.trim() || /^YouTube(?: Music)?$/i.test(item.author)) continue
    const tracks = [...new Map(item.tracks.map(track => [track.id, track])).values()].slice(0, 50)
    const matches = new Set()
    const artists = new Set()
    let count = 0
    for (const track of tracks) {
      const [name] = musicArtists(track)
      if (!name) continue
      artists.add(name)
      if (!profile.has(name)) continue
      matches.add(profile.get(name))
      count++
    }
    const share = count / tracks.length
    if (tracks.length < 5 || artists.size < 3 || matches.size < 2 || share < 0.2) continue
    const card = { ...item, tracks: item.tracks.slice(0, 100) }
    picks.push({ card: { ...card, matches: [...matches].slice(0, 3) },
      score: matches.size + 5 * share, ids: new Set(tracks.map(track => track.id)) })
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

export function musicShelvesForYou({ albums = [], tracks = [], details = [], playlists, sources, stations, related = [] }, now = Date.now()) {
  const profile = new Map()
  for (const item of [...sources, ...stations.flat(), ...related]) {
    const name = musicIdentity(item).name
    const label = item.author?.toLowerCase().startsWith(name) ? item.author.replace(/(?:\s*-\s*topic|vevo)$/i, '') : name
    for (const key of musicArtists(item)) profile.set(key, label)
  }
  const dates = releaseDates(details, now)
  const releases = []
  for (const album of albums) {
    if (!musicArtists({ author: album.author }).some(key => profile.has(key))) continue
    const released = album.tracks.map(track => dates.get(track.id)).filter(Boolean).sort().at(-1)
    if (!released) continue
    const count = album.tracks.length
    releases.push({ ...album, released, format: count === 1 ? 'Singolo' : 'Album • ' + count + ' brani',
      tracks: album.tracks.map(track => ({ ...track, author: track.author || album.author, thumbnail: album.thumbnail })) })
  }
  if (!releases.length) {
    for (const track of tracks) {
      if (dates.has(track.id) && musicArtists(track).some(key => profile.has(key))) {
        releases.push({ ...track, released: dates.get(track.id) })
      }
    }
  }
  const seen = new Set()
  const latest = releases.sort((a, b) => b.released.localeCompare(a.released)).filter(item => {
    const name = item.kind === 'playlist' ? item.author.toLowerCase() : musicIdentity(item).name
    if (seen.has(name)) return false
    seen.add(name)
    return true
  }).slice(0, 12)
  return [{ title: 'Novità', items: latest }, { title: 'Playlist della community', items: communityPicks(playlists, profile) }]
}
