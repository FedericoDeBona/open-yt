import { album, downloadLabel } from './download-playlists.js'
import { coverPath, createDownloads, downloadHistory, offlineOwner, ownerKey, startupSession } from './downloads.js'
import { briefingView } from './briefing.js'
import { playlistEditor, moveHandle } from './playlists.js'
import { subscriptions } from './subscriptions.js'
import { chapterBar, frameTime, sampleFrameRate, seekPreview } from './seeking.js'
import { watchVideoScreen } from './screen.js'
import { watchBuffer } from './buffer.js'
import { setupDesktop, addRailControls, desktop } from './desktop.js'
import { showActionMenu } from './action-menu.js'
import { createHandoff, isLive, playhead, track } from './handoff.js'
import { pictureInPicture, pipPosition } from './pip.js'
import { languageTag, playerLanguage } from './language.js'
import { playerSubtitles } from './subtitles.js'
import { nextCountdown, playerControls } from './player-controls.js'
import { queuePress, swipeBrowse, swipeToRemove, tapFeedback, trackpadHistory } from './gestures.js'
import {
  AudioRecovery, PlaybackClock, startMode, playbackMode, downloadMode, onlinePicture, checkedDuration, reachedContentEnd, holdPlayback, audioAdvanced,
  shouldWaitForPicture, pictureSource, watchFirstFrame, pictureReady, retryPicture, watchPictureReady,
  pictureStalled, suspendPicture, resumePicture,
  catchUpRate, preferNativeHls, sourcePath, directQueueAudio, audioPath, retryOnMediaEvent, supportedCodecs, prioritizePlayback
} from './playback.js'
import { WatchPositions, publication, viewCount } from './progress.js'
import { musicMemory, musicPreference, musicSignal, personalTracks, songLabel } from './music.js'
import { floatingPlayer, shouldFoldVideo } from './floating.js'
import { PlayQueue, limit, queueEntry } from './queue.js'
import { radioTracks, selectSuggestions } from './related.js'
import { sameShortcut, shortcutId, playlistPath, quickTracks } from './quick.js'
import { createQuickSync } from './quick-sync.js'
import { quickDrag } from './quick-drag.js'
import { createDetails } from './details.js'
import { createReading } from './reading.js'
import { readUpdates } from './stream.js'
import { createNavigation, navigationProgress } from './navigation.js'
import { phoneOrientation, browseScroll, uiPoint, uiRect } from './orientation.js'
import { loadingCards, loadingLayout } from './loading.js'
import { readPage, skipLoaded, watchEnd } from './pagination.js'
import { glyph } from './icons.js'

const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

// Opening a modal by touch can match :focus-visible on its first button.
document.addEventListener('keydown', event => {
  if (event.key === 'Tab') document.documentElement.classList.add('keyboard-nav')
}, true)
document.addEventListener('pointerdown', () => document.documentElement.classList.remove('keyboard-nav'), true)

// Visual feedback never blocks a user gesture or the start of playback.
function animate(element, frames, duration = 260, easing = 'cubic-bezier(.2,.8,.25,1)') {
  if (reducedMotion.matches || document.hidden || !element.animate) return
  for (const effect of element.getAnimations()) {
    if (effect.id === 'cinema') effect.cancel()
  }
  return element.animate(frames, { duration, easing, id: 'cinema' })
}

reducedMotion.addEventListener('change', () => {
  if (!reducedMotion.matches) return
  for (const effect of document.getAnimations()) {
    if (effect.id === 'cinema') effect.cancel()
  }
})

const audioSession = navigator.audioSession
if (audioSession) audioSession.type = 'playback'
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

const ui = {
  gate: $('#gate'), gateStatus: $('#gate-status'), googleLogin: $('#google-login'),
  app: $('#app'), browse: $('#browse-page'), search: $('#search'), query: $('#query'), searchPanel: $('#search-panel'),
  player: $('#player'), video: $('#video'), audio: $('#audio'), audioPanel: $('#audio-panel'), cover: $('#cover'),
  nowTitle: $('#now-title'), nowAuthor: $('#now-author'), playerStatus: $('#player-status'), historyStatus: $('#history-status'), retry: $('#player-retry'),
  next: $('#next'), savePlaylist: $('#save-playlist'), title: $('#section-title'), status: $('#view-status'),
  list: $('#list'), refresh: $('#refresh'), loadMore: $('#load-more'), queue: $('#queue-list'), queueEmpty: $('#queue-empty'),
  pullRefresh: $('#pull-refresh'), pullLabel: $('#pull-label'),
  clear: $('#queue-clear'), accountSettings: $('#account-settings'), accountStatus: $('#account-status'),
  accountName: $('#account-name'), signOut: $('#browser-logout'), saveDialog: $('#save-dialog')
}

$$('[data-icon]').forEach(button => button.prepend(glyph(button.dataset.icon)))
$$('[data-toggle]').forEach(button => button.append(glyph('loading')))
const queue = new PlayQueue(restoreQueue(), localStorage.getItem('openyt-shuffle') === 'true', localStorage.getItem('openyt-repeat'))

// Discard retired browser data without clearing player or account preferences.
for (const key of ['openyt-news-read', 'openyt-news-bookmarks', 'openyt-news-saved']) localStorage.removeItem(key)

const sections = ['home', 'music', 'briefing', 'account']
const stacks = Object.fromEntries(sections.map(section => [section, [{ section }]]))
const homePage = stacks.home[0]
const subscriptionsPage = { section: 'home', source: 'subscriptions' }
const state = {
  tab: 'home', connected: false,
  get page() { return stacks[this.tab].at(-1) },
  get section() { return this.page.section },
  get currentList() { return this.page.listId },
  get browseMode() { return this.tab === 'music' ? 'audio' : 'video' },
  mode: 'video', now: null, viewRequest: 0,
  playableSeconds: 0, libraryNext: null,
  prepared: null, items: [], expanded: false
}

const updateBuffer = watchBuffer(ui, state, pictureVisible)
const updateScreen = watchVideoScreen(ui, state)
const transferButton = $('#handoff')
function placeTransfer() {
  if (desktop.matches) {
    transferButton.inert = false
    $('#desktop-profile').before(transferButton)
  } else {
    $('#suggestions').after(transferButton)
  }
}
placeTransfer()
desktop.addEventListener('change', placeTransfer)

function showTransfer(remote) {
  transferButton.hidden = !remote
  if (!remote) return
  const { item, playlist, queue } = remote.data
  const cover = $('.handoff-art img')
  if (cover.dataset.video !== item.id) artwork(cover, item.id)
  const time = playhead(remote)
  $('.handoff-art span').style.transform = 'scaleX(' + Math.min(1, time / (item.duration || Infinity)) + ')'
  const active = isLive(remote)
  $('.handoff-device').replaceChildren(glyph('devices'), (active ? 'In corso su ' : 'Riprendi da ') + remote.device)
  const title = $('.handoff-copy strong')
  title.textContent = item.title
  title.title = item.title
  $('.handoff-info').textContent = [durationText(time) + (item.duration ? ' / ' + durationText(item.duration) : ''),
    playlist?.title || item.author, queue.length ? queue.length + ' in coda' : ''].filter(Boolean).join(' · ')
}

function playbackSnapshot(full) {
  const now = state.now
  const media = activeMedia()
  if (!now?.mediaStarted || now.download || now.restored || now.progressKey !== positions.key) return
  const position = now.initialPosition || media.currentTime || 0
  const frame = { id: now.item.id, position, playing: !media.paused && !media.ended && media.readyState >= 3 && !now.audioWaiting }
  if (full) frame.data = {
    item: track({ ...now.item, duration: currentDuration(now.item.duration) }),
    mode: state.mode, queue: queue.items.filter(item => item !== now.queued).map(track),
    history: queue.history.map(track), shuffle: queue.shuffle, repeat: queue.repeat, autoplay, playlist: queue.playlist
  }
  return frame
}

function receivePlayback(data, position) {
  const restored = new PlayQueue(data.queue, data.shuffle, data.repeat)
  Object.assign(queue, restored, { history: data.history, playlist: data.playlist })
  recent.length = 0
  setCurrentOrder(data.item.order)
  ui.queue.replaceChildren()
  autoplay = data.autoplay
  autoplayButton.setAttribute('aria-checked', String(autoplay))
  localStorage.setItem('openyt-autoplay', String(autoplay))
  if (Math.abs(activeMedia().currentTime - position) > 1) jumpTo(position)
  renderQueue()
  rememberPlayer()
}

const handoff = createHandoff({
  api, read: playbackSnapshot, display: showTransfer, receive: receivePlayback, notify,
  release(moved) {
    if (queueDialog.open) queueDialog.close()
    if (moved) queue.clear()
    if (state.now) stopPlayer()
    localStorage.removeItem(positions.playerKey)
  }
})
transferButton.addEventListener('click', () => {
  const source = handoff.take()
  if (!source) return
  const { item, mode } = source.data
  start(item, { mode, expand: !item.fromMusic, keepPosition: playhead(source), explicitMode: true })
})

function seekFromDetails(seconds) {
  const duration = currentDuration()
  if (!Number.isFinite(duration) || seconds >= duration) {
    notify('Posizione non disponibile.')
    return false
  }
  jumpTo(seconds)
  ui.player.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
  return true
}

const follows = subscriptions({ api, node, avatar, openChannel, notify, changed() {
  previews.delete('/feeds/subscriptions')
  delete subscriptionsPage.responses
  if (state.page === subscriptionsPage) drawView()
} })
const libraryTools = $('#library-tools')
function tool(label, run, container = libraryTools) {
  const button = node('button', 'library-action', label)
  button.onclick = run
  container.append(button)
  return button
}

function newPlaylistButton(container) {
  const button = tool('Nuova playlist', () => editor.edit(), container)
  button.classList.add('new-playlist')
  button.prepend(glyph('plus'))
  button.setAttribute('aria-haspopup', 'dialog')
}

async function detailApi(path, options) {
  const now = state.now
  if (now?.startup && options?.method !== 'POST') {
    await now.startup
    if (state.now?.item.id !== now.item.id || options?.signal?.aborted) throw new DOMException('Video cambiato', 'AbortError')
  }
  return api(path, options)
}

const loadDetails = createDetails(detailApi, seekFromDetails, notify, desktop, openChannel, () => libraryChanged('LL'), rows => {
  chapters.set(rows)
  updateTimeline()
}, setLocalizedTitle)

function setLocalizedTitle(id, lang, title) {
  const now = state.now
  if (!title || now?.item.id !== id || now.lang !== lang) return
  now.localizedTitle = title
  if (now.item.title !== title) updateNow({ ...now.item, title }, now.ticket)
}

const reading = createReading(api, desktop, ui.audio, {
  seek(seconds) {
    if (seekFromDetails(seconds) && ui.audio.paused) resumePlayback()
  },
  watchedButton: readingWatchedButton,
  playMoment: playItem
})

function showDetails(id) {
  if (state.now?.download) id = null
  reading.setVideo(id && state.now.item, id && positions.isMusic(state.now.item))
  loadDetails(id, state.now?.lang)
  const related = $('#related')
  if (!id) {
    related.replaceChildren()
    return
  }
  const now = state.now
  if (now.showingRelated) return
  now.showingRelated = true
  related.replaceChildren(...loadingCards('related'))
  suggestNext(now).then(() => {
    if (state.now !== now) return
    const videos = now.suggestions || []
    if (!videos.length) {
      const retry = node('button', 'text-button', 'Ricarica suggerimenti')
      retry.onclick = () => {
        now.showingRelated = false
        now.relatedRequest = null
        now.relatedFailed = false
        showDetails(id)
      }
      related.replaceChildren(retry)
      return
    }
    if (!now.item.fromMusic) positions.remember(videos)
    related.replaceChildren(...videos.map(item => resultRow(item, { tile: true, suggested: true })))
    loadAvatars(videos)
  })
}

function restoreAudio() {
  const now = state.now
  if (!now?.wantsPlayback || now.exhausted || now.mediaRetry) return
  const media = activeMedia()
  // WebKit can defer the pause event until after the page becomes visible.
  if (now.playingWhenHidden && media.paused && !now.recovery?.pending) now.recovery?.pause(true)
  now.playingWhenHidden = false
  now.recovery?.resume()
  checkPlayback(now, media)
  if (state.now === now && !media.paused && !media.ended && now.mediaStarted && audioSession?.state !== 'interrupted') {
    publishPlayback(now, media)
  }
}

audioSession?.addEventListener?.('statechange', () => {
  const now = state.now
  if (!now?.recovery || !now.wantsPlayback || now.exhausted || ui.audio.error) return
  if (audioSession.state === 'interrupted') {
    clearTimeout(now.visualPause)
    now.visualPause = null
    savePosition()
  }
  if (now.recovery.pending?.interrupted) now.clock.reset(ui.audio.currentTime, performance.now())
  now.recovery.sessionChanged()
  if (audioSession.state === 'active' && !ui.audio.paused && now.mediaStarted) {
    publishPlayback(now, ui.audio)
    syncVideo(true)
  }
})
window.addEventListener('pageshow', restoreAudio)

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    savePosition()
    if (state.now?.recovery) state.now.playingWhenHidden = state.now.wantsPlayback && !ui.audio.paused
  }
  if (!document.hidden && state.expanded) showDetails(state.now.item.id)
  if (!document.hidden) restoreAudio()
  if (!pip.active()) updateVisual()
  if (document.hidden && state.now?.mediaStarted) {
    registerTransport()
    if (isIOS) prepareNext()
  }
})

function visibleItem(item) {
  return item && !item.short && !/#(?:yt|youtube)?shorts?\b|\bshorts\b|\/shorts\//i.test(item.title || '')
}

function restoreQueue() {
  try {
    return JSON.parse(localStorage.getItem('openyt-queue') || '[]').filter(item => visibleItem(item) && /^[A-Za-z0-9_-]{11}$/.test(item.id)).slice(0, limit)
  } catch {
    return []
  }
}

async function api(path, { onUpdate, ...options } = {}) {
  const request = { ...options, headers: { ...options.headers } }
  if (onUpdate) request.headers.Accept = 'text/event-stream'
  if (options.body !== undefined) {
    request.headers['Content-Type'] = 'application/json'
    request.body = JSON.stringify(options.body)
  }
  const response = await fetch('/api' + path, request)
  if (onUpdate && response.ok && response.headers.get('content-type')?.includes('text/event-stream')) {
    try { return await readUpdates(response, onUpdate) }
    catch (error) {
      if (error.code === 'login_required') location.replace('/')
      throw error
    }
  }
  // A gateway outage can return HTML or an empty body instead of JSON.
  const data = response.status === 204 ? null : await response.json().catch(error => {
    if (response.ok) throw error
    return null
  })
  if (response.status === 401 && data?.code === 'login_required') location.replace('/')
  if (!response.ok) throw Object.assign(new Error(data?.error || 'Il server non ha risposto.'), { code: data?.code, status: response.status })
  return data
}

// Share the first request with the visible tab, even if the user switches mid-load.
const previews = new Map()
const feedLifetime = 240_000

function preview(path, refresh = false) {
  const feed = path.startsWith('/feeds/')
  const saved = previews.get(path)
  if (saved?.loading && refresh) return saved.request
  if (!refresh && saved && (saved.loading || saved.expires > Date.now())) {
    return saved.data ? Promise.resolve(saved.data) : saved.request
  }
  const entry = { loading: true, data: saved?.data, loadedAt: saved?.loadedAt }
  const headers = path === '/feeds/music' ? { 'X-Music-Listens': taste.listens().join(',') } : {}
  entry.request = api(path + (refresh && feed ? '?refresh=1' : ''), { headers }).then(data => {
    entry.data = data
    entry.loading = false
    entry.loadedAt = Date.now()
    entry.expires = entry.loadedAt + (feed ? feedLifetime : 90_000)
    return data
  }).catch(error => {
    if (previews.get(path) === entry) {
      if (saved?.data) previews.set(path, { ...saved, loading: false, expires: Date.now() + 15_000 })
      else previews.delete(path)
    }
    throw error
  })
  previews.set(path, entry)
  if (!refresh && entry.data) {
    entry.request.catch(() => {})
    return Promise.resolve(entry.data)
  }
  return entry.request
}

function invalidatePreview(path) {
  const entry = previews.get(path)
  if (entry) entry.expires = 0
}

function warmCovers(data, path) {
  const items = data.shelves?.flatMap(row => row.items) || data.items || []
  const visible = data.candidates?.length ? data.candidates.slice(0, 6) : data.highlights || items.slice(0, 4)
  for (const item of visible) {
    const image = new Image()
    image.fetchPriority = 'low'
    if (path === '/feeds/music') musicArtwork(image, item)
    else if (item.kind === 'playlist') {
      if (item.thumbnail) image.src = item.thumbnail
    } else if (path === '/feeds/subscriptions') artwork(image, item.id, 'hqdefault')
    else artwork(image, item.id)
  }
}

function preloadTabs() {
  const warm = path => {
    const request = preview(path)
    request.then(data => {
      if (previews.get(path)?.request !== request) return
      if (path === '/library/history') rememberProgress(data.items, $('#library-view'))
      if (!navigator.connection?.saveData) warmCovers(data, path)
    }).catch(() => {}) // A failed preview is retried when its tab opens.
  }
  const home = preview('/feeds/home')
  warm('/feeds/music')
  warm('/feeds/subscriptions')
  // Give the landing page priority over the two library requests.
  home.catch(() => {}).then(() => {
    if (previews.get('/feeds/home')?.request !== home) return
    warm('/library/history')
    warm('/library/playlists')
  })
}

function status(element, message = '', error = false) {
  if (element === ui.playerStatus) {
    updateBuffer()
    if (!error && /^(Apertura dello stream|Riconnessione)/.test(message)) message = ''
  }
  element.textContent = message
  element.classList.toggle('error', error)
}

function needsYouTubeAccess(error) {
  return error.code === 'youtube_login' || error.code === 'consent'
}

function showYouTubeRenewal() {
  status(ui.status)
  const prompt = node('span', 'youtube-renewal')
  const link = node('a', 'button accent', 'Rinnova accesso a YouTube')
  link.href = '/auth/google?renew=1'
  prompt.append(node('span', '', 'Per continuare, conferma l’accesso a YouTube con il tuo account Google.'), link)
  ui.status.append(prompt)
}

function restoreLastPlayer() {
  const last = positions.lastPlayer()
  if (!visibleItem(last?.item) || state.now) return
  const download = downloads.get(last.item.id, last.collection)
  if (state.offline && !download) return
  const item = download?.item || last.item
  start(item, { download, mode: last.mode, paused: true, restored: true,
    keepPosition: download ? downloads.resume(item) : last.keepPosition })
}

async function checkSession() {
  const fragment = location.hash
  let resume = pipPosition(fragment)
  if (resume) window.history.replaceState(null, '', location.pathname + location.search)
  const reason = new URLSearchParams(location.search).get('login')
  if (reason) window.history.replaceState(null, '', '/')
  const messages = {
    configuration: 'Accesso Google non configurato sul server.',
    expired: 'La richiesta è scaduta. Riprova da questo browser.',
    denied: 'Accesso non autorizzato. Seleziona l’account abilitato.',
    consent: 'Consenti l’accesso a YouTube per continuare.',
    failed: 'Accesso con Google non riuscito. Riprova.'
  }
  try {
    const owner = navigator.serviceWorker?.controller && offlineOwner()
    const session = await startupSession(api, owner, navigator.onLine)
    if (session.offlineKey) {
      const key = session.offlineKey
      if (key !== offlineOwner()) return location.replace('/')
      state.offline = true
      state.progressKey = key
      positions.open(key)
      taste = musicMemory(key)
      state.tab = 'account'
      stacks.account.push({ section: 'downloads' })
      navigation = createNavigation(window, currentView(), restoreView, cancelBackSwipe)
      await downloads.connect(key)
      ui.app.classList.add('offline')
      ui.app.hidden = false
      renderMode()
      renderQueue()
      restoreLastPlayer()
      return showPage()
    }
    const { authenticated, account } = session
    if (!authenticated) localStorage.removeItem(ownerKey)
    ui.gate.hidden = authenticated
    ui.app.hidden = !authenticated
    if (reason && Object.hasOwn(messages, reason)) {
      if (authenticated) notify(messages[reason])
      else status(ui.gateStatus, messages[reason], true)
      if (reason === 'consent') ui.googleLogin.href = '/auth/google?renew=1'
    }
    // Safari may need its own sign-in after leaving an installed app.
    try {
      if (!authenticated && resume) sessionStorage.setItem('pip-resume', fragment)
      if (authenticated) {
        resume ??= pipPosition(sessionStorage.getItem('pip-resume'))
        sessionStorage.removeItem('pip-resume')
      }
    } catch { /* Session storage may be disabled. */ }
    if (!authenticated) return
    navigation = createNavigation(window, currentView(), restoreView, () => {
      showNavigation.cancelStart()
      cancelBackSwipe()
    })
    trackpadHistory(window, navigation, commitTrackpad, () => !ui.app.hidden && !$('dialog[open]') &&
      !ui.player.classList.contains('theater'), previewSwipe)
    renderQueue()
    renderMode()
    try { await refreshConnection(false, account) } catch (error) { notify(error.message) }
    if (account?.progressKey) {
      await downloads.connect(account.progressKey).catch(() => notify('Download locali non accessibili.'))
      offlineHistory.sync(account.progressKey)
    }
    handoff.connect()
    const reload = positions.takeReload(performance.getEntriesByType('navigation')[0]?.type)
    if (resume && !state.now) {
      const download = downloads.get(resume.id)
      start(download?.item || { id: resume.id }, { download, mode: 'video', expand: true, paused: true, keepPosition: resume.time })
      state.now.fromPip = true
    } else if (visibleItem(reload?.item) && !state.now) {
      start(reload.item, { download: downloads.get(reload.item.id), mode: 'video', expand: true, paused: reload.paused, keepPosition: reload.keepPosition })
      state.now.autoResumed = !reload.paused
      if (reload.cinema && desktop.matches) controls.setCinema(true)
      if (reload.fullscreen) controls.restoreFullscreen()
    } else restoreLastPlayer()
    showPage()
  } catch (error) {
    ui.gate.hidden = false
    status(ui.gateStatus, error.message, true)
  }
}

function node(tag, className = '', value = '') {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = value
  return el
}

let toastTimer
function notify(message) {
  const toast = $('#toast')
  clearTimeout(toastTimer)
  toast.textContent = message
  toast.hidden = false
  animate(toast, [
    { opacity: 0, translate: '0 10px', scale: .94 },
    { opacity: 1, translate: '0 0', scale: 1, offset: .12 },
    { opacity: 1, offset: .9 },
    { opacity: 0, translate: '0 -4px' }
  ], 2400, 'linear')
  toastTimer = setTimeout(() => { toast.hidden = true }, 2400)
}

function artwork(image, id, size = 'mqdefault') {
  if (image.dataset.video === id && image.naturalWidth) return
  image.dataset.video = id
  // A class change on each lazy thumbnail can invalidate the whole feed.
  if (image.id === 'glow' || image.id === 'cover') {
    image.classList.remove('loaded')
    image.onload = () => image.classList.add('loaded')
  }
  image.src = 'https://i.ytimg.com/vi/' + id + '/' + size + '.jpg'
}

function offlineArtwork(download) {
  const src = coverPath(download)
  const glow = $('#glow')
  for (const image of [ui.cover, glow]) {
    image.onerror = image.onload = null
    delete image.dataset.video
    image.classList.remove('loaded')
    image.removeAttribute('src')
  }
  ui.audioPanel.querySelector('.ambient')?.remove()
  if (!src) return
  glow.src = src
  glow.classList.add('loaded')
  musicArtwork(ui.cover, { id: download.key, thumbnail: src }, false, true)
}

function musicArtwork(image, item, compact = false, local = false) {
  if (image.dataset.video === item.id && image.classList.contains('loaded')) return
  image.dataset.video = item.id
  image.classList.remove('loaded')
  image.classList.add('music-cover')
  image.parentElement?.querySelector('.ambient')?.remove()

  // A Mix thumbnail may belong to a different video than its playback seed.
  // Keep custom artwork intact, including signed YouTube Music image URLs.
  const original = item.thumbnail
  const still = original?.match(/^https:\/\/i\.ytimg\.com\/vi\/([\w-]{11})\/(?:mq|hq|sd|maxres)default\.jpg(?:\?|$)/)
  const video = still?.[1] || (item.kind === 'playlist' ? item.seed : item.id)
  const sizes = compact || navigator.connection?.saveData
    ? ['mqdefault', 'hqdefault']
    : ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault']
  const alternatives = video && !local ? sizes.map(size => 'https://i.ytimg.com/vi/' + video + '/' + size + '.jpg') : []
  const sources = [...new Set([!still && original, ...alternatives, original].filter(Boolean))]

  function next() {
    if (sources.length) image.src = sources.shift()
    else {
      image.onerror = null
      image.removeAttribute('src')
    }
  }
  image.onerror = next
  image.onload = () => {
    // Some unavailable resolutions return a tiny placeholder with HTTP 200.
    if (image.naturalWidth <= 120 && sources.length) return next()
    if (image.parentElement && image.naturalWidth !== image.naturalHeight) {
      const background = node('span', 'ambient')
      background.style.backgroundImage = 'url(' + JSON.stringify(image.currentSrc) + ')'
      image.before(background)
    }
    image.classList.add('loaded')
  }
  next()
}

