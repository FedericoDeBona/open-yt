import { newsVideoAllowed } from '../public/news-quality.js'

const numerals = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9' }
const words = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/\b(?:season|stagione)\s*(\d+)\b/g, 's$1')
  .replace(/\b(?:ii|iii|iv|v|vi|vii|viii|ix)\b/g, word => numerals[word])
  .match(/[\p{L}\d]+/gu) || []

// Language is inferred from the video metadata. Never claim a dub based on the channel alone.
export function chooseTrailer(videos, title, kind) {
  const subject = words(title).filter(w => !/^(the|of|a|an|il|la|di|and|to)$/.test(w))
  if (!subject.length) return null
  let best = null, score = 0
  for (const [index, video] of videos.entries()) {
    if (!newsVideoAllowed(video) || !video.author || !video.duration || video.duration < 15 || video.duration > 540 || video.isMusic) continue
    const name = video.title
    if (!/\b(trailer|teaser)\b/i.test(name) ||
        /\b(reaction\w*|review|recensione|analisi|breakdown|explained|parodia|fan[ -]?(made|dub|trailer)|concept|fake|recap|rumor|leak|commento|tutti i trailer|live stream|ai trailer)\b/i.test(name)) continue
    if (kind === 'game' ? /\b(film|movie|netflix|stagione|season|serie tv)\b/i.test(name)
      : /\b(gameplay|videogioco|ps[45]|xbox|videogame)\b/i.test(name)) continue
    const official = /\b(ufficiale|official)\b/i.test(name)
    const tokens = words(name)
    const matches = subject.every(w => tokens.includes(w))
    // Localized movie titles can share just a distinctive proper name.
    const last = subject.at(-1)
    if (!matches && !(kind === 'film' && index < 3 && official && subject.length >= 3 &&
      last.length >= 6 && tokens.includes(last) && !subject.some(w => /\d/.test(w)))) continue
    const work = words(name.split(/\b(?:teaser|trailer)\b/i)[0])
    if (work.some(w => /^s?\d{1,2}$/.test(w) && !subject.includes(w))) continue
    const subs = /\b(sub[ .-]?(ita|it)|sottotitol\w* (?:in )?italian[oi])\b/i.test(name)
    const italian = /\b(ita|italian[oa]?)\b/i.test(name)
    const local = /\b(italia|italy|italiano)\b|\.it\b/i.test(video.author)
    const language = subs ? 'Sub ITA' : italian ? 'Italiano' : local ? 'Canale italiano' : ''
    const years = Number(video.published?.match(/(\d+) (?:ann[oi]|years?)\b/i)?.[1] || 0)
    const rank = 100 - Math.min(years * 18, 95) + (subs ? 55 : italian ? 70 : local ? 45 : 0) + (official ? 25 : 0) +
      (matches ? 8 : 0) + (local ? 8 : 0) + 20 - Math.min(20, index)
    if (rank > score) {
      best = { video, language }
      score = rank
    }
  }
  return best
}

export function trailerFinder(search) {
  const cache = new Map()
  async function lookup(title, kind) {
    const local = await search(title + ' trailer ufficiale italiano ' + (kind === 'game' ? 'videogioco' : 'film'))
    const first = chooseTrailer(local, title, kind)
    if (first?.language && !/\d+ (?:ann[oi]|years?)\b/i.test(first.video.published)) return first
    const global = await search(title + ' official trailer ' + (kind === 'game' ? 'game' : '')).catch(() => [])
    return chooseTrailer([...local, ...global], title, kind)
  }
  return async ({ title, kind } = {}) => {
    if (typeof title !== 'string' || title.length > 120 || !/\p{L}|\d/u.test(title) ||
        /https?:|[\r\n]/i.test(title) || !['game', 'film'].includes(kind)) return null
    const key = kind + ':' + title.trim().toLowerCase()
    const hit = cache.get(key)
    if (hit?.expires > Date.now()) return hit.result
    const entry = { expires: Date.now() + 6 * 3600000, result: lookup(title, kind).catch(() => null) }
    cache.set(key, entry)
    if (cache.size > 200) cache.delete(cache.keys().next().value)
    const result = await entry.result
    if (!result) entry.expires = Date.now() + 300000
    return result
  }
}
