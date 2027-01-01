// Fetch only known image hosts. Signed artwork stays in this request, never
// in the local download record or a server-side image cache.
function customCover(value, id) {
  if (typeof value !== 'string' || value.length > 4096) return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (['lh3.googleusercontent.com', 'yt3.googleusercontent.com', 'yt3.ggpht.com'].includes(url.hostname) ||
      (url.hostname === 'music.youtube.com' && url.pathname.startsWith('/image/')) ||
      (url.hostname === 'i.ytimg.com' && url.pathname.startsWith('/vi/' + id + '/') &&
        !/\/(?:mq|hq|sd|maxres)?default\.jpg$/.test(url.pathname))) return url.href
}

const limit = 2 * 1024 * 1024
export async function downloadCover(id, thumbnail, signal) {
  const base = 'https://i.ytimg.com/vi/' + id + '/'
  const sources = [customCover(thumbnail, id), base + 'maxresdefault.jpg', base + 'hqdefault.jpg']
  for (const url of sources.filter(Boolean)) {
    if (signal.aborted) return
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]) })
      const type = response.headers.get('content-type')?.split(';')[0]
      if (!response.ok || !response.body || !['image/jpeg', 'image/png', 'image/webp'].includes(type) ||
          Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel()
        continue
      }
      const chunks = []
      let size = 0
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > limit) break
        chunks.push(chunk)
      }
      if (size && size <= limit) return { type, data: Buffer.concat(chunks) }
    } catch { /* Missing high-resolution artwork can have a smaller version. */ }
  }
}
