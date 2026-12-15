const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]

const audioSession = navigator.audioSession
if (audioSession) audioSession.type = 'playback'
const separateVideoOnDevice = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

const ui = {
  gate: $('#gate'), gateText: $('#gate-text'), pairCode: $('#pair-code'), gateStatus: $('#gate-status'), pair: $('#pair'),
  app: $('#app'), accountOpen: $('#account-open'), search: $('#search'), query: $('#query'), searchPanel: $('#search-panel'),
  player: $('#player'), video: $('#video'), audio: $('#audio'), audioPanel: $('#audio-panel'), cover: $('#cover'),
  nowTitle: $('#now-title'), nowAuthor: $('#now-author'), playerStatus: $('#player-status'), historyStatus: $('#history-status'), retry: $('#player-retry'),
  next: $('#next'), savePlaylist: $('#save-playlist'), title: $('#section-title'), status: $('#view-status'),
  list: $('#list'), back: $('#back-library'), refresh: $('#refresh'), loadMore: $('#load-more'), queue: $('#queue-list'), queueEmpty: $('#queue-empty'),
  pullRefresh: $('#pull-refresh'), pullLabel: $('#pull-label'),
  clear: $('#queue-clear'), accountDialog: $('#account-dialog'), accountStatus: $('#account-status'),
  accountConnected: $('#account-connected'), accountOffline: $('#account-offline'), accountName: $('#account-name'),
  googleConnect: $('#google-connect'), googleCode: $('#google-code'), deviceCode: $('#device-code'),
  deviceLink: $('#device-link'), deviceConfig: $('#device-config'), cookieUpload: $('#cookie-upload'),
  disconnect: $('#disconnect'), signOut: $('#browser-logout'), saveDialog: $('#save-dialog'),
  saveForm: $('#save-form'), saveChoice: $('#playlist-choice'), saveStatus: $('#save-status'), saveSubmit: $('#save-submit'), saveMore: $('#save-more')
}

const state = {
  section: 'search', searchResults: [], searchQuery: '', currentList: null, connected: false,
  mode: localStorage.getItem('openyt-mode') === 'audio' ? 'audio' : 'video',
  queue: restoreQueue(), now: null, viewRequest: 0, pairTimer: 0, deviceTimer: 0,
  reportedVideo: null, reportPending: new Set(), playableSeconds: 0, libraryNext: null, saveNext: null,
  prepared: null
}

let backgroundPlayback = null

document.addEventListener('visibilitychange', () => {
  const media = activeMedia()
  backgroundPlayback = document.hidden && state.now && !media.paused && !media.ended
    ? { ticket: state.now.ticket, started: performance.now() }
    : null
  if (state.now?.visual) {
    clearTimeout(state.now.visualPause)
    state.now.visualPause = null
    syncVideo(true)
  }
})

function restoreQueue() {
  try {
    return JSON.parse(localStorage.getItem('openyt-queue') || '[]').filter(item => /^[A-Za-z0-9_-]{11}$/.test(item.id)).slice(0, 100)
  } catch {
    return []
  }
}

async function api(path, options = {}) {
  const request = { ...options, headers: { ...options.headers } }
  if (options.body !== undefined) {
    request.headers['Content-Type'] = 'application/json'
    request.body = JSON.stringify(options.body)
  }
  const response = await fetch('/api' + path, request)
  const data = response.status === 204 ? null : await response.json()
  if (!response.ok) throw Object.assign(new Error(data?.error || 'Il server non ha risposto.'), { code: data?.code, status: response.status })
  return data
}

function status(element, message = '', error = false) {
  element.textContent = message
  element.classList.toggle('error', error)
}

function renderPair(code) {
  ui.pairCode.hidden = !code
  ui.pairCode.textContent = code || ''
  ui.gateText.textContent = code
    ? 'Invia questo codice di abbinamento a chi gestisce il server e lascia aperta la pagina.'
    : 'Richiedi l’accesso per usare Open YT da questo browser.'
  ui.pair.textContent = code ? 'Nuova richiesta' : 'Richiedi accesso'
  clearTimeout(state.pairTimer)
  if (code) state.pairTimer = setTimeout(checkSession, 2500)
}

