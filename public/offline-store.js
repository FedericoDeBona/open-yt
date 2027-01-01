// Store bounded chunks so a long video never has to fit in memory. The
// service worker and the page share this database, including on cold start.
const chunkSize = 1024 * 1024
let opening

async function transaction(stores, mode, run) {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('nannitube-downloads', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('items', { keyPath: 'key' })
      request.result.createObjectStore('chunks')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.onclose = () => { opening = null }
      resolve(request.result)
    }
  })
  const db = await opening
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    tx.onabort = () => reject(tx.error)
    const result = run(tx)
    tx.oncomplete = () => resolve(result?.result)
  })
}

const read = (store, key) => transaction(store, 'readonly', tx => tx.objectStore(store).get(key))
export const entries = () => transaction('items', 'readonly', tx => tx.objectStore('items').getAll())
export const saveEntry = entry => transaction('items', 'readwrite', tx => tx.objectStore('items').put(entry))

export function removeEntry(key) {
  return removeEntries([key])
}

export function removeEntries(keys) {
  return transaction(['items', 'chunks'], 'readwrite', tx => {
    for (const key of keys) {
      tx.objectStore('items').delete(key)
      tx.objectStore('chunks').delete(IDBKeyRange.bound([key], [key, []]))
    }
  })
}

export async function writeTrack(response, kind, write, progress) {
  const size = Number(response.headers.get('content-length'))
  const range = response.headers.get('content-range')
  const type = response.headers.get('content-type')?.split(';')[0]
  if (!response.ok || !response.body || !Number.isSafeInteger(size) || size <= 0 ||
      (response.status === 206 && range !== 'bytes 0-' + (size - 1) + '/' + size) ||
      !['mp4', 'webm'].some(ext => type === (kind === 'audio' ? 'audio/' : 'video/') + ext)) {
    await response.body?.cancel()
    throw new Error('Formato non disponibile per il download.')
  }
  progress(0, size)
  const reader = response.body.getReader()
  let offset = 0, index = 0, used = 0
  let chunk = new Uint8Array(Math.min(size, chunkSize))
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (offset + value.length > size) throw new Error('Dimensione del file non valida.')
      for (let cursor = 0; cursor < value.length;) {
        const amount = Math.min(chunk.length - used, value.length - cursor)
        chunk.set(value.subarray(cursor, cursor + amount), used)
        used += amount
        offset += amount
        cursor += amount
        if (used === chunk.length) {
          await write(index++, chunk)
          chunk = new Uint8Array(Math.min(size - offset, chunkSize))
          used = 0
        }
      }
      progress(offset, size)
    }
    if (offset !== size) throw new Error('Download incompleto. Riprova.')
    return { type, size }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export function storeTrack(key, kind, response, progress) {
  return writeTrack(response, kind, (index, chunk) => transaction('chunks', 'readwrite',
    tx => tx.objectStore('chunks').put(chunk, [key, kind, index])), progress)
}

export function byteRange(header, size) {
  if (header === null) return [0, size - 1]
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? [start, end] : null
}

export async function localMedia(request, key, kind) {
  const entry = await read('items', key)
  if (!entry?.ready || !entry[kind]) return new Response(null, { status: 404 })
  const { type, size } = entry[kind]
  const range = request.headers.get('range')
  const bounds = byteRange(range, size)
  if (!bounds) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
  const [start, end] = bounds
  const headers = {
    'Accept-Ranges': 'bytes', 'Content-Type': type, 'Cache-Control': 'no-store',
    'Content-Length': String(end - start + 1)
  }
  if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  let index = Math.floor(start / chunkSize)
  const stream = request.method === 'HEAD' ? null : new ReadableStream({
    async pull(controller) {
      const base = index * chunkSize
      const part = await read('chunks', [key, kind, index++])
      if (!part) throw new Error('File locale incompleto.')
      controller.enqueue(part.subarray(Math.max(0, start - base), end + 1 - base))
      if (base + part.length > end) controller.close()
    }
  })
  return new Response(stream, { headers, status: range ? 206 : 200 })
}
