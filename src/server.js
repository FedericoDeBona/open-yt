import { languageTag } from '../public/language.js'
import { libraryRoutes } from './library-routes.js'
import express from 'express'
import { origin, port, settings } from './config.js'
import { createShortcuts } from './shortcuts.js'
import { createHandoff } from './handoff.js'
import { downloadCover } from './download-cover.js'
import { briefingRoutes } from './briefing.js'
import { createReader } from './reading.js'
import { transcriptCache } from './transcript-cache.js'
import { transcriptFallback } from './transcript-providers.js'
import { codecProfile, validAudioTrack } from './formats.js'
import { fileURLToPath } from 'node:url'
import { readdir, readFile } from 'node:fs/promises'
import { createHash, timingSafeEqual } from 'node:crypto'
import { AppError, createSession, getSession, sessionLifetime, signOut } from './state.js'
import { beginLogin, completeLogin, currentAccount, loginLifetime } from './google.js'
import { relayMedia, resolveStream, searchMedia, videoId, youtubeThumb } from './media.js'
import {
  withAccount, invalidateFeeds, subtitles, activeMediaAccount, channelPage, videoChannels, connectionState, editPlaylist, videoLike, commentLike, commentTranslation, markWatched, notInterested,
  feedCollection, history, musicReleases, personalFeed, playlist, playlistCover, playlists,
  reportHistory, reportPosition, relatedVideos, searchSuggestions, searchYouTube, videoComments, videoDetails
} from './account.js'

export const app = express()
const secure = origin.startsWith('https:')
const cookieName = name => (secure ? '__Host-oyt-' : 'oyt-') + name
const mediaTickets = new Map()
const attemptLimits = new Map()
const domain = new URL(origin)

app.disable('x-powered-by')
app.set('trust proxy', 'loopback')
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; frame-src 'none'; img-src 'self' https://i.ytimg.com https://i9.ytimg.com/s_p/ https://yt3.googleusercontent.com https://yt3.ggpht.com https://lh3.googleusercontent.com https://music.youtube.com/image/; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  })
  if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) res.set('Cache-Control', 'no-store')
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') && req.get('origin') !== domain.origin) {
    return next(new AppError(403, 'Origine della richiesta non valida.'))
  }
  next()
})
app.use('/api/handoff', express.json({ limit: '384kb' }))
app.use(express.json({ limit: '112kb' }))

function browserCookie(req, name) {
  const prefix = cookieName(name) + '='
  return req.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length)
}

function writeCookie(res, name, value, maxAge) {
  res.cookie(cookieName(name), value, { httpOnly: true, secure, sameSite: name === 'login' ? 'lax' : 'strict', path: '/', maxAge })
}

function allow(kind, key, limit, windowMs) {
  const now = Date.now()
  if (attemptLimits.size >= 512) {
    for (const [id, value] of attemptLimits) if (value.reset <= now) attemptLimits.delete(id)
    if (attemptLimits.size >= 512) throw new AppError(429, 'Riprova tra qualche minuto.')
  }
  const id = kind + ':' + key
  let value = attemptLimits.get(id)
  if (!value || value.reset <= now) {
    value = { count: 0, reset: now + windowMs }
    attemptLimits.set(id, value)
  }
  if (++value.count > limit) throw new AppError(429, 'Troppe richieste. Riprova tra poco.')
}

app.get('/healthz', (req, res) => res.json({ ok: true }))
// Version the entire public shell together, including transitive module
// imports. A static-only deployment also changes the worker's import.
const publicRoot = new URL('../public/', import.meta.url)
app.get('/offline-assets.js', async (req, res) => {
  const names = (await readdir(publicRoot)).filter(name =>
    name !== 'sw.js' && /^[a-z0-9-]+\.(js|css|woff2|webmanifest|png|svg|ico|html)$/.test(name)).sort()
  const hash = createHash('sha256')
  const files = await Promise.all(names.map(name => readFile(new URL(name, publicRoot))))
  names.forEach((name, i) => hash.update(name).update(files[i]))
  const assets = names.map(name => '/' + name)
  res.set('Cache-Control', 'no-cache').type('js').send(
    'export const assets = ' + JSON.stringify(assets) + '\nexport const revision = "' + hash.digest('hex') + '"\n')
})
app.get('/auth/google', (req, res) => {
  allow('login', req.ip, 15, 10 * 60_000)
  try {
    const { browser, url } = beginLogin(domain.origin + '/auth/google/callback', req.query.renew === '1', req.query.comments === '1')
    writeCookie(res, 'login', browser, loginLifetime)
    res.redirect(303, url)
  } catch (error) {
    if (error.status === 429) throw error
    res.redirect(303, '/?login=configuration')
  }
})