async function checkSession() {
  try {
    const { authenticated, code } = await api('/session')
    ui.gate.hidden = authenticated
    ui.app.hidden = !authenticated
    ui.accountOpen.hidden = !authenticated
    if (!authenticated) return renderPair(code)
    clearTimeout(state.pairTimer)
    renderQueue()
    renderMode()
    await refreshConnection()
  } catch (error) {
    ui.gate.hidden = false
    status(ui.gateStatus, error.message, true)
    if (!ui.pairCode.hidden) state.pairTimer = setTimeout(checkSession, 4000)
  }
}

ui.pair.addEventListener('click', async () => {
  ui.pair.disabled = true
  status(ui.gateStatus)
  try {
    renderPair((await api('/pair', { method: 'POST' })).code)
  } catch (error) {
    status(ui.gateStatus, error.message, true)
  } finally {
    ui.pair.disabled = false
  }
})

function node(tag, className = '', value = '') {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = value
  return el
}

function thumbFor(item) {
  const image = node('img', 'thumb')
  image.alt = ''
  image.loading = 'lazy'
  image.src = 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg'
  return image
}

function durationText(seconds) {
  if (!Number.isFinite(seconds)) return ''
  const mins = Math.floor(seconds / 60)
  return mins + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

function icon(text, title, action) {
  const result = node('button', 'icon-button', text)
  result.type = 'button'
  result.title = title
  result.setAttribute('aria-label', title)
  result.addEventListener('click', action)
  return result
}

function resultRow(item, { queueIndex, removable = false } = {}) {
  const row = node(queueIndex === undefined ? 'article' : 'li', 'result')
  const main = node('button', 'item-main')
  main.type = 'button'
  main.append(thumbFor(item))
  const copy = node('div', 'item-copy')
  copy.append(node('span', 'item-title', item.title || 'Video YouTube'))
  copy.append(node('span', 'item-subtitle', [item.author, durationText(item.duration)].filter(Boolean).join(' · ')))
  main.append(copy)
  main.addEventListener('click', () => start(item, { queued: queueIndex !== undefined ? item : null }))
  row.append(main)
  if (queueIndex !== undefined) {
    row.append(icon('×', 'Rimuovi dalla coda', () => {
      state.queue.splice(queueIndex, 1)
      renderQueue()
    }))
  } else {
    row.append(icon('+', 'Aggiungi alla coda', () => {
      if (state.queue.length >= 100) return status(ui.status, 'La coda contiene già 100 contenuti.')
      state.queue.push({ ...item })
      renderQueue()
      status(ui.status, 'Aggiunto alla coda.')
    }))
    if (removable && item.entryId) row.append(icon('×', 'Rimuovi dalla playlist YouTube', () => removeFromPlaylist(item)))
  }
  return row
}

function renderQueue() {
  ui.queue.replaceChildren(...state.queue.map((item, queueIndex) => resultRow(item, { queueIndex })))
  ui.queueEmpty.hidden = state.queue.length > 0
  ui.clear.hidden = !state.queue.length
  ui.next.disabled = !state.queue.length
  localStorage.setItem('openyt-queue', JSON.stringify(state.queue))
  prepareNext()
}

function prepareNext() {
  const item = state.queue.find(item => item !== state.now?.queued)
  if (!item || !state.now) return
  const mode = playbackMode()
  const key = mode + ':' + item.id
  if (state.prepared?.key === key && Date.now() - state.prepared.time < 180_000) return
  state.prepared = { key, time: Date.now() }
  api('/media/prepare', { method: 'POST', body: { id: item.id, mode } }).catch(() => {
    // A speculative request must not interrupt the current track or empty the queue.
  })
}
ui.clear.addEventListener('click', () => {
  state.queue = []
  renderQueue()
})

function showQueueNext() {
  const next = state.queue[0]
  if (!next) return
  start(next, { queued: next })
}
ui.next.addEventListener('click', showQueueNext)

function renderMode() {
  $$('[data-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode)))
}

$$('[data-mode]').forEach(button => button.addEventListener('click', () => {
  const mode = button.dataset.mode
  if (state.mode === mode) return
  const position = activeMedia().currentTime || 0
  state.mode = mode
  localStorage.setItem('openyt-mode', mode)
  renderMode()
  if (state.now) start(state.now.item, { keepPosition: position, queued: state.now.queued })
}))

function playbackMode() {
  return separateVideoOnDevice ? 'audio' : state.mode
}

function activeMedia() {
  return playbackMode() === 'video' ? ui.video : ui.audio
}

function randomTicket() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), number => number.toString(16).padStart(2, '0')).join('')
}

