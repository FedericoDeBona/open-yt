// A picture buffered past the end of the audio (or vice versa) isn't playable.
// Preserve gaps after seeks instead of painting through to the last range.
export function playableRanges(audio, video, duration) {
  const ranges = []
  if (!Number.isFinite(duration) || duration <= 0) return ranges
  const picture = video || audio
  let i = 0, j = 0
  while (i < audio.length && j < picture.length) {
    const start = Math.max(0, audio.start(i), picture.start(j))
    const end = Math.min(duration, audio.end(i), picture.end(j))
    if (end > start) ranges.push([start, end])
    if (audio.end(i) <= picture.end(j)) i++
    else j++
  }
  return ranges
}

export function ahead(ranges, time) {
  const range = ranges.find(([start, end]) => start <= time + .05 && end > time)
  return range ? range[1] - time : 0
}

export function loadingReason(now, audio, video) {
  if (!now?.wantsPlayback || now.exhausted || now.restored || now.recovery?.pending || audio.ended) return ''
  if (now.mediaRetry || now.visualRetry && video) return 'Riconnessione…'
  // A discarded video can remain in "seeking" after the last retry.
  if (now.visualFailed) video = null
  if (audio.seeking || video?.seeking || now.alignTimer) return 'Sincronizzazione…'
  if (!now.mediaStarted || audio.readyState < 3) return video ? 'Caricamento video…' : 'Caricamento audio…'
  if (video && (!now.visualStarted || video.readyState < 3)) return 'Caricamento video…'
  return ''
}

export function watchBuffer({ audio, video, player, app }, state) {
  const stage = player.querySelector('#stage')
  const indicator = player.querySelector('#buffering')
  const resolution = player.querySelector('#resolution')
  const mini = app.querySelector('#mini')
  let pending, frame, lastTrack, lastGradient
  function pictureFor(now) {
    return now?.visual && state.expanded && !document.hidden ? video : null
  }
  function paint() {
    frame = null
    const now = state.now
    const picture = pictureFor(now)
    const duration = audio.duration
    const ranges = now && !now.restored && !now.initialPosition
      ? playableRanges(audio.buffered, picture?.buffered, duration) : []
    const stops = ranges.map(([a, b]) => {
      const x = (100 * a / duration).toFixed(3) + '%', y = (100 * b / duration).toFixed(3) + '%'
      return 'transparent ' + x + ',#ffffff91 ' + x + ' ' + y + ',transparent ' + y
    })
    const gradient = stops.length ? 'linear-gradient(to right,' + stops.join(',') + ')' : 'none'
    if (gradient !== lastGradient) {
      for (const el of [stage, mini]) el.style.setProperty('--buffered', gradient)
      lastGradient = gradient
    }
    const quality = picture?.videoHeight ? picture.videoHeight + 'p' : ''
    if (resolution.textContent !== quality) resolution.textContent = quality
    const reason = loadingReason(now, audio, picture)
    if (now !== lastTrack || (!reason && (pending || !indicator.hidden))) {
      clearTimeout(pending)
      pending = null
      indicator.hidden = true
      app.classList.remove('buffering')
      stage.setAttribute('aria-busy', 'false')
      lastTrack = now
    }
    if (!reason) return
    if (indicator.textContent !== reason) indicator.textContent = reason
    if (!pending && indicator.hidden) {
      // A seek within the existing buffer only needs to decode a frame.
      const bufferedReturn = now.rejoining && picture && !audio.seeking && audio.readyState >= 3 &&
        ahead(ranges, audio.currentTime) > 0
      pending = setTimeout(() => {
        pending = null
        if (state.now !== now || !loadingReason(now, audio, pictureFor(now))) return
        indicator.hidden = false
        app.classList.add('buffering')
        stage.setAttribute('aria-busy', 'true')
      }, !now.mediaStarted ? 100 : bufferedReturn ? 600 : 240)
    }
  }
  function update() {
    frame ??= requestAnimationFrame(paint)
  }
  for (const media of [audio, video]) {
    for (const name of ['loadstart','loadedmetadata','loadeddata','durationchange','canplay','canplaythrough','progress','waiting','seeking',
      'seeked','stalled','playing','play','pause','ended','error','emptied','timeupdate','resize']) {
      media.addEventListener(name, update)
    }
  }
  document.addEventListener('visibilitychange', update)
  return update
}
