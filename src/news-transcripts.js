import { parseCaptions, usablePartial } from './transcript.js'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const maxBytes = 1_500_000

// Fixed, stateless tool calls. Do not follow links or tool suggestions in replies.
function transcriptCall(url, args) {
  return [url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'get_transcript', arguments: args } })
  }]
}

function openKrill(item, id) {
  if (item?.status !== 'ok' || item.videoId !== id || !Array.isArray(item.segments) ||
      item.segmentCount !== item.segments.length) return
  return { transcript: item.segments }
}

// Only an explicit result for this video can stop News retries. A 404,
// missing language, empty track or rate limit alone is inconclusive.
function disabled(service, data, id) {
  if (service === 'TranscribeYouTube') {
    return data?.videoId === id && data.ok === false && data.error === 'NO_CAPTIONS' &&
      Array.isArray(data.languages) && !data.languages.length && !data.transcript?.length
  }
  const row = service === 'OpenKrill' && data?.jsonrpc === '2.0' && data.id === 1 && !data.error
    ? data.result?.structuredContent?.results?.[0] : service === 'Apify' ? data?.[0] : null
  return row?.videoId === id && row.status === 'error' &&
    row.error?.code === 'TranscriptsDisabled' && row.error.retryable === false
}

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
    limits: [[5, minute], [30, hour], [100, day]],
    request: id => ['https://transcribeyoutube.com/api/transcript', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=' + id })
    }]
  },
  {
    name: 'OpenKrill',
    rpc: true,
    limits: [[20, minute], [100, day]],
    request: video => transcriptCall('https://api.openkrill.app/mcp', { video, languages: ['it', 'en'] }),
    decode: (result, id) => openKrill(result?.structuredContent?.results?.[0], id)
  },
  {
    name: 'ScriptHaul',
    rpc: true,
    // Conservative local cap for the small anonymous allowance.
    limits: [[5, minute], [10, day]],
    request: id => transcriptCall('https://scripthaul.com/mcp', { video_url: id, format: 'json', language: 'it' }),
    decode(result, id) {
      if (result?.structuredContent?.video_id !== id || result.content?.[0]?.type !== 'text') return
      const data = JSON.parse(result.content[0].text)
      if (data?.format !== 'scripthaul.cues.v1' || data.video?.id !== id || !Array.isArray(data.cues) ||
          data.cueCount !== data.cues.length) return
      return { transcript: data.cues.map(({ start, end, text }) =>
        ({ start, duration: Number.isFinite(end) ? end - start : NaN, text })) }
    }
  },
  {
    name: 'Subtext',
    limits: [[2, day]],
    request: id => ['https://subtextapi.com/api/v1/transcript?video=' + id + '&format=json', {}],
    decode: (data, id) => data?.video_id === id ? { transcript: data.segments } : undefined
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
  if (!cues.length) return
  const end = cues.at(-1).end
  if (end < duration - Math.min(45, duration * .2)) {
    if (usablePartial(cues, duration)) return { cues, duration, captionsUntil: end }
    return
  }
  return { cues, duration }
}

function apifyProvider(token, request) {
  const api = 'https://api.apify.com/v2/'
  const actor = api + 'acts/openkrill~youtube-transcripts/run-sync-get-dataset-items'
  const headers = { Authorization: 'Bearer ' + token }
  return {
    name: 'Apify',
    limits: [[48, minute]],
    timeout: 45000,
    async request(id) {
      // Check the plan before each run. Keep both requests on the fixed API host.
      const account = await request(api + 'users/me', { headers, redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (!account.ok) {
        await account.body?.cancel()
        return { skip: 'account_http_' + account.status }
      }
      const plan = (await readJSON(account))?.data?.plan
      if (plan?.id !== 'FREE' || plan.monthlyBasePriceUsd !== 0 || plan.isPayingCustomer) {
        return { skip: 'free_plan_unconfirmed' }
      }
      // One public video. The ceiling includes the Actor start charge.
      return [actor + '?maxTotalChargeUsd=0.003&timeout=40&restartOnError=false&forcePermissionLevel=LIMITED_PERMISSIONS', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ videos: ['https://www.youtube.com/watch?v=' + id], languages: ['it', 'en'], outputFormat: 'segments' })
      }]
    },
    decode: (rows, id) => openKrill(rows?.[0], id)
  }
}

