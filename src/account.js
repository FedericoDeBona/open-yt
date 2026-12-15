import { Innertube, ClientType, Log, Platform, UniversalCache } from 'youtubei.js'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError, read, write, remove, secret } from './state.js'
import { recordWithExtractor, resetStreams, videoId, youtubeThumb } from './media.js'
import { evaluatePlayerScript } from './player-runtime.js'
import { googleVideoItem, parseTvLibrary, specialPlaylist, validPlaylistId, youtubeData } from './youtube-library.js'

Platform.shim.eval = evaluatePlayerScript
Log.setLevel(Log.Level.NONE)

const accountFile = 'youtube.json'
const deviceSettingsFile = 'google-device.json'
const deviceRequests = new Map()
const libraryPages = new Map()
const scopes = 'https://www.googleapis.com/auth/youtube'
const extractors = Object.create(null)

export const labelOf = (value) => typeof value === 'string' ? value : value?.toString?.() || ''
const labelTitle = node => labelOf(node.title || node.metadata?.title)
const authError = () => new AppError(401, 'Collega il tuo account YouTube per aprire la libreria.', 'youtube_login')
const playbackCache = new UniversalCache(false)
let refreshInFlight
let generation = 0

function options(extra = {}) {
  return {
    lang: 'it',
    location: 'IT',
    generate_session_locally: true,
    retrieve_innertube_config: false,
    fetch: (input, init = {}) => {
      const url = new URL(input.url || input)
      const headers = new Headers(init.headers ?? input.headers)
      const authenticated = headers.has('Authorization') || headers.has('Cookie')
      if (authenticated && (url.protocol !== 'https:' || !['www.youtube.com', 'music.youtube.com', 'youtubei.googleapis.com'].includes(url.hostname))) {
        throw new AppError(502, 'YouTube ha richiesto una destinazione non valida per la sessione.')
      }
      return fetch(input, { ...init, headers, ...(authenticated && { redirect: 'error' }), signal: init.signal || AbortSignal.timeout(12_000) })
    },
    ...extra
  }
}

export function parseYouTubeCookies(input) {
  if (typeof input !== 'string' || input.length > 100_000) throw new AppError(400, 'Carica un file di cookie YouTube in formato Netscape.')
  const rows = []
  const headers = new Map()
  for (const original of input.split(/\r?\n/)) {
    const line = original.replace(/^#HttpOnly_/, '')
    if (!line || line.startsWith('#')) continue
    const row = line.split('\t')
    if (row.length !== 7) continue
    const [domain, include, path, secure, expires, name, value] = row
    if (!/^\.?([a-z0-9-]+\.)*youtube\.com$/i.test(domain) || !/^[A-Za-z0-9_-]+$/.test(name) || /[\s;\u0000-\u001f]/.test(value)) continue
    if (!['TRUE', 'FALSE'].includes(include) || !path.startsWith('/') || !['TRUE', 'FALSE'].includes(secure) || !/^\d+$/.test(expires)) continue
    if (Number(expires) && Number(expires) * 1000 <= Date.now()) continue
    rows.push(original)
    if (path === '/' && ['youtube.com', 'www.youtube.com'].includes(domain.replace(/^\./, '').toLowerCase())) headers.set(name, value)
  }
  if (![...headers.keys()].some(name => /^(?:SAPISID|__Secure-[13]PAPISID)$/.test(name))) {
    throw new AppError(400, 'Nel file non ho trovato una sessione YouTube attiva.')
  }
  return {
    jar: '# Netscape HTTP Cookie File\n' + rows.join('\n') + '\n',
    header: [...headers].map(([key, value]) => key + '=' + value).join('; ')
  }
}

function persist(account) {
  write(accountFile, account)
  libraryPages.clear()
  resetStreams()
}

export function connectionState() {
  const account = read(accountFile)
  return { connected: Boolean(account), method: account?.type || null, name: account?.name || '', deviceConfigured: Boolean(deviceSettings()) }
}

export function forgetAccount(sessionId) {
  generation++
  cancelDevice(sessionId)
  remove(accountFile)
  libraryPages.clear()
  resetStreams()
}

export function cancelDevice(sessionId) {
  deviceRequests.delete(sessionId)
}

function deviceSettings() {
  const configured = read(deviceSettingsFile)
  const id = configured?.id || process.env.GOOGLE_DEVICE_CLIENT_ID
  const secret = configured?.secret || process.env.GOOGLE_DEVICE_CLIENT_SECRET
  return id && secret && { id, secret }
}

export function configureDevice(id, secret, sessionId) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.-]{10,180}\.apps\.googleusercontent\.com$/.test(id)) {
    throw new AppError(400, 'Inserisci un ID client Google valido.')
  }
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_.-]{8,180}$/.test(secret)) {
    throw new AppError(400, 'Inserisci il segreto del client Google.')
  }
  deviceRequests.delete(sessionId)
  const old = deviceSettings()
  if (old && old.id !== id && read(accountFile)?.type === 'google') forgetAccount(sessionId)
  write(deviceSettingsFile, { id, secret })
}

