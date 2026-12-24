import { categories } from '../public/briefing-model.js'
import { createAI } from './ai.js'
import { AppError } from './state.js'

// Shared by the first draft and the classifier for archived or rewritten
// articles. Only the navigation vocabulary is fixed, never its triggers.
export const taxonomy = [
  'Scegli una sola categoria tra ' + categories.join(', ') + '. Usa il fatto centrale e il senso dell’intero articolo. Ignora i riferimenti incidentali.',
  'Politica riguarda la politica italiana. Per gli affari internazionali scegli la categoria geografica o istituzionale più specifica disponibile. Usa Mondo solo se nessuna è adatta. AI News riguarda le novità tecniche e la ricerca sull’intelligenza artificiale. Per le ricadute in altri ambiti scegli il settore direttamente interessato.',
  'Indica in topic un tema riutilizzabile di 1-3 parole. In subjects elenca 2-4 temi centrali, includendo il settore più ampio, eventuali sinonimi e gli argomenti impliciti pertinenti. Queste parole servono per i filtri tematici.',
  'In tags indica uno o due nomi propri o voci enciclopediche utili a cercare fotografie su Wikipedia. Devono identificare soggetti concreti legati al fatto. Evita descrizioni di scene immaginarie e associazioni generiche con la categoria.'
].join(' ')

const prompt = [
  'Classifica gli articoli in italiano in base a titolo e sintesi. La sezione preliminare può essere imprecisa.',
  taxonomy,
  'Riusa un topic in known solo quando è pertinente. Ogni id una sola volta. Formato {"items":[{"id":0,"category":"...","topic":"...","subjects":["..."],"tags":["..."]}]}.'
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
  return [...previous, name]
}

const vocabulary = new Map(categories.map(name => [normalize(name), name]))
const labels = values => [...new Set(values.map(label).filter(Boolean))]

export function topicIndex(section, row, known = new Map()) {
  const category = vocabulary.get(normalize(label(row?.category)))
  const name = label(row?.topic)
  if (!category || !name || !Array.isArray(row.subjects)) return
  const topic = known.get(normalize(name)) || name
  known.set(normalize(name), topic)
  const photos = Array.isArray(row.tags) ? labels(row.tags) : []
  return { section, category, topic, subjects: labels(row.subjects), photos, version: 1 }
}

// Neither channel identity nor the reader’s preferences go to the model.
export async function classifyTopics(batch, known, generate = createAI().generate) {
  const articles = batch.map(({ section, title, summary }, id) => ({ id, section, title, summary }))
  const { items } = await generate(prompt, { articles, known }, 4500)
  if (!Array.isArray(items)) throw new Error('Invalid topic index')
  const names = new Map(known.map(name => [normalize(name), name]))
  return articles.map(({ id, section }) => {
    const rows = items.filter(item => item?.id === id)
    if (rows.length === 1) return topicIndex(section, rows[0], names)
  })
}

function current(article) {
  if (article.index?.section === article.section) return article.index
}

export function categoryFor(article) {
  return vocabulary.get(normalize(current(article)?.category || '')) ||
    vocabulary.get(normalize(article.section || '')) || 'In classificazione'
}

export function topicFor(article) {
  return current(article)?.topic || article.tags?.[0] || 'Altri temi'
}

// Apply only the reader's terms, as whole words. Compound labels separated
// by a slash can be entered in either order regardless of the subject.
export function exclusionFilter(exclusions) {
  const terms = exclusions.map(normalize)
  return article => {
    if (!terms.length) return false
    const index = current(article)
    const fields = [categoryFor(article), topicFor(article), ...(index?.subjects || [])]
    if (!index) fields.push(...(article.tags || []), article.title, article.summary)
    return fields.filter(Boolean).some(value => {
      const field = ' ' + normalize(value) + ' '
      const reversed = value.includes('/') && normalize(value.split('/').reverse().join(' '))
      return terms.some(term => field.includes(' ' + term + ' ') || reversed === term)
    })
  }
}
