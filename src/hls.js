import { AppError } from './state.js'

// YouTube's fragmented MP4s already contain a segment index (ISO BMFF sidx).
// Expose it to native HLS so iOS needn't scan the media to find a seek point.
export function hlsIndex(bytes, total, height = 0, track = '', lang = '') {
  // Relative HLS URLs don't inherit the manifest query. The init and media
  // ranges must refer to the same representation, even after a ticket expires.
  const params = new URLSearchParams()
  if (track) params.set('track', track)
  if (height) params.set('quality', height)
  if (lang) params.set('lang', lang)
  const suffix = params.size ? '.m4s?' + params : '.m4s'
  function invalid() {
    throw new AppError(422, 'Indice dello stream non disponibile.', 'media_index')
  }
  let init = 0
  for (let box = 0; box + 8 <= bytes.length;) {
    const size = bytes.readUInt32BE(box)
    const type = bytes.toString('latin1', box + 4, box + 8)
    const end = box + size
    if (size < 8 || end > bytes.length) invalid()
    if (type === 'moov') init = end
    if (type !== 'sidx') {
      box = end
      continue
    }

    const version = bytes[box + 8]
    const entries = box + (version === 1 ? 40 : 32)
    if (!init || version > 1 || entries > end) invalid()
    const scale = bytes.readUInt32BE(box + 16)
    const skip = version === 1 ? Number(bytes.readBigUInt64BE(box + 28)) : bytes.readUInt32BE(box + 24)
    const count = bytes.readUInt16BE(entries - 2)
    if (!scale || !count || entries + count * 12 !== end) invalid()

    let offset = end + skip
    let longest = 0
    const segments = []
    for (let entry = entries; entry < end; entry += 12) {
      // The top bit marks nested indexes, which aren't media segments.
      const length = bytes.readInt32BE(entry)
      const seconds = bytes.readUInt32BE(entry + 4) / scale
      if (length <= 0 || !seconds || offset + length > total) invalid()
      longest = Math.max(longest, seconds)
      segments.push('#EXTINF:' + seconds.toFixed(6) + ',', offset + '-' + (offset + length - 1) + suffix)
      offset += length
    }
    const playlist = [
      '#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-TARGETDURATION:' + Math.ceil(longest), '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-MAP:URI="0-' + (init - 1) + suffix + '"',
      ...segments, '#EXT-X-ENDLIST', ''
    ].join('\n')
    return { playlist, init: Buffer.from(bytes.subarray(0, init)) }
  }
  invalid()
}