function thumbFor(item, size, eager = false) {
  const image = node('img', 'thumb')
  image.alt = ''
  if (!eager) image.loading = 'lazy'
  image.decoding = 'async'
  if (size === 'music' || size === 'music-small') musicArtwork(image, item, size === 'music-small')
  else artwork(image, item.id, size)
  return image
}

function durationText(seconds) {
  if (!Number.isFinite(seconds)) return ''
  const mins = Math.floor(seconds / 60)
  const hours = Math.floor(mins / 60)
  return (hours ? hours + ':' + String(mins % 60).padStart(2, '0') : mins) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

function icon(name, title, action) {
  const result = node('button', 'icon-button')
  result.type = 'button'
  result.append(glyph(name))
  result.title = title
  result.setAttribute('aria-label', title)
  if (action) result.addEventListener('click', action)
  return result
}

function videoPoster(item, size, progress) {
  const poster = node('span', 'poster')
  poster.append(thumbFor(item, size))
  if (progress && !item.fromMusic) {
    poster.dataset.video = item.id
    updateProgress(poster, item)
  }
  return poster
}

const releaseDate = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function itemContent(item, duration = true, size) {
  const poster = videoPoster(item, size, duration)
  if (duration && item.duration) poster.append(node('span', 'duration', durationText(item.duration)))
  const copy = node('span', 'item-copy')
  const label = item.fromMusic && state.section === 'music' ? songLabel(item) : item
  const subtitle = node('span', 'item-subtitle', label.author)
  copy.append(node('span', 'item-title', label.title || 'Video YouTube'), subtitle)
  if (duration && (state.tab !== 'music' || state.section === 'search' || state.section === 'channel')) {
    const views = viewCount(item.views)
    const published = publication(item.published)
    if (views || published) {
      const stats = node('span', 'item-stats')
      if (views) {
        const count = node('span', 'view-count', views)
        count.prepend(glyph('views'))
        count.setAttribute('aria-label', views + ' visualizzazioni')
        stats.append(count)
      }
      if (published) stats.append(node('span', '', published))
      const meta = node('span', 'item-meta')
      subtitle.replaceWith(meta)
      meta.append(subtitle, stats)
    }
  }
  return [poster, copy]
}

// Previous and autoplay can use recent plays without adding them to the queue.
const recent = []

function rememberCurrent() {
  const item = state.now?.item
  if (!item || state.now.queued) return
  if (queueEntry(item)) return queue.remember(item)
  recent.push(item)
  if (recent.length > limit) recent.shift()
}

function addToQueue(item, next) {
  if (!queue.add(positions.classified(item), next)) {
    notify('La coda contiene già 100 contenuti.')
    return false
  }
  const message = next ? 'Prossimo' : 'In fondo'
  const ended = state.now?.finished || activeMedia().ended
  if (!state.now || activeMedia().error || (ended && !countdown.active)) {
    const queued = queue.items[0]
    if (state.now?.item.id !== queued.id) rememberCurrent()
    start(queued, { queued, mode: state.browseMode, expand: false, resume: true })
    notify(message)
    return
  }
  renderQueue()
  if (state.expanded) {
    setQueueOpen(true)
    if (desktop.matches) $('#watch-rail').scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
  }
  animate($('#queue-heading .down'), [
    { transform: 'scale(1)' }, { transform: 'scale(1.25) rotate(-8deg)', color: 'var(--accent)' },
    { transform: 'scale(1)' }
  ], 380)
  notify(message)
}

const channelByVideo = new Map()
const pendingAvatars = new Set()

function avatar(channel, name) {
  const badge = node('span', 'channel-avatar', (name || 'YT').slice(0, 1).toUpperCase())
  badge.setAttribute('aria-hidden', 'true')
  if (channel?.avatar) {
    const image = node('img')
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.onerror = () => image.remove()
    image.src = channel.avatar
    badge.append(image)
  }
  return badge
}

async function loadAvatars(videos, classify = false) {
  const key = state.progressKey
  const ids = videos.filter(item => !channelByVideo.has(item.id) ||
    (channelByVideo.get(item.id).isMusic === undefined && (classify || resumePosition(item))))
    .map(item => item.id).filter(id => !pendingAvatars.has(id))
  for (const id of ids) pendingAvatars.add(id)
  while (ids.length) {
    const batch = ids.splice(0, 50)
    try {
      const channels = await api('/video-channels?ids=' + batch.join(','))
      if (state.progressKey !== key) return
      for (const [id, channel] of Object.entries(channels)) {
        channelByVideo.set(id, channel)
        if (state.now?.item.id === id) follows.mount($('#watch-follow'), channel)
        if (channel.isMusic) {
          positions.remember([{ id, isMusic: true }])
          refreshProgress({ id })
          const now = state.now
          if (now?.item.id === id) {
            now.item = positions.classified(now.item)
            // Metadata can arrive between the tap and loadedmetadata. Drop
            // only a pending bookmark, never a handoff, retry or active seek.
            if (now.resume && now.initialPosition) now.initialPosition = now.previousTime = 0
            ui.player.classList.add('music-track')
            if (!now.explicitMode && now.visual) switchMode('audio')
            if (now.mediaStarted) rememberPlayer()
          }
        }
      }
      for (const link of $$('.channel-link')) {
        const channel = channels[link.dataset.id]
        if (channel) link.firstChild.replaceWith(avatar(channel, channel.name))
      }
    } catch { /* The channel can also be opened directly from a video ID. */ }
    finally { for (const id of batch) pendingAvatars.delete(id) }
  }
}

function openChannel(channel) {
  pushPage({ section: 'channel', channel, channelTab: 'home', pages: new Map() })
}

function channelLink(item, copy) {
  if (item.channel && !channelByVideo.has(item.id)) channelByVideo.set(item.id, item.channel)
  const button = node('button', 'channel-link')
  button.dataset.id = item.id
  button.setAttribute('aria-label', 'Apri canale ' + (item.author || 'YouTube'))
  button.append(avatar(channelByVideo.get(item.id), item.author))
  if (copy) button.append(copy)
  enableItemActions(button, () => item)
  tapFeedback(button)
  button.addEventListener('click', () => {
    const channel = channelByVideo.get(item.id)
    openChannel(channel || { id: item.id, name: item.author })
  })
  return button
}

const historyEdge = $('#history-edge')
let edgeExit
function previewSwipe(direction, progress) {
  if (edgeExit) {
    edgeExit.onfinish = null
    edgeExit.cancel()
    edgeExit = null
    historyEdge.hidden = true
  }
  if (!progress) {
    historyEdge.hidden = true
    return
  }
  if (historyEdge.hidden) {
    const target = direction < 0 ? navigation.previous : navigation.next
    prepareHistoryPage(target.pages.at(-1))
    historyEdge.hidden = false
  }
  historyEdge.classList.toggle('forward', direction > 0)
  historyEdge.style.setProperty('--pull', reducedMotion.matches ? 1 : 1 - (1 - progress) ** 2)
}

function commitTrackpad(direction) {
  showNavigation.start()
  if (!commitSwipe(direction)) showNavigation.cancelStart()
  // The arrow retracts independently of history traversal and page rendering.
  edgeExit = animate(historyEdge, [
    { translate: '0 -50%', opacity: 1 },
    { translate: direction * 100 + '% -50%', opacity: 0 }
  ], 150)
  if (!edgeExit) historyEdge.hidden = true
  else edgeExit.onfinish = () => {
    historyEdge.hidden = true
    edgeExit = null
  }
}

function commitSwipe(direction, previewed = false) {
  return direction < 0 ? navigation.back(previewed) : navigation.forward()
}

const swipeOptions = {
  interceptEdge: isIOS,
  canMove: direction => navigation.canMove(direction),
  forward: () => commitSwipe(1)
}
const swipeBack = previewed => commitSwipe(-1, previewed)
const cancelBrowseSwipe = swipeBrowse(ui.browse, () => {
  if (!navigation || state.expanded || $('dialog[open]')) return null
  return state.page
}, swipeBack, swipeOptions)
const cancelPlayerSwipe = swipeBrowse(ui.player, () => {
  if (!navigation || !state.expanded || $('dialog[open]') || ui.player.classList.contains('theater')) return null
  return state.now
}, swipeBack, swipeOptions)

function cancelBackSwipe() {
  cancelBrowseSwipe()
  cancelPlayerSwipe()
}

function channelHeader(page) {
  const info = page.channel
  const header = $('#channel-header')
  if (page.tabs?.isConnected) return
  const profile = node('div', 'channel-profile')
  const text = node('div', 'item-copy')
  text.append(node('h2', '', info.name || 'Canale'))
  if (info.handle) text.append(node('span', 'item-subtitle', info.handle))
  profile.append(avatar(info, info.name), text)
  const controls = node('div')
  text.append(controls)
  follows.mount(controls, info, true)
  const tabs = node('nav', 'channel-tabs')
  page.tabs = tabs
  tabs.setAttribute('aria-label', 'Contenuti del canale')
  for (const { key, title } of info.tabs || []) {
    const button = node('button', '', title)
    if (key === page.channelTab) button.setAttribute('aria-current', 'page')
    button.addEventListener('click', () => {
      if (page.channelTab === key) return
      cancelBackSwipe()
      if (page.responses) page.pages.set(page.channelTab, { responses: page.responses, scroll: browseScroll().scrollTop })
      const direction = info.tabs.findIndex(tab => tab.key === key) > info.tabs.findIndex(tab => tab.key === page.channelTab) ? 1 : -1
      tabs.querySelector('[aria-current]')?.removeAttribute('aria-current')
      button.setAttribute('aria-current', 'page')
      const left = button.offsetLeft - (tabs.clientWidth - button.clientWidth) / 2
      tabs.scrollTo({ left, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
      delete page.tabScroll
      page.channelTab = key
      const saved = page.pages.get(key)
      page.responses = saved?.responses
      page.scroll = saved?.scroll || 0
      drawView(null, true)
      browseScroll().scrollTo({ top: page.scroll })
      slideIn(ui.list, direction)
      if (!page.responses) slideIn(ui.status, direction)
    })
    tabs.append(button)
  }
  header.replaceChildren(profile, tabs)
  const active = tabs.querySelector('[aria-current]')
  if (active) tabs.scrollLeft = page.tabScroll ?? active.offsetLeft - (tabs.clientWidth - active.clientWidth) / 2
}

function displayChannel(response, append) {
  const page = state.page
  if (!append && page.channel !== response.channel) {
    const previous = page.channel
    page.channel = response.channel
    // Keep focus and horizontal scroll when only the channel's content changes.
    if (previous.id !== page.channel.id || previous.name !== page.channel.name || previous.handle !== page.channel.handle ||
        previous.avatar !== page.channel.avatar || !previous.tabs || previous.tabs.length !== page.channel.tabs.length ||
        previous.tabs.some((tab, i) => tab.key !== page.channel.tabs[i].key || tab.title !== page.channel.tabs[i].title)) {
      delete page.tabs
      channelHeader(page)
    }
  }
  if (response.posts) {
    for (const post of response.posts) {
      const article = node('article', 'channel-post')
      article.append(node('span', 'item-subtitle', post.published), node('p', '', post.text))
      if (post.image) {
        const image = node('img')
        image.loading = 'lazy'
        image.decoding = 'async'
        image.alt = ''
        image.src = post.image
        article.append(image)
      }
      if (post.video) article.append(resultRow(forCurrentView(post.video)))
      ui.list.append(article)
    }
  } else {
    const items = response.items.map(forCurrentView)
    const videos = items.filter(item => item.kind !== 'playlist')
    positions.remember(videos)
    if (state.connected) loadAvatars(videos.filter(resumePosition))
    state.items.push(...videos)
    if (page.channelTab === 'home' && !append) {
      const groups = [
        ['Video', videos],
        ['Playlist', items.filter(item => item.kind === 'playlist')]
      ].filter(([, entries]) => entries.length)
      for (const [label, entries] of groups) {
        if (groups.length > 1) ui.list.append(node('h2', '', label))
        ui.list.append(...entries.map(feedTile))
      }
    } else ui.list.append(...items.map(feedTile))
  }
  if (!ui.list.childElementCount) status(ui.status, 'Nessun contenuto in questa sezione.')
}

function resultRow(item, { queued = false, removable = false, tile = false, suggested = false, song = false } = {}) {
  const row = node(queued ? 'li' : 'article', tile ? 'result tile' : 'result')
  const main = node('button', 'item-main')
  const home = suggested || (tile && (state.section === 'home' || state.section === 'search'))
  let size = home ? 'hqdefault' : 'mqdefault'
  if (!home && !queued && state.tab === 'music' && state.section !== 'channel') size = tile ? 'music' : 'music-small'
  const [poster, copy] = itemContent(item, true, size)
  if (song) {
    row.className = 'song'
    poster.prepend(glyph('music'))
    main.title = [item.title, item.author, item.reason].filter(Boolean).join(' · ')
  }
  main.append(poster)
  if (home) main.setAttribute('aria-label', 'Riproduci ' + item.title)
  else main.append(copy)
  const openActions = enableItemActions(main, () => item)
  tapFeedback(main)
  main.addEventListener('click', () => {
    if (queued) {
      queueDialog.close()
      rememberCurrent()
      start(item, { queued: item, expand: state.now ? state.expanded : !item.fromMusic, resume: true })
    } else if (suggested) {
      rememberCurrent()
      start(item, { expand: true, resume: true })
    } else {
      playItem(item)
    }
  })
  row.append(main)
  if (home) {
    const byline = node('div', 'tile-meta')
    const channel = channelLink(item)
    const title = copy.querySelector('.item-title')
    const author = copy.querySelector('.item-subtitle')
    const play = node('button', 'item-title', title.textContent)
    play.addEventListener('click', () => main.click())
    enableItemActions(play, () => item)
    title.replaceWith(play)
    const visit = node('button', 'item-subtitle', author.textContent)
    visit.addEventListener('click', () => channel.click())
    author.replaceWith(visit)
    enableItemActions(visit.closest('.item-meta') || visit, () => item)
    byline.append(channel, copy)
    row.append(byline)
  }
  if (queued) {
    row.dataset.order = item.order
    moveHandle(node, row, other => {
      const index = queue.items.findIndex(track => track.order === Number(other.dataset.order))
      if (index < 0 || !queue.items.includes(item)) return
      changeQueue('Ordine aggiornato', () => {
        queue.consume(item)
        queue.items.splice(index, 0, item)
      })
    })
    const promote = icon('first', 'Riproduci subito dopo', () => {
      changeQueue('Spostato in cima', () => queue.moveToFront(item))
      revealCurrent()
    })
    promote.classList.add('promote')
    row.append(promote)
    const remove = () => changeQueue('Rimosso dalla coda', () => queue.consume(item))
    swipeToRemove(row, remove)
    row.append(icon('close', 'Rimuovi dalla coda', remove))
  } else {
    const tools = tile ? node('div', 'tile-actions') : row
    if (tile) row.append(tools)
    if (canReadVideo(item)) {
      const brief = icon('sparkle', 'In breve', () => reading.openPreview(item, poster.querySelector('img')?.currentSrc))
      brief.classList.add('preview-brief')
      brief.setAttribute('aria-label', 'In breve · ' + item.title)
      brief.setAttribute('aria-haspopup', 'dialog')
      brief.setAttribute('aria-controls', 'brief-dialog')
      if (tile) tools.append(brief)
      else {
        const video = node('div', 'row-video')
        video.append(main, brief)
        row.append(video)
      }
    }
    const add = icon('add', 'Aggiungi alla coda')
    queuePress(add, next => addToQueue(item, next))
    tools.append(add)
    if (removable && item.entryId) moveHandle(node, row, other => reorderPlaylist(item, other.track))
    if (!tile && state.section === 'library') {
      const more = icon('more', 'Opzioni · ' + item.title, () => openActions(null, more))
      more.setAttribute('aria-haspopup', 'dialog')
      more.setAttribute('aria-controls', actions.id)
      row.append(more)
    }
    if (state.section === 'history' && item.canRemoveHistory) row.append(icon('close', 'Rimuovi dalla cronologia', () => removeView(item)))
    row.track = item
  }
  return row
}

const repeatLabels = { off: 'Ripetizione disattivata', all: 'Ripeti coda', one: 'Ripeti brano' }
const queueDialog = $('#queue-dialog')
const queuePanel = $('#queue-panel')
const queueFeedback = $('#queue-feedback')
const playbackOptions = $('#playback-options')
let undoTimer
let undoQueue = null

// An undo applies to the last local edit only, never across a track change.
function resetUndo() {
  undoQueue = null
  clearTimeout(undoTimer)
  queueFeedback.hidden = true
  if (queueFeedback.parentElement !== queueContent) queueContent.append(queueFeedback)
}

function changeQueue(message, edit) {
  if (state.expanded) watchOpen = true
  const previous = {
    items: [...queue.items], history: [...queue.history], playlist: queue.playlist, order: state.now?.item.order
  }
  edit()
  renderQueue()
  undoQueue = previous
  queueFeedback.querySelector('span').textContent = message
  // Emptying the queue hides the panel, but undo must still work.
  if (queuePanel.hidden && !queueDialog.open) {
    document.body.append(queueFeedback)
    undoTimer = setTimeout(resetUndo, 6000)
  }
  queueFeedback.hidden = false
}

$('#undo-queue').addEventListener('click', () => {
  if (!undoQueue) return
  queue.items = undoQueue.items
  queue.history = undoQueue.history
  queue.playlist = undoQueue.playlist
  setCurrentOrder(undoQueue.order)
  renderQueue()
})
const queueHeading = $('#queue-heading')
const queueFold = $('#queue-fold')
const queueContent = $('#queue-content')
const queueScroll = $('#queue-scroll')
let miniOpen = false, watchOpen = null

function revealCurrent() {
  const current = $('#queue-now')
  if (queueFold.inert && !queueDialog.open) return
  queueScroll.scrollTop = current.hidden ? 0 : current.offsetTop - 8
}

function syncQueuePanel(expanded = state.expanded) {
  const open = !!state.now && !queuePanel.hidden && (expanded ? watchOpen ?? true : miniOpen)
  queueHeading.setAttribute('aria-expanded', String(open))
  queueFold.inert = !open
}

function setQueueOpen(open) {
  if (state.expanded) watchOpen = open
  else miniOpen = open
  syncQueuePanel()
  if (open) revealCurrent()
  else resetUndo()
}

queueHeading.onclick = () => setQueueOpen(queueFold.inert)
queueDialog.addEventListener('close', () => {
  if (queueDialog.open) return
  resetUndo()
  if (queueContent.parentElement === queueDialog) queueFold.append(queueContent)
})
$('#queue-now').onclick = () => {
  if (queueDialog.open) queueDialog.close()
  if (state.expanded) $('.transport [data-toggle]').click()
  else expandPlayer(true)
}

function displayHistory() {
  const past = $('#queue-history')
  if (!state.now) return past.replaceChildren()
  // Keep the played rows stable while editing the upcoming list.
  if (past.childElementCount === queue.history.length &&
      queue.history.every((item, i) => past.children[i].track === item)) return
  past.replaceChildren(...queue.history.map((item, index) => {
    const row = node('button', 'item-main')
    row.track = item
    row.append(...itemContent(item))
    row.onclick = () => {
      const track = queue.rewind(queueEntry(state.now.item), index)
      if (!track) return notify('Libera spazio nella coda per tornare indietro.')
      start(track)
    }
    return row
  }))
}

function queuePositions() {
  return new Map([...ui.queue.children].map(row => [row.dataset.order, row.getBoundingClientRect().top]))
}

function renderQueue() {
  resetUndo()
  const { current, upcoming: items, entries } = queue.view(state.now)
  const rows = new Map([...ui.queue.children].map(row => [Number(row.dataset.order), row]))
  const changed = rows.size !== items.length || items.some((item, i) => rows.get(item.order) !== ui.queue.children[i])
  const before = changed && !reducedMotion.matches && queueContent.clientHeight ? queuePositions() : null
  if (changed) {
    ui.queue.replaceChildren(...items.map(item => rows.get(item.order) || resultRow(item, { queued: true })))
  }
  const empty = !entries.length
  const hidePanel = !!state.now && empty
  if (queuePanel.hidden !== hidePanel) {
    if (!hidePanel) controls.closeSettings()
    queuePanel.hidden = hidePanel
    if (hidePanel) $('#playback-settings').append(playbackOptions)
    else ui.clear.before(playbackOptions)
  }
  for (const button of $$('[data-queue]')) {
    button.hidden = hidePanel && !button.closest('#song-actions')
    if (items.length) button.dataset.count = items.length
    else delete button.dataset.count
    button.setAttribute('aria-description', items.length + ' in attesa')
  }
  $('#queue-playlist').hidden = !queue.playlist
  $('#queue-playlist').textContent = queue.playlist?.title || ''
  $('#queue-count').textContent = current ? (queue.history.length + 1) + ' / ' + entries.length : String(entries.length)
  $('#queue-now').hidden = !current
  $('#queue-save').hidden = empty
  displayHistory()
  syncQueuePanel()
  ui.queueEmpty.hidden = items.length > 0
  ui.clear.hidden = empty
  if (before) {
    const after = queuePositions()
    for (const row of ui.queue.children) {
      const key = row.dataset.order
      const distance = before.get(key) - after.get(key)
      if (!distance || after.get(key) > innerHeight || after.get(key) < -80) continue
      const shift = Math.max(-100, Math.min(100, distance))
      animate(row, [{ transform: 'translateY(' + shift + 'px)', opacity: .35 }, { transform: 'none', opacity: 1 }])
    }
  }
  renderNext()
  $$('[data-shuffle]').forEach(button => button.setAttribute('aria-pressed', String(queue.shuffle)))
  updateRepeat(queue.repeat)
  $$('[data-repeat]').forEach(button => {
    button.setAttribute('aria-pressed', String(queue.repeat !== 'off'))
    button.setAttribute('aria-label', repeatLabels[queue.repeat])
    button.title = repeatLabels[queue.repeat]
    button.replaceChildren(glyph(queue.repeat === 'one' ? 'one' : 'all'))
  })
  localStorage.setItem('openyt-queue', JSON.stringify(queue.items))
  localStorage.setItem('openyt-repeat', queue.repeat)
  localStorage.setItem('openyt-shuffle', queue.shuffle)
  prepareNext()
  handoff.changed(true)
}

const autoplayButton = $('#autoplay')
let autoplay = localStorage.getItem('openyt-autoplay') !== 'false'
autoplayButton.setAttribute('aria-checked', String(autoplay))
autoplayButton.addEventListener('click', () => {
  autoplay = !autoplay
  autoplayButton.setAttribute('aria-checked', String(autoplay))
  localStorage.setItem('openyt-autoplay', String(autoplay))
  renderNext()
  prepareNext()
  handoff.changed(true)
})

function canContinue(now) {
  return !now?.download && autoplay && state.now === now && now?.mediaStarted && !queue.items.length && queue.repeat === 'off'
}

function rankSuggestions(now) {
  const history = [...queue.history, ...recent]
  Object.assign(now, selectSuggestions(now.candidates, now.item, now.autoplaySeed, history))
  if (canContinue(now)) {
    renderNext()
    if (now.related && currentDuration() - activeMedia().currentTime <= 45) prepareNext()
  }
}

function refreshSuggestions(now) {
  rankSuggestions(now)
  if (state.expanded) {
    now.showingRelated = false
    showDetails(now.item.id)
  }
}

function suggestNext(now) {
  if (now.relatedRequest) return now.relatedRequest
  const path = '/videos/' + now.item.id + '/related' + (now.item.fromMusic ? '?source=music' : '')
  // Stay on the same station until the last track. A manual selection starts a new one.
  const source = now.station?.length ? Promise.resolve({ items: now.station }) : detailApi(path)
  now.relatedRequest = source.then(({ items }) => {
    now.candidates = items
      .filter(item => visibleItem(item) && item.id !== now.item.id && item.kind !== 'playlist')
      .map(item => ({ ...item, fromMusic: !!now.item.fromMusic }))
    rankSuggestions(now)
    return now.related
  }).catch(() => {
    now.relatedFailed = true
    return null
  })
  return now.relatedRequest
}

const countdown = nextCountdown($('#up-next'), () => advanceQueue(true), showNextPreview)
const nextImage = $('#up-next img')
nextImage.onerror = () => { nextImage.parentElement.hidden = true }

function showNextPreview(item) {
  $('#up-next strong').textContent = item.title || 'Prossimo video'
  $('#up-next .next-author').textContent = item.author || ''
  $('#up-next .duration').textContent = item.duration ? durationText(item.duration) : ''
  nextImage.parentElement.hidden = !item.id
  if (item.id) artwork(nextImage, item.id, 'hqdefault')
}

// Preview only. queue.next() records history and may rebuild a repeat cycle.
function nextVideo(now) {
  if (positions.isMusic(now.item) || queue.repeat === 'one') return
  const next = queue.items[0] || (canContinue(now) && now.related)
  if (next) return next
  if (queue.repeat === 'all' && queue.history.length) {
    return queue.shuffle ? { title: 'Ripeti coda in ordine casuale' } : queue.history[0]
  }
}

function renderNext() {
  const now = state.now
  const related = canContinue(now) && now.related
  if (countdown.active) countdown.update(nextVideo(now))
  ui.next.disabled = now?.download ? !downloads.neighbor(now.download, 1, queue.repeat === 'all')
    : !queue.items.some(item => item !== now?.queued) && queue.repeat !== 'all' && !related
  ui.queueEmpty.textContent = related ? 'Prossimo · ' + related.title
    : 'Usa il pulsante + sulle copertine per aggiungere video e brani.'
}

function prepareNext() {
  const now = state.now
  if (now?.download || !now?.mediaStarted || now.startup || queue.repeat === 'one') return
  let item = queue.items.find(item => item !== now.queued)
  if (!item && canContinue(now)) {
    if (!now.relatedRequest) suggestNext(now)
    if (currentDuration() - activeMedia().currentTime <= 45) item = now.related
  }
  if (!item || downloads.get(item.id)) return
  const mode = 'audio'
  const lang = preferredLanguage()
  const next = { queued: item, visual: startMode(positions.classified(item), state.mode, now.item) === 'video' }
  const profile = !nativeHls || directQueueAudio(isIOS, document.hidden, next) ? codecs.audio : ''
  const key = [mode, profile, lang, item.id].join(':')
  if (state.prepared?.key === key && Date.now() < state.prepared.until) return
  if (state.connected && !positions.isMusic(item)) loadAvatars([item], true)
  const prepared = state.prepared = { key, until: Date.now() + 180_000 }
  api('/media/prepare', { method: 'POST', body: { id: item.id, mode, lang, codecs: profile } })
    .catch(() => { prepared.until = Date.now() + 15_000 })
}

$$('[data-queue]').forEach(button => button.addEventListener('click', () => {
  if (!state.now || ui.player.classList.contains('music-bar')) {
    queueDialog.append(queueContent)
    queueDialog.showModal()
    revealCurrent()
    return
  }
  $('.watch-sheet[open]')?.close()
  const rail = $('#watch-rail')
  if (desktop.matches) reading.close()
  const cinema = ui.player.classList.contains('cinema')
  const bounds = queuePanel.getBoundingClientRect()
  const outside = cinema && (bounds.top < ui.player.getBoundingClientRect().top || bounds.bottom > innerHeight)
  const open = queueFold.inert || outside || (state.expanded && rail.scrollTop > 0)
  if (state.expanded) rail.scrollTop = 0
  setQueueOpen(open)
  if (cinema && open) queuePanel.scrollIntoView({ block: 'start' })
}))
$$('[data-shuffle]').forEach(button => button.addEventListener('click', () => {
  queue.setShuffle(!queue.shuffle)
  renderQueue()
  if (!$('#queue-dialog').open) notify(queue.shuffle ? 'Ordine casuale attivo' : 'Ordine originale')
}))
$$('[data-repeat]').forEach(button => button.addEventListener('click', () => {
  queue.repeat = { off: 'all', all: 'one', one: 'off' }[queue.repeat]
  renderQueue()
  if (!$('#queue-dialog').open) notify(repeatLabels[queue.repeat])
}))
function setCurrentOrder(order) {
  const now = state.now
  if (!now || now.item.order === order) return
  now.item = { ...now.item, order }
  if (now.mediaStarted || now.restored) rememberPlayer()
}

ui.clear.addEventListener('click', () => {
  changeQueue('Coda svuotata', () => {
    queue.clear()
    setCurrentOrder(undefined)
  })
})

async function showQueueNext(automatic = false) {
  const now = state.now
  if (!now?.item) return
  if (now.download) {
    if (automatic && queue.repeat === 'one') return restartTrack()
    const next = downloads.neighbor(now.download, 1, queue.repeat === 'all')
    if (next) playDownload(next, true)
    return
  }
  // Skip a pending stream only on an explicit Next, not when it fails.
  if (!automatic && now.queued) queue.consume(now.queued)
  if (canContinue(now) && !now.related) {
    // A preload may have failed minutes earlier on a different connection.
    if (now.relatedFailed) {
      now.relatedRequest = null
      now.relatedFailed = false
    }
    await suggestNext(now)
    if (!canContinue(now) || (automatic && !now.finished)) return
  }
  const preview = automatic && !ui.player.classList.contains('music-bar') && nextVideo(now)
  if (preview) {
    controls.closeSettings()
    return countdown.start(preview)
  }
  advanceQueue(automatic)
}

function advanceQueue(automatic) {
  const now = state.now
  const current = now.item
  const next = queue.next(queueEntry(current), automatic)
  if (!next && (queue.repeat === 'all' || (automatic && queue.repeat === 'one'))) return restartTrack()
  if (!next) {
    if (!canContinue(now)) return
    const item = now.related
    if (!item) {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'
      return
    }
    if (!automatic) recordMusic(now, true)
    rememberCurrent()
    const station = item.fromMusic ? now.suggestions.filter(track => track.id !== item.id) : null
    start(item, { autoplaySeed: now.autoplaySeed || now.item, station })
    return
  }
  if (next === current) return restartTrack()
  if (!automatic) recordMusic(now, true)
  start(next, { queued: next })
}

function restartTrack() {
  countdown.cancel()
  state.now.finished = false
  const media = activeMedia()
  media.currentTime = 0
  media.play().catch(() => status(ui.playerStatus, 'Tocca Play per continuare.'))
}

function previous() {
  if (!state.now) return
  if (state.now.download) {
    const prior = downloads.neighbor(state.now.download, -1, queue.repeat === 'all')
    return prior ? playDownload(prior, true) : restartTrack()
  }
  const current = queueEntry(state.now.item)
  const item = !current && recent.length ? recent.pop() : queue.previous(current)
  if (!item) return restartTrack()
  start(item)
}

ui.next.addEventListener('click', () => showQueueNext())
$('#previous').addEventListener('click', previous)

const installedAppleApp = navigator.standalone ||
  (matchMedia('(display-mode: standalone)').matches && (isIOS || /Mac/.test(navigator.platform)))
const safariDialog = $('#pip-dialog')
function offerSafari() {
  if ((!state.expanded && !desktop.matches) || !state.now?.visual || safariDialog.open) return
  controls.exitFullscreen()
  safariDialog.showModal()
}

function safariLink() {
  const now = state.now
  const time = Math.floor(now.initialPosition || ui.audio.currentTime || 0)
  return location.origin + '/#pip=' + now.item.id + '&t=' + time
}

$('#pip-open').addEventListener('click', () => {
  const link = safariLink()
  pausePlayback()
  safariDialog.close()
  location.href = 'x-safari-' + link
})
$('#pip-copy').addEventListener('click', async () => {
  const link = safariLink()
  try {
    await navigator.clipboard.writeText(link)
    safariDialog.close()
    notify('Link copiato. Incollalo in Safari.')
  } catch {
    $('#pip-link').value = link
    $('#pip-link').hidden = false
    $('#pip-link').select()
  }
})
safariDialog.addEventListener('close', () => { $('#pip-link').hidden = true })

const pip = pictureInPicture(ui.video, [$('#pip'), $('#mini-pip')], on => {
  if (on && !state.now?.visual) return pip.exit()
  if (on) {
    safariDialog.close()
    controls.exitFullscreen()
  }
  controls.updateOrientation()
  controls.reveal()
  updateVisual()
  updateBuffer()
}, message => {
  controls.exitFullscreen()
  notify(message)
}, { desktop, offerSafari: installedAppleApp ? offerSafari : null })
const controls = playerControls(ui.player, activeMedia, jumpTo, pip, desktop, phoneOrientation())
const updateRepeat = controls.setting($('#repeat-mode'), [
  ['off', 'No', 'Non ripetere'], ['all', 'Tutti', 'Ripeti tutti'], ['one', 'Uno', 'Ripeti uno']
], mode => {
  queue.repeat = mode
  renderQueue()
})
const updateSpeed = controls.setting($('#speed'), [
  [1, '1×', '1× · Normale'], [.5, '0,5×'], [.75, '0,75×'], [1.25, '1,25×'],
  [1.5, '1,5×'], [1.75, '1,75×'], [2, '2×']
], setSpeed)
$('#local-speed').onclick = event => {
  event.stopPropagation()
  if ($('#playback-settings').hidden) $('#player-settings').click()
  $('#speed').click()
}
for (const button of $$('.local-skip')) {
  button.onclick = () => controls.skip(Number(button.dataset.offset), true)
}
const quality = $('#quality')
const updateQuality = controls.setting(quality, [], selectQuality)
const preferredLanguage = playerLanguage($('#player-language'), lang => {
  const now = state.now
  if (!now || now.download || now.restored || now.lang === lang) return
  changeTextLanguage(now, lang)
  if (!state.expanded) loadMiniTitle(now)
})
const audioTrack = $('#audio-track')
const updateAudioTrack = controls.setting(audioTrack, [], selectAudioTrack)
const subtitles = $('#subtitles')
const resetSubtitles = playerSubtitles(subtitles, $('#subtitle-line'), ui.audio, api, notify)
subtitles.addEventListener('click', () => {
  controls.closeSettings()
  $('#player-settings').focus({ preventScroll: true })
})

function setAudioTracks(tracks = [], selected) {
  audioTrack.disabled = tracks.length < 2
  const options = tracks.map(({ id, label }) => [id, label.split(/,| \(/)[0], label])
  options.sort((a, b) => a[2].localeCompare(b[2], 'it'))
  updateAudioTrack(selected, options.length ? options : [['', 'Predefinita']])
}

function selectAudioTrack(selected) {
  const now = state.now
  if (!now || (now.audioTrack || now.defaultAudioTrack) === selected) return
  changeAudio(now, selected, languageTag(selected.split('.')[0]) || preferredLanguage())
}

function changeTextLanguage(now, lang) {
  now.lang = lang
  now.localizedTitle = null
  resetSubtitles(now.item.id, lang, true)
  if (state.expanded) loadDetails(now.item.id, lang)
}

// A minimized player has no watch page to supply the localized title.
async function loadMiniTitle(now) {
  if (now.item.fromMusic) return
  const { item, lang, ticket } = now
  try {
    const data = await detailApi('/videos/' + item.id + '?lang=' + lang)
    if (state.now === now && now.ticket === ticket) setLocalizedTitle(item.id, lang, data.title)
  } catch { /* Keep the stream title when details are unavailable. */ }
}

function changeAudio(now, selected, lang) {
  const media = ui.audio
  // Only replace the audible source. Keep the buffered picture, playback
  // speed, pause state and the original ticket for watch history.
  now.initialPosition ||= media.currentTime
  now.historyTicket ||= now.ticket
  now.ticket = randomTicket()
  now.audioTrack = selected
  now.directAudio = false
  if (selected) updateAudioTrack(selected)
  else setAudioTracks()
  if (now.lang !== lang) changeTextLanguage(now, lang)
  clearTimeout(now.mediaRetry)
  clearTimeout(now.alignTimer)
  clearTimeout(now.visualPause)
  now.mediaRetry = now.alignTimer = now.visualPause = null
  now.visualWaiting = null
  now.mediaAttempts = 0
  now.exhausted = false
  ui.video.pause()
  openPrimary(now, media)
}

function setSpeed(rate) {
  updateSpeed(rate)
  $('#local-speed').textContent = $('#speed strong').textContent
  for (const media of [ui.audio, ui.video]) {
    media.defaultPlaybackRate = rate
    media.playbackRate = rate
  }
}

function setQualities(heights, selected = 0) {
  const options = directQuality ? [[0, 'Auto'], ['direct', 'Massima']] : [[0, 'Auto']]
  quality.disabled = !directQuality && !heights.length && !selected
  updateQuality(selected, [...options, ...heights.map(h => [h, h + 'p'])])
}

async function loadVisualMetadata(now, ticket) {
  try {
    const { item, fps, storyboard } = await api('/media/metadata/' + ticket)
    if (state.now !== now || now.visualTicket !== ticket || !now.visual) return
    now.fps = fps
    setStoryboard(storyboard)
    if (!item.qualities?.length) return
    // A fallback representation may support fewer sizes than the original.
    const options = new Set([...now.qualities, ...item.qualities])
    now.qualities = [...options].sort((a, b) => b - a)
    setQualities(now.qualities, now.quality)
  } catch { /* Playback is independent of the optional quality list. */ }
}

function selectQuality(selected) {
  const now = state.now
  if (!now?.visual || now.quality === selected) return
  now.quality = selected
  updateQuality(selected)
  clearVisualTimers(now)
  now.visualPause = null
  now.visualRetry = null
  now.visualAttempts = 0
  releaseAudio(now)
  if (!ui.audio.error && !now.mediaRetry) {
    ui.retry.hidden = true
    status(ui.playerStatus)
  }
  loadVisual(now, !ui.audio.paused)
}

function renderMode(item = state.now?.item) {
  $('.watch-sheet[open]')?.close()
  ui.player.classList.toggle('music-track', !!item && positions.isMusic(item))
  controls.setMode(state.mode)
}

function updateDownloadMode() {
  const now = state.now
  const remote = now?.download && !now.file.visual
  const button = $('#player-mode [data-mode=video]')
  button.lastChild.textContent = remote ? 'Video online' : 'Video'
  button.setAttribute('aria-label', remote ? 'Passa al video online' : 'Passa al video')
  ui.player.classList.toggle('video-available', !!now?.download && (!remote || navigator.onLine))
  ui.player.classList.toggle('online-video', onlinePicture(now))
}

function returnToDownload() {
  switchMode('audio')
  notify('Video non disponibile. Audio offline.')
}

function videoConnectionChanged() {
  if (!state.now?.download) return
  if (!navigator.onLine && onlinePicture(state.now)) return returnToDownload()
  updateDownloadMode()
}
window.addEventListener('online', videoConnectionChanged)
window.addEventListener('offline', videoConnectionChanged)
window.addEventListener('pageshow', videoConnectionChanged)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) videoConnectionChanged()
})

const codecs = supportedCodecs(ui.video, ui.audio)
const nativeHls = preferNativeHls(ui.video, isIOS)
// Keep higher direct resolutions available on Mac without switching audio.
const directQuality = !nativeHls || (!isIOS && !!codecs.visual)
const retryDelays = [400, 1200, 3000]

function clearPlaybackTimers(now) {
  countdown.cancel()
  now?.finishStartup?.()
  clearTimeout(now?.alignTimer)
  now?.recovery?.cancel()
  clearInterval(now?.watchdog)
  clearVisualTimers(now)
  clearTimeout(now?.mediaRetry)
}

function clearVisualTimers(now) {
  now?.cancelFrame?.()
  clearTimeout(now?.visualPause)
  clearTimeout(now?.visualRetry)
}

// The system window stays visible even in another app or with the deck closed.
function pictureVisible() {
  return (!!state.now && !document.hidden) || pip.active()
}

function unloadVisual() {
  pip.exit()
  releaseAudio(state.now)
  ui.video.pause()
  if (!ui.video.hasAttribute('src')) return
  ui.video.removeAttribute('src')
  ui.video.load()
}

function loadVisual(now, rejoining = false) {
  if (state.now !== now || !now.visual || !pictureVisible()) return
  now.cancelFrame?.()
  now.cancelFrame = null
  now.visualPlaying = false
  now.visualFailed = false
  now.visualStarted = null
  now.rejoining = rejoining
  now.visualSeek = null
  now.visualWaiting = null
  ui.video.muted = true
  ui.video.preload = now.wantsPlayback ? 'auto' : 'metadata'
  const { mode, profile, height } = pictureSource(now.visualAttempts, now.quality,
    isIOS && nativeHls, isIOS || !desktop.matches, navigator.connection)
  now.visualMode = mode
  now.fps = now.measuredFps = null
  now.visualTicket = randomTicket()
  ui.video.src = now.file?.visual ? '/offline/' + now.file.key + '/visual' : sourcePath(now.visualTicket, now.item.id, mode, nativeHls, profile, codecs.visual, height, '', now.lang)
  if (now.alignTimer) {
    // The first representation failed while the audio clock was held.
    waitForPicture(now)
    playPicture(now)
  } else if (isIOS && !now.mediaStarted && now.wantsPlayback && !now.mediaRetry) {
    // WebKit can ignore preload. Open both tracks in the original gesture.
    playPicture(now)
  } else syncVideo(true)
}

function recoverVisual(now) {
  if (onlinePicture(now) && (!navigator.onLine || !now.wantsPlayback || !ui.video.error ||
      now.visualAttempts >= retryDelays.length)) return returnToDownload()
  // Keep the initial hold across retries. Once playback is established,
  // keep listening during recovery, including after a quality change.
  if (now.visualStarted || ui.audio.error || !pictureVisible()) releaseAudio(now)
  else clearTimeout(now.alignTimer)
  clearTimeout(now.visualPause)
  now.visualPause = null
  now.visualStarted = null
  now.visualWaiting = null
  now.visualFailed = true
  updateScreen()
  if (now.visualRetry || !now.wantsPlayback || !pictureVisible() || ui.audio.error || ui.audio.ended) return
  reportPlayback(now, ui.video, ui.video.error ? 'error' : 'stall')
  if (now.visualAttempts >= retryDelays.length) {
    // Never leave a visible player running indefinitely with only sound.
    pausePlayback()
    status(ui.playerStatus, desktop.matches ? 'Video non disponibile. Riprova.' : 'Video non disponibile. Riprova o passa ad Audio.', true)
    ui.retry.hidden = false
    return
  }
  status(ui.playerStatus, 'Riconnessione video…')
  now.visualRetry = setTimeout(() => {
    now.visualRetry = null
    if (state.now !== now || !now.visual || !now.wantsPlayback || !pictureVisible() || ui.audio.error || ui.audio.ended) return
    now.visualAttempts++
    loadVisual(now)
  }, isIOS && nativeHls ? 150 : retryDelays[now.visualAttempts])
}

function switchMode(requested, manual = false) {
  const now = state.now
  const mode = now?.download && !now.download.visual
    ? downloadMode(requested, now, state.expanded, navigator.onLine, manual)
    : playbackMode(requested, desktop.matches, now?.item, state.expanded)
  if (!now || state.mode === mode) return
  const media = activeMedia()
  if (media.error) {
    start(now.item, { download: now.download, mode, keepPosition: now.initialPosition || media.currentTime, queued: now.queued, paused: !now.wantsPlayback, explicitMode: true })
    return
  }
  state.mode = mode
  clearVisualTimers(now)
  now.visualPause = null
  now.visualRetry = null
  now.visualAttempts = 0
  now.visual = mode === 'video'
  now.visualFailed = false
  if (now.download && !now.file.visual) {
    if (now.visual) setQualities(now.qualities, now.quality)
    else {
      quality.disabled = true
      updateQuality(0, [[0, 'Solo audio']])
    }
    updateDownloadMode()
  }
  ui.audioPanel.hidden = now.visual
  ui.video.hidden = !now.visual
  ui.retry.hidden = true
  status(ui.playerStatus)
  if (now.visual) {
    if (!now.restored) loadVisual(now, (onlinePicture(now) || positions.isMusic(now.item)) && !media.paused)
  } else {
    unloadVisual()
  }
  renderMode()
  if (!state.expanded) floating.show(true)
  updateScreen()
  updateNow(now.item, now.ticket)
  if (isIOS) prepareNext()
  handoff.changed(true)
}

$$('#player-mode [data-mode]').forEach(button => button.addEventListener('click', () => {
  if (state.now) state.now.explicitMode = true
  switchMode(button.dataset.mode, true)
}))

const floating = floatingPlayer(ui.player, animate)

let dismissal
function expandPlayer(expanded, from, navigate = true) {
  // The next track can start between touchend and the end of the animation.
  // Refresh its content without reopening the sheet or resetting the drag.
  if (expanded && state.expanded && (dismissal || drag)) {
    if (!document.hidden) showDetails(state.now.item.id)
    syncVideo(true)
    return
  }
  if (!expanded) {
    $('.watch-sheet[open]')?.close()
    resetScrub()
  }
  dismissal?.cancel()
  dismissal = null
  drag = null
  resetPlayerDrag()
  if (expanded && state.now?.restored) return activatePlayer(true)
  const wasExpanded = state.expanded
  if (navigate && wasExpanded && !expanded) rememberWatch(navigation.current)
  state.expanded = expanded
  if (state.now && positions.isMusic(state.now.item)) switchMode(state.mode)
  if (!expanded && state.section === 'downloads') downloads.render()
  if (navigate && wasExpanded !== expanded) {
    if (expanded) {
      navigation.push(currentView())
      showNavigation()
    } else if (navigation.current.expanded) navigation.back()
  }
  if (!expanded) ui.app.classList.remove('watch-nav')
  ui.player.hidden = !state.now
  ui.app.classList.toggle('has-mini', !!state.now && !expanded)
  syncQueuePanel()
  floating.show(!!state.now && !expanded, from)
  if (wasExpanded !== expanded) revealCurrent()
  updateBuffer()
  updateScreen()
  desktopShell()
  controls.reset()
  document.body.classList.toggle('expanded', expanded)
  if (expanded) {
    if (!document.hidden) showDetails(state.now.item.id)
    $('#toast').hidden = true
    ui.player.scrollTop = 0
    $('#watch-rail').scrollTop = 0
    $(desktop.matches ? '#surface' : '#minimize').focus({ preventScroll: true })
  }
  if (!pip.active()) updateVisual()
  // The compact audio bar has no room for an already open end screen.
  if (ui.player.classList.contains('music-bar')) countdown.play()
}

ui.nowAuthor.addEventListener('click', () => $('#watch-channel button').click())
$('#mini-surface').addEventListener('click', () => expandPlayer(true))
$('#song-info').addEventListener('click', () => expandPlayer(true))
$('#minimize').addEventListener('click', () => {
  if (dismissal) return
  if (reducedMotion.matches || ui.player.classList.contains('theater')) return expandPlayer(false)
  finishPlayerEntry()
  if (canFoldVideo()) return expandPlayer(false, $('#stage').getBoundingClientRect())
  settlePlayer(0, true)
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('#brief-dialog').open) return
  const menu = $('dialog.contextual[open]')
  if (menu) {
    event.preventDefault()
    return menu.close()
  }
  if (event.target.closest('#reading') && !$('#reading-content').hidden) return reading.close()
  if (controls.closeSettings()) return
  if (!$('#suggestions').hidden) return closeSuggestions()
  if (ui.app.classList.contains('watch-nav') && !$('dialog:modal')) {
    ui.app.classList.remove('watch-nav')
    return desktopShell()
  }
  const sheet = $('dialog.docked[open]')
  if (sheet && !$('dialog:modal')) return sheet.close()
  if ($('dialog[open]')) return
  if (state.expanded && controls.exitFullscreen()) return
  if (ui.player.classList.contains('cinema')) return controls.setCinema(false, true)
  if (state.expanded) return expandPlayer(false)
  if (!state.now || event.repeat || event.defaultPrevented || event.isComposing) return
  if (miniOpen && !queuePanel.hidden) return setQueueOpen(false)
  if (event.target.closest('input:not([type=range]), textarea, select, [contenteditable=true]')) return
  dismissMiniPlayer()
})

