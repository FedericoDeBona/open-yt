// The fixed player supplies the usable rectangle, including the safe areas.
// Keep alignment in CSS so rotation, resizing and queue height changes
// preserve the chosen corner without recalculating pixel coordinates.
export function nearestCorner(rect, bounds) {
  const horizontal = rect.left + rect.width / 2 < bounds.left + bounds.width / 2 ? 'left' : 'right'
  const vertical = rect.top + rect.height / 2 < bounds.top + bounds.height / 2 ? 'top' : 'bottom'
  return vertical + '-' + horizontal
}

// Keep the picture under the finger while the watch page recedes. A long
// pull continues to move the card after it reaches its compact size.
export function pullFrame(distance, rect, height, left) {
  const progress = Math.min(1, distance / 190)
  const fold = 1 - (1 - progress) ** 2
  const scale = 1 - fold * (1 - Math.min(.64, 260 / rect.width))
  const inset = (1 - scale) * rect.width
  const x = inset * (.5 + (left ? -.42 : .42) * fold)
  const y = Math.min(distance + (1 - scale) * rect.height / 2,
    Math.max(0, height - rect.top - rect.height * scale - 12))
  return { x, y, scale, fold }
}

export function floatingPlayer(player, animate) {
  const deck = player.querySelector('.deck')
  const mini = player.querySelector('#mini')
  const stage = player.querySelector('#stage')
  const key = 'nt-mini-corner'
  const saved = localStorage.getItem(key)
  player.dataset.corner = /^(top|bottom)-(left|right)$/.test(saved) ? saved : 'bottom-right'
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

  let origin
  function pull(distance) {
    if (!origin) {
      origin = stage.getBoundingClientRect()
      player.classList.add('pulling')
    }
    const { x, y, scale, fold } = pullFrame(distance, origin, window.innerHeight, player.dataset.corner.endsWith('left'))
    stage.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + scale + ')'
    stage.style.setProperty('--compact', scale)
    stage.style.borderRadius = 23 * fold / scale + 'px'
    player.style.setProperty('--fold', fold)
    player.style.setProperty('--drop', distance + 'px')
  }

  function resetPull() {
    if (!origin) return
    origin = null
    player.classList.remove('pulling')
    stage.style.removeProperty('transform')
    stage.style.removeProperty('border-radius')
    stage.style.removeProperty('--compact')
    player.style.removeProperty('--fold')
    player.style.removeProperty('--drop')
  }

  function land(from) {
    // Measure the real destination after the queue, safe areas and saved
    // corner have taken effect. The media stays mounted in the same stage.
    player.classList.add('landing')
    const to = stage.getBoundingClientRect()
    const card = deck.getBoundingClientRect()
    player.classList.remove('landing')
    if (!to.width || !from.width) return
    const scale = from.width / to.width
    const x = from.left - card.left - (to.left - card.left) * scale
    const y = from.top - card.top - (to.top - card.top) * scale
    const crop = [to.top - card.top, card.right - to.right, card.bottom - to.bottom, to.left - card.left]
    animate(deck, [
      { transformOrigin: '0 0', transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')',
        clipPath: 'inset(' + crop.join('px ') + 'px round ' + 23 / scale + 'px)' },
      { transformOrigin: '0 0', transform: 'none', clipPath: 'inset(0px round 23px)' }
    ], 340, 'cubic-bezier(.2,.78,.22,1)')
  }

  function show(visible, from) {
    if (visible === !mini.hidden) return
    drag = null
    deck.classList.remove('moving')
    deck.style.removeProperty('translate')
    player.classList.toggle('floating', visible)
    mini.hidden = !visible
    player.scrollTop = 0
    if (from) land(from)
    else if (visible) animate(deck, [{ opacity: 0, transform: 'scale(.91)' }, { opacity: 1, transform: 'none' }], 240)
    else cancelMotion()
  }
  return { show, pull, resetPull }
}
