import { uiPoint, uiRect } from './orientation.js'

// The fixed player supplies the usable rectangle, including the safe areas.
// Keep alignment in CSS so rotation, resizing and queue height changes
// preserve the chosen corner without recalculating pixel coordinates.
export function nearestCorner(rect, bounds) {
  const horizontal = rect.left + rect.width / 2 < bounds.left + bounds.width / 2 ? 'left' : 'right'
  const vertical = rect.top + rect.height / 2 < bounds.top + bounds.height / 2 ? 'top' : 'bottom'
  return vertical + '-' + horizontal
}

// Only the part pushed past the usable area counts. A slow drag, a pause
// at the edge or a flick back towards the page should still dock normally.
export function stashEdge(overX, overY, samples) {
  const first = samples[0], last = samples.at(-1)
  const dx = last.x - first.x, dy = last.y - first.y
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  const push = horizontal ? overX : overY
  const speed = (horizontal ? dx : dy) / Math.max(16, last.time - first.time)
  if (Math.abs(push) < 24 || speed * Math.sign(push) < .65) return null
  const axis = horizontal ? 'x' : 'y'
  if (samples.some(point => (point[axis] - last[axis]) * Math.sign(push) > 10)) return null
  return horizontal ? (push < 0 ? 'left' : 'right') : (push < 0 ? 'top' : 'bottom')
}

const outside = {
  left: 'translateX(calc(-100% - 32px))', right: 'translateX(calc(100% + 32px))',
  top: 'translateY(calc(-100% - 32px))', bottom: 'translateY(calc(100% + 32px))'
}

// Dock geometry determines the animation, not how far a finger has to move.
// Measure a short flick over the gesture, including a slow final sample.
export function shouldFoldVideo(distance, elapsed, peak) {
  if (distance >= 72) return true
  return distance >= 44 && peak - distance < 12 && distance >= elapsed * .45
}

// Follow the finger with the picture's centre. Use the actual distance to
// the dock so a slow pull can be reversed anywhere along the same path.
export function pullFrame(distance, rect, bottom, dx = 0) {
  const compact = Math.min(.64, 260 / rect.width)
  const travel = Math.max(1, bottom - rect.top - rect.height * (1 + compact) / 2)
  const progress = Math.max(0, Math.min(1, distance / travel))
  const scale = 1 - (1 - compact) * progress
  const inset = (1 - scale) * rect.width
  const x = Math.max(0, Math.min(inset, inset / 2 + dx))
  const y = progress * Math.max(0, bottom - rect.top - rect.height * compact)
  return { x, y, scale, progress }
}

