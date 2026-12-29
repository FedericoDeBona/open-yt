import { languageMatch } from '../public/language.js'
import { compressedMemory } from './compressed-memory.js'
import { AppError } from './state.js'

function rank(track, lang) {
  const match = languageMatch(track.language_code, lang)
  if (match) return -2 * match + (track.kind === 'asr' ? 1 : 0)
  const language = track.language_code?.split('-')[0]
  if (language === 'it') return track.kind === 'asr' ? 1 : 0
  if (language === 'en') return track.kind === 'asr' ? 3 : 2
  return track.kind === 'asr' ? 4 : 5
}

// json3 also carries window positions and newline-only events.
export function parseCaptions(events, precise = false) {
  const cues = []
  for (const event of events) {
    if (!Array.isArray(event.segs) || !Number.isFinite(event.tStartMs) || event.tStartMs < 0) continue
    const text = event.segs.map(seg => seg.utf8 || '').join('').replace(/\s+/g, ' ').trim()
    if (!text) continue
    // Summaries use whole seconds. Playback needs the original cue boundaries.
    const from = event.tStartMs / 1000
    const to = (event.tStartMs + (Number(event.dDurationMs) || 0)) / 1000
    const start = precise ? from : Math.floor(from)
    const end = precise ? (to > start ? to : start + 1) : Math.max(start + 1, Math.ceil(to))
    const last = cues.at(-1)
    if (last?.start === start) {
      if (text !== last.text) last.text += ' ' + text
      last.end = Math.max(last.end, end)
    } else if (!last || start > last.start) cues.push({ start, end, text })
  }
  return cues
}

export async function getCaptions(id, info, request = fetch, { onLimit, precise = false, lang } = {}) {
  const tracks = [...(info.captions?.caption_tracks || [])].sort((a, b) => rank(a, lang) - rank(b, lang))
  if (!tracks.length) throw new AppError(422, 'Questo video non ha sottotitoli disponibili.', 'no_transcript')
  const duration = Number(info.basic_info?.duration) || 0
  let best
  let limited = false
  for (const track of tracks.slice(0, 3)) {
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
      const cues = parseCaptions(events, precise)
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
export function transcriptQueue({ load, save, now = Date.now } = {}) {
  const cache = compressedMemory(now)
  const pending = new Map()
  let queue = Promise.resolve()
  let pause = load?.() || {}
  function onLimit(retry) {
    const time = now()
    pause = { all: time + (retry || 60000) }
    save?.(pause)
  }
  return (key, fetchVideo) => {
    const entry = cache.get(key)
    if (entry) return Promise.resolve(entry)
    if (pending.has(key)) return pending.get(key)
    const result = queue.then(async () => {
      if (now() < pause.all) {
        throw new AppError(503, 'Il recupero diretto dei sottotitoli è temporaneamente in pausa.', 'caption_limit')
      }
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

export async function publicTranscript(account, id, duration, { fallback, cache, report, published, onApify } = {}) {
  const cached = await cache?.get(id, duration)
  if (cached && !cached.captionsUntil) {
    report?.(cached.provider, 'cached')
    return cached
  }
  let original, failure
  try {
    original = await account.transcript(id, { published })
  } catch (error) {
    if (error?.code === 'youtube_login' || error?.status === 401) throw error
    failure = error
  }
  if (original?.cues?.length && !original.captionsUntil) {
    report?.('YouTube', 'ok')
    await cache?.put?.(id, duration, original)
    return original
  }
  report?.('YouTube', failure?.code === 'caption_limit' ? 'rate_limited' : failure ? 'unavailable' : 'unusable')
  const alternate = cached || await fallback?.(id, duration, report, onApify)
  if (alternate) {
    if (!cached) await cache?.put?.(id, duration, alternate)
    if (alternate.captionsUntil && original?.captionsUntil > alternate.captionsUntil) return original
    return alternate
  }
  if (original?.cues?.length) return original
  if (fallback) throw new AppError(503, 'Nessuna trascrizione utilizzabile per questo video. Riprova più tardi.', 'transcript_unavailable')
  throw failure || new AppError(422, 'Questo video non ha sottotitoli disponibili.', 'no_transcript')
}
