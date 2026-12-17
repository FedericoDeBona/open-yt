import { musicIdentity } from '../public/music.js'
import { song } from './discovery.js'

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

// An older recording uploaded today is not a new release. Only use explicit
// distributor dates for the fallback when the native release shelf is absent.
export function datedTracks(tracks, details, now = Date.now()) {
  const dates = new Map()
  for (const { id, snippet } of details) {
    if (snippet?.categoryId !== '10') continue
    const date = snippet.description?.match(/^Released on: (\d{4}-\d{2}-\d{2})\s*$/m)?.[1]
    const age = now - Date.parse(date)
    if (age >= 0 && age < 45 * 86400000) dates.set(id, date)
  }
  return tracks.filter(track => dates.has(track.id)).sort((a, b) => dates.get(b.id).localeCompare(dates.get(a.id)))
}

export function musicShelvesForYou({ albums, playlists, sources, stations, highlights }) {
  const known = new Set(sources.map(item => musicIdentity(item).name))
  const nearby = new Set(stations.flat().filter(song).map(item => musicIdentity(item).name))
  const artist = item => item.kind === 'video' ? musicIdentity(item).name : item.author.toLowerCase().trim()
  const rank = item => known.has(artist(item)) ? 0 : nearby.has(artist(item)) ? 1 : 2
  const seen = new Set(highlights.map(item => item.id))
  const artists = new Set()
  const latest = albums.filter(item => item.author && (item.id.startsWith('OLAK') || song(item)))
    .sort((a, b) => rank(a) - rank(b)).filter(item => {
      const name = artist(item)
      if (seen.has(item.id) || artists.has(name)) return false
      seen.add(item.id)
      artists.add(name)
      return true
    }).slice(0, 12)
  const creators = new Set()
  const lists = playlists.filter(item => {
    if (item.kind !== 'playlist' || !item.id.startsWith('PL') || !item.author || /^YouTube(?: Music)?$/i.test(item.author)) return false
    const curator = item.author.trim().toLowerCase()
    if (seen.has(item.id) || creators.has(curator)) return false
    creators.add(curator)
    seen.add(item.id)
    return true
  }).slice(0, 12)
  return [{ title: 'Novità', items: latest }, { title: 'Playlist della community', items: lists }]
}
