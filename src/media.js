import { storyboard } from './storyboards.js'
import { extractedSelection } from './formats.js'
import { isShort } from './shorts.js'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { AppError } from './state.js'
import { hlsPlaylist } from './hls.js'

const run = promisify(execFile)
const executable = process.env.OPEN_YT_YTDLP || new URL('../.runtime/yt-dlp', import.meta.url).pathname
const streamFormat = { audio: 'bestaudio', visual: 'bestvideo', video: 'best' }
const streams = new Map()
const validVideoId = /^[a-zA-Z0-9_-]{11}$/

export function videoId(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (validVideoId.test(trimmed)) return trimmed
  try {
    const url = new URL(trimmed)
    if (!['http:', 'https:'].includes(url.protocol)) return null
    const [type, segment] = url.pathname.split('/').slice(1)
    let id
    if (url.hostname === 'youtu.be') id = type
    else if (['www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) {
      id = type === 'watch' ? url.searchParams.get('v') : ['live', 'embed'].includes(type) ? segment : null
    }
    return validVideoId.test(id || '') ? id : null
  } catch {
    return null
  }
}

export function youtubeThumb(id) {
  return 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg'
}

async function extract(args) {
  try {
    const options = ['--ignore-config', '--no-cache-dir', '--no-warnings', '--socket-timeout', '8', '--retries', '0', '--extractor-retries', '0', '--js-runtimes', 'node:' + process.execPath]
    return (await run(executable, [...options, ...args], { timeout: 22_000, maxBuffer: 8 * 1024 * 1024 })).stdout
  } catch (error) {
    const diagnostic = error.stderr || ''
    if (/confirm you.{0,6}re not a bot|confirm you are not a bot|bot check/i.test(diagnostic)) {
      throw new AppError(503, 'YouTube ha richiesto il controllo anti-bot per questo server.', 'bot_check')
    }
    if (/Requested format is not available|No video formats/i.test(diagnostic)) {
      throw new AppError(422, 'YouTube non ha restituito un formato compatibile con il player.', 'no_format')
    }
    if (['ENOENT', 'EACCES'].includes(error.code)) {
      throw new AppError(503, 'Il programma di estrazione video del server non è disponibile.', 'extractor_missing')
    }
    throw new AppError(502, 'YouTube non ha restituito il contenuto richiesto.', 'upstream')
  }
}

export async function searchMedia(query) {
  const data = JSON.parse(await extract(['--flat-playlist', '--dump-single-json', '--', 'ytsearch12:' + query]))
  return (data.entries || []).flatMap(item => {
    if (!validVideoId.test(item?.id || '') || isShort(item, item.title)) return []
    return [{ id: item.id, title: item.title || 'Video YouTube', author: item.channel || item.uploader || '', duration: item.duration, thumbnail: youtubeThumb(item.id) }]
  })
}

function allowedMediaUrl(url, base) {
  const parsed = URL.parse(url, base)
  if (!parsed || parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.googlevideo.com') || parsed.username || parsed.password || parsed.port) {
    throw new AppError(502, 'L’indirizzo dello stream non è valido.', 'media_url')
  }
  return parsed
}

async function extractStream(id, mode, account, profile, height) {
  if (account?.getStream) {
    const stream = await account.getStream(id, mode, profile, height).catch(() => null)
    if (stream) return { ...stream, url: allowedMediaUrl(stream.url) }
  }
  const text = await extract(['--no-playlist', '--skip-download', '--dump-single-json', '-f', streamFormat[mode] + '[protocol=https]', '--', 'https://www.youtube.com/watch?v=' + id])
  const result = JSON.parse(text)
  const { format: selected, qualities } = extractedSelection(result, mode, profile, height)
  if (!selected) throw new AppError(422, 'Formato compatibile non disponibile.')
  const headers = {}
  for (const [key, value] of Object.entries(selected.http_headers || result.http_headers || {})) {
    if (['user-agent', 'referer', 'origin'].includes(key.toLowerCase())) headers[key] = value
  }
  return {
    url: allowedMediaUrl(selected.url), headers,
    type: (mode === 'audio' ? 'audio/' : 'video/') + (selected.ext === 'webm' ? 'webm' : 'mp4'),
    fps: selected.fps, storyboard: mode === 'audio' ? undefined : storyboard(result),
    item: { id, title: result.title || 'Video YouTube', author: result.uploader || result.channel || '', duration: result.duration, thumbnail: youtubeThumb(id), height: selected.height, qualities }
  }
}

export function resetStreams() {
  streams.clear()
}

export function resolveStream(id, mode, account, force = false, profile = '', height = 0) {
  const key = [account?.version || 'public', mode, profile, height, id].join(':')
  const cached = streams.get(key)
  const now = Date.now()
  if (!force && cached?.expires > now) return cached.value
  for (const [oldKey, entry] of streams) {
    if (entry.expires <= now || streams.size >= 45) streams.delete(oldKey)
  }
  const value = extractStream(id, mode, account, profile, height)
  const entry = { expires: now + 4 * 60_000, value }
  streams.set(key, entry)
  value.then(({ url }) => {
    const expires = Number(url.searchParams.get('expire')) * 1000
    if (expires > now) entry.expires = Math.min(now + 20 * 60_000, Math.max(now + 1000, expires - 60_000))
  }, () => {
    if (streams.get(key) === entry) streams.delete(key)
  })
  return value
}

// A signed stream can move between YouTube CDN hosts, even for a two-byte
// probe. Keep the range and the original deadline, and validate every hop.
async function fetchMedia({ url, headers }, range, signal) {
  const options = {
    signal, redirect: 'manual',
    headers: { ...headers, ...(range && { range }), 'accept-encoding': 'identity' }
  }
  for (let redirects = 0; ; redirects++) {
    signal.throwIfAborted()
    const response = await fetch(url, options)
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    const location = response.headers.get('location')?.trim()
    if (!location || redirects >= 5) {
      throw new AppError(502, 'Reindirizzamento dello stream non valido.', 'media_redirect')
    }
    url = allowedMediaUrl(location, url)
  }
}

// The header timeout must not interrupt long-running playback.
async function openMedia(stream, range, signal) {
  for (const retry of [false, true]) {
    signal.throwIfAborted()
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), retry ? 9_000 : 6_000)
    try {
      const response = await fetchMedia(stream, range, AbortSignal.any([signal, timeout.signal]))
      if (retry || ![502, 503, 504].includes(response.status)) return response
      await response.body?.cancel()
    } catch (error) {
      signal.throwIfAborted()
      if (timeout.signal.aborted) {
        if (retry) throw new AppError(504, 'Tempo di attesa dello stream scaduto.', 'media_timeout')
        continue
      }
      if (retry || !(error instanceof TypeError)) throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

function mediaRange(response) {
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding !== 'identity') return null
  const length = Number(response.headers.get('content-length'))
  if (response.status === 200) {
    if (!Number.isSafeInteger(length) || length <= 0) return null
    return { start: 0, end: length - 1, total: length }
  }
  const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range'))
  if (!parts || response.status !== 206) return null
  const [start, end, total] = parts.slice(1).map(Number)
  if (!Number.isSafeInteger(total) || end >= total || start > end) return null
  if (response.headers.has('content-length') && end - start + 1 !== length) return null
  return { start, end, total }
}

// Keep the phone's response open if the CDN drops its connection. Never
// splice in a different representation or replay bytes already delivered.
async function* mediaBody(response, stream, mode, signal) {
  const range = mediaRange(response)
  const etag = response.headers.get('etag')
  let offset = range?.start ?? 0
  try {
    for (const resumed of [false, true]) {
      try {
        for await (const chunk of response.body) {
          offset += chunk.byteLength
          if (range && offset > range.end + 1) throw new AppError(502, 'Stream non valido.', 'media_overflow')
          yield chunk
        }
        if (!range || offset === range.end + 1) {
          if (resumed) console.info('Stream YouTube:', mode, 'media_resumed')
          return
        }
      } catch (error) {
        if (signal.aborted) return
        if (!range || resumed || offset > range.end) throw error
      }
      if (signal.aborted) return
      if (resumed) throw new AppError(502, 'Stream incompleto.', 'media_truncated')
      const missing = 'bytes=' + offset + '-' + range.end
      response = await openMedia(stream, missing, signal)
      const next = mediaRange(response)
      if (response.status !== 206 || next?.start !== offset || next.end !== range.end ||
          next.total !== range.total || (etag && response.headers.get('etag') !== etag)) {
        await response.body?.cancel()
        throw new AppError(502, 'Impossibile riprendere lo stream.', 'media_range_mismatch')
      }
    }
  } catch (error) {
    // pipeline closes the response on failure, so log upstream errors here,
    // before they become indistinguishable from a cancelled browser request.
    if (!signal.aborted) console.warn('Stream YouTube:', mode, error.code || error.cause?.code || 'media_interrupted')
    throw error
  }
}

export async function relayMedia(req, res, id, mode, account, playlist = false, profile = '', height = 0) {
  const segment = req.params.segment
  if (segment && !/^\d{1,15}-\d{1,15}$/.test(segment)) throw new AppError(416, 'Frammento non valido.')
  const range = playlist ? 'bytes=0-131071' : segment ? 'bytes=' + segment : req.get('range')
  if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) {
    throw new AppError(416, 'Intervallo di riproduzione non valido.')
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  res.once('close', cancel)
  try {
    let stream = await resolveStream(id, mode, account, false, profile, height)
    let upstream = await openMedia(stream, range, controller.signal)
    if ([401, 403, 410].includes(upstream.status)) {
      await upstream.body?.cancel()
      stream = await resolveStream(id, mode, account, true, profile, height)
      upstream = await openMedia(stream, range, controller.signal)
    }
    if (!upstream.ok && upstream.status !== 416) {
      await upstream.body?.cancel()
      throw new AppError(502, 'Il server di YouTube non ha consentito la riproduzione.', 'media_http_' + upstream.status)
    }
    if (playlist) {
      const part = mediaRange(upstream)
      if (part?.start !== 0 || part.end >= 131072) {
        await upstream.body?.cancel()
        throw new AppError(502, 'Indice dello stream non disponibile.', 'media_index')
      }
      const header = Buffer.from(await upstream.arrayBuffer())
      return res.type('application/vnd.apple.mpegurl').send(hlsPlaylist(header, part.total, height))
    }
    // Each HLS fragment is a complete resource to the device. Only the
    // upstream CDN sees the byte range into the original MP4.
    if (segment) {
      const part = mediaRange(upstream)
      if (!part || part.start + '-' + part.end !== segment) {
        await upstream.body?.cancel()
        throw new AppError(502, 'Frammento non disponibile.', 'media_range_mismatch')
      }
      res.set({ 'Accept-Ranges': 'none', 'Content-Length': String(part.end - part.start + 1),
        'Content-Type': mode === 'audio' ? 'audio/mp4' : 'video/mp4' })
      if (req.method === 'HEAD') {
        await upstream.body?.cancel()
        return res.end()
      }
      return await pipeline(mediaBody(upstream, stream, mode, controller.signal), res)
    }
    res.status(upstream.status)
    res.set({ 'Accept-Ranges': 'bytes', 'Content-Type': stream.type || (mode === 'audio' ? 'audio/mp4' : 'video/mp4'), 'Cache-Control': 'private, no-store' })
    for (const header of ['content-length', 'content-range']) {
      const value = upstream.headers.get(header)
      if (value) res.set(header, value)
    }
    if (req.method === 'HEAD' || upstream.status === 416) {
      await upstream.body?.cancel()
      if (upstream.status === 416) res.set('Content-Length', '0')
      return res.end()
    }
    await pipeline(mediaBody(upstream, stream, mode, controller.signal), res)
  } catch (error) {
    if (req.destroyed || res.destroyed || res.headersSent) return
    // Signed URLs, playback tickets and video IDs must stay out of the log.
    console.warn('Stream YouTube:', mode, error.code || error.cause?.code || error.name)
    if (error instanceof AppError) throw error
    throw new AppError(502, 'Non è stato possibile aprire lo stream di YouTube.')
  } finally {
    res.off('close', cancel)
  }
}