app.get('/auth/google/callback', async (req, res) => {
  writeCookie(res, 'login', '', 0)
  try {
    const account = await completeLogin(browserCookie(req, 'login'), req.query)
    writeCookie(res, 'session', createSession(account.sub), sessionLifetime)
    res.redirect(303, '/')
  } catch (error) {
    const reason = error instanceof AppError && ['expired', 'configuration', 'denied', 'consent'].includes(error.code)
      ? error.code : 'failed'
    res.redirect(303, '/?login=' + reason)
  }
})

function browserSession(req) {
  const token = browserCookie(req, 'session')
  return token && getSession(token, currentAccount()?.sub)
}

app.get('/api/session', (req, res) => {
  if (!browserSession(req)) return res.json({ authenticated: false })
  res.json({ authenticated: true, account: req.query.account === '1' ? connectionState() : undefined })
})

app.use('/api', (req, res, next) => {
  req.sessionId = browserSession(req)
  if (!req.sessionId) return next(new AppError(401, 'Accedi con Google per usare NanniTube.', 'login_required'))
  next()
})

const shortcuts = createShortcuts()
app.get('/api/quick', (req, res) => {
  allow('quick-read', req.sessionId, 120, 60_000)
  shortcuts.watch(currentAccount().sub, req.query.after, res, () => browserSession(req) === req.sessionId)
})
app.post('/api/quick', (req, res) => {
  allow('quick-write', req.sessionId, 90, 60_000)
  res.json(shortcuts.change(currentAccount().sub, req.body))
})

const handoff = createHandoff()
app.get('/api/handoff', (req, res) => {
  allow('handoff-read', req.sessionId, 120, 60_000)
  handoff.watch(currentAccount().sub, req.query, res, () => browserSession(req) === req.sessionId, req.sessionId)
})
app.post('/api/handoff', (req, res) => {
  allow('handoff-write', req.sessionId, 180, 60_000)
  res.json(handoff.publish(currentAccount().sub, req.sessionId, req.body))
})

app.post('/api/session/end', (req, res) => {
  signOut(req.sessionId)
  writeCookie(res, 'session', '', 0)
  res.status(204).end()
})
app.get('/api/account', (req, res) => res.json(connectionState()))

app.get('/api/search/suggestions', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  if (!query || query.length > 200 || /https?:\/\//i.test(query)) return res.json({ suggestions: [] })
  allow('suggestions', req.sessionId, 120, 60_000)
  res.json({ suggestions: await searchSuggestions(query).catch(() => []) })
})

app.get('/api/search', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  if (!query || query.length > 200) throw new AppError(400, 'Scrivi un titolo o incolla un link YouTube.')
  if (/\/shorts\//i.test(query)) return res.json({ items: [] })
  const id = videoId(query)
  if (id) {
    const item = { id, title: 'Link YouTube', thumbnail: youtubeThumb(id) }
    if (URL.parse(query)?.hostname === 'music.youtube.com') item.fromMusic = true
    return res.json({ items: [item], direct: true })
  }
  allow('search', req.sessionId, 35, 60_000)
  try {
    res.json(await searchYouTube(query, req.sessionId, req.query.cursor, req.query.type, req.query.date, req.query.duration))
  } catch (error) {
    if (error instanceof AppError || req.query.cursor || ['playlist', 'channel'].includes(req.query.type) || req.query.date || req.query.duration) throw error
    res.json({ items: await searchMedia(query) })
  }
})