// Pulling the media or title dismisses the player. In the recommendations
// let a downward scroll return to the top first.
let drag = null
ui.player.addEventListener('touchstart', event => {
  if (drag) finishDrag(false)
  // A new pull may start before the previous one has sprung back.
  if (dismissal && ui.player.classList.contains('returning') && event.touches.length === 1) {
    dismissal.cancel()
    dismissal = null
    resetPlayerDrag()
  }
  if (!state.expanded || dismissal || event.touches.length !== 1 || $('dialog:modal') ||
      event.target.closest('#queue-panel, #reading, #description-panel, input, textarea, select, #playback-settings, [contenteditable=true]') ||
      (ui.player.scrollTop > 1 && !event.target.closest('#stage, .player-details'))) return
  const touch = uiPoint(event.touches[0])
  drag = { x: touch.clientX, y: touch.clientY, distance: 0, peak: 0, time: event.timeStamp, reduced: reducedMotion.matches }
}, { passive: true, capture: true })

function finishPlayerEntry() {
  for (const motion of ui.player.getAnimations()) {
    if (motion.animationName === 'player-in') motion.finish()
  }
}

function resetPlayerDrag() {
  const wasPulling = ui.player.classList.contains('pulling')
  floating.resetPull()
  if (wasPulling) updateTimeline()
  ui.player.style.removeProperty('transform')
  ui.player.style.removeProperty('border-radius')
}