async function googleRequest(action, data) {
  try {
    const response = await fetch('https://oauth2.googleapis.com/' + action, {
      method: 'POST',
      body: new URLSearchParams(data),
      signal: AbortSignal.timeout(10_000)
    })
    return { ok: response.ok, payload: await response.json() }
  } catch {
    throw new AppError(502, 'Google non ha risposto alla richiesta di accesso.')
  }
}

export async function beginDevice(sessionId) {
  const settings = deviceSettings()
  if (!settings) throw new AppError(409, 'Configura prima un client Google per TV e dispositivi con input limitato.')
  const now = Date.now()
  for (const [id, request] of deviceRequests) if (request.expires <= now) deviceRequests.delete(id)
  const previous = deviceRequests.get(sessionId)
  if (previous) return previous.display
  const result = await googleRequest('device/code', { client_id: settings.id, scope: scopes })
  const { device_code, user_code, verification_url, verification_uri, expires_in, interval } = result.payload
  if (!result.ok || !device_code || !user_code || !expires_in) {
    throw new AppError(422, 'Google ha rifiutato il client o il permesso YouTube per il login con codice.')
  }
  const link = new URL(verification_url || verification_uri)
  if (link.protocol !== 'https:' || !['www.google.com', 'accounts.google.com', 'google.com'].includes(link.hostname)) {
    throw new AppError(502, 'L’indirizzo di autorizzazione Google non è valido.')
  }
  const intervalMs = Math.max(5, Number(interval) || 5) * 1000
  const display = { code: user_code, url: link.href, interval: intervalMs, expiresIn: expires_in }
  deviceRequests.set(sessionId, { display, code: device_code, expires: now + expires_in * 1000, interval: intervalMs, next: now + intervalMs })
  return display
}

function oauthTokens(result, previous) {
  if (!result.access_token || !(result.refresh_token || previous?.refresh_token) || !Number.isFinite(result.expires_in)) {
    throw new AppError(401, 'Google non ha fornito una sessione YouTube rinnovabile.')
  }
  return {
    access_token: result.access_token,
    refresh_token: result.refresh_token || previous?.refresh_token,
    expiry_date: new Date(Date.now() + result.expires_in * 1000).toISOString()
  }
}

export async function pollDevice(sessionId) {
  const request = deviceRequests.get(sessionId)
  const now = Date.now()
  if (!request || request.expires <= now) {
    deviceRequests.delete(sessionId)
    throw new AppError(410, 'Il codice Google è scaduto. Richiedine uno nuovo.')
  }
  if (request.next > now || request.polling) return { pending: true, interval: request.interval }
  request.polling = true
  request.next = now + request.interval
  try {
    const settings = deviceSettings()
    const result = await googleRequest('token', {
      client_id: settings.id, client_secret: settings.secret, device_code: request.code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    })
    if (!result.ok) {
      if (result.payload.error === 'slow_down') {
        request.interval += 5000
        request.next = now + request.interval
      } else if (result.payload.error !== 'authorization_pending') {
        deviceRequests.delete(sessionId)
        throw new AppError(401, 'Google ha rifiutato o fatto scadere la richiesta di accesso.')
      }
      return { pending: true, interval: request.interval }
    }
    if (deviceRequests.get(sessionId) !== request) throw new AppError(409, 'Richiesta Google annullata.')
    const candidate = { type: 'google', tokens: oauthTokens(result.payload), version: secret() }
    const revision = ++generation
    await verifyAndPersist(candidate, () => revision === generation && deviceRequests.get(sessionId) === request)
    deviceRequests.delete(sessionId)
    return { pending: false, ...connectionState() }
  } finally {
    request.polling = false
  }
}