function playerLanguage(value) {
  if (value === undefined) return
  const tag = languageTag(value)
  if (!tag) throw new AppError(400, 'Lingua non valida.')
  return tag
}

app.use('/api/videos/:id', (req, res, next) => {
  if (videoId(req.params.id) !== req.params.id) throw new AppError(400, 'Video non valido.')
  req.playerLanguage = playerLanguage(req.query.lang)
  allow('video-details', req.sessionId, 90, 60_000)
  next()
})
app.get('/api/videos/:id', async (req, res) => res.json(await videoDetails(req.params.id, req.playerLanguage)))
const transcripts = { cache: transcriptCache(), fallback: transcriptFallback({ apifyToken: settings().APIFY_TOKEN }) }
const checkChannels = briefingRoutes(app, allow, transcripts)
const readVideo = createReader(undefined, undefined, undefined, undefined, transcripts,
  report => console.info('In breve', JSON.stringify(report)))
app.post('/api/videos/:id/reading', async (req, res) => {
  allow('reading', req.sessionId, 15, 60_000)
  const account = activeMediaAccount()
  const authorized = () => browserSession(req) === req.sessionId && account?.version === currentAccount()?.version
  const stream = req.get('accept') === 'text/event-stream' && ['summary', 'chat', 'topic', 'fact'].includes(req.body?.action)
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  function send(event) {
    if (res.destroyed || res.writableEnded) return
    if (!authorized()) {
      res.end('data: ' + JSON.stringify({ type: 'error', status: 401, code: 'login_required', message: 'Accedi di nuovo.' }) + '\n\n')
      return
    }
    if (!res.headersSent) res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' })
    res.write('data: ' + JSON.stringify(event) + '\n\n')
  }
  try {
    const result = await readVideo(account, req.params.id, req.body, stream ? send : undefined, controller.signal)
    if (res.destroyed || res.writableEnded) return
    if (!authorized()) throw new AppError(401, 'Accedi di nuovo per continuare.', 'login_required')
    if (!stream) return res.json(result)
    send({ type: 'done', result })
  } catch (error) {
    if (res.destroyed || res.writableEnded) return
    if (!res.headersSent) throw error
    const failure = error instanceof AppError ? error : new AppError(500, 'Errore imprevisto del server.')
    send({ type: 'error', status: failure.status, code: failure.code, message: failure.message })
  }
  if (!res.writableEnded) res.end()
})
app.get('/api/videos/:id/subtitles', async (req, res) => {
  allow('captions', req.sessionId, 20, 60000)
  res.json(await subtitles(req.params.id, req.query.language, req.playerLanguage))
})
app.get('/api/videos/:id/like', async (req, res) => res.json(await videoLike(req.params.id)))
app.post('/api/videos/:id/like', async (req, res) => {
  allow('like-write', req.sessionId, 20, 60_000)
  res.json(await videoLike(req.params.id, req.body?.rating ?? 'like'))
})
app.post('/api/videos/:id/watched', async (req, res) => {
  allow('mark-watched', req.sessionId, 15, 60_000)
  res.json(await markWatched(req.params.id))
})
app.post('/api/videos/:id/not-interested', async (req, res) => {
  allow('feedback', req.sessionId, 20, 60_000)
  res.json(await notInterested(req.params.id, req.body?.channel === true))
})
app.get('/api/videos/:id/related', async (req, res) => {
  res.json({ items: await relatedVideos(req.params.id, req.query.source === 'music') })
})
app.get('/api/videos/:id/comments', async (req, res) => {
  const sort = req.query.sort === 'new' ? 'NEWEST_FIRST' : 'TOP_COMMENTS'
  res.json(await videoComments(req.params.id, req.sessionId, req.query.cursor, sort, req.playerLanguage))
})
app.post('/api/comment-translation', async (req, res) => {
  allow('comment-translation', req.sessionId, 120, 60000)
  res.json(await commentTranslation(req.body?.key, req.sessionId))
})
app.post('/api/videos/:id/comments/like', async (req, res) => {
  allow('comment-like', req.sessionId, 20, 60_000)
  res.json(await commentLike(req.params.id, req.sessionId, req.body?.key, req.body?.remove === true))
})

