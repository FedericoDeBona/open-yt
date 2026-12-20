import { Innertube, YT, YTNodes } from 'youtubei.js'
import { videoId, youtubeThumb } from './media.js'
import { isShort } from './shorts.js'
import { AppError } from './state.js'

// No account, shared client, search cache or server-side continuation map.
// The browser keeps the continuation only while the private dialog is open.
export async function privateSearch({ query, cursor, date = 'all', duration = 'all' } = {}) {
  const text = typeof query === 'string' && query.trim()
  if (!text || text.length > 200 || (cursor !== undefined &&
      (typeof cursor !== 'string' || !cursor || cursor.length > 8192)) ||
      !['all', 'today', 'week', 'month', 'year'].includes(date) ||
      !['all', 'under_three_mins', 'three_to_twenty_mins', 'over_twenty_mins'].includes(duration)) {
    throw new AppError(400, 'Ricerca non valida.')
  }
  const id = videoId(text)
  if (id) return { items: [{ id, title: 'Video YouTube', author: id }] }
  if (/^https?:\/\//i.test(text)) throw new AppError(400, 'Inserisci il link di un video YouTube.')
  try {
    const client = await Innertube.create({
      lang: 'it', location: 'IT', retrieve_player: false, generate_session_locally: true, retrieve_innertube_config: false,
      fetch(input, init = {}) {
        const headers = new Headers(init.headers ?? input.headers)
        const target = new URL(input.url || input)
        if (target.origin !== 'https://www.youtube.com' || headers.has('authorization') || headers.get('cookie')) {
          throw new Error('Richiesta non consentita')
        }
        headers.delete('cookie')
        return fetch(input, { ...init, headers, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000) })
      }
    })
    const page = cursor
      ? new YT.Search(client.actions, await client.actions.execute('/search', { continuation: cursor, parse: true }), true)
      : await client.search(text, { type: 'video', upload_date: date, duration })
    const next = page.memo.getType(YTNodes.ContinuationItem)[0]?.endpoint?.payload?.token
    const items = page.videos.flatMap(video => {
      const title = video.title?.toString() || 'Video YouTube'
      if (!video.id || videoId(video.id) !== video.id || isShort(video, title)) return []
      return [{ id: video.id, title, author: video.author?.name || '', duration: video.duration?.seconds }]
    })
    return { items, next }
  } catch {
    throw new AppError(502, 'Ricerca in incognito non disponibile. Riprova tra poco.')
  }
}

// Keep IDs out of request URLs in the browser and the reverse proxy. Only
// fetch the fixed public image host, without browser cookies or redirects.
export async function privateThumbnail(id) {
  if (!id || videoId(id) !== id) throw new AppError(400, 'Video non valido.')
  const response = await fetch(youtubeThumb(id), {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(7000)
  })
  if (!response.ok || response.headers.get('content-type') !== 'image/jpeg' ||
      Number(response.headers.get('content-length')) > 524288) {
    await response.body?.cancel()
    throw new AppError(404, 'Miniatura non disponibile.')
  }
  return Buffer.from(await response.arrayBuffer())
}