async function refresh(account) {
  if (Date.parse(account.tokens.expiry_date) > Date.now() + 60_000) return account
  if (!refreshInFlight) {
    const settings = deviceSettings()
    if (!settings) throw authError()
    refreshInFlight = (async () => {
      const result = await googleRequest('token', {
        client_id: settings.id, client_secret: settings.secret, refresh_token: account.tokens.refresh_token, grant_type: 'refresh_token'
      })
      if (!result.ok) throw new AppError(401, 'La sessione Google è scaduta. Collega di nuovo YouTube.')
      const updated = { ...account, tokens: oauthTokens(result.payload, account.tokens) }
      if (read(accountFile)?.version !== account.version) throw authError()
      write(accountFile, updated)
      return updated
    })().finally(() => { refreshInFlight = undefined })
  }
  return refreshInFlight
}

async function clientFor(account, retrievePlayer = false, clientType = ClientType.TV) {
  const config = retrievePlayer ? { retrieve_player: true, cache: playbackCache } : { retrieve_player: false }
  if (account.type === 'cookies') return Innertube.create(options({ ...config, cookie: account.header }))
  const settings = deviceSettings()
  if (!settings) throw authError()
  const client = await Innertube.create(options({ ...config, client_type: clientType }))
  await client.session.signIn({ ...account.tokens, client: { client_id: settings.id, client_secret: settings.secret } })
  return client
}

async function verifyAndPersist(candidate, current) {
  try {
    const client = await clientFor(candidate)
    if (candidate.type === 'google') {
      const { items } = await youtubeData(candidate, 'channels', { part: 'snippet', mine: 'true' })
      if (!items?.length) throw authError()
      candidate.name = items[0].snippet?.title || ''
    } else {
      const account = await client.account.getInfo().catch(() => null)
      const library = await client.getPlaylists()
      if (!account && !library.playlists?.some(node => ['WL', 'VLWL', 'LL', 'VLLL'].includes(playlistIdentifier(node)))) throw authError()
      candidate.name = labelOf(account?.contents?.account_name || account?.contents?.channel_handle)
    }
  } catch {
    throw new AppError(422, 'Il login è stato ricevuto, ma YouTube non ha aperto la libreria con questa sessione.')
  }
  if (!current()) throw new AppError(409, 'La richiesta di collegamento è stata sostituita.')
  persist(candidate)
}

export async function connectCookies(input, sessionId) {
  const fields = parseYouTubeCookies(input)
  const revision = ++generation
  await verifyAndPersist({ type: 'cookies', ...fields, version: secret() }, () => revision === generation)
  cancelDevice(sessionId)
  return connectionState()
}

async function withAccount(action, { player = false } = {}) {
  let account = read(accountFile)
  if (!account) throw authError()
  try {
    if (account.type === 'google') account = await refresh(account)
    const result = await action(await clientFor(account, player), account)
    if (account.version !== read(accountFile)?.version) throw authError()
    return result
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(502, 'YouTube non ha completato la richiesta per questo account. Verifica la connessione e riprova.', 'youtube_account')
  }
}

function normalizeVideo(node) {
  const id = videoId(node?.id || node?.video_id || node?.content_id || node?.endpoint?.payload?.videoId)
  if (!id) return null
  return {
    id, title: labelTitle(node) || 'Video YouTube',
    author: labelOf(node.author?.name || node.short_byline || node.long_byline),
    thumbnail: youtubeThumb(id), duration: node.duration?.seconds || null,
    ...(node.set_video_id && { entryId: node.set_video_id })
  }
}

function items(nodes) {
  return (nodes || []).map(normalizeVideo).filter(Boolean)
}

