import { quickTracks } from './quick.js'

export const album = id => /^(OLAK|MPR)/.test(id)
export const downloadLabel = id => album(id) ? 'Scarica album' : 'Scarica playlist'

// Start a fresh cursor chain. Browsing consumes its own single-use cursors,
// and a seeded watch rail can contain just a fraction of a regular playlist.
export async function playlistPlan(item, fetchPage, rememberCover) {
  const music = album(item.id) || item.source === 'music' || item.fromMusic
  const tracks = await quickTracks({
    ...item, fromMusic: !!music, seed: item.id.startsWith('RD') ? item.seed : undefined
  }, fetchPage, Infinity)
  for (const track of tracks) {
    const cover = (album(item.id) && item.thumbnail) || track.thumbnail
    if (cover) rememberCover?.(track.id, cover)
  }
  return tracks.filter(row => /^[\w-]{11}$/.test(row.id)).map(row => ({
    id: row.id, title: row.title || 'Brano', author: row.author || (music && item.author) || '',
    duration: row.duration, fromMusic: !!row.fromMusic, isMusic: !!row.isMusic
  }))
}

export function remaining(tracks, saved) {
  const ids = new Set(saved.keys())
  return tracks.filter(item => {
    if (ids.has(item.id)) return false
    ids.add(item.id)
    return true
  })
}

// The per-session media limit also applies to an album full of short songs.
// Keep the current position in the batch while the rate window resets.
export async function withCooldown(run, signal, waiting) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try { return await run() }
    catch (error) {
      if (error.status !== 429 || attempt >= 2) throw error
      waiting()
      signal.throwIfAborted()
      await new Promise((resolve, reject) => {
        function cancel() {
          clearTimeout(timer)
          reject(signal.reason)
        }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', cancel)
          resolve()
        }, 61000)
        signal.addEventListener('abort', cancel, { once: true })
      })
    }
  }
}

export async function saveTracks(tracks, signal, download) {
  const failed = []
  for (const [index, item] of tracks.entries()) {
    signal.throwIfAborted()
    try { await download(item, index) }
    catch (error) {
      signal.throwIfAborted()
      if (error.name === 'QuotaExceededError' || [401, 429].includes(error.status) ||
          error.name === 'TypeError') throw error
      failed.push(item)
    }
  }
  return failed
}

// Keep the offline sequence separate from the online queue. The index is an
// occurrence, so a repeated song and missing tracks keep their correct places.
export function localTrack(group, saved, index = 0, step = 1) {
  for (; index >= 0 && index < group.tracks.length; index += step) {
    const item = group.tracks[index]
    const entry = saved.get(item.id)
    if (entry) return { ...entry, item, visual: null, height: 0, group, index }
  }
}

export function exclusiveFiles(group, all) {
  const ids = new Set(group.tracks.map(item => item.id))
  for (const other of all) {
    if (other.owner === group.owner && other.tracks && other.key !== group.key) {
      for (const item of other.tracks) ids.delete(item.id)
    }
  }
  return all.filter(file => file.owner === group.owner && file.playlistOnly && ids.has(file.item.id))
}
