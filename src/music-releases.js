import { songLabel } from '../public/music.js'
import { youtubeData } from './youtube-library.js'

function releaseDates(details) {
  const dates = new Map()
  for (const { id, snippet } of details) {
    if (snippet?.categoryId !== '10') continue
    const date = snippet.description?.match(/^Released on: (\d{4}-\d{2}-\d{2})\s*$/m)?.[1]
    if (date && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)) dates.set(id, date)
  }
  return dates
}

const formats = new Map([
  ['album', 'Album'], ['singolo', 'Singolo'], ['single', 'Singolo'], ['ep', 'EP'],
  ['compilation', 'Compilation'], ['raccolta', 'Raccolta'], ['mixtape', 'Mixtape']
])

function normalized(value) {
  return value.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '')
}

// A video often lacks a release link. Only use an audio edition with the
// same artist, title and version. Keep live, cover and remix qualifiers.
function recording(track, options) {
  const songs = options.filter(item => item.item_type === 'song' && item.album?.id && item.id)
  const exact = songs.find(item => item.id === track.id)
  if (exact) return exact
  const name = normalized(track.author)
  const song = normalized(track.title)
  if (!name || !song) return
  return songs.find(item => {
    if (item.duration?.seconds && track.duration && Math.abs(item.duration.seconds - track.duration) > 20) return false
    const artists = item.artists?.map(artist => normalized(artist.name))
    return (artists?.[0] === name || artists?.join('') === name) && normalized(item.title.toString()) === song
  })
}

async function edition(music, id) {
  const queue = await music.getUpNext(id, false)
  const first = queue.contents[0]
  const versions = [first?.primary || first, ...(first?.counterpart || [])].filter(Boolean)
  const source = versions.find(item => item.video_id === id)
  if (!source) return {}
  let entry = source.album?.id ? source : versions.find(item => item.album?.id)
  if (!entry) {
    const label = songLabel({ title: source.title.toString(), author: source.artists?.[0]?.name || source.author })
    const result = await music.search(label.author + ' ' + label.title, { type: 'song' })
    entry = recording({ id, ...label, duration: source.duration?.seconds }, result.contents.flatMap(row => row.contents || []))
  }
  if (!entry) return {}
  const audio = entry.video_id || entry.id
  const album = await music.getAlbum(entry.album.id).catch(() => null)
  const subtitle = album?.header?.subtitle?.toString() || ''
  const type = subtitle.split(/\s*[•·]\s*/)[0].trim().toLowerCase()
  const year = subtitle.match(/\b(\d{4})\b/)?.[1] || entry.album.year
  return {
    audio, format: formats.get(type),
    year: /^\d{4}$/.test(year) ? year : undefined
  }
}

// Only the browser knows which suggestions survived local listening filters.
// Fetch those cards separately so the Music page and playback never wait.
export function createReleaseLookup(load = youtubeData) {
  let current
  return async (ids, music, account) => {
    if (!current || current.version !== account.version) current = { version: account.version, cache: new Map() }
    const { cache } = current
    const missing = ids.filter(id => !(cache.get(id)?.expires > Date.now()))
    if (missing.length) {
      const entries = new Map()
      for (let i = 0; i < missing.length; i += 4) {
        await Promise.all(missing.slice(i, i + 4).map(async id => {
          entries.set(id, await edition(music, id).catch(() => ({})))
        }))
      }
      const videos = new Set(missing)
      for (const { audio } of entries.values()) if (audio) videos.add(audio)
      const details = await load(account, 'videos', {
        part: 'snippet', id: [...videos].join(','), fields: 'items(id,snippet(description,categoryId,publishedAt))'
      }).catch(() => null)
      const snippets = details?.items || []
      const dates = releaseDates(snippets)
      // A video-only publication is labeled separately, never as the song's release.
      const published = new Map(snippets.map(item => [item.id, item.snippet?.publishedAt?.slice(0, 10)]))
      for (const [id, { audio, format, year }] of entries) {
        const date = dates.get(audio) || dates.get(id) || year
        const videoDate = !date && !format ? published.get(id) : undefined
        const ttl = date?.length === 10 && format ? 86_400_000 : 300_000
        cache.delete(id)
        cache.set(id, { expires: Date.now() + ttl, data: { id, format, date, videoDate } })
        if (cache.size > 500) cache.delete(cache.keys().next().value)
      }
    }
    return ids.map(id => cache.get(id)?.data || { id })
  }
}
