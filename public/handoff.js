function deviceName() {
  const agent = navigator.userAgent
  if (/iPhone/.test(agent)) return 'iPhone'
  if (/iPad/.test(agent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad'
  if (/Macintosh/.test(agent)) return 'Mac'
  if (/Android/.test(agent)) return 'Android'
  if (/Windows/.test(agent)) return 'PC Windows'
  return 'Computer'
}

// Send only metadata needed to rebuild the queue. A new stream and playback
// ticket are opened locally, in the user gesture, before claiming ownership.
export function track(item) {
  const { id, title, author, duration, fromMusic, isMusic, order } = item
  return { id, title: title?.slice(0, 180), author: author?.slice(0, 100), duration, fromMusic, isMusic, order }
}

export function isLive(remote) {
  return remote.playing && remote.age + Date.now() - remote.received < 15000
}

export function playhead(remote) {
  const elapsed = isLive(remote) ? Math.min(6, (remote.age + Date.now() - remote.received) / 1000) : 0
  return Math.min(remote.position + Math.max(0, elapsed), remote.data.item.duration || Infinity)
}

export function createHandoff({ api, read, display, receive, release, notify }) {
  const device = deviceName()
  let owner, remote, pending, claiming, seq = 0
  let watchRequest, timer, lastTick = 0, lastItem, enabled = false
  let dirty = false, retryStart

  function canTake() {
    if (owner || pending || claiming || !remote?.data || read()?.playing) return false
    try { return remote.owner !== localStorage.getItem('openyt-last-owner') }
    catch { return true } // The server also checks the browser session.
  }

  function present() {
    display(canTake() ? remote : null)
  }

  function lose(message) {
    const moved = !!owner
    owner = pending = claiming = null
    lastItem = null
    release(moved)
    notify(message)
  }

  async function watch(fresh = false) {
    if (!enabled || claiming) return
    clearTimeout(timer)
    watchRequest?.abort()
    const request = new AbortController()
    watchRequest = request
    const params = new URLSearchParams()
    if (owner) params.set('owner', owner)
    else if (!fresh && remote) {
      params.set('after', remote.revision)
      if (remote.list) params.set('list', remote.list)
    }
    let delay = 0
    try {
      const result = await api('/handoff?' + params, { signal: request.signal })
      if (request.signal.aborted) return
      if (!result) return present()
      if (owner && result.owner !== owner) lose('Riproduzione spostata' + (result.device ? ' su ' + result.device : ''))
      if (!result.data && result.list && result.list === remote?.list) result.data = remote.data
      remote = { ...result, received: Date.now() }
      if (retryStart) {
        const retry = retryStart
        retryStart = null
        // A lost response may mean the server already accepted this player.
        // Never displace a different player that started during the outage.
        if (result.owner === retry.key || result.owner === retry.previous) started(result.revision)
      }
      present()
    } catch (error) {
      if (error.status === 401) enabled = false
      delay = 5000
    } finally {
      if (!request.signal.aborted && enabled) timer = setTimeout(watch, delay)
    }
  }

  const post = (body, keepalive = false) => api('/handoff', {
    method: 'POST', body: { ...body, device, seq: ++seq }, keepalive,
    signal: AbortSignal.timeout(10000)
  })

  async function started(expected) {
    const state = read(true)
    if (!enabled || !state || claiming) return
    if (owner) return changed(true)
    const key = crypto.randomUUID()
    const source = pending?.data.item.id === state.id ? pending : null
    pending = retryStart = null
    claiming = key
    present()
    watchRequest?.abort()
    clearTimeout(timer)
    try {
      // Validate the source session as offered. The update after the transfer
      // publishes the destination's mode, which can differ on desktop.
      const result = await post(source
        ? { action: 'take', owner: key, from: source.owner, id: state.id, mode: source.data.mode }
        : { action: 'start', owner: key, expected, ...state })
      if (claiming !== key) return
      owner = key
      // Remember the source across tabs even if the login cookie is renewed.
      try { localStorage.setItem('openyt-last-owner', key) } catch { /* Storage may be full. */ }
      remote = null
      lastItem = state.id
      if (source && read()?.id === state.id) {
        receive(result.data, result.position)
        notify('Riproduzione trasferita su questo dispositivo')
      }
    } catch (error) {
      if (claiming !== key) return
      if (source) lose(error.status === 409 ? error.message : 'Trasferimento non riuscito. Riprova.')
      else if (!error.status || error.status >= 500) {
        retryStart = { key, previous: remote?.owner }
        if (!expected) notify('Sincronizzazione tra dispositivi in attesa di connessione.')
      } else notify(error.message)
    } finally {
      if (claiming === key) claiming = null
      present()
      if (retryStart) timer = setTimeout(() => watch(true), 5000)
      else watch(true)
      if (owner === key) changed(true)
    }
  }

  function changed(full = false, keepalive = false, closing = false) {
    if (claiming) return
    if (!owner) return present()
    full ||= dirty
    const state = read(full)
    if (!state) return
    if (!full && state.id !== lastItem) return changed(true)
    if (closing) state.playing = false
    lastItem = state.id
    lastTick = Date.now()
    const key = owner
    if (full) dirty = true
    const saved = post({ action: full ? 'update' : 'tick', owner, ...state }, keepalive)
    const sent = seq
    saved.then(() => {
      if (sent === seq) dirty = false
    }).catch(error => {
      if (owner !== key) return
      if (error.status === 409) {
        lose('Riproduzione spostata su un altro dispositivo')
        watch(true)
      } else dirty = true
    })
  }

  function clear() {
    const key = owner || claiming || retryStart?.key
    owner = pending = claiming = retryStart = null
    if (key) post({ action: 'clear', owner: key }).catch(() => {})
    present()
    watch(true)
  }

  function connect() {
    if (enabled) return
    enabled = true
    watch()
    window.addEventListener('online', () => { watch(true); changed(true) })
    window.addEventListener('pageshow', () => watch(true))
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) changed(false, true)
      else watch(true)
    })
    window.addEventListener('pagehide', () => {
      changed(false, true, true)
      clearTimeout(timer)
      watchRequest?.abort()
    })
  }

  return {
    connect, started, changed, clear,
    tick() {
      if (owner && Date.now() - lastTick >= 4000) changed()
    },
    take(videoId) {
      if (!canTake()) return
      if (videoId && (remote.data.item.id !== videoId || remote.data.mode !== 'video')) return
      retryStart = null
      pending = remote
      present()
      return pending
    }
  }
}
