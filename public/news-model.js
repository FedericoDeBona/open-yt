import { clipRange } from './news-player.js'

export const storyId = story => story.id || story.videos[0]?.id

export function newsTheme(story) {
  if (story.local) return 'Locali'
  if (story.listing) {
    const { icon } = collectionInfo(story)
    if (icon === 'clapper') return 'Cinema e TV'
    if (icon === 'gamepad') return 'Videogiochi'
  }
  // Existing editions and saved articles predate the separate subject labels.
  const text = [story.topic, story.title, story.summary].join(' ')
  if (['AI e tech', 'Mondo'].includes(story.category) && /\b(IA|ia|AI|intelligenza artificiale|Intelligenza artificiale|artificial intelligence)\b/.test(text)) return 'IA'
  if (story.category === 'AI e tech') return 'Tech'
  if (story.category === 'Mondo' && /\b(geopolitica|conflitt[oi]|guerra|tregua|cessate il fuoco|diploma\w+|sanzioni|negoziati|vertice|militar\w+|invasione)\b/i.test(text)) return 'Geopolitica'
  return story.category || 'Attualità'
}

export function newsTags(edition) {
  if (edition.settings?.tags?.length) return edition.settings.tags
  const names = new Set(edition.articles.map(newsTheme))
  return [...names].map(name => ({ name, theme: name, queries: name, scope: '' }))
}

// Scheduled updates can return several “tag · message” warnings together.
export function newsStatus({ updating, activeTag, settings, error, warning = '' }, category) {
  if (category === 'Salvate') return ''
  if (updating) return activeTag ? '' : 'Aggiorno la rassegna…'
  if (error || !warning || !settings.tags) return error || warning
  const prefix = category + ' · '
  const start = (' ' + warning).indexOf(' ' + prefix)
  if (start < 0) return warning.includes(' · ') ? '' : warning
  let message = warning.slice(start + prefix.length)
  for (const tag of settings.tags) message = message.split(' ' + tag.name + ' · ')[0]
  return message
}

export function taggedStories(articles, tag) {
  return articles.filter(story => {
    if (story.tag) return story.tag === tag.name
    if (newsTheme(story) !== tag.theme) return false
    if (tag.theme !== 'Locali' || tag.name === 'Locali') return true
    return [story.topic, story.title, story.summary].join(' ').toLowerCase().includes(tag.name.toLowerCase())
  })
}

export function tagFeed(edition, tag) {
  if (!tag) return []
  if (edition.draft?.tag === tag.name) return [edition.draft]
  const stories = taggedStories(edition.articles, tag)
  const recaps = stories.filter(story => story.clips?.length)
  // Only installations without configured tags still generate standalone articles.
  return edition.settings.tags || recaps.length ? recaps : stories
}

export function clipGroups(clips) {
  const groups = new Map()
  for (const clip of clips) {
    const section = clip.section?.trim() || ''
    const key = section.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim() || clip
    if (!groups.has(key)) groups.set(key, { key, section, items: [] })
    groups.get(key).items.push(clip)
  }
  return [...groups.values()]
}

export function clipTitle(story, clip) {
  // Legacy recaps combined the subject and headline in one field. Keep product
  // names on isolated releases, but avoid repeating the section above every row.
  const [subject, ...rest] = clip.model.split(' · ')
  const repeated = subject === clip.section && story.clips.some(other => other !== clip && other.section === clip.section)
  const legacy = (story.weekly || story.provisional || repeated) && rest.join(' · ')
  const title = clip.headline || legacy || clip.model
  return title.charAt(0).toUpperCase() + title.slice(1)
}

export function newsFilter(edition, category) {
  const { articles, main, forYou } = edition
  if (category === 'Per te' || category === 'Principali') {
    const ids = category === 'Per te' ? forYou : main
    return ids ? ids.map(id => articles.find(a => storyId(a) === id)).filter(Boolean) : articles
  }
  if (category === 'AI e tech') return articles.filter(a => a.category === category)
  if (category.startsWith('#')) return articles.filter(a => a.topic === category.slice(1))
  return articles.filter(a => category === 'Tutte' || newsTheme(a) === category)
}