app.get('/api/feeds/:source', async (req, res) => {
  allow('feeds', req.sessionId, 45, 60_000)
  const listens = new Set((req.get('X-Music-Listens') || '').split(',', 12).filter(id => /^[\w-]{11}$/.test(id)))
  res.json(await personalFeed(req.params.source, req.sessionId, req.query.cursor, req.query.refresh === '1', listens))
})
app.post('/api/music/releases', async (req, res) => {
  allow('music-releases', req.sessionId, 15, 60_000)
  res.json(await musicReleases(req.body?.ids))
})
app.get(['/api/home/collections/:id', '/api/music/collections/:id', '/api/search/collections/:id'], async (req, res) => {
  allow('collections', req.sessionId, 45, 60_000)
  const source = req.path.split('/')[2]
  res.json(await feedCollection(source, req.params.id, req.query.seed, req.sessionId, req.query.cursor))
})
app.get('/api/playlists/:id/cover', async (req, res) => {
  allow('playlist-covers', req.sessionId, 45, 60_000)
  res.json(await playlistCover(req.params.id))
})
app.get('/api/video-channels', async (req, res) => {
  allow('avatars', req.sessionId, 35, 60_000)
  res.json(await videoChannels(typeof req.query.ids === 'string' ? req.query.ids.split(',') : []))
})
app.get('/api/channels/:id/:tab', async (req, res) => {
  allow('channels', req.sessionId, 45, 60_000)
  res.json(await channelPage(req.params.id, req.params.tab, req.sessionId, req.query.cursor))
})
libraryRoutes(app, allow, withAccount, invalidateFeeds)
app.get('/api/library/history', async (req, res) => res.json(await history(req.sessionId, req.query.cursor)))
app.get('/api/library/playlists', async (req, res) => res.json(await playlists(req.sessionId, req.query.cursor)))
app.get('/api/library/playlists/:id', async (req, res) => res.json(await playlist(req.params.id, req.sessionId, req.query.cursor)))
app.post('/api/library/playlists/:id/items', async (req, res) => {
  allow('playlist-write', req.sessionId, 30, 60_000)
  res.json(await editPlaylist(req.params.id, req.body?.id, false))
})
app.delete('/api/library/playlists/:id/items/:entry', async (req, res) => {
  allow('playlist-write', req.sessionId, 30, 60_000)
  res.json(await editPlaylist(req.params.id, req.params.entry, true))
})

