import { checkedDuration } from './playback.js'

const date = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })
const number = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 })

export function publication(value) {
  if (!value) return ''
  if (/^\d{4}-\d\d-\d\d/.test(value) && Number.isFinite(Date.parse(value))) return date.format(new Date(value))
  return value.replace(/^(?:Trasmesso in streaming|Première|Caricato) /i, '').replace(/\bminut[oi]\b/, 'min').replace(/\bsecond[oi]\b/, 's')
}

export function viewCount(value) {
  if (value == null) return ''
  const text = String(value).replace(/\s*(?:di\s+)?(?:visualizzazion[ei]|views?)$/i, '').trim()
  if (!/^[\d.\s]+$/.test(text)) return text
  if (!text) return ''
  const n = Number(text.replace(/[.\s]/g, ''))
  if (n >= 1e9) return number.format(n / 1e9) + ' Mld'
  if (n >= 1e6) return number.format(n / 1e6) + ' Mln'
  if (n >= 1000) return number.format(n / 1000) + 'K'
  return number.format(n)
}

export class WatchPositions {
  local = new Map()
  remote = new Map()
  music = new Set()

  open(key) {
    this.key = 'openyt-positions-' + key
    this.playerKey = 'openyt-player-' + key
    this.remote.clear()
    this.music.clear()
    this.local.clear()
    try {
      const records = JSON.parse(localStorage.getItem(this.key) || '[]')
      for (const [id, value] of records.slice(-200)) {
        if (typeof id === 'string' && Number.isFinite(value?.time) && value.time >= 0) this.local.set(id, value)
      }
      const [id, time] = (localStorage.getItem('openyt-position') || '').split(':')
      if (id && Number(time) > 0 && !this.local.has(id)) this.save(id, Number(time), null)
      localStorage.removeItem('openyt-position')
    } catch { /* Playback still works with in-memory positions. */ }
  }

  playerItem({ id, title, author, duration, fromMusic, isMusic, order }) {
    const item = { id, title, author, duration, fromMusic: !!fromMusic }
    if (Number.isSafeInteger(order)) item.order = order
    if (isMusic || this.music.has(id)) item.isMusic = true
    return item
  }

  rememberPlayer(video, mode, download) {
    const item = this.playerItem(video)
    const collection = download?.group && { key: download.group.key, index: download.index }
    try { localStorage.setItem(this.playerKey, JSON.stringify({ item, mode, collection })) } catch { /* Storage may be full. */ }
  }

  // The exact playhead (including Music) and the open view belong only to
  // this tab. Never use them for a fresh visit or to resume another account.
  rememberReload(item, { time, playing, fullscreen, cinema } = {}) {
    try {
      if (!item) return sessionStorage.removeItem('openyt-reload')
      sessionStorage.setItem('openyt-reload', JSON.stringify({
        key: this.playerKey, item: this.playerItem(item), time, playing, fullscreen, cinema
      }))
    } catch { /* The regular mini-player can still use local storage. */ }
  }

  takeReload(type) {
    try {
      const raw = sessionStorage.getItem('openyt-reload')
      sessionStorage.removeItem('openyt-reload')
      if (!raw || type !== 'reload') return null
      const { key, item, time, playing, fullscreen, cinema } = JSON.parse(raw)
      if (key !== this.playerKey || typeof item?.id !== 'string' || !/^[\w-]{11}$/.test(item.id) ||
          !Number.isFinite(time) || time < 0) return null
      return { item: this.playerItem(item), keepPosition: time, paused: playing !== true,
        fullscreen: fullscreen === true, cinema: cinema === true }
    } catch { return null }
  }

  lastPlayer() {
    try {
      const { item, mode, collection } = JSON.parse(localStorage.getItem(this.playerKey) || '{}')
      if (!['audio', 'video'].includes(mode) || typeof item?.id !== 'string' || !/^[\w-]{11}$/.test(item.id)) return null
      item.duration = checkedDuration(this.local.get(item.id)?.duration, item.duration) || item.duration
      const last = { item, mode, keepPosition: this.get(item).time }
      if (typeof collection?.key === 'string' && Number.isSafeInteger(collection.index) && collection.index >= 0) {
        last.collection = { key: collection.key, index: collection.index }
      }
      return last
    } catch { return null }
  }

  remember(items) {
    for (const { id, resumeSeconds, watchedPercent, duration, isMusic, fromMusic } of items) {
      if (isMusic) this.music.add(id)
      if (fromMusic || this.music.has(id)) continue
      if (!resumeSeconds && !watchedPercent) continue
      const previous = this.remote.get(id)
      // A cached shelf may still carry the position from before confirmation.
      if (previous?.verified && watchedPercent !== 100) continue
      if (!resumeSeconds && previous?.resumeSeconds && previous.watchedPercent === watchedPercent) continue
      this.remote.set(id, { resumeSeconds, watchedPercent, duration, received: Date.now() })
    }
  }

  // The Music tab is a playback context. Only an explicit classification
  // from YouTube applies to the same ID across different views.
  isMusic(item) {
    return !!(item.fromMusic || item.isMusic || this.music.has(item.id))
  }

  classified(item) {
    return !item.isMusic && item.kind !== 'playlist' && this.music.has(item.id)
      ? { ...item, isMusic: true } : item
  }

  watchedOnYouTube(item) {
    return item.watchedPercent === 100 || this.remote.get(item.id)?.watchedPercent === 100
  }

  watched(item) {
    return item.kind !== 'playlist' && !this.isMusic(item) &&
      (this.watchedOnYouTube(item) || this.get(item).percent === 100)
  }

  confirmWatched({ id, watchedPercent, verified }) {
    if (!verified || watchedPercent !== 100) return false
    this.remote.set(id, { watchedPercent, verified, received: Date.now() })
    if (this.local.delete(id)) this.persist()
    return true
  }

  get(item) {
    if (this.isMusic(item)) return { time: 0, percent: 0 }
    const saved = this.local.get(item.id)
    const remote = this.remote.get(item.id) || item
    const duration = checkedDuration(saved?.duration, item.duration || remote.duration) || item.duration || remote.duration
    // A cached shelf can predate our last seek. Prefer recent local changes,
    // but accept a later refresh from YouTube when it includes a timestamp.
    const freshRemote = remote.resumeSeconds && remote.received >= saved?.at + 240_000
    const useSaved = saved && (!saved.sent || !freshRemote)
    const percent = useSaved ? 0 : remote.watchedPercent || 0
    const time = useSaved ? saved.time : remote.resumeSeconds || Math.floor((duration || 0) * percent / 100)
    const complete = duration ? time >= duration - Math.min(5, duration * .05) : percent === 100
    return {
      time: complete ? 0 : time,
      percent: complete ? 100 : duration && time ? 100 * time / duration : percent
    }
  }

  save(id, time, duration) {
    const previous = this.local.get(id)
    if (previous?.time === time && previous.duration === duration) return
    this.local.delete(id)
    this.local.set(id, { time, duration, at: Date.now() })
    if (this.local.size > 200) this.local.delete(this.local.keys().next().value)
    this.persist()
  }

  sent(id, time) {
    const saved = this.local.get(id)
    if (saved?.time !== time) return
    saved.sent = true
    this.persist()
  }

  persist() {
    try { localStorage.setItem(this.key, JSON.stringify([...this.local])) } catch { /* Storage may be full. */ }
  }
}
