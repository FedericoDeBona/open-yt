import { musicArtists, musicIdentity } from '../public/music.js'
import { musicRadio, replays, song } from './discovery.js'

const watched = item => item.watchedPercent > 0 || item.resumeSeconds > 0
const names = pool => new Set(pool.flatMap(musicArtists))
const matches = (set, track) => musicArtists(track).some(name => set.has(name))

// A Music queue must actually start with the requested recording. An
// unrelated default queue, genre shelf or seasonal chart is never a seed.
async function radio(seed, load) {
  const tracks = await load(seed.id).catch(() => [])
  return tracks[0]?.id === seed.id ? tracks.filter(song) : []
}

export async function discoveryRadios({ shelves, history, liked, sources, stations, previous, round }, load, viewCounts) {
  if (!sources.length) return []
  // The account stations lean heavily on repeats. Use them as exclusions
  // and ask Music for independent song radios around the same listens.
  const direct = (await Promise.all(sources.slice(0, 3).map(seed => radio(seed, load)))).filter(pool => pool.length)
  if (!direct.length) return []
  const familiar = [...history, ...liked, ...sources, ...stations.flat(), ...direct.map(pool => pool[0])]
  for (const row of shelves) {
    for (const item of row.items) {
      if (item.kind === 'video' && (replays(row) || watched(item))) familiar.push(item)
      if (item.id.startsWith('RDE')) familiar.push({ author: item.title })
    }
  }

  // A second hop is allowed only through an artist on a direct radio.
  // Prefer a neighbour also suggested by the signed-in station.
  const anchors = names([...sources, ...direct.map(pool => pool[0])])
  const personal = names(stations.flat())
  const neighbours = []
  const candidates = direct.flat().filter(item => !matches(anchors, item))
  candidates.sort((a, b) => Number(matches(personal, b)) - Number(matches(personal, a)))
  for (const item of candidates) {
    if (matches(names(neighbours), item)) continue
    neighbours.push(item)
    if (neighbours.length === 2) break
  }
  const adjacent = await Promise.all(neighbours.map(seed => radio(seed, load)))
  const linked = names(direct.flat())
  const related = adjacent.filter(pool => [...names(pool.slice(1))].filter(name => linked.has(name)).length >= 3)
  const pools = [...direct, ...related]
  familiar.push(...pools.flat().filter(watched))
  const known = names(familiar)
  const ids = new Set(familiar.map(item => item.id))
  const songs = new Set(familiar.map(item => musicIdentity(item).key))
  const support = pools.map(names)
  const primary = support.slice(0, direct.length)
  const choices = new Map()
  pools.forEach((pool, index) => pool.forEach((track, rank) => {
    const { key } = musicIdentity(track)
    if (ids.has(track.id) || songs.has(key) || matches(known, track) || choices.has(key)) return
    const primaryVotes = primary.filter(set => matches(set, track)).length
    // With several seeds, don't promote isolated results from a radio's tail
    // just because they have fewer views.
    if (direct.length > 1 && index < direct.length && primaryVotes === 1 && rank >= 12) return
    const votes = support.filter(set => matches(set, track)).length
    // Require a direct link or agreement between both neighbouring radios.
    if (index >= direct.length && votes < 2) return
    choices.set(key, {
      track, votes, primaryVotes, popularity: 1, direct: index < direct.length,
      recent: matches(previous, track),
      rank: Math.floor(rank / 6) * 6 + (rank + round) % 6
    })
  }))

  // Allocate both lists together so that even a small pool is shared.
  const options = [...choices.values()]
  if (viewCounts && options.length) {
    // Limit to one Data API batch. Prefer lesser-known tracks within the
    // relevant pool, using popularity only as a proxy for familiarity.
    const sample = options.toSorted((a, b) => a.recent - b.recent || a.rank - b.rank).slice(0, 50)
    const views = await viewCounts(sample.map(row => row.track.id)).catch(() => new Map())
    for (const row of options) {
      const count = views.get(row.track.id)
      row.popularity = count < 100_000 ? 0 : count >= 1_000_000 ? 2 : 1
    }
  }
  const close = options.filter(row => row.direct)
    .sort((a, b) => a.recent - b.recent || b.primaryVotes - a.primaryVotes ||
      a.popularity - b.popularity || b.votes - a.votes || a.rank - b.rank)
  const explore = options
    .sort((a, b) => a.recent - b.recent || a.direct - b.direct || a.votes - b.votes || a.popularity - b.popularity || a.rank - b.rank)
  const selections = [[], []]
  const split = close.length >= 6 || explore.length >= 6
  const lists = split ? [close, explore] : [close]
  const used = new Set()
  for (let i = 0; i < 10; i++) {
    for (const [slot, rows] of lists.entries()) {
      const pick = rows.find(row => !matches(used, row.track))
      if (!pick) continue
      selections[slot].push(pick.track)
      for (const name of musicArtists(pick.track)) used.add(name)
    }
  }
  return selections.flatMap((selection, index) => selection.length < 3 ? [] : [{
    ...musicRadio(selection[0]), discovery: index ? 'explore' : 'similar', selection
  }])
}
