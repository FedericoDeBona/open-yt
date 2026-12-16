import { uiPoint } from './orientation.js'

function canAnimate(element) {
  return element?.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Only the sticky heading owns this gesture. The comments below scroll normally.
export function pullToClose(sheet, heading) {
  let drag
  function reset() {
    drag = null
    sheet.classList.remove('dragging')
    sheet.style.removeProperty('transform')
  }
  heading.addEventListener('pointerdown', event => {
    if (!sheet.open || !event.isPrimary || event.button !== 0 || event.target.closest('button')) return
    const { clientX: x, clientY: y } = uiPoint(event)
    drag = { id: event.pointerId, x, y, start: event.timeStamp }
    heading.setPointerCapture(event.pointerId)
  })
  heading.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return
    const { clientX, clientY } = uiPoint(event)
    const dy = clientY - drag.y
    if (!drag.moving) {
      if (Math.max(Math.abs(dy), Math.abs(clientX - drag.x)) < 6) return
      if (dy <= Math.abs(clientX - drag.x)) return reset()
      drag.moving = true
      sheet.classList.add('dragging')
    }
    sheet.style.transform = 'translateY(' + Math.max(0, dy) + 'px)'
  })
  function end(event) {
    if (event.pointerId !== drag?.id) return
    const distance = uiPoint(event).clientY - drag.y
    const flick = distance >= 28 && event.timeStamp - drag.start < 160
    if (event.type === 'pointerup' && drag.moving && (distance >= 60 || flick)) sheet.close()
    reset()
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) heading.addEventListener(type, end)
  sheet.addEventListener('close', reset)
}

