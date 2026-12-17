import { musicArtists } from '../public/music.js'
import { musicItem } from './feeds.js'
import { musicShelvesForYou, releaseWindow } from './music-shelves.js'
import { youtubeData } from './youtube-library.js'

// A missing artist or a private playlist must not take down the other cards.
async function collect(items, load) {
  const results = []
  const deadline = Date.now() + 5000
  for (let i = 0; i < items.length && Date.now() < deadline; i += 5) {
    const group = await Promise.all(items.slice(i, i + 5).map(item => load(item).catch(() => [])))
    results.push(...group.flat())
  }
  return results
}

async function discography(music, artist) {
  const page = await music.getArtist(artist.id)
  const year = new Date(Date.now() - releaseWindow).getUTCFullYear()
  // First album and first single/EP on the artist's official Music page.
  return page.sections.map(section => section.contents?.[0])
    .filter(entry => entry?.id?.startsWith('MPRE') && Number(entry.year) >= year)
    .slice(0, 2).flatMap(entry => {
      const id = entry.menu?.items.map(item => item.endpoint?.payload?.playlistId).find(id => id?.startsWith('OLAK'))
      if (!id) return []
      return [{ ...musicItem(entry), kind: 'playlist', id, author: artist.name, title: entry.title.toString() }]
    })
}

async function readPlaylist(music, item) {
  const list = await music.getPlaylist(item.id)
  const tracks = list.items.map(node => {
    const track = musicItem(node)
    if (!track || track.kind !== 'video') return null
    if (!track.author) track.author = node.authors?.[0]?.name || ''
    return track
  }).filter(Boolean)
  if (!tracks.length) return []
  return [{ ...item, tracks, thumbnail: item.thumbnail || tracks[0].thumbnail }]
}

async function communityLists(music, artists, native) {
  const queries = artists.slice(1, 3).map(other => artists[0].name + ' ' + other.name)
  const searches = await collect(queries, async query => {
    const results = await music.search(query, { type: 'playlist' })
    return [results.contents.flatMap(row => row.contents || [])
      .filter(node => node.item_type === 'playlist').map(musicItem).filter(item => item?.id.startsWith('PL'))]
  })
  // Alternate search results so a single pair of bands can't fill the row.
  const candidates = new Map()
  for (let i = 0; i < 6; i++) {
    for (const list of searches) if (list[i]) candidates.set(list[i].id, list[i])
  }
  for (const item of native.slice(0, 3)) if (item.id.startsWith('PL')) candidates.set(item.id, item)
  return collect([...candidates.values()], item => readPlaylist(music, item))
}

async function newReleases(music, account, artists, native, tracks) {
  const fresh = await collect(artists.slice(0, 22), artist => discography(music, artist))
  const ids = new Set(artists.flatMap(artist => musicArtists({ author: artist.name })))
  const matched = native.filter(item => item.id.startsWith('OLAK') &&
    musicArtists({ author: item.author }).some(name => ids.has(name)))
  const unique = new Map([...matched, ...fresh].map(item => [item.id, item]))
  const albums = await collect([...unique.values()].slice(0, 24), item => readPlaylist(music, item))
  // Singles released before the album can appear at the beginning. Sample
  // several tracks, including the last one, in one YouTube Data API batch.
  const videos = new Set()
  for (const album of albums) {
    const songs = album.tracks
    for (const song of [songs.at(-1), songs[Math.floor(songs.length / 2)]]) videos.add(song.id)
  }
  for (const song of tracks) if (videos.size < 50) videos.add(song.id)
  if (!videos.size) return {}
  const data = await youtubeData(account, 'videos', {
    part: 'snippet', id: [...videos].join(','), fields: 'items(id,snippet(description,categoryId))'
  })
  return { albums, tracks, details: data.items }
}

export function createMusicCatalog() {
  let cache
  return async ({ account, sources, stations, queues, native, tracks, client }) => {
    const key = sources.map(item => musicArtists(item).join(',')).sort().join('|')
    if (cache?.version === account.version && cache.key === key && cache.expires > Date.now()) return cache.request
    const entry = { version: account.version, key, expires: Date.now() + 30 * 60_000 }
    cache = entry
    entry.request = (async () => {
      const artists = new Map()
      for (let i = 0; i < 36; i++) {
        for (const queue of queues) {
          const artist = queue[i]?.artists?.[0]
          if (artist?.channel_id && artist.name && !artists.has(artist.channel_id)) {
            artists.set(artist.channel_id, { id: artist.channel_id, name: artist.name })
          }
        }
      }
      const profile = [...artists.values()]
      const [albums, community] = await native
      const [releases, playlists] = await Promise.all([
        newReleases(client?.music, account, profile, albums, tracks).catch(() => ({})),
        communityLists(client?.music, profile, community).catch(() => [])
      ])
      const shelves = musicShelvesForYou({ ...releases, playlists, sources, stations,
        related: profile.map(artist => ({ author: artist.name })) })
      if (shelves.some(row => !row.items.length)) entry.expires = Date.now() + 120_000
      return shelves
    })().catch(() => {
      if (cache === entry) cache = null
      return musicShelvesForYou({ sources: [], stations: [], playlists: [] })
    })
    return entry.request
  }
}