function findTicket(req, token) {
  const ticket = typeof token === 'string' ? mediaTickets.get(token) : null
  if (!ticket || ticket.expires <= Date.now() ||
    !timingSafeEqual(Buffer.from(ticket.session), Buffer.from(req.sessionId))) {
    throw new AppError(404, 'Sessione di riproduzione scaduta. Riapri il video.')
  }
  return ticket
}
// Only fixed categories and numeric media states. Never log the body, video,
// request URL, user identity or stream credentials.
app.post('/api/media/issue', (req, res) => {
  allow('media-issue', req.sessionId, 24, 60_000)
  const { mode, event, format, ready, error } = req.body || {}
  if (!['audio', 'visual', 'video'].includes(mode) || !['hls', 'mp4', 'direct'].includes(format) ||
      !['error', 'stall', 'denied', 'recovered'].includes(event) ||
      ![ready, error].every(value => Number.isInteger(value) && value >= 0 && value <= 4)) return res.sendStatus(400)
  console.info('Player:', mode, format, event, 'ready', ready, 'error', error)
  res.status(204).end()
})
app.post('/api/media/cover/:id', async (req, res) => {
  const { id } = req.params
  if (videoId(id) !== id) throw new AppError(400, 'Identificativo non valido.')
  allow('download-cover', req.sessionId, 120, 60000)
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const cover = await downloadCover(id, req.body?.thumbnail, controller.signal)
  if (!cover) return res.status(404).end()
  res.type(cover.type).send(cover.data)
})
app.get('/api/media/qualities/:id', async (req, res) => {
  const { id } = req.params
  if (videoId(id) !== id) throw new AppError(400, 'Video non valido.')
  allow('media-prepare', req.sessionId, 40, 60_000)
  const account = activeMediaAccount(playerLanguage(req.query.lang))
  const stream = await resolveStream(id, 'visual', account, false, codecProfile('visual', req.query.codecs))
  res.json({ qualities: stream.item.qualities || [] })
})
app.post('/api/media/prepare', async (req, res) => {
  const { id, mode } = req.body || {}
  if (!id || videoId(id) !== id || !['audio', 'video'].includes(mode)) {
    throw new AppError(400, 'Richiesta di riproduzione non valida.')
  }
  allow('media-prefetch', req.sessionId, 20, 60_000)
  await resolveStream(id, mode, activeMediaAccount(playerLanguage(req.body.lang)), false, codecProfile(mode, req.body.codecs))
  res.status(204).end()
})
const playPath = '/api/media/play/:token/:mode/:id'
app.get([playPath, playPath + '/index.m3u8', playPath + '/:segment.m4s'], (req, res) => {
  const { token, mode, id } = req.params
  if (videoId(id) !== id || !/^[a-f0-9]{64}$/.test(token) || !['audio', 'video', 'visual'].includes(mode)) {
    throw new AppError(400, 'Richiesta di riproduzione non valida.')
  }
  const lang = playerLanguage(req.query.lang)
  const account = activeMediaAccount(lang)
  const playlist = req.path.endsWith('/index.m3u8')
  const profile = playlist || req.params.segment ? '' : codecProfile(mode, req.query.codecs)
  const quality = req.query.quality
  if (quality !== undefined && (mode === 'audio' || typeof quality !== 'string' || !/^[1-9]\d{1,3}$/.test(quality))) {
    throw new AppError(400, 'Risoluzione non valida.')
  }
  const height = Number(quality || 0)
  const { track = '' } = req.query
  if (track !== '' && (mode !== 'audio' || !validAudioTrack(track))) {
    throw new AppError(400, 'Traccia audio non valida.')
  }
  if (!mediaTickets.get(token) || mediaTickets.get(token).expires <= Date.now()) {
    allow('media-prepare', req.sessionId, 40, 60_000)
    if (mediaTickets.size >= 256) {
      for (const [key, ticket] of mediaTickets) {
        if (ticket.expires <= Date.now()) mediaTickets.delete(key)
      }
      if (mediaTickets.size >= 256) mediaTickets.delete(mediaTickets.keys().next().value)
    }
    mediaTickets.set(token, { session: req.sessionId, id, mode, profile, height, track, lang, accountVersion: account?.version, expires: Date.now() + 6 * 3_600_000 })
  }
  const ticket = findTicket(req, token)
  if (ticket.id !== id || ticket.mode !== mode || ticket.profile !== profile || ticket.height !== height || ticket.track !== track || ticket.lang !== lang) throw new AppError(404, 'Riproduzione non trovata.')
  if (req.method !== 'HEAD') ticket.started ??= Date.now()
  return relayMedia(req, res, id, mode, account, playlist, profile, height, track)
})
app.get('/api/media/metadata/:token', async (req, res) => {
  const ticket = findTicket(req, req.params.token)
  const stream = await resolveStream(ticket.id, ticket.mode, activeMediaAccount(ticket.lang), false, ticket.profile, ticket.height, ticket.track)
  const { item, fps, storyboard, audioTracks, audioTrack, hasSubtitles } = stream
  res.json({ item, fps, storyboard, audioTracks, audioTrack, hasSubtitles })
})
// An offline play can be reported long after the stream ticket expired.
// Bind retries to one play, the current session and the original account.
const offlinePlays = new Map()
app.post('/api/media/offline-history', async (req, res) => {
  const { id, play, key, mode, seconds } = req.body || {}
  if (!id || videoId(id) !== id || typeof play !== 'string' || !/^[a-f0-9]{64}$/.test(play) ||
      !['audio', 'video'].includes(mode) || !Number.isSafeInteger(seconds) || seconds < 4) {
    throw new AppError(400, 'Riproduzione offline non valida.')
  }
  const account = currentAccount()
  if (!key || key !== account?.progressKey) throw new AppError(412, 'Account diverso da quello del download.')
  let ticket = offlinePlays.get(play)
  if (!ticket || ticket.expires <= Date.now() || ticket.accountVersion !== account.version) {
    if (offlinePlays.size >= 256) offlinePlays.delete(offlinePlays.keys().next().value)
    ticket = { id, mode, session: req.sessionId, accountVersion: account.version, expires: Date.now() + 6 * 3_600_000 }
    offlinePlays.set(play, ticket)
  }
  if (ticket.id !== id || ticket.mode !== mode || ticket.session !== req.sessionId) {
    throw new AppError(409, 'Riproduzione offline non valida.')
  }
  return saveHistory(req, res, ticket)
})