function updateNow(item, ticket) {
  if (state.now?.ticket !== ticket) return
  state.now.item = item
  ui.nowTitle.textContent = item.title || 'Video YouTube'
  const height = state.now.visual ? ui.video.videoHeight : item.height
  ui.nowAuthor.textContent = [item.author, state.mode === 'video' && height ? height + 'p' : ''].filter(Boolean).join(' · ')
  if ('mediaSession' in navigator && 'MediaMetadata' in window) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.title || 'Video YouTube',
      artist: item.author || '',
      artwork: [{ src: 'https://i.ytimg.com/vi/' + item.id + '/hqdefault.jpg', sizes: '480x360', type: 'image/jpeg' }]
    })
  }
}

function start(item, { keepPosition = 0, queued = null } = {}) {
  const ticket = randomTicket()
  const media = activeMedia()
  const other = media === ui.audio ? ui.video : ui.audio
  const visual = separateVideoOnDevice && state.mode === 'video'
  clearTimeout(state.now?.visualPause)
  if (state.now?.item.id !== item.id) {
    state.reportedVideo = null
    state.playableSeconds = 0
    status(ui.historyStatus)
  }
  state.now = { item, ticket, previousTime: keepPosition, queued, visual, visualSeek: null }
  other.pause()
  if (other.hasAttribute('src')) {
    other.removeAttribute('src')
    other.load()
  }
  ui.player.hidden = false
  ui.video.hidden = state.mode !== 'video'
  ui.video.muted = visual
  ui.audioPanel.hidden = state.mode !== 'audio'
  ui.cover.src = 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg'
  updateNow(item, ticket)
  ui.retry.hidden = true
  status(ui.playerStatus, 'Apertura dello stream…')

  media.src = '/api/media/play/' + ticket + '/' + playbackMode() + '/' + item.id
  if (visual) ui.video.src = '/api/media/play/' + randomTicket() + '/visual/' + item.id
  media.play().catch(error => {
    if (state.now?.ticket === ticket && error.name === 'NotAllowedError') {
      status(ui.playerStatus, 'Tocca Play per continuare.')
    }
  })
  prepareNext()
  ui.player.scrollIntoView({ block: 'nearest' })
}
ui.retry.addEventListener('click', () => {
  if (state.now) start(state.now.item, { keepPosition: activeMedia().currentTime || 0, queued: state.now.queued })
})

// iOS can suspend a video with sound at lock. The audio element owns playback,
// and the silent video follows its clock only while the app is visible.
function syncVideo(resume = false) {
  const now = state.now
  const { audio, video } = ui
  if (!now?.visual || now.visualFailed || document.hidden || now.visualPause || audio.paused) return
  if (video.paused && !resume) return
  if (video.readyState >= 1 && !video.seeking) {
    const target = Math.min(audio.currentTime, video.duration || Infinity)
    if (Math.abs(video.currentTime - target) > 0.4) {
      now.visualSeek = target
      video.currentTime = target
    }
  }
  if (video.playbackRate !== audio.playbackRate) video.playbackRate = audio.playbackRate
  if (video.paused && !video.ended) video.play().catch(() => {})
}

ui.video.addEventListener('loadedmetadata', () => {
  if (state.now?.visual) {
    updateNow(state.now.item, state.now.ticket)
    syncVideo()
  }
})
ui.video.addEventListener('playing', () => {
  if (!state.now?.visual) return
  state.now.visualStarted = true
  syncVideo()
})
ui.video.addEventListener('play', () => {
  if (!state.now?.visualStarted || document.hidden || !ui.audio.paused || ui.audio.ended) return
  ui.audio.play().catch(() => {})
})
ui.video.addEventListener('seeked', () => {
  const now = state.now
  if (!now?.visual || document.hidden) return
  const target = now.visualSeek
  now.visualSeek = null
  if (target !== null && Math.abs(ui.video.currentTime - target) < 0.25) return
  if (Math.abs(ui.audio.currentTime - ui.video.currentTime) > 0.4) ui.audio.currentTime = ui.video.currentTime
})
ui.video.addEventListener('ratechange', () => {
  if (state.now?.visualStarted && !document.hidden && ui.audio.playbackRate !== ui.video.playbackRate) {
    ui.audio.playbackRate = ui.video.playbackRate
  }
})
ui.video.addEventListener('pause', () => {
  const now = state.now
  if (!now?.visualStarted || document.hidden || ui.audio.paused || ui.video.ended) return
  clearTimeout(now.visualPause)
  // WebKit can pause the picture just before delivering visibilitychange.
  now.visualPause = setTimeout(() => {
    now.visualPause = null
    if (state.now === now && !document.hidden && ui.video.paused && !ui.video.ended) ui.audio.pause()
  }, 350)
})
ui.video.addEventListener('error', () => {
  if (!state.now?.visual || !ui.video.hasAttribute('src')) return
  state.now.visualFailed = true
  status(ui.playerStatus, 'Immagine non disponibile. Riprova per caricare il video.', true)
  ui.retry.hidden = false
})

