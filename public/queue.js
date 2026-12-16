export const limit = 100

// Only queue entries have an insertion order. The same video can also be
// playing independently, even while another copy is waiting in the queue.
export function queueEntry(item) {
  return Number.isSafeInteger(item?.order) ? item : null
}

// Keep the order of addition independent of the visible (possibly shuffled) queue.
export class PlayQueue {
  constructor(items = [], shuffle = false, repeat = 'off') {
    this.items = []
    this.history = []
    this.shuffle = shuffle
    this.repeat = ['off', 'all', 'one'].includes(repeat) ? repeat : 'off'
    this.order = 0
    for (const item of items.slice(0, limit)) {
      this.items.push({ ...item, order: Number.isSafeInteger(item.order) ? item.order : this.order })
      this.order = Math.max(this.order, this.items.at(-1).order + 1)
    }
  }

  add(item, first = false) {
    if (this.items.length >= limit) return false
    const index = first ? 0 : this.shuffle ? Math.floor(Math.random() * (this.items.length + 1)) : this.items.length
    this.items.splice(index, 0, { ...item, order: this.order++ })
    return true
  }

  setShuffle(enabled) {
    this.shuffle = enabled
    if (!enabled) {
      this.items.sort((a, b) => a.order - b.order)
      return
    }
    for (let i = this.items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const swap = this.items[i]
      this.items[i] = this.items[j]
      this.items[j] = swap
    }
  }

  replace(items, shuffle) {
    this.history = []
    this.items = items.slice(0, limit).map(item => ({ ...item, order: this.order++ }))
    this.setShuffle(shuffle)
  }

  clear() {
    this.replace([], this.shuffle)
    this.playlist = null
  }

  view(now) {
    const current = queueEntry(now?.item)
    const upcoming = this.items.filter(item => item !== now?.queued)
    const entries = [...this.history]
    if (current) entries.push(current)
    entries.push(...upcoming)
    return { current, upcoming, entries }
  }

  // A failed stream stays available for retry until playback actually begins.
  consume(item) {
    const index = this.items.indexOf(item)
    if (index >= 0) this.items.splice(index, 1)
  }

  moveToFront(item) {
    const index = this.items.indexOf(item)
    if (index <= 0) return
    this.items.splice(index, 1)
    this.items.unshift(item)
  }

  remember(item) {
    this.history.push(item)
    if (this.history.length > limit) this.history.shift()
  }

  previous(current) {
    if (!this.history.length || (current && !this.add(current, true))) return null
    return this.history.pop()
  }

  rewind(current, index) {
    const count = this.history.length - index
    const returning = current ? count : count - 1
    if (!Number.isInteger(index) || index < 0 || count < 1 || this.items.length + returning > limit) return null
    for (let i = 0; i < count; i++) current = this.previous(current)
    return current
  }

  next(current, automatic = false) {
    if (automatic && this.repeat === 'one') return current
    if (!this.items.length && this.repeat === 'all' && (current || this.history.length)) {
      const cycle = current ? [...this.history, current] : this.history
      this.replace(cycle, this.shuffle)
      if (this.shuffle && this.items.length > 1 && this.items[0].id === current?.id) {
        this.items.push(this.items.shift())
      }
    } else if (this.items.length && current) {
      this.remember(current)
    }
    return this.items[0]
  }
}

// Autoplay is a suggestion, never a queue entry. A real queue or a repeat
// cycle always takes precedence, including while a request is in flight.
export function similarItem(items, current, history) {
  const seen = new Set([current.id, ...history.map(item => item.id)])
  const next = items.find(item => item.kind !== 'playlist' && !seen.has(item.id))
  return next ? { ...next, fromMusic: !!current.fromMusic } : null
}
