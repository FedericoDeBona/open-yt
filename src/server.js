import express from 'express'
import { fileURLToPath } from 'node:url'
import { timingSafeEqual } from 'node:crypto'
import { AppError, getSession, pairStatus, requestPair, signOut } from './state.js'
import { relayMedia, resolveStream, searchMedia, videoId, youtubeThumb } from './media.js'
import {
  activeMediaAccount, beginDevice, cancelDevice, configureDevice, connectCookies, connectionState, editPlaylist,
  forgetAccount, history, playlist, playlists, pollDevice, reportHistory, searchYouTube
} from './account.js'

export const app = express()
const origin = process.env.OPEN_YT_ORIGIN || 'http://127.0.0.1:8186'
const secure = origin.startsWith('https:')
const cookieName = name => (secure ? '__Host-oyt-' : 'oyt-') + name
const mediaTickets = new Map()
const attemptLimits = new Map()
const domain = new URL(origin)

app.disable('x-powered-by')
app.set('trust proxy', 'loopback')
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https://i.ytimg.com; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  })
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store')
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') && req.get('origin') !== domain.origin) {
    return next(new AppError(403, 'Origine della richiesta non valida.'))
  }
  next()
})
app.use(express.json({ limit: '112kb' }))

function browserCookie(req, name) {
  const prefix = cookieName(name) + '='
  return req.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length)
}

function writeCookie(res, name, value, maxAge) {
  res.cookie(cookieName(name), value, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge })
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
app.get('/api/session', (req, res) => {
  const existing = getSession(browserCookie(req, 'session'))
  if (existing) return res.json({ authenticated: true })
  const pending = pairStatus(browserCookie(req, 'pair'))
  if (pending?.session) {
    writeCookie(res, 'session', pending.session, 90 * 86_400_000)
    writeCookie(res, 'pair', '', 0)
    return res.json({ authenticated: true })
  }
  res.json({ authenticated: false, code: pending?.code || null })
})
app.post('/api/pair', (req, res) => {
  allow('pair', req.ip, 8, 10 * 60_000)
  const pending = requestPair()
  writeCookie(res, 'pair', pending.token, 10 * 60_000)
  res.status(201).json({ code: pending.code })
})

app.use('/api', (req, res, next) => {
  req.sessionId = getSession(browserCookie(req, 'session'))
  if (!req.sessionId) return next(new AppError(401, 'Apri l’accesso privato da questo browser.'))
  next()
})

app.post('/api/session/end', (req, res) => {
  cancelDevice(req.sessionId)
  signOut(req.sessionId)
  writeCookie(res, 'session', '', 0)
  res.status(204).end()
})
app.get('/api/account', (req, res) => res.json(connectionState()))
app.post('/api/account/cookies', async (req, res) => {
  allow('account', req.sessionId, 8, 60_000)
  res.json(await connectCookies(req.body?.cookies, req.sessionId))
})
app.post('/api/account/device/configure', (req, res) => {
  configureDevice(req.body?.id, req.body?.secret, req.sessionId)
  res.json(connectionState())
})
app.post('/api/account/device/start', async (req, res) => {
  allow('device', req.sessionId, 8, 60_000)
  res.json(await beginDevice(req.sessionId))
})
app.post('/api/account/device/poll', async (req, res) => res.json(await pollDevice(req.sessionId)))
app.delete('/api/account', (req, res) => {
  forgetAccount(req.sessionId)
  mediaTickets.clear()
  res.status(204).end()
})

app.get('/api/search', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  if (!query || query.length > 200) throw new AppError(400, 'Scrivi un titolo o incolla un link YouTube.')
  const id = videoId(query)
  if (id) return res.json({ items: [{ id, title: 'Link YouTube', thumbnail: youtubeThumb(id) }], direct: true })
  allow('search', req.sessionId, 35, 60_000)
  try {
    res.json({ items: await searchYouTube(query) })
  } catch {
    res.json({ items: await searchMedia(query) })
  }
})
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
app.post('/api/media/prepare', async (req, res) => {
  const { id, mode } = req.body || {}
  if (!id || videoId(id) !== id || !['audio', 'video'].includes(mode)) {
    throw new AppError(400, 'Richiesta di riproduzione non valida.')
  }
  allow('media-prefetch', req.sessionId, 20, 60_000)
  await resolveStream(id, mode, activeMediaAccount())
  res.status(204).end()
})
app.get('/api/media/play/:token/:mode/:id', (req, res) => {
  const { token, mode, id } = req.params
  if (videoId(id) !== id || !/^[a-f0-9]{64}$/.test(token) || !['audio', 'video', 'visual'].includes(mode)) {
    throw new AppError(400, 'Richiesta di riproduzione non valida.')
  }
  const account = activeMediaAccount()
  if (!mediaTickets.get(token) || mediaTickets.get(token).expires <= Date.now()) {
    allow('media-prepare', req.sessionId, 40, 60_000)
    if (mediaTickets.size >= 256) {
      for (const [key, ticket] of mediaTickets) {
        if (ticket.expires <= Date.now()) mediaTickets.delete(key)
      }
      if (mediaTickets.size >= 256) mediaTickets.delete(mediaTickets.keys().next().value)
    }
    mediaTickets.set(token, { session: req.sessionId, id, mode, accountVersion: account?.version, expires: Date.now() + 6 * 3_600_000 })
  }
  const ticket = findTicket(req, token)
  if (ticket.id !== id || ticket.mode !== mode) throw new AppError(404, 'Riproduzione non trovata.')
  if (req.method !== 'HEAD') ticket.started ??= Date.now()
  return relayMedia(req, res, id, mode, account)
})
app.get('/api/media/metadata/:token', async (req, res) => {
  const ticket = findTicket(req, req.params.token)
  const stream = await resolveStream(ticket.id, ticket.mode, activeMediaAccount())
  res.json({ item: stream.item })
})
app.post('/api/media/watched', async (req, res) => {
  const ticket = findTicket(req, req.body?.ticket)
  const account = activeMediaAccount()
  if (!account || ticket.accountVersion !== account.version) {
    throw new AppError(412, 'Riapri il contenuto per usare la cronologia dell’account appena collegato.')
  }
  if (!ticket.started || Date.now() - ticket.started < 4000) {
    throw new AppError(409, 'La riproduzione è appena iniziata.')
  }
  allow('history-write', req.sessionId, 30, 60_000)
  ticket.reporting ??= reportHistory(ticket.id, ticket.mode).then(result => {
    console.info('Cronologia YouTube:', result.verified ? 'confermata' : 'inviata')
    return result
  }).catch(error => {
    console.info('Cronologia YouTube:', error.code || error.status || 'errore')
    ticket.reporting = undefined
    throw error
  })
  res.json(await ticket.reporting)
})

app.use('/api', (req, res) => res.status(404).json({ error: 'Funzione non disponibile.' }))
app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url)), {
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
  const port = Number(process.env.PORT || 8186)
  app.listen(port, '127.0.0.1', () => console.log('Open YT è in ascolto sulla porta ' + port))
}
