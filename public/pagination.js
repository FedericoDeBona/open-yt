// A tab can outlive the server's cursor. Resume from a fresh first page,
// keeping the rendered rows and the scroll position. Never retry a failed
// refresh recursively or follow a cursor that points back to itself.
export async function readPage(cursor, request) {
  let page
  try {
    page = await request(cursor)
  } catch (error) {
    if (!cursor || error.status !== 410) throw error
    page = { ...await request(null), restarted: true }
  }
  if (cursor && page.next === cursor) return { ...page, next: null }
  return page
}

// Match occurrences, not just video IDs. A playlist may contain the same
// track multiple times. Editable playlists also supply a distinct entry ID.
export function skipLoaded(pages) {
  const counts = new Map()
  const key = item => item.entryId || item.id || JSON.stringify([item.published, item.text, item.image, item.video?.id])
  for (const page of pages) {
    for (const item of page.items || page.posts || []) {
      const id = key(item)
      counts.set(id, (counts.get(id) || 0) + 1)
    }
  }
  return item => {
    const id = key(item)
    const remaining = counts.get(id)
    if (!remaining) return true
    if (remaining === 1) counts.delete(id)
    else counts.set(id, remaining - 1)
    return false
  }
}

// Arm only while another page exists. Each observation fires at most once,
// even when filtering leaves the end of the list in the viewport.
export function watchEnd(target, load, { root = null, margin = 1000, delay = 0 } = {}) {
  let observer, timer, stopped = false
  function stop() {
    stopped = true
    clearTimeout(timer)
    observer?.disconnect()
    window.removeEventListener('scroll', check, true)
    window.removeEventListener('resize', check)
  }
  function run() {
    if (stopped) return
    stop()
    load()
  }
  function check() {
    if (!target.getClientRects().length) return
    const bottom = root ? root.getBoundingClientRect().bottom : window.innerHeight
    if (target.getBoundingClientRect().top <= bottom + margin) run()
  }
  function start() {
    if (window.IntersectionObserver) {
      observer = new IntersectionObserver(entries => {
        if (entries.at(-1).isIntersecting) run()
      }, { root, rootMargin: '0px 0px ' + margin + 'px' })
      observer.observe(target)
    } else {
      window.addEventListener('scroll', check, { passive: true, capture: true })
      window.addEventListener('resize', check)
      check()
    }
  }
  timer = setTimeout(start, delay)
  return stop
}
