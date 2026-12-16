import { AppError, read, write, remove, secret } from './state.js'
import { shortsLabel } from './shorts.js'

const file = 'playback.json'
const invalid = () => new AppError(400, 'Dati di riproduzione non validi.')
const conflict = () => new AppError(409, 'La riproduzione è cambiata su un altro dispositivo.')
const id = /^[\w-]{11}$/
const text = (value, n) => typeof value === 'string' ? value.slice(0, n) : ''
const seconds = n => Number.isFinite(n) && n >= 0 && n <= 31_536_000

// Persist playback metadata only. Stream URLs and tickets are browser-specific.
function track(item) {
  if (typeof item?.id !== 'string' || !id.test(item.id) || shortsLabel(text(item.title, 180)) || item.short) throw invalid()
  return {
    id: item.id, title: text(item.title, 180), author: text(item.author, 100),
    duration: seconds(item.duration) ? item.duration : null, fromMusic: !!item.fromMusic,
    ...(item.isMusic === true && { isMusic: true }),
    ...(Number.isSafeInteger(item.order) && item.order >= 0 && { order: item.order })
  }
}

function snapshot(data) {
  if (!Array.isArray(data?.queue) || data.queue.length > 100 || !Array.isArray(data.history) || data.history.length > 100 ||
      !['audio','video'].includes(data.mode) || !['off','one','all'].includes(data.repeat)) throw invalid()
  const playlist = data.playlist
  return {
    item: track(data.item), mode: data.mode, queue: data.queue.map(track), history: data.history.map(track),
    autoplay: !!data.autoplay, shuffle: !!data.shuffle, repeat: data.repeat,
    playlist: playlist && typeof playlist.id === 'string' && /^[\w-]{2,100}$/.test(playlist.id)
      ? { id: playlist.id, title: text(playlist.title, 180) } : null
  }
}

// A long poll wakes immediately on a transfer. The owner doesn't need to
// download its own queue each time the playhead moves.
export function createHandoff() {
  let current = read(file)
  const waiting = new Set()
  function stateFor(sub) {
    return current?.sub === sub ? current : null
  }

  function result(state, knownList) {
    if (!state) return { revision: 'empty' }
    const { owner, revision, list, updated, device, position, playing, data } = state
    return { owner, revision, list, device, position, playing, age: Math.max(0, Date.now() - updated),
      ...(list !== knownList && { data }) }
  }

  function watch(sub, query, res, authorized, session) {
    function respond() {
      const state = stateFor(sub)
      if (query.owner ? state?.owner === query.owner : (state?.revision || 'empty') === query.after) return
      cleanup()
      if (!authorized()) return res.status(401).json({ error: 'Sessione terminata.' })
      // Other tabs of this browser need ownership changes for sync, but no
      // transfer offer. Omit list too, or the client can reuse a cached queue.
      if (state && state.session === session) return res.json({ owner: state.owner, revision: state.revision })
      res.json(result(state, query.list))
    }
    if (waiting.size >= 128) throw new AppError(429, 'Riprova tra qualche istante.')
    const timer = setTimeout(() => {
      cleanup()
      res.status(204).end()
    }, 20_000)
    function cleanup() {
      clearTimeout(timer)
      waiting.delete(respond)
      res.off('close', cleanup)
    }
    waiting.add(respond)
    res.once('close', cleanup)
    respond()
  }

  function publish(sub, session, body) {
    const { action, owner, seq, position, playing } = body || {}
    if (typeof owner !== 'string' || !/^[a-f0-9-]{36}$/.test(owner) || !Number.isSafeInteger(seq) || seq < 1) throw invalid()
    const old = stateFor(sub)
    const same = old?.owner === owner && old.session === session
    const revision = secret().slice(0, 20)
    const updated = Date.now()
    const device = text(body.device, 40) || 'Altro dispositivo'
    let next
    if (same && seq <= old.seq) return result(old, old.list)
    if (action === 'start' && body.expected !== undefined && body.expected !== (old?.revision || 'empty')) throw conflict()
    if (action === 'start' && old?.owner === owner && !same) throw conflict()
    if (action === 'take') {
      // Only a player that has actually started this track can complete the swap.
      if (!old || old.session === session || old.owner === owner || old.owner !== body.from ||
          old.data.item.id !== body.id || old.data.mode !== body.mode) throw conflict()
      const age = updated - old.updated
      const elapsed = old.playing && age < 15000 ? Math.min(6, age / 1000) : 0
      next = { ...old, owner, session, device, position: old.position + Math.max(0, elapsed), playing: true }
    } else {
      if (action !== 'start' && !same) throw conflict()
      if (action === 'clear') {
        remove(file)
        current = null
        for (const respond of waiting) respond()
        return result(null)
      }
      if (!seconds(position) || typeof playing !== 'boolean') throw invalid()
      if (action === 'start' || action === 'update') {
        next = { sub, owner, device, session, position, playing, list: revision, data: snapshot(body.data) }
      } else if (action === 'tick' && old.data.item.id === body.id) {
        next = { ...old, position, playing }
      } else throw invalid()
    }
    const saved = { ...next, revision, updated, seq }
    write(file, saved)
    current = saved
    for (const respond of waiting) respond()
    return result(saved, action === 'take' ? null : saved.list)
  }
  return { watch, publish }
}
