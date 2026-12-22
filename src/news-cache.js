import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { read, write } from './state.js'

// The byte budget includes the encoded payload, key, expiry and JSON framing.
// Keep entries compressed even in memory. Inflate only the requested video.
export function newsCache({ load = read, persist = write, limit = 256 * 1024, now = Date.now } = {}) {
  const file = 'news-cache.json'
  const entries = new Map()
  const maxRaw = 32768
  let bytes = 2, dirty = false
  const hash = key => createHash('sha256').update('facts-v1:' + key).digest('base64url')
  function remove(key) {
    const row = entries.get(key)
    if (!row) return
    bytes -= row.size
    entries.delete(key)
    dirty = true
  }
  function insert(key, expires, data) {
    if (!/^[\w-]{43}$/.test(key) || !Number.isSafeInteger(expires) || expires <= now() ||
        typeof data !== 'string' || data.length > maxRaw) return
    const size = Buffer.byteLength(JSON.stringify([key, expires, data])) + 1
    if (size > limit - 2) return
    remove(key)
    while (bytes + size > limit || entries.size >= 320) remove(entries.keys().next().value)
    entries.set(key, { expires, data, size })
    bytes += size
  }
  try {
    for (const row of load(file) || []) if (Array.isArray(row)) insert(row[0], row[1], row[2])
  } catch { /* Optional, disposable cache. */ }
  dirty = false
  return {
    get(id) {
      const key = hash(id), row = entries.get(key)
      if (!row) return
      if (row.expires > now()) {
        try {
          const value = JSON.parse(inflateRawSync(Buffer.from(row.data, 'base64'), { maxOutputLength: maxRaw }))
          if (value?.record && Array.isArray(value.clips)) return { expires: row.expires, value }
        } catch { /* Rebuild a corrupt entry from public sources. */ }
      }
      remove(key)
    },
    set(id, { expires, value }) {
      const raw = JSON.stringify(value)
      if (Buffer.byteLength(raw) > maxRaw) return
      insert(hash(id), expires, deflateRawSync(raw, { level: 3 }).toString('base64'))
      dirty = true
    },
    flush() {
      for (const [key, row] of entries) if (row.expires <= now()) remove(key)
      if (!dirty) return
      try {
        persist(file, Array.from(entries, ([key, row]) => [key, row.expires, row.data]))
        dirty = false
      } catch { /* An unwritable cache must never prevent publication. */ }
    }
  }
}