function playerTranslation(offset) {
  return ui.player.classList.contains('rotated') ? 'translateX(-' + offset + ')' : 'translateY(' + offset + ')'
}

function playerFrame(distance) {
  const progress = Math.min(1, distance / 210)
  return {
    transform: playerTranslation(distance + 'px') + ' scale(' + (1 - progress * .07) + ')',
    borderRadius: progress * 26 + 'px'
  }
}

function finishDrag(dismiss, time) {
  if (!drag) return
  const { distance, folding, reduced, peak } = drag
  const close = dismiss && (folding ? shouldFoldVideo(distance, time - drag.time, peak) : distance >= 52)
  drag = null
  if (close && folding) {
    // Always land as a compact card so an open list cannot push the picture
    // back up. Keep the queue itself and the watch page's fold state intact.
    miniOpen = false
    return expandPlayer(false, floating.pullTarget())
  }
  if (reduced || reducedMotion.matches) return close ? expandPlayer(false) : resetPlayerDrag()
  if (!distance) return resetPlayerDrag()
  settlePlayer(distance, close, folding)
}

function canFoldVideo() {
  return !desktop.matches && !ui.player.classList.contains('theater') && state.now?.visual
}

function settlePlayer(distance, close, folding = false) {
  // Finish from the exact drag offset. Reset the video layer only once hidden.
  const motion = folding ? floating.returnPull() : ui.player.animate([
    playerFrame(distance),
    close ? { transform: playerTranslation('100%') + ' scale(.88)', borderRadius: '28px' } : playerFrame(0)
  ], { duration: close ? 210 : 260, easing: close ? 'cubic-bezier(.36,0,.8,.55)' : 'cubic-bezier(.2,.82,.32,1.08)', fill: 'forwards' })
  dismissal = motion
  motion.onfinish = () => {
    if (dismissal !== motion) return
    if (close) expandPlayer(false)
    else {
      resetPlayerDrag()
      motion.cancel()
      dismissal = null
    }
  }
}

function movePlayerDrag(event, point) {
  const touch = uiPoint(point)
  const rotated = ui.player.classList.contains('rotated')
  const dy = rotated ? drag.x - touch.clientX : touch.clientY - drag.y
  const dx = rotated ? touch.clientY - drag.y : touch.clientX - drag.x
  if (dy < -6 || (!drag.folding && Math.abs(dx) > Math.max(12, dy))) return finishDrag(false)
  if (!drag.peak) {
    if (!event.cancelable) return finishDrag(false)
    // Reserve the first downward movement before the browser starts scrolling.
    // Keep a little more room for taps before moving the picture itself.
    if (dy < 14) {
      if (event.type === 'touchmove' && dy >= 5 && dy > Math.abs(dx) && canFoldVideo()) event.preventDefault()
      return
    }
    finishPlayerEntry()
    drag.folding = canFoldVideo()
  }
  if (event.cancelable) event.preventDefault()
  drag.distance = Math.max(0, dy)
  drag.peak = Math.max(drag.peak, drag.distance)
  if (drag.reduced || reducedMotion.matches) return
  if (drag.folding) floating.pull(drag.distance, dx)
  else Object.assign(ui.player.style, playerFrame(drag.distance))
}

ui.player.addEventListener('touchmove', event => {
  if (!drag) return
  if (event.touches.length !== 1) return finishDrag(false)
  movePlayerDrag(event, event.touches[0])
}, { passive: false, capture: true })
ui.player.addEventListener('touchend', event => {
  if (!drag) return
  // A quick swipe can end between two touchmove events.
  movePlayerDrag(event, event.changedTouches[0])
  finishDrag(true, event.timeStamp)
}, { passive: false, capture: true })
ui.player.addEventListener('touchcancel', () => finishDrag(false), true)
function dismissMiniPlayer() {
  queue.clear()
  closePlayer(floating.exit())
  localStorage.removeItem(positions.playerKey)
}
for (const stop of $$('#stop, #song-stop')) stop.addEventListener('click', dismissMiniPlayer)
function closePlayer(exit) {
  handoff.clear()
  stopPlayer(exit)
}
function stopPlayer(exit) {
  safariDialog.close()
  quickRequest?.abort()
  savePosition()
  clearPlaybackTimers(state.now)
  resetSubtitles()
  state.now = null
  recent.length = 0
  watchOpen = null
  miniOpen = false
  pip.exit()
  showDetails(null)
  ui.video.pause()
  ui.audio.pause()
  ui.audio.removeAttribute('src')
  ui.audio.load()
  if (navigator.mediaSession) {
    navigator.mediaSession.playbackState = 'none'
    navigator.mediaSession.metadata = null
    clearPublishedPosition()
  }
  // Keep the last frame and the queue together until the card fades out.
  // Starting another track cancels the dismissal in expandPlayer.
  function finish() {
    ui.video.removeAttribute('src')
    ui.video.load()
    expandPlayer(false)
    renderQueue()
  }
  if (!exit) return finish()
  ui.player.inert = true
  dismissal = exit
  const settle = () => {
    if (dismissal === exit) finish()
  }
  exit.finished.then(settle, settle)
}

function renderPlayback(resumed = false) {
  updateScreen()
  if (resumed) controls.resumed()
  else controls.reveal()
  const playing = (state.now?.alignTimer || !ui.audio.paused) && !ui.audio.ended
  $('#resume-reload').hidden = !state.now?.blocked || playing
  ui.app.classList.toggle('playing', playing)
  $$('[data-toggle]').forEach(button => {
    if (button.querySelector(playing ? '.pause' : '.play')) return
    button.setAttribute('aria-label', playing ? 'Pausa' : 'Riproduci')
    button.querySelector('.play, .pause').replaceWith(glyph(playing ? 'pause' : 'play'))
  })
}

// A restored mini-player has no stream or playback ticket until the user acts.
function activatePlayer(openPaused = false) {
  const now = state.now
  start(now.item, { download: now.download, keepPosition: now.initialPosition, paused: openPaused, expand: openPaused })
}

function pausePlayback() {
  const now = state.now
  if (!now) return
  now.finishStartup?.()
  // The lock screen can send pause when the element is already suspended.
  now.wantsPlayback = false
  now.audioWaiting = null
  now.resumeOnReconnect = false
  updateBuffer()
  now.playingWhenHidden = false
  now.recovery?.cancel()
  if (now.alignTimer) {
    releaseAudio(now)
    ui.video.pause()
    renderPlayback()
    savePosition()
    handoff.changed()
  }
  activeMedia().pause()
  if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'
}

function resumePlayback() {
  if (!state.now) return
  state.now.recovery?.reset()
  if (state.now.restored) return activatePlayer()
  if (state.now.exhausted || activeMedia().error) return ui.retry.click()
  state.now.autoResumed = false
  state.now.resuming = true
  if (state.now.finished) jumpTo(0)
  activeMedia().play().catch(() => expandPlayer(true))
  controls.completeFullscreen()
}

$('#resume-reload').addEventListener('click', resumePlayback)

$$('[data-toggle]').forEach(button => button.addEventListener('click', () => {
  const media = activeMedia()
  if (media.paused && !state.now?.alignTimer) resumePlayback()
  else pausePlayback()
}))

const seek = $('#seek')
const miniProgress = $('#mini-progress')
let scrubbing = false
const chapters = chapterBar(seek, $('#chapters'), controls, jumpTo, durationText)
const setStoryboard = seekPreview(seek, $('#seek-hint'), ui.video, durationText, chapters)
sampleFrameRate(ui.video, fps => {
  if (state.now?.visual) state.now.measuredFps = fps
})

function stepFrame(direction) {
  const { video, audio } = ui
  const now = state.now
  if (!now?.visual || scrubbing || !video.readyState || !Number.isFinite(audio.duration)) return
  const duration = Math.min(video.duration, currentDuration())
  if (!Number.isFinite(duration) || duration <= 0) return
  pausePlayback()
  video.pause()
  jumpTo(frameTime(video.currentTime, direction, now.fps || now.measuredFps, duration))
}

function jumpTo(seconds) {
  const media = activeMedia()
  const now = state.now
  const duration = currentDuration()
  if (!now || !Number.isFinite(seconds) || !Number.isFinite(duration) || !duration) return false
  const time = Math.max(0, Math.min(duration, seconds))
  countdown.cancel()
  now.finished = false
  now.initialPosition = 0
  now.clock.reset(time, performance.now())
  now.visualWaiting = null
  media.currentTime = time
  // Start loading the new video range immediately, even during buffering.
  if (now.visual && pictureVisible() && ui.video.readyState) {
    now.rejoining = false
    now.visualSeek = time
    ui.video.currentTime = time
    if (now.alignTimer) waitForPicture(now)
  }
  controls.reveal()
  updateTimeline()
  return true
}

function currentDuration(fallback = NaN) {
  const now = state.now
  if (!Number.isFinite(ui.audio.duration)) return fallback
  return checkedDuration(ui.audio.duration, now?.item.duration, now?.visual && !now.visualFailed ? ui.video.duration : undefined)
}

function updateTimeline() {
  const media = activeMedia()
  const duration = currentDuration(state.now?.item.duration)
  const position = state.now?.finished ? duration : state.now?.initialPosition || media.currentTime || 0
  const time = scrubbing ? chapters.value() : position
  seek.disabled = !Number.isFinite(media.duration) || !media.duration
  seek.max = duration || 1
  if (!scrubbing) seek.value = time
  const progress = duration ? Math.min(1, time / duration) : 0
  updateBuffer()
  miniProgress.firstElementChild.style.transform = 'translateX(' + (progress - 1) * 100 + '%)'
  miniProgress.setAttribute('aria-valuenow', Math.round(progress * 100))
  seek.parentElement.style.setProperty('--played', progress * 100 + '%')
  const chapter = chapters.update(time, duration)
  const total = durationText(Math.round(duration))
  const elapsed = time >= duration ? total : durationText(time)
  if ($('#elapsed').textContent !== elapsed) $('#elapsed').textContent = elapsed
  if ($('#duration').textContent !== total) $('#duration').textContent = total
  seek.setAttribute('aria-valuetext', elapsed + ' / ' + total + (chapter ? ' · ' + chapter.title : ''))
}
seek.addEventListener('input', () => {
  countdown.cancel()
  scrubbing = true
  updateTimeline()
})
seek.addEventListener('change', () => {
  scrubbing = false
  chapters.commit()
})
function resetScrub() {
  if (!scrubbing) return
  scrubbing = false
  updateTimeline()
}
seek.addEventListener('pointercancel', resetScrub)
// A slider returned to its original position may not dispatch change.
seek.addEventListener('pointerup', () => requestAnimationFrame(resetScrub))

// Audio owns playback on every device. The picture can be discarded at
// any time without restarting the song or changing its position.
function activeMedia() {
  return ui.audio
}

function randomTicket() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), number => number.toString(16).padStart(2, '0')).join('')
}

function updateNow(item, ticket) {
  if (state.now?.ticket !== ticket) return
  const previous = state.now.item
  state.now.item = { ...item, order: previous.order, fromMusic: previous.fromMusic,
    isMusic: previous.isMusic || item.isMusic }
  // A direct link can return suggestions before the player's title and channel.
  if (state.now.candidates?.length && (item.title !== previous.title || item.author !== previous.author)) {
    refreshSuggestions(state.now)
  }
  if (state.now.mediaStarted) rememberPlayer()
  const nowButton = $('#queue-now')
  const bars = node('span', 'now-bars')
  bars.setAttribute('aria-hidden', 'true')
  bars.append(node('i'), node('i'), node('i'))
  if (state.now.download) nowButton.replaceChildren()
  else nowButton.replaceChildren(bars, ...itemContent(state.now.item))
  $('#mini-title').textContent = item.title || 'Video YouTube'
  ui.nowTitle.textContent = item.title || 'Video YouTube'
  ui.nowAuthor.textContent = item.author || 'YouTube'
  if (!state.now.visual) {
    const label = state.now.item.fromMusic ? songLabel(item) : item
    $('#song-info strong').textContent = label.title || ui.nowTitle.textContent
    $('#song-info span').textContent = label.author || ui.nowAuthor.textContent
    if (state.now.download) {
      $('#local-info h2').textContent = $('#song-info strong').textContent
      $('#local-info p').textContent = $('#song-info span').textContent
    }
    $('#song-info').setAttribute('aria-label', 'Apri ' + ui.nowTitle.textContent + ' · ' + ui.nowAuthor.textContent)
  }
  const channel = $('#watch-channel')
  if (!state.now.download && (channel.firstChild?.dataset.id !== item.id || channel.dataset.author !== ui.nowAuthor.textContent)) {
    channel.dataset.author = ui.nowAuthor.textContent
    channel.replaceChildren(channelLink(item))
    const follow = $('#watch-follow')
    follow.replaceChildren()
    const showChannel = () => {
      if (state.now?.item.id !== item.id) return
      if (channelByVideo.has(item.id)) follows.mount(follow, channelByVideo.get(item.id))
      else loadAvatars([item])
    }
    if (state.now.startup) state.now.startup.then(showChannel)
    else showChannel()
  }
  ui.nowAuthor.disabled = !!state.now.download
  if (!state.now.restored) publishMetadata(item)
}

function publishPlayback(now, media) {
  const session = navigator.mediaSession
  if (!session || now.audioWaiting || !now.wantsPlayback || media.readyState < 3) return
  publishMetadata(now.item)
  session.playbackState = 'playing'
  publishPosition(media)
  // WebKit can create the remote command listener only once playback starts.
  registerTransport()
  now.refreshTransport = isIOS
}

function clearPublishedPosition() {
  try { navigator.mediaSession?.setPositionState?.() } catch { /* Optional browser control. */ }
}

function publishPosition(media) {
  const session = navigator.mediaSession
  const duration = currentDuration()
  if (!session?.setPositionState || !Number.isFinite(duration) || duration <= 0) return
  try {
    session.setPositionState({
      duration, position: Math.min(duration, Math.max(0, media.currentTime)),
      playbackRate: media.playbackRate || 1
    })
  } catch { /* Optional for browsers that only expose the transport controls. */ }
}

function publishMetadata(item) {
  if ('mediaSession' in navigator && 'MediaMetadata' in window) {
    const download = state.now?.file
    const artwork = download ? [] : [{ src: 'https://i.ytimg.com/vi/' + item.id + '/hqdefault.jpg', sizes: '480x360', type: 'image/jpeg' }]
    if (download?.cover) artwork.push({ src: coverPath(download) })
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.title || 'Video YouTube',
      artist: item.author || '',
      artwork
    })
  }
}

function rememberPlayer() {
  if (state.now?.progressKey === positions.key) positions.rememberPlayer(state.now.item, state.mode, state.now.download)
}

function start(item, { download, keepPosition = 0, queued = null, mode = state.mode, expand = state.expanded, paused = false, restored = false, resume = false, autoplaySeed, station, explicitMode = false } = {}) {
  // A file can also supply the media for an online Home or queue item.
  // Only an explicit local session replaces the online controls and queue.
  // An audio playlist may reference a video already saved separately.
  const file = downloads.get(item.id) || download
  if (state.offline || !navigator.onLine) {
    if (!file) return notify('Contenuto non scaricato.')
    download ??= file
  }
  quickRequest?.abort()
  if (queueEntry(item)) recent.length = 0
  if (resume) keepPosition = file ? downloads.resume(item) : resumePosition(item)
  savePosition()
  item = positions.classified(item)
  if (!explicitMode) mode = startMode(item, mode, state.now?.item)
  state.mode = download && !download.visual ? 'audio' : playbackMode(mode, desktop.matches, item, expand)
  ui.player.classList.toggle('local-player', !!download)
  ui.player.classList.toggle('local-single', !!download && !download.group)
  ui.player.classList.toggle('local-audio', !!download && !download.visual)
  scrubbing = false
  setSpeed(1)
  setQualities([])
  setAudioTracks()
  const lang = preferredLanguage()
  resetSubtitles(download ? null : item.id, lang)
  if (download || file?.visual) {
    quality.disabled = true
    updateQuality(file.height, [[file.height, file.height ? file.height + 'p' : 'Solo audio']])
  }
  renderMode(item)
  const ticket = restored ? null : randomTicket()
  const media = activeMedia()
  const visual = state.mode === 'video'
  clearPlaybackTimers(state.now)
  if (state.now?.item.id !== item.id) {
    if (state.now) {
      clearPublishedPosition()
      const details = expand ? $('.player-details') : $('#mini-title')
      animate(details, [{ opacity: .1, transform: 'translateY(7px)' }, { opacity: 1, transform: 'none' }])
    }
    showDetails(null)
    status(ui.historyStatus)
  }
  if (download || state.now?.download || state.now?.item.id !== item.id || !keepPosition) state.playableSeconds = 0
  state.now = {
    item, download, file, explicitMode, ticket, lang, progressKey: positions.key,
    station: item === state.now?.item ? state.now.station : station,
    autoplaySeed: item === state.now?.item ? state.now.autoplaySeed : autoplaySeed,
    previousTime: keepPosition, initialPosition: keepPosition, queued, restored, resume,
    visual, quality: 0, qualities: [], visualSeek: null,
    visualAttempts: 0, mediaAttempts: 0, wantsPlayback: !paused, clock: new PlaybackClock()
  }
  updateDownloadMode()
  // Replace the source directly to keep the system window open across tracks.
  if (visual && pip.active()) loadVisual(state.now)
  else unloadVisual()
  ui.video.hidden = state.mode !== 'video'
  ui.video.muted = visual
  ui.audioPanel.hidden = state.mode !== 'audio'
  ui.retry.hidden = true
  status(ui.playerStatus, restored ? '' : 'Apertura dello stream…')
  if (!restored) {
    const now = state.now
    now.directAudio = directQueueAudio(isIOS, document.hidden, now)
    ui.video.removeAttribute('poster')
    if (visual && !paused && pictureVisible()) {
      prioritizePlayback(now, media, ui.video)
      now.startup.then(() => {
        if (state.now === now) prepareNext()
      })
    }
    if (isIOS) {
      now.recovery = new AudioRecovery(media, audioSession, () => {
        if (state.now !== now || !now.wantsPlayback || media.error || media.ended) return
        now.wantsPlayback = false
        reportPlayback(now, media, 'denied')
        status(ui.playerStatus, 'Tocca Play per continuare.')
        if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'
        renderPlayback()
      })
    }
    openPrimary(now, media)
    if (visual && !pip.active()) loadVisual(now)
    now.watchdog = setInterval(() => checkPlayback(now, media), 1000)
  }
  if (download || file?.cover) {
    offlineArtwork(file)
  } else {
    musicArtwork(ui.cover, item)
    artwork($('#glow'), item.id)
  }
  // A restored, inactive mini-player has no stream to show yet.
  if (restored) {
    if ($('#glow').hasAttribute('src')) ui.video.poster = $('#glow').src
    else ui.video.removeAttribute('poster')
  }
  if (!download && !restored && state.connected && !positions.isMusic(item)) loadAvatars([item], true)
  updateNow(item, ticket)
  if (queueDialog.open) queueDialog.close()
  if (queueContent.parentElement !== queueFold) queueFold.append(queueContent)
  expandPlayer(expand)
  renderQueue()
  revealCurrent()
  renderPlayback()
  updateTimeline()
}
ui.retry.addEventListener('click', () => {
  const now = state.now
  if (!now) return
  if (now.visual && now.visualFailed && now.wantsPlayback && !ui.audio.error && !now.exhausted) {
    ui.retry.hidden = true
    now.visualAttempts = 0
    status(ui.playerStatus)
    loadVisual(now)
    return
  }
  start(now.item, { download: now.download, keepPosition: now.initialPosition || activeMedia().currentTime || now.previousTime, queued: now.queued, explicitMode: now.explicitMode })
})

// A temporary change of view must not discard the current stream or ticket.
function updateVisual() {
  const now = state.now
  if (!now?.visual) return
  if (!pictureVisible()) {
    suspendPicture(now, ui.video)
    releaseAudio(now)
    return
  }
  if (now.restored || now.visualRetry || now.exhausted) return
  if (!ui.video.hasAttribute('src')) return loadVisual(now)
  resumePicture(now, ui.video, ui.audio)
  syncVideo(true)
}

// Keep the initial audio play inside the user gesture. If the picture is
// slower, hold that clock before it runs ahead and forces an extra seek.
function alignAudio(now) {
  if (!pictureVisible() || !shouldWaitForPicture(now, ui.video, ui.audio)) return
  waitForPicture(now)
  ui.audio.pause()
  handoff.changed()
}

function waitForPicture(now) {
  clearTimeout(now.alignTimer)
  now.alignTimer = setTimeout(() => {
    if (state.now !== now) return
    if (now.visualStarted && pictureReady(ui.video) && !ui.video.paused) releaseAudio(now)
    else recoverVisual(now)
  }, now.visualStarted ? 7500 : 4000)
}

function releaseAudio(now) {
  if (!now?.alignTimer) return
  clearTimeout(now.alignTimer)
  now.alignTimer = null
  updateBuffer()
  if (!now.wantsPlayback || ui.audio.error || audioSession?.state === 'interrupted') return
  now.clock.reset(ui.audio.currentTime, performance.now())
  resumeAudioWithPicture(now)
}

function resumeAudioWithPicture(now) {
  const playing = ui.audio.play()
  // The initial waiting event may have fired while the audio clock was
  // held. Don't let the muted picture run ahead during a delayed restart.
  if (ui.audio.paused || ui.audio.seeking || ui.audio.readyState < 3) holdPlayback(now, ui.video, ui.audio, navigator.mediaSession)
  playing.catch(error => {
    if (state.now === now && ui.audio.paused && now.wantsPlayback && !now.alignTimer && !now.mediaRetry && !ui.audio.error) {
      // The audio pause event was ignored while aligning. Don't leave the
      // muted picture running on its own if the browser refuses the restart.
      if (error.name === 'NotAllowedError') return playbackBlocked(now)
      ui.video.pause()
      status(ui.playerStatus, 'Tocca Play per continuare.')
      renderPlayback()
    }
  })
}

function playPicture(now) {
  const ticket = now.visualTicket
  if (!now.visualStarted && !now.cancelFrame && !pip.active()) {
    now.cancelFrame = watchFirstFrame(ui.video, () => {
      if (state.now !== now || ticket !== now.visualTicket || !now.visual) return
      now.cancelFrame = null
      if (now.visualPlaying) picturePlaying(now)
    })
  }
  ui.video.play().catch(error => {
    if (state.now !== now || ticket !== now.visualTicket || !now.visual || !now.wantsPlayback ||
        now.visualFailed || !pictureVisible() || error.name === 'AbortError') return
    if (error.name === 'NotAllowedError') return onlinePicture(now) ? returnToDownload() : playbackBlocked(now)
    recoverVisual(now)
  })
}

function syncVideo(resume = false) {
  const now = state.now
  const { audio, video } = ui
  if (!pictureVisible() || !now?.visual || now.visualPause || audio.paused || audioSession?.state === 'interrupted') return
  if (!now.mediaStarted || now.mediaRetry || now.audioWaiting || !now.wantsPlayback) return
  if (now.visualRetry) return
  if (!video.hasAttribute('src')) return loadVisual(now)
  if (now.visualFailed) {
    if (!resume) return
    ui.retry.hidden = true
    status(ui.playerStatus)
    if (!retryPicture(now, video)) return loadVisual(now)
  }
  if (pictureStalled(now, video, performance.now())) return recoverVisual(now)
  if (now.visualAttempts && now.visualStarted && performance.now() - now.visualStarted > 10_000) now.visualAttempts = 0
  if (video.paused && !resume) return
  let rate = audio.playbackRate
  if (pictureReady(video) && !audio.seeking && !now.initialPosition) {
    const target = Math.min(audio.currentTime, video.duration || Infinity)
    const lag = target - video.currentTime
    if (now.rejoining || (now.autoResumed && lag > 0.4)) {
      rate = catchUpRate(lag, rate)
      now.rejoining = rate !== audio.playbackRate
    }
    if (!now.rejoining && Math.abs(lag) > 0.4) {
      now.visualSeek = target
      video.currentTime = target
      alignAudio(now)
    }
  }
  if (video.playbackRate !== rate) video.playbackRate = rate
  if (video.paused && !video.ended) playPicture(now)
  if (!now.visualStarted || video.seeking) alignAudio(now)
}

