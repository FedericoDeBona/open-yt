// Use the centre of each interval. Horizontal tangents between adjacent
// samples smooth the silhouette without overshooting YouTube's peaks.
export function replayPath(segments) {
  let path = 'M0 100'
  let x = 0, y = 0
  for (const [start, end, intensity] of segments) {
    const nextX = (start + end) / 2
    const nextY = Math.round(95 - intensity * 92)
    const mid = (x + nextX) / 2
    path += x ? ` C${mid} ${y} ${mid} ${nextY} ${nextX} ${nextY}` : ` V${nextY} H${nextX}`
    x = nextX
    y = nextY
  }
  return path + ' H' + segments.at(-1)[1] + ' V100 Z'
}

export function createReplayCurve(seek, audio) {
  const ns = 'http://www.w3.org/2000/svg'
  const curve = document.createElementNS(ns, 'svg')
  curve.id = 'replay-curve'
  curve.setAttribute('aria-hidden', 'true')
  curve.setAttribute('preserveAspectRatio', 'none')
  const path = document.createElementNS(ns, 'path')
  curve.append(path)
  function scale() {
    if (curve.isConnected && Number.isFinite(audio.duration) && audio.duration > 0) {
      curve.setAttribute('viewBox', '0 0 ' + audio.duration + ' 100')
    }
  }
  audio.addEventListener('durationchange', scale)
  return segments => {
    curve.remove()
    seek.removeAttribute('aria-description')
    if (!segments?.length) return
    path.setAttribute('d', replayPath(segments))
    curve.setAttribute('viewBox', '0 0 ' + segments.at(-1)[1] + ' 100')
    seek.before(curve)
    scale()
    const [start] = segments.reduce((peak, row) => row[2] > peak[2] ? row : peak)
    seek.setAttribute('aria-description', 'Tratto più rivisto a partire dal secondo ' + Math.floor(start))
  }
}
