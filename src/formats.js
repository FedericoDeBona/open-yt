// The base formats also work with the fMP4 index used by native HLS.
// Only direct requests can opt into additional browser-supported codecs.
const formats = {
  aac: ['audio/mp4', 'mp4a'],
  opus: ['audio/webm', 'opus'],
  avc: ['video/mp4', 'avc1'],
  av1: ['video/mp4', 'av01'],
  vp9: ['video/webm', 'vp9', 'vp09'],
  vp9mp4: ['video/mp4', 'vp09', 'vp9'],
  hevc: ['video/mp4', 'hvc1', 'hev1']
}

export function codecProfile(mode, requested) {
  const extra = mode === 'audio' ? ['opus'] : mode === 'visual' ? ['av1', 'vp9', 'vp9mp4', 'hevc'] : []
  const names = typeof requested === 'string' ? requested.split(',') : []
  return extra.filter(codec => names.includes(codec)).join(',')
}

function choices(mode, profile) {
  const base = mode === 'audio' ? 'aac' : 'avc'
  return [base, ...codecProfile(mode, profile).split(',').filter(Boolean)].map(key => formats[key])
}

export function streamSelection(info, mode, profile, height = 0) {
  const combined = mode === 'video'
  const candidates = combined ? info.streaming_data?.formats : info.streaming_data?.adaptive_formats
  const allowed = choices(mode, profile)
  const audio = mode === 'audio'
  const compatible = (candidates || []).filter(f => {
    if (f.is_type_otf || f.drm_families?.length || f.drm_track_type) return false
    if (audio ? (!f.has_audio || f.has_video) : (!f.has_video || !!f.has_audio !== combined)) return false
    const mime = f.mime_type || ''
    if (combined && !mime.includes('mp4a')) return false
    return allowed.some(([type, ...codecs]) => mime.startsWith(type) && codecs.some(c => mime.includes(c)))
  })
  const bitrate = f => f.bitrate || f.average_bitrate || 0
  if (audio) {
    const format = compatible.sort((a, b) => Number(!!b.is_original) - Number(!!a.is_original) || bitrate(b) - bitrate(a))[0]
    return { format }
  }
  compatible.sort((a, b) => b.height - a.height || (b.fps || 0) - (a.fps || 0) || bitrate(b) - bitrate(a))
  const qualities = [...new Set(compatible.map(f => f.height).filter(h => Number.isInteger(h) && h > 0))]
  // Fallback sources may lack the selected resolution. Keep the highest
  // frame rate and bitrate at or below it, or use the smallest available.
  const ceiling = height ? Math.max(height, qualities.at(-1) || 0) : Infinity
  return { format: compatible.find(f => f.height <= ceiling) || compatible[0], qualities }
}

// yt-dlp returns the available representations in its metadata. Apply the
// same codec/container pairing and ordering instead of taking its default.
export function extractedSelection(result, mode, profile, height = 0) {
  const candidates = (result.formats || [result]).filter(f =>
    f.protocol === 'https' && f.url && !f.has_drm && ['mp4', 'm4a', 'webm'].includes(f.ext)
  ).map(f => {
    const has_video = !!f.vcodec && f.vcodec !== 'none'
    const has_audio = !!f.acodec && f.acodec !== 'none'
    return {
      source: f, has_video, has_audio, height: f.height, fps: f.fps, bitrate: f.tbr || f.abr || f.vbr,
      is_original: /\boriginal\b/i.test(f.format_note || ''),
      mime_type: (has_video ? 'video/' : 'audio/') + (f.ext === 'm4a' ? 'mp4' : f.ext) +
        '; codecs="' + [f.vcodec, f.acodec].join(', ') + '"'
    }
  })
  const { format, qualities } = streamSelection({ streaming_data: { formats: candidates, adaptive_formats: candidates } }, mode, profile, height)
  return { format: format?.source, qualities }
}