app.post('/api/media/watched', async (req, res) => {
  const ticket = findTicket(req, req.body?.ticket)
  if (!ticket.started) throw new AppError(409, 'Riproduzione non avviata.')
  return saveHistory(req, res, ticket)
})

async function saveHistory(req, res, ticket) {
  const { position } = req.body
  if (position !== undefined && (!Number.isSafeInteger(position) || position < 0 || position > 604800)) {
    throw new AppError(400, 'Posizione di riproduzione non valida.')
  }
  const account = activeMediaAccount()
  if (!account || ticket.accountVersion !== account.version) {
    throw new AppError(412, 'Riapri il contenuto per usare la cronologia dell’account appena collegato.')
  }
  if (ticket.started !== undefined && Date.now() - ticket.started < 4000) {
    throw new AppError(409, 'La riproduzione è appena iniziata.')
  }
  allow('history-write', req.sessionId, 30, 60_000)
  ticket.reporting ??= reportHistory(ticket.id, ticket.mode).then(({ tracking, ...result }) => {
    ticket.tracking = tracking
    console.info('Cronologia YouTube:', result.verified ? 'confermata' : 'inviata')
    return result
  }).catch(error => {
    console.info('Cronologia YouTube:', error.code || error.status || 'errore')
    ticket.reporting = undefined
    throw error
  })
  const history = await ticket.reporting
  if (position === undefined) return res.json(history)
  if (!ticket.tracking) return res.json({ ...history, positionSent: false })
  // A pause or pagehide can arrive while a periodic update is still in flight.
  // Serialize writes so the last position wins, including backwards seeks.
  ticket.saving = (ticket.saving || Promise.resolve()).then(async () => {
    if (ticket.lastPosition === position) return true
    const sent = await reportPosition(ticket.tracking, position, ticket.accountVersion)
    if (sent) ticket.lastPosition = position
    return sent
  }).catch(() => false)
  const positionSent = await ticket.saving
  if (!positionSent) console.warn('Posizione YouTube: invio non riuscito')
  res.json({ ...history, positionSent })
}

app.use('/api', (req, res) => res.status(404).json({ error: 'Funzione non disponibile.' }))
app.use(express.static(fileURLToPath(publicRoot), {
  etag: true, index: 'index.html', setHeaders: res => res.setHeader('Cache-Control', 'no-cache')
}))
app.use((req, res) => res.status(404).type('text').send('Pagina non trovata.'))
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof AppError) return res.status(error.status).json({ error: error.message, code: error.code })
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Il file supera il limite consentito.' })
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Richiesta non valida.' })
  console.error(req.method, req.route?.path || req.path.split('/').slice(0, 3).join('/'), error.name, error.code || '')
  res.status(500).json({ error: 'Errore imprevisto del server.' })
})

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void checkChannels()
  setInterval(checkChannels, 60_000).unref()
  setInterval(transcripts.cache.prune, 3600000).unref()
  app.listen(port, '127.0.0.1', () => console.log('NanniTube è in ascolto sulla porta ' + port))
}
