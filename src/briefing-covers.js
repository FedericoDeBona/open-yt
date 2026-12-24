import { createHash } from 'node:crypto'
import { commonsThumbnail, pageImages, publisherCovers } from './sources.js'

// Only search for illustration subjects from the selected channels' articles.
// These pages never enter the evidence pool or the editorial model.
const key = s => s.replace(/_/g, ' ').trim().toLowerCase()

function subjects(article) {
  const { title, tags = [], index } = article
  const visual = [...(index?.photos || []), ...tags]
  const names = title.match(/\b[A-ZÀ-Ú][\p{L}’-]+(?: [A-ZÀ-Ú][\p{L}’-]+)+|\b[A-Z]{2,}\b/gu) || []
  const primary = [...new Set([...visual, ...names])].filter(s => /^[\p{L}\p{N} ()'’.-]+$/u.test(s))
  const fallback = [...new Set([index?.topic, ...(index?.subjects || [])])]
    .filter(s => s && !primary.includes(s) && key(title).includes(key(s)))
  return { primary, fallback }
}

async function lookup(titles, search, english = false) {
  const photos = new Map()
  const labels = new Map()
  const aliases = new Map()
  const failed = new Set()
  // Titles and redirects are supplied by MediaWiki. The image URL must be
  // present in the search result, including for translated Wikipedia pages.
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50)
    const { query } = await search(batch, english).catch(() => ({}))
    if (!Array.isArray(query?.pages)) {
      for (const term of batch) failed.add(term)
      continue
    }
    for (const { from, to } of [...(query.normalized || []), ...(query.redirects || [])]) {
      aliases.set(key(from), key(to))
    }
    for (const { title, thumbnail, pageimage, langlinks } of query.pages) {
      const translation = langlinks?.find(link => link.lang === 'en')?.title
      if (translation) labels.set(key(title), translation)
      const image = commonsThumbnail(thumbnail?.source)
      if (!image || !pageimage || thumbnail.width < 240 || thumbnail.height < 145 ||
          /(?:\.svg$|logo|icon|disambig|question.mark|placeholder|flag|bandiera|coat.of.arms|emblem|stemma|seal.of|signature|locator|(?:^|[_ -])(?:map|mappa|montage|collage)[_. -])/i.test(pageimage)) continue
      const page = 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(pageimage)
      photos.set(key(title), { page, image, subject: title })
    }
  }
  const name = title => aliases.get(key(title)) || key(title)
  return { get: title => photos.get(name(title)), translation: title => labels.get(name(title)), failed }
}

export async function findCovers(articles, search = pageImages, existing = [], press = publisherCovers) {
  const used = new Set(existing)
  const news = await press(articles, used).catch(() => [])
  const queries = articles.map((article, i) => news[i] ? { primary: [], fallback: [] } : subjects(article))
  const titles = [...new Set(queries.flatMap(q => q.primary.concat(q.fallback)))]
  const italian = await lookup(titles, search)
  const translated = [...new Set(titles.map(italian.translation).filter(Boolean))]
  const english = await lookup(translated, search, true)
  function options(terms) {
    return terms.flatMap(term => {
      const name = italian.translation(term)
      const alternative = name && english.get(name)
      return [italian.get(term), alternative && { ...alternative, subject: term }].filter(Boolean)
    })
  }
  return queries.map(({ primary, fallback }, i) => {
    if (news[i]) return news[i]
    const best = options(primary.concat(fallback)).find(p => !used.has(p.image))
    if (best) {
      used.add(best.image)
      return { page: best.page, image: best.image, subject: best.subject }
    }
    // A provider error is retried, a successful search with no image is cached.
    return primary.concat(fallback).some(term => italian.failed.has(term) ||
      english.failed.has(italian.translation(term))) ? undefined : null
  })
}

export function coverReference(cover) {
  if (!cover?.image) return
  const id = createHash('sha256').update(cover.image).digest('hex')
  return { url: '/api/briefing/cover/' + id, page: cover.page, subject: cover.subject, context: cover.context }
}
