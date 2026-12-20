import { Innertube, YT, YTNodes } from 'youtubei.js'
import { relayPrivateMedia, videoId, youtubeThumb } from './media.js'
import { isShort } from './shorts.js'
import { AppError, secret } from './state.js'
import { privateStreams } from './account.js'
import { currentAccount } from './google.js'
import { codecProfile } from './formats.js'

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
    throw new AppError(502, 'Ricerca privata non disponibile. Riprova tra poco.')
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

// These tokens cannot be used with /media/watched. Remove them on stop and
// bound their lifetime even if a tab disappears without sending a close event.
export function privatePlayback(app, allow) {
  const tickets = new Map()
  const challenges = new Map()
  function release(token) {
    clearTimeout(tickets.get(token)?.timer)
    tickets.delete(token)
  }
  function ticketFor(req) {
    const ticket = tickets.get(req.params.token)
    if (!ticket || ticket.session !== req.sessionId || ticket.version !== currentAccount()?.version) {
      throw new AppError(404, 'Riproduzione privata scaduta. Riapri il video.')
    }
    return ticket
  }

  const root = '/api/incognito/play'
  app.post(root, async (req, res) => {
    allow('private-play', req.sessionId, 30, 60000)
    const { id, height, codecs } = req.body || {}
    if (!id || id !== videoId(id) || ![360, 480, 720, 1080].includes(height)) {
      throw new AppError(400, 'Richiesta di riproduzione non valida.')
    }
    const profile = { audio: codecProfile('audio', codecs?.audio), visual: codecProfile('visual', codecs?.visual) }
    const { approval } = req.body
    if (approval !== undefined) {
      const offer = challenges.get(approval)
      if (!offer || offer.id !== id || offer.session !== req.sessionId ||
          offer.version !== currentAccount()?.version || offer.expires <= Date.now()) {
        throw new AppError(403, 'Conferma scaduta. Riapri il video.')
      }
      challenges.delete(approval)
    }
    const result = await privateStreams(id, height, profile, approval !== undefined).catch(error => {
      if (error instanceof AppError) throw error
      throw new AppError(502, 'Impossibile aprire il video. Riprova tra poco.')
    })
    if (res.destroyed) return
    const { tracks, title, version, reason, author, duration, details, fps, qualities } = result
    if (reason) {
      if (challenges.size >= 64) challenges.delete(challenges.keys().next().value)
      const challenge = secret()
      challenges.set(challenge, { id, session: req.sessionId, version, expires: Date.now() + 120000 })
      setTimeout(() => challenges.delete(challenge), 120000).unref()
      return res.json({ challenge, reason })
    }
    const token = secret()
    if (tickets.size >= 64) release(tickets.keys().next().value)
    const timer = setTimeout(() => release(token), 6 * 3600000).unref()
    tickets.set(token, { session: req.sessionId, version, tracks, timer })
    res.json({ token, title, author, duration, details, fps, qualities, authenticated: approval !== undefined, split: Boolean(tracks.audio) })
  })
  app.delete(root + '/:token', (req, res) => {
    ticketFor(req)
    release(req.params.token)
    res.status(204).end()
  })
  const path = root + '/:token/:mode'
  app.get([path, path + '/index.m3u8', path + '/:segment.m4s'], (req, res) => {
    const { tracks } = ticketFor(req)
    const { mode } = req.params
    if (!Object.hasOwn(tracks, mode)) throw new AppError(404, 'Traccia non disponibile.')
    return relayPrivateMedia(req, res, mode.startsWith('visual-') ? 'visual' : mode, tracks[mode], req.path.endsWith('/index.m3u8'))
  })
}
