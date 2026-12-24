import { lifetime } from './briefing-memory.js'

const minute = 60_000
// Leave room for the server's one-minute tick. Spread checks across unused
// minute slots even for channels added together or after a long downtime.
function nextCheck(channels, time, random) {
  const slots = Array.from({ length: 30 }, (_, i) => time + (45 + i) * minute)
  const loads = slots.map(slot => channels.filter(c => Math.abs(c.nextCheck - slot) < minute).length)
  const min = Math.min(...loads)
  const free = slots.filter((_, i) => loads[i] === min)
  return free[Math.floor(random() * free.length)]
}

export function due(channel, now) {
  return channel.attempt == null || (channel.nextCheck ?? channel.attempt + 45 * minute) <= now
}

// Source membership is independent of the publishing channel. Older
// checkpoints only contain channelId and represent whole-channel feeds.
export const sourcesOf = video => video.sourceIds ?? [video.channelId]

export async function scanChannel({ state, channel, manual, uploads, now, random, save, detach }) {
  const start = now()
  const knownChannel = state.videos.filter(v => sourcesOf(v).includes(channel.id))
  const initial = !channel.initialScanDone && !knownChannel.length
  const queued = knownChannel.filter(v => !v.parts || v.pending)
  const pending = new Set((channel.kind === 'playlist' ? knownChannel : queued).map(v => v.id))
  // A failed page never advances the watermark. Re-read the rolling window to
  // recover late listings, even IDs previously marked seen but never analysed.
  const since = Math.min(start - lifetime, channel.checked ?? channel.since ?? start)
  let list
  try {
    list = await uploads(channel.id, since, pending, initial)
  } catch {
    if (!state.channels.includes(channel)) return []
    channel.error = 'Fonte non raggiungibile. Riprovo al prossimo controllo.'
    channel.since = since
    channel.attempt = now()
    channel.nextCheck = nextCheck(state.channels, channel.attempt, random)
    save()
    return []
  }
  if (!state.channels.includes(channel)) return []
  const work = acceptScan({ state, channel, manual, now, random, list, since, start, initial, pending, detach })
  save()
  return work
}

export function acceptScan({ state, channel, manual, now, random, list, since, start, initial, pending = new Set(), detach }) {
  delete channel.error
  delete channel.seen
  // Only seed an empty channel once. A manual refresh, expiry or restart
  // must never give the same old issue another 48 hours.
  channel.initialScanDone = true
  const latest = initial ? list.reduce((time, v) => v.published <= start ? Math.max(time, v.published) : time, -Infinity) : undefined
  channel.checked = start
  channel.since = since
  channel.attempt = now()
  channel.nextCheck = nextCheck(state.channels, channel.attempt, random)
  for (const [id, published] of Object.entries(channel.completed || {})) {
    if (published < since) delete channel.completed[id]
  }
  const known = new Map(state.videos.map(v => [v.id, v]))
  const listed = new Set()
  const work = []
  for (const item of list) {
    if (channel.completed?.[item.id] === item.published || listed.has(item.id) || (item.published < since && item.published !== latest && !pending.has(item.id)) || item.published > now()) continue
    listed.add(item.id)
    let video = known.get(item.id)
    if (!video) {
      video = { ...item, channelId: item.channelId || channel.id, sourceIds: [channel.id] }
      state.videos.push(video)
    }
    if (!sourcesOf(video).includes(channel.id)) video.sourceIds = [...sourcesOf(video), channel.id]
    if (item.channelName) video.channelName = item.channelName
    else if (video.channelId === channel.id && channel.name) video.channelName = channel.name
    if (video.parts && !video.pending) continue
    delete video.unavailable
    if (manual || !video.retry || video.retry <= now()) work.push(video)
  }
  // An unlisted recording must never be sent to a provider. Preserve its ID
  // for public metadata revalidation on the next scan.
  if (channel.kind === 'playlist') {
    const gone = new Set([...pending].filter(id => !listed.has(id)))
    if (gone.size) detach(channel.id, gone)
  } else {
    for (const video of state.videos) {
      if (pending.has(video.id) && !listed.has(video.id) && sourcesOf(video).length === 1) video.unavailable = true
    }
  }
  state.videos.sort((a, b) => b.published - a.published)
  return work
}
