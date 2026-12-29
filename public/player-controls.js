import { glyph } from './icons.js'

export function nextCountdown(panel, advance, renderPreview) {
  const seconds = panel.querySelector('[role=timer] span')
  let timer

  function cancel() {
    if (panel.hidden) return
    clearTimeout(timer)
    panel.hidden = true
  }

  function play() {
    if (panel.hidden) return
    cancel()
    advance()
  }

  // A locked phone can suspend timers as soon as the old track ends.
  // Start the next source inside the media event while the page can run.
  panel.ownerDocument.addEventListener('visibilitychange', () => {
    if (panel.ownerDocument.hidden) play()
  })

  function start(item) {
    cancel()
    if (panel.ownerDocument.hidden) return advance()
    renderPreview(item)
    panel.hidden = false
    const deadline = Date.now() + 5000
    // A busy page may skip ticks. Keep the original deadline.
    function tick() {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return play()
      seconds.textContent = Math.ceil(remaining / 1000)
      timer = setTimeout(tick, remaining % 1000 || 1000)
    }
    tick()
  }

  panel.querySelector('#stay-here').addEventListener('click', cancel)
  panel.querySelector('#play-next').addEventListener('click', play)
  panel.addEventListener('keydown', event => {
    if (event.key === ' ') event.stopPropagation()
  })

  return {
    start, cancel, play,
    get active() { return !panel.hidden },
    update(item) {
      if (!item) cancel()
      else renderPreview(item)
    }
  }
}

