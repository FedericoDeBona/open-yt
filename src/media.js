import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { AppError } from './state.js'

const run = promisify(execFile)
const executable = process.env.OPEN_YT_YTDLP || new URL('../.runtime/yt-dlp', import.meta.url).pathname
const audio = 'bestaudio[ext=m4a][protocol=https][acodec^=mp4a]'
const video = 'best[ext=mp4][protocol=https][vcodec^=avc1][acodec^=mp4a]'
const visual = 'bestvideo[ext=mp4][protocol=https][vcodec^=avc1][height<=720]'
const streamFormat = { audio, video, visual }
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
      id = type === 'watch' ? url.searchParams.get('v') : ['shorts', 'live', 'embed'].includes(type) ? segment : null
    }
    return validVideoId.test(id || '') ? id : null
  } catch {
    return null
  }
}

export function youtubeThumb(id) {
  return 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg'
}

async function extract(args, jar) {
  const scratch = jar ? await mkdtemp(join(tmpdir(), 'openyt-')) : null
  try {
    const options = ['--ignore-config', '--no-cache-dir', '--no-warnings', '--socket-timeout', '8', '--retries', '0', '--extractor-retries', '0', '--js-runtimes', 'node:' + process.execPath]
    if (scratch) {
      const file = join(scratch, 'cookies.txt')
      await writeFile(file, jar, { mode: 0o600 })
      options.push('--cookies', file)
    }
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
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true })
  }
}

export async function searchMedia(query) {
  const data = JSON.parse(await extract(['--flat-playlist', '--dump-single-json', '--', 'ytsearch12:' + query]))
  return (data.entries || []).flatMap(item => {
    if (!validVideoId.test(item?.id || '')) return []
    return [{ id: item.id, title: item.title || 'Video YouTube', author: item.channel || item.uploader || '', duration: item.duration, thumbnail: youtubeThumb(item.id) }]
  })
}

function allowedMediaUrl(url) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.googlevideo.com') || parsed.username || parsed.password || parsed.port) {
    throw new AppError(502, 'L’indirizzo dello stream non è valido.')
  }
  return parsed
}

async function extractStream(id, mode, account) {
  const accountStream = async () => {
    const stream = await account.getStream(id, mode)
    return { ...stream, url: allowedMediaUrl(stream.url) }
  }
  if (account?.preferAccount) {
    const stream = await accountStream().catch(() => null)
    if (stream) return stream
  }
  try {
    const text = await extract(['--no-playlist', '--skip-download', '--dump-single-json', '-f', streamFormat[mode], '--', 'https://www.youtube.com/watch?v=' + id], account?.jar)
    const result = JSON.parse(text)
    if (!result.url) throw new AppError(422, 'Formato compatibile non disponibile.')
    const headers = {}
    for (const [key, value] of Object.entries(result.http_headers || {})) {
      if (['user-agent', 'referer', 'origin'].includes(key.toLowerCase())) headers[key] = value
    }
    return {
      url: allowedMediaUrl(result.url), headers,
      item: { id, title: result.title || 'Video YouTube', author: result.uploader || result.channel || '', duration: result.duration, thumbnail: youtubeThumb(id), height: result.height }
    }
  } catch (error) {
    if (!account?.getStream || account.preferAccount || error.code === 'extractor_missing') throw error
    return accountStream().catch(() => { throw error })
  }
}

export function resetStreams() {
  streams.clear()
}

export function resolveStream(id, mode, account, force = false) {
  const key = [account?.version || 'public', mode, id].join(':')
  const cached = streams.get(key)
  const now = Date.now()
  if (!force && cached?.expires > now) return cached.value
  for (const [oldKey, entry] of streams) {
    if (entry.expires <= now || streams.size >= 45) streams.delete(oldKey)
  }
  const value = extractStream(id, mode, account)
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

export async function recordWithExtractor(id, jar) {
  await extract(['--no-playlist', '--simulate', '--mark-watched', '--', 'https://www.youtube.com/watch?v=' + id], jar)
}

export async function relayMedia(req, res, id, mode, account) {
  const range = req.get('range')
  if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) {
    throw new AppError(416, 'Intervallo di riproduzione non valido.')
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  res.once('close', cancel)
  try {
    const request = async ({ url, headers }) => {
      const headTimeout = setTimeout(cancel, 15_000)
      try {
        return await fetch(url, { signal: controller.signal, redirect: 'manual', headers: { ...headers, ...(range && { range }), 'accept-encoding': 'identity' } })
      } finally {
        clearTimeout(headTimeout)
      }
    }
    let upstream = await request(await resolveStream(id, mode, account))
    if ([401, 403, 410].includes(upstream.status)) {
      await upstream.body?.cancel()
      upstream = await request(await resolveStream(id, mode, account, true))
    }
    if (!upstream.ok && upstream.status !== 416) {
      await upstream.body?.cancel()
      throw new AppError(502, 'Il server di YouTube non ha consentito la riproduzione.')
    }
    res.status(upstream.status)
    res.set({ 'Accept-Ranges': 'bytes', 'Content-Type': mode === 'audio' ? 'audio/mp4' : 'video/mp4', 'Cache-Control': 'private, no-store' })
    for (const header of ['content-length', 'content-range']) {
      const value = upstream.headers.get(header)
      if (value) res.set(header, value)
    }
    if (req.method === 'HEAD' || upstream.status === 416) {
      await upstream.body?.cancel()
      if (upstream.status === 416) res.set('Content-Length', '0')
      return res.end()
    }
    await pipeline(Readable.fromWeb(upstream.body), res)
  } catch (error) {
    if (req.destroyed || res.destroyed || res.headersSent) return
    if (error instanceof AppError) throw error
    throw new AppError(502, 'Non è stato possibile aprire lo stream di YouTube.')
  } finally {
    res.off('close', cancel)
  }
}