// Leave vertical movement to the queue. A swipe is committed on release only.
export function swipeToRemove(row, remove) {
  let drag
  let swiped = false
  row.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    swiped = false
    if (event.target.closest('.icon-button')) return
    const { clientX: x, clientY: y } = uiPoint(event)
    drag = { id: event.pointerId, x, y, dx: 0 }
  })
  row.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return
    const { clientX, clientY } = uiPoint(event)
    const dx = clientX - drag.x
    const dy = clientY - drag.y
    if (!swiped) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return
      if (Math.abs(dx) < Math.abs(dy) * 1.3) {
        drag = null
        return
      }
      swiped = true
      row.setPointerCapture(event.pointerId)
      row.classList.add('swiping')
    }
    drag.dx = dx
    row.style.translate = dx + 'px'
    row.dataset.side = dx > 0 ? 'left' : 'right'
    row.classList.toggle('remove-ready', Math.abs(dx) >= 80)
  })
  function end(event) {
    if (drag?.id !== event.pointerId) return
    // Transferring implicit touch capture from the button also bubbles its loss.
    if (event.type === 'lostpointercapture' && event.target !== row) return
    const { dx } = drag
    drag = null
    const commit = event.type === 'pointerup' && Math.abs(dx) >= 80
    function reset() {
      row.classList.remove('swiping', 'remove-ready')
      row.style.removeProperty('translate')
      row.style.removeProperty('pointer-events')
    }
    if (commit && canAnimate(row)) {
      row.style.pointerEvents = 'none'
      const exit = row.animate([
        { translate: dx + 'px', opacity: 1 },
        { translate: Math.sign(dx) * Math.max(row.offsetWidth, Math.abs(dx)) + 'px', opacity: 0 }
      ], { duration: 150, easing: 'cubic-bezier(.36,0,.8,.55)', id: 'cinema' })
      exit.onfinish = exit.oncancel = () => {
        reset()
        if (row.isConnected) remove()
      }
    } else {
      reset()
      if (commit) remove()
    }
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) row.addEventListener(type, end)
  row.addEventListener('click', event => {
    if (!swiped || !event.detail) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
}

// A scroll, even if it starts on a card, must never trigger the press animation.
export function tapFeedback(button) {
  button.addEventListener('click', () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    button.animate([{ opacity: .66 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
  })
}

const backEdge = 42

// Pick a single destination when the drag becomes horizontal. Reversing the
// gesture can cancel it, but cannot turn a tab change into a page dismissal.
function destination(tab, x, direction) {
  if (x <= backEdge && direction > 0) return 'back'
  if (!tab || x >= window.innerWidth - 18) return null
  return direction < 0 ? tab.nextElementSibling : tab.previousElementSibling
}

function previewTab(tab, next, progress) {
  const shift = (next.offsetLeft - tab.offsetLeft) * progress
  const scale = 1 + (next.offsetWidth / tab.offsetWidth - 1) * progress
  tab.style.setProperty('--indicator', 'translateX(' + shift + 'px) scaleX(' + scale + ')')
}

export function swipeBrowse(view, activePage, back, { nativeEdgeSwipe = false } = {}) {
  let swipe
  let settling
  function cancel() {
    const current = swipe
    swipe = null
    const motion = settling
    settling = null
    motion?.cancel()
    if (!current?.element) return
    const { element, tab, hide } = current
    if (hide) {
      hide()
      element.classList.remove('sliding-back')
    } else tab.style.removeProperty('--indicator')
    element.style.removeProperty('translate')
    element.style.removeProperty('opacity')
  }

  function finish(commit) {
    if (!swipe || settling) return
    const { element, page, tab, hide, width, next } = swipe
    function complete() {
      // A history traversal is asynchronous. Keep the final frame on screen
      // until restoreView swaps the page, or the outgoing page flashes back.
      const accepted = commit && page === activePage()
      if (accepted && next === 'back' && back() === true) return
      cancel()
      if (accepted && next !== 'back') next.click()
    }
    if (!canAnimate(element) || (commit && !hide)) return complete()
    const { translate, opacity } = element.style
    const end = commit ? width : 0
    const frames = hide
      ? [{ translate }, { translate: end + 'px' }]
      : [{ translate, opacity }, { translate: '0px', opacity: 1 }]
    if (!hide) tab.style.removeProperty('--indicator')
    const motion = element.animate(frames, {
      duration: commit ? Math.max(100, 255 * Math.abs(end - parseFloat(translate)) / width) : 230,
      easing: commit ? 'cubic-bezier(.15,.64,.32,1)' : 'cubic-bezier(.2,.82,.32,1)',
      fill: 'forwards', id: 'cinema'
    })
    settling = motion
    motion.onfinish = motion.oncancel = () => {
      if (settling === motion) complete()
    }
  }

  view.addEventListener('touchstart', event => {
    if (settling) return
    cancel()
    const page = activePage()
    if (!page || event.touches.length !== 1 || event.target?.closest('input, textarea, select, .rail, .channel-tabs, #search-filters')) return
    const touch = event.touches[0]
    // iOS slides the whole web view over its own history preview. Leave both
    // physical edges to it, even when the page is kept upright in landscape.
    if (nativeEdgeSwipe && (touch.clientX <= backEdge || touch.clientX >= window.innerWidth - backEdge)) return
    const { clientX: x, clientY: y } = uiPoint(touch)
    const tab = page.section === 'channel' ? view.querySelector('.channel-tabs [aria-current]') : null
    swipe = { page, tab, x, y }
  }, { passive: true })
  view.addEventListener('touchmove', event => {
    if (!swipe || settling) return
    if (event.touches.length !== 1 || swipe.page !== activePage()) return cancel()
    const touch = uiPoint(event.touches[0])
    const dx = touch.clientX - swipe.x
    const dy = Math.abs(touch.clientY - swipe.y)
    if (!swipe.next) {
      if (dy > 10 && dy > Math.abs(dx)) return cancel()
      if (Math.abs(dx) < Math.max(10, dy * 1.25)) return
      swipe.direction = Math.sign(dx)
      swipe.next = destination(swipe.tab, swipe.x, swipe.direction)
      if (!swipe.next) return cancel()
      const fullPage = swipe.next === 'back'
      const element = fullPage ? swipe.page.reveal && view : view.querySelector('#list')
      if (canAnimate(element)) {
        for (const effect of element.getAnimations()) {
          if (effect.id === 'cinema') effect.cancel()
        }
        if (fullPage) {
          swipe.hide = swipe.page.reveal()
          element.classList.add('sliding-back')
        }
        swipe.element = element
        swipe.width = element.clientWidth
      }
    }
    if (event.cancelable) event.preventDefault()
    if (!swipe.width) return
    const distance = Math.max(0, dx * swipe.direction)
    if (swipe.hide) {
      swipe.element.style.translate = distance + 'px'
    } else {
      previewTab(swipe.tab, swipe.next, Math.min(1, distance / 48))
      const limit = swipe.width * .5
      const offset = limit * Math.tanh(distance * .82 / limit)
      swipe.element.style.translate = swipe.direction * offset + 'px'
      swipe.element.style.opacity = String(1 - offset / swipe.width)
    }
  }, { passive: false })
  view.addEventListener('touchcancel', () => finish(false))
  view.addEventListener('touchend', event => {
    if (!swipe || settling) return
    if (!swipe.next) return cancel()
    const touch = uiPoint(event.changedTouches[0])
    const distance = (touch.clientX - swipe.x) * swipe.direction
    if (event.cancelable) event.preventDefault()
    finish(distance >= Math.max(48, 1.4 * Math.abs(touch.clientY - swipe.y)))
  }, { passive: false })
  return cancel
}