// The stage drives the audible clock, including when a muted video follows
// a separate audio element on iPhone.
export function playerControls(player, activeMedia, jump, pip, desktop, orientPhone) {
  const stage = player.querySelector('#stage')
  const surface = stage.querySelector('#surface')
  const toggle = stage.querySelector('[data-toggle]')
  const fullscreen = stage.querySelector('#fullscreen')
  const cinema = stage.querySelector('#cinema')
  const feedback = stage.querySelector('#skip-feedback')
  const settings = stage.querySelector('#playback-settings')
  const gear = stage.querySelector('#player-settings')
  const chapters = stage.querySelector('#chapters')
  const back = settings.querySelector('#settings-back')
  const choices = settings.querySelector('#setting-choices')
  let currentSetting
  let idleTimer, tapTimer
  let pendingSide = 0, tapSeconds = 0, seekTarget
  let contact, lastTouch = -Infinity
  let keyboard = false
  let hiddenAt

  function reveal(delay = 3000) {
    clearTimeout(idleTimer)
    hiddenAt = null
    stage.classList.remove('quiet')
    const media = activeMedia()
    const audioControls = stage.classList.contains('audio') && (!player.classList.contains('floating') || player.classList.contains('music-bar'))
    if (player.hidden || audioControls || media.paused || media.ended || media.readyState < 2 || keyboard || !settings.hidden) return
    idleTimer = setTimeout(() => {
      if (!media.paused && !media.ended && !media.seeking) stage.classList.add('quiet')
    }, delay)
  }

  function resumed() {
    keyboard = false
    reveal(500)
  }

  function showMain() {
    settings.classList.remove('choosing')
    choices.replaceChildren()
    currentSetting = null
    settings.scrollTop = 0
  }
  function setSettings(open) {
    if (!open) showMain()
    settings.hidden = !open
    gear.setAttribute('aria-expanded', String(open && currentSetting !== chapters))
    chapters.setAttribute('aria-expanded', String(open && currentSetting === chapters))
    cancelTap()
    reveal()
  }
  function closeSettings() {
    if (settings.hidden) return false
    setSettings(false)
    return true
  }
  function desktopVideo() {
    return desktop?.matches && !stage.classList.contains('audio') && !player.classList.contains('floating')
  }
  function labelSurface() {
    surface.setAttribute('aria-label', desktopVideo() ? 'Riproduci o metti in pausa' : 'Mostra o nascondi i comandi')
  }
  function placeSettings() {
    closeSettings()
    cancelTap()
    labelSurface()
    if (desktop.matches) {
      stage.querySelector('#pip').before(gear)
      stage.querySelector('#timeline').after(settings)
    } else {
      stage.querySelector('#player-mode').after(gear)
      stage.querySelector('.player-top').after(settings)
    }
  }
  if (desktop?.matches) placeSettings()
  desktop?.addEventListener('change', placeSettings)
  // Each option has a value, a compact label and an optional longer menu label.
  function setting(trigger, options, apply) {
    let selected
    const direct = trigger === chapters
    const opener = direct ? trigger : gear
    function show() {
      currentSetting = trigger
      if (direct) setSettings(true)
      settings.classList.add('choosing')
      back.setAttribute('aria-label', direct ? 'Chiudi capitoli' : 'Torna alle impostazioni')
      settings.querySelector('#setting-title').textContent = trigger.querySelector('span').textContent
      choices.dataset.setting = trigger.id
      choices.replaceChildren(...options.map(([value, label, title]) => {
        const button = document.createElement('button')
        button.textContent = title || label
        button.setAttribute('aria-pressed', String(value === selected))
        button.addEventListener('click', () => {
          closeSettings()
          opener.focus({ preventScroll: true })
          apply(value)
        })
        return button
      }))
      const active = choices.querySelector('[aria-pressed=true]') || choices.firstElementChild
      active.focus({ preventScroll: true })
      choices.scrollTop = Math.max(0, active.offsetTop - (choices.clientHeight - active.offsetHeight) / 2)
    }
    trigger.addEventListener('click', () => {
      if (direct && currentSetting === trigger) closeSettings()
      else show()
    })
    return (value, updated) => {
      if (updated) options = updated
      selected = value
      if (direct && !options.length) {
        if (currentSetting === trigger) closeSettings()
        return
      }
      trigger.querySelector('strong').textContent = options.find(([key]) => key === value)?.[1] || options[0][1]
      if (currentSetting === trigger && updated) show()
      else if (currentSetting === trigger && direct) {
        options.forEach(([key], i) => choices.children[i].setAttribute('aria-pressed', String(key === value)))
      }
    }
  }
  function goBack() {
    const target = currentSetting
    if (target === chapters) closeSettings()
    else showMain()
    target?.focus({ preventScroll: true })
  }
  function visibleButtons() {
    return [...settings.querySelectorAll('button:enabled')].filter(button => button.offsetHeight)
  }
  gear.addEventListener('click', () => {
    setSettings(settings.hidden)
    if (!settings.hidden) visibleButtons()[0]?.focus({ preventScroll: true })
  })
  back.addEventListener('click', goBack)
  settings.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const key = event.key
    if (key === 'Escape') {
      if (currentSetting) goBack()
      else {
        closeSettings()
        gear.focus({ preventScroll: true })
      }
    } else if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
      const buttons = visibleButtons()
      const index = buttons.indexOf(event.target)
      const step = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1
      let next = buttons[(index + step + buttons.length) % buttons.length]
      if (key === 'Home') next = buttons[0]
      if (key === 'End') next = buttons.at(-1)
      if (currentSetting && (key === 'ArrowUp' || key === 'ArrowDown')) {
        // Move vertically through the grid, including its full-width rows.
        const from = event.target.getBoundingClientRect()
        const x = from.left + from.width / 2
        if (step < 0) buttons.reverse()
        next = buttons.find(button => {
          const box = button.getBoundingClientRect()
          return (box.top - from.top) * step > 0 && box.left <= x && box.right >= x
        }) || next
      }
      next?.focus()
    } else {
      if (key === ' ') event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
  })
  document.addEventListener('click', event => {
    if (!settings.hidden && !gear.contains(event.target) && !chapters.contains(event.target) && !settings.contains(event.target)) closeSettings()
  })

  function cancelTap() {
    clearTimeout(tapTimer)
    pendingSide = tapSeconds = 0
    seekTarget = null
    feedback.hidden = true
  }

  function skip(seconds, accumulate = false) {
    const media = activeMedia()
    const total = seconds + (accumulate ? tapSeconds : 0)
    // A mobile decoder may still report the old time during a seek.
    const from = accumulate && media.seeking && seekTarget != null ? seekTarget : media.currentTime
    const target = Math.max(0, Math.min(from + seconds, media.duration || Infinity))
    cancelTap()
    if (!jump(target)) return
    if (accumulate) {
      tapSeconds = total
      seekTarget = target
    }
    feedback.textContent = (total > 0 ? '+' : '−') + Math.abs(total) + ' s'
    feedback.classList.toggle('forward', total > 0)
    feedback.hidden = false
    tapTimer = setTimeout(cancelTap, 700)
    reveal()
  }

  function toggleControls(event) {
    if (stage.classList.contains('quiet')) return reveal()
    hiddenAt = { x: event.clientX, y: event.clientY }
    stage.classList.add('quiet')
  }

  function tap(event) {
    if (closeSettings()) return
    if (event.type === 'click' && desktopVideo()) {
      // Let a double click enter fullscreen without interrupting playback.
      cancelTap()
      if (!event.detail) return toggle.click()
      if (event.detail === 1) tapTimer = setTimeout(() => toggle.click(), 250)
      return
    }
    if (stage.classList.contains('audio') || event.pointerType === 'mouse') return toggleControls(event)
    const bounds = stage.getBoundingClientRect()
    const x = player.classList.contains('rotated')
      ? (event.clientY - bounds.top) / bounds.height
      : (event.clientX - bounds.left) / bounds.width
    const side = event.detail === 0 ? 0 : x < .38 ? -1 : x > .62 ? 1 : 0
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
    }, 380)
  }

  // Use the touch itself, not the synthetic click which some mobile browsers
  // delay, retarget or omit. Keep click for mouse, keyboard and assistive tech.
  surface.addEventListener('touchstart', event => {
    contact = event.touches.length === 1 ? { point: event.touches[0], time: event.timeStamp } : null
    if (!contact) cancelTap()
  }, { passive: true })
  surface.addEventListener('touchmove', event => {
    if (!contact) return
    const point = event.touches[0]
    if (event.touches.length !== 1 || Math.hypot(point.clientX - contact.point.clientX,
      point.clientY - contact.point.clientY) > 14) {
      contact = null
      cancelTap()
    }
  }, { passive: true })
  surface.addEventListener('touchcancel', () => {
    contact = null
    cancelTap()
  })
  surface.addEventListener('touchend', event => {
    const start = contact
    contact = null
    lastTouch = event.timeStamp
    if (event.defaultPrevented) return
    if (event.cancelable) event.preventDefault()
    if (!start || event.touches.length || event.timeStamp - start.time >= 500) return
    const end = event.changedTouches[0]
    if (end.identifier === start.point.identifier) tap(start.point)
  }, { passive: false })
  surface.addEventListener('click', event => {
    if (event.detail && event.timeStamp - lastTouch < 500) return
    tap(event)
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
  stage.addEventListener('pointercancel', () => reveal())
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
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const theme = document.querySelector('meta[name="theme-color"]')
  let normalColor = theme.content
  let autoFullscreen = false
  let pendingFullscreen = false
  let watching = false
  function updateOrientation(retry = false) {
    if (!orientPhone) return
    const open = !player.hidden && !player.classList.contains('floating') && !stage.classList.contains('audio') && !pip?.active()
    const opening = open && !watching
    watching = open
    const manual = player.classList.contains('theater') && !autoFullscreen
    orientPhone(!open ? 'portrait' : manual ? 'landscape' : 'auto', retry)
    if (opening && landscape.matches && !manual && !autoFullscreen) enterFullscreen(true)
  }
  let transition, railTransition
  function cancelTransition() {
    transition?.cancel()
    railTransition?.cancel()
  }
  function resizeStage(change, physicalRotation = false) {
    cancelTransition()
    // Let the desktop browser resize the video without a second zoom or fade.
    if (desktop?.matches || reducedMotion.matches || player.hidden ||
        player.classList.contains('floating') || stage.classList.contains('audio')) return change()
    const before = stage.getBoundingClientRect()
    const wasRotated = player.classList.contains('rotated')
    change()
    const after = stage.getBoundingClientRect()
    if (!before.width || !after.width) return
    const rotated = player.classList.contains('rotated')
    // Keep the existing quarter-turn transition for upright tablets.
    const turn = physicalRotation || wasRotated === rotated ? 0 : rotated ? -90 : 90
    const entering = player.classList.contains('theater')
    const scale = turn ? (rotated ? before.width / after.height : before.height / after.width)
      : entering ? Math.max(.45, Math.min(.86, before.width / after.width)) : 1.12
    const dx = before.left + before.width / 2 - after.left - after.width / 2
    const dy = before.top + before.height / 2 - after.top - after.height / 2
    const shift = rotated ? [dy, -dx] : [dx, dy]
    const [x, y] = turn ? shift : shift.map(value => Math.min(120, Math.max(-120, value)))
    transition = stage.animate([
      { transform: `translate(${x}px,${y}px) rotate(${turn}deg) scale(${scale})`, opacity: .78, clipPath: 'inset(0 round 18px)' },
      { transform: 'none', opacity: 1, clipPath: 'inset(0 round 0px)' }
    ], { id: 'cinema', duration: 390, easing: 'cubic-bezier(.2,.8,.25,1)' })
  }
  function rotatePlayer() {
    // Phones always follow the real viewport, even if the OS denies a lock.
    player.classList.toggle('rotated', !orientPhone && player.classList.contains('theater') && !landscape.matches && touch.matches)
    cancelTap()
  }
  function setCinema(on, animate = false) {
    if (player.classList.contains('cinema') === on) return
    const moving = animate && desktopVideo() && !player.hidden && !reducedMotion.matches
    // Measure before cancelling so another press can reverse the current motion.
    const before = moving ? stage.getBoundingClientRect() : null
    // A keyboard shortcut from the comments should not drag the video across the page.
    const visible = before?.width && before.top + before.height > player.getBoundingClientRect().top
    const radius = visible && getComputedStyle(stage).borderRadius
    cancelTransition()
    player.classList.toggle('cinema', on)
    cinema.setAttribute('aria-pressed', String(on))
    cinema.title = on ? 'Esci dalla modalità cinema (T)' : 'Modalità cinema (T)'
    player.scrollTop = 0
    reveal()
    if (!visible) return
    const after = stage.getBoundingClientRect()
    if (!after.width) return

    // Resize the frame itself. The picture keeps its aspect ratio, the controls
    // stay the same size and the title follows the bottom edge of the player.
    const timing = { id: 'cinema', duration: 420, easing: 'cubic-bezier(.22,.75,.22,1)' }
    transition = stage.animate([
      { width: before.width + 'px', height: before.height + 'px', maxHeight: 'none',
        marginLeft: before.left - after.left + 'px', marginTop: before.top - after.top + 'px',
        borderRadius: radius, zIndex: 1 },
      { width: after.width + 'px', height: after.height + 'px', maxHeight: 'none',
        marginLeft: '0px', marginTop: '0px', borderRadius: getComputedStyle(stage).borderRadius, zIndex: 1 }
    ], timing)
    railTransition = player.querySelector('#watch-rail').animate([
      { opacity: 0, transform: on ? 'translateY(22px)' : 'translateX(26px)' },
      { opacity: 1, transform: 'none' }
    ], { ...timing, duration: 300, delay: 120, fill: 'backwards' })
  }
  cinema.addEventListener('click', () => {
    if (desktop?.matches && !player.classList.contains('theater')) setCinema(!player.classList.contains('cinema'), true)
  })
  desktop?.addEventListener('change', () => setCinema(false))
  function theater(on, automatic = false) {
    pendingFullscreen = false
    autoFullscreen = on && automatic
    if (on && !player.classList.contains('theater')) normalColor = theme.content
    theme.content = on ? '#000000' : normalColor
    resizeStage(() => {
      player.classList.toggle('theater', on)
      rotatePlayer()
      player.scrollTop = 0
    })
    setButton(fullscreen, on ? 'shrink' : 'fullscreen', on ? 'Esci da schermo intero' : 'Schermo intero')
    updateOrientation()
    reveal()
  }
  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement
  }
  async function leaveBrowserFullscreen() {
    if (fullscreenElement() !== player) return
    try {
      if (document.exitFullscreen) await document.exitFullscreen()
      else await document.webkitExitFullscreen()
    } catch { /* The browser may already be closing fullscreen. */ }
  }
  function exitFullscreen() {
    if (!player.classList.contains('theater')) return false
    // Keep the full frame until fullscreenchange restores the window bounds.
    if (!desktopVideo() || player.hidden || fullscreenElement() !== player) theater(false)
    leaveBrowserFullscreen()
    return true
  }
  function enterFullscreen(automatic = false) {
    if (pip?.active()) {
      if (automatic) return
      pip.exit()
    }
    theater(true, automatic)
    // Only fullscreen the container. iPhone's video-only API replaces our controls.
    if (automatic && !navigator.userActivation?.isActive) return
    requestBrowserFullscreen()
  }
  async function requestBrowserFullscreen() {
    try {
      if (document.fullscreenEnabled) await player.requestFullscreen({ navigationUI: 'hide' })
      else if (document.webkitFullscreenEnabled) await player.webkitRequestFullscreen()
    } catch { /* Keep the viewport layout when the browser denies fullscreen. */ }
  }
  function restoreFullscreen() {
    // A reload loses the original gesture. Fill the viewport immediately,
    // and let Play or F finish native fullscreen if the browser blocks it.
    if (!player.classList.contains('theater')) theater(true)
    if (fullscreenElement() === player || !(document.fullscreenEnabled || document.webkitFullscreenEnabled)) return
    pendingFullscreen = true
    setButton(fullscreen, 'fullscreen', 'Schermo intero')
    requestBrowserFullscreen()
  }
  function completeFullscreen() {
    if (!pendingFullscreen) return false
    pendingFullscreen = false
    setButton(fullscreen, 'shrink', 'Esci da schermo intero')
    requestBrowserFullscreen()
    return true
  }
  fullscreen.addEventListener('click', () => {
    if (!completeFullscreen() && !exitFullscreen()) enterFullscreen()
  })
  landscape.addEventListener('change', event => {
    if (player.classList.contains('theater')) {
      if ((autoFullscreen || orientPhone) && !event.matches) exitFullscreen()
      else if (touch.matches) resizeStage(rotatePlayer, true)
      return
    }
    if (event.matches && touch.matches && !player.hidden && !player.classList.contains('floating') && !stage.classList.contains('audio')) enterFullscreen(true)
  })
  function fullscreenChanged() {
    const current = fullscreenElement()
    if (current === player && pendingFullscreen) {
      pendingFullscreen = false
      setButton(fullscreen, 'shrink', 'Esci da schermo intero')
    }
    if (current === player && !player.classList.contains('theater')) leaveBrowserFullscreen()
    else if (!current && player.classList.contains('theater')) theater(false)
    updateOrientation(true)
  }
  document.addEventListener('fullscreenchange', fullscreenChanged)
  document.addEventListener('webkitfullscreenchange', fullscreenChanged)

  player.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Tab') {
      keyboard = true
      reveal()
      return
    }
    // On desktop the document handles these keys, including outside the stage.
    if (desktop?.matches || !stage.contains(event.target) || event.target.matches('input, select')) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') skip(event.key === 'ArrowLeft' ? -10 : 10)
    else if (event.key === 'k' || (event.key === ' ' && event.target === surface)) toggle.click()
    else if (event.key === 'f' && !player.classList.contains('floating') && !stage.classList.contains('audio')) fullscreen.click()
    else return
    event.preventDefault()
  })

  function reset() {
    labelSurface()
    contact = null
    closeSettings()
    cancelTap()
    if (player.hidden || player.classList.contains('floating')) {
      cancelTransition()
      exitFullscreen()
      setCinema(false)
      keyboard = false
    }
    updateOrientation()
    reveal()
  }

  function setMode(mode) {
    stage.classList.toggle('audio', mode === 'audio')
    for (const button of stage.querySelectorAll('[data-mode]')) button.hidden = button.dataset.mode === mode
    if (mode === 'audio') {
      exitFullscreen()
      setCinema(false)
    }
    reset()
  }

  return { setMode, reveal, resumed, skip, reset, setting, exitFullscreen, restoreFullscreen, completeFullscreen,
    setCinema, closeSettings, updateOrientation }
}
