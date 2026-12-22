import { setTimeout as delay } from 'node:timers/promises'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { AppError } from './state.js'

function rank(track) {
  const language = track.language_code?.split('-')[0]
  if (language === 'it') return track.kind === 'asr' ? 1 : 0
  if (language === 'en') return track.kind === 'asr' ? 3 : 2
  return track.kind === 'asr' ? 4 : 5
}

// json3 also carries window positions and newline-only events.
export function parseCaptions(events) {
  const cues = []
  for (const event of events) {
    if (!Array.isArray(event.segs) || !Number.isFinite(event.tStartMs) || event.tStartMs < 0) continue
    const text = event.segs.map(seg => seg.utf8 || '').join('').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const start = Math.floor(event.tStartMs / 1000)
    const end = Math.max(start + 1, Math.ceil((event.tStartMs + (Number(event.dDurationMs) || 0)) / 1000))
    const last = cues.at(-1)
    if (last?.start === start) {
      if (text !== last.text) last.text += ' ' + text
      last.end = Math.max(last.end, end)
    } else if (!last || start > last.start) cues.push({ start, end, text })
  }
  return cues
}

export async function getCaptions(id, info, request = fetch, { news = false, onLimit } = {}) {
  const tracks = [...(info.captions?.caption_tracks || [])].sort((a, b) => rank(a) - rank(b))
  if (!tracks.length) throw new AppError(422, 'Questo video non ha sottotitoli disponibili.', 'no_transcript')
  const duration = Number(info.basic_info?.duration) || 0
  let best
  let limited = false
  for (const track of tracks.slice(0, news ? 1 : 3)) {
    const url = URL.parse(track.base_url)
    if (url?.origin !== 'https://www.youtube.com' || url.username || url.password ||
        url.pathname !== '/api/timedtext' || url.searchParams.get('v') !== id) continue
    url.searchParams.set('fmt', 'json3')
    try {
      // The signed caption URL needs no Google token, cookie or player headers.
      const res = await request(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' })
      if (res.status === 429) {
        limited = true
        const retry = res.headers.get('retry-after')
        const wait = retry && (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now())
        onLimit?.(Number.isFinite(wait) && wait > 0 ? wait : 0)
        await res.body?.cancel()
        break
      }
      if (!res.ok) continue
      const { events } = await res.json()
      const cues = parseCaptions(events)
      if (!cues.length) continue
      const end = cues.at(-1).end
      if (!best || end > best.cues.at(-1).end) best = {
        cues, duration: Math.max(end, duration),
        title: info.basic_info?.title, author: info.basic_info?.author, published: info.basic_info?.publish_date,
        language: track.language_code, automatic: track.kind === 'asr'
      }
      if (duration - end <= 45) return best
    } catch { /* Try the next available language. */ }
  }
  if (best) return { ...best, captionsUntil: best.cues.at(-1).end }
  if (limited) throw new AppError(503, 'YouTube limita temporaneamente l’accesso ai sottotitoli.', 'caption_limit')
  throw new AppError(502, 'YouTube non ha restituito il testo dei sottotitoli. Riprova tra poco.', 'caption_fetch')
}

// The native YouTube queue is memory-only. Public transcripts can be saved
// separately after completeness and visibility checks.
export function captionMemory(now, budget = 2 * 1024 * 1024) {
  const entries = new Map()
  let bytes = 0
  function remove(key) {
    bytes -= entries.get(key)?.packed.length || 0
    entries.delete(key)
  }
  return {
    get(key) {
      const row = entries.get(key)
      if (row?.until > now()) return JSON.parse(inflateRawSync(row.packed))
      if (row) remove(key)
    },
    set(key, video, until) {
      const packed = deflateRawSync(JSON.stringify(video), { level: 1 })
      remove(key)
      if (packed.length > budget) return
      while (entries.size >= 64 || bytes + packed.length > budget) remove(entries.keys().next().value)
      entries.set(key, { packed, until })
      bytes += packed.length
    }
  }
}

export function transcriptQueue({ load, save, now = Date.now, sleep = delay } = {}) {
  const cache = captionMemory(now)
  const pending = new Map()
  let queue = Promise.resolve()
  let nextNews = 0
  let pause = load?.() || {}
  function onLimit(retry) {
    const time = now()
    pause = { all: time + (retry || 60000), background: time + Math.max(retry, 3600000) }
    save?.(pause)
  }
  return (key, { news, automatic } = {}, fetchVideo) => {
    const entry = cache.get(key)
    if (entry) return Promise.resolve(entry)
    if (pending.has(key)) return pending.get(key)
    const result = queue.then(async () => {
      if (now() < pause.all || ((news || automatic) && now() < pause.background)) {
        throw new AppError(503, 'Il recupero diretto dei sottotitoli è temporaneamente in pausa.', 'caption_limit')
      }
      if (news && now() < nextNews) await sleep(nextNews - now())
      if (news) nextNews = now() + 2500
      const video = await fetchVideo(onLimit)
      cache.set(key, video, now() + (video.captionsUntil ? 600000 : 6 * 3600000))
      return video
    }).finally(() => pending.delete(key))
    pending.set(key, result)
    queue = result.catch(() => {})
    return result
  }
}

// Only retain a fallback with a short missing ending, never a small excerpt.
export function usablePartial(cues, duration) {
  const end = cues.at(-1)?.end
  return end < duration && cues[0].start <= 45 && end - cues[0].start >= duration * .9
}

// News requires full captions. Manual summaries can display a labelled cutoff.
export async function publicTranscript(account, id, duration, { news = false, fallback, cache, report, published, onApify } = {}) {
  const cached = await cache?.get(id, duration)
  if (cached && !cached.captionsUntil) {
    report?.(cached.provider, 'cached')
    return cached
  }
  let original, failure
  try {
    original = await account.transcript(id, { news, published })
  } catch (error) {
    if (error?.code === 'youtube_login' || error?.status === 401) {
      if (news) return null
      throw error
    }
    failure = error
  }
  if (original?.cues?.length && !original.captionsUntil) {
    report?.('YouTube', 'ok')
    await cache?.put?.(id, duration, original)
    return original
  }
  report?.('YouTube', failure?.code === 'caption_limit' ? 'rate_limited' : failure ? 'unavailable' : 'unusable')
  const alternate = cached || await fallback?.(id, duration, report, onApify, news)
  if (alternate) {
    if (!cached) await cache?.put?.(id, duration, alternate)
    if (alternate.captionsUntil) {
      if (news) return null
      if (original?.captionsUntil > alternate.captionsUntil) return original
    }
    return alternate
  }
  if (news) return null
  if (original?.cues?.length) return original
  if (fallback) throw new AppError(503, 'Nessuna trascrizione utilizzabile per questo video. Riprova più tardi.', 'transcript_unavailable')
  throw failure || new AppError(422, 'Questo video non ha sottotitoli disponibili.', 'no_transcript')
}
