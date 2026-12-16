import { glyph } from './icons.js'

// The stage drives the audible clock, including when a muted video follows
// a separate audio element on iPhone.
export function playerControls(player, activeMedia, jump) {
  const stage = player.querySelector('#stage')
  const surface = stage.querySelector('#surface')
  const toggle = stage.querySelector('[data-toggle]')
  const fullscreen = stage.querySelector('#fullscreen')
  const feedback = stage.querySelector('#skip-feedback')
  const settings = stage.querySelector('#playback-settings')
  const gear = stage.querySelector('#player-settings')
  let idleTimer, tapTimer
  let pendingSide = 0, tapSeconds = 0
  let keyboard = false
  let hiddenAt

  function reveal() {
    clearTimeout(idleTimer)
    hiddenAt = null
    stage.classList.remove('quiet')
    const media = activeMedia()
    if (player.hidden || stage.classList.contains('audio') || media.paused || media.ended || media.readyState < 2 || keyboard || !settings.hidden) return
    idleTimer = setTimeout(() => {
      if (!media.paused && !media.ended && !media.seeking) stage.classList.add('quiet')
    }, 3000)
  }

  function setSettings(open) {
    settings.hidden = !open
    gear.setAttribute('aria-expanded', String(open))
    cancelTap()
    reveal()
  }
  function closeSettings() {
    if (settings.hidden) return false
    setSettings(false)
    return true
  }
  gear.addEventListener('click', () => setSettings(settings.hidden))
  settings.addEventListener('change', closeSettings)
  document.addEventListener('click', event => {
    if (!settings.hidden && !gear.contains(event.target) && !settings.contains(event.target)) closeSettings()
  })

  function cancelTap() {
    clearTimeout(tapTimer)
    pendingSide = tapSeconds = 0
    feedback.hidden = true
  }

  function skip(seconds, accumulate = false) {
    const total = seconds + (accumulate ? tapSeconds : 0)
    cancelTap()
    if (!jump(activeMedia().currentTime + seconds)) return
    if (accumulate) tapSeconds = total
    feedback.textContent = (total > 0 ? '+' : '−') + Math.abs(total) + ' s'
    feedback.classList.toggle('forward', total > 0)
    feedback.hidden = false
    tapTimer = setTimeout(cancelTap, 620)
    reveal()
  }

  function toggleControls(event) {
    if (stage.classList.contains('quiet')) return reveal()
    hiddenAt = { x: event.clientX, y: event.clientY }
    stage.classList.add('quiet')
  }

  surface.addEventListener('click', event => {
    if (closeSettings()) return
    if (stage.classList.contains('audio') || event.pointerType === 'mouse') return toggleControls(event)
    const bounds = stage.getBoundingClientRect()
    const x = player.classList.contains('rotated')
      ? (event.clientY - bounds.top) / bounds.height
      : (event.clientX - bounds.left) / bounds.width
    const side = event.detail === 0 ? 0 : x < .35 ? -1 : x > .65 ? 1 : 0
    // After the double tap, every tap on that side adds another five seconds.
    if (side && (pendingSide === side || Math.sign(tapSeconds) === side)) {
      return skip(side * 5, true)
    }
    cancelTap()
    if (!side) return toggleControls(event)
    pendingSide = side
    // Hide immediately. Delay revealing side buttons so they can't intercept
    // the second tap of a seek gesture.
    const show = stage.classList.contains('quiet')
    if (!show) toggleControls(event)
    tapTimer = setTimeout(() => {
      pendingSide = 0
      if (show) reveal()
    }, 270)
  })

  stage.addEventListener('pointerdown', () => {
    keyboard = false
    clearTimeout(idleTimer)
  })
  stage.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || event.buttons) return
    if (hiddenAt && Math.hypot(event.clientX - hiddenAt.x, event.clientY - hiddenAt.y) < 8) return
    reveal()
  })
  stage.addEventListener('pointerup', event => {
    if (event.target !== surface) reveal()
  })
  stage.addEventListener('pointercancel', reveal)
  stage.addEventListener('focusin', event => {
    if (event.target !== surface) reveal()
  })
  stage.addEventListener('click', event => {
    if (event.target === surface) return
    cancelTap()
    reveal()
  })

  function setButton(button, icon, name) {
    button.setAttribute('aria-label', name)
    button.replaceChildren(glyph(icon))
  }

  // Fullscreen the custom UI as a whole. On browsers without element
  // fullscreen, the same layout fills the web app viewport.
  const landscape = matchMedia('(orientation: landscape)')
  const touch = matchMedia('(pointer: coarse)')
  let autoFullscreen = false
  function rotatePlayer() {
    // Rotate the whole deck when the phone stays upright, including in a
    // standalone web app where native orientation locking may be unavailable.
    player.classList.toggle('rotated', player.classList.contains('theater') && !landscape.matches && touch.matches)
    cancelTap()
  }
  function theater(on, automatic = false) {
    autoFullscreen = on && automatic
    player.classList.toggle('theater', on)
    rotatePlayer()
    player.scrollTop = 0
    setButton(fullscreen, on ? 'shrink' : 'fullscreen', on ? 'Esci da schermo intero' : 'Schermo intero')
    reveal()
  }
  function exitFullscreen() {
    if (!player.classList.contains('theater')) return false
    theater(false)
    if (document.fullscreenElement === player) document.exitFullscreen().catch(() => {})
    return true
  }
  function enterFullscreen(automatic = false) {
    theater(true, automatic)
    // Rotation alone may not grant permission to hide the browser chrome.
    if (document.fullscreenEnabled && (!automatic || navigator.userActivation?.isActive)) {
      player.requestFullscreen().catch(() => {})
    }
  }
  fullscreen.addEventListener('click', () => {
    if (!exitFullscreen()) enterFullscreen()
  })
  landscape.addEventListener('change', event => {
    if (player.classList.contains('theater')) {
      if (autoFullscreen && !event.matches) exitFullscreen()
      else rotatePlayer()
      return
    }
    if (event.matches && touch.matches && !player.hidden && !stage.classList.contains('audio')) enterFullscreen(true)
  })
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement === player && !player.classList.contains('theater')) document.exitFullscreen().catch(() => {})
    else if (!document.fullscreenElement && player.classList.contains('theater')) theater(false)
  })

  player.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Tab') {
      keyboard = true
      reveal()
      return
    }
    if (!stage.contains(event.target) || event.target.matches('input, select')) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') skip(event.key === 'ArrowLeft' ? -10 : 10)
    else if (event.key === 'k' || (event.key === ' ' && event.target === surface)) toggle.click()
    else if (event.key === 'f' && !stage.classList.contains('audio')) fullscreen.click()
    else return
    event.preventDefault()
  })

  function reset() {
    closeSettings()
    cancelTap()
    if (player.hidden) {
      exitFullscreen()
      keyboard = false
    }
    reveal()
  }

  function setMode(mode) {
    stage.classList.toggle('audio', mode === 'audio')
    for (const button of stage.querySelectorAll('[data-mode]')) button.hidden = button.dataset.mode === mode
    if (mode === 'audio') exitFullscreen()
    reset()
  }

  return { setMode, reveal, reset, exitFullscreen, closeSettings }
}
