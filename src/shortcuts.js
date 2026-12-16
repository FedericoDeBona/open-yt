import { createHash } from 'node:crypto'
import { AppError, read, write } from './state.js'
import { applyQuickChange, shortcut, shortcutId } from '../public/quick.js'

const invalid = () => new AppError(400, 'Modifica dei Rapidi non valida.')
const filename = sub => 'quick-' + createHash('sha256').update(sub).digest('hex') + '.json'

export function createShortcuts() {
  const waiting = new Set()

  function load(sub) {
    return read(filename(sub)) || { revision: 0, entries: [], removed: [] }
  }

  function watch(sub, after, res, authorized) {
    const { revision, entries } = load(sub)
    if (after !== String(revision)) return res.json({ revision, entries })
    if (waiting.size >= 64) throw new AppError(429, 'Riprova tra poco.')
    const listener = { sub, send }
    function cleanup() {
      clearTimeout(timer)
      waiting.delete(listener)
      res.off('close', cleanup)
    }
    function send(data) {
      cleanup()
      if (!authorized()) return res.status(401).json({ code: 'login_required' })
      if (data) res.json(data)
      else res.status(204).end()
    }
    const timer = setTimeout(send, 20000)
    waiting.add(listener)
    res.on('close', cleanup)
  }

  // Read, apply and atomically replace in one synchronous turn of the server.
  function change(sub, body) {
    const state = load(sub)
    const { action, before } = body || {}
    const removed = new Set(state.removed)
    let entries = state.entries
    if (action === 'import') {
      if (!Array.isArray(body.items) || body.items.length > 10) throw invalid()
      // A late first login on another device must not undo an earlier removal.
      const known = new Set([...removed, ...entries.map(shortcutId)])
      for (const raw of body.items) {
        const entry = shortcut(raw)
        if (!entry) throw invalid()
        const id = shortcutId(entry)
        if (known.has(id)) continue
        known.add(id)
        entries.push(entry)
      }
    } else {
      const item = shortcut(body?.item)
      if (!item || !['add', 'remove', 'move', 'cover'].includes(action)) throw invalid()
      const id = shortcutId(item)
      if (action === 'move' && before !== null &&
          (typeof before !== 'string' || before === id || !/^(?:video|playlist):[\w-]{2,100}$/.test(before))) throw invalid()
      if (action === 'remove' && entries.some(entry => shortcutId(entry) === id)) removed.add(id)
      if (action === 'add') removed.delete(id)
      if (action === 'cover') {
        if (item.kind !== 'playlist' || !item.thumbnail) throw invalid()
        // The playlist may have moved, disappeared or already been refreshed.
        const entry = entries.find(entry => shortcutId(entry) === id)
        if (!entry || entry.thumbnail !== body.previous || entry.thumbnail === item.thumbnail) {
          return { revision: state.revision, entries }
        }
        entry.thumbnail = item.thumbnail
      } else {
        entries = applyQuickChange(entries, { action, item, before })
      }
    }
    const data = { revision: state.revision + 1, entries }
    write(filename(sub), { ...data, removed: [...removed] })
    for (const listener of waiting) {
      if (listener.sub === sub) listener.send(data)
    }
    return data
  }
  return { watch, change }
}
