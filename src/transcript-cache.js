import { mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, brotliDecompress, constants } from 'node:zlib'
import { dataDir } from './config.js'

const compress = promisify(brotliCompress)
const decompress = promisify(brotliDecompress)
const week = 7 * 86400000
const maxRaw = 4 * 1024 * 1024
const valid = /^[\w-]{11}$/

// One writer in this process. File mtimes determine expiry even after a restart.
// Cache errors must never prevent playback, a manual summary or a News refresh.
export function transcriptCache({ dir = join(dataDir, 'captions'), limit = 32 * 1024 * 1024,
  reserve = 256 * 1024 * 1024, now = Date.now } = {}) {
  const entries = new Map()
  const path = id => join(dir, id + '.br')
  let used = 0

  async function discard(id) {
    await rm(path(id), { force: true })
    used -= entries.get(id).bytes
    entries.delete(id)
  }

  async function trim(incoming = 0) {
    for (const [id, entry] of entries) {
      if (used + incoming <= limit && entry.until > now()) break
      await discard(id)
    }
  }

  async function init() {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await rm(join(dir, '.writing'), { force: true })
    const files = []
    for (const name of await readdir(dir)) {
      if (!/^[\w-]{11}\.br$/.test(name)) continue
      const info = await stat(join(dir, name))
      files.push({ id: name.slice(0, -3), until: info.mtimeMs + week, bytes: Math.max(info.size, info.blocks * 512) })
    }
    for (const entry of files.sort((a, b) => a.until - b.until)) {
      entries.set(entry.id, entry)
      used += entry.bytes
    }
    await trim()
  }

  let queue = init().catch(() => {})
  function run(task) {
    queue = queue.then(task).catch(() => undefined)
    return queue
  }

  function get(id, duration) {
    return run(async () => {
      const entry = entries.get(id)
      if (!entry || !Number.isFinite(duration) || duration <= 0) return
      if (entry.until <= now()) return discard(id)
      try {
        const raw = await decompress(await readFile(path(id)), { maxOutputLength: maxRaw })
        const [seconds, provider, lines] = JSON.parse(raw)
        if (!Number.isFinite(seconds) || Math.abs(seconds - duration) > 2 || !lines?.length) return discard(id)
        const cues = lines.map(([start, end, text]) => ({ start, end, text }))
        if (cues.some(c => !Number.isFinite(c.start) || !Number.isFinite(c.end) || typeof c.text !== 'string')) return discard(id)
        return { cues, duration, provider }
      } catch {
        await discard(id)
      }
    })
  }

  function put(id, duration, video) {
    if (!valid.test(id) || !Number.isFinite(duration) || duration <= 0 || !video?.cues?.length || video.captionsUntil) return
    return run(async () => {
      if (entries.has(id) && entries.get(id).until > now()) return
      const lines = video.cues.map(({ start, end, text }) => [start, end, text])
      const raw = Buffer.from(JSON.stringify([duration, video.provider || 'YouTube', lines]))
      if (raw.length > maxRaw) return
      const packed = await compress(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
      const { bsize, bavail } = await statfs(dir)
      const bytes = Math.ceil(packed.length / bsize) * bsize
      if (bytes > limit || bavail * bsize < reserve + bytes) return
      await trim(bytes)
      const temp = join(dir, '.writing')
      try {
        await writeFile(temp, packed, { mode: 0o600, flag: 'wx' })
        await rename(temp, path(id))
        entries.set(id, { bytes, until: now() + week })
        used += bytes
      } finally {
        await rm(temp, { force: true })
      }
    })
  }

  return { get, put, prune: () => run(() => trim()) }
}
