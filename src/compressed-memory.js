import { deflateRawSync, inflateRawSync } from 'node:zlib'

export function compressedMemory(now, budget = 2 * 1024 * 1024) {
  const entries = new Map()
  let bytes = 0
  function remove(key) {
    bytes -= entries.get(key)?.packed.length || 0
    entries.delete(key)
  }
  return {
    delete: remove,
    get(key) {
      const row = entries.get(key)
      if (row?.until > now()) return JSON.parse(inflateRawSync(row.packed))
      if (row) remove(key)
    },
    set(key, value, until) {
      const packed = deflateRawSync(JSON.stringify(value), { level: 1 })
      remove(key)
      if (packed.length > budget) return false
      while (entries.size >= 64 || bytes + packed.length > budget) remove(entries.keys().next().value)
      entries.set(key, { packed, until })
      bytes += packed.length
      return true
    }
  }
}
