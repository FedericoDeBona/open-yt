// A song defaults to audio regardless of the tab. Do not carry that
// automatic choice over to the next ordinary video in a mixed queue.
export function startMode(item, requested, previous) {
  if (item.fromMusic || item.isMusic) return 'audio'
  return previous?.fromMusic || previous?.isMusic ? 'video' : requested
}

export function playbackMode(requested, desktop, item, expanded) {
  if (item?.fromMusic || item?.isMusic) return expanded ? requested : 'audio'
  return desktop ? 'video' : requested
}

// A resize or reconnect must never start using data for an audio download.
export function downloadMode(requested, { item, visual, file }, expanded, online, manual) {
  if (!file.visual && (!online || (!manual && !visual))) return 'audio'
  return playbackMode(requested, false, item, expanded)
}

export function onlinePicture(now) {
  return !!(now?.download && now.visual && !now.file.visual)
}

// Audio can fire playing and immediately pause to wait for the first frame.
// Give both tracks priority, but keep the page usable on a stalled start.
export function prioritizePlayback(now, audio, video) {
  now.startup = new Promise(resolve => {
    const timer = setTimeout(finish, 3000)
    function check() {
      if (now.alignTimer || now.audioWaiting || audio.paused || !now.mediaStarted) return
      if (now.visual && (!now.visualStarted || video.paused)) return
      finish()
    }
    function finish() {
      clearTimeout(timer)
      audio.removeEventListener('playing', check)
      video.removeEventListener('playing', check)
      now.startup = now.finishStartup = null
      resolve()
    }
    now.finishStartup = finish
    audio.addEventListener('playing', check)
    video.addEventListener('playing', check)
  })
}

// Some browsers keep fetching data forever without firing a media error.
// A seek, play event or loaded metadata alone doesn't mean the clock is moving.
export class PlaybackClock {
  reset(time, stamp) {
    this.time = time
    this.since = stamp
    this.restartedAt = null
    this.loadingAt = null
    this.readyAt = null
  }

  observe(media, stamp) {
    if (media.paused || media.ended || media.error || media.seeking || media.readyState < 3 ||
        Math.abs(media.currentTime - this.time) < .08) return false
    this.reset(media.currentTime, stamp)
    return true
  }

  // canplay can arrive just before a delayed retry, with the first
  // samples still being decoded. Only grant this grace once per stall.
  decoding(stamp) {
    return this.readyAt != null && stamp - this.readyAt < 1200
  }

  stalled(media, stamp, started = true) {
    if (this.since == null || media.ended) this.reset(media.currentTime, stamp)
    else this.observe(media, stamp)
    // Let a slow download finish filling the buffer, but never let repeated
    // progress events or a pending play promise postpone fallback forever.
    const elapsed = stamp - this.since
    if (this.decoding(stamp) || (this.restartedAt != null && stamp - this.restartedAt < 3000)) return false
    if (media.readyState < 3 && this.loadingAt != null && stamp - this.loadingAt < 4000 && elapsed < 15000) return false
    const startup = media.readyState < 3 ? 10000 : 5000
    return elapsed >= (started ? 8000 : startup)
  }

  // A single pause/play can unstick an element that still says paused=false.
  // Keep the buffered ranges, ticket and position until a real reload is needed.
  restart(media, stamp) {
    if (this.restartedAt != null || this.decoding(stamp) || stamp - this.since < 2500 || media.paused ||
        media.seeking || media.ended || media.error || !media.readyState) return
    this.restartedAt = stamp
    media.pause()
    return media.play()
  }
}

export function supportedCodecs(video, audio) {
  const picture = {
    av1: 'video/mp4; codecs="av01.0.12M.08"',
    vp9: 'video/webm; codecs="vp9"',
    vp9mp4: 'video/mp4; codecs="vp09.00.51.08"',
    hevc: 'video/mp4; codecs="hvc1.1.6.L153.B0"'
  }
  return {
    visual: Object.keys(picture).filter(key => video.canPlayType(picture[key])).join(','),
    audio: audio.canPlayType('audio/webm; codecs="opus"') ? 'opus' : ''
  }
}