watchPictureReady(ui.video, () => {
  if (state.now?.visualStarted && !ui.video.paused) releaseAudio(state.now)
})
ui.video.addEventListener('waiting', () => {
  const now = state.now
  if (now?.visualStarted && !ui.video.paused && !ui.audio.seeking) alignAudio(now)
})
ui.video.addEventListener('loadedmetadata', () => {
  if (state.now?.visual) {
    updateTimeline()
    if (!state.now.file?.visual) loadVisualMetadata(state.now, state.now.visualTicket)
    updateNow(state.now.item, state.now.ticket)
    if (ui.audio.paused && state.now.visualAttempts && !ui.audio.error) status(ui.playerStatus)
    if (!pictureVisible()) return
    const position = state.now.initialPosition || ui.audio.currentTime
    if (position > 0.4 && position < ui.video.duration) {
      state.now.visualSeek = position
      ui.video.currentTime = position
      alignAudio(state.now)
    }
    syncVideo()
  }
})
ui.video.addEventListener('playing', () => {
  const now = state.now
  if (!now?.visual || ui.video.paused) return
  now.visualPlaying = true
  if (now.cancelFrame) {
    // Off-screen videos may not be composited. Never block background
    // listening, a scrolled-away desktop player or system PiP on a callback.
    const rect = ui.video.getBoundingClientRect()
    if (pictureVisible() && !pip.active() && rect.bottom > 0 && rect.top < innerHeight) return
    now.cancelFrame()
    now.cancelFrame = null
  }
  picturePlaying(now)
})

function picturePlaying(now) {
  if (ui.video.paused || !now.wantsPlayback) return
  // A slow frame may still arrive during the delay before a retry.
  if (now.visualRetry && pictureReady(ui.video)) {
    clearTimeout(now.visualRetry)
    now.visualRetry = null
    now.visualFailed = false
    status(ui.playerStatus)
  }
  if (now.visualAttempts && !now.visualStarted && !now.visualRetry && !now.visualFailed) {
    reportPlayback(now, ui.video, 'recovered')
    if (!ui.audio.error) status(ui.playerStatus)
  }
  now.visualStarted = performance.now()
  // Keep the first frame in place when the muted track wins the race.
  if (!now.mediaStarted || now.audioWaiting) return ui.video.pause()
  if (pictureReady(ui.video)) releaseAudio(now)
  syncVideo()
}
ui.video.addEventListener('play', () => {
  const now = state.now
  if (!now?.visual || ui.video.paused || now.alignTimer || !pictureVisible() || !ui.audio.paused || ui.audio.ended) return
  // The system window can resume the muted track directly after a user pause.
  if (pip.active()) resumePlayback()
  else if (now.wantsPlayback) resumeAudioWithPicture(now)
})
ui.video.addEventListener('seeked', () => {
  const now = state.now
  if (!now?.visual || ui.video.seeking) return
  const target = now.visualSeek
  now.visualSeek = null
  if (!pictureVisible() || target !== null || ui.audio.seeking || now.initialPosition || now.mediaRetry) return
  if (Math.abs(ui.audio.currentTime - ui.video.currentTime) > 0.4) ui.audio.currentTime = ui.video.currentTime
})
ui.video.addEventListener('pause', () => {
  const now = state.now
  if (!ui.video.paused || !pictureVisible() || !now?.visual || !now.mediaStarted || now.audioWaiting || !now.visualStarted || !ui.video.hasAttribute('src') || ui.audio.paused || ui.video.ended || audioSession?.state === 'interrupted') return
  if (pip.active()) return pausePlayback()
  clearTimeout(now.visualPause)
  // WebKit can pause the picture just before delivering visibilitychange.
  now.visualPause = setTimeout(() => {
    now.visualPause = null
    if (state.now === now && now.visual && pictureVisible() && ui.video.hasAttribute('src') &&
        ui.video.paused && !ui.video.ended) pausePlayback()
  }, 350)
})
ui.video.addEventListener('error', () => {
  const now = state.now
  if (!now?.visual || !ui.video.error || !ui.video.hasAttribute('src')) return
  recoverVisual(now)
})

function reportPlayback(now, media, event) {
  // Optional diagnostics must not redirect local playback to a login screen.
  if (now.download || (now.file && (media === ui.audio || now.file.visual))) return
  const mode = media === ui.audio ? 'audio' : now.visualMode
  const format = media.src.includes('/index.m3u8') ? 'hls' : media.src.includes('?codecs=') ? 'direct' : 'mp4'
  api('/media/issue', { method: 'POST', body: {
    mode, event, format, ready: media.readyState, error: media.error?.code || 0
  } }).catch(() => {})
}

function playbackBlocked(now) {
  if (now.visual) ui.video.pause()
  pausePlayback()
  if (!now.autoResumed) reportPlayback(now, ui.audio, 'denied')
  now.blocked = now.visual && (now.autoResumed || !!now.mediaStarted)
  status(ui.playerStatus, now.blocked && desktop.matches ? '' : 'Tocca Play per continuare.')
  if (!state.expanded) notify('Tocca Play per continuare.')
  renderPlayback()
}

function openPrimary(now, media) {
  now.recovery?.cancel()
  if (now.mediaAttempts) now.ticket = randomTicket()
  now.clock.reset(0, performance.now())
  now.mediaStarted = null
  now.audioWaiting = null
  const background = now.directAudio && document.hidden && now.wantsPlayback
  if (background) now.playingWhenHidden = true
  // Let the native element drive the session through a background source
  // change. Publish 'playing' only after the new audio actually starts.
  if (navigator.mediaSession) navigator.mediaSession.playbackState = background ? 'none' : 'paused'
  media.preload = now.wantsPlayback ? 'auto' : 'metadata'
  media.src = now.file ? '/offline/' + now.file.key + '/audio' : audioPath(now, nativeHls, codecs.audio)
  if (now.wantsPlayback) watchAudioPlay(now, media, media.play())
}

function watchAudioPlay(now, media, playing) {
  const ticket = now.ticket
  playing.catch(error => {
    if (state.now !== now || now.ticket !== ticket || !now.wantsPlayback || media.error || now.mediaRetry) return
    if (now.recovery?.pending) return
    if (error.name === 'NotAllowedError') {
      if (document.hidden && media.paused && now.recovery?.pause(true)) return
      return playbackBlocked(now)
    }
    if (error.name !== 'AbortError') recoverMedia(now, media)
  })
}

function waitingForAudio(now, media) {
  return now.alignTimer || audioSession?.state === 'interrupted' || (now.recovery?.pending && media.paused)
}

function checkPlayback(now, media) {
  if (state.now !== now || !now.wantsPlayback || now.exhausted || now.mediaRetry || media.ended) return
  if (now.alignTimer && now.visualStarted && !ui.video.paused && pictureReady(ui.video)) releaseAudio(now)
  if (waitingForAudio(now, media)) return
  const stamp = performance.now()
  const stalled = now.clock.stalled(media, stamp, !!now.mediaStarted)
  if (reachedContentEnd(now, media, ui.video, stamp - now.clock.since >= 1200)) return finishTrack(now)
  // Some devices stop the audio clock without dispatching waiting. Try
  // the existing source first, even if background timers woke up late.
  if (stamp - now.clock.since >= 1200 && !now.clock.decoding(stamp)) {
    holdPlayback(now, ui.video, media, navigator.mediaSession)
    updateBuffer()
    const playing = now.clock.restart(media, stamp)
    if (playing) return watchAudioPlay(now, media, playing)
  }
  if (stalled) return recoverMedia(now, media, { stalled: true })
  if (now.audioWaiting) {
    if (audioAdvanced(now, media)) resumeAfterAudio(now)
    return
  }
  // timeupdate may be throttled or absent during a stalled startup.
  if (now.visual && now.mediaStarted && !media.paused && !media.seeking && !now.visualFailed &&
      !now.visualPause && !now.visualRetry && pictureVisible() &&
      pictureStalled(now, ui.video, performance.now())) recoverVisual(now)
}

function recoverMedia(now, media, { stalled = false, immediate = false } = {}) {
  if (now.mediaRetry || now.exhausted || state.now !== now) return
  if (media.error) releaseAudio(now)
  holdPlayback(now, ui.video, media, navigator.mediaSession)
  reportPlayback(now, media, stalled ? 'stall' : 'error')
  if (now.mediaAttempts >= retryDelays.length) {
    if (now.audioTrack) {
      notify('Traccia audio non disponibile. Ripristino quella iniziale.')
      changeAudio(now, '', preferredLanguage())
      return
    }
    now.exhausted = true
    now.resumeOnReconnect = now.wantsPlayback
    now.wantsPlayback = false
    media.pause()
    status(ui.playerStatus, 'Riproduzione interrotta. Riproverò al ritorno della connessione.', true)
    ui.retry.hidden = false
    if (!state.expanded) notify('Riproduzione interrotta')
    renderPlayback()
    return
  }
  status(ui.playerStatus, 'Riconnessione…')
  function reopen() {
    now.initialPosition = now.initialPosition || media.currentTime || now.previousTime
    now.mediaAttempts++
    openPrimary(now, media)
  }
  if (immediate) return reopen()
  now.mediaRetry = setTimeout(() => {
    now.mediaRetry = null
    if (state.now !== now || media !== activeMedia()) return
    if (stalled && (!now.wantsPlayback || waitingForAudio(now, media) ||
        !now.clock.stalled(media, performance.now(), !!now.mediaStarted))) {
      status(ui.playerStatus)
      syncVideo(true)
      return
    }
    reopen()
  }, retryDelays[now.mediaAttempts])
}

// A network outage can last longer than the retry window.
window.addEventListener('online', () => {
  offlineHistory.sync(state.progressKey)
  const now = state.now
  if (!now) return
  const media = activeMedia()
  if ((media.error || now.exhausted) && !now.mediaRetry) {
    if (now.exhausted) now.wantsPlayback = now.resumeOnReconnect
    now.exhausted = false
    ui.retry.hidden = true
    now.mediaAttempts = 0
    recoverMedia(now, media)
  } else if (now.wantsPlayback) {
    checkPlayback(now, media)
    if (state.now !== now || !now.visualFailed || now.visualRetry) return
    ui.retry.hidden = true
    now.visualAttempts = 0
    recoverVisual(now)
  }
})

function continueInBackground(now) {
  return !now.download && isIOS && document.hidden && now.wantsPlayback && !now.queued &&
    queue.repeat !== 'one' && queue.items.length > 0
}

function finishTrack(now) {
  if (now.finished) return
  now.finished = true
  if (now.download?.group && (queue.repeat !== 'off' || downloads.neighbor(now.download, 1))) {
    return showQueueNext(true)
  }
  // start() saves the completed track and reuses the same audio element.
  // Don't send a stop to iOS between the native end and the next play().
  if (continueInBackground(now)) return advanceQueue(true)
  pausePlayback()
  ui.video.pause()
  updateTimeline()
  savePosition()
  renderPlayback()
  handoff.changed()
  showQueueNext(true)
}

function resumeAfterAudio(now) {
  now.audioWaiting = null
  publishPlayback(now, ui.audio)
  updateBuffer()
  syncVideo(true)
}

{
  const media = ui.audio
  media.addEventListener('play', () => {
    if (state.now && media === activeMedia() && !media.paused) {
      if (state.now.finished) jumpTo(0)
      if (state.now.fromPip) {
        handoff.take(state.now.item.id)
        state.now.fromPip = false
      }
      // An automatic pause/play must not reset its own timeout.
      if (!state.now.wantsPlayback) state.now.clock.reset(media.currentTime, performance.now())
      state.now.wantsPlayback = true
    }
  })
  media.addEventListener('loadedmetadata', async () => {
    const now = state.now
    if (!now || media !== activeMedia()) return
    if (now.initialPosition && now.initialPosition < currentDuration()) {
      // The jump back to a bookmark is not proof that the new stream started.
      now.clock.time = now.initialPosition
      media.currentTime = now.initialPosition
    }
    now.initialPosition = 0
    now.resume = false
    if (media.paused && !media.error && !now.visualFailed) {
      status(ui.playerStatus)
      if (now.visual && !ui.video.hasAttribute('src')) loadVisual(now)
    }
    updateTimeline()
    if (now.file) return
    try {
      const ticket = now.ticket
      const result = await api('/media/metadata/' + ticket)
      if (state.now !== now || now.ticket !== ticket) return
      if (!now.audioTrack) now.defaultAudioTrack = result.audioTrack
      setAudioTracks(result.audioTracks, result.audioTrack)
      subtitles.disabled = result.hasSubtitles === false
      subtitles.title = subtitles.disabled ? 'Sottotitoli non disponibili per questo video' : 'Sottotitoli'
      if (now.localizedTitle) result.item.title = now.localizedTitle
      updateNow(result.item, ticket)
      updateTimeline()
      publishPosition(media)
      if (!state.expanded && !now.localizedTitle) loadMiniTitle(now)
    } catch { /* Il player può continuare anche senza metadati aggiuntivi. */ }
  })
  media.addEventListener('durationchange', () => {
    if (!state.now || !media.readyState) return
    updateTimeline()
    publishPosition(media)
  })
  media.addEventListener('waiting', () => holdPlayback(state.now, ui.video, media, navigator.mediaSession))
  for (const event of ['loadedmetadata', 'progress']) {
    media.addEventListener(event, () => {
      if (state.now && media.readyState < 3) state.now.clock.loadingAt = performance.now()
    })
  }
  media.addEventListener('canplay', () => {
    const now = state.now
    if (!now) return
    now.clock.readyAt ??= performance.now()
    if (now.directAudio && now.wantsPlayback && !now.mediaStarted && media.paused) now.recovery?.resume()
  })
  // A network stall can be reported while the interval is suspended.
  media.addEventListener('stalled', () => {
    const now = state.now
    if (!now) return
    if (retryOnMediaEvent(now, media, document.hidden, audioSession?.state === 'interrupted')) {
      return recoverMedia(now, media, { stalled: true, immediate: true })
    }
    checkPlayback(now, media)
  })
  media.addEventListener('playing', audioPlaying)
  function audioPlaying() {
    if (media !== activeMedia() || !state.now || media.paused || media.readyState < 3) return
    state.now.recovery?.cancel()
    if (state.now.mediaAttempts && !state.now.mediaStarted) reportPlayback(state.now, media, 'recovered')
    const firstPlay = !state.now.mediaStarted
    state.now.blocked = false
    state.now.mediaStarted = performance.now()
    rememberPlayer()
    if (!state.now.visualFailed) status(ui.playerStatus)
    resumeAfterAudio(state.now)
    renderPlayback(state.now.resuming)
    state.now.resuming = false
    if (state.now.queued) {
      queue.consume(state.now.queued)
      state.now.queued = null
      renderQueue()
    } else {
      // The visible recommendations can arrive before the first playing event.
      if (state.now.related) renderNext()
      prepareNext()
    }
    if (firstPlay) handoff.started()
    else handoff.changed()
  }
  media.addEventListener('pause', () => {
    if (media !== activeMedia() || !state.now || state.now.alignTimer || !media.paused) return
    const now = state.now
    // A native end can emit pause before ended. Use the first notification
    // while WebKit is still running the page, without waiting for a timer.
    if (media.ended && continueInBackground(now)) return finishTrack(now)
    if (reachedContentEnd(now, media, ui.video, true)) return finishTrack(now)
    now.visualWaiting = null
    now.audioWaiting = null
    savePosition()
    handoff.changed()
    renderPlayback()
    if (now.visual) ui.video.pause()
    if (!now.wantsPlayback && media.readyState && !media.error && !now.visualFailed && !now.exhausted) {
      status(ui.playerStatus)
      updateTimeline()
    }
    if (now.wantsPlayback && now.recovery?.pause(document.hidden)) return
    if (!media.error) now.wantsPlayback = false
    if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'
  })
  media.addEventListener('error', () => {
    const now = state.now
    if (!now || media !== activeMedia() || !media.error || !media.hasAttribute('src')) return
    const immediate = retryOnMediaEvent(now, media, document.hidden, audioSession?.state === 'interrupted')
    recoverMedia(now, media, { immediate })
  })
  media.addEventListener('seeked', () => {
    if (media !== activeMedia() || !state.now) return
    publishPosition(media)
    handoff.changed()
    if (media.paused) {
      updateTimeline()
      savePosition()
    }
  })
  media.addEventListener('ratechange', () => {
    if (media === activeMedia() && state.now) publishPosition(media)
  })
  media.addEventListener('timeupdate', () => {
    const now = state.now
    if (!now || media !== activeMedia() || !media.readyState || now.initialPosition) return
    if (reachedContentEnd(now, media, ui.video)) return finishTrack(now)
    const advanced = now.clock.observe(media, performance.now())
    // Some browsers resume with timeupdate but no matching playing event.
    if (advanced && !now.mediaStarted && now.wantsPlayback && !media.ended) audioPlaying()
    if (now.refreshTransport && !media.paused && !media.seeking) {
      now.refreshTransport = false
      registerTransport()
    }
    if (advanced && now.mediaAttempts && now.mediaStarted && performance.now() - now.mediaStarted > 10_000) now.mediaAttempts = 0
    // The full timeline is hidden throughout a pull. Refresh it once on release.
    if (!ui.player.classList.contains('pulling')) updateTimeline()
    handoff.tick()
    const elapsed = media.currentTime - now.previousTime
    if (elapsed > 0 && elapsed <= 2 && !media.seeking) state.playableSeconds += elapsed
    now.previousTime = media.currentTime
    if (now.item.fromMusic && !now.musicRecorded) recordMusic(now)
    if (Math.floor(media.currentTime / 5) !== now.savedAt) {
      now.savedAt = Math.floor(media.currentTime / 5)
      savePosition(false)
    }
    if (audioAdvanced(now, media)) resumeAfterAudio(now)
    else syncVideo()
    const duration = currentDuration()
    if (duration - media.currentTime <= 45) prepareNext()
    const threshold = Math.min(20, Number.isFinite(duration) ? Math.max(5, duration / 2) : 20)
    if (state.playableSeconds >= threshold && state.playableSeconds >= (now.nextReport || 0)) sendHistory(now)
  })
  media.addEventListener('ended', () => {
    if (state.now && media === activeMedia() && media.ended) finishTrack(state.now)
  })
}

async function sendHistory(now, flush = false) {
  if ((!state.connected && !now.file) || now.progressKey !== positions.key || now.reportFailed || now.markedWatched || state.playableSeconds < 4) return
  const media = activeMedia()
  // Music still counts as a listen, without overwriting the video's bookmark.
  let position
  if (positions.isMusic(now.item)) {
    if (now.historySent) return
    now.historySent = true
  } else {
    position = now.finished || media.ended ? Math.ceil(currentDuration()) : Math.floor(media.currentTime)
    if (!Number.isFinite(position) || now.lastReport === position) return
    now.lastReport = position
  }
  now.nextReport = state.playableSeconds + 30
  if (now.file) {
    const saved = offlineHistory.enqueue(state.progressKey, {
      id: now.item.id, play: now.ticket, mode: now.file.visual || now.visual ? 'video' : 'audio',
      seconds: Math.floor(state.playableSeconds), position
    })
    if (!saved) status(ui.historyStatus, 'Impossibile salvare la cronologia offline.', true)
    return
  }
  const sequence = now.reportSequence = (now.reportSequence || 0) + 1
  try {
    now.sending = api('/media/watched', {
      method: 'POST', keepalive: flush, body: { ticket: now.historyTicket || now.ticket, position }
    })
    const result = await now.sending
    if (now.progressKey !== positions.key || sequence !== now.reportSequence) return
    if (result.positionSent) positions.sent(now.item.id, position)
    else if (result.positionSent === false) now.lastReport = null
    invalidatePreview('/library/history')
    if (state.now === now) {
      const failed = result.positionSent === false
      status(ui.historyStatus, failed ? 'Posizione salvata sul dispositivo. YouTube non ha confermato l’invio.' : '', failed)
    }
  } catch (error) {
    if (sequence !== now.reportSequence) return
    now.historySent = false
    now.lastReport = null
    now.reportFailed = error.status === 412 || error.code === 'history_paused'
    if (state.now === now) status(ui.historyStatus, 'Cronologia: ' + error.message, true)
  }
}

const transportActions = {
  seekbackward: null,
  seekforward: null,
  seekto: event => jumpTo(event.seekTime),
  play: resumePlayback,
  pause: pausePlayback,
  previoustrack: previous,
  nexttrack: () => showQueueNext()
}

function registerTransport() {
  const session = navigator.mediaSession
  if (!session) return
  for (const [action, handler] of Object.entries(transportActions)) {
    try { session.setActionHandler(action, handler) } catch { /* Optional browser action. */ }
  }
}

function rememberPage(view = navigation.current) {
  // Visits can share a cached feed, but each has its own reading position.
  view.position = {
    scroll: browseScroll().scrollTop,
    rails: $$('#library-view .rail').map(rail => rail.scrollLeft)
  }
  Object.assign(state.page, view.position)
  if (state.section === 'search') state.page.draft = ui.query.value
  if (state.section === 'channel') state.page.tabScroll = $('.channel-tabs')?.scrollLeft
}

let navigation
const showNavigation = navigationProgress($('#navigation-progress'), reducedMotion, desktop)

function currentView() {
  return { tab: state.tab, pages: [...stacks[state.tab]], expanded: state.expanded }
}

function visitPage(direction = 0) {
  navigation.push(currentView())
  showPage(direction)
}

function restoreWatchScroll(view) {
  if (!view.watch || view.watch.id !== state.now?.item.id) return
  ui.player.scrollTop = view.watch.scroll
  $('#watch-rail').scrollTop = view.watch.rail
}

function rememberWatch(view) {
  if (!state.now || !view.expanded) return
  view.watch = { id: state.now.item.id, scroll: ui.player.scrollTop, rail: $('#watch-rail').scrollTop }
  view.cinema = ui.player.classList.contains('cinema')
}

async function restoreView(view, direction, leaving) {
  if (state.expanded) rememberWatch(leaving)
  cancelBackSwipe()
  closeSuggestions()
  for (const dialog of $$('dialog[open]')) dialog.close()
  const expanded = view.expanded && !!state.now
  const changingPage = state.page !== view.pages.at(-1)
  const returning = expanded && changingPage
  let rendering
  if (changingPage) {
    rememberPage(leaving)
    state.tab = view.tab
    stacks[state.tab] = [...view.pages]
    if (view.position) Object.assign(state.page, view.position)
    // A completed swipe or browser transition already revealed the page.
    if (!direction) ui.browse.classList.add('restoring')
    rendering = showPage(returning ? 0 : direction, true)
  }
  if (!changingPage) showNavigation()
  const landing = returning || (!direction && expanded !== state.expanded)
  if (landing) ui.player.classList.add('landing')
  if (expanded !== state.expanded) expandPlayer(expanded, null, false)
  if (expanded && view.cinema && state.now.visual && desktop.matches) controls.setCinema(true)
  if (landing) finishPlayerEntry()
  if (expanded) restoreWatchScroll(view)
  if (landing) {
    ui.player.classList.remove('landing')
    if (direction) animate(ui.player.querySelector('.deck'), [{ opacity: .8 }, { opacity: 1 }], 150)
  }
  if (!direction) {
    await rendering
    requestAnimationFrame(() => ui.browse.classList.remove('restoring'))
  }
}

// Opening a page from the video is a single navigation. Keep the expanded
// player as the previous destination, even though it now floats over the page.
function browseFromPlayer() {
  if (!state.expanded) return
  rememberWatch(navigation.current)
  expandPlayer(false, null, false)
}

// Preserve the page we are leaving, including the loaded thumbnails. The
// shadow tree keeps its IDs and controls out of live queries and tab order.
let backPreview
function saveBackPreview() {
  if (!backPreview) {
    backPreview = node('div')
    backPreview.id = 'back-preview'
    backPreview.inert = true
    backPreview.hidden = true
    backPreview.attachShadow({ mode: 'open' }).append($('link[href="/style.css"]').cloneNode(), $('link[href="/briefing.css"]').cloneNode())
    ui.app.before(backPreview)
  }
  const { scroll, rails, tabScroll } = state.page
  const copy = ui.app.cloneNode(false)
  // drawView is about to clear this list. Move the rows instead of cloning
  // an entire infinite feed, and never copy the player or bottom dock.
  const rows = document.createDocumentFragment()
  rows.append(...ui.list.childNodes)
  copy.append(ui.browse.cloneNode(true))
  copy.querySelector('#browse-page').classList.remove('news-scroll')
  copy.querySelector('#list').append(rows)
  return { copy, scroll, rails, tabScroll }
}

// Slide the channel off the live watch page. Keep playback and navigation
// untouched until the gesture commits, including when the user reverses it.
function revealWatch(view) {
  ui.app.classList.add('previewing-watch')
  ui.player.classList.remove('floating')
  ui.player.inert = true
  syncQueuePanel(true)
  restoreWatchScroll(view)
  controls.reveal()
  return () => {
    ui.app.classList.remove('previewing-watch')
    ui.player.classList.toggle('floating', !$('#mini').hidden)
    ui.player.inert = !state.now
    syncQueuePanel()
  }
}

