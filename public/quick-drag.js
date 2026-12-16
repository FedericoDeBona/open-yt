import { uiPoint, uiRect } from './orientation.js'

// Leave ordinary swipes to native scrolling. Once a stationary press lifts
// a cover, keep the DOM still and translate the neighbours into their slots.
export function quickDrag(row, { hold, move, release }) {
  let drag, frame, blockClick = false

  function start(target, input, mouse) {
    const point = uiPoint(input)
    if (drag) return finish(false)
    blockClick = false
    const open = target.closest('.quick-open')
    if (!open) return
    const card = open.parentElement
    const cards = [...row.children]
    const from = cards.indexOf(card)
    const timer = setTimeout(() => {
      if (!card.isConnected || row.hidden) return finish(false)
      drag.ready = true
      open.classList.remove('holding')
      row.classList.add('reordering')
      card.classList.add('lifted')
    }, 350)
    drag = {
      open, card, cards, from, to: from, mouse, timer,
      feedback: setTimeout(() => open.classList.add('holding'), 90),
      x: point.clientX, y: point.clientY, scroll: row.scrollLeft
    }
  }

  function position(time) {
    const d = drag
    const bounds = uiRect(row)
    const edge = Math.min(60, bounds.width / 6)
    const speed = Math.max(0, d.current - bounds.right + edge) - Math.max(0, bounds.left + edge - d.current)
    const delta = Math.max(0, Math.min(48, time - (d.last || time)))
    d.last = time
    if (speed) row.scrollLeft += Math.max(-1, Math.min(1, speed / edge)) * delta * .78
    const dx = d.current - d.x + row.scrollLeft - d.scroll
    const distance = Math.min((d.cards.length - 1 - d.from) * d.step, Math.max(-d.from * d.step, dx))
    d.card.style.translate = distance + 'px'
    const to = d.from + Math.round(distance / d.step)
    if (to !== d.to) {
      d.to = to
      d.cards.forEach((card, i) => {
        if (card === d.card) return
        const shift = i >= to && i < d.from ? 1 : i <= to && i > d.from ? -1 : 0
        card.style.translate = shift * d.step + 'px'
      })
    }
    if (speed && (speed < 0 ? row.scrollLeft > 0 : row.scrollLeft < row.scrollWidth - row.clientWidth - 1)) {
      frame = requestAnimationFrame(position)
    }
  }

  function update(event, input) {
    const point = uiPoint(input)
    const dx = Math.abs(point.clientX - drag.x), dy = Math.abs(point.clientY - drag.y)
    if (!drag.ready) {
      if (Math.max(dx, dy) >= 8) finish(false)
      return
    }
    if (event.cancelable) event.preventDefault()
    if (!drag.moving && Math.max(dx, dy) < 7) return
    if (!drag.moving && dy > dx * 1.5) return finish(false)
    if (drag.cards.length === 1) return finish(false)
    if (!drag.moving) {
      drag.moving = true
      drag.step = drag.cards[1].offsetLeft - drag.cards[0].offsetLeft
    }
    drag.current = point.clientX
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(position)
  }

  function finish(commit, event) {
    const d = drag
    if (!d) return
    clearTimeout(d.timer)
    clearTimeout(d.feedback)
    cancelAnimationFrame(frame)
    if (commit && d.moving) {
      position(performance.now())
      cancelAnimationFrame(frame)
    }
    drag = null
    d.open.classList.remove('holding')
    d.card.classList.remove('lifted')
    if (d.ready) {
      row.classList.remove('reordering')
      for (const card of d.cards) card.style.removeProperty('translate')
    }
    if (!commit || d.ready) {
      blockClick = true
      if (event?.cancelable) event.preventDefault()
    }
    if (commit && d.ready && !d.moving) hold(d.card)
    if (commit && d.to !== d.from) move(d.from, d.to)
    release()
  }

  row.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) return finish(false)
    start(event.target, event.touches[0], false)
  }, { passive: true })
  row.addEventListener('touchmove', event => {
    if (!drag || drag.mouse) return
    if (event.touches.length !== 1 || !event.cancelable) return finish(false)
    update(event, event.touches[0])
  }, { passive: false })
  row.addEventListener('touchend', event => finish(true, event), { passive: false })
  row.addEventListener('touchcancel', () => finish(false))
  row.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary) return
    start(event.target, event, true)
    drag?.open.setPointerCapture(event.pointerId)
  })
  row.addEventListener('pointermove', event => { if (drag?.mouse) update(event, event) })
  row.addEventListener('pointerup', event => { if (drag?.mouse) finish(true, event) })
  for (const type of ['pointercancel', 'lostpointercapture']) {
    row.addEventListener(type, () => { if (drag?.mouse) finish(false) })
  }
  row.addEventListener('dragstart', event => event.preventDefault())
  row.addEventListener('click', event => {
    if (!blockClick || !event.detail) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
  row.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault()
      event.stopPropagation()
      return finish(false)
    }
    if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const from = [...row.children].indexOf(event.target.closest('.quick-card'))
    const to = from + (event.key === 'ArrowLeft' ? -1 : 1)
    if (from < 0 || !row.children[to]) return
    move(from, to)
    row.children[to]?.querySelector('.quick-open').focus()
  })
  const cancel = () => finish(false)
  window.addEventListener('blur', cancel)
  window.addEventListener('resize', cancel)
  return { cancel, active: () => !!drag }
}