export async function searchYouTube(query) {
  if (!extractors.public) {
    extractors.public = Innertube.create(options({ retrieve_player: false })).catch(error => {
      delete extractors.public
      throw error
    })
  }
  const client = await extractors.public
  return items((await client.search(query, { type: 'video' })).videos).slice(0, 20)
}

function playlistIdentifier(node) {
  return node.id || node.content_id || node.endpoint?.payload?.playlistId || node.endpoint?.payload?.browseId || ''
}

async function libraryPage(scope, sessionId, cursor, load) {
  const now = Date.now()
  for (const [key, page] of libraryPages) {
    if (page.expires < now || libraryPages.size >= 80) libraryPages.delete(key)
  }
  return withAccount(async (client, account) => {
    let response
    const handler = cursor ? libraryPages.get(cursor) : null
    if (cursor) {
      if (!handler || handler.scope !== scope || handler.sessionId !== sessionId || handler.version !== account.version) {
        throw new AppError(410, 'La pagina è scaduta. Aggiorna la libreria.')
      }
      response = await handler.more(client, account)
      libraryPages.delete(cursor)
    } else {
      response = await load(client, account)
    }
    const { more, ...page } = response
    if (more) {
      const key = secret()
      libraryPages.set(key, { scope, sessionId, version: account.version, expires: now + 5 * 60_000, more })
      page.next = key
    }
    return page
  })
}

function sdkPage(feed, format) {
  return {
    ...format(feed),
    more: feed.has_continuation ? async () => sdkPage(await feed.getContinuation(), format) : null
  }
}

async function tvPage(client, browseId, cursor) {
  const response = await client.actions.execute('/browse', cursor ? { continuation: cursor } : { browseId })
  return parseTvLibrary(response.data)
}

async function tvHistory(client, cursor) {
  const page = await tvPage(client, 'FEhistory', cursor)
  return {
    items: page.items.filter(item => item.kind === 'video'),
    more: page.cursor ? nextClient => tvHistory(nextClient, page.cursor) : null
  }
}

export function history(sessionId, cursor) {
  return libraryPage('history', sessionId, cursor, async (client, account) => account.type === 'google'
    ? tvHistory(client) : sdkPage(await client.getHistory(), feed => ({ items: items(feed.videos) })))
}

async function googlePlaylists(client, account, pageToken) {
  const params = { part: 'snippet', mine: 'true', maxResults: '50', ...(pageToken && { pageToken }) }
  const data = await youtubeData(account, 'playlists', params)
  const playlists = (data.items || []).map(item => ({ id: item.id, title: item.snippet?.title || 'Playlist YouTube', editable: true }))
  if (!pageToken) {
    const tv = await tvPage(client, 'FEplaylist_aggregation').catch(() => null)
    for (const tile of tv?.items || []) {
      if (tile.kind === 'playlist' && !playlists.some(playlist => playlist.id === tile.id)) {
        playlists.push({ id: tile.id, title: tile.title, editable: false })
      }
    }
  }
  return {
    playlists,
    more: data.nextPageToken ? (nextClient, nextAccount) => googlePlaylists(nextClient, nextAccount, data.nextPageToken) : null
  }
}

export function playlists(sessionId, cursor) {
  return libraryPage('playlists', sessionId, cursor, async (client, account) => {
    if (account.type === 'google') return googlePlaylists(client, account)
    return sdkPage(await client.getPlaylists(), feed => ({
      playlists: (feed.playlists || []).flatMap(node => {
        const id = playlistIdentifier(node).replace(/^VL/, '')
        if (!validPlaylistId(id) || videoId(id)) return []
        return [{ id, title: labelTitle(node) || (id === 'WL' ? 'Guarda più tardi' : 'Playlist YouTube') }]
      })
    }))
  })
}

async function googlePlaylistDetails(account, id) {
  const [detail, identity] = await Promise.all([
    youtubeData(account, 'playlists', { part: 'snippet', id }),
    youtubeData(account, 'channels', { part: 'id', mine: 'true' })
  ])
  const row = detail.items?.[0]
  return row ? {
    title: row.snippet?.title || 'Playlist YouTube',
    editable: identity.items?.some(channel => channel.id === row.snippet?.channelId) || false
  } : null
}

