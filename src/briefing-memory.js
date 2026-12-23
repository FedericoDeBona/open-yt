import { readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { dataDir } from './config.js'

const pack = value => deflateRawSync(JSON.stringify(value), { level: 1 })
const unpack = buffer => JSON.parse(inflateRawSync(buffer))
const capacity = 1024 ** 3
const diskLimit = 500_000_000
export const lifetime = 48 * 3600_000

function allocated(path) {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat ? Math.max(stat.size, stat.blocks * 512) : 0
}

export function newsMemory({ now = Date.now, dir = dataDir, budget = capacity, disk = diskLimit } = {}) {
  const path = dir && join(dir, 'briefing.deflate')
  const temp = path && path + '.writing'
  const block = dir && statfsSync(dir).bsize
  let onDisk = 0, legacy = 0, unsaved = false
  if (path) {
    rmSync(temp, { force: true })
    legacy = allocated(join(dir, 'briefing.json'))
    onDisk = allocated(path)
  }
  const tracks = new Map()
  let snapshot, bytes = 0, captions = 0

  function trim(room) {
    for (const [key, entry] of tracks) {
      if (entry.until > now() && captions <= room) break
      captions -= entry.packed.length
      tracks.delete(key)
    }
  }

  const cache = {
    get(id, duration) {
      trim(budget - bytes)
      const entry = tracks.get(id + ':' + duration)
      if (entry) return unpack(entry.packed)
    },
    put(id, duration, track) {
      if (!track?.cues?.length || track.captionsUntil) return
      const key = id + ':' + duration
      const packed = pack(track)
      if (packed.length > budget - bytes) return
      captions -= tracks.get(key)?.packed.length || 0
      tracks.delete(key)
      trim(budget - bytes - packed.length)
      tracks.set(key, { packed, until: now() + lifetime })
      captions += packed.length
    },
    delete(id, duration) {
      const key = id + ':' + duration
      captions -= tracks.get(key)?.packed.length || 0
      tracks.delete(key)
    }
  }

  function migrate(time) {
    if (!legacy || onDisk) return
    const old = join(dir, 'briefing.json')
    const original = readFileSync(old)
    const state = JSON.parse(original)
    // Migrate atomically before scheduling work. Only retire the old file
    // after a verified lossless conversion, never on a failed checkpoint.
    persist(null, state)
    if (!unsaved && JSON.stringify(unpack(readFileSync(path))) === JSON.stringify(state) &&
        original.equals(readFileSync(old))) {
      rmSync(old)
      legacy = 0
    }
    for (const channel of state.channels) {
      channel.since = time - lifetime
      delete channel.attempt
      delete channel.checked
      delete channel.nextCheck
    }
    state.regroup = true
    persist(null, state)
    return state
  }

  function load() {
    if (snapshot) return unpack(snapshot)
    if (!path) return
    try {
      const packed = readFileSync(path)
      bytes = packed.length
      snapshot = packed
      return unpack(packed)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  // Captions are reproducible. Never evict an event or a pending task to
  // admit another item. A full snapshot leaves the last good edition intact.
  function persist(_, state) {
    const packed = pack(state)
    if (packed.length > budget) throw new Error('Memoria News esaurita')
    trim(budget - packed.length)
    bytes = packed.length
    snapshot = packed
    if (!path) return
    // Include the legacy import and BOTH versions during atomic replacement.
    // If the checkpoint cannot fit, keep working in RAM and retry next save.
    unsaved = true
    if (legacy + onDisk + Math.ceil(bytes / block) * block > disk) return
    try {
      writeFileSync(temp, packed, { mode: 0o600, flag: 'wx' })
      const size = allocated(temp)
      if (legacy + onDisk + size > disk) return
      renameSync(temp, path)
      onDisk = size
      unsaved = false
    } catch { /* The in-memory edition remains authoritative. */ }
    finally { if (unsaved) rmSync(temp, { force: true }) }
  }

  return { load, migrate, persist, cache, unsaved: () => unsaved, prune: () => trim(budget - bytes), size: () => bytes + captions }
}