function revealBackPreview({ copy, scroll, rails, tabScroll }) {
  const view = navigation.previous
  if (view?.expanded && state.now && ui.player.classList.contains('floating')) return revealWatch(view)
  copy.classList.toggle('has-mini', ui.app.classList.contains('has-mini'))
  backPreview.shadowRoot.append(copy)
  backPreview.hidden = false
  backPreview.scrollTop = scroll
  copy.querySelectorAll('#library-view .rail').forEach((rail, index) => { rail.scrollLeft = rails[index] || 0 })
  if (tabScroll) copy.querySelector('.channel-tabs').scrollLeft = tabScroll
  return () => {
    backPreview.hidden = true
    copy.remove()
  }
}

function pushPage(page) {
  if (state.offline) return
  browseFromPlayer()
  rememberPage()
  if (!desktop.matches) {
    const preview = saveBackPreview()
    page.reveal = () => revealBackPreview(preview)
  }
  stacks[state.tab].push(page)
  visitPage(1)
}

function setSection(section, listId = null, collection = null) {
  pushPage({ section, listId, collection })
  if (section === 'search') ui.query.focus({ preventScroll: true })
}

function switchTab(tab) {
  if (tab === state.tab && stacks[tab].length === 1) {
    browseScroll().scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
    return
  }
  rememberPage()
  const direction = Math.sign(sections.indexOf(tab) - sections.indexOf(state.tab))
  if (tab === state.tab) stacks[tab].length = 1
  state.tab = tab
  visitPage(direction)
}

function desktopShell() {
  const toolbarActive = desktop.matches && !ui.player.classList.contains('theater')
  for (const el of [...ui.app.children, ...ui.browse.children]) {
    const shared = toolbarActive && el.matches('#browse-page, .toolbar, .desktop-nav, #suggestions')
    const inert = el === ui.player ? !state.now : state.expanded && !shared && el.id !== 'toast'
    if (el.inert !== inert) el.inert = inert
  }
  $('#nav-toggle').setAttribute('aria-expanded', String(state.expanded ? ui.app.classList.contains('watch-nav') : !ui.app.classList.contains('compact-nav')))
}
setupDesktop(ui, state, { isIOS, skip: controls.skip, jumpTo, stepFrame, desktopShell, expandPlayer, closeSuggestions, refreshView })

const desktopHeading = $('#desktop-heading')
const desktopRefresh = $('#desktop-refresh')
const pageTitles = {
  subscriptions: 'Iscrizioni', music: 'Music', briefing: 'News', account: 'Account',
  downloads: 'Download', history: 'Cronologia', library: 'Playlist', search: 'Cerca'
}
const mobileTitles = { home: 'NanniTube', channel: 'Canale', ...pageTitles }
function desktopHeader() {
  const { section, page } = state
  const route = page.listId || page.source || section
  for (const link of $$('.desktop-nav nav button')) {
    if (link.dataset.route === route) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  desktopShell()
  $('#desktop-profile').textContent = (state.name || 'YT').slice(0, 1).toUpperCase()
  const title = section === 'search' && page.query ? 'Risultati per “' + page.query + '”' : pageTitles[route]
  if (title) {
    desktopHeading.querySelector('h1').textContent = title
    if (!desktopHeading.isConnected) $('#library-view').prepend(desktopHeading)
  } else desktopHeading.remove()
  ui.searchPanel.hidden = section !== 'search' && !desktop.matches
  ui.query.placeholder = desktop.matches ? 'Cerca video, musica e playlist'
    : state.tab === 'music' ? 'Brano, artista o link' : 'Titolo o link YouTube'
}
desktop.addEventListener('change', () => {
  cancelBackSwipe()
  if (desktop.matches && state.now && !positions.isMusic(state.now.item)) switchMode('video')
  $('dialog.docked[open]')?.close()
  desktopHeader()
})
for (const link of $$('[data-route]')) link.addEventListener('click', () => {
  browseFromPlayer()
  if (state.offline) return
  const route = link.dataset.route
  rememberPage()
  const tab = sections.includes(route) ? route : 'account'
  stacks[tab].length = 1
  if (route === 'subscriptions') stacks.account.push(subscriptionsPage)
  state.tab = tab
  if (route === 'history' || route === 'library' || route === 'downloads') stacks.account.push({ section: route })
  if (route === 'WL' || route === 'LL') stacks.account.push({ section: 'library', listId: route })
  visitPage()
})
$('#desktop-settings').addEventListener('click', openAccount)
desktopRefresh.addEventListener('click', refreshView)
document.addEventListener('pointerdown', event => {
  if (!desktop.matches) return
  if (!event.target.closest('#search, #suggestions')) closeSuggestions()
  if (!event.target.closest('#nav-toggle, .desktop-nav') && ui.app.classList.contains('watch-nav')) {
    ui.app.classList.remove('watch-nav')
    desktopShell()
  }
})
document.addEventListener('keydown', event => {
  if (!desktop.matches || $('dialog:modal') || event.target.matches('input:not([type=range]), select, textarea')) return
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
  if (event.key === '/') {
    event.preventDefault()
    ui.query.focus()
    ui.query.select()
  }
})

function slideIn(element, direction, restoring = false) {
  animate(element, [
    { translate: direction * (restoring ? 18 : 52) + 'px', opacity: restoring ? .85 : .45 },
    { translate: '0px', opacity: 1 }
  ], restoring ? 130 : 270, 'cubic-bezier(.16,.76,.22,1)')
}

async function showPage(direction = 0, restoring = false) {
  quickRequest?.abort()
  cancelBackSwipe()
  closeSuggestions()
  const { page, section } = state
  ui.query.value = page.draft ?? page.query ?? ''
  ui.app.dataset.section = section
  ui.app.dataset.tab = state.tab
  ui.browse.classList.toggle('news-scroll', section === 'briefing' && !desktop.matches)
  $$('.tabs [data-tab]').forEach(button => {
    if (button.dataset.tab === state.tab) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  })
  const title = $('#page-title')
  if (direction && !restoring) animate(title, [{ opacity: 0, transform: 'translateX(' + direction * 14 + 'px)' }, { opacity: 1, transform: 'none' }])
  title.textContent = mobileTitles[page.source || section] || ''
  if (section === 'briefing') {
    const top = node('button', 'news-top', title.textContent)
    top.type = 'button'
    top.setAttribute('aria-label', 'News, torna in cima')
    top.append(glyph('first'))
    top.onclick = () => browseScroll().scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
    title.replaceChildren(top)
  }
  ui.refresh.hidden = !['history', 'library'].includes(section)
  desktopRefresh.hidden = section === 'briefing'
  ui.accountSettings.hidden = section !== 'account'
  $('#search-open').hidden = section === 'search'
  desktopHeader()
  browseScroll().scrollTo({ top: 0 })
  const rendering = drawView(null, true)
  if (direction) {
    slideIn($('#library-view'), direction, restoring)
  }
  await rendering
  if (state.page !== page) return
  if (section === 'search' && page.draft && page.draft !== page.query) updateSuggestions()
  if (page.scroll) browseScroll().scrollTo({ top: page.scroll })
  updateToolbar()
  updateBrowseTop()
  $$('#library-view .rail').forEach((rail, index) => { rail.scrollLeft = page.rails?.[index] || 0 })
}

const tabs = $('.tabs')
const tabButtons = $$('.tabs [data-tab]')
let tabGesture = null
let ignoreTabClick = false

tabs.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return
  ignoreTabClick = false
  const { clientX: x, clientY: y } = uiPoint(event)
  tabGesture = { id: event.pointerId, x, y, bounds: uiRect(tabs) }
  // Capture on the button so an ordinary tap still produces its native click.
  const origin = event.target.closest('button') || tabs
  origin.setPointerCapture(event.pointerId)
})

function previewTab(event) {
  const gesture = tabGesture
  if (!gesture || event.pointerId !== gesture.id) return
  const { clientX, clientY } = uiPoint(event)
  if (!ignoreTabClick && Math.hypot(clientX - gesture.x, clientY - gesture.y) < 6) return
  ignoreTabClick = true
  const { top, bottom, left, width } = gesture.bounds
  const position = (clientX - left) / width * tabButtons.length
  const index = Math.max(0, Math.min(tabButtons.length - 1, Math.floor(position)))
  const inside = clientY >= top - 40 && clientY <= bottom + 40
  gesture.target = inside ? tabButtons[index] : null
  tabs.classList.toggle('dragging', inside)
  const offset = Math.max(0, Math.min(tabButtons.length - 1, position - .5))
  if (inside) tabs.style.setProperty('--drag-position', offset * 100 + '%')
  else tabs.style.removeProperty('--drag-position')
  for (const button of tabButtons) button.toggleAttribute('data-preview', button === gesture.target)
}

function finishTabDrag(event) {
  if (!tabGesture || event.pointerId !== tabGesture.id) return
  const released = event.type === 'pointerup'
  if (released) previewTab(event)
  const target = tabGesture.target?.dataset.tab
  tabGesture = null
  tabs.classList.remove('dragging')
  tabs.style.removeProperty('--drag-position')
  for (const button of tabButtons) button.removeAttribute('data-preview')
  if (released && target && target !== state.tab) switchTab(target)
}

tabs.addEventListener('pointermove', previewTab)
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) tabs.addEventListener(type, finishTabDrag)
tabs.addEventListener('click', event => {
  // A drag may also generate a click on the original button. Keep keyboard activation intact.
  if (ignoreTabClick && event.detail) return
  const button = event.target.closest('button')
  if (button) switchTab(button.dataset.tab)
})
$('#search-open').addEventListener('click', () => setSection('search'))
const toolbar = $('.toolbar')
function updateToolbar() {
  toolbar.classList.toggle('scrolled', !desktop.matches && browseScroll().scrollTop > 8)
}
desktop.addEventListener('change', () => {
  if (state.section === 'briefing') {
    const scroll = browseScroll().scrollTop
    ui.browse.classList.toggle('news-scroll', !desktop.matches)
    browseScroll().scrollTop = scroll
  }
  updateToolbar()
})
window.addEventListener('scroll', updateToolbar, { passive: true })
$('main').addEventListener('scroll', updateToolbar, { passive: true })
ui.browse.addEventListener('scroll', updateToolbar, { passive: true })

function backToTop(container, ...views) {
  const button = node('button', 'back-top glass icon-button')
  button.type = 'button'
  button.setAttribute('aria-label', 'Torna in cima')
  button.append(glyph('first'))
  const update = () => {
    const hidden = views.every(view => (view === window ? window.scrollY : view.scrollTop) <= 240)
    button.classList.toggle('below-threshold', hidden)
  }
  button.onclick = () => {
    for (const view of views) view.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
    if (reducedMotion.matches) update()
  }
  for (const view of views) view.addEventListener('scroll', update, { passive: true })
  update()
  container.append(button)
  return update
}

const updateBrowseTop = backToTop($('footer'), window, $('main'), ui.browse)
backToTop(ui.player, ui.player, $('#watch-rail'))
for (const sheet of $$('.watch-sheet')) backToTop(sheet, sheet)

ui.refresh.addEventListener('click', refreshView)

async function refreshView() {
  if (state.section === 'briefing' || ui.pullRefresh.dataset.state === 'loading') return
  ui.pullRefresh.dataset.state = 'loading'
  ui.pullRefresh.hidden = true
  try {
    await drawView()
  } finally {
    ui.pullRefresh.hidden = true
    delete ui.pullRefresh.dataset.state
  }
}

const selectable = 'output, input, textarea, [contenteditable=true], #description, .video-text'
const nativeControls = 'audio, video, select'
const refreshDistance = 78
let pull = null

function cancelPull() {
  pull = null
  if (ui.pullRefresh.dataset.state !== 'loading') ui.pullRefresh.hidden = true
}

document.addEventListener('contextmenu', event => {
  if (event.target.closest(`${selectable}, ${nativeControls}`)) return
  if (matchMedia('(hover: hover) and (pointer: fine)').matches && event.target.closest('#now-title, .item-title')) return
  event.preventDefault()
})
for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, event => event.preventDefault(), { passive: false })
}
document.addEventListener('touchstart', event => {
  cancelPull()
  if (state.section === 'briefing' || event.touches.length !== 1 || browseScroll().scrollTop > 1 || ui.app.hidden ||
      ui.pullRefresh.dataset.state === 'loading' || state.expanded || $('dialog[open]') ||
      event.target.closest(`footer, #player, input, textarea, [contenteditable=true], ${nativeControls}`) ||
      !window.getSelection()?.isCollapsed) return
  const touch = uiPoint(event.touches[0])
  pull = { x: touch.clientX, y: touch.clientY, dragging: false, distance: 0 }
}, { passive: true })

document.addEventListener('touchmove', event => {
  if (event.touches.length > 1) {
    if (event.cancelable) event.preventDefault()
    return cancelPull()
  }
  if (!pull) return
  if (event.defaultPrevented) return cancelPull()
  const touch = uiPoint(event.touches[0])
  const dy = touch.clientY - pull.y
  const dx = Math.abs(touch.clientX - pull.x)
  if (!event.cancelable || browseScroll().scrollTop > 1 || (!pull.dragging && (dy < -7 || dx > Math.max(10, dy)))) return cancelPull()
  if (!pull.dragging && dy < 8) return
  event.preventDefault()
  pull.dragging = true
  pull.distance = Math.max(0, dy)
  const ready = dy >= refreshDistance
  const phase = ready ? 'ready' : 'pulling'
  ui.pullRefresh.hidden = dy <= 0
  const progress = Math.min(1, pull.distance / refreshDistance)
  ui.pullRefresh.style.setProperty('--pull', progress)
  ui.pullRefresh.style.setProperty('--pull-offset', Math.min(74, pull.distance * .72) + 'px')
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

const positions = new WatchPositions()
const resumePosition = item => positions.get(item).time
const markingWatched = new Set()

function canReadVideo(item) {
  return state.connected && item.kind !== 'playlist' && !positions.isMusic(item)
}

function showWatchedButton(button, item) {
  button.hidden = !canReadVideo(item)
  if (button.hidden) return
  const pending = markingWatched.has(item.id)
  const watched = positions.watchedOnYouTube(item)
  button.disabled = pending || watched
  button.querySelector('span').textContent = pending ? 'Verifica su YouTube…' : watched ? 'Già visto' : 'Segna come visto su YouTube'
}

function readingWatchedButton(item) {
  const button = node('button', 'reading-watched')
  button.dataset.video = item.id
  button.append(glyph('watched'), node('span'))
  showWatchedButton(button, item)
  button.onclick = () => markWatched(item)
  return button
}

function removeFromHome(item) {
  if (state.page !== homePage) return
  for (const poster of ui.list.querySelectorAll('.poster[data-video]')) {
    if (poster.dataset.video === item.id) poster.closest('.result')?.remove()
  }
  state.items = state.items.filter(other => other.id !== item.id)
}

async function markWatched(item) {
  const { id } = item
  if (markingWatched.has(id) || positions.watchedOnYouTube(item)) return
  const key = positions.key
  const now = state.now?.item.id === id ? state.now : null
  // Keep the current player where it is. A pause, queue change or pagehide
  // must not replace the explicit end bookmark with the old playhead.
  if (now) now.markedWatched = true
  const feedback = (message, error = false) => {
    const button = $('#brief-dialog[open] .reading-watched')
    if (button?.dataset.video === id) status($('#brief-feedback'), message, error)
    else if (message) notify(message)
  }
  feedback('')
  markingWatched.add(id)
  refreshProgress(item)
  try {
    await now?.sending?.catch(() => {})
    if (positions.key !== key) return
    const result = await api('/videos/' + id + '/watched', { method: 'POST', keepalive: true })
    if (positions.key !== key) return
    if (result?.id !== id || !positions.confirmWatched(result)) throw new Error()
    if (now && state.now === now) status(ui.historyStatus)
    feedback('Video al 100% nella Cronologia di YouTube.')
  } catch (error) {
    if (now) now.markedWatched = false
    if (positions.key === key) feedback(error.status ? error.message : 'YouTube non ha confermato la visione. Riprova tra poco.', true)
  } finally {
    if (positions.key === key) {
      markingWatched.delete(id)
      refreshProgress(item)
      // A partial update can also change the order of YouTube history.
      previews.delete('/library/history')
      for (const page of Object.values(stacks).flat()) {
        if (page.section !== 'history') continue
        delete page.responses
        firstPages.delete(page)
      }
      if (state.section === 'account' || state.section === 'history') drawView()
    }
  }
}

function updateProgress(poster, item) {
  const { percent, time } = positions.get(item)
  poster.classList.toggle('watched', percent > 0)
  poster.style.setProperty('--progress', percent + '%')
  const label = time ? 'Riprendi da ' + durationText(time) : percent === 100 ? 'Già visto' : ''
  if (label) poster.setAttribute('aria-label', label)
  else poster.removeAttribute('aria-label')
}

function rememberProgress(items, container) {
  positions.remember(items)
  const posters = container.querySelectorAll('.poster[data-video]')
  if (!posters.length) return
  const byId = new Map(items.map(item => [item.id, item]))
  for (const poster of posters) {
    const item = byId.get(poster.dataset.video)
    if (item) {
      updateProgress(poster, item)
      if (ui.list.contains(poster) && positions.watched(item)) removeFromHome(item)
    }
  }
}

function refreshProgress(item) {
  for (const poster of $$('#library-view .poster[data-video], #related .poster[data-video]')) {
    if (poster.dataset.video === item.id) updateProgress(poster, item)
  }
  if (positions.watched(item)) removeFromHome(item)
  for (const button of $$('.reading-watched')) {
    if (button.dataset.video === item.id) showWatchedButton(button, item)
  }
  if (actions.open && selectedItem?.id === item.id) showWatchedButton($('#mark-watched'), selectedItem)
}

function savePosition(flush = true) {
  const media = activeMedia()
  const now = state.now
  if (!now || now.markedWatched || now.progressKey !== positions.key || now.initialPosition || !media.readyState || !Number.isFinite(media.duration)) return
  if (!media.currentTime && !now.previousTime) return
  const duration = currentDuration()
  const time = now.finished || media.ended ? Math.ceil(duration) : Math.floor(media.currentTime)
  if (!positions.isMusic(now.item)) {
    positions.save(now.item.id, time, duration)
    refreshProgress(now.item)
  } else if (now.file) positions.save('download-' + now.item.id, time, duration)
  if (flush || (now.file && !navigator.onLine)) sendHistory(now, true)
}
window.addEventListener('pagehide', () => {
  const now = state.now
  const media = activeMedia()
  if (state.expanded && now?.visual && !now.download && now.progressKey === positions.key && !now.markedWatched && !now.finished && !media.ended) {
    positions.rememberReload(now.item, {
      time: now.initialPosition || media.currentTime, playing: now.wantsPlayback,
      fullscreen: ui.player.classList.contains('theater'), cinema: ui.player.classList.contains('cinema')
    })
  } else positions.rememberReload(null)
  savePosition()
})

function activePlaylist() {
  return state.currentList ? { id: state.currentList, title: ui.title.textContent || 'Playlist' } : null
}

function playItem(item, seconds) {
  const fromMoment = Number.isFinite(seconds)
  const mode = fromMoment ? 'video' : state.browseMode
  const sameVideo = state.now?.item.id === item.id && !positions.isMusic(item) && !positions.isMusic(state.now.item)
  if (sameVideo && !state.now.restored && !activeMedia().error && (!fromMoment || jumpTo(seconds))) {
    expandPlayer(true)
    switchMode(mode)
    if (activeMedia().paused) activeMedia().play().catch(() => {})
    return
  }
  if (state.now?.item.id !== item.id) rememberCurrent()
  const station = state.page.collection?.discovery && state.items.includes(item)
    ? state.items.slice(state.items.indexOf(item) + 1) : undefined
  start(item, { mode, expand: !item.fromMusic, resume: !fromMoment, keepPosition: seconds, station, explicitMode: fromMoment })
}

function playSelection(shuffle, tracks = state.page.selection || state.items, playlist = activePlaylist(), mode = state.browseMode) {
  if (!tracks.length) return
  queue.replace(tracks.map(item => positions.classified(item)), shuffle)
  queue.playlist = playlist
  const first = queue.items[0]
  start(first, { queued: first, mode, expand: !first.fromMusic, resume: true })
}
$('#play-all').addEventListener('click', () => playSelection(false))
$('#mix-all').addEventListener('click', () => playSelection(true))

function playlistRow(item) {
  const button = node('button', 'item-main playlist')
  enableItemActions(button, () => ({ ...item, kind: 'playlist', source: 'library' }))
  tapFeedback(button)
  button.dataset.id = item.id
  const badge = node('span', 'playlist-icon')
  badge.append(glyph('queue'))
  const copy = node('span', 'item-copy')
  const source = ['WL', 'LL'].includes(item.id) ? 'YouTube' : item.editable ? 'Creata da te' : 'Salvata'
  copy.append(node('span', 'item-title', item.title), node('small', '', source))
  button.append(playlistPoster(item, badge), copy, glyph('right'))
  button.addEventListener('click', () => setSection('library', item.id))
  return button
}

function libraryGroup(label, section) {
  const group = node('section', 'group')
  const heading = node('button', 'group-title', label)
  heading.append(glyph('right'))
  heading.addEventListener('click', () => setSection(section))
  const content = node('div', section === 'history' ? 'rail' : 'playlists')
  if (section === 'history') {
    const head = node('div', 'history-heading')
    head.append(heading)
    addRailControls(head, content)
    group.append(head, content)
  } else group.append(heading, content)
  ui.list.append(group)
  return content
}

async function drawAccount(epoch, refresh) {
  updateAccount()
  if (state.connected) {
    const links = node('div', 'library-tools')
    tool('Iscrizioni', () => pushPage(subscriptionsPage), links)
    tool('Guarda più tardi', () => setSection('library', 'WL'), links)
    tool('Video piaciuti', () => setSection('library', 'LL'), links)
    newPlaylistButton(links)
    ui.list.append(links)
  }
  const history = libraryGroup('Cronologia', 'history')
  const lists = libraryGroup('Playlist', 'library')
  if (!state.connected) {
    history.append(node('p', 'muted', 'Accedi a YouTube per vedere la cronologia.'))
    lists.append(node('p', 'muted', 'Qui troverai le tue playlist YouTube.'))
    return
  }
  await Promise.all([['history', history], ['playlists', lists]].map(async ([path, target]) => {
    target.replaceChildren(...loadingCards(path === 'history' ? 'rail' : 'playlists'))
    try {
      const data = await preview('/library/' + path, refresh)
      if (epoch !== state.viewRequest) return
      const entries = data.items ? data.items.slice(0, 12).map(item => resultRow(item, { tile: true }))
        : data.playlists.slice(0, 6).map(playlistRow)
      target.replaceChildren(...entries)
      if (!entries.length) target.textContent = path === 'history' ? 'Cronologia vuota.' : 'Nessuna playlist.'
    } catch (error) {
      if (epoch !== state.viewRequest) return
      if (needsYouTubeAccess(error)) {
        // Account already has a renewal link above both library previews.
        $('#account-connection').textContent = 'Accesso a YouTube da rinnovare'
        target.closest('.group').remove()
      } else status(target, error.message, true)
    }
  }))
}

// Both library rows and pinned shortcuts may have missing or expired covers.
function playlistPoster(item, poster = node('span', 'poster')) {
  const image = node('img', 'thumb')
  image.alt = ''
  image.loading = 'lazy'
  image.decoding = 'async'

  async function recover() {
    image.onerror = null
    image.remove()
    image.loading = 'eager'
    const path = '/playlists/' + encodeURIComponent(item.id) + '/cover'
    const { thumbnail, fallback } = await preview(path).catch(() => ({}))
    const seed = item.seed && 'https://i.ytimg.com/vi/' + item.seed + '/hqdefault.jpg'
    const sources = new Set([thumbnail, seed, fallback].filter(Boolean))
    sources.delete(item.thumbnail)
    for (const url of sources) {
      if (!poster.isConnected) return
      image.src = url
      try { await image.decode() } catch { continue }
      if (!poster.isConnected) return
      poster.append(image)
      // Only share a working original. Let the usual long poll pick it up
      // without re-rendering optimistically or rolling back on a failed save.
      if (url === thumbnail && quick.entries().includes(item)) {
        const body = { action: 'cover', item: { ...item, thumbnail }, previous: item.thumbnail }
        api('/quick', { method: 'POST', body }).catch(() => {})
      }
      return
    }
  }

  if (item.thumbnail) {
    image.onerror = recover
    image.src = item.thumbnail
    poster.append(image)
  } else recover()
  return poster
}

function collectionPoster(item) {
  const cover = node('span', 'poster')
  cover.append(glyph(state.tab === 'music' ? 'music' : 'queue'))
  if (state.tab === 'music' && state.section !== 'search' && (item.thumbnail || item.seed)) {
    cover.append(thumbFor(item, 'music'))
  } else if (item.thumbnail) {
    const img = node('img', 'thumb')
    img.alt = ''
    img.loading = 'lazy'
    img.decoding = 'async'
    img.onerror = () => img.remove()
    img.src = item.thumbnail
    cover.append(img)
  }
  return cover
}

function collectionContent(item) {
  const cover = collectionPoster(item)
  const label = state.page.channelTab === 'podcasts' ? 'Podcast'
    : item.id.startsWith('RD') ? 'Mix' : album(item.id) ? 'Album' : 'Playlist'
  const badge = node('span', 'collection-type', item.format || label)
  if (state.section === 'home' || state.section === 'search') badge.append(glyph(label === 'Mix' ? 'music' : 'queue'))
  cover.append(badge)
  const copy = node('span', 'item-copy')
  copy.append(node('span', 'item-title', item.title || label))
  if (item.author) copy.append(node('span', 'item-subtitle', item.author))
  return [cover, copy]
}

function collectionTile(item) {
  const button = node('button', 'tile collection')
  const publicList = state.section === 'home' || state.section === 'channel' || state.section === 'search'
  const source = publicList ? (state.connected ? 'home' : 'search') : state.tab
  const collection = { ...item, source }
  button.append(...collectionContent(collection))
  enableItemActions(button, () => collection)
  tapFeedback(button)
  button.addEventListener('click', event => {
    if (source === 'music' && !publicList && event.target.closest('.poster')) {
      return playQuickPlaylist(collection, false, button.querySelector('.collection-type'))
    }
    setSection('library', item.id, collection)
  })
  return button
}

const quickSection = $('#quick-section')
const quickRow = $('#quick-row')
const quickMenus = new WeakMap()
let renderedQuick = []
const quick = createQuickSync(api, () => {
  if (state.page === homePage) drawQuickLinks()
  if (actions.open && selectedItem) updateQuickToggle(selectedItem)
  if (ui.saveDialog.open) editor.syncQuick()
}, notify)
const reorder = quickDrag(quickRow, {
  hold: card => quickMenus.get(card)?.(),
  move(from, to) {
    const ordered = renderedQuick.slice()
    const [item] = ordered.splice(from, 1)
    const before = ordered[to] ? shortcutId(ordered[to]) : null
    quick.edit({ action: 'move', item, before })
  },
  release: () => drawQuickLinks()
})
addRailControls(quickSection.querySelector('.section-heading'), quickRow)

let quickRequest
function startRadio(track, button) {
  const item = { id: 'RD' + track.id, source: 'music', seed: track.id, title: 'Radio · ' + songLabel(track).title }
  return playQuickPlaylist(item, false, button, track)
}

async function playQuickPlaylist(item, shuffle, button, seed = null) {
  if (button.hasAttribute('aria-busy')) return
  quickRequest?.abort()
  const request = new AbortController()
  quickRequest = request
  button.setAttribute('aria-busy', 'true')
  const symbol = button.firstChild
  const spinner = glyph('loading')
  button.prepend(spinner)
  symbol?.remove()
  if (seed) notify('Preparo la radio…')
  // Give WebKit the initial play gesture before waiting for the playlist.
  if (isIOS && !ui.audio.hasAttribute('src')) {
    ui.audio.play().catch(() => {})
    ui.audio.pause()
  }
  try {
    const items = await quickTracks(item, path => api(path, { signal: request.signal }), limit)
    if (request.signal.aborted) return
    const tracks = seed ? radioTracks(seed, items) : items
    if (!tracks.length) return notify(seed ? 'Radio non disponibile per questo brano.' : 'Nessun contenuto riproducibile in questa playlist.')
    quickRequest = null
    positions.remember(tracks)
    const playlist = { id: item.id, title: item.title || 'Playlist' }
    const now = state.now
    if (seed && queue.repeat === 'one') queue.repeat = 'off'
    if (seed && now?.item.id === seed.id && now.mediaStarted && !now.finished && !activeMedia().error) {
      // Keep playing without opening a second stream or seeking back to zero.
      queue.replace(tracks.map(item => positions.classified(item)), false)
      queue.playlist = playlist
      setCurrentOrder(queue.items.shift().order)
      recent.length = 0
      renderQueue()
      if (activeMedia().paused) resumePlayback()
    } else {
      const mode = item.source === 'music' || item.fromMusic ? 'audio' : 'video'
      playSelection(shuffle, tracks, playlist, mode)
    }
    if (seed) notify(item.title + ' · ' + (tracks.length - 1) + ' in coda')
  } catch (error) {
    if (!request.signal.aborted) notify(error.message)
  } finally {
    if (quickRequest === request) quickRequest = null
    spinner.remove()
    if (symbol) button.prepend(symbol)
    button.removeAttribute('aria-busy')
  }
}

function drawQuickLinks() {
  const home = state.page === homePage
  watchQuickLinks()
  if (reorder.active()) return
  const entries = home ? quick.entries() : []
  if (entries.length === renderedQuick.length && entries.every((item, i) => item === renderedQuick[i])) return
  const scroll = quickRow.scrollLeft
  const previous = new Map(renderedQuick.map((item, i) => [item, quickRow.children[i]]))
  renderedQuick = entries
  quickSection.hidden = !entries.length
  if (state.connected) loadAvatars(entries.filter(item => item.kind === 'video' && resumePosition(item)))
  quickRow.replaceChildren(...entries.map(item => {
    const existing = previous.get(item)
    if (existing) return existing
    const playlist = item.kind === 'playlist'
    const card = node('div', 'quick-card')
    const open = node('button', 'quick-open')
    const poster = playlist ? playlistPoster(item) : videoPoster(item, 'mqdefault', true)
    const title = item.title || (playlist ? 'Playlist' : 'Video YouTube')
    open.setAttribute('aria-label', (playlist ? 'Apri playlist ' : 'Riproduci ') + title)
    open.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight')
    open.append(poster)
    quickMenus.set(card, enableItemActions(open, () => item, true))
    tapFeedback(open)
    open.addEventListener('click', () => {
      if (!playlist) return playItem(item)
      setSection('library', item.id, item.source === 'library' ? null : item)
    })
    card.append(open)
    if (playlist) {
      // Give playlists without artwork a stable colour even after reordering.
      let hue = 0
      for (const char of item.id) hue = (hue * 31 + char.charCodeAt(0) * 137) % 360
      poster.style.setProperty('--cover-hue', hue + 'deg')
      const buttons = node('div', 'quick-controls')
      buttons.append(icon('play', 'Riproduci ' + title, event => playQuickPlaylist(item, false, event.currentTarget)),
        icon('shuffle', 'Mescola ' + title, event => playQuickPlaylist(item, true, event.currentTarget)))
      card.append(buttons)
    }
    return card
  }))
  // Don't let scroll snap follow a moved cover on other devices.
  quickRow.scrollLeft = scroll
}

function watchQuickLinks() {
  quick.show(!document.hidden && (state.page === homePage || (actions.open && !quickToggle.hidden) || ui.saveDialog.open))
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) reorder.cancel()
  watchQuickLinks()
})
window.addEventListener('online', quick.resume)
window.addEventListener('pageshow', quick.resume)