async function googlePlaylist(account, id, details, pageToken) {
  const data = await youtubeData(account, 'playlistItems', { part: 'snippet,contentDetails', playlistId: id, maxResults: '50', ...(pageToken && { pageToken }) })
  return {
    id, ...details, items: (data.items || []).map(googleVideoItem).filter(Boolean),
    more: data.nextPageToken ? (_, nextAccount) => googlePlaylist(nextAccount, id, details, data.nextPageToken) : null
  }
}

async function tvPlaylist(client, id, cursor, title) {
  const page = await tvPage(client, 'VL' + id, cursor)
  const displayTitle = title || page.title || { WL: 'Guarda più tardi', LL: 'Video piaciuti' }[id] || 'Playlist YouTube'
  return {
    id, title: displayTitle, editable: false, items: page.items.filter(item => item.kind === 'video'),
    more: page.cursor ? nextClient => tvPlaylist(nextClient, id, page.cursor, displayTitle) : null
  }
}

export function playlist(id, sessionId, cursor) {
  if (!validPlaylistId(id)) throw new AppError(400, 'Playlist non valida.')
  return libraryPage('playlist:' + id, sessionId, cursor, async (client, account) => {
    if (account.type === 'google') {
      const details = specialPlaylist(id) ? null : await googlePlaylistDetails(account, id)
      return details ? googlePlaylist(account, id, details) : tvPlaylist(client, id)
    }
    const list = await client.getPlaylist(id)
    const title = labelOf(list.info?.title) || 'Playlist YouTube'
    const editable = Boolean(list.info?.is_editable)
    return sdkPage(list, feed => ({ id, title, editable, items: items(feed.videos) }))
  })
}

async function editGooglePlaylist(account, id, item, removed) {
  const details = specialPlaylist(id) ? null : await googlePlaylistDetails(account, id)
  if (!details?.editable) throw new AppError(403, 'Questa playlist non è modificabile in Open YT.')
  if (removed) {
    const result = await youtubeData(account, 'playlistItems', { part: 'snippet', id: item })
    if (!result.items?.some(row => row.id === item && row.snippet?.playlistId === id)) {
      throw new AppError(404, 'La voce non è più presente in questa playlist.')
    }
    await youtubeData(account, 'playlistItems', { id: item }, { method: 'DELETE' })
  } else {
    const current = await youtubeData(account, 'playlistItems', { part: 'id', playlistId: id, videoId: item, maxResults: '1' })
    if (!current.items?.length) await youtubeData(account, 'playlistItems', { part: 'snippet' }, {
      method: 'POST', body: { snippet: { playlistId: id, resourceId: { kind: 'youtube#video', videoId: item } } }
    })
  }
  return { saved: true }
}

export function editPlaylist(id, item, removed) {
  if (!validPlaylistId(id)) throw new AppError(400, 'Playlist non valida.')
  if (removed ? typeof item !== 'string' || !/^[a-zA-Z0-9_-]{4,150}$/.test(item) : !item || videoId(item) !== item) {
    throw new AppError(400, 'Voce della playlist non valida.')
  }
  return withAccount(async (client, account) => {
    if (account.type === 'google') return editGooglePlaylist(account, id, item, removed)
    const list = await client.getPlaylist(id)
    if (!list.info?.is_editable) throw new AppError(403, 'Questa playlist non è modificabile.')
    if (removed) {
      const response = await client.playlist.removeVideos(id, [item], true)
      if (!response.action_result?.length) throw new AppError(502, 'YouTube non ha confermato la rimozione.')
    } else {
      if (list.videos.some(video => video.id === item || video.video_id === item)) return { saved: true }
      const response = await client.playlist.addVideos(id, [item])
      if (!response.action_result?.length) throw new AppError(502, 'YouTube non ha confermato il salvataggio.')
    }
    return { saved: true }
  })
}

