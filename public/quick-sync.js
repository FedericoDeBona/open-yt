import { applyQuickChange, quickLinks, shortcut, shortcutId } from './quick.js'

// One request at a time per tab. Edits take priority over the long poll and
// apply optimistically over the latest confirmed list in the order received.
export function createQuickSync(api, render, notify) {
  let session, visible = false
  function connect(key) {
    if (session?.key === key) return
    session?.request?.abort()
    clearTimeout(session?.timer)
    const legacy = quickLinks(key)
    const cache = key + '-shared'
    session = {
      key, cache, legacy, pending: [], revision: null,
      entries: legacy.length ? legacy : quickLinks(cache)
    }
    schedule()
  }

  function schedule(delay = 0) {
    if (!session) return
    clearTimeout(session.timer)
    session.timer = setTimeout(() => sync(session), delay)
  }

  function show(value) {
    if (!session || value === visible) return
    visible = value
    if (!visible) {
      session.poll?.abort()
      if (!session.pending.length) clearTimeout(session.timer)
    } else schedule()
  }

  function entries() {
    return session ? session.pending.reduce(applyQuickChange, session.entries) : []
  }

  function edit(change) {
    const item = shortcut(change.item)
    if (!item || !session) return false
    session.pending.push({ ...change, item })
    session.poll?.abort()
    render()
    schedule()
    return true
  }

  async function sync(s) {
    if (s.request || (!visible && !s.pending.length)) return
    const importing = s.legacy.length > 0
    const change = importing ? { action: 'import', items: s.legacy.slice(0, 10) } : s.pending[0]
    const request = new AbortController()
    // An interrupted long poll must not leave the row stale after a network change.
    const timeout = setTimeout(() => request.abort(new Error('timeout')), change ? 12000 : 30000)
    s.request = request
    let delay = 0
    try {
      let result
      if (change) {
        result = await api('/quick', {
          method: 'POST', body: change, keepalive: !importing,
          signal: request.signal
        })
      } else {
        s.poll = request
        const url = s.revision === null ? '/quick' : '/quick?after=' + s.revision
        result = await api(url, { signal: request.signal })
      }
      if (!result || session !== s || request.signal.aborted) return
      const shown = entries()
      if (importing) {
        s.legacy = s.legacy.slice(10)
        if (s.legacy.length) return
        try { localStorage.removeItem(s.key) } catch { /* Reimport is idempotent. */ }
      } else if (change) s.pending.shift()
      const current = new Map(shown.map(item => [shortcutId(item), item]))
      s.entries = result.entries.map(item => {
        const previous = current.get(shortcutId(item))
        return previous && JSON.stringify(previous) === JSON.stringify(item) ? previous : item
      })
      s.revision = result.revision
      try { localStorage.setItem(s.cache, JSON.stringify(s.entries)) } catch { /* Server has the list. */ }
      render()
    } catch (error) {
      if (session !== s || request.signal.reason?.name === 'AbortError') return
      if (change && !importing) {
        s.pending.shift()
        render()
        notify('Modifica dei Rapidi non confermata. Riprova.')
      } else if (importing && s.pending.length) {
        notify('Rapidi in attesa di connessione.')
      }
      delay = error.status === 429 ? 30000 : 5000
    } finally {
      clearTimeout(timeout)
      s.request = s.poll = null
      if (session === s && (visible || s.pending.length)) schedule(delay)
    }
  }

  function resume() {
    session?.poll?.abort()
    schedule()
  }
  return { connect, show, entries, edit, resume }
}
