import { musicIdentity, song } from './music.js'
import { similarItem } from './queue.js'

// Common words, dates and episode numbers are poor evidence of a shared topic.
const ignored = new Set(`
  alla alle allo agli che chi come con dal dai dalla dalle degli del dello dei della delle
  gli nel nella nelle non per piu sul sulla una uno tra sua suo sono anche cosa questo
  questa quando dove perche tutto tutti the and from for how with this that you your
  video youtube official ufficiale puntata episodio episode parte part completo
  completa integrale nuovo nuova oggi audio full
`.trim().split(/\s+/))
const formats = new Set(['live', 'clip', 'podcast', 'intervista', 'interview', 'tutorial', 'highlights', 'recensione', 'review'])

function normalize(text) {
  return (text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim()
}

function topic(item) {
  const tokens = normalize(item.title).match(/[\p{L}\p{N}]+/gu) || []
  const format = item.isMusic ? 'music' : tokens.find(word => formats.has(word))
  const words = tokens.filter(word => word.length >= 3 && /\p{L}/u.test(word) && !ignored.has(word) && !formats.has(word))
  const pairs = words.slice(1).map((word, i) => words[i] + ' ' + word)
  return { words: new Set(words), pairs: new Set(pairs), format, author: normalize(item.author), channel: item.channel?.id }
}

function affinity(candidate, reference) {
  const sameChannel = candidate.channel && reference.channel
    ? candidate.channel === reference.channel
    : candidate.author && candidate.author === reference.author
  let matches = 0
  for (const word of candidate.words) if (reference.words.has(word)) matches++
  // An adjacent pair often identifies a person, programme or place.
  const phrase = [...candidate.pairs].some(pair => reference.pairs.has(pair))
  const sameFormat = matches && candidate.format && candidate.format === reference.format
  return 4 * Math.min(matches, 3) + (phrase ? 4 : 0) + (sameChannel ? 2 : 0) + (sameFormat ? 1 : 0)
}

export function selectSuggestions(items, current, seed, history) {
  let suggestions = items
  if (current.fromMusic) {
    suggestions = distinctSongs(items, current, history)
  } else {
    const playing = topic(current)
    const original = seed && topic(seed)
    const seen = new Set(history.map(item => item.id))
    // Break ties with the original topic, then preserve YouTube's ordering.
    suggestions = items.map(item => {
      const candidate = topic(item)
      const initial = original ? affinity(candidate, original) : 0
      return { item, seen: seen.has(item.id), initial, score: initial + affinity(candidate, playing) }
    }).sort((a, b) => a.seen - b.seen || b.score - a.score || b.initial - a.initial)
      .map(row => row.item)
  }
  return { suggestions, related: similarItem(suggestions, current, history) }
}

function distinctSongs(items, current, history) {
  // Official audio and music videos often have different IDs for the same recording.
  const played = [current, ...history]
  const ids = new Set(played.map(item => item.id))
  const songs = new Set(played.filter(item => item.title).map(item => musicIdentity(item).key))
  return items.filter(item => {
    if (ids.has(item.id) || item.kind === 'playlist') return false
    const { key } = musicIdentity(item)
    if (item.title && songs.has(key)) return false
    ids.add(item.id)
    songs.add(key)
    return true
  })
}

// A station may put its starting song partway down the list. Keep the
// requested version first and never replace the queue with a lone seed.
export function radioTracks(seed, items) {
  const canonical = items.find(item => item.id === seed.id)
  if (!canonical) return []
  const songs = distinctSongs(items.filter(song), seed, [canonical])
  if (!songs.length) return []
  return [seed, ...songs].map(track => ({ ...track, fromMusic: true }))
}
