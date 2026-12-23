import { createHash } from 'node:crypto'
import { categoryFor } from './briefing-topics.js'
import { commonsThumbnail, pageImages } from './sources.js'

// Only search for illustration subjects from the selected channels' articles.
// These pages never enter the evidence pool or the editorial model.
const context = new Map([
  ['AI News', ['Apprendimento profondo', 'Rete neurale artificiale', 'Robotica']],
  ['Israele/Palestina', ['Israele', 'Palestina']],
  ['Russia/Ucraina', ['Kiev', 'Ucraina']],
  ['ONU', ['Palazzo di vetro delle Nazioni Unite', 'Organizzazione delle Nazioni Unite']],
  ['Iran', ['Iran', 'Teheran']],
  ['Stati Uniti', ['Campidoglio (Washington)', 'Casa Bianca']],
  ['Unione europea', ['Parlamento europeo', 'Bruxelles']],
  ['Politica', ['Palazzo Montecitorio', 'Palazzo Chigi']],
  ['Economia', ['Borsa valori', 'Euro']],
  ['Tecnologia', ['Microprocessore', 'Computer']]
])
const key = s => s.replace(/_/g, ' ').trim().toLowerCase()

const related = [
  [/\b(openai|gpt|chatgpt)\b/i, ['ChatGPT', 'Sam Altman']],
  [/\b(anthropic|claude)\b/i, ['Dario Amodei']],
  [/\b(criptovalut\w*|binance|bitcoin|stablecoin|crypto)\b/i, ['Bitcoin', 'Blockchain']],
  [/\b(lunar\w*|superluna|artemis)\b/i, ['Luna']],
  [/\b(iran|teheran|hormuz)\b/i, ['Stretto di Hormuz', 'Iran']],
  [/\b(ucrain\w*|kiev|kyiv)\b/i, ['Kiev', 'Ucraina']]
]

function subjects(article) {
  const title = article.title
  const names = title.match(/\b[A-ZÀ-Ú][\p{L}’-]+(?: [A-ZÀ-Ú][\p{L}’-]+)+|\b[A-Z]{2,}\b/gu) || []
  const labels = [...(article.tags || []), article.index?.topic, ...(article.index?.subjects || [])]
    .filter(s => typeof s === 'string' && /^[\p{L}\p{N} ()'’.-]+$/u.test(s))
  const mentioned = labels.filter(s => key(title).includes(key(s)))
  const places = labels.filter(s => s === article.index?.topic && article.index?.category === 'Mondo')
  const section = categoryFor(article)
  const specific = related.flatMap(([pattern, terms]) => pattern.test(title) ? terms : [])
  const primary = [...places, ...names, ...mentioned].filter(s => !['AI', 'IA', 'Santo Stefano'].includes(s))
  return { primary: [...new Set([...primary, ...specific])], fallback: [...new Set([...labels, ...(context.get(section) || [])])] }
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
          /(?:logo|icon|disambig|question.mark|placeholder)/i.test(pageimage)) continue
      const page = 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(pageimage)
      photos.set(key(title), { page, image, subject: title, diagram: /\.svg$/i.test(pageimage) })
    }
  }
  const name = title => aliases.get(key(title)) || key(title)
  return { get: title => photos.get(name(title)), translation: title => labels.get(name(title)), failed }
}

export async function findCovers(articles, search = pageImages) {
  const queries = articles.map(subjects)
  const titles = [...new Set(queries.flatMap(q => q.primary.concat(q.fallback)))]
  const italian = await lookup(titles, search)
  const translated = [...new Set(titles.map(italian.translation).filter(Boolean))]
  const english = await lookup(translated, search, true)
  const used = new Set()
  function options(terms) {
    return terms.flatMap(term => {
      const name = italian.translation(term)
      const alternative = name && english.get(name)
      return [italian.get(term), alternative && { ...alternative, subject: term }].filter(Boolean)
    })
  }
  return queries.map(({ primary, fallback }) => {
    const exact = options(primary)
    const other = options(fallback)
    const candidates = exact.length ? exact : other
    const ordered = [...candidates.filter(p => !p.diagram), ...candidates.filter(p => p.diagram)]
    const best = ordered.find(p => !used.has(p.image)) || ordered[0]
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
  return { url: '/api/briefing/cover/' + id, page: cover.page, subject: cover.subject }
}
