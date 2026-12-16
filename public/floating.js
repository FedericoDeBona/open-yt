// The fixed player supplies the usable rectangle, including the safe areas.
// Keep alignment in CSS so rotation, resizing and queue height changes
// preserve the chosen corner without recalculating pixel coordinates.
export function nearestCorner(rect, bounds) {
  const horizontal = rect.left + rect.width / 2 < bounds.left + bounds.width / 2 ? 'left' : 'right'
  const vertical = rect.top + rect.height / 2 < bounds.top + bounds.height / 2 ? 'top' : 'bottom'
  return vertical + '-' + horizontal
}

export function floatingPlayer(player, animate) {
  const deck = player.querySelector('.deck')
  const mini = player.querySelector('#mini')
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

  function show(visible) {
    if (visible === !mini.hidden) return
    drag = null
    deck.classList.remove('moving')
    deck.style.removeProperty('translate')
    player.classList.toggle('floating', visible)
    mini.hidden = !visible
    player.scrollTop = 0
    if (visible) animate(deck, [{ opacity: 0, transform: 'scale(.91)' }, { opacity: 1, transform: 'none' }], 240)
    else cancelMotion()
  }
  return { show }
}
