import { lifetime } from './briefing-memory.js'

const owner = key => key.split('.')[0]

export function eventStart(group, records) {
  return group.cachedAt ?? group.published ?? Math.min(...group.keys.map(key => {
    const video = records.get(owner(key))
    return video?.recoveredAt ?? video?.published ?? 0
  }))
}

// Keep the original editorial window with each published passage. A new
// draft ID, a source removal or a split must not buy another 48 hours.
// Only previously unpublished material delayed in the queue can start late.
export function pinWindows(videos, groups, firstPublication) {
  const records = new Map(videos.map(v => [v.id, v]))
  let changed = false
  for (const group of groups) {
    if (!group.eventId) continue
    const origins = new Set()
    for (const key of group.keys) {
      const start = records.get(owner(key))?.windows?.[key]
      if (start != null) origins.add(start)
    }
    let start = eventStart(group, records)
    if (origins.size) start = Math.min(...origins)
    else if (firstPublication != null && start <= firstPublication - lifetime) start = firstPublication
    if (start !== group.cachedAt) {
      group.cachedAt = start
      changed = true
    }
    for (const key of group.keys) {
      const video = records.get(owner(key))
      if (!video || video.windows?.[key] === start) continue
      video.windows ??= {}
      video.windows[key] = start
      changed = true
    }
  }
  return changed
}

// Older snapshots retired entire mixed-age events without recording which
// deadline applied. Recheck unaccounted passages once, only while the
// recording is genuinely current. Known repeats remain retired on restart.
export function restoreUntracked(video, time) {
  if (!video.retired?.length || video.unavailable || !video.parts || video.published <= time - lifetime) return false
  const tracked = video.retired.filter(key => video.windows?.[key] != null)
  if (tracked.length === video.retired.length) return false
  video.windows ??= {}
  for (const key of video.retired) video.windows[key] ??= video.published
  if (tracked.length) video.retired = tracked
  else delete video.retired
  return true
}

// Only the later source of a possible development can justify keeping a
// comparison in the retry queue. Never grant a new window to a replay.
export function awaitingChange(group, records, time) {
  const ids = new Set(group.keys.concat(group.pendingFeatureKeys || []).map(owner))
  return ids.size > 1 && [...ids].some(id => records.get(id)?.published > time - lifetime)
}