for (const media of [ui.audio, ui.video]) {
  media.addEventListener('loadedmetadata', async () => {
    const now = state.now
    if (!now || media !== activeMedia()) return
    if (now.previousTime && now.previousTime < media.duration - 1) media.currentTime = now.previousTime
    try {
      const result = await api('/media/metadata/' + now.ticket)
      updateNow(result.item, now.ticket)
    } catch { /* Il player può continuare anche senza metadati aggiuntivi. */ }
  })
  media.addEventListener('playing', () => {
    if (media !== activeMedia() || !state.now) return
    if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing'
    status(ui.playerStatus)
    syncVideo(true)
    const index = state.queue.indexOf(state.now.queued)
    state.now.queued = null
    if (index >= 0) {
      state.queue.splice(index, 1)
      renderQueue()
    }
  })
  media.addEventListener('pause', () => {
    if (media !== activeMedia() || !state.now || !media.paused) return
    const transition = backgroundPlayback
    backgroundPlayback = null
    if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'
    // Retry an unexpected pause once, only while the app is moving to the background.
    if (document.hidden && !media.ended && audioSession?.state !== 'interrupted' &&
        transition?.ticket === state.now.ticket && performance.now() - transition.started < 2000) {
      media.play().catch(() => {})
      return
    }
    if (state.now.visual) ui.video.pause()
  })
  media.addEventListener('error', async () => {
    const now = state.now
    if (!now || media !== activeMedia() || !media.hasAttribute('src')) return
    try {
      await api('/media/metadata/' + now.ticket)
      if (state.now?.ticket === now.ticket) {
        status(ui.playerStatus, 'Lo stream si è interrotto. Puoi riprovare o cambiare modalità.', true)
        ui.retry.hidden = false
      }
    } catch (error) {
      if (state.now?.ticket === now.ticket) {
        status(ui.playerStatus, error.message, true)
        ui.retry.hidden = false
      }
    }
  })
  media.addEventListener('timeupdate', () => {
    const now = state.now
    if (!now || media !== activeMedia()) return
    const elapsed = media.currentTime - now.previousTime
    if (elapsed > 0 && elapsed <= 2 && !media.seeking) state.playableSeconds += elapsed
    now.previousTime = media.currentTime
    syncVideo()
    if (media.duration - media.currentTime <= 45) prepareNext()
    const threshold = Math.min(20, Number.isFinite(media.duration) ? Math.max(5, media.duration / 2) : 20)
    if (state.playableSeconds >= threshold) sendHistory(now)
  })
  media.addEventListener('ended', () => {
    if (media !== activeMedia() || !state.now) return
    if (state.playableSeconds >= 4) sendHistory(state.now)
    showQueueNext()
  })
}

async function sendHistory(now) {
  const id = now.item.id
  if (!state.connected || state.reportedVideo === id || state.reportPending.has(id) || now.reportFailed) return
  state.reportPending.add(id)
  try {
    const result = await api('/media/watched', { method: 'POST', body: { ticket: now.ticket } })
    if (state.now?.item.id === id) {
      state.reportedVideo = id
      status(ui.historyStatus, result.verified ? 'Visione confermata nella cronologia YouTube.' : 'Visione inviata. Aggiorna la cronologia per controllare.')
    }
  } catch (error) {
    if (error.status !== 409 || error.code === 'history_paused') {
      now.reportFailed = true
      if (state.now?.item.id === id) status(ui.historyStatus, 'Cronologia: ' + error.message, true)
    }
  } finally {
    state.reportPending.delete(id)
  }
}

