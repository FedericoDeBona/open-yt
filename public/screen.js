// The audible track is the playback clock. The muted video may be replaced
// while changing resolution, and audio pauses briefly to align after a seek.
export function watchVideoScreen({ audio, video }, state) {
  if (!navigator.wakeLock?.request) return () => {}

  let inView = !window.IntersectionObserver
  let active = true
  let lock, pending = false, declined = false

  function needed() {
    const now = state.now
    return active && document.visibilityState === 'visible' && inView &&
      state.expanded && now?.visual && !now.exhausted && !now.visualFailed &&
      !audio.ended && !audio.error && (!audio.paused || now.alignTimer)
  }

  async function update(retry = true) {
    if (!needed()) {
      declined = false
      const previous = lock
      lock = null
      if (previous) await previous.release().catch(() => {})
      return
    }
    if (pending || lock || declined) return
    pending = true
    let current
    try {
      current = await navigator.wakeLock.request('screen')
    } catch {
      // Don't repeat a denial for every media event in the same session.
      declined = needed()
      return
    } finally {
      pending = false
    }
    // The user may have minimized the player while the request was pending.
    if (!needed()) {
      await current.release().catch(() => {})
      return
    }
    lock = current
    current.addEventListener('release', () => {
      if (lock !== current) return
      lock = null
      // Retry an unexpected revocation once, without fighting power saving.
      if (retry && needed()) update(false)
    }, { once: true })
  }

  if (window.IntersectionObserver) {
    new IntersectionObserver(entries => {
      const entry = entries.at(-1)
      inView = entry.isIntersecting && entry.intersectionRatio > 0
      update()
    }, { threshold: [0, 0.001] }).observe(video)
  }
  for (const event of ['play', 'playing', 'pause', 'ended', 'error']) {
    audio.addEventListener(event, () => update())
  }
  video.addEventListener('playing', () => update())
  document.addEventListener('visibilitychange', () => update())
  document.addEventListener('fullscreenchange', () => {
    declined = false
    update()
  })
  window.addEventListener('pagehide', () => { active = false; update() })
  window.addEventListener('pageshow', () => { active = true; update() })
  return update
}