export function newsSections(stories) {
  const headlines = [], local = [], roundups = [], releases = []
  for (const story of stories) {
    if (story.clips?.length) (story.listing ? releases : roundups).push(story)
    else (story.local ? local : headlines).push(story)
  }
  return { opening: headlines.slice(0, 3), roundups, releases, local, more: headlines.slice(3) }
}

export function clipVideo(story, clip) {
  if (clip.videoId) return story.videos.find(v => v.id === clip.videoId)
  // Older single-video chapters had no explicit video mapping.
  if (!clip.videoIds && Number.isInteger(clip.start) && story.videos.length === 1) return story.videos[0]
}

// Older recaps stored only the primary timestamp and a single citation.
export function clipReferences(story, clip) {
  const primary = clipVideo(story, clip)
  const ids = new Set([primary?.id, ...(clip.videoIds || [])])
  const videos = [...ids].map(id => story.videos.find(v => v.id === id)).filter(Boolean)
  const sources = (clip.sources || (clip.source ? [clip.source] : [])).filter(s =>
    story.sources.some(ref => ref.url === s.url))
  const channels = new Set(videos.map(v => v.author?.trim().toLowerCase()).filter(Boolean)).size
  return { videos, sources, channels }
}

export function clipStart(clip, video) {
  if (clip?.videoId === video.id) return clip.start || 0
  return clip?.passages?.find(p => p.videoId === video.id)?.start || 0
}

export function collectionInfo(story) {
  const topic = story.topic || story.title || 'Raccolta'
  const title = topic.charAt(0).toUpperCase() + topic.slice(1)
  if (!story.listing) return { title, icon: 'sparkle' }
  if (/\b(videogiochi|giochi|gaming|games)\b/i.test(topic)) return { title, icon: 'gamepad' }
  if (/\b(film|cinema|serie tv|corti|cortometraggi)\b/i.test(topic)) {
    const combined = /film/i.test(topic) && /serie/i.test(topic) && /cort/i.test(topic)
    return { title: combined ? 'Film, serie TV e corti' : title, icon: 'clapper' }
  }
  return { title, icon: 'grid' }
}

export function publicationTime(story, video) {
  const relative = video?.published?.match(/(\d+) (minut[oi]|ora|ore|giorn[oi]|minutes?|hours?|days?) (?:fa|ago)/i)
  if (!relative || !story.fetched) return story.publishedAt || story.fetched || 0
  const minutes = /^min/i.test(relative[2]) ? 1 : /^(or|hour)/i.test(relative[2]) ? 60 : 1440
  return story.fetched - relative[1] * minutes * 60000
}

const normalize = text => text.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()

// Keep each passage's evidence separate. Sharing a topic doesn't imply
// that all the channels in the group reported every individual claim.
export function deskItems(story, tag) {
  const groups = new Map()
  const theme = tag.theme || tag.name
  const kind = /\b(videogiochi|gaming|games|giochi)\b/i.test(theme) ? 'game'
    : /\b(cinema|film|serie tv|cortometraggi)\b/i.test(theme) ? 'film' : ''
  for (const clip of story.clips) {
    const subject = clip.model.split(' · ')[0].trim()
    // A broad section may contain unrelated events. The server already
    // consolidates the channels that report the same fact into one clip.
    const grouped = kind || theme === 'IA'
    const repeated = story.clips.some(other => other !== clip && other.model.split(' · ')[0].trim() === subject)
    const topic = grouped || (!clip.section && !repeated) ? subject : clipTitle(story, clip)
    const id = tag.name + '/' + (normalize(topic) || clip.videoId + ':' + clip.start)
    if (!groups.has(id)) groups.set(id, {
      id, topic, tag: tag.name, theme, kind, provisional: !!story.provisional, parts: []
    })
    const { videos, sources } = clipReferences(story, clip)
    const published = publicationTime(story, videos[0])
    const previous = grouped ? clip.previousSubject : clip.previousTitle
    const previousId = previous && tag.name + '/' + normalize(previous)
    groups.get(id).parts.push({ title: clipTitle(story, clip), clip, videos, sources, published, previousId })
  }
  for (const item of groups.values()) {
    item.parts.sort((a, b) => b.published - a.published)
    const { parts } = item
    const first = parts[0]
    item.published = first.published
    item.title = parts.length === 1 ? first.title : item.topic
    item.version = JSON.stringify(parts.map(p => [p.title, p.clip.label, ...p.videos.map(v => v.id).sort()]).sort())
  }
  return [...groups.values()]
}