if ('mediaSession' in navigator) {
  const handlers = {
    play: () => activeMedia().play().catch(() => {}),
    pause: () => {
      backgroundPlayback = null
      activeMedia().pause()
    },
    nexttrack: showQueueNext,
    seekbackward: event => { activeMedia().currentTime = Math.max(0, activeMedia().currentTime - (event.seekOffset || 10)) },
    seekforward: event => { if (Number.isFinite(activeMedia().duration)) activeMedia().currentTime = Math.min(activeMedia().duration, activeMedia().currentTime + (event.seekOffset || 10)) }
  }
  for (const [action, handler] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action, handler) } catch { /* Azione facoltativa del browser. */ }
  }
}

function setSection(section, listId = null) {
  state.section = section
  state.currentList = listId
  $$('[data-tab]').forEach(button => {
    if (button.dataset.tab === section) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  })
  ui.searchPanel.hidden = section !== 'search'
  ui.back.hidden = !listId
  ui.refresh.hidden = section === 'search'
  drawView()
}
$$('[data-tab]').forEach(button => button.addEventListener('click', () => setSection(button.dataset.tab)))
ui.back.addEventListener('click', () => setSection('library'))
ui.refresh.addEventListener('click', refreshView)

async function refreshView() {
  if (ui.pullRefresh.dataset.state === 'loading') return
  ui.pullRefresh.dataset.state = 'loading'
  ui.pullRefresh.style.removeProperty('--pull-offset')
  ui.pullLabel.textContent = 'Aggiornamento…'
  ui.pullRefresh.hidden = false
  try {
    if (state.section === 'search' && state.searchQuery) await runSearch(state.searchQuery)
    else await drawView()
  } finally {
    ui.pullRefresh.hidden = true
    delete ui.pullRefresh.dataset.state
  }
}

const selectable = '#now-title, .item-title, output, input, textarea, [contenteditable=true]'
const nativeControls = 'audio, video, select'
const refreshDistance = 78
let pull = null

function cancelPull() {
  pull = null
  if (ui.pullRefresh.dataset.state !== 'loading') ui.pullRefresh.hidden = true
}

document.addEventListener('contextmenu', event => {
  if (!event.target.closest(`${selectable}, ${nativeControls}`)) event.preventDefault()
})
for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, event => event.preventDefault(), { passive: false })
}
document.addEventListener('touchstart', event => {
  cancelPull()
  if (event.touches.length !== 1 || window.scrollY > 1 || ui.app.hidden ||
      ui.pullRefresh.dataset.state === 'loading' || ui.accountDialog.open || ui.saveDialog.open ||
      event.target.closest(`input, textarea, [contenteditable=true], ${nativeControls}`) ||
      !window.getSelection()?.isCollapsed) return
  const touch = event.touches[0]
  pull = { x: touch.clientX, y: touch.clientY, dragging: false, distance: 0 }
}, { passive: true })

document.addEventListener('touchmove', event => {
  if (event.touches.length > 1) {
    if (event.cancelable) event.preventDefault()
    return cancelPull()
  }
  if (!pull) return
  const touch = event.touches[0]
  const dy = touch.clientY - pull.y
  const dx = Math.abs(touch.clientX - pull.x)
  if (!event.cancelable || window.scrollY > 1 || (!pull.dragging && (dy < -7 || dx > Math.max(10, dy)))) return cancelPull()
  if (!pull.dragging && dy < 8) return
  event.preventDefault()
  pull.dragging = true
  pull.distance = Math.max(0, dy)
  const ready = dy >= refreshDistance
  const phase = ready ? 'ready' : 'pulling'
  ui.pullRefresh.hidden = dy <= 0
  ui.pullRefresh.style.setProperty('--pull-offset', Math.min(48, pull.distance * 0.5) + 'px')
  if (ui.pullRefresh.dataset.state !== phase) {
    ui.pullRefresh.dataset.state = phase
    ui.pullLabel.textContent = ready ? 'Rilascia per aggiornare' : 'Tira per aggiornare'
  }
}, { passive: false })

document.addEventListener('touchend', event => {
  if (pull?.dragging && event.cancelable) event.preventDefault()
  if (pull?.distance >= refreshDistance) {
    pull = null
    refreshView()
  } else cancelPull()
}, { passive: false })
document.addEventListener('touchcancel', cancelPull, { passive: true })

