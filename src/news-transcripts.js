import { parseCaptions } from './transcript.js'

const minute = 60_000
const hour = 60 * minute
const maxBytes = 1_500_000

// Public News videos only. Never pass account headers, signed caption URLs,
// cookies, interests or any paid credentials to these anonymous endpoints.
const providers = [
  {
    name: 'FreeTranscriptAPI',
    limits: [[20, hour]],
    request: id => ['https://api.freetranscriptapi.com/v1/transcript?video_url=' + id, {}]
  },
  {
    name: 'TranscribeYouTube',
    limits: [[5, minute], [30, hour], [100, 24 * hour]],
    request: id => ['https://transcribeyoutube.com/api/transcript', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=' + id })
    }]
  }
]

async function readJSON(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) return null
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

function normalize(data, id, duration) {
  if (!data || data.ok === false || (data.videoId && data.videoId !== id) ||
      !Array.isArray(data.transcript) || !data.transcript.length || data.transcript.length > 20000) return
  const events = []
  let last = -1
  for (const row of data.transcript) {
    const start = row?.start
    const length = row?.duration ?? row?.dur
    if (!Number.isFinite(start) || start < 0 || start < last || !Number.isFinite(length) ||
        length <= 0 || start + length > duration + 10 || typeof row.text !== 'string') return
    last = start
    events.push({ tStartMs: start * 1000, dDurationMs: length * 1000, segs: [{ utf8: row.text }] })
  }
  const cues = parseCaptions(events)
  if (!cues.length || cues.at(-1).end < duration - Math.min(45, duration * .2)) return
  return { cues, duration }
}

export function newsTranscriptFallback({ request = fetch, now = Date.now } = {}) {
  const services = providers.map(provider => ({ ...provider, attempts: [], paused: 0 }))
  const cache = new Map()
  const pending = new Map()

  async function retrieve(id, duration) {
    for (const service of services) {
      const time = now()
      if (time < service.paused) continue
      service.attempts = service.attempts.filter(t => t > time - service.limits.at(-1)[1])
      if (service.limits.some(([count, window]) => service.attempts.at(-count) > time - window)) continue
      service.attempts.push(time)
      try {
        const [url, options] = service.request(id)
        const response = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000) })
        if (!response.ok) {
          if (response.status === 429) {
            const retry = response.headers.get('retry-after')
            const until = /^\d+$/.test(retry) ? now() + Number(retry) * 1000 : Date.parse(retry)
            service.paused = until > now() ? until : now() + hour
          } else if (response.status >= 500) service.paused = now() + minute
          await response.body?.cancel()
          continue
        }
        const record = normalize(await readJSON(response), id, duration)
        if (record) return { ...record, provider: service.name }
      } catch {
        service.paused = Math.max(service.paused, now() + minute)
      }
    }
    return null
  }

  return async (id, duration) => {
    if (!/^[\w-]{11}$/.test(id) || !Number.isFinite(duration) || duration <= 0) return null
    const key = id + ':' + duration
    const cached = cache.get(key)
    if (cached?.until > now()) return cached.value
    if (!pending.has(key)) {
      pending.set(key, retrieve(id, duration).then(value => {
        cache.delete(key)
        if (cache.size >= 32) cache.delete(cache.keys().next().value)
        cache.set(key, { value, until: now() + (value ? 6 * hour : minute) })
        return value
      }).finally(() => pending.delete(key)))
    }
    return pending.get(key)
  }
}