function feedTile(item) {
  return item.kind === 'playlist' ? collectionTile(item) : resultRow(item, { tile: state.section !== 'channel' })
}

let taste
function recordMusic(now, skipped = false) {
  if (now !== state.now || now.musicRecorded || !now.item.fromMusic || now.progressKey !== positions.key || activeMedia().error) return
  const signal = musicSignal(state.playableSeconds, currentDuration(), skipped)
  if (!signal) return
  taste.record(now.item, signal)
  now.musicRecorded = true
}

// Only count suggestions that actually entered the viewport. Background tab
// preloading and the unseen end of a horizontal row must not exhaust the pool.
const musicExposure = new IntersectionObserver(entries => {
  for (const { target, intersectionRatio } of entries) {
    if (intersectionRatio < 0.5 || !target.isConnected) continue
    musicExposure.unobserve(target)
    taste.record(target.track, 'shown')
  }
}, { threshold: 0.5 })

function musicStations(items) {
  if (!items.length) return
  const group = node('section', 'music-stations')
  const header = node('div', 'section-heading')
  header.append(node('h2', 'item-copy', 'Mix e radio'))
  const grid = node('div', 'rail station-grid')
  addRailControls(header, grid)
  group.append(header)
  for (const item of items) {
    const collection = { ...item, source: 'music' }
    const card = node('article', 'station')
    const open = node('button', 'station-open')
    const label = item.discovery === 'youtube' ? 'YouTube Music' : ''
    const type = label || (item.station ? 'Radio' : item.id.startsWith('RD') ? 'Mix' : 'Playlist')
    if (label) {
      card.dataset.discovery = item.discovery
      open.title = 'Il mix originale di YouTube Music'
    }
    open.setAttribute('aria-label', 'Apri ' + type + ' · ' + item.title)
    const cover = collectionPoster(collection)
    const image = cover.querySelector('img')
    if (image) {
      image.loading = 'eager'
      image.addEventListener('load', () => {
        card.style.setProperty('--artwork', 'url(' + JSON.stringify(image.currentSrc) + ')')
      })
    }
    const copy = node('span', 'item-copy')
    copy.append(node('span', 'station-type', type), node('strong', 'item-title', item.title))
    if (item.author) copy.append(node('span', 'item-subtitle', item.author))
    open.append(cover, copy)
    enableItemActions(open, () => collection)
    tapFeedback(open)
    open.addEventListener('click', event => {
      if (cover.contains(event.target)) return play.click()
      setSection('library', item.id, collection)
    })
    const play = icon('play', 'Riproduci ' + type + ' · ' + item.title, () => playQuickPlaylist(collection, false, play))
    card.append(open, play)
    grid.append(card)
  }
  group.append(grid)
  ui.list.append(group)
}

async function showSongReleases(list) {
  const cards = [...list.children].map(row => {
    const line = node('span', 'song-edition')
    line.setAttribute('aria-busy', 'true')
    row.querySelector('.item-copy').append(line)
    return { id: row.track.id, line }
  })
  const ids = cards.map(card => card.id)
  const data = await api('/music/releases', { method: 'POST', body: { ids } }).catch(() => [])
  for (const { id, line } of cards) {
    const info = Array.isArray(data) && data.find(item => item.id === id)
    line.removeAttribute('aria-busy')
    const date = info?.date || info?.videoDate
    const format = info?.videoDate ? 'Video' : info?.format || 'Brano'
    const when = date ? node('time', '', date.length === 4 ? date : releaseDate.format(new Date(date)))
      : node('span', '', 'Data n.d.')
    if (date) when.dateTime = date
    if (info?.videoDate) line.title = 'Data di pubblicazione del video su YouTube'
    line.append(node('strong', '', format), info?.videoDate ? ' del ' : ' · ', when)
  }
}

function musicSongs(tracks) {
  if (!tracks.length) return
  const group = node('section', 'music-row')
  const header = node('div', 'section-heading')
  header.append(node('h2', 'item-copy', 'Brani per te'))
  if (tracks.length > 1) {
    const play = icon('play', 'Riproduci tutti i brani', () => playSelection(false, tracks))
    play.append(node('span', '', 'Riproduci'))
    header.append(play, icon('shuffle', 'Mescola i brani', () => playSelection(true, tracks)))
  }
  const list = node('div', 'song-list')
  for (const item of tracks) {
    const row = resultRow(item, { song: true })
    list.append(row)
    musicExposure.observe(row)
  }
  group.append(header, list)
  if (tracks.length > 6) {
    const more = node('button', 'more-songs')
    function expand(open) {
      more.setAttribute('aria-expanded', String(open))
      more.textContent = open ? 'Mostra meno' : 'Mostra tutti i ' + tracks.length + ' brani'
      list.classList.toggle('show-all', open)
    }
    expand(!!state.page.allSongs)
    more.onclick = () => {
      state.page.allSongs = !state.page.allSongs
      expand(state.page.allSongs)
      if (!state.page.allSongs) more.scrollIntoView({ block: 'nearest' })
    }
    group.append(more)
  }
  ui.list.append(group)
  showSongReleases(list)
}

function collectionRail(items, title, className) {
  const group = node('section', className)
  const header = node('div', 'section-heading')
  header.append(node('h2', 'item-copy', title))
  const rail = node('div', 'rail')
  rail.append(...items.map(collectionTile))
  addRailControls(header, rail)
  group.append(header, rail)
  return group
}

// Keep Music context on queued items and on collections reopened via Rapidi.
function forCurrentView(item) {
  const collection = state.page.collection
  if (collection?.id.startsWith('OLAK') && !item.author) item = { ...item, author: collection.author }
  return state.tab === 'music' || collection?.source === 'music' || collection?.fromMusic
    ? { ...item, fromMusic: true } : item
}

function showFeed(data) {
  status(ui.status)
  const page = state.page
  if (page.section === 'search' && page.filter === 'channel' && !data.direct) {
    for (const item of data.items) {
      if (item.kind !== 'channel' || page.seen.has(item.id)) continue
      page.seen.add(item.id)
      const open = follows.channelButton(item)
      open.classList.add('channel-result')
      ui.list.append(open)
    }
    if (!page.seen.size && !data.next) status(ui.status, 'Nessun canale trovato.')
    return
  }
  const music = state.section === 'music'
  const fromMusic = state.tab === 'music'
  const fresh = item => {
    if (page === homePage && positions.watched(item)) return false
    const key = (item.kind || 'video') + ':' + item.id
    if (page.seen.has(key)) return false
    page.seen.add(key)
    return true
  }
  // Copy the playback origin onto queue entries, leaving cached feeds untouched.
  const entriesForTab = items => items.filter(fresh).map(forCurrentView)
  if (music) {
    const records = taste.active()
    // Preserve the order on Back. New listens and explicit feedback still apply.
    data.exposures ??= records.filter(row => row.action === 'shown')
    const signals = [...data.exposures, ...records.filter(row => row.action !== 'shown')]
    const tracks = entriesForTab(personalTracks(data.candidates || [], signals, positions))
    state.items.push(...tracks)
    musicSongs(tracks)
    musicStations(entriesForTab(data.highlights || []))
    const playlists = entriesForTab((data.shelves || []).flatMap(row => row.items).filter(item => item.kind === 'playlist'))
    if (playlists.length) ui.list.append(collectionRail(playlists, 'Playlist', 'music-row'))
    if (!ui.list.childElementCount) status(ui.status, 'Nessuna proposta musicale disponibile. Aggiorna Music per riprovare.')
    return
  }
  const rows = (data.shelves || [data]).map(row => ({ ...row, items: entriesForTab(row.items) }))
  const videos = rows.flatMap(row => row.items.filter(item => item.kind !== 'playlist'))
  if (!fromMusic) rememberProgress(videos, quickRow)
  state.items.push(...videos)
  const tiles = rows.flatMap(row => row.collections && row.items.length > 1
    ? [collectionRail(row.items, row.title || 'Mix e playlist', 'home-collections')]
    : row.items.map(feedTile))
  const initial = !ui.list.childElementCount
  if (initial) {
    const cover = tiles[0]?.querySelector('img')
    if (cover) {
      cover.fetchPriority = 'high'
      cover.loading = 'eager'
    }
  }
  ui.list.append(...tiles)
  if (state.connected) loadAvatars(videos)
  if (!page.seen.size && page.section === 'search') status(ui.status, 'Nessun risultato.')
  else if (!page.seen.size && !data.next) status(ui.status, page.source === 'subscriptions'
    ? 'Nessun video disponibile dai canali a cui sei iscritto.' : 'YouTube non ha proposto contenuti. Riprova più tardi.')
}

async function reorderPlaylist(item, target) {
  const list = state.currentList
  if (!list || !Number.isInteger(target?.position) || state.reordering) return
  state.reordering = true
  try {
    await api('/library/playlists/' + list + '/items/' + encodeURIComponent(item.entryId), {
      method: 'PUT', body: { position: target.position }
    })
    libraryChanged(list)
    notify('Ordine della playlist aggiornato')
  } catch (error) { notify(error.message) }
  finally { state.reordering = false }
}

function collectionTools(response) {
  const page = state.page
  const id = page.listId
  const search = node('input')
  const noMatches = node('p', 'muted', 'Nessun video corrispondente tra quelli caricati.')
  noMatches.hidden = true
  search.type = 'search'
  search.placeholder = id ? 'Cerca video' : 'Cerca tra i video caricati'
  search.setAttribute('aria-label', id ? 'Cerca video tra quelli caricati' : search.placeholder)
  const sort = id ? node('select') : node('div', 'choices')
  if (!id) sort.setAttribute('role', 'group')
  sort.setAttribute('aria-label', 'Ordina video')
  for (const [label, value] of [['Ordine originale', ''], ['Titolo A–Z', 'title'], ['Canale A–Z', 'author'], ['Durata crescente', 'duration']]) {
    if (id) {
      sort.append(new Option(label, value))
      continue
    }
    const option = node('label', '', label)
    const radio = node('input')
    radio.type = 'radio'
    radio.name = 'library-order'
    radio.value = value
    radio.checked = !value
    option.prepend(radio)
    sort.append(option)
  }
  const orderLabel = node('span')
  function apply() {
    const filter = search.value.toLowerCase().trim()
    const field = id ? sort.value : sort.querySelector(':checked').value
    if (id) orderLabel.textContent = { title: 'Titolo', author: 'Canale', duration: 'Durata' }[field] || 'Ordina'
    const rows = [...ui.list.children].filter(row => row.track)
    const order = new Map(state.items.map((item, index) => [item, index]))
    rows.sort((a, b) => {
      if (!field) return order.get(a.track) - order.get(b.track)
      if (field === 'duration') return (a.track.duration || 0) - (b.track.duration || 0)
      return (a.track[field] || '').localeCompare(b.track[field] || '', 'it')
    })
    for (const row of rows) {
      row.hidden = ![row.track.title, row.track.author].join(' ').toLowerCase().includes(filter)
      const handle = row.querySelector('.move-handle')
      if (handle) handle.hidden = !!(field || filter)
    }
    if (field || page.sorted) ui.list.append(...rows)
    page.sorted = !!field
    page.selection = rows.filter(row => !row.hidden).map(row => row.track)
    noMatches.hidden = !filter || !!page.selection.length
    $('#list-actions').hidden = (id ? state.items : page.selection).length < 2
    $('#play-all').disabled = !page.selection.length
    $('#mix-all').disabled = page.selection.length < 2
  }
  page.applyFilters = search.oninput = sort.onchange = apply
  if (!id) {
    libraryTools.append(search, sort, noMatches)
    return
  }
  const find = node('label', 'playlist-search')
  find.append(glyph('search'), search)
  const order = node('label', 'playlist-order')
  order.append(glyph('sort'), orderLabel, glyph('down'), sort)
  libraryTools.append(find, order, noMatches)
  playlistManagement(response, page)
}

function playlistManagement(response, page) {
  const id = page.listId
  const management = $('#playlist-management')
  const download = icon('download', downloadLabel(id), () => downloads.chooseGroup({
    source: 'library', ...page.collection, id, kind: 'playlist', title: ui.title.textContent || response.title || 'Playlist'
  }))
  download.id = 'download-playlist'
  download.setAttribute('aria-haspopup', 'dialog')
  management.append(download)
  if (response.editable) {
    const { title, description, privacy } = response
    const list = { id, title, description, privacy }
    const menu = $('#playlist-menu')
    const more = icon('more', 'Gestisci playlist', () => showActionMenu(menu, more))
    more.setAttribute('aria-haspopup', 'dialog')
    more.setAttribute('aria-controls', menu.id)
    management.append(more)
    $('#playlist-edit').onclick = () => { menu.close(); editor.edit(list) }
    $('#playlist-delete').onclick = () => { menu.close(); editor.destroy(list) }
  } else if (!['WL', 'LL'].includes(id) && !id.startsWith('RD')) {
    let saved = response.saved ?? (!page.collection || page.collection.source === 'library')
    function updateSaved() {
      toggle.title = saved ? 'Rimuovi dalla raccolta' : 'Salva nella raccolta'
      toggle.setAttribute('aria-label', toggle.title)
      toggle.classList.toggle('saved', saved)
    }
    const toggle = icon('save', 'Salva nella raccolta', async () => {
      toggle.disabled = true
      try {
        const result = await api('/library/playlists/' + id + '/saved', { method: 'PUT', body: { saved: !saved } })
        saved = response.saved = result.saved
        updateSaved()
        previews.delete('/library/playlists')
        for (const view of stacks.account) if (!view.listId) delete view.responses
        notify(saved ? 'Playlist salvata' : 'Rimossa dalla raccolta')
      } catch (error) { notify(error.message) }
      finally { toggle.disabled = false }
    })
    updateSaved()
    management.append(toggle)
  }
}

function historyTools(response) {
  async function modify(action) {
    const clear = action === 'clear'
    if (clear && !confirm('Cancellare tutta la cronologia visualizzazioni dell’account YouTube su tutti i dispositivi? L’operazione è definitiva.')) return
    try {
      await api('/library/history', { method: 'POST', body: { action, confirm: clear } })
      if (clear) forgetViews()
      else refreshHistory()
      notify(clear ? 'Cronologia cancellata' : action === 'pause' ? 'Cronologia sospesa' : 'Cronologia riattivata')
    } catch (error) { notify(error.message) }
  }
  if (response.paused != null) {
    tool(response.paused ? 'Riattiva cronologia' : 'Sospendi cronologia', () => modify(response.paused ? 'resume' : 'pause'))
  }
  if (response.canClear) tool('Cancella cronologia', () => modify('clear')).classList.add('danger')
}

function refreshHistory() {
  previews.delete('/library/history')
  for (const page of stacks.account) if (page.section === 'history') {
    firstPages.delete(page)
    delete page.responses
  }
  if (['history', 'account'].includes(state.section)) drawView()
}

function forgetViews(id) {
  if (!id) {
    positions.local.clear()
    positions.remote.clear()
  } else {
    positions.local.delete(id)
    positions.remote.delete(id)
  }
  positions.persist()
  refreshHistory()
}

async function removeView(item) {
  if (!confirm('Rimuovere questo video dalla cronologia di YouTube?')) return
  try {
    await api('/library/history/' + item.id, { method: 'DELETE' })
    forgetViews(item.id)
    notify('Rimosso dalla cronologia')
  } catch (error) { notify(error.message) }
}

async function removeLiked(item) {
  try {
    await api('/videos/' + item.id + '/like', { method: 'POST', body: { rating: 'none' } })
    if (state.now?.item.id === item.id) {
      $('#video-like').setAttribute('aria-pressed', 'false')
      $('#video-like').title = 'Mi piace'
    }
    libraryChanged('LL')
    notify('Mi piace rimosso')
  } catch (error) { notify(error.message) }
}

async function removeLater(item) {
  try {
    await api('/library/playlists/WL/videos/' + item.id, { method: 'DELETE' })
    libraryChanged('WL')
    notify('Rimosso da Guarda più tardi')
  } catch (error) { notify(error.message) }
}

function displayPage(response, append) {
  status(ui.status)
  if (response.playlists) {
    if (!append && !response.playlists.length && !response.next) status(ui.status, 'Nessuna playlist restituita da YouTube.')
    const rows = []
    for (const item of response.playlists) {
      if (state.page.seen.has(item.id)) continue
      state.page.seen.add(item.id)
      rows.push(playlistRow(item))
    }
    ui.list.append(...rows)
  } else {
    if (response.title || state.page.collection) ui.title.textContent = state.page.collection?.title || response.title
    if (!append && !response.items.length && !response.next) status(ui.status, 'Nessun risultato.')
    const items = response.items.map(forCurrentView)
    if (state.tab !== 'music') positions.remember(items)
    state.items.push(...items)
    $('#list-actions').hidden = state.items.length < 2
    if (response.next || state.items.length > limit) {
      status(ui.status, 'Riproduzione in serie sui primi ' + Math.min(limit, state.items.length) + ' contenuti caricati.')
    }
    if (!append) {
      collectionTools(response)
      if (state.section === 'history') historyTools(response)
    }
    ui.list.append(...items.map(item => resultRow(item, { removable: response.editable })))
    state.page.applyFilters?.()
  }
}

function pagePath(page) {
  if (page.section === 'channel') return '/channels/' + encodeURIComponent(page.channel.id) + '/' + page.channelTab
  if (page.section === 'music' || page.section === 'home') return '/feeds/' + (page.source || page.section)
  if (page.section === 'search') return '/search'
  if (page.section === 'history') return '/library/history'
  return page.listId ? playlistPath(page.listId, page.collection?.source) : '/library/playlists'
}

function pageUrl(page, cursor) {
  const params = new URLSearchParams()
  if (page.query) params.set('q', page.query)
  if (page.filter === 'video') {
    if (page.date && page.date !== 'all') params.set('date', page.date)
    if (page.duration && page.duration !== 'all') params.set('duration', page.duration)
  }
  if (page.section === 'search' && page.query && page.filter) params.set('type', page.filter)
  if (page.collection?.seed) params.set('seed', page.collection.seed)
  if (cursor) params.set('cursor', cursor)
  return pagePath(page) + (params.size ? '?' + params : '')
}

