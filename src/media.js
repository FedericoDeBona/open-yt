import { storyboard } from './storyboards.js'
import { extractedSelection } from './formats.js'
import { isShort } from './shorts.js'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { AppError } from './state.js'
import { extractor } from './config.js'
import { hlsIndex } from './hls.js'

const run = promisify(execFile)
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
    return (await run(extractor, [...options, ...args], { timeout: 22_000, maxBuffer: 8 * 1024 * 1024 })).stdout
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

async function extractStream(id, mode, account, profile, height, track) {
  if (account?.getStream) {
    const stream = await account.getStream(id, mode, profile, height, track).catch(() => null)
    if (stream) return { ...stream, url: allowedMediaUrl(stream.url) }
  }
  const text = await extract(['--no-playlist', '--skip-download', '--dump-single-json', '-f', streamFormat[mode] + '[protocol=https]', '--', 'https://www.youtube.com/watch?v=' + id])
  const result = JSON.parse(text)
  const { format: selected, qualities, audioTracks, audioTrack } = extractedSelection(result, mode, profile, height, track)
  if (!selected) throw new AppError(422, 'Formato compatibile non disponibile.')
  const headers = {}
  for (const [key, value] of Object.entries(selected.http_headers || result.http_headers || {})) {
    if (['user-agent', 'referer', 'origin'].includes(key.toLowerCase())) headers[key] = value
  }
  return {
    audioTracks, audioTrack,
    url: allowedMediaUrl(selected.url), headers,
    type: (mode === 'audio' ? 'audio/' : 'video/') + (selected.ext === 'webm' ? 'webm' : 'mp4'),
    fps: selected.fps, storyboard: mode === 'audio' ? undefined : storyboard(result),
    item: { id, title: result.title || 'Video YouTube', author: result.uploader || result.channel || '', duration: result.duration, thumbnail: youtubeThumb(id), height: selected.height, qualities }
  }
}

export function resetStreams() {
  streams.clear()
}

export function resolveStream(id, mode, account, force = false, profile = '', height = 0, track = '') {
  const key = [account?.version || 'public', account?.lang, mode, profile, height, track, id].join(':')
  const cached = streams.get(key)
  const now = Date.now()
  if (!force && cached?.expires > now) return cached.value
  for (const [oldKey, entry] of streams) {
    if (entry.expires <= now || streams.size >= 45) streams.delete(oldKey)
  }
  const value = extractStream(id, mode, account, profile, height, track)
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

// YouTube can list a second CDN node (mn) and its server number (fvip)
// on the signed URL. Only use a listed sibling of the original media host.
function alternateNode(url) {
  const host = /^rr\d{1,3}---(sn-[a-z0-9-]+)\.googlevideo\.com$/.exec(url.hostname)
  const nodes = url.searchParams.get('mn')?.split(',')
  const server = url.searchParams.get('fvip')
  if (!host || nodes?.[0] !== host[1] || !/^[1-9]\d{0,2}$/.test(server) ||
      !/^sn-[a-z0-9-]{1,48}$/.test(nodes[1]) || nodes[1] === host[1]) return
  const alternate = new URL(url)
  alternate.hostname = 'rr' + server + '---' + nodes[1] + '.googlevideo.com'
  return alternate
}

function matchesRange(response, range) {
  const part = mediaRange(response)
  if (!part) return false
  if (!range) return part.start === 0 && part.end === part.total - 1
  if (response.status !== 206) return false
  const [start, end] = range.slice(6).split('-')
  if (!start) return part.start === Math.max(0, part.total - Number(end)) && part.end === part.total - 1
  return part.start === Number(start) && part.end === Math.min(end ? Number(end) : Infinity, part.total - 1)
}

// Fast headers can hide a stalled body. Compare the first 32 KiB before
// committing to one response, then stream it with normal backpressure.
async function readStart(response) {
  const reader = response.body.getReader()
  const prefix = []
  const part = mediaRange(response)
  const minimum = part ? Math.min(32768, part.end - part.start + 1) : 32768
  for (let size = 0; size < minimum;) {
    const { done, value } = await reader.read()
    if (done && part) throw new TypeError('Stream incompleto.')
    if (done) break
    prefix.push(value)
    size += value.byteLength
  }
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of prefix) controller.enqueue(chunk)
    },
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel(reason) { return reader.cancel(reason) }
  })
  return new Response(body, { status: response.status, headers: response.headers })
}

