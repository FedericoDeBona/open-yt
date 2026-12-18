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
function ownsHorizontalGesture(target, touch = false) {
  if (target?.closest?.('input, textarea, select, [contenteditable=true], #playback-settings')) return true
  if (touch && target?.closest?.('#queue-list')) return true
  const rail = target?.closest?.('.rail, .channel-tabs, #search-filters')
  return rail && (touch || rail.scrollWidth > rail.clientWidth)
}

const touchStart = 36

// Wheel events have no finger-up phase. Give the document actual horizontal
// travel while keeping the app pinned. Let scrollend delimit each swipe.
export function trackpadHistory(view, navigation, commit, enabled, preview) {
  const doc = view.document
  if (!('onscrollend' in doc)) return
  const desktop = view.matchMedia('(min-width: 800px) and (pointer: fine)')
  const root = doc.documentElement
  const threshold = 24
  const travel = 120
  // WebKit bug 336120: a snap gesture followed by a scrollbar change can
  // crash WebContent. Keep the viewport unsnapped.
  const webkit = !!view.GestureEvent
  // Keep the native range shorter than the pull that reveals the arrow.
  // Safari then stretches past the edge and springs back on finger-up.
  const pan = webkit ? threshold / 2 : travel
  const flickWindow = 40
  const flickDelta = 12
  let origin, gesture, lastWheel

  function reset() {
    if (gesture?.progress && !gesture.committed) preview?.(gesture.direction, 0)
    gesture = null
    if (view.scrollX !== origin) view.scrollTo({ left: origin, behavior: 'instant' })
  }

  function sync() {
    // WebKit has the same travel on every page. A popstate during a fling
    // must not recenter the viewport or arm a second navigation.
    if (webkit && desktop.matches && gesture?.committed) return
    // WebKit can start its own swipe when the viewport is pinned to an
    // edge. Keep both sides scrollable even at the ends of app history.
    origin = desktop.matches && (webkit || navigation.previous) ? pan : 0
    const span = origin + (desktop.matches && (webkit || navigation.next) ? pan : 0)
    root.classList.toggle('history-pan', span > 0)
    root.style.setProperty('--history-span', span + 'px')
    root.classList.toggle('webkit-trackpad', webkit && desktop.matches)
    reset()
  }
  navigation.onChange(sync)
  desktop.addEventListener('change', sync)
  sync()

  function activate() {
    if (gesture.entry !== navigation.current || !enabled() || !navigation.canMove(gesture.direction)) return
    gesture.committed = true
    commit(gesture.direction)
  }

  function release() {
    if (gesture?.progress && !gesture.committed) activate()
    reset()
  }

  function follow(offset) {
    const progress = Math.max(0, Math.min(1, (offset - threshold) / (travel - threshold)))
    if (progress !== gesture.progress) preview?.(gesture.direction, progress)
    gesture.progress = progress
  }

  view.addEventListener('wheel', event => {
    // A page change can cancel native scrolling before the viewport moves.
    // In that case there is no scrollend. A fresh burst can start immediately.
    const gap = event.timeStamp - lastWheel
    lastWheel = event.timeStamp
    if (webkit && gesture?.committed && gap > 150 && view.scrollX === origin) gesture = null
    if (event.momentum) {
      if (!webkit && gesture) release()
      else if (gesture?.progress && !gesture.committed) activate()
      return
    }
    const { deltaX, deltaY } = event
    if (!desktop.matches || !deltaX || gesture?.committed || (gesture && !webkit)) return
    // A real reversal can arrive before or after its corresponding scroll.
    // Discard any tentative spring-back, including on diagonal movements.
    if (gesture && deltaX * gesture.direction < 0) {
      gesture.position = 0
      gesture.returnFrom = null
    }
    if (Math.abs(deltaX) <= Math.abs(deltaY) * 1.3 ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.deltaMode ||
        event.defaultPrevented || ownsHorizontalGesture(event.target)) return
    if (!gesture) {
      const direction = Math.sign(deltaX)
      if (!navigation.canMove(direction)) {
        // Only cancel unclaimed horizontal swipes. Valid pulls need native
        // scrolling for the release signal and must never be prevented.
        if (webkit && event.cancelable) event.preventDefault()
        return
      }
      if (!enabled()) return
      gesture = {
        direction, entry: navigation.current, progress: 0,
        started: event.timeStamp, distance: 0, peak: 0, dragging: false,
        position: 0, returnFrom: null
      }
    }
    if (webkit) {
      // WebKit can deliver the actual scroll position several frames late.
      // Count input directly, including reversals, without also counting scroll.
      const delta = deltaX * gesture.direction
      // Cap the arrow's travel so reversing still works after a long pull.
      gesture.distance = Math.max(-travel, Math.min(travel, gesture.distance + delta))
      gesture.peak = Math.max(gesture.peak, delta)
      if (delta < 0 || event.timeStamp - gesture.started > flickWindow) gesture.dragging = true
      if (!gesture.dragging && gesture.distance >= threshold) {
        // Decide once. A slow drag must remain reversible even if it speeds up.
        gesture.dragging = true
        if (gesture.peak >= flickDelta) {
          follow(travel)
          activate()
          return
        }
      }
      follow(gesture.distance)
    }
  }, { capture: webkit, passive: !webkit })

  doc.addEventListener('scroll', () => {
    if (!gesture || gesture.committed) return
    const offset = (view.scrollX - origin) * gesture.direction
    if (!webkit) return follow(offset)

    // Safari can keep scrollend pending for the entire rebound. Confirm the
    // release on two inward samples beyond the edge, never on a quiet timer.
    const previous = gesture.position
    if (offset === previous) return
    gesture.position = offset
    if (!gesture.progress || previous <= pan || offset < pan || offset > previous) {
      gesture.returnFrom = null
      return
    }
    if (gesture.returnFrom === null) gesture.returnFrom = previous
    else if (gesture.returnFrom - offset >= 2) activate()
  })
  doc.addEventListener('scrollend', () => {
    if (desktop.matches) release()
  })
  for (const type of ['blur', 'pointerdown', 'keydown']) {
    view.addEventListener(type, () => { if (gesture) reset() }, true)
  }
}

