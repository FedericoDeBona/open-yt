import { musicArtists, musicIdentity } from '../public/music.js'
import { listened, replays, song, musicRadio } from './discovery.js'

const watched = item => item.watchedPercent > 0 || item.resumeSeconds > 0

export async function songRadio(seed, load) {
  const items = await load(seed.id).catch(() => [])
  return items[0]?.id === seed.id && song(items[0]) ? items.filter(song) : []
}

// A station is evidence of affinity, never proof that every song in it
// has been played. Count distinct starting artists, not versions of a radio.
export function musicCandidates({ shelves, history, liked, replay, sources, stations, radios, videos = [] }) {
  const repeats = shelves.filter(replays).flatMap(row => row.items).filter(song)
  const known = new Set([...liked, ...replay, ...sources, ...radios.map(pool => pool[0]).filter(Boolean),
    ...history.filter(item => item.isMusic && listened(item)),
    ...repeats.filter(item => !watched(item) || listened(item))].flatMap(musicArtists))
  const seen = [...history, ...liked, ...replay, ...sources, ...repeats,
    ...shelves.flatMap(row => row.items).filter(watched), ...stations.flat().filter(watched), ...radios.flat().filter(watched)]
  const ids = new Set(seen.map(item => item.id))
  const recordings = new Set(seen.filter(song).map(item => musicIdentity(item).key))
  const byArtist = new Map()
  const choices = new Map()
  for (const [index, seed] of sources.entries()) {
    const origin = musicArtists(seed)[0]
    if (!origin) continue
    const label = musicRadio(seed).title
    for (const pool of [stations[index], radios[index]]) {
      for (const [rank, track] of pool.slice(0, 20).entries()) {
        if (!song(track) || ids.has(track.id)) continue
        const { key } = musicIdentity(track)
        const credits = musicArtists(track)
        const artist = credits[0]
        if (!artist || recordings.has(key)) continue
        if (!byArtist.has(artist)) byArtist.set(artist, new Map())
        const support = byArtist.get(artist)
        if (!support.has(origin) || rank < support.get(origin).rank) {
          support.set(origin, { rank, label })
        }
        let row = choices.get(key)
        if (!row) {
          row = { track, support, origins: new Set(), familiar: credits.some(name => known.has(name)), rank }
          choices.set(key, row)
        }
        row.origins.add(origin)
        row.rank = Math.min(row.rank, rank)
      }
    }
  }

  const picks = []
  for (const { track, support, origins, familiar, rank } of choices.values()) {
    const links = [...support.values()].sort((a, b) => a.rank - b.rank)
    // Corroboration in the first results matters more than a weak tail match.
    const strong = links.filter(link => link.rank < 12)
    if (!familiar && (strong.length === 0 || (strong.length === 1 && rank >= 8))) continue
    if (rank >= 12 && origins.size === 1) continue
    const labels = (strong.length ? strong : links).slice(0, 2).map(link => link.label)
    const reason = 'Radio di ' + labels.join(' e ')
    const score = 20 - rank + 6 * Math.max(0, Math.min(3, strong.length - 1)) + 4 * (origins.size - 1)
    picks.push({ ...track, score, familiar, reason })
  }
  // The account's music videos can fill a short selection without creating
  // a second shelf or bringing back a previously played recording.
  for (const track of videos) {
    if (!song(track) || watched(track) || ids.has(track.id)) continue
    const { key } = musicIdentity(track)
    if (choices.has(key) || recordings.has(key)) continue
    recordings.add(key)
    picks.push({ ...track, score: 0, familiar: musicArtists(track).some(name => known.has(name)),
      reason: 'Consigliato da YouTube Music' })
  }
  return picks.sort((a, b) => b.score - a.score)
}
