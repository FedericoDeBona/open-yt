import { musicIdentity } from '../public/music.js'
import { musicRadio, replays, song } from './discovery.js'

const watched = item => item.watchedPercent > 0 || item.resumeSeconds > 0
const artist = item => musicIdentity(item).name
const recording = item => musicIdentity(item).key

// Complement listening-based radios with one artist mix and one less familiar
// genre. Read both alongside the usual stations, without using the charts.
export function explorationMixes(shelves, sources, round) {
  const mixes = shelves.filter(row => !replays(row) && !/classifiche|charts/i.test(row.title))
    .flatMap(row => row.items).filter(item => item.kind === 'playlist' && item.seed)
  const familiar = new Set(sources.map(artist))
  function rotate(group) {
    return group.length ? group[round % group.length] : null
  }
  const artists = mixes.filter(item => item.id.startsWith('RDE'))
  const others = artists.filter(item => !familiar.has(item.title.toLowerCase()))
  const genres = mixes.filter(item => item.id.startsWith('RDG'))
  const unexplored = genres.filter(item => !sources.some(source =>
    source.id === item.seed || item.author?.toLowerCase().includes(artist(source))))
  // Sample the lower-ranked genres rather than always taking YouTube's
  // leading genre, which often mirrors the first artist radio exactly.
  const range = unexplored.length ? unexplored : genres
  return [rotate(others.length ? others : artists), rotate(range.slice(Math.floor(range.length / 2)).reverse())]
}

// Return only playable song radios. A shortcut can reopen the underlying
// YouTube radio, while opening the card plays the exact selection shown.
export async function discoveryRadios({ shelves, history, sources, stations, extra, previous, round }, load) {
  const [artists, genre] = extra
  const nearby = [...stations, artists]
  const pools = [...nearby, genre]
  const seen = [...history, ...sources, ...shelves.flatMap(row =>
    row.items.filter(item => replays(row) || watched(item))), ...pools.flat().filter(watched)]
    .filter(item => item.kind === 'video')
  const known = new Set(seen.map(artist))
  const ids = new Set(seen.map(item => item.id))
  const songs = new Set(seen.map(recording))
  const fresh = item => song(item) && !watched(item) && !ids.has(item.id) && !songs.has(recording(item))
  const support = new Map()
  for (const pool of nearby) {
    for (const name of new Set(pool.filter(song).map(artist))) support.set(name, (support.get(name) || 0) + 1)
  }

  // The first slot favours artists endorsed by several radios. The second
  // prefers artists outside those radios, then the least shared ones.
  // If a radio is missing, a playable Music recommendation can still start
  // one. Never take discovery seeds from the generic watch page or charts.
  const fallback = shelves.filter(row => !replays(row) && !/classifiche|charts/i.test(row.title))
    .flatMap(row => row.items).filter(item => item.radio && fresh(item))
  const used = new Set()
  const reserved = new Set()
  const pending = [false, true].map(async wide => {
    function ranked(rows) {
      return rows.flatMap(pool => pool.map((item, rank) => ({ item, rank })))
        .filter(row => fresh(row.item))
        .map(({ item, rank }) => {
          const name = artist(item)
          const index = previous.indexOf(name)
          return {
            item, familiar: known.has(name), recent: index < 0 ? 0 : previous.length - index,
            support: support.get(name) || 0,
            rank: Math.floor(rank / 5) * 5 + (rank + round) % 5
          }
        })
        .sort((a, b) => a.familiar - b.familiar || a.recent - b.recent ||
          (wide ? a.support - b.support : b.support - a.support) || a.rank - b.rank)
        .map(row => row.item)
    }
    const options = wide
      ? [...ranked([genre]), ...ranked([fallback]), ...ranked(nearby)]
      : [...ranked(nearby), ...ranked([fallback]), ...ranked([genre])]
    for (let attempt = 0; attempt < 2; attempt++) {
      const seed = options.find(item => !used.has(artist(item)) && !reserved.has(recording(item)))
      if (!seed) break
      used.add(artist(seed))
      reserved.add(recording(seed))
      const tracks = await load(seed.id).catch(() => [])
      const selection = [seed]
      const names = new Map([[artist(seed), 1]])
      const included = new Set()
      for (const track of tracks) {
        if (!fresh(track)) continue
        const { name, key } = musicIdentity(track)
        const count = names.get(name) || 0
        if (reserved.has(key) || included.has(key) || count >= 2 || (wide && known.has(name))) continue
        names.set(name, count + 1)
        included.add(key)
        selection.push(track)
      }
      if (selection.length < 3) continue
      for (const key of included) reserved.add(key)
      return { ...musicRadio(seed), discovery: wide ? 'explore' : 'similar', selection }
    }
  })
  return (await Promise.all(pending)).filter(Boolean)
}
