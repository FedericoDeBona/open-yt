// When Safari rotates the viewport despite a portrait request, keep the app
// upright relative to the handset. Touch events still use viewport coordinates.
let turn = 0

export function uiPoint(point) {
  if (!turn) return point
  const { clientX: x, clientY: y } = point
  return turn < 0 ? { clientX: innerHeight - y, clientY: x }
    : { clientX: y, clientY: innerWidth - x }
}

export function uiRect(element) {
  const rect = element.getBoundingClientRect()
  if (!turn) return rect
  const { clientX: left, clientY: top } = uiPoint({
    clientX: turn < 0 ? rect.left : rect.right,
    clientY: turn < 0 ? rect.bottom : rect.top
  })
  return { left, top, width: rect.height, height: rect.width, right: left + rect.height, bottom: top + rect.width }
}

export function browseScroll() {
  const news = document.querySelector('#browse-page.news-scroll')
  return news || (turn ? document.querySelector('main') : document.scrollingElement)
}

export function phoneOrientation() {
  const { width, height, orientation } = screen
  const phone = /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent) || navigator.userAgentData?.mobile ||
    (matchMedia('(pointer: coarse)').matches && Math.min(width, height) < 600)
  if (!phone) return

  const landscape = matchMedia('(orientation: landscape)')
  let mode
  function layout() {
    let next = 0
    if (mode === 'portrait' && landscape.matches) {
      // Safari can report portrait before resizing its landscape viewport.
      // Keep the current side until the viewport catches up.
      const angle = window.orientation ?? orientation?.angle
      if (angle === -90 || angle === 270) next = 1
      else if (angle === 90) next = -1
      else next = turn || -1
    }
    if (next === turn) return
    const scroll = browseScroll().scrollTop
    turn = next
    if (turn) document.body.dataset.upright = turn < 0 ? 'left' : 'right'
    else delete document.body.dataset.upright
    browseScroll().scrollTop = scroll
  }

  function apply(next, retry = false) {
    if (next === mode && !retry) return
    const release = mode === 'landscape' && next === 'portrait'
    mode = next
    layout()
    // Some browsers allow lock() only once the fullscreen transition completes.
    // Never lock an automatic rotation: returning to portrait must still work.
    try {
      if (mode === 'auto' || release) orientation?.unlock?.()
      if (mode !== 'auto') orientation?.lock?.(mode)?.catch(() => {})
    } catch { /* The browser owns orientation when locking is unavailable. */ }
  }
  window.addEventListener('resize', layout)
  landscape.addEventListener('change', layout)
  orientation?.addEventListener?.('change', layout)
  window.addEventListener('orientationchange', layout)
  window.addEventListener('pageshow', event => { if (event.persisted) apply(mode, true) })
  apply('portrait')
  return apply
}
