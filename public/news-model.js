import { entertainmentKind, videoFirst } from './news-quality.js'

export const storyId = story => story.id || story.videos?.[0]?.id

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
  return [...names].map(name => ({ name, theme: name, prompt: name }))
}

// Scheduled updates can return several “tag · message” warnings together.
export function newsStatus({ updating, settings, error, warning = '' }, category) {
  if (category === 'Salvate') return ''
  if (updating) return ''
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
  const stories = taggedStories(edition.articles, tag)
  const recaps = stories.filter(story => story.clips?.length)
  // Only installations without configured tags still generate standalone articles.
  return edition.settings.tags || recaps.length ? recaps : stories
}

export function clipTitle(story, clip) {
  // Legacy recaps combined the subject and headline in one field. Keep product
  // names on isolated releases, but avoid repeating the section above every row.
  const [subject, ...rest] = clip.model.split(' · ')
  const repeated = subject === clip.section && story.clips.some(other => other !== clip && other.section === clip.section)
  const legacy = (story.weekly || repeated) && rest.join(' · ')
  const title = clip.headline || legacy || clip.model
  return title.charAt(0).toUpperCase() + title.slice(1)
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

function cover(story, sources, clip) {
  const index = story.sources?.findIndex(s => s.url === sources[0]?.url)
  const shared = !!clip?.videoId && story.clips?.some(c => c.videoId === clip.videoId && c !== clip)
  return {
    ...(index >= 0 && storyId(story) && { photo: '/api/news/photo/' + encodeURIComponent(storyId(story)) + '/' + index }),
    ...(shared && { shared: true })
  }
}

// Keep each passage's evidence separate. Sharing a topic doesn't imply
// that all the channels in the group reported every individual claim.
export function deskItems(story, tag) {
  if (!story.clips?.length) {
    const { title, summary, videos = [], sources = [], detail, check } = story
    const published = publicationTime(story, videos[0])
    const part = { title, published, videos, sources, check, ...cover(story, sources), clip: { label: summary, detail } }
    return [{ id: storyId(story), title, tag: tag.name, published, parts: [part],
      version: JSON.stringify([[title, summary, ...videos.map(v => v.id), ...sources.map(s => s.url)]]) }]
  }
  const groups = new Map()
  const theme = tag.theme || tag.name
  const kind = entertainmentKind(tag)
  for (const clip of story.clips) {
    const subject = clip.model.split(' · ')[0].trim()
    // A broad section may contain unrelated events. The server already
    // consolidates the channels that report the same fact into one clip.
    const grouped = kind || theme === 'IA'
    const repeated = story.clips.some(other => other !== clip && other.model.split(' · ')[0].trim() === subject)
    const topic = grouped ? subject : clip.thread || (!clip.section && !repeated ? subject : clipTitle(story, clip))
    const id = tag.name + '/' + (normalize(topic) || clip.videoId || clip.source?.url)
    if (!groups.has(id)) groups.set(id, {
      id, topic, tag: tag.name, theme, kind, videoFirst: videoFirst(tag), parts: []
    })
    const { videos, sources } = clipReferences(story, clip)
    const published = clip.publishedAt || publicationTime(story, videos[0])
    const previous = grouped ? clip.previousSubject : clip.previousThread || clip.previousTitle
    const previousId = previous && tag.name + '/' + normalize(previous)
    const parts = groups.get(id).parts
    const title = clipTitle(story, clip)
    const same = parts.find(p => normalize(p.title) === normalize(title) && normalize(p.clip.label || '') === normalize(clip.label || ''))
    if (same) {
      for (const v of videos) if (!same.videos.some(other => other.id === v.id)) same.videos.push(v)
      for (const s of sources) if (!same.sources.some(other => other.url === s.url)) same.sources.push(s)
      continue
    }
    parts.push({ title, clip, videos, sources, published, previousId, ...cover(story, sources, clip) })
  }
  for (const item of groups.values()) {
    item.parts.sort((a, b) => b.published - a.published)
    const { parts } = item
    const first = parts[0]
    item.published = first.published
    item.title = parts.length === 1 ? first.title : item.topic
    item.version = JSON.stringify(parts.map(p => [p.title, p.clip.label, ...p.videos.map(v => v.id).sort(), ...p.sources.map(s => s.url).sort()]).sort())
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

// Only count sources attached to the same fact. An outlet may publish several articles.
export function citations(part) {
  const links = new Map()
  for (const source of part.sources || []) {
    const url = URL.parse(source.url)
    if (url?.protocol !== 'https:' || url.username || url.password) continue
    const publisher = url.hostname.replace(/^www\./, '')
    links.set(url.href, { url: url.href, publisher, title: source.title?.replace(url.hostname + ' · ', '') || publisher, quote: source.quote })
  }
  for (const video of part.videos || []) {
    if (!/^[\w-]{11}$/.test(video.id)) continue
    const url = 'https://www.youtube.com/watch?v=' + video.id
    const label = part.clip?.passages?.find(p => p.videoId === video.id)?.label
    links.set(url, { url, publisher: video.author || 'YouTube', youtube: true, title: video.title,
      summary: label !== part.clip?.label ? label : undefined })
  }
  return [...links.values()]
}

export function sourcesFor(item) {
  let index = 0, publishers = []
  for (const [i, part] of item.parts.entries()) {
    const names = new Map()
    for (const source of citations(part)) names.set(source.publisher.toLowerCase().trim(), source.publisher)
    if (names.size > publishers.length) {
      index = i
      publishers = [...names.values()]
    }
  }
  return { index, publishers }
}

// Choose the headline separately from coverage. Older editions have no
// launch flag and sometimes repeat a whole demo description as the title.
export function newsLead(item, update) {
  const tech = ['IA', 'Tech', 'AI e tech'].includes(item.theme)
  const priority = part => {
    if (part.clip.launch) return 2
    if (tech && (part.title.length > 100 || normalize(part.title) === normalize(part.clip.label || ''))) return 0
    return 1
  }
  const best = Math.max(...item.parts.map(priority))
  const candidates = item.parts.filter(part => priority(part) === best)
  const changed = item.parts[update?.index]
  const part = candidates.includes(changed) ? changed : candidates[sourcesFor({ parts: candidates }).index]
  const summary = part === changed ? update.text : part.clip.label
  return { part, index: item.parts.indexOf(part),
    summary: summary && normalize(summary) !== normalize(part.title) ? summary : '' }
}

export function primaryVideo(part) {
  return part.videos.find(video => video.id === part.clip.videoId) || part.videos[0]
}

// Older editions and local bookmarks were generated with a hard 85 character
// limit (84 after trimming a space). Keep the original grouping and read keys.
export function readerTitle({ title, clip }) {
  if (!clip?.label || clip.completeHeadline || (title.length !== 84 && title.length !== 85)) return title
  // Prefer a self-contained announcement before an explanatory clause.
  const [lead, tail] = title.split(/, (?=modell|nuov|soprannominat|prim|con )/i)
  if (tail && lead.length >= 20 && /\b(rilascia|pubblica|annuncia|lancia|presenta)\w*/i.test(lead)) return lead
  const last = title.split(/\s+/).at(-1)
  const evidence = [clip.label, clip.detail].filter(Boolean).join(' ')
  const words = normalize(evidence).split(' ')
  const continued = evidence.includes(title + ' ') || words.some((word, i) => word === normalize(last) &&
    /^\p{Lu}/u.test(last) && /^\d/.test(words[i + 1]))
  if (/[.!?]$/.test(title) || (!continued && !/[,;:]$/.test(title) &&
      (words.includes(normalize(last)) && last.length >= 4 || /\d+ \p{L}+$/u.test(title)))) return title
  const sentence = clip.label.split(/(?<!\b[A-Z]\.)(?<=[.!?])\s+(?=[A-ZÀ-Ü])/u)[0].trim()
  return sentence.replace(/\.$/, '') || title
}

// A single roundup can announce many works. Use the work's own title even
// when the trailer is still loading, and keep the headline for the reader.
export function newsCardTitle(item, part) {
  if (!item.videoFirst) return readerTitle(part)
  if (item.kind && item.topic) return item.topic
  return primaryVideo(part)?.title || readerTitle(part)
}

// Count distinct publishers of the same fact, never raw views or separate
// developments in a product roundup.
export function popularity(item) {
  return Math.max(sourcesFor(item).publishers.length, coverage(item).channels.length)
}

const official = new Map([
  ['anthropic.com', /\b(anthropic|claude|opus|sonnet|haiku)\b/i],
  ['claude.com', /\b(anthropic|claude|opus|sonnet|haiku)\b/i],
  ['openai.com', /\b(openai|chatgpt|gpt|codex|sora|skydive)\b/i],
  ['blog.google', /\b(google|gemini|deepmind|android|veo)\b/i],
  ['deepmind.google', /\b(deepmind|google|gemini|veo)\b/i],
  ['apple.com', /\b(apple|iphone|ios|macos)\b/i],
  ['blogs.microsoft.com', /\b(microsoft|windows|copilot)\b/i],
  ['nasa.gov', /\bnasa\b/i], ['esa.int', /\besa\b/i]
])

export function officialSource(clip, sources) {
  return citations({ sources }).some(s => s.quote && official.get(s.publisher)?.test(clip.model || clip.headline))
}

function scorePart(part, now) {
  const primary = officialSource(part.clip, part.sources)
  const importance = part.clip.importance ?? (part.clip.launch ? 9 : 5)
  const days = Math.max(0, now - (part.published || 0)) / 86400000
  const count = popularity({ parts: [part] })
  // Diminishing returns keep syndicated stories from overwhelming new releases.
  const score = 45 * count / (count + 2) + 3 * importance + 15 * Math.max(0, 1 - days / 7) + (primary ? 10 : 0)
  return { score, priority: !!part.clip.launch && primary && importance >= 8 && days < 7 }
}

export function rankNews(items, now = Date.now()) {
  const ranked = items.map(item => {
    const parts = item.parts.map(p => scorePart({ ...p, published: p.published || item.published }, now))
    return { item, score: Math.max(...parts.map(p => p.score)), priority: parts.some(p => p.priority) }
  }).sort((a, b) => b.score - a.score || b.item.published - a.item.published)
  const firstRelease = ranked.findIndex(row => row.priority)
  const size = newsPageSize(true)
  if (firstRelease >= size) ranked.splice(size - 1, 0, ...ranked.splice(firstRelease, 1))
  return ranked.map(row => row.item)
}

export const newsPageSize = category => category ? 6 : 8

// The highest ranked story in each section sets its position.
export function newsPage(ranked, labels, category, pages = 1) {
  if (!ranked.length) return []
  if (category === 'Salvate') return [{ title: '', items: ranked }]
  const size = newsPageSize(category)
  const first = ranked.slice(0, size)
  const mixed = !category && new Set(first.map(item => item.tag)).size > 1
  const groups = sectionGroups(first, labels, mixed)
  const meaningful = groups.length >= 2 && groups.every(({ title, items }) => {
    const name = normalize(title || '')
    return items.length >= 2 && name && name !== normalize(category || '') && !/^(?:altr[ei]\b|altro$|in evidenza$)/.test(name)
  })
  if (!category && (!meaningful || !labels)) {
    const topics = Map.groupBy(ranked.slice(0, size * pages), item => item.tag)
    return Array.from(topics, ([title, items]) => ({ title, items }))
  }
  if (!meaningful) return [{ title: '', items: ranked.slice(0, size * pages) }]
  // Loading more must not reshuffle the first page or create a heading
  // for a lone story that happens to match a later one.
  const more = ranked.slice(size, size * pages)
  if (more.length) groups.push({ title: '', items: more })
  return groups.sort((a, b) => ranked.indexOf(a.items[0]) - ranked.indexOf(b.items[0]))
}

// Keep a section together even when its stories span dates or tags. The
// caller supplies the editorial ranking, which also orders the sections.
export function sectionGroups(items, labels = {}, mixed = false) {
  const grouped = new Map(), other = []
  for (const item of items) {
    const title = labels[item.id] || item.parts[0].clip.section
    const key = title && normalize(title)
    if (!key) continue
    if (!grouped.has(key)) grouped.set(key, { title, items: [] })
    grouped.get(key).items.push(item)
  }
  const groups = [...grouped.values()].filter(g => g.items.length > 1)
  if (!groups.length && !mixed) return []
  const assigned = new Set(groups.flatMap(g => g.items))
  for (const item of items) if (!assigned.has(item)) other.push(item)
  if (mixed) {
    for (const [tag, entries] of Map.groupBy(other, item => item.tag)) {
      groups.push({ title: tag, items: entries })
    }
  } else if (other.length) groups.push({ title: 'Altre notizie', items: other })
  return groups
}

// Match facts before counting additions. An earlier row can explain only one
// current development, even when two updates share a title or a video.
export function newsUpdate(item, version) {
  if (!version || version === item.version || item.provisional) return
  let before
  try { before = JSON.parse(version) } catch { return }
  if (!Array.isArray(before) || !before.length || !before.every(row => Array.isArray(row) &&
    typeof row[0] === 'string' && typeof row[1] === 'string')) return
  const remaining = new Set(before)
  const unmatched = new Set(item.parts.keys())
  const revised = []
  function match(test, compare = false) {
    for (const index of unmatched) {
      const part = item.parts[index]
      const row = [...remaining].find(old => test(part, old))
      if (!row) continue
      remaining.delete(row)
      unmatched.delete(index)
      if (!compare) continue
      const earlier = row[1]
      const sentences = (part.clip.label || '').split(/(?<=[.!?])\s+/)
      const text = sentences.filter(s => !normalize(earlier).includes(normalize(s))).join(' ')
      if (text) revised.push({ index, text, earlier })
    }
  }
  match((p, [, label]) => normalize(p.clip.label || '') === normalize(label))
  match((p, [title]) => normalize(p.title) === normalize(title) || p.clip.previousTitle === title, true)
  // A single rewritten article hasn't necessarily gained a second event.
  if (item.parts.length === 1 && before.length === 1) match(() => true, true)
  const added = [...unmatched]
  if (added.length && (remaining.size < before.length || item.parts.length > before.length)) {
    return { added, revised }
  }
  if (revised.length) return revised.length === 1 ? revised[0] : { ...revised[0], revised }
  if (added.length) return { index: added[0], text: item.parts[added[0]].clip.label }
  const known = new Set(before.flatMap(row => row.slice(2)))
  for (const [index, part] of item.parts.entries()) {
    const source = citations(part).find(s => !known.has(s.youtube ? new URL(s.url).searchParams.get('v') : s.url))
    if (source) return { index, source: true, text: 'Nuova fonte · ' + (source.youtube ? source.publisher : source.title) }
  }
}

// Older editions may have a single paragraph which repeats the lead before
// adding new facts. Keep the extra information and group it only when its
// subject is identifiable, otherwise it belongs in the article body.
export function readerDetails(clip) {
  const summary = normalize(clip.label || '')
  const insights = (clip.insights || []).filter(({ text }) => normalize(text) !== summary)
  let detail = clip.detail?.trim() || ''
  if (!detail || normalize(detail) === summary) return { insights }
  const end = summary.split(' ').slice(-6).join(' ')
  const split = detail.search(/(?<!\b[A-Z]\.)(?<=[.!?])\s+|, (?=con )/)
  if (end.length > 18 && split > 0 && normalize(detail.slice(0, split)).endsWith(end)) {
    detail = detail.slice(split).replace(/^(?:, con |\s+)/, '')
    detail = detail.charAt(0).toUpperCase() + detail.slice(1)
  }
  if (insights.length) return { detail, insights }
  const body = []
  for (const text of detail.split(/(?<!\b[A-Z]\.)(?<=[.!?])\s+(?=[A-ZÀ-Ü])/u)) {
    if (summary.includes(normalize(text))) continue
    const title = [
      [/\b(prezz[io]|costa|costi|tariff[ae])\b/i, 'Costi e condizioni'],
      [/\b(disponibil\w*|accesso|accedere|abbonati)\b/i, 'Disponibilità e accesso'],
      [/\b(test|benchmark|prove|risultati|punteggi\w*)\b/i, 'Le prove e i risultati'],
      [/\b(uscita|debutto|esce|in sala)\b/i, 'Quando esce'],
      [/\b(licenza|licenze)\b/i, 'La licenza'],
      [/\b(utenti possono|permette di|consente di)\b/i, 'Come si usa']
    ].find(([pattern]) => pattern.test(text))?.[1]
    if (!title) body.push(text)
    else {
      const match = insights.find(row => row.title === title)
      if (match) match.text += ' ' + text
      else insights.push({ title, text })
    }
  }
  return { detail: body.join(' '), insights }
}

export function insightsFor(clip) {
  return readerDetails(clip).insights
}
