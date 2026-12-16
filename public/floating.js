// The fixed player supplies the usable rectangle, including the safe areas.
// Keep alignment in CSS so rotation, resizing and queue height changes
// preserve the chosen corner without recalculating pixel coordinates.
export function nearestCorner(rect, bounds) {
  const horizontal = rect.left + rect.width / 2 < bounds.left + bounds.width / 2 ? 'left' : 'right'
  const vertical = rect.top + rect.height / 2 < bounds.top + bounds.height / 2 ? 'top' : 'bottom'
  return vertical + '-' + horizontal
}

// Keep the centre under the gesture, independent of the last pinned corner.
// Once compact, the video can travel to (but never below) its resting place.
export function pullFrame(distance, rect, bottom, dx = 0) {
  const remaining = Math.max(0, 1 - distance / 210)
  const compact = Math.min(.64, 260 / rect.width)
  const scale = compact + (1 - compact) * remaining ** 2
  const inset = (1 - scale) * rect.width
  const x = Math.max(0, Math.min(inset, inset / 2 + dx))
  const y = Math.min(distance + (1 - scale) * rect.height / 2,
    Math.max(0, bottom - rect.top - rect.height * scale))
  return { x, y, scale }
}

export function floatingPlayer(player, animate) {
  const deck = player.querySelector('.deck')
  const mini = player.querySelector('#mini')
  const stage = player.querySelector('#stage')
  const queuePanel = player.querySelector('#queue-panel')
  const key = 'nt-mini-corner'
  const saved = localStorage.getItem(key)
  let preferred = /^(top|bottom)-(left|right)$/.test(saved) ? saved : 'bottom-right'
  player.dataset.corner = preferred
  let drag, ignoreClick = false

  function cancelMotion() {
    for (const effect of deck.getAnimations()) if (effect.id === 'cinema') effect.cancel()
  }

  function snap(corner) {
    const from = deck.getBoundingClientRect()
    cancelMotion()
    deck.style.removeProperty('translate')
    player.dataset.corner = corner
    const to = deck.getBoundingClientRect()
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
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, handle }
  })
  deck.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!drag.rect) {
      if (Math.hypot(dx, dy) < 6) return
      ignoreClick = true
      deck.classList.add('moving')
      cancelMotion()
      drag.rect = deck.getBoundingClientRect()
    }
    const bounds = player.getBoundingClientRect()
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
      const corner = nearestCorner(deck.getBoundingClientRect(), player.getBoundingClientRect())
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
      player.classList.add('pulling')
    }
    const state = pullState
    state.position = pullFrame(distance, state.origin, state.bottom, dx)
    if (state.frame !== null) return
    state.frame = requestAnimationFrame(() => {
      state.frame = null
      const { x, y, scale } = state.position
      stage.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + scale + ')'
    })
  }

  function resetPull() {
    if (!pullState) return
    cancelAnimationFrame(pullState.frame)
    pullState = null
    player.classList.remove('pulling', 'returning')
    stage.style.removeProperty('transform')
  }

  function returnPull() {
    cancelAnimationFrame(pullState.frame)
    player.classList.add('returning')
    return stage.animate([{ transform: stage.style.transform || 'none' }, { transform: 'none' }],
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
    const crop = [to.top - card.top, card.right - to.right, card.bottom - to.bottom, to.left - card.left]
    animate(deck, [
      { transformOrigin: '0 0', transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')',
        clipPath: 'inset(' + crop.join('px ') + 'px round ' + 23 / scale + 'px)' },
      { transformOrigin: '0 0', transform: 'none', clipPath: 'inset(0px round 23px)' }
    ], 295, 'cubic-bezier(.2,.78,.22,1)')
    animate(mini, [{ opacity: 0 }, { opacity: 1 }], 230)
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
  return { show, pull, resetPull, returnPull, pullTarget }
}