// Keep the winning route only for this signed representation. A healthy
// node serves the request alone. Never combine bytes from competing bodies.
async function routedMedia(stream, range, signal) {
  const alternate = alternateNode(stream.url)
  if (!alternate) return fetchMedia(stream, range, signal)
  const routes = [stream.url, alternate]
  const controllers = routes.map(() => new AbortController())
  const preferred = stream.preferAlternate ? 1 : 0
  const requests = routes.map(async (url, index) => {
    const attempt = AbortSignal.any([signal, controllers[index].signal])
    if (index !== preferred) await delay(250, undefined, { signal: attempt })
    const response = await fetchMedia({ ...stream, url }, range, attempt)
    if (index === 1 && (!response.body || !matchesRange(response, range))) {
      await response.body?.cancel()
      throw new AppError(502, 'Stream alternativo non disponibile.', 'media_alternate')
    }
    const result = response.ok && response.body ? await readStart(response) : response
    return { index, result }
  })
  try {
    const { index, result } = await Promise.any(requests)
    controllers[1 - index].abort()
    if (result.ok) stream.preferAlternate = !!index
    return result
  } catch (error) {
    signal.throwIfAborted()
    throw error.errors[0]
  }
}

// The startup timeout must not interrupt long-running playback.
async function openMedia(stream, range, signal) {
  for (const retry of [false, true]) {
    signal.throwIfAborted()
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), retry ? 9_000 : 6_000)
    try {
      const response = await routedMedia(stream, range, AbortSignal.any([signal, timeout.signal]))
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

// Full, unbounded requests can arrive at little more than playback speed.
// Keep one ordered HTTP response to the browser. At most three 1 MiB parts
// per track are in flight, even when the browser stops draining the socket.
const downloadPart = 1024 * 1024
const downloadWindow = 3

// A refreshed signed URL can still represent the same file. Only share a
// validator across URLs when the source provides a version identifier.
function downloadTag(stream, response, total, id, mode) {
  const params = stream.url.searchParams
  const etag = response.headers.get('etag')
  const modified = response.headers.get('last-modified')
  const version = params.get('lmt')
  const identity = [id, mode, stream.type, total, params.get('itag'), params.get('xtags'),
    stream.audioTrack, etag, modified, version]
  if (!version && !modified && !etag?.startsWith('"')) identity.push(stream.url.href)
  return '"' + createHash('sha256').update(JSON.stringify(identity)).digest('hex') + '"'
}

async function* downloadBody(first, stream, mode, { start: initial, total }, signal) {
  const etag = first.headers.get('etag')
  const modified = first.headers.get('last-modified')
  async function load(start) {
    const end = Math.min(start + downloadPart, total) - 1
    const range = 'bytes=' + start + '-' + end
    const response = start === initial ? first : await openMedia(stream, range, signal)
    const part = mediaRange(response)
    if (response.status !== 206 || part?.start !== start || part.end !== end || part.total !== total ||
        (etag && response.headers.get('etag') !== etag) ||
        (modified && response.headers.get('last-modified') !== modified)) {
      await response.body?.cancel()
      throw new AppError(502, 'Il file è cambiato durante il download.', 'media_range_mismatch')
    }
    const data = Buffer.allocUnsafe(end - start + 1)
    let offset = 0
    for await (const chunk of mediaBody(response, stream, mode, signal)) {
      data.set(chunk, offset)
      offset += chunk.length
    }
    signal.throwIfAborted()
    if (offset !== data.length) throw new AppError(502, 'Download incompleto.', 'media_truncated')
    return data
  }

  let next = initial
  const pending = []
  while (pending.length || next < total) {
    signal.throwIfAborted()
    while (pending.length < downloadWindow && next < total) {
      // A later part can fail before the oldest one completes.
      pending.push(load(next).catch(error => ({ error })))
      next += downloadPart
    }
    const part = await pending.shift()
    if (part.error) throw part.error
    yield part
  }
}

export async function relayMedia(req, res, id, mode, account, playlist = false, profile = '', height = 0, track = '') {
  const segment = req.params.segment
  if (segment && !/^\d{1,15}-\d{1,15}$/.test(segment)) throw new AppError(416, 'Frammento non valido.')
  const resume = /^bytes=(\d{1,15})-$/.exec(req.get('range'))
  const download = req.query.download === '1' && req.method === 'GET' && !playlist && !segment && (!req.get('range') || resume)
  const offset = Number(resume?.[1] || 0)
  const range = download ? 'bytes=' + offset + '-' + Math.min(999999999999999, offset + downloadPart - 1)
    : playlist ? 'bytes=0-131071' : segment ? 'bytes=' + segment : req.get('range')
  if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) {
    throw new AppError(416, 'Intervallo di riproduzione non valido.')
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  res.once('close', cancel)
  try {
    let stream = await resolveStream(id, mode, account, false, profile, height, track)
    // The index already contains the complete EXT-X-MAP. Keep both with
    // this specific stream so a refresh or quality change can't mix files.
    const hls = stream.hls
    if (hls && playlist) return res.type('application/vnd.apple.mpegurl').send(hls.playlist)
    if (hls && segment === '0-' + (hls.init.length - 1)) {
      res.set({ 'Accept-Ranges': 'none', 'Content-Length': String(hls.init.length),
        'Content-Type': mode === 'audio' ? 'audio/mp4' : 'video/mp4' })
      return res.end(req.method === 'HEAD' ? undefined : hls.init)
    }
    let upstream = await openMedia(stream, range, controller.signal)
    if ([401, 403, 410].includes(upstream.status)) {
      await upstream.body?.cancel()
      stream = await resolveStream(id, mode, account, true, profile, height, track)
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
      stream.hls = hlsIndex(header, part.total, height, track, account?.lang)
      return res.type('application/vnd.apple.mpegurl').send(stream.hls.playlist)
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
    if (mode === 'visual' && stream.item?.height) res.set('X-Video-Height', String(stream.item.height))
    res.set({ 'Accept-Ranges': 'bytes', 'Content-Type': stream.type || (mode === 'audio' ? 'audio/mp4' : 'video/mp4'), 'Cache-Control': 'private, no-store' })
    // A server ignoring Range may still return a complete 200 response.
    if (download && upstream.status !== 416) {
      const first = mediaRange(upstream)
      if (!first || (upstream.status === 206 && !matchesRange(upstream, range))) {
        await upstream.body?.cancel()
        throw new AppError(502, 'Intervallo iniziale non valido.', 'media_range_mismatch')
      }
      const tag = downloadTag(stream, upstream, first.total, id, mode)
      if (req.get('if-match') && req.get('if-match') !== tag) {
        await upstream.body?.cancel()
        return res.status(412).end()
      }
      res.set('ETag', tag)
      if (upstream.status === 206) {
        res.status(resume ? 206 : 200).set('Content-Length', String(first.total - first.start))
        if (resume) res.set('Content-Range', 'bytes ' + first.start + '-' + (first.total - 1) + '/' + first.total)
        try {
          return await pipeline(downloadBody(upstream, stream, mode, first, controller.signal), res)
        } finally {
          controller.abort()
        }
      }
    }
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