async function drawView(cursor = null) {
  const epoch = ++state.viewRequest
  ui.loadMore.hidden = true
  if (!cursor) {
    state.libraryNext = null
    ui.list.replaceChildren()
    ui.title.textContent = { search: 'Risultati', history: 'Cronologia YouTube', library: 'Playlist YouTube' }[state.section]
  }
  if (state.section === 'search') {
    status(ui.status, state.searchResults.length ? '' : state.searchQuery ? 'Nessun risultato.' : 'Cerca un titolo o incolla un link di YouTube.')
    ui.list.append(...state.searchResults.map(item => resultRow(item)))
    return
  }
  if (!state.connected) {
    status(ui.status, 'Collega il tuo account YouTube per vedere la libreria.')
    const button = node('button', 'text-button', 'Apri account YouTube')
    button.addEventListener('click', openAccount)
    ui.list.append(button)
    return
  }
  status(ui.status, 'Caricamento…')
  const path = state.currentList ? '/library/playlists/' + encodeURIComponent(state.currentList) : '/library/' + (state.section === 'history' ? 'history' : 'playlists')
  try {
    const response = await api(path + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''))
    if (epoch !== state.viewRequest) return
    status(ui.status)
    if (response.playlists) {
      if (!cursor && !response.playlists.length && !response.next) status(ui.status, 'Nessuna playlist restituita da YouTube.')
      for (const item of response.playlists) {
        if ([...ui.list.children].some(child => child.dataset.id === item.id)) continue
        const button = node('button', 'item-main', item.title + ' ›')
        button.dataset.id = item.id
        button.addEventListener('click', () => setSection('library', item.id))
        ui.list.append(button)
      }
    } else {
      if (response.title) ui.title.textContent = response.title
      if (!cursor && !response.items.length && !response.next) status(ui.status, 'Nessun contenuto da mostrare.')
      ui.list.append(...response.items.map(item => resultRow(item, { removable: response.editable })))
    }
    state.libraryNext = response.next || null
    ui.loadMore.hidden = !state.libraryNext
  } catch (error) {
    if (epoch === state.viewRequest) {
      status(ui.status, error.message, true)
      ui.loadMore.hidden = !cursor || error.status === 410
    }
  }
}
ui.loadMore.addEventListener('click', () => {
  if (state.libraryNext) drawView(state.libraryNext)
})

ui.search.addEventListener('submit', event => {
  event.preventDefault()
  const query = ui.query.value.trim()
  if (!query) return
  ui.query.blur()
  runSearch(query)
})

async function runSearch(query) {
  const epoch = ++state.viewRequest
  ui.list.replaceChildren()
  status(ui.status, 'Ricerca su YouTube…')
  state.searchQuery = query
  try {
    const data = await api('/search?q=' + encodeURIComponent(query))
    if (epoch !== state.viewRequest) return
    state.searchResults = data.items
    await drawView()
    if (data.direct) status(ui.status, 'Tocca il risultato per riprodurre il link.')
  } catch (error) {
    if (epoch === state.viewRequest) status(ui.status, error.message, true)
  }
}

async function removeFromPlaylist(item) {
  const playlist = state.currentList
  if (!playlist || !confirm('Rimuovere questo video dalla playlist YouTube?')) return
  try {
    await api('/library/playlists/' + encodeURIComponent(playlist) + '/items/' + encodeURIComponent(item.entryId), { method: 'DELETE' })
    if (state.currentList === playlist) drawView()
  } catch (error) { status(ui.status, error.message, true) }
}

ui.savePlaylist.addEventListener('click', () => {
  if (!state.connected) return openAccount()
  ui.saveDialog.showModal()
  ui.saveSubmit.disabled = true
  ui.saveChoice.replaceChildren()
  ui.saveForm.dataset.video = state.now?.item.id || ''
  state.saveNext = null
  loadPlaylistChoices()
})
async function loadPlaylistChoices(cursor = null) {
  ui.saveMore.hidden = true
  status(ui.saveStatus, 'Caricamento playlist…')
  try {
    const response = await api('/library/playlists' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''))
    for (const item of response.playlists) {
      if (item.editable === false || [...ui.saveChoice.options].some(option => option.value === item.id)) continue
      const option = node('option', '', item.title)
      option.value = item.id
      ui.saveChoice.append(option)
    }
    state.saveNext = response.next || null
    ui.saveMore.hidden = !state.saveNext
    ui.saveSubmit.disabled = !ui.saveChoice.options.length
    status(ui.saveStatus, ui.saveChoice.options.length || state.saveNext ? '' : 'Nessuna playlist disponibile.')
  } catch (error) {
    status(ui.saveStatus, error.message, true)
    ui.saveMore.hidden = !cursor || error.status === 410
  }
}
ui.saveMore.addEventListener('click', () => {
  if (state.saveNext) loadPlaylistChoices(state.saveNext)
})
ui.saveForm.addEventListener('submit', async event => {
  event.preventDefault()
  ui.saveSubmit.disabled = true
  try {
    await api('/library/playlists/' + encodeURIComponent(ui.saveChoice.value) + '/items', { method: 'POST', body: { id: ui.saveForm.dataset.video } })
    ui.saveDialog.close()
    status(ui.playerStatus, 'Salvato su YouTube.')
    if (state.currentList === ui.saveChoice.value) drawView()
  } catch (error) { status(ui.saveStatus, error.message, true) }
  finally { ui.saveSubmit.disabled = false }
})

