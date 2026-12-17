// Pages hold cached responses, DOM nodes and private search text. Only put
// a position scoped to this document in the browser's session history.
export function createNavigation(browser, initial, restore, cancelSwipe) {
  const { history } = browser
  const session = Date.now()
  const entries = [initial]
  let index = 0
  let pending, onChange
  history.scrollRestoration = 'manual'
  history.replaceState({ session, index }, '')

  function release() {
    clearTimeout(pending?.timer)
    pending = null
  }

  browser.addEventListener('popstate', event => {
    const target = event.state
    const swiped = pending?.previewed && pending.index === target?.index
    release()
    if (target?.session !== session || !entries[target.index]) return
    const leaving = entries[index]
    const direction = swiped || event.hasUAVisualTransition ? 0 : Math.sign(target.index - index)
    index = target.index
    restore(entries[index], direction, leaving)
    onChange?.()
  })

  function canMove(delta) {
    return !pending && !!entries[index + delta]
  }

  function move(delta, gesture = false) {
    // Ignore overlapping swipes and stay within the current document.
    if (!canMove(delta)) return false
    // A browser can ignore a traversal without sending popstate. Never leave
    // both directions locked, and only advance the cursor on actual arrival.
    const timer = setTimeout(() => {
      release()
      cancelSwipe?.()
    }, 1000)
    pending = { index: index + delta, previewed: gesture, timer }
    if (delta < 0) history.back()
    else history.forward()
    return true
  }

  return {
    canMove,
    onChange(listener) { onChange = listener },
    get current() { return entries[index] },
    get previous() { return entries[index - 1] },
    get next() { return entries[index + 1] },
    push(entry) {
      const current = entries[index]
      if (current.pages.at(-1) === entry.pages.at(-1) && current.expanded === entry.expanded) return
      history.pushState({ session, index: index + 1 }, '')
      release()
      entries.splice(++index, Infinity, entry)
      onChange?.()
    },
    back(gesture) { return move(-1, gesture) },
    forward() { return move(1) }
  }
}

const progressDelay = 500

export function navigationProgress(line, reducedMotion, desktop) {
  let current
  function cancel() {
    if (!current) return
    clearTimeout(current.timer)
    current.motion?.cancel()
    current = null
  }

  function begin(staged = false) {
    cancel()
    if (!desktop.matches || reducedMotion.matches || !line.animate) return
    const load = current = { staged }
    load.timer = setTimeout(() => {
      if (current !== load || !desktop.matches || reducedMotion.matches) return
      load.motion = line.animate([
        { transform: 'scaleX(.4)', opacity: 1 },
        { transform: 'scaleX(.68)', opacity: 1, offset: .18 },
        { transform: 'scaleX(.92)', opacity: 1 }
      ], { id: 'cinema', duration: 3100, easing: 'ease-out', fill: 'forwards' })
    }, progressDelay)
    return load
  }

  function show(render) {
    // Count the wait for popstate once, starting at trackpad release.
    const load = current?.staged ? current : begin()
    if (!load) return render?.()
    load.staged = false
    function finish() {
      if (current !== load) return
      if (!load.motion || !desktop.matches || reducedMotion.matches) return cancel()
      const transform = getComputedStyle(line).transform
      load.motion.cancel()
      load.motion = line.animate([
        { transform, opacity: 1 },
        { transform: 'scaleX(1)', opacity: 1, offset: .6 },
        { transform: 'scaleX(1)', opacity: 0 }
      ], { id: 'cinema', duration: 340, easing: 'ease-out' })
    }
    if (render) return render().finally(finish)
    finish()
  }
  show.start = () => { begin(true) }
  show.cancelStart = () => { if (current?.staged) cancel() }
  return show
}
