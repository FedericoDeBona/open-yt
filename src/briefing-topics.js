import { categories } from '../public/briefing-model.js'
import { createAI } from './ai.js'
import { AppError } from './state.js'

const prompt = [
  'Assegna a ogni articolo una sola categoria principale (category), scegliendo esattamente tra: ' + categories.join(', ') + '. Usa titolo e sintesi. La sezione preliminare può essere imprecisa.',
  'Politica per la politica italiana. Usa la categoria geografica o istituzionale più precisa per diplomazia, politica estera e conflitti. Riserva Mondo ai casi residui e indica il paese o istituzione in topic. Economia per aziende, mercati e lavoro, AI News per modelli, agenti, ricerca e strumenti di intelligenza artificiale, Tecnologia per il resto dell’innovazione digitale, Scienza per ricerca, salute e ambiente, Cultura per storia e spettacoli, Società per cronaca, giustizia e questioni sociali. Scegli in base al fatto centrale.',
  'Per i lanci di modelli, tecniche generative, agenti, benchmark e strumenti IA scegli AI News anche se il titolo contiene solo il nome del prodotto. Per borsa, assunzioni, truffe, proteste, diritti e impatto culturale scegli il settore corrispondente anche se si parla di IA. Per nazioni senza una categoria dedicata scegli la loro area geografica e conserva il paese nel topic.',
  'Crea un indice tematico in italiano. Per ogni id restituisci un solo sottotema (topic) della sezione e 2-5 argomenti centrali (subjects) per filtrare la notizia.',
  'Usa topic brevi e riutilizzabili, di 1-3 parole. Riusa la stessa dicitura per articoli affini anche se cambiano protagonisti e date. Evita titoli, nomi di singole persone, anni e ripetizioni della sezione.',
  'Per Politica e tutte le categorie internazionali usa il paese o il conflitto al centro della vicenda. Usa Italia per governo, parlamento, partiti e amministrazioni italiane, anche quando discutono aiuti esteri. Usa Israele/Palestina per Gaza, Hamas, Cisgiordania e la questione israelo-palestinese. Usa Russia/Ucraina per la guerra in Ucraina. Per altre vicende usa il paese, l’area o l’istituzione pertinente, come Iran, Stati Uniti, Unione europea o ONU.',
  'Nelle altre sezioni scegli ambiti concreti come Energia, Lavoro, Intelligenza artificiale, Cinema, Giustizia, Migrazioni, Calcio o Clima.',
  'Il topic può ripetere una categoria geografica o istituzionale. Evita invece di ripetere categorie generiche. In Cronaca raggruppa i processi in Giustizia. Per i prezzi del cibo in Economia scegli Alimentari. Per la Storia scegli il periodo o il paese. Anche se c’è una sola notizia assegna un sottotema preciso.',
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

const international = [
  ['Afghanistan/Pakistan', /\b(?:afghanistan|afganistan)\b.*\bpakistan\b|\bpakistan\b.*\b(?:afghanistan|afganistan)\b/],
  ['Israele/Palestina', /\b(gaza|hamas|palestin\w*|cisgiordania|west bank)\b/],
  ['Russia/Ucraina', /\b(ucrain\w*|kiev|kyiv|donbass?|zelensk\w*)\b/],
  ['Iran', /\b(iran|iranian\w*|teheran|hormuz)\b/],
  ['Israele/Palestina', /\b(israele|israelian\w*|tel aviv|gerusalemme)\b/],
  ['ONU', /\b(onu|nazioni unite|guterres|consiglio di sicurezza|casch[io] blu|caschett[oi] blu)\b/],
  ['Unione europea', /\b(ue|unione europea|parlamento europeo|commissione europea)\b/],
  ['Stati Uniti', /\b(stati uniti|casa bianca)\b/]
]
// Keep the country in topic and expose only a stable regional label in
// the tab bar. Model-generated strings never become new navigation items.
const regions = {
  Europa: 'AL AD AT BY BE BA BG HR CY CZ DK EE FI FR DE GR HU IS IE XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH GB VA',
  'Medio Oriente': 'BH IQ JO KW LB OM QA SA SY TR AE YE',
  Asia: 'AF AM AZ BD BT BN KH CN GE HK IN ID JP KZ KP KR KG LA MY MV MN MM NP PK PH SG LK TW TJ TH TL TM UZ VN',
  Africa: 'DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW',
  Americhe: 'AG AR BS BB BZ BO BR CA CL CO CR CU DM DO EC SV GD GT GY HT HN JM MX NI PA PY PE PR KN LC VC SR TT UY VE GL',
  Oceania: 'AU NZ FJ KI MH FM NR PW PG WS SB TO TV VU'
}
const countryNames = new Intl.DisplayNames('it', { type: 'region' })
const regionByCountry = new Map(Object.entries(regions).flatMap(([region, list]) =>
  list.split(' ').map(code => [normalize(countryNames.of(code)), region])))
const worldLabels = new Set([...international.map(([name]) => name), ...Object.keys(regions)])
const aliasesByRegion = new Map([
  ['sud sudan', 'Africa'], ['congo', 'Africa'], ['santa sede', 'Europa'], ['vaticano', 'Europa'],
  ['birmania', 'Asia'], ['myanmar', 'Asia'], ['america latina', 'Americhe'], ['sud est asiatico', 'Asia'],
  ['nato', 'Europa'], ['inghilterra', 'Europa'], ['gran bretagna', 'Europa']
])
const regionFor = name => regionByCountry.get(normalize(name)) || aliasesByRegion.get(normalize(name))

const aiTerms = /\b(intelligenza artificiale|artificial intelligence|ai news|openai|anthropic|chatgpt|deepseek|gpt\d*|llm|gemini|claude|midjourney|mistral ai|qwen|seedance|kling|nano banana|copilot|modelli linguistici|modelli generativi|reti neurali)\b/

// Resolve the same flat labels immediately for cached and unindexed news.
// Never lower-case the Italian preposition “ai” into an AI signal.
export function categoryFor(article) {
  const section = sectionFor(article.section)
  const index = article.index?.section === section ? article.index : undefined
  const category = categories.includes(index?.category) ? index.category : section
  const title = article.title || ''
  const topic = index?.topic || ''
  const labels = [topic, ...(article.tags || [])]
  const head = normalize(title)
  const ai = text => /\b(?:AI|IA)\b/.test(text) || aiTerms.test(normalize(text))
  const technology = category === 'Tecnologia' || category === 'Scienza'
  const internationalNews = category === 'Politica' || category === 'Mondo' || worldLabels.has(category)
  const aiSubject = category === 'AI News' || ai(title) || ai(topic) ||
    (technology && [...labels, ...(index?.subjects || [])].some(ai))
  if (aiSubject) {
    // The subject of a story takes precedence over a company or a passing
    // mention of AI, especially for articles indexed before this taxonomy.
    if (/\b(borsa|nasdaq|quotazione|azioni|immobiliar\w*|assunzioni|licenziament\w*|mercati|listino|fatturato|stipendi|dazi|export|trimestrale|investiment\w*|crescita eurozona)\b/.test(head)) return 'Economia'
    if (/\b(dadaismo|mostra d arte|cinema|arte contemporanea)\b/.test(head)) return 'Cultura'
    if (/\b(protest\w*|truff\w*|manifestazion\w*|lavoro|educazione|bambin\w*|antropologic\w*)\b/.test(head)) return 'Società'
    if (/\b(regolamentazione|normativa|restrizioni|legge)\b/.test(head)) return internationalNews ? category : 'Tecnologia'
    const technical = /\b(modell\w*|agent[ei]|benchmark|llm|generativ\w*|gpt\w*|chatbot|addestramento|inferenza|genera|ragionamento|strument\w*|versione|rilasci\w*|lancia|presenta|speriment\w*|testa\w*|ricerca|ricercatori)\b/.test(head)
    if (technical || (category === 'AI News' && !index) || (technology && /^(openai|deepseek|chatgpt|gemini|claude)\b/.test(head))) return 'AI News'
    if (category === 'AI News') return 'Tecnologia'
  }
  const focus = international.find(([, pattern]) => pattern.test(head))?.[0] || (/\bUSA\b/.test(title) && 'Stati Uniti')
  // When the headline leads with a conflict, keep it under that conflict
  // even when the index emphasizes its economic consequences.
  if (focus && /^(tensioni|guerra|conflitto|attacc\w*|raid|bombardament\w*|tregua)\b/.test(head) &&
      (internationalNews || category === 'Economia')) return focus
  if (internationalNews) {
    if (topicFor(article) === 'Italia' || /\b(governo italiano|parlamento italiano|senato italiano)\b/.test(head)) return 'Politica'
    if (worldLabels.has(category) && !regions[category]) return category
    const name = canonical(topic, 'Politica')
    if (worldLabels.has(name) && !regions[name]) return name
    if (/^(energia|finanza|economia|lavoro)$/i.test(name)) return 'Economia'
    const region = regionFor(name)
    if (region && head.includes(normalize(name))) return region
    if (focus) return focus
    if (region) return region
    if (worldLabels.has(name)) return name
    if (worldLabels.has(category)) return category
    if (index?.category === 'Politica' && /^politica( italiana| interna| nazionale)?$/i.test(article.section)) return 'Politica'
    return 'Mondo'
  }
  if (!index && focus && !categories.includes(category)) return focus
  if (categories.includes(category)) return category
  if (/finanza|lavoro|impres/i.test(section)) return 'Economia'
  if (/ambiente|salute|ricerca/i.test(section)) return 'Scienza'
  if (/digital|innovazione|informatica/i.test(section)) return 'Tecnologia'
  if (/cinema|spettacolo|storia|musica/i.test(section)) return 'Cultura'
  return 'Società'
}

function canonical(name, section) {
  const key = normalize(name)
  if (section !== 'Politica' && !worldLabels.has(section)) return name
  if (/^(afgh?anistan pakistan|pakistan afgh?anistan)$/.test(key)) return 'Afghanistan/Pakistan'
  if (/^(iran|teheran)$/.test(key)) return 'Iran'
  if (/^(onu|nazioni unite|organizzazione delle nazioni unite)$/.test(key)) return 'ONU'
  if (/^(ue|unione europea)$/.test(key)) return 'Unione europea'
  if (/^(israele|palestina|israele palestina|palestina israele|gaza|striscia di gaza|cisgiordania|conflitto israelo palestinese)$/.test(key)) return 'Israele/Palestina'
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
    if (!name || (normalize(name) === normalize(section) && !worldLabels.has(section))) return
    const topic = labels.get(normalize(name)) || name
    labels.set(normalize(name), topic)
    const subjects = [...new Set(rows[0].subjects.map(label).filter(Boolean))].slice(0, 6)
    const nameKey = normalize(label(rows[0].category))
    const category = categories.find(c => normalize(c) === nameKey)
    const index = { section, topic, subjects, category }
    const resolved = categoryFor({ ...batch[id], section, index })
    return { ...index, category: categories.includes(resolved) ? resolved : 'Mondo' }
  })
}

export function topicFor(article) {
  const section = sectionFor(article.section)
  if (article.index?.section === section) return article.index.topic
  const head = normalize([article.title, ...(article.tags || [])].join(' '))
  if (section === 'Politica') {
    if (/\b(gaza|hamas|palestin\w*|cisgiordania)\b/.test(head)) return 'Israele/Palestina'
    if (/\b(ucrain\w*|kiev|kyiv)\b/.test(head)) return 'Russia/Ucraina'
    if (/\b(italia|italian\w*|camera|senato|parlamento italiano|pd|m5s|meloni|schlein|manovra)\b/.test(head)) return 'Italia'
  }
  return article.tags?.[0] || 'Altri temi'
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
    const category = categoryFor(article)
    const fields = [category, topicFor(article), ...article.tags, ...(index?.subjects || [])]
    if (worldLabels.has(category) || index?.category === 'Mondo') fields.push('Mondo')
    if (category === 'AI News') fields.push('IA', 'Intelligenza artificiale')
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