// A history entry may still be loading when the user leaves. Share its first
// request with a returning gesture, without touching the displayed page.
const firstPages = new WeakMap()
function firstPage(page, url, refresh = false) {
  const saved = firstPages.get(page)
  if (!refresh && saved?.url === url) return saved.request
  const request = api(url).catch(error => {
    if (firstPages.get(page)?.request === request) firstPages.delete(page)
    throw error
  })
  firstPages.set(page, { url, request })
  return request
}

function prepareHistoryPage(page) {
  if (page === state.page || !state.connected || page.section === 'briefing') return
  if (page.section === 'account') {
    for (const path of ['/library/history', '/library/playlists']) preview(path).catch(() => {})
  } else if (page.section === 'home' || page.section === 'music') {
    preview(pagePath(page)).catch(() => {})
  } else if (!page.responses && (page.section !== 'search' || page.query)) {
    firstPage(page, pageUrl(page)).catch(() => {})
  }
}

// The server issues single-use cursors. Keep a pending page with its parent
// response so switching tabs midway cannot consume that cursor twice.
const continuations = new WeakMap()
const recovering = new WeakMap()
function loadContinuation(page, cursor) {
  const pages = page.responses
  const previous = pages.at(-1)
  if (!continuations.has(previous)) {
    const first = pageUrl(page)
    const next = pageUrl(page, cursor)
    const request = readPage(cursor, token => api(token ? next : first)).then(response => {
      // Feeds, searches and the playlist index already filter seen IDs.
      if (page.section === 'channel' || page.section === 'history' || page.listId) {
        const keep = response.restarted ? skipLoaded(pages) : recovering.get(previous)
        if (keep) {
          const field = response.posts ? 'posts' : 'items'
          response[field] = response[field].filter(keep)
          recovering.set(response, keep)
        }
      }
      return response
    }).catch(error => {
      continuations.delete(previous)
      throw error
    })
    continuations.set(previous, request)
  }
  return continuations.get(previous)
}

const moreStatus = $('#more-status')
let stopPaging
function pagination(next, retry = false) {
  stopPaging?.()
  state.libraryNext = next || null
  ui.loadMore.hidden = !retry
  moreStatus.replaceChildren()
  moreStatus.hidden = !next || retry
  if (moreStatus.hidden) return
  // Sparse filters may leave the sentinel visible across many pages.
  const delay = state.page.emptyPages >= 2 ? Math.min(3000, 400 * state.page.emptyPages) : 0
  stopPaging = watchEnd(moreStatus, () => drawView(next), { delay })
}

const briefing = briefingView({ api, list: ui.list, node, avatar, playItem, openChannel, durationText, notify,
  openPlaylist: row => setSection('library', row.id, {
    id: row.id, kind: 'playlist', title: row.name, author: row.channelName, thumbnail: row.avatar, source: 'home'
  })
})

function drawView(cursor = null, restore = false) {
  if (cursor) return renderView(cursor, restore)
  return showNavigation(() => renderView(cursor, restore))
}

async function renderView(cursor, restore) {
  const epoch = ++state.viewRequest
  const { page, section } = state
  const query = page.query
  if (!cursor && section === 'search') desktopHeader()
  const feed = section === 'home' || section === 'music'
  if (feed || section === 'search') ui.refresh.hidden = true
  pagination(null)
  const searchResults = section === 'search' && !!query
  if (!cursor) {
    briefing.leave()
    musicExposure.disconnect()
    reorder.cancel()
    drawQuickLinks()
    page.emptyPages = 0
    libraryTools.replaceChildren()
    $('#playlist-menu').close()
    $('#playlist-management').replaceChildren()
    if (section === 'library' && !page.listId) newPlaylistButton()
    if (page.source === 'subscriptions') tool('Canali seguiti', follows.show)
    ui.app.classList.toggle('search-results', searchResults)
    $('#search-filters').hidden = !searchResults
    const filters = $('#more-filters')
    filters.hidden = ['channel', 'playlist'].includes(page.filter)
    if (filters.hidden || !searchResults) filters.open = false
    for (const key of ['date', 'duration']) {
      const value = page.filter === 'video' && page[key] || 'all'
      for (const radio of $$('#search-' + key + ' input')) radio.checked = radio.value === value
    }
    filters.classList.toggle('filtered', !!filters.querySelector('input:checked:not([value=all])'))
    for (const button of $$('#search-filters button')) {
      button.setAttribute('aria-pressed', String(button.dataset.filter === (page.filter || 'all')))
    }
    if (feed && restore && page.responses) {
      // Revalidate silently. Adopt a refreshed first page on the next visit
      // only if it won't discard a scroll position or additional pages.
      const path = pagePath(page)
      const entry = previews.get(path)
      if (entry?.data && entry.loadedAt > page.loadedAt && !page.scroll && page.responses.length === 1) {
        page.responses = [entry.data]
        page.loadedAt = entry.loadedAt
      }
      if (!entry || entry.expires <= Date.now()) preview(path).catch(() => {})
    }
    if (!restore) {
      delete page.responses
      page.scroll = 0
      page.rails = []
    }
    page.seen = new Set()
    state.items = []
    $('#list-actions').hidden = true
    ui.list.classList.toggle('restored', restore && !!page.responses)
    ui.list.replaceChildren()
    $('#channel-header').hidden = section !== 'channel'
    if (section === 'channel') {
      ui.list.dataset.channelTab = page.channelTab
      channelHeader(page)
    } else {
      delete ui.list.dataset.channelTab
      $('#channel-header').replaceChildren()
    }
    ui.title.textContent = ''
  }
  status(ui.status)
  if (section === 'briefing') return briefing.enter()
  if (section === 'downloads') {
    downloads.render()
    return downloads.refresh().catch(() => status(ui.status, 'Download non accessibili in questo browser.', true))
  }
  if (section === 'account') return drawAccount(epoch, !restore)
  if (section === 'search' && !query) return showRecentSearches()
  if (!searchResults && section !== 'channel' && page.collection?.source !== 'search' && !state.connected) {
    const messages = {
      home: 'Collega YouTube per vedere i video consigliati e le tue iscrizioni.',
      music: 'Collega YouTube per scoprire brani, mix e playlist per te.'
    }
    status(ui.status, messages[section] || 'Collega il tuo account YouTube per vedere la libreria.')
    const button = node('button', 'text-button', 'Apri account YouTube')
    button.addEventListener('click', openAccount)
    ui.list.append(button)
    return
  }
  const display = feed || searchResults ? showFeed : section === 'channel' ? displayChannel : displayPage
  if (restore && page.responses) {
    page.responses.forEach((response, i) => display(response, i > 0))
    pagination(page.responses.at(-1)?.next)
    return
  }
  const placeholders = loadingCards(loadingLayout(page), Boolean(cursor))
  ui.list.append(...placeholders)
  try {
    const path = pagePath(page)
    const response = cursor ? await loadContinuation(page, cursor)
      : feed ? await preview(path, !restore) : await firstPage(page, pageUrl(page), !restore)
    if (epoch !== state.viewRequest) return
    for (const placeholder of placeholders) placeholder.remove()
    status(ui.status)
    if (!cursor) {
      firstPages.delete(page)
      page.loadedAt = previews.get(path)?.loadedAt ?? Date.now()
      page.responses = []
    }
    const before = ui.list.childElementCount
    page.responses.push(response)
    display(response, Boolean(cursor))
    page.emptyPages = ui.list.childElementCount > before ? 0 : page.emptyPages + 1
    pagination(response.next)
  } catch (error) {
    if (epoch === state.viewRequest) {
      for (const placeholder of placeholders) placeholder.remove()
      if (needsYouTubeAccess(error)) showYouTubeRenewal()
      else if (cursor) pagination(cursor, true)
      else {
        status(ui.status, error.message, true)
        ui.refresh.hidden = false
      }
    }
  }
}

ui.loadMore.addEventListener('click', () => {
  if (state.libraryNext) drawView(state.libraryNext)
})

// Keep searches in this page only. Nothing is written to the browser's storage.
let recentSearches = []
function showRecentSearches() {
  if (!recentSearches.length) {
    status(ui.status, 'Cerca un titolo, un artista o incolla un link YouTube.')
    return
  }
  ui.title.textContent = 'Ricerche recenti'
  for (const query of recentSearches) {
    const row = node('div', 'result recent')
    const button = node('button', 'item-main')
    button.append(glyph('clock'), node('span', 'item-title', query))
    button.addEventListener('click', () => search(query))
    row.append(button, icon('close', 'Dimentica ' + query, () => {
      recentSearches = recentSearches.filter(text => text !== query)
      drawView()
    }))
    ui.list.append(row)
  }
}

function search(query, filter = 'all') {
  const fromPlayer = state.expanded
  closeSuggestions()
  const newSearch = state.section === 'search' && state.page.query && query && query !== state.page.query
  if (state.section !== 'search' || fromPlayer || newSearch) {
    // The input already contains the new query. Save the previous results
    // with their own text and scroll position when adding a history entry.
    if (state.section === 'search') ui.query.value = state.page.query || ''
    if (query && visibleItem({ title: query })) recentSearches = [query, ...recentSearches.filter(text => text !== query)].slice(0, 6)
    ui.query.blur()
    pushPage({ section: 'search', query, filter })
    return
  }
  state.page.filter = filter
  state.page.draft = query
  ui.query.value = query
  state.page.query = query
  state.page.scroll = 0
  browseScroll().scrollTo({ top: 0 })
  if (query) {
    ui.query.blur()
    if (visibleItem({ title: query })) recentSearches = [query, ...recentSearches.filter(text => text !== query)].slice(0, 6)
  }
  drawView()
}
const suggestions = $('#suggestions')
let suggestTimer
let suggestRequest
function closeSuggestions() {
  clearTimeout(suggestTimer)
  suggestRequest?.abort()
  suggestions.hidden = true
  suggestions.replaceChildren()
}

function updateSuggestions() {
  closeSuggestions()
  const query = ui.query.value.trim()
  if (!query) {
    if (state.page.query && !desktop.matches) search('')
    return
  }
  if (/https?:\/\/|youtu(?:be\.com|\.be)\//i.test(query)) return
  if (!desktop.matches) browseScroll().scrollTo({ top: 0 })
  const local = recentSearches.filter(text => text.toLowerCase().startsWith(query.toLowerCase()))
  function render(matches) {
    const rows = [...new Set([...local, ...matches])].slice(0, 8).map(text => {
      const row = node('div', 'result recent')
      const button = node('button', 'item-main')
      button.append(glyph(local.includes(text) ? 'clock' : 'search'), node('span', 'item-title', text))
      button.addEventListener('click', () => search(text))
      row.append(button, icon('first', 'Completa con ' + text, () => {
        ui.query.value = text
        ui.query.focus()
        updateSuggestions()
      }))
      return row
    })
    suggestions.replaceChildren(...rows)
    suggestions.hidden = !rows.length
  }
  render([])
  suggestTimer = setTimeout(async () => {
    const request = suggestRequest = new AbortController()
    try {
      const result = await api('/search/suggestions?q=' + encodeURIComponent(query), { signal: request.signal })
      if (!request.signal.aborted && (desktop.matches || state.section === 'search') && ui.query.value.trim() === query) render(result.suggestions)
    } catch { /* Local matches and the submit button still work offline. */ }
  }, 210)
}
ui.query.addEventListener('input', updateSuggestions)
ui.query.addEventListener('focus', () => {
  if (ui.query.value.trim()) updateSuggestions()
})
for (const button of $$('#search-filters button')) {
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return
    search(state.page.query, button.dataset.filter)
  })
}
for (const key of ['date', 'duration']) {
  $('#search-' + key).onchange = () => {
    state.page.date = $('#search-date :checked').value
    state.page.duration = $('#search-duration :checked').value
    search(state.page.query, 'video')
  }
}
ui.search.addEventListener('submit', event => {
  event.preventDefault()
  search(ui.query.value.trim())
})

async function removeFromPlaylist(item) {
  const playlist = state.currentList
  if (!playlist || !confirm('Rimuovere questo video dalla playlist YouTube?')) return
  try {
    await api('/library/playlists/' + encodeURIComponent(playlist) + '/items/' + encodeURIComponent(item.entryId), { method: 'DELETE' })
    libraryChanged(playlist)
  } catch (error) { status(ui.status, error.message, true) }
}

const actions = $('#item-actions')
const quickToggle = $('#quick-toggle')
actions.addEventListener('close', watchQuickLinks)
ui.saveDialog.addEventListener('close', watchQuickLinks)
let selectedItem
// Ignore the click synthesized when a long press ends over a menu action.
// Only act on a fresh pointer gesture or a keyboard activation.
let awaitingRelease = false
actions.addEventListener('pointerdown', () => { awaitingRelease = false }, true)
actions.addEventListener('click', event => {
  if (!awaitingRelease || !event.detail) return
  event.preventDefault()
  event.stopImmediatePropagation()
}, true)

function isQuick(item) {
  return quick.entries().some(other => sameShortcut(item, other))
}

function setQuick(item, add) {
  if (!quick.edit({ action: add ? 'add' : 'remove', item: positions.classified(item) })) return false
  if (add) quickRow.scrollLeft = 0
  return true
}

function updateQuickToggle(item) {
  // Collections and disconnected accounts have no YouTube playlist picker.
  quickToggle.hidden = item.kind !== 'playlist' && state.connected
  if (quickToggle.hidden) return
  const pinned = isQuick(item)
  quickToggle.querySelector('span').textContent = pinned ? 'Rimuovi da Rapidi' : 'Aggiungi a Rapidi'
  quickToggle.classList.toggle('pinned', pinned)
}

function enableItemActions(element, getItem, reorderable = false) {
  if (!element.hasAttribute('aria-controls')) element.setAttribute('aria-controls', actions.id)
  element.setAttribute('aria-haspopup', 'dialog')
  let press
  let suppressClick = false
  function cancel() {
    if (!press) return
    clearTimeout(press.timer)
    clearTimeout(press.feedback)
    element.classList.remove('holding')
    press = null
  }
  function open(point, anchor = element) {
    cancel()
    const item = getItem()
    if (actions.open && anchor.getAttribute('aria-expanded') === 'true') return actions.close()
    if (!item || state.offline || actions.open || !element.isConnected) return
    cancelPull()
    selectedItem = item
    const playlist = item.kind === 'playlist'
    updateQuickToggle(item)
    const editable = !playlist && state.currentList && item.entryId && state.items.includes(item) && state.page.responses?.[0]?.editable
    $('#remove-list-video').hidden = $('#move-list-video').hidden = !editable
    $('#choose-playlist').hidden = playlist
    $('#download-item').lastChild.textContent = playlist ? downloadLabel(item.id)
      : downloads.get(item.id) ? 'Scaricato' : 'Scarica'
    showWatchedButton($('#mark-watched'), item)
    $('#remove-history').hidden = !item.canRemoveHistory || !['history', 'account'].includes(state.section)
    $('#unlike-video').hidden = state.currentList !== 'LL' || !state.items.includes(item)
    $('#remove-later').hidden = state.currentList !== 'WL' || !state.items.includes(item)
    $('#open-list').hidden = !playlist
    const music = !playlist && item.fromMusic && item.author && state.connected
    $('#start-radio').hidden = playlist || !state.connected || !positions.isMusic(item)
    const reason = $('#music-reason')
    reason.hidden = !music || !item.reason
    reason.textContent = music && item.reason || ''
    const preference = music && musicPreference(taste.active(), item)
    for (const button of $$('[data-music-preference]')) {
      const action = button.dataset.musicPreference
      button.hidden = !music
      button.querySelector('span').textContent = preference === action
        ? 'Annulla preferenza musicale' : action === 'more' ? 'Più da questo artista' : 'Meno da questo artista'
    }
    $('#not-interested').hidden = playlist || !state.connected || !item.canDismiss
    awaitingRelease = anchor === element
    showActionMenu(actions, anchor, point)
    watchQuickLinks()
    suppressClick = anchor === element
  }
  element.addEventListener('pointerdown', event => {
    cancel()
    suppressClick = false
    if (reorderable || event.pointerType === 'mouse' || !event.isPrimary || event.button !== 0) return
    const x = event.clientX, y = event.clientY
    // Let a normal tap or scroll pass without flashing the hold indicator.
    const feedback = setTimeout(() => {
      if (!element.isConnected || actions.open) return cancel()
      element.classList.add('holding')
    }, 90)
    press = { x, y, feedback, timer: setTimeout(() => open({ clientX: x, clientY: y }), 500) }
  })
  element.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 8) cancel()
  })
  for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) element.addEventListener(type, cancel)
  element.addEventListener('contextmenu', event => {
    event.preventDefault()
    // Touch long presses already have a cancellable timer. A late native
    // contextmenu must not reopen the menu after a scroll or queue swipe.
    if (event.pointerType === 'touch' || event.sourceCapabilities?.firesTouchEvents || (reorderable && reorder.active())) return
    open(event)
  })
  element.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      open()
    }
  })
  element.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return
    event.preventDefault()
    event.stopImmediatePropagation()
    suppressClick = false
  }, true)
  return open
}

for (const el of [$('#queue-now'), $('#surface'), $('#song-info'), ui.nowTitle]) {
  enableItemActions(el, () => state.now?.item)
}
actions.querySelector('.action-list').addEventListener('click', event => {
  const button = event.target.closest('button')
  if (!button) return
  const item = selectedItem
  actions.close()
  if (queueDialog.open) queueDialog.close()
  if (button === quickToggle) {
    const add = !quickToggle.classList.contains('pinned')
    if (!setQuick(item, add)) return notify('Impossibile aggiornare i Rapidi.')
    notify(add ? 'Aggiunto a Rapidi' : 'Rimosso da Rapidi')
    return
  }
  if (button.id === 'download-item') return item.kind === 'playlist' ? downloads.chooseGroup(item) : downloads.choose(positions.classified(item))
  if (button.id === 'copy-link') return copyLink(item)
  if (button.id === 'open-list') return setSection('library', item.id, item.source === 'library' ? null : item)
  if (item.kind === 'playlist') return
  if (!state.connected) return openAccount()
  if (button.id === 'start-radio') return startRadio(item, button)
  if (button.dataset.musicPreference) {
    const action = button.dataset.musicPreference
    const change = musicPreference(taste.active(), item) === action ? 'reset' : action
    taste.record(item, change)
    if (state.section === 'music') drawView(null, true)
    notify(change === 'reset' ? 'Preferenza annullata' : 'Suggerimenti di Music aggiornati su questo dispositivo')
    return
  }
  if (button.id === 'mark-watched') return markWatched(item)
  if (button.id === 'remove-history') return removeView(item)
  if (button.id === 'unlike-video') return removeLiked(item)
  if (button.id === 'remove-later') return removeLater(item)
  if (button.id === 'not-interested') return dismissSuggestion(item)
  if (button.id === 'remove-list-video') return removeFromPlaylist(item)
  if (button.id === 'move-list-video') return choosePlaylist(item, { list: state.currentList, entry: item.entryId })
  if (button.id === 'choose-playlist') return choosePlaylist(item)
})

async function dismissSuggestion({ id }) {
  try {
    const response = await api('/videos/' + id + '/not-interested', { method: 'POST' })
    if (!response.sent) return notify('YouTube non offre questa opzione per il video.')
  } catch {
    return notify('YouTube non ha confermato la preferenza.')
  }

  // Remove the dismissed item from already loaded recommendations.
  const keep = item => item.id !== id
  for (const page of [homePage, stacks.music[0]]) {
    for (const response of page.responses || []) {
      if (response.candidates) response.candidates = response.candidates.filter(keep)
      for (const shelf of response.shelves || [response]) {
        shelf.items = shelf.items.filter(keep)
      }
    }
    previews.delete(pagePath(page))
  }
  if ((state.page === homePage || state.page === stacks.music[0]) && state.items.some(item => item.id === id)) {
    const rails = $$('#library-view .rail').map(rail => rail.scrollLeft)
    drawView(null, true)
    $$('#library-view .rail').forEach((rail, i) => { rail.scrollLeft = rails[i] || 0 })
  }
  const now = state.now
  if (now?.candidates?.some(item => item.id === id)) {
    now.candidates = now.candidates.filter(keep)
    refreshSuggestions(now)
  }
}

async function copyLink(item) {
  try {
    const base = item.kind === 'playlist' ? 'https://www.youtube.com/playlist?list=' : 'https://youtu.be/'
    await navigator.clipboard.writeText(base + item.id)
    notify('Link copiato')
  } catch { notify('Impossibile copiare il link.') }
}

$('#share-video').addEventListener('click', async () => {
  const item = state.now.item
  if (!navigator.share) return copyLink(item)
  try {
    await navigator.share({ title: item.title, url: 'https://youtu.be/' + item.id })
  } catch (error) {
    if (error.name !== 'AbortError') await copyLink(item)
  }
})

ui.savePlaylist.addEventListener('click', () => choosePlaylist(state.now.item))
const editor = playlistEditor({ node, api, notify, changed: libraryChanged, status, isQuick, setQuick })
$('#queue-save').onclick = () => choosePlaylist(queue.view(state.now).entries)
function choosePlaylist(item, source) {
  if (!state.connected) return openAccount()
  editor.choosePlaylist(item, source)
  watchQuickLinks()
}

function libraryChanged(id, deleted = false) {
  previews.delete('/library/playlists')
  for (const page of Object.values(stacks).flat()) {
    if (page.section !== 'library' || (page.listId && page.listId !== id)) continue
    firstPages.delete(page)
    delete page.responses
  }
  if (deleted && state.currentList === id) {
    stacks[state.tab].pop()
    visitPage(-1)
  } else if (state.section === 'account' || (state.section === 'library' && (!state.currentList || state.currentList === id))) {
    drawView()
  }
}

async function refreshConnection(reset = false, connection = null) {
  connection ??= await api('/account')
  const key = connection.progressKey || (connection.connected ? 'connected' : 'guest')
  if (state.now?.restored && state.progressKey !== key) closePlayer()
  if (reset || state.connected !== connection.connected || state.name !== connection.name || state.progressKey !== key) {
    state.progressKey = key
    taste = musicMemory(key)
    quick.connect('openyt-quick-' + key)
    positions.open(key)
    markingWatched.clear()
    $('#brief-dialog').close()
    previews.clear()
    follows.reset()
    channelByVideo.clear()
    pendingAvatars.clear()
    if (connection.connected) preloadTabs()
    recentSearches = []
    for (const page of [subscriptionsPage, ...Object.values(stacks).flat()]) {
      delete page.responses
      page.pages?.clear()
      delete page.reveal
      delete page.tabs
      page.scroll = 0
      page.rails = []
    }
  }
  state.connected = connection.connected
  state.name = connection.name || ''
  updateAccount()
}
function updateAccount() {
  ui.accountName.textContent = state.name || 'YouTube'
  ui.accountSettings.querySelector('.profile-icon').textContent = (state.name || 'YT').slice(0, 2).toUpperCase()
  $('#account-connection').textContent = state.connected ? 'Account collegato' : 'Collega il tuo account'
}
function openAccount() {
  browseFromPlayer()
  switchTab('account')
  status(ui.accountStatus)
  $('#theme-choice :checked').focus({ preventScroll: true })
  refreshConnection().catch(error => status(ui.accountStatus, error.message, true))
}
$$('[data-close]').forEach(button => button.addEventListener('click', () => document.getElementById(button.dataset.close).close()))
for (const dialog of [$('#download-dialog'), queueDialog, $('#brief-dialog'), ui.saveDialog, safariDialog, actions, ...$$('.watch-sheet')]) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientY < box.top || event.clientY > box.bottom ||
        event.clientX < box.left || event.clientX > box.right) dialog.close()
  })
}

const offlineHistory = downloadHistory({ api, positions, updated: () => invalidatePreview('/library/history') })
const downloads = createDownloads({
  api, node, notify, positions, state, codecs, language: preferredLanguage, ticket: randomTicket, durationText,
  stop: closePlayer, play: playDownload,
  coverChanged(download) {
    offlineArtwork(download)
    publishMetadata(download.item)
  }
})
function playDownload(download, advancing = false) {
  const { item } = download
  if (!advancing) savePosition()
  start(item, { download, mode: download.visual ? 'video' : 'audio', expand: advancing ? state.expanded : true,
    keepPosition: advancing ? 0 : downloads.resume(item), explicitMode: true })
}
$('#download-video').onclick = () => downloads.choose(state.now.item)
$('#account-downloads').onclick = () => setSection('downloads')
window.addEventListener('storage', event => {
  if (event.key === ownerKey && state.progressKey && event.newValue !== state.progressKey) location.replace('/')
})

ui.signOut.addEventListener('click', async () => {
  try {
    await api('/session/end', { method: 'POST' })
    await downloads.logout().catch(() => {})
    location.replace('/')
  } catch (error) { status(ui.accountStatus, error.message, true) }
})
checkSession()
