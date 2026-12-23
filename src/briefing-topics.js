import { categories } from '../public/briefing-model.js'
import { createAI } from './ai.js'
import { AppError } from './state.js'

const prompt = [
  'Assegna a ogni articolo una sola categoria principale (category), scegliendo esattamente tra: ' + categories.join(', ') + '. Usa titolo e sintesi. La sezione preliminare può essere imprecisa.',
  'Politica per la politica italiana, Mondo per diplomazia, politica estera e conflitti, Economia per aziende, mercati e lavoro, Tecnologia per IA e innovazione digitale, Scienza per ricerca, salute e ambiente, Cultura per storia e spettacoli, Società per cronaca, giustizia e questioni sociali. Scegli in base al fatto centrale.',
  'Crea un indice tematico in italiano. Per ogni id restituisci un solo sottotema (topic) della sezione e 2-5 argomenti centrali (subjects) per filtrare la notizia.',
  'Usa topic brevi e riutilizzabili, di 1-3 parole. Riusa la stessa dicitura per articoli affini anche se cambiano protagonisti e date. Evita titoli, nomi di singole persone, anni e ripetizioni della sezione.',
  'Per Politica e Mondo usa il paese o il conflitto al centro della vicenda. Usa Italia per governo, parlamento, partiti e amministrazioni italiane, anche quando discutono aiuti esteri. Usa Israele/Palestina per Gaza, Hamas, Cisgiordania e la questione israelo-palestinese. Usa Russia/Ucraina per la guerra in Ucraina. Per altre vicende usa il paese, l’area o l’istituzione pertinente, come Iran, Stati Uniti, Unione europea o ONU.',
  'Nelle altre sezioni scegli ambiti concreti come Energia, Lavoro, Intelligenza artificiale, Cinema, Giustizia, Migrazioni, Calcio o Clima.',
  'Non usare MAI come topic il nome della sezione. In Cronaca raggruppa i processi in Giustizia. Per i prezzi del cibo in Economia scegli Alimentari. Per la Storia scegli il periodo o il paese. Anche se c’è una sola notizia assegna un sottotema preciso.',
  'Nei subjects includi categorie, sinonimi e temi più precisi, anche impliciti, per esempio Sport e Calcio per i Mondiali, Clima e Riscaldamento globale per la crisi climatica. Per inserzioni e promozioni usa Sponsor e Pubblicità. Ignora riferimenti incidentali, per esempio la professione sportiva del protagonista di un processo.',
  'Formato {"items":[{"id":0,"category":"Politica","topic":"Italia","subjects":["Manovra","Bilancio","Fisco"]}]}. Ogni id una sola volta.'
].join(' ')

const normalize = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function label(value) {
  if (typeof value !== 'string' || /https?:|www\.|[\p{C}<>]/iu.test(value)) return ''
  const text = value.trim().replace(/\s+/g, ' ')
  return text.length <= 48 && normalize(text).length >= 2 ? text : ''
}

export function changeExclusions(previous, value, excluded) {
  const name = label(value)
  if (!name || typeof excluded !== 'boolean') throw new AppError(400, 'Inserisci un tema da 2 a 48 caratteri.')
  const matches = term => normalize(term) === normalize(name)
  if (!excluded) return previous.filter(term => !matches(term))
  if (previous.some(matches)) return previous
  if (previous.length >= 50) throw new AppError(400, 'Puoi escludere fino a 50 temi.')
  return [...previous, name]
}

export function sectionFor(section) {
  if (/^(esteri|politica( italiana| interna| nazionale| internazionale| estera)?|geopolitica|mondo|internazionale)$/i.test(section)) return 'Politica'
  if (/^cultura (e|&) spettacol[oi]$/i.test(section)) return 'Cultura'
  return section
}

// The top bar uses a small fixed vocabulary. Retain the detailed index for
// exclusions, including while older articles await their first category.
export function categoryFor(article) {
  const section = sectionFor(article.section)
  const indexed = article.index?.section === section && article.index?.category
  const category = categories.includes(indexed) ? indexed : section
  // The model sometimes repeats the preliminary 'Politica' for foreign affairs.
  if (category === 'Politica' || category === 'Mondo') return topicFor(article) === 'Italia' ? 'Politica' : 'Mondo'
  if (categories.includes(category)) return category
  if (/finanza|lavoro|impres/i.test(section)) return 'Economia'
  if (/ambiente|salute|ricerca/i.test(section)) return 'Scienza'
  if (/digital|innovazione|informatica/i.test(section)) return 'Tecnologia'
  if (/cinema|spettacolo|storia|musica/i.test(section)) return 'Cultura'
  return 'Società'
}

