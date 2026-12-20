import { glyph } from './icons.js'

const contextSeconds = 5

export function clipRange(video, clip) {
  const { start, end } = clip || {}
  if (!video || !Number.isInteger(start) || start < 0 || !Number.isFinite(end) || end <= start ||
      (video.duration && end > video.duration)) return
  if (clip.exact) return { start, end }
  // Keep the original timestamps for citations and full-video links.
  return { start: Math.max(0, start - contextSeconds), end: Math.min(video.duration || Infinity, end + contextSeconds) }
}

export const timecode = time => [Math.floor(time / 60), Math.floor(time % 60)].map(n => String(n).padStart(2, '0')).join(':')

// One transient preview, independent of the queue, history and saved playback position.
export function newsPlayer({ node, button, stream, pauseMain, onClose }) {
  let active
  function close() {
    active?.dispose()
  }

  function open(cover, video, clip, onFinish) {
    const range = clipRange(video, clip)
    if (!range) return
    close()
    const { start } = range
    let end = range.end
    let length = end - start
    const player = node('div', 'news-inline')
    const media = node('video')
    media.playsInline = true
    media.disablePictureInPicture = true
    media.setAttribute('aria-label', clip.model || clip.label || video.title)
    const bar = node('div', 'news-transport')
    const toggle = button('', 'Pausa', 'pause', togglePlay, true)
    const seek = node('input')
    seek.type = 'range'
    seek.min = 0
    seek.max = length
    seek.step = .1
    seek.value = 0
    seek.setAttribute('aria-label', 'Posizione nello spezzone')
    const elapsed = node('span')
    const mute = button('', 'Disattiva audio', 'volumeHigh', () => {
      media.muted = !media.muted
      icon(mute, media.muted ? 'Attiva audio' : 'Disattiva audio', media.muted ? 'volumeOff' : 'volumeHigh')
    }, true)
    const exit = button('news-exit', 'Chiudi spezzone', 'close', () => {
      close()
      cover.querySelector('.news-open').focus({ preventScroll: true })
    }, true)
    const message = node('span', 'news-play-status', 'Caricamento…')
    message.setAttribute('role', 'status')
    bar.append(toggle, seek, elapsed, mute)
    player.append(media, message, bar, exit)
    player.onclick = event => event.stopPropagation()
    cover.append(player)
    let timer, finished = false, unavailable = false
    const current = { media, dispose() {
      clearTimeout(timer)
      active = null
      media.pause()
      media.removeAttribute('src')
      media.load()
      player.remove()
      if (onClose) queueMicrotask(onClose)
    } }
    active = current

    function icon(b, label, name) {
      b.replaceChildren(glyph(name))
      b.title = label
      b.setAttribute('aria-label', label)
    }
    function paint(time) {
      seek.value = time
      elapsed.textContent = timecode(time) + ' / ' + timecode(length)
      seek.setAttribute('aria-valuetext', elapsed.textContent)
    }
    function finish() {
      if (active !== current || finished) return
      finished = true
      clearTimeout(timer)
      media.pause()
      message.textContent = 'Rivedi'
      icon(toggle, 'Rivedi spezzone', 'refresh')
      paint(length)
      onFinish?.()
    }
    function check() {
      clearTimeout(timer)
      if (active !== current || finished || unavailable || !media.readyState || media.seeking) return
      const time = media.currentTime
      if (time >= end || media.ended) return finish()
      if (time < start - .05) {
        media.currentTime = start
        return
      }
      paint(Math.max(0, time - start))
      if (!media.paused) timer = setTimeout(check, Math.max(10, (end - time) * 1000 / media.playbackRate))
    }
    function failed() {
      if (active !== current) return
      clearTimeout(timer)
      unavailable = true
      media.pause()
      message.textContent = 'Video non disponibile · Riprova'
      icon(toggle, 'Riprova', 'refresh')
    }
    function resume() {
      pauseMain()
      if (finished) {
        finished = false
        media.currentTime = start
      }
      message.textContent = media.readyState < 3 ? 'Caricamento…' : ''
      icon(toggle, 'Pausa', 'pause')
      media.play().catch(error => {
        if (error.name === 'NotAllowedError' && active === current) {
          message.textContent = 'Tocca per riprodurre'
          icon(toggle, 'Riproduci', 'play')
        } else if (error.name !== 'AbortError') failed()
      })
    }
    function togglePlay() {
      if (media.error || unavailable) return open(cover, video, clip, onFinish)
      if (media.paused || finished) resume()
      else media.pause()
    }
    seek.oninput = () => {
      if (Number(seek.value) >= length) return finish()
      finished = false
      message.textContent = ''
      if (media.paused) icon(toggle, 'Riproduci', 'play')
      media.currentTime = start + Number(seek.value)
      paint(Number(seek.value))
    }
    media.onclick = message.onclick = togglePlay
    media.onloadedmetadata = () => {
      if (start >= media.duration) return failed()
      if (media.duration < end) {
        end = media.duration
        seek.max = length = end - start
        paint(0)
      }
      media.currentTime = start
    }
    media.onplaying = () => {
      if (finished || unavailable || active !== current) return media.pause()
      message.textContent = ''
      check()
    }
    media.onpause = () => {
      clearTimeout(timer)
      if (finished || unavailable || media.error || active !== current) return
      if (media.currentTime >= end - .05) return finish()
      message.textContent = ''
      icon(toggle, 'Riproduci', 'play')
    }
    media.onwaiting = () => { if (!finished && !unavailable) message.textContent = 'Caricamento…' }
    media.ontimeupdate = media.onseeked = media.onratechange = check
    media.onended = finish
    media.onerror = failed
    paint(0)
    // The browser can seek directly to the fragment. Enforce both boundaries
    // above too, including on browsers that ignore the temporal fragment.
    media.src = stream(video.id) + '#t=' + start + ',' + end
    resume()
    toggle.focus({ preventScroll: true })
  }
  return { open, close, pause: () => active?.media.pause() }
}
