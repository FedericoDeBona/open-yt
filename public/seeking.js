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

function chapterMask(chapters, duration) {
  const gaps = chapters.slice(1).map(({ start }, i) => {
    // Narrow the gap for very short chapters so they still have a visible bar.
    const space = Math.min(start - chapters[i].start, (chapters[i + 2]?.start ?? duration) - start)
    const x = 100 * start / duration + '%'
    const half = 'min(1.75px, ' + 25 * space / duration + '%)'
    const left = 'calc(' + x + ' - ' + half + ')'
    const right = 'calc(' + x + ' + ' + half + ')'
    return '#000 ' + left + ',transparent ' + left + ' ' + right + ',#000 ' + right
  })
  return 'linear-gradient(to right,' + gaps.join(',') + ')'
}

// Keep the native slider for dragging and keyboard input. Only a stationary
// press near a boundary should land on the exact time supplied by YouTube.
export function chapterBar(seek, button, controls, jump, durationText) {
  const select = controls.setting(button, [], jump)
  let rows, duration, current, press
  let chapters = []

  function set(data) {
    rows = data
    duration = -1
    press = null
  }
  function at(time) {
    return chapters.findLast(row => row.start <= time)
  }
  function update(time, total) {
    const changed = !Object.is(total, duration)
    if (changed) {
      duration = total
      chapters = rows?.length > 1 && Number.isFinite(total) && rows.at(-1).start < total ? rows : []
      if (chapters.length) seek.parentElement.style.setProperty('--chapters', chapterMask(chapters, total))
      else seek.parentElement.style.removeProperty('--chapters')
      button.hidden = !chapters.length
    }
    button.disabled = seek.disabled
    const chapter = at(time)
    if (changed || chapter !== current) {
      current = chapter
      const options = changed ? chapters.map(({ start, title }) => [start, title, durationText(start) + ' · ' + title]) : undefined
      select(chapter?.start, options)
      if (chapter) {
        button.title = 'Capitoli · ' + chapter.title
        button.setAttribute('aria-label', button.title)
      }
    }
    return chapter
  }

  function point(event) {
    const box = seek.getBoundingClientRect()
    const vertical = box.height > box.width
    const width = Math.max(1, (vertical ? box.height : box.width) - 13)
    const offset = (vertical ? event.clientY - box.top : event.clientX - box.left) - 6.5
    const time = Math.max(0, Math.min(1, offset / width)) * seek.max
    let distance = event.pointerType === 'mouse' ? 6 : 12
    let target
    for (const { start } of chapters) {
      const delta = Math.abs(time - start) * width / seek.max
      if (delta <= distance) {
        distance = delta
        target = start
      }
    }
    return { time, target }
  }
  function value() {
    return press?.target ?? Number(seek.value)
  }
  function commit() {
    const time = value()
    press = null
    jump(time)
  }
  seek.addEventListener('pointerdown', event => {
    press = null
    if (seek.disabled || !chapters.length || event.button !== 0) return
    const { target } = point(event)
    if (target != null) press = { target, x: event.clientX, y: event.clientY }
  })
  seek.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) press = null
  })
  for (const name of ['pointercancel', 'blur']) seek.addEventListener(name, () => { press = null })
  seek.addEventListener('pointerup', () => {
    // Clicking on the thumb itself may leave the range unchanged.
    const pending = press
    if (pending) requestAnimationFrame(() => { if (press === pending) commit() })
  })
  return { set, update, at, point, value, commit }
}

export function seekPreview(seek, hint, video, durationText, chapters) {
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

  function show(seconds) {
    const chapter = chapters.at(seconds)
    label.textContent = durationText(seconds) + (chapter ? ' · ' + chapter.title : '')
    label.classList.toggle('with-chapter', !!chapter)
    hint.style.setProperty('--pos', seconds / seek.max * 100 + '%')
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
    show(chapters.value())
  })
  seek.addEventListener('pointermove', e => {
    if (seek.disabled || dragging || e.pointerType !== 'mouse') return
    const { target, time } = chapters.point(e)
    show(target ?? time)
  })
  seek.addEventListener('input', () => show(chapters.value()))
  seek.addEventListener('pointerleave', () => { if (!dragging) hide() })
  for (const name of ['pointercancel', 'pointerup', 'change', 'blur']) seek.addEventListener(name, hide)
  window.addEventListener('blur', hide)
  return setBoard
}
