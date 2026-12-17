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

export async function getCaptions(id, info, request = fetch) {
  const tracks = [...(info.captions?.caption_tracks || [])].sort((a, b) => rank(a) - rank(b))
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