// Safari may scan fragmented files from byte zero on a seek. Check for
// WebKit as well as native HLS, since desktop Chrome can advertise HLS too.
export function preferNativeHls(video, isIOS) {
  return (isIOS || typeof video.webkitSupportsPresentationMode === 'function') &&
    !!video.canPlayType('application/vnd.apple.mpegurl')
}

// A fragmented audio file can report twice its real length. Only override
// a finite duration with independent evidence, never by halving the clock.
export function checkedDuration(reported, expected, picture) {
  if (!Number.isFinite(reported) || reported <= 0) return reported
  const known = Number.isFinite(expected) && expected > 0 ? expected : picture
  if (!Number.isFinite(known) || known <= 0 || reported <= known + 2) return reported
  const confirmed = Number.isFinite(picture) && Math.abs(picture - expected) <= 1
  return confirmed || Math.abs(reported - 2 * known) <= 2 ? known : reported
}

// A player waiting for nonexistent samples may never fire ended. Allow
// rounding in the source metadata only if playback has actually stopped.
export function reachedContentEnd(now, audio, video, stalled = false) {
  if (!now?.mediaStarted || !now.wantsPlayback || now.finished || now.initialPosition ||
      audio.seeking || audio.error || audio.ended) return false
  const picture = now.visual && !now.visualFailed ? video : null
  const duration = checkedDuration(audio.duration, now.item.duration, picture?.duration)
  if (!(duration < audio.duration)) return false
  const remaining = duration - audio.currentTime
  return remaining <= 0 || (remaining <= 1 && (stalled || picture?.ended))
}

// Don't download the largest representation just to display a phone-sized
// picture. A manual selection takes precedence over automatic step-downs.
export function videoQuality(selected, attempt, mobile, connection) {
  if (selected) return selected
  const slow = connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType)
  const initial = slow ? 480 : mobile ? 720 : 1080
  if (!attempt) return initial
  return attempt === 1 && initial > 480 ? 480 : 360
}

// A fragmented MP4 may make iOS read from byte zero on a seek. Try the
// combined file immediately after native HLS, keeping the picture muted.
// Leave manual selections and other browsers on their usual profiles.
export function pictureSource(attempt, quality, iosHls, mobile, connection) {
  // The last iOS attempt returns to indexed HLS at reduced resolution.
  const profile = iosHls && !quality ? [0, 3, 1, 0][attempt] : attempt
  const mode = profile === 3 ? 'video' : 'visual'
  const step = attempt === 3 ? 3 : profile
  return { mode, profile, height: videoQuality(quality, step, mobile, connection) }
}

export function sourcePath(ticket, id, mode, nativeHls, attempt, codecs = '', quality = 0, track = '', lang = '') {
  const height = quality === 'direct' ? 0 : quality
  // The H.264 playlist can omit UHD sizes. On explicit request try the
  // higher direct representation first, then fall back to indexed playback.
  if (nativeHls && mode === 'visual' && (quality === 'direct' || height > 1080) && attempt < 2) {
    attempt = 1 - attempt
  }
  // A direct URL can serve WebM too. HLS must always use the MP4 profile.
  let path = '/api/media/play/' + ticket + '/' + mode + '/' + id
  if (nativeHls && mode !== 'video' && (attempt === 0 || (mode === 'audio' && attempt === 3))) {
    path += '/index.m3u8'
  } else if (attempt === (nativeHls ? 1 : 0) && codecs && mode !== 'video') {
    path += '?codecs=' + codecs
  }
  if (lang) path += (path.includes('?') ? '&' : '?') + 'lang=' + encodeURIComponent(lang)
  if (track && mode === 'audio') path += (path.includes('?') ? '&' : '?') + 'track=' + encodeURIComponent(track)
  if (height && mode !== 'audio') path += (path.includes('?') ? '&' : '?') + 'quality=' + height
  return path
}