async function refreshConnection() {
  const connection = await api('/account')
  state.connected = connection.connected
  ui.accountConnected.hidden = !connection.connected
  ui.accountOffline.hidden = connection.connected
  ui.googleConnect.hidden = !connection.deviceConfigured
  ui.accountName.textContent = connection.connected ? 'Collegato a YouTube' + (connection.name ? ' come ' + connection.name : '') + '.' : ''
  ui.accountOpen.textContent = connection.connected ? 'YouTube collegato' : 'Account YouTube'
}
async function openAccount() {
  if (!ui.accountDialog.open) ui.accountDialog.showModal()
  status(ui.accountStatus)
  try { await refreshConnection() } catch (error) { status(ui.accountStatus, error.message, true) }
}
ui.accountOpen.addEventListener('click', openAccount)
$$('[data-close]').forEach(button => button.addEventListener('click', () => document.getElementById(button.dataset.close).close()))

async function accountAction(form, action) {
  const submit = form.querySelector('button[type="submit"]')
  submit.disabled = true
  status(ui.accountStatus, 'Connessione in corso…')
  try {
    await action()
    form.reset()
    await refreshConnection()
    status(ui.accountStatus, state.connected ? 'Account YouTube collegato.' : 'Configurazione salvata.')
    if (state.section !== 'search') drawView()
  } catch (error) { status(ui.accountStatus, error.message, true) }
  finally { submit.disabled = false }
}

ui.cookieUpload.addEventListener('submit', event => {
  event.preventDefault()
  accountAction(ui.cookieUpload, async () => {
    const file = $('#cookie-file').files[0]
    if (!file || file.size > 100_000) throw new Error('Scegli un file di cookie YouTube di massimo 100 KB.')
    await api('/account/cookies', { method: 'POST', body: { cookies: await file.text() } })
  })
})
ui.deviceConfig.addEventListener('submit', event => {
  event.preventDefault()
  accountAction(ui.deviceConfig, () => api('/account/device/configure', {
    method: 'POST', body: { id: $('#client-id').value.trim(), secret: $('#client-secret').value.trim() }
  }))
})
ui.googleConnect.addEventListener('click', async () => {
  try {
    const response = await api('/account/device/start', { method: 'POST' })
    ui.deviceCode.textContent = response.code
    ui.deviceLink.href = response.url
    ui.googleCode.hidden = false
    status(ui.accountStatus)
    clearTimeout(state.deviceTimer)
    state.deviceTimer = setTimeout(pollDevice, response.interval)
  } catch (error) { status(ui.accountStatus, error.message, true) }
})

async function pollDevice() {
  try {
    const result = await api('/account/device/poll', { method: 'POST' })
    if (result.pending) return void (state.deviceTimer = setTimeout(pollDevice, result.interval))
    ui.googleCode.hidden = true
    await refreshConnection()
    status(ui.accountStatus, 'Account YouTube collegato.')
    if (state.section !== 'search') drawView()
  } catch (error) { status(ui.accountStatus, error.message, true) }
}

ui.disconnect.addEventListener('click', async () => {
  try {
    await api('/account', { method: 'DELETE' })
    clearTimeout(state.deviceTimer)
    ui.googleCode.hidden = true
    await refreshConnection()
    if (state.section !== 'search') drawView()
  } catch (error) { status(ui.accountStatus, error.message, true) }
})
ui.signOut.addEventListener('click', async () => {
  try {
    await api('/session/end', { method: 'POST' })
    location.reload()
  } catch (error) { status(ui.accountStatus, error.message, true) }
})
checkSession()