function canonical(name, section) {
  const key = normalize(name)
  if (section !== 'Politica') return name
  if (/^(israele palestina|palestina israele|gaza|striscia di gaza|cisgiordania|conflitto israelo palestinese)$/.test(key)) return 'Israele/Palestina'
  if (/^(russia ucraina|ucraina russia|ucraina|guerra in ucraina|conflitto russo ucraino)$/.test(key)) return 'Russia/Ucraina'
  if (/^(usa|stati uniti d america)$/.test(key)) return 'Stati Uniti'
  if (/^(italia|politica italiana)$/.test(key)) return 'Italia'
  return name
}

// Classify the finished articles independently from sources and reader preferences.
// Small editions and saved editions use the same index as new headlines.
export async function classifyTopics(batch, known, generate = createAI().generate) {
  const articles = batch.map(({ section, title, summary }, id) => ({
    id, section: sectionFor(section), title, summary: summary.slice(0, 420)
  }))
  const { items } = await generate(prompt, { articles, known }, 2700)
  if (!Array.isArray(items)) throw new Error('Invalid topic index')
  const labels = new Map(known.map(name => [normalize(name), name]))
  return articles.map(({ id, section }) => {
    const rows = items.filter(item => item?.id === id)
    if (rows.length !== 1 || !Array.isArray(rows[0].subjects)) return
    const name = canonical(label(rows[0].topic), section)
    if (!name || normalize(name) === normalize(section)) return
    const topic = labels.get(normalize(name)) || name
    labels.set(normalize(name), topic)
    const subjects = [...new Set(rows[0].subjects.map(label).filter(Boolean))].slice(0, 6)
    const nameKey = normalize(label(rows[0].category))
    const category = categories.find(c => normalize(c) === nameKey)
    return { section, topic, subjects, category: categoryFor({ section, index: { section, topic, category } }) }
  })
}

export function topicFor(article) {
  const section = sectionFor(article.section)
  if (article.index?.section === section) return article.index.topic
  const head = normalize([article.title, ...article.tags].join(' '))
  if (section === 'Politica') {
    if (/\b(gaza|hamas|palestin\w*|cisgiordania)\b/.test(head)) return 'Israele/Palestina'
    if (/\b(ucrain\w*|kiev|kyiv)\b/.test(head)) return 'Russia/Ucraina'
    if (/\b(italia|italian\w*|camera|senato|parlamento italiano|pd|m5s|meloni|schlein|manovra)\b/.test(head)) return 'Italia'
  }
  return article.tags[0] || 'Altri temi'
}

const aliases = [
  ['sport', /\b(sportiv[aoie]|calcio|serie a|champions league|tennis|formula 1|motogp|olimpiadi|pallacanestro|ciclismo|basket|mondiali di calcio)\b/],
  ['clima', /\b(climatic\w*|riscaldamento globale|el nino|global warming)\b/],
  ['sponsor', /\b(sponsor\w*|partnership commerciale)\b/],
  ['pubblicita', /\b(pubblicit\w*|codice sconto|messaggio promozionale|contenuto promozionale|inserzione)\b/]
]

export function exclusionFilter(exclusions) {
  const terms = exclusions.map(term => normalize(term).replace(/^ucraina russia$/, 'russia ucraina')
    .replace(/^palestina israele$/, 'israele palestina'))
  return article => {
    if (!terms.length) return false
    const section = sectionFor(article.section)
    const index = article.index?.section === section ? article.index : undefined
    const fields = [categoryFor(article), topicFor(article), ...article.tags, ...(index?.subjects || [])]
    // Prefer the actual subject over incidental words like “clima politico”.
    if (!index) fields.push(article.title, article.summary)
    const text = fields.map(normalize).join(' | ')
    const related = aliases.filter(([, pattern]) => pattern.test(text)).map(([name]) => name)
    const topics = ' ' + [text, ...related].join(' | ') + ' '
    const headline = ' ' + normalize(article.title) + ' '
    return terms.some(term => topics.includes(' ' + term + ' ') ||
      (!aliases.some(([name]) => term === name) && headline.includes(' ' + term + ' ')))
  }
}