export function floatingPlayer(player, animate) {
  const deck = player.querySelector('.deck')
  const mini = player.querySelector('#mini')
  const stage = player.querySelector('#stage')
  const details = player.querySelector('#watch-body')
  const shade = player.querySelector('#pull-shade')
  const queuePanel = player.querySelector('#queue-panel')
  const resize = player.querySelector('#mini-resize')
  const restore = player.querySelector('#mini-restore')
  const key = 'nt-mini-corner'
  const widthKey = 'nt-mini-width'
  const savedWidth = Number(localStorage.getItem(widthKey))
  if (savedWidth >= 200 && savedWidth <= 720) player.style.setProperty('--mini-width', savedWidth + 'px')
  const saved = localStorage.getItem(key)
  let preferred = /^(top|bottom)-(left|right)$/.test(saved) ? saved : 'bottom-right'
  player.dataset.corner = preferred
  let drag, ignoreClick = false

  function cancelMotion() {
    for (const effect of deck.getAnimations()) if (effect.id === 'cinema') effect.cancel()
  }

  // Width transitions belong to the queue toggle. A viewport resize should
  // immediately place the mini-player at its final size in the same corner.
  window.addEventListener('resize', () => {
    if (mini.hidden) return
    for (const effect of deck.getAnimations()) {
      if (effect.transitionProperty === 'width') effect.finish()
    }
  })

  function snap(corner, edge) {
    const from = uiRect(deck)
    cancelMotion()
    deck.style.removeProperty('translate')
    player.dataset.corner = corner
    const to = uiRect(deck)
    const start = 'translate(' + (from.left - to.left) + 'px,' + (from.top - to.top) + 'px)'
    if (edge) {
      player.dataset.stashed = edge
      deck.inert = true
      restore.hidden = false
      animate(deck, [{ transform: start, opacity: 1 }, { transform: outside[edge], opacity: 0 }], 205, 'ease-in')
      animate(restore, [{ opacity: 0, scale: '.7' }, { opacity: 1, scale: '1' }], 260)
    } else {
      animate(deck, [{ transform: start }, { transform: 'none' }], 340, 'cubic-bezier(.2,.82,.22,1.05)')
    }
    preferred = corner
    try { localStorage.setItem(key, corner) } catch {}
  }

  function unstash() {
    delete player.dataset.stashed
    deck.inert = false
    restore.hidden = true
  }
  restore.addEventListener('click', event => {
    const edge = player.dataset.stashed
    unstash()
    animate(deck, [{ transform: outside[edge], opacity: 0 }, { transform: 'none', opacity: 1 }], 285)
    if (!event.detail) mini.querySelector('#mini-surface').focus({ preventScroll: true })
  })

  function setWidth(width, save = false) {
    if (!Number.isFinite(width)) return player.style.removeProperty('--mini-width')
    width = Math.max(200, Math.min(720, Math.round(width)))
    player.style.setProperty('--mini-width', width + 'px')
    if (save) {
      try { localStorage.setItem(widthKey, width) } catch {}
    }
  }
  resize.addEventListener('click', () => {
    setWidth(null)
    try { localStorage.removeItem(widthKey) } catch {}
  })
  resize.addEventListener('keydown', event => {
    if (event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const direction = player.dataset.corner.endsWith('left') ? 1 : -1
    setWidth(uiRect(deck).width + (event.key === 'ArrowRight' ? 24 : -24) * direction, true)
  })

  deck.addEventListener('pointerdown', event => {
    ignoreClick = false
    if (mini.hidden || !event.isPrimary || event.button !== 0 || !event.target.closest('#mini, #queue-heading') ||
        event.target.closest('input')) return
    // Capture before the first move, which can already be outside the card.
    const handle = event.target.closest('button') || mini
    handle.setPointerCapture(event.pointerId)
    const { clientX: x, clientY: y } = uiPoint(event)
    drag = { id: event.pointerId, x, y, handle, samples: [{ x, y, time: event.timeStamp }] }
  })
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return
    const { clientX, clientY } = uiPoint(event)
    const dx = clientX - drag.x, dy = clientY - drag.y
    if (!drag.rect) {
      if (Math.hypot(dx, dy) < 6) return
      ignoreClick = true
      deck.classList.add('moving')
      cancelMotion()
      drag.rect = uiRect(deck)
      drag.bounds = uiRect(player)
      drag.previousWidth = parseFloat(player.style.getPropertyValue('--mini-width'))
    }
    const { bounds, rect, samples } = drag
    if (drag.handle === resize) {
      const direction = player.dataset.corner.endsWith('left') ? 1 : -1
      setWidth(Math.min(bounds.width, rect.width + direction * dx))
      return
    }
    const x = Math.max(bounds.left - rect.left, Math.min(dx, bounds.right - rect.right))
    const y = Math.max(bounds.top - rect.top, Math.min(dy, bounds.bottom - rect.bottom))
    const time = event.timeStamp
    while (samples.length && time - samples[0].time > 100) samples.shift()
    samples.push({ x: clientX, y: clientY, time })
    drag.overX = dx - x
    drag.overY = dy - y
    // Let the card give a little as it reaches the edge.
    deck.style.translate = (x + 26 * Math.tanh(drag.overX / 58)) + 'px ' + (y + 26 * Math.tanh(drag.overY / 58)) + 'px'
  }
  deck.addEventListener('pointermove', move)
  // A fast touch drag must not start a browser fling that eats the next tap.
  deck.addEventListener('touchmove', event => {
    if (drag?.rect && event.cancelable) event.preventDefault()
  }, { passive: false })

  function release(event) {
    if (!drag || event.pointerId !== drag.id) return
    if (event.type === 'lostpointercapture' && event.target !== drag.handle) return
    const released = event.type === 'pointerup'
    if (released) move(event)
    if (drag.rect) {
      if (drag.handle === resize) {
        setWidth(released ? uiRect(deck).width : drag.previousWidth, released)
      } else {
        const corner = released ? nearestCorner(uiRect(deck), uiRect(player)) : player.dataset.corner
        snap(corner, released && stashEdge(drag.overX, drag.overY, drag.samples))
      }
      deck.classList.remove('moving')
    }
    drag = null
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) deck.addEventListener(type, release)
  deck.addEventListener('click', event => {
    if (!ignoreClick || !event.detail) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
  deck.addEventListener('keydown', event => {
    if (mini.hidden || !event.altKey || !event.key.startsWith('Arrow')) return
    const [y, x] = player.dataset.corner.split('-')
    const corner = { ArrowLeft: y + '-left', ArrowRight: y + '-right', ArrowUp: 'top-' + x, ArrowDown: 'bottom-' + x }
    if (corner[event.key]) {
      event.preventDefault()
      snap(corner[event.key])
    }
  })

  // Read geometry once, then coalesce touch events into a single transform
  // per frame. Never resize the video or recalculate the queue during a pull.
  let pullState
  function pull(distance, dx) {
    if (!pullState) {
      const dock = document.querySelector('footer .dock').getBoundingClientRect()
      pullState = {
        origin: stage.getBoundingClientRect(),
        bottom: dock.top - 10 - (queuePanel.hidden ? 0 : 58), // gap and optional summary
        frame: null
      }
      const { left, top } = pullState.origin
      player.style.transformOrigin = left + 'px ' + top + 'px'
      player.classList.add('pulling')
    }
    const state = pullState
    state.position = pullFrame(distance, state.origin, state.bottom, dx)
    if (state.frame === null) {
      state.frame = requestAnimationFrame(() => {
        state.frame = null
        const { x, y, scale, progress } = state.position
        player.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + scale + ')'
        // Fade the text before revealing the feed, so the two never overlap.
        details.style.opacity = Math.max(0, 1 - progress * 6)
        shade.style.opacity = Math.max(0, Math.min(1, 2 - progress * 6))
      })
    }
    return state.position.progress
  }

  function restoreDetails() {
    details.style.removeProperty('opacity')
    shade.style.removeProperty('opacity')
  }

  function resetPull() {
    if (!pullState) return
    cancelAnimationFrame(pullState.frame)
    pullState = null
    player.classList.remove('pulling', 'returning')
    player.style.removeProperty('transform')
    player.style.removeProperty('transform-origin')
    restoreDetails()
  }

  function returnPull() {
    cancelAnimationFrame(pullState.frame)
    player.classList.add('returning')
    restoreDetails()
    return player.animate([{ transform: player.style.transform || 'none' }, { transform: 'none' }],
      { duration: 190, easing: 'cubic-bezier(.2,.8,.25,1)', fill: 'forwards' })
  }

  function pullTarget() {
    // Reduced motion skips the animated preview but uses the same corner.
    const target = { corner: 'bottom-right' }
    if (!pullState) return target
    const { origin, position: { x, y, scale } } = pullState
    return { ...target, left: origin.left + x, top: origin.top + y, width: origin.width * scale }
  }

  function land(from) {
    // Measure the real destination after the queue, safe areas and saved
    // corner have taken effect. The media stays mounted in the same stage.
    player.classList.add('landing')
    const to = stage.getBoundingClientRect()
    const card = deck.getBoundingClientRect()
    player.classList.remove('landing')
    if (!to.width) return
    const scale = from.width / to.width
    const x = from.left - card.left - (to.left - card.left) * scale
    const y = from.top - card.top - (to.top - card.top) * scale
    const start = { transformOrigin: '0 0', transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' }
    const end = { transformOrigin: '0 0', transform: 'none' }
    if (!queuePanel.hidden) {
      const crop = [to.top - card.top, card.right - to.right, card.bottom - to.bottom, to.left - card.left]
      start.clipPath = 'inset(' + crop.join('px ') + 'px round ' + 23 / scale + 'px)'
      end.clipPath = 'inset(0px round 23px)'
    }
    animate(deck, [start, end], 295, 'cubic-bezier(.2,.78,.22,1)')
    animate(mini, [{ opacity: 0 }, { opacity: 1 }], 230)
  }

  // The fixed container shares the pinned corner with the card. Animating
  // it leaves the deck's own snap or queue transition undisturbed.
  function exit() {
    if (mini.hidden) return
    if (player.classList.contains('music-bar')) {
      return animate(deck, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(12px)' }], 160)
    }
    const transformOrigin = player.dataset.corner.replace('-', ' ')
    return animate(player, [
      { transformOrigin, transform: 'scale(1)', opacity: 1 },
      { transformOrigin, transform: 'scale(.94)', opacity: .8, offset: .45 },
      { transformOrigin, transform: 'scale(.8)', opacity: 0 }
    ], 200, 'cubic-bezier(.35,0,.7,1)')
  }

  function show(visible, from) {
    // Audio uses the same controls whether it came from Music or a video.
    const bar = visible && stage.classList.contains('audio')
    if (visible === !mini.hidden && bar === player.classList.contains('music-bar')) return
    player.classList.toggle('music-bar', bar)
    unstash()
    drag = null
    deck.classList.remove('moving')
    deck.style.removeProperty('translate')
    // A downward dismissal is temporary. The chevron still restores the
    // corner explicitly chosen by dragging the mini-player.
    player.dataset.corner = from?.corner || preferred
    player.classList.toggle('floating', visible)
    mini.hidden = !visible
    player.scrollTop = 0
    if (bar) animate(deck, [{ transform: 'translateY(18px)', opacity: 0 }, { transform: 'none', opacity: 1 }], 240)
    else if (from?.width) land(from)
    else if (visible && !player.classList.contains('landing')) animate(deck, [{ opacity: 0, transform: 'scale(.91)' }, { opacity: 1, transform: 'none' }], 240)
    else cancelMotion()
  }
  return { show, exit, pull, resetPull, returnPull, pullTarget }
}
