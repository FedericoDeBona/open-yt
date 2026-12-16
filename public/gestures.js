function canAnimate(element) {
  return element?.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Leave vertical movement to the queue. A swipe is committed on release only.
export function swipeToRemove(row, remove) {
  let drag
  let swiped = false
  row.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    swiped = false
    if (event.target.closest('.icon-button')) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 }
  })
  row.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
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

// A channel keeps its heading in place. A playlist slides back as one page.
export function swipeChannel(view, activeTab) {
  horizontalSwipe(view, activeTab, {
    panel: () => view.querySelector?.('#list'),
    destination: (tab, dx) => dx < 0 ? tab.nextElementSibling : tab.previousElementSibling,
    preview(tab, next, progress) {
      if (!next) return tab.style.removeProperty('--indicator')
      const shift = (next.offsetLeft - tab.offsetLeft) * progress
      const scale = 1 + (next.offsetWidth / tab.offsetWidth - 1) * progress
      tab.style.setProperty('--indicator', 'translateX(' + shift + 'px) scaleX(' + scale + ')')
    },
    commit: next => next.click()
  })
}

export function swipePlaylist(view, activePage, back) {
  return horizontalSwipe(view, activePage, {
    fullPage: true,
    panel: page => page.reveal && view,
    // Left across the playlist, or right from the iOS back edge.
    destination: (_, dx, x) => dx < 0 ? 1 : x <= 42 ? -1 : null,
    commit: back
  })
}

function swipeThreshold(dy) {
  return Math.max(48, 1.4 * Math.abs(dy))
}

function horizontalSwipe(view, activeTarget, { panel, destination, preview, commit, fullPage }) {
  let swipe
  let settling
  function reset() {
    const current = swipe
    swipe = null
    if (!current?.element) return
    const { element, target, hide } = current
    if (hide) {
      hide()
      element.classList.remove('sliding-back')
    } else preview(target, null, 0)
    element.style.removeProperty('translate')
    element.style.removeProperty('opacity')
  }

  function cancel() {
    const motion = settling
    settling = null
    motion?.cancel()
    reset()
  }

  function finish(next) {
    if (!swipe || settling) return
    const { element, target, hide, width } = swipe
    if (!element || !canAnimate(element) || (next && !hide)) {
      reset()
      if (next) commit(next)
      return
    }
    const { translate, opacity } = element.style
    const end = next ? -next * width : 0
    const frames = hide
      ? [{ translate }, { translate: end + 'px' }]
      : [{ translate, opacity }, { translate: '0px', opacity: 1 }]
    if (!hide) preview(target, null, 0)
    const motion = element.animate(frames, {
      duration: next ? Math.max(100, 255 * Math.abs(end - parseFloat(translate)) / width) : 230,
      easing: next ? 'cubic-bezier(.15,.64,.32,1)' : 'cubic-bezier(.2,.82,.32,1)',
      fill: 'forwards', id: 'cinema'
    })
    settling = motion
    motion.onfinish = motion.oncancel = () => {
      if (settling !== motion) return
      cancel()
      if (next && target === activeTarget()) commit(next)
    }
  }
  view.addEventListener('touchstart', event => {
    if (settling) return
    cancel()
    const target = activeTarget()
    if (!target || event.touches.length !== 1) return
    const { clientX: x, clientY: y } = event.touches[0]
    if (fullPage || (x > 18 && x < window.innerWidth - 18)) swipe = { target, x, y }
  }, { passive: true })
  view.addEventListener('touchmove', event => {
    if (!swipe || settling) return
    if (event.touches.length !== 1 || swipe.target !== activeTarget()) return cancel()
    const touch = event.touches[0]
    const dx = touch.clientX - swipe.x
    const dy = Math.abs(touch.clientY - swipe.y)
    if (!swipe.horizontal) {
      if (dy > 10 && dy > Math.abs(dx)) return cancel()
      if (Math.abs(dx) < Math.max(10, dy * 1.25)) return
      swipe.horizontal = true
      const element = panel(swipe.target)
      if (canAnimate(element)) {
        for (const effect of element.getAnimations()) {
          if (effect.id === 'cinema') effect.cancel()
        }
        if (fullPage) {
          swipe.hide = swipe.target.reveal()
          element.classList.add('sliding-back')
        }
        swipe.element = element
        swipe.width = element.clientWidth
      }
    }
    if (event.cancelable) event.preventDefault()
    const next = destination(swipe.target, dx, swipe.x)
    if (swipe.hide) {
      // Keep the entire opaque page under the finger until release.
      swipe.element.style.translate = (next ? dx : 0) + 'px'
      return
    }
    const threshold = swipeThreshold(dy)
    if (swipe.element) preview(swipe.target, next, Math.min(1, Math.abs(dx) / threshold))
    if (!swipe.width) return
    const limit = swipe.width * (next ? .5 : .08)
    const offset = limit * Math.tanh(dx * (next ? .82 : .18) / limit)
    swipe.element.style.translate = offset + 'px'
    swipe.element.style.opacity = String(1 - Math.abs(offset) / swipe.width)
  }, { passive: false })
  view.addEventListener('touchcancel', () => finish(null))
  view.addEventListener('touchend', event => {
    if (!swipe || settling) return
    const { target, x, y, horizontal } = swipe
    const touch = event.changedTouches[0]
    const dx = touch.clientX - x
    const next = horizontal && target === activeTarget() &&
      Math.abs(dx) >= swipeThreshold(touch.clientY - y) && destination(target, dx, x)
    if (horizontal && event.cancelable) event.preventDefault()
    finish(next)
  }, { passive: false })
  return cancel
}
