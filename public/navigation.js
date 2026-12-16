// Pages hold cached responses, DOM nodes and private search text. Only put
// a position scoped to this document in the browser's session history.
export function createNavigation(browser, initial, restore) {
  const { history } = browser
  const session = Date.now()
  const entries = [initial]
  let index = 0
  let swiped = false
  history.scrollRestoration = 'manual'
  history.replaceState({ session, index }, '')

  browser.addEventListener('popstate', event => {
    const target = event.state
    if (target?.session !== session || !entries[target.index]) return
    const direction = swiped ? 0 : Math.sign(target.index - index)
    swiped = false
    index = target.index
    restore(entries[index], direction)
  })

  return {
    get current() { return entries[index] },
    get previous() { return entries[index - 1] },
    push(entry) {
      const current = entries[index]
      if (current.pages.at(-1) === entry.pages.at(-1) && current.expanded === entry.expanded) return
      entries.splice(++index, Infinity, entry)
      history.pushState({ session, index }, '')
    },
    back(gesture = false) {
      if (!index) return false
      swiped = gesture
      history.back()
      return true
    }
  }
}