async function recordTvHistory(info, client, mode) {
  const player = info.page[0]
  const tracking = player?.playback_tracking?.videostats_playback_url
  if (!tracking) throw new AppError(502, 'YouTube non ha fornito i dati per registrare questa visione.', 'history_unavailable')
  const destination = new URL(tracking)
  if (destination.protocol !== 'https:' || !['s.youtube.com', 'www.youtube.com'].includes(destination.hostname)) {
    throw new AppError(502, 'YouTube ha indicato una destinazione non valida per la cronologia.')
  }
  destination.hostname = 'www.youtube.com'
  const format = mode === 'audio'
    ? player.streaming_data?.adaptive_formats?.find(fmt => fmt.has_audio && !fmt.has_video && fmt.mime_type?.startsWith('audio/mp4'))
    : player.streaming_data?.formats?.find(fmt => fmt.has_audio && fmt.has_video && fmt.mime_type?.startsWith('video/mp4'))
  return client.actions.stats(destination.href, {
    client_name: client.session.client_name, client_version: client.session.client_version
  }, { cpn: info.cpn, ...(format && { fmt: format.itag }), rtn: 0, rt: 0 })
}

export async function reportHistory(id, mode) {
  return withAccount(async (client, account) => {
    const position = async () => {
      if (account.type === 'google') {
        const page = await tvHistory(client)
        return { index: page.items.findIndex(item => item.id === id), paused: false }
      }
      const recent = await client.getHistory()
      return {
        index: items(recent.videos).findIndex(item => item.id === id),
        paused: recent.is_watch_history_paused
      }
    }
    const before = await position().catch(() => null)
    if (before?.paused) {
      throw new AppError(409, 'La cronologia è in pausa nelle impostazioni del tuo account YouTube.', 'history_paused')
    }
    try {
      let playbackClient = client
      let info = await client.getBasicInfo(id)
      if (account.type === 'google' && !info.page[0]?.playback_tracking?.videostats_playback_url) {
        playbackClient = await clientFor(account, true, ClientType.TV_SIMPLY)
        info = await playbackClient.getBasicInfo(id)
      }
      const result = account.type === 'google' ? await recordTvHistory(info, playbackClient, mode) : await info.addToWatchHistory()
      if (!result.ok) throw new Error('YouTube ha rifiutato la registrazione')
    } catch (error) {
      if (!account.jar) throw error
      await recordWithExtractor(id, account.jar)
    }
    if (!before || before.index === 0) return { submitted: true, verified: false }
    await delay(800)
    const after = await position().catch(() => null)
    const verified = !!after && after.index >= 0 && (before.index < 0 || after.index < before.index)
    return { submitted: true, verified }
  }, { player: true })
}

function streamFormat(info, mode) {
  const formats = mode === 'video' ? info.streaming_data?.formats : info.streaming_data?.adaptive_formats
  if (!formats) return null
  if (mode === 'audio') {
    return formats.filter(format => format.has_audio && !format.has_video && format.mime_type.startsWith('audio/mp4') && format.mime_type.includes('mp4a'))
      .sort((a, b) => Number(!!b.is_original) - Number(!!a.is_original) || b.bitrate - a.bitrate)[0]
  }
  return formats.filter(format => format.has_video && format.has_audio === (mode === 'video') &&
    format.mime_type.startsWith('video/mp4') && format.mime_type.includes('avc1') && (mode === 'video' || format.height <= 720))
    .sort((a, b) => b.height - a.height)[0]
}

export function activeMediaAccount() {
  const account = read(accountFile)
  if (!account) return undefined
  return {
    version: account.version,
    jar: account.jar,
    preferAccount: account.type === 'google',
    async getStream(id, mode) {
      const latest = account.type === 'google' ? await refresh(account) : account
      const client = await clientFor(latest, true, ClientType.TV_SIMPLY)
      const info = await client.getBasicInfo(id)
      const format = streamFormat(info, mode)
      if (!format) throw new Error('Formato incompatibile')
      const url = new URL(await format.decipher(client.session.player))
      if (info.cpn) url.searchParams.set('cpn', info.cpn)
      const basic = info.basic_info
      return { url, headers: {}, item: { id, title: basic.title || 'Video YouTube', author: basic.author || '', duration: basic.duration || null, thumbnail: youtubeThumb(id), height: format.height } }
    }
  }
}