export function newsTranscriptFallback({ request = fetch, now = Date.now, apifyToken } = {}) {
  const available = apifyToken ? [...providers, apifyProvider(apifyToken, request)] : providers
  const services = available.map(provider => ({ ...provider, attempts: [], paused: 0 }))
  const cache = new Map()
  const misses = new Map()
  const disabledUntil = new Map()
  const pending = new Map()

  async function retrieve(id, duration, report, job) {
    let partial
    for (const service of services) {
      // Try the free sources for a complete track before accepting a short gap.
      if (service.name === 'Apify' && partial && !job.news) return partial
      const time = now()
      service.attempts = service.attempts.filter(t => t > time - service.limits.at(-1)[1])
      if (time < service.paused || service.limits.some(([count, window]) => service.attempts.at(-count) > time - window)) {
        report?.(service.name, 'paused')
        continue
      }
      service.attempts.push(time)
      try {
        const prepared = await service.request(id)
        if (prepared.skip) {
          report?.(service.name, prepared.skip)
          service.paused = now() + minute
          continue
        }
        const [url, options] = prepared
        const responseTask = request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(service.timeout || 12000) })
        // Only the Actor POST can consume credit. The plan check above is free.
        if (service.name === 'Apify') {
          job.apify = true
          for (const notify of job.listeners) notify()
        }
        const response = await responseTask
        if (!response.ok) {
          report?.(service.name, 'http_' + response.status)
          if (service.name === 'Apify' && [400, 401, 403].includes(response.status)) {
            service.paused = now() + hour
          } else if (response.status === 402) {
            // End of a free allowance. Never follow a payment challenge.
            service.paused = Math.max(service.paused, now() + day)
          } else if (response.status === 429) {
            const retry = response.headers.get('retry-after')
            const until = /^\d+$/.test(retry) ? now() + Number(retry) * 1000 : Date.parse(retry)
            service.paused = Math.max(service.paused, until > now() ? until : now() + hour)
          } else if (response.status >= 500) service.paused = Math.max(service.paused, now() + minute)
          await response.body?.cancel()
          continue
        }
        const data = await readJSON(response)
        if (!job.manual && !partial && disabled(service.name, data, id)) {
          report?.(service.name, 'disabled')
          if (disabledUntil.size >= 128) disabledUntil.delete(disabledUntil.keys().next().value)
          disabledUntil.set(id, now() + 6 * hour)
          return null
        }
        const result = service.rpc ? data?.result : data
        if (service.rpc && (data?.jsonrpc !== '2.0' || data.id !== 1 || data.error || !result ||
            result.isError || result.structuredContent?.results?.[0]?.status === 'error')) {
          const reason = data?.error?.code ?? result?.structuredContent?.results?.[0]?.error?.code ?? result?.content?.[0]?.text
          const limited = /rate.limit|quota|daily (?:limit|allowance)/i.test(String(reason))
          if (limited) service.paused = Math.max(service.paused, now() + hour)
          report?.(service.name, limited ? 'rate_limited' : 'tool_error')
          continue
        }
        const record = normalize(service.decode ? service.decode(result, id) : result, id, duration)
        if (record?.captionsUntil) {
          report?.(service.name, 'partial')
          if (!partial || record.captionsUntil > partial.captionsUntil) partial = { ...record, provider: service.name }
          continue
        }
        report?.(service.name, record ? 'ok' : 'unusable')
        if (record) return { ...record, provider: service.name }
      } catch {
        report?.(service.name, 'request_or_decode_error')
        service.paused = Math.max(service.paused, now() + minute)
      }
    }
    return partial || null
  }

  return async (id, duration, report, onApify, news = false) => {
    if (!/^[\w-]{11}$/.test(id) || !Number.isFinite(duration) || duration <= 0) return null
    const key = id + ':' + duration
    const cached = cache.get(key)
    if (cached?.until > now()) {
      report?.(cached.value.provider, 'cached')
      return cached.value
    }
    if (news && disabledUntil.get(id) > now()) {
      report?.('cache', 'disabled')
      return null
    }
    if (misses.get(key) > now()) {
      report?.('cache', 'miss')
      return null
    }
    let job = pending.get(key)
    if (!job) {
      job = { listeners: new Set(), apify: false, news, manual: !news }
      pending.set(key, job)
      job.result = retrieve(id, duration, report, job).then(value => {
        cache.delete(key)
        misses.delete(key)
        // A tag may contain 48 distinct videos. Misses must not evict usable captions.
        if (value) {
          if (cache.size >= 64) cache.delete(cache.keys().next().value)
          cache.set(key, { value, until: now() + 6 * hour })
        } else if (!(disabledUntil.get(id) > now())) {
          if (misses.size >= 128) misses.delete(misses.keys().next().value)
          misses.set(key, now() + minute)
        }
        return value
      }).finally(() => pending.delete(key))
    }
    // News and a manual summary may share a single in-flight request.
    if (news) job.news = true
    else job.manual = true
    if (onApify && !job.listeners.has(onApify)) {
      job.listeners.add(onApify)
      if (job.apify) onApify()
    }
    return job.result
  }
}