export function channelsFor(item) {
  const byName = new Map()
  for (const { videos } of item.parts) {
    for (const video of videos) if (video.author) byName.set(video.author.toLowerCase().trim(), video)
  }
  return [...byName.values()]
}

// Count channels for a single claim. Two demos reported by two different
// channels are not two reports of the same event.
export function coverage(item) {
  let channels = [], index = 0
  for (const [i, part] of item.parts.entries()) {
    const reports = channelsFor({ parts: [part] })
    if (reports.length > channels.length) {
      channels = reports
      index = i
    }
  }
  return { channels, index }
}

export function rankNews(items, mixed) {
  const scores = new Map(items.map(item => [item, item.published +
    6 * 3600000 * Math.min(3, Math.max(0, coverage(item).channels.length - 1))]))
  const score = item => scores.get(item)
  if (!mixed) return items.slice().sort((a, b) => b.published - a.published || score(b) - score(a))
  const ranked = items.slice().sort((a, b) => score(b) - score(a))
  // Alternate topics at similar freshness, without promoting stale editions.
  const sorted = []
  while (ranked.length) {
    const recent = new Set(sorted.slice(-2).map(item => item.tag))
    const index = ranked.findIndex(item => !recent.has(item.tag) && score(ranked[0]) - score(item) < 86400000)
    sorted.push(...ranked.splice(Math.max(0, index), 1))
  }
  return sorted
}

// Compare with this browser's last reading, not the last scheduled refresh.
// An additional channel alone must not be presented as a new fact.
export function newsUpdate(item, version) {
  if (!version || version === item.version || item.provisional) return
  let before
  try { before = JSON.parse(version) } catch { return }
  if (!Array.isArray(before) || !before.every(Array.isArray)) return
  const index = item.parts.findIndex(p => !before.some(([, label]) => label === p.clip.label))
  if (index >= 0) {
    const part = item.parts[index]
    const earlier = before.find(([title]) => title === part.title || title === part.clip.previousTitle)?.[1]
    const sentences = (part.clip.label || '').split(/(?<=[.!?])\s+/)
    const delta = sentences.filter(s => !earlier?.includes(s)).join(' ')
    if (delta) return { index, text: delta, earlier }
  }
  const known = new Set(before.flatMap(row => row.slice(2)))
  const extra = item.parts.flatMap(p => p.videos).find(v => !known.has(v.id))
  if (extra) return { index: item.parts.findIndex(p => p.videos.includes(extra)), text: 'Nuovo video · ' + (extra.author || extra.title) }
}

export function bulletin(items, read) {
  const lineup = [], seen = new Set()
  for (const item of items) {
    const preferred = newsUpdate(item, read.get(item.id))?.index ?? coverage(item).index
    for (const index of new Set([preferred, ...item.parts.keys()])) {
      const part = item.parts[index]
      const { clip } = part
      const video = part.videos.find(v => v.id === clip.videoId)
      const range = clipRange(video, { ...clip, exact: true })
      if (!range || !video.duration || range.end - range.start > 45 || seen.has(video.id + ':' + range.start)) continue
      seen.add(video.id + ':' + range.start)
      lineup.push({ item, index, part, video, seconds: range.end - range.start })
      break
    }
    if (lineup.length === 6) break
  }
  return lineup
}