// Use the same profile to prepare and open the next item. Keep the index
// when resuming from a bookmark or watching a video in the foreground.
export function directQueueAudio(isIOS, hidden, now) {
  return isIOS && !now.initialPosition && (hidden || (!now.visual && !!(now.queued || now.autoplaySeed)))
}

// Keep the order fixed across lock/unlock and retries. On a fresh iOS queue
// transition try the direct profile, then AAC, before opening an HLS playlist.
// Without Opus the direct profile already is AAC, so try HLS second.
export function audioPath(now, nativeHls, codecs) {
  let attempt = now.mediaAttempts
  if (nativeHls && now.directAudio) {
    const order = codecs ? [1, 2, 0, 1] : [1, 0, 2, 3]
    attempt = order[attempt]
  }
  return sourcePath(now.ticket, now.item.id, 'audio', nativeHls, attempt, codecs, 0, now.audioTrack, now.lang)
}

// WebKit can deliver media events after suspending the page's timers.
// Only the first failed background start can bypass the normal retry delay.
export function retryOnMediaEvent(now, media, hidden, interrupted) {
  return hidden && !interrupted && now.directAudio && now.wantsPlayback && !now.mediaStarted &&
    !now.initialPosition && !now.mediaAttempts && !now.mediaRetry && !now.exhausted && !now.alignTimer &&
    !now.recovery?.pending && !media.ended && (Boolean(media.error) ||
      (!media.paused && !media.seeking && media.readyState === 1 && media.currentTime === 0))
}

// Only the muted picture pauses off screen. Keep the source, decoded frame
// and buffered ranges, and exclude this time from the stall watchdog.
export function suspendPicture(now, video) {
  clearTimeout(now.visualPause)
  now.visualPause = null
  now.visualWaiting = null
  now.rejoining = false
  if (video.hasAttribute('src')) video.pause()
}

export function resumePicture(now, video, audio) {
  if (!video.readyState || video.error || now.visualFailed || now.mediaRetry || audio.error) return
  const position = now.initialPosition || audio.currentTime
  if (position >= video.duration) return
  // A second visibility change can arrive while the first seek is decoding.
  now.rejoining = true
  const lag = position - video.currentTime
  if (Math.abs(lag) < .08 || (!audio.paused && lag > 0 && lag < .25)) return
  // Seek the picture, even when the user paused or scrubbed in the mini-player.
  // This first seek must not pause healthy audio or feed an old time back to it.
  now.visualSeek = position
  video.currentTime = position
}

// A buffered frame can still take a few hundred milliseconds to decode.
// Close that small gap on the muted track rather than seeking a second time.
export function catchUpRate(lag, rate) {
  if (lag <= .06 || lag > 1.2) return rate
  return rate + Math.min(.5, lag * 1.5)
}

export function pictureReady(video) {
  return !video.error && !video.seeking && video.readyState >= 3
}

// A user restart gets a fresh retry budget. The last source can become
// playable while paused, so only discard it if it still cannot be used.
export function retryPicture(now, video) {
  now.cancelFrame?.()
  now.cancelFrame = null
  now.visualPlaying = false
  now.visualAttempts = 0
  now.visualWaiting = null
  now.visualFailed = false
  return pictureReady(video) && !video.ended
}

// After a reload the browser may allow the first audio play but refuse a
// second one. Keep that clock running until the user restarts it manually,
// even if the picture needs another seek after the first frame.
export function shouldWaitForPicture(now, video, audio) {
  return now.visual && !onlinePicture(now) && !now.visualFailed && !now.visualRetry && !now.audioWaiting &&
    !now.autoResumed && !now.rejoining && (!pictureReady(video) || !!now.cancelFrame) &&
    !!now.mediaStarted && !now.alignTimer && !audio.paused && now.wantsPlayback
}