// Pick a single destination when the drag becomes horizontal. Reversing the
// gesture can cancel it, but cannot turn a tab change into a page dismissal.
function destination(tab, x, direction, forward) {
  if (x <= backEdge && direction > 0) return 'back'
  if (forward && x >= window.innerWidth - backEdge && direction < 0) return 'forward'
  if (!tab || x >= window.innerWidth - 18) return null
  return direction < 0 ? tab.nextElementSibling : tab.previousElementSibling
}

function previewTab(tab, next, progress) {
  const shift = (next.offsetLeft - tab.offsetLeft) * progress
  const scale = 1 + (next.offsetWidth / tab.offsetWidth - 1) * progress
  tab.style.setProperty('--indicator', 'translateX(' + shift + 'px) scaleX(' + scale + ')')
}

export function swipeBrowse(view, activePage, back, { interceptEdge = false, forward, canMove } = {}) {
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
      if (accepted && next === 'back' && back(!!hide) === true) return
      cancel()
      if (accepted && next === 'forward') forward()
      else if (accepted && next !== 'back') next.click()
    }
    if (!canAnimate(element) || (commit && !hide)) return complete()
    const { translate, opacity } = element.style
    const end = commit ? width : 0
    const frames = hide
      ? [{ translate }, { translate: end + 'px' }]
      : [{ translate, opacity }, { translate: '0px', opacity: 1 }]
    if (!hide) tab.style.removeProperty('--indicator')
    const motion = element.animate(frames, {
      duration: commit ? Math.max(65, 135 * Math.abs(end - parseFloat(translate)) / width) : 160,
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
    if (!page || event.touches.length !== 1 || ownsHorizontalGesture(event.target, true)) return
    const touch = event.touches[0]
    // On iOS waiting for touchmove is too late. Only reserve the narrow
    // physical edge when there is an in-app destination on that side.
    const edge = interceptEdge && (touch.clientX <= 20 ? -1 : touch.clientX >= window.innerWidth - 20 ? 1 : 0)
    if (edge) {
      if (!canMove(edge) || !event.cancelable || event.defaultPrevented) return
      event.preventDefault()
      if (!event.defaultPrevented) return
    }
    const { clientX: x, clientY: y } = edge ? touch : uiPoint(touch)
    const tab = page.section === 'channel' ? view.querySelector('.channel-tabs [aria-current]') : null
    swipe = { page, tab, x, y, edge }
  }, { capture: true, passive: !interceptEdge })
  view.addEventListener('touchmove', event => {
    if (!swipe || settling) return
    if (event.touches.length !== 1 || swipe.page !== activePage()) return cancel()
    const touch = swipe.edge ? event.touches[0] : uiPoint(event.touches[0])
    const dx = touch.clientX - swipe.x
    const dy = Math.abs(touch.clientY - swipe.y)
    if (!swipe.next) {
      if (dy > 10 && dy > Math.abs(dx)) return cancel()
      if (Math.abs(dx) < Math.max(10, dy * 1.25)) return
      swipe.direction = Math.sign(dx)
      swipe.next = destination(swipe.tab, swipe.x, swipe.direction, forward)
      if (!swipe.next) return cancel()
      const fullPage = swipe.next === 'back' || swipe.next === 'forward'
      swipe.historySwipe = fullPage
      if (fullPage && canMove && !canMove(-swipe.direction)) return cancel()
      const element = fullPage ? swipe.next === 'back' && swipe.page.reveal && view : view.querySelector('#list')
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
    const distance = Math.max(0, dx * swipe.direction)
    if (!swipe.width) return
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
    const touch = swipe.edge ? event.changedTouches[0] : uiPoint(event.changedTouches[0])
    const distance = (touch.clientX - swipe.x) * swipe.direction
    if (event.cancelable) event.preventDefault()
    finish(swipe.historySwipe ? distance > touchStart
      : distance >= Math.max(48, 1.4 * Math.abs(touch.clientY - swipe.y)))
  }, { passive: false })
  return cancel
}

