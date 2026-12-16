import { uiPoint, uiRect } from './orientation.js'

// The fixed player supplies the usable rectangle, including the safe areas.
// Keep alignment in CSS so rotation, resizing and queue height changes
// preserve the chosen corner without recalculating pixel coordinates.
export function nearestCorner(rect, bounds) {
  const horizontal = rect.left + rect.width / 2 < bounds.left + bounds.width / 2 ? 'left' : 'right'
  const vertical = rect.top + rect.height / 2 < bounds.top + bounds.height / 2 ? 'top' : 'bottom'
  return vertical + '-' + horizontal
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
  const key = 'nt-mini-corner'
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

  function snap(corner) {
    const from = uiRect(deck)
    cancelMotion()
    deck.style.removeProperty('translate')
    player.dataset.corner = corner
    const to = uiRect(deck)
    animate(deck, [
      { transform: 'translate(' + (from.left - to.left) + 'px,' + (from.top - to.top) + 'px)' },
      { transform: 'none' }
    ], 340, 'cubic-bezier(.2,.82,.22,1.05)')
    preferred = corner
    try { localStorage.setItem(key, corner) } catch {}
  }

  deck.addEventListener('pointerdown', event => {
    ignoreClick = false
    if (mini.hidden || !event.isPrimary || event.button !== 0 || !event.target.closest('#mini, #queue-heading') ||
        event.target.closest('input')) return
    // Capture before the first move, which can already be outside the card.
    const handle = event.target.closest('button') || mini
    handle.setPointerCapture(event.pointerId)
    const { clientX: x, clientY: y } = uiPoint(event)
    drag = { id: event.pointerId, x, y, handle }
  })
  deck.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return
    const { clientX, clientY } = uiPoint(event)
    const dx = clientX - drag.x, dy = clientY - drag.y
    if (!drag.rect) {
      if (Math.hypot(dx, dy) < 6) return
      ignoreClick = true
      deck.classList.add('moving')
      cancelMotion()
      drag.rect = uiRect(deck)
    }
    const bounds = uiRect(player)
    const x = Math.max(bounds.left - drag.rect.left, Math.min(dx, bounds.right - drag.rect.right))
    const y = Math.max(bounds.top - drag.rect.top, Math.min(dy, bounds.bottom - drag.rect.bottom))
    deck.style.translate = x + 'px ' + y + 'px'
  })
  // A fast touch drag must not start a browser fling that eats the next tap.
  deck.addEventListener('touchmove', event => {
    if (drag?.rect && event.cancelable) event.preventDefault()
  }, { passive: false })

  function release(event) {
    if (!drag || event.pointerId !== drag.id) return
    if (event.type === 'lostpointercapture' && event.target !== drag.handle) return
    if (drag.rect) {
      const corner = nearestCorner(uiRect(deck), uiRect(player))
      deck.classList.remove('moving')
      snap(event.type === 'pointercancel' ? player.dataset.corner : corner)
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
    const transformOrigin = player.dataset.corner.replace('-', ' ')
    return animate(player, [
      { transformOrigin, transform: 'scale(1)', opacity: 1 },
      { transformOrigin, transform: 'scale(.94)', opacity: .8, offset: .45 },
      { transformOrigin, transform: 'scale(.8)', opacity: 0 }
    ], 200, 'cubic-bezier(.35,0,.7,1)')
  }

  function show(visible, from) {
    if (visible === !mini.hidden) return
    drag = null
    deck.classList.remove('moving')
    deck.style.removeProperty('translate')
    // A downward dismissal is temporary. The chevron still restores the
    // corner explicitly chosen by dragging the mini-player.
    player.dataset.corner = from?.corner || preferred
    player.classList.toggle('floating', visible)
    mini.hidden = !visible
    player.scrollTop = 0
    if (from?.width) land(from)
    else if (visible) animate(deck, [{ opacity: 0, transform: 'scale(.91)' }, { opacity: 1, transform: 'none' }], 240)
    else cancelMotion()
  }
  return { show, exit, pull, resetPull, returnPull, pullTarget }
}