// A waiting audio element can still report paused=false, even in audio-only
// mode. Freeze both the remote clock and any picture until audio resumes.
export function holdPlayback(now, video, audio, session) {
  if (!now?.wantsPlayback || now.alignTimer || now.audioWaiting || !now.mediaStarted || audio.ended) return
  now.audioWaiting = { time: audio.currentTime }
  now.visualWaiting = null
  if (session) session.playbackState = 'paused'
  if (now.visual && !video.paused && !video.ended) video.pause()
}

export function audioAdvanced(now, audio) {
  return !!now.audioWaiting && !audio.paused && !audio.seeking && audio.readyState >= 3 &&
    Math.abs(audio.currentTime - now.audioWaiting.time) >= .08
}

// A playing event can precede the first image. Watch only the first frame
// of each source, and ignore callbacks left over from an earlier ticket.
export function watchFirstFrame(video, ready) {
  if (!video.requestVideoFrameCallback) return null
  let active = true
  const handle = video.requestVideoFrameCallback(() => {
    if (active) ready()
    active = false
  })
  return () => {
    active = false
    video.cancelVideoFrameCallback?.(handle)
  }
}

// canplay may arrive before seeking clears, or not fire for a buffered seek.
export function watchPictureReady(video, ready) {
  const check = () => {
    if (pictureReady(video)) ready()
  }
  for (const event of ['canplay', 'canplaythrough', 'seeked', 'playing', 'timeupdate']) {
    video.addEventListener(event, check)
  }
}

// The sound can be healthy while the picture never produces a frame.
// Progress events (including repeated audio "playing") are not proof that
// the picture has started. Allow more time for rebuffering after it has.
export function pictureStalled(now, video, stamp) {
  if (video.ended || (now.visualStarted && !video.paused && pictureReady(video))) {
    now.visualWaiting = null
    return false
  }
  now.visualWaiting ??= stamp
  return stamp - now.visualWaiting >= (now.visualStarted ? 8000 : 4000)
}

// One recovery per track. A platform interruption can arrive before or after
// the element's pause event, and WebKit may suspend timers in the background.
export class AudioRecovery {
  constructor(media, session, onBlocked) {
    this.media = media
    this.session = session
    this.onBlocked = onBlocked
    this.reset()
  }

  reset() {
    this.attempts = []
    this.cancel()
  }

  cancel() {
    clearTimeout(this.timer)
    this.pending = null
  }

  pause(hidden) {
    if (this.media.error || this.media.ended) return false
    if (!hidden && !this.pending && this.session?.state !== 'interrupted') return false
    this.pending = { interrupted: this.pending?.interrupted || this.session?.state === 'interrupted' }
    // Give an explicit pause action or a late session notification precedence.
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.resume(), 250)
    return true
  }

  sessionChanged() {
    if (this.session?.state === 'interrupted') {
      clearTimeout(this.timer)
      this.pending = { interrupted: true }
    } else if (this.pending?.interrupted || this.session?.state === 'active') {
      this.resume()
    }
  }

  resume() {
    const pending = this.pending
    const media = this.media
    if (!pending || this.session?.state === 'interrupted' || pending.playing) return
    clearTimeout(this.timer)
    if (!media.paused || media.ended || media.error) return this.cancel()
    // Never loop if the OS immediately pauses each attempted restart.
    const stamp = Date.now()
    this.attempts = this.attempts.filter(time => stamp - time < 10000)
    if (this.attempts.length >= 2) {
      this.cancel()
      this.onBlocked()
      return
    }
    this.attempts.push(stamp)
    pending.interrupted = false
    pending.playing = true
    media.play().catch(() => {
      if (this.pending !== pending) return
      pending.playing = false
      if (this.session?.state === 'interrupted') return
      // An inactive page may be denied play until iOS restores focus.
      if (media.ownerDocument.hidden && this.attempts.length < 2) return
      this.cancel()
      this.onBlocked()
    })
  }
}
