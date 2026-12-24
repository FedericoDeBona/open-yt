import { createHash } from 'node:crypto'
import { categoryFor } from './briefing-topics.js'
import { commonsThumbnail, pageImages, publisherCovers } from './sources.js'

// Only search for illustration subjects from the selected channels' articles.
// These pages never enter the evidence pool or the editorial model.
const context = new Map([
  ['AI News', ['Centro elaborazione dati', 'Processore grafico']],
  ['Israele/Palestina', ['Gerusalemme', 'Striscia di Gaza']],
  ['Russia/Ucraina', ['Kiev', 'Cremlino di Mosca']],
  ['ONU', ['Palazzo di vetro delle Nazioni Unite', 'Consiglio di sicurezza delle Nazioni Unite']],
  ['Iran', ['Teheran', 'Stretto di Hormuz']],
  ['Stati Uniti', ['Campidoglio (Washington)', 'Casa Bianca']],
  ['Unione europea', ['Parlamento europeo', 'Bruxelles']],
  ['Politica', ['Palazzo Montecitorio', 'Palazzo Chigi']],
  ['Economia', ['Borsa Italiana', 'Banca centrale europea']],
  ['Tecnologia', ['Microprocessore', 'Computer']]
])
const key = s => s.replace(/_/g, ' ').trim().toLowerCase()

const related = [
  [/\b(openai|gpt|chatgpt)\b/i, ['ChatGPT', 'Sam Altman']],
  [/\b(anthropic|claude)\b/i, ['Dario Amodei']],
  [/\b(criptovalut\w*|binance|bitcoin|stablecoin|crypto)\b/i, ['Bitcoin', 'Blockchain']],
  [/\b(lunar\w*|superluna|artemis)\b/i, ['Luna']],
  [/\b(iran|teheran|hormuz)\b/i, ['Stretto di Hormuz', 'Iran']],
  [/\b(ucrain\w*|kiev|kyiv)\b/i, ['Kiev', 'Cremlino di Mosca']]
]

function subjects(article) {
  const title = article.title
  const names = title.match(/\b[A-ZÀ-Ú][\p{L}’-]+(?: [A-ZÀ-Ú][\p{L}’-]+)+|\b[A-Z]{2,}\b/gu) || []
  const labels = [...(article.tags || []), article.index?.topic, ...(article.index?.subjects || [])]
    .filter(s => typeof s === 'string' && /^[\p{L}\p{N} ()'’.-]+$/u.test(s))
  const mentioned = labels.filter(s => key(title).includes(key(s)))

  const section = categoryFor(article)
  const specific = related.flatMap(([pattern, terms]) => pattern.test(title) ? terms : [])
  const primary = [...names, ...mentioned].filter(s => !['AI', 'IA', 'Santo Stefano'].includes(s))
  const subjects = [...new Set([...primary, ...specific])]
  return { primary: subjects, fallback: [...new Set([...labels, ...(context.get(section) || [])])].filter(s => !subjects.includes(s)) }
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