const queueHoldMs = 600
const queueFeedbackMs = 200
const queueHoldHint = 'Premi ' + (queueHoldMs / 1000).toLocaleString('it-IT') + ' s per metterlo in cima'

// Grow from the control itself. The top layer keeps the outer ring visible
// even inside a horizontally scrolling shelf or a modal menu.
function showQueueHold(button, event, started) {
  const template = button.ownerDocument?.getElementById('queue-hold')
  if (!template) return
  const badge = template.content.firstElementChild.cloneNode(true)
  const icon = button.querySelector('.add')
  const box = icon.getBoundingClientRect()
  const x = box.left + box.width / 2, y = box.top + box.height / 2
  const edge = Math.min(x, y, innerWidth - x, innerHeight - y)
  const size = event.pointerType === 'mouse' ? 60 : Math.max(80, Math.min(96, 2 * edge))
  const radius = size / 2
  badge.style.width = size + 'px'
  badge.style.left = Math.max(radius, Math.min(innerWidth - radius, x)) + 'px'
  badge.style.top = Math.max(radius, Math.min(innerHeight - radius, y)) + 'px'
  badge.style.setProperty('--hold-start', 2 * box.width / size)
  badge.style.setProperty('--hold-time', queueHoldMs + 'ms')
  // Start the ring partway through the same hold, even if the timer ran late.
  badge.style.setProperty('--hold-delay', (started - performance.now()) + 'ms')
  badge.append(icon.cloneNode(true))
  document.body.append(badge)
  badge.showPopover?.()
  return badge
}

// Leave short taps and keyboard activation to the native click. A completed
// hold or a drag consumes the pointer's follow-up click, even on touchscreens.
export function queuePress(button, enqueue) {
  if (button.id === 'enqueue-item') button.querySelector('small').textContent = queueHoldHint
  button.removeAttribute('title')
  button.setAttribute('aria-description', queueHoldHint)
  let press, consumed = false
  function reset(complete = false) {
    if (!press) return
    clearTimeout(press.timer)
    clearTimeout(press.feedback)
    const { badge } = press
    press = null
    button.classList.remove('queue-press')
    if (complete && badge) {
      badge.classList.add('complete')
      setTimeout(() => badge.remove(), 340)
    } else badge?.remove()
  }
  button.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    reset()
    consumed = false
    const started = performance.now()
    press = { id: event.pointerId, x: event.clientX, y: event.clientY }
    press.feedback = setTimeout(() => {
      if (!button.isConnected || !button.getClientRects().length) return
      button.classList.add('queue-press')
      press.badge = showQueueHold(button, event, started)
    }, queueFeedbackMs)
    press.timer = setTimeout(() => {
      consumed = true
      const visible = button.isConnected && button.getClientRects().length > 0
      reset(visible && enqueue(true) !== false)
    }, queueHoldMs)
  })
  function cancel(event) {
    if (event.pointerId !== press?.id) return
    consumed = true
    reset()
  }
  button.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel(event)
  })
  for (const type of ['pointercancel', 'pointerleave', 'lostpointercapture']) button.addEventListener(type, cancel)
  button.addEventListener('pointerup', event => {
    if (event.pointerId === press?.id) reset()
  })
  // Closing the sheet under a finger can redirect the tap to the player below.
  button.addEventListener('touchend', event => {
    if (consumed && event.cancelable) event.preventDefault()
  }, { passive: false })
  button.addEventListener('contextmenu', event => event.preventDefault())
  button.addEventListener('click', event => {
    if (!consumed || !event.detail) enqueue(false)
    consumed = false
  })
}
