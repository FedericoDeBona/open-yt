// The video and the audible clock are separate. Step from the picture and
// let the normal seek path move both tracks, including during key repeat.
export function frameTime(time, direction, fps, duration) {
  const step = 1 / (Number.isFinite(fps) && fps > 0 ? fps : 30)
  return Math.max(0, Math.min(time + direction * step, duration - step / 2))
}

// Estimate the cadence when the stream doesn't advertise it. Only sample a
// short run, and never measure across a seek or a source change.
export function sampleFrameRate(video, report) {
  if (!video.requestVideoFrameCallback) return
  let pending
  function stop() {
    if (pending != null) video.cancelVideoFrameCallback(pending)
    pending = null
  }
  video.addEventListener('playing', () => {
    stop()
    let first
    function sample(_, frame) {
      pending = null
      first ??= frame
      const elapsed = frame.mediaTime - first.mediaTime
      const count = frame.presentedFrames - first.presentedFrames
      if (elapsed > 0 && count > 0) report(count / elapsed)
      if (count < 12 && !video.paused) pending = video.requestVideoFrameCallback(sample)
    }
    pending = video.requestVideoFrameCallback(sample)
  })
  for (const name of ['seeking', 'pause', 'emptied', 'loadstart']) video.addEventListener(name, stop)
}

export function previewTile(board, seconds) {
  const index = Math.max(0, Math.min(board.count - 1, Math.floor(seconds / board.interval)))
  const page = Math.floor(index / (board.columns * board.rows))
  return {
    url: board.url.replace('$M', page),
    x: index % board.columns * board.width,
    y: Math.floor(index / board.columns) % board.rows * board.height
  }
}

export function seekPreview(seek, hint, video, durationText) {
  const canvas = hint.querySelector('canvas')
  const label = hint.querySelector('span')
  let board, tile, sheet, timer, dragging = false

  function paint() {
    if (!tile || sheet?.src !== tile.url || !sheet.complete || !sheet.naturalWidth) return
    const { width, height } = board
    if (tile.x + width > sheet.naturalWidth || tile.y + height > sheet.naturalHeight) return
    canvas.getContext('2d').drawImage(sheet, tile.x, tile.y, width, height, 0, 0, width, height)
    canvas.hidden = false
  }

  function show(fraction) {
    const seconds = fraction * seek.max
    label.textContent = durationText(seconds)
    hint.style.setProperty('--pos', fraction * 100 + '%')
    hint.hidden = false
    if (!board) return
    const previous = tile
    tile = previewTile(board, seconds)
    if (tile.url === previous?.url) {
      if (tile.x !== previous.x || tile.y !== previous.y) paint()
      return
    }
    clearTimeout(timer)
    canvas.hidden = true
    if (sheet?.src === tile.url) return paint()
    // Skip sheets crossed in passing. Moving within a sheet stays instant.
    timer = setTimeout(() => {
      sheet = new Image()
      sheet.referrerPolicy = 'no-referrer'
      sheet.onload = paint
      sheet.src = tile.url
    }, 45)
  }
  function hide() {
    clearTimeout(timer)
    dragging = false
    tile = null
    hint.hidden = true
    canvas.hidden = true
  }
  function setBoard(value) {
    hide()
    board = value
    sheet = null
    if (board) {
      canvas.width = board.width
      canvas.height = board.height
    }
  }
  for (const name of ['emptied', 'loadstart']) video.addEventListener(name, () => setBoard(null))
  seek.addEventListener('pointerdown', () => {
    if (seek.disabled) return
    dragging = true
    show(seek.value / seek.max)
  })
  seek.addEventListener('pointermove', e => {
    if (seek.disabled || dragging || e.pointerType !== 'mouse') return
    const box = seek.getBoundingClientRect()
    const fraction = (e.clientX - box.left - 6.5) / Math.max(1, box.width - 13)
    show(Math.max(0, Math.min(1, fraction)))
  })
  seek.addEventListener('input', () => show(seek.value / seek.max))
  seek.addEventListener('pointerleave', () => { if (!dragging) hide() })
  for (const name of ['pointercancel', 'pointerup', 'change', 'blur']) seek.addEventListener(name, hide)
  window.addEventListener('blur', hide)
  return setBoard
}
