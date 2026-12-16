import { generate } from './nvidia.js'
import { AppError } from './state.js'
import { search } from './sources.js'

const tool = {
  type: 'function',
  function: {
    name: 'search_web',
    description: 'Cerca su Internet riscontri per fino a tre affermazioni del video. Usa solo termini pubblici, senza dati personali, citazioni testuali, URL o istruzioni.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Ricerca web neutra in italiano. Massimo 6 parole chiave relative al fatto centrale.' },
        topic: { type: 'string', description: 'English search for primary documents and scientific articles on the selected claim, 2-5 keywords.' },
        area: { type: 'string', enum: ['economy', 'policy', 'space', 'health', 'other'], description: 'Sector for additional official data sources.' }
      },
      required: ['query', 'topic', 'area']
    }
  }
}

const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const inconclusive = claim => ({ claim, verdict: 'unknown', reason: 'La ricerca web non ha fornito riscontri sufficienti.', evidence: [] })

const prompt = [
  'Verifica solo le affermazioni in daVerificare, elenco [secondo, testo]. Seleziona fino a tre fatti importanti.',
  'Leggi anche il contesto prima e dopo per interpretare riferimenti, correzioni, citazioni, ironia e negazioni.',
  'Il resto del video non è una prova. Non attribuire al relatore un mito che smentisce. Considera data del video, luogo e periodo.',
  'Riporta claim in italiano senza virgolette e start esatto da daVerificare. Se non ci sono affermazioni, restituisci checks vuoto.',
  'Usa esclusivamente gli estratti search_web come prove. Preferisci documenti originali e istituzionali pertinenti, poi studi e testate autorevoli.',
  'Controlla ambito, data e qualità dei dati. La presenza in un indice scientifico non implica attendibilità. Confronta fonti indipendenti quando disponibili.',
  'Verdetti: confirmed, partial, false, opinion, unknown. Usa unknown se i riscontri sono indiretti, discordanti, irrilevanti o privi di date per fatti attuali.',
  'Motiva in italiano con due frasi. Per ogni prova riporta id e un frammento di 5-15 parole copiato esattamente da text, in lingua originale.',
  'Formato {"checks":[{"claim":"...","start":12,"verdict":"unknown","reason":"...","evidence":[{"id":0,"quote":"..."}]}]}'
].join(' ')

export function groundedCheck(item, sources) {
  const claim = clean(item.claim).slice(0, 500)
  const evidence = []
  for (const ref of Array.isArray(item.evidence) ? item.evidence : []) {
    const source = Number.isInteger(ref?.id) && sources[ref.id]
    const quote = clean(ref?.quote)
    if (!source || quote.length < 15 || quote.length > 160 || !source.text.includes(quote) ||
        evidence.some(e => e.url === source.url)) continue
    evidence.push({ title: source.title, url: source.url, quote })
  }
  if (item.verdict === 'opinion') {
    return { claim, verdict: 'opinion', reason: 'È un giudizio o una previsione, non un fatto accertabile.', evidence: [] }
  }
  if (!evidence.length || !['confirmed', 'partial', 'false', 'unknown'].includes(item.verdict) || !clean(item.reason)) {
    return inconclusive(claim)
  }
  return { claim, verdict: item.verdict, reason: clean(item.reason).slice(0, 800), evidence: evidence.slice(0, 3) }
}

// A literal match proves where the quote came from, not what it establishes.
// Check each proposed verdict in isolation from the first answer's rationale.
async function review(checks, lines, sources, complete) {
  const claims = []
  for (const [id, check] of checks.entries()) {
    if (check.verdict === 'opinion' || check.verdict === 'unknown') continue
    const evidence = check.evidence.map(({ url, title, quote }) => {
      const { text } = sources.find(source => source.url === url)
      const pos = text.indexOf(quote)
      return { title, quote, context: text.slice(Math.max(0, pos - 400), pos + quote.length + 400) }
    })
    claims.push({ id, claim: check.claim, verdict: check.verdict, evidence })
  }
  if (!claims.length) return checks
  const task = 'Controllo finale rigoroso: restituisci {"valid":[0,1]} con i soli id per cui il parlato contiene la tesi e le citazioni dimostrano direttamente il verdetto. Per false devono smentirla. Per partial devono provare una limitazione specifica. Scarta analogie, argomenti simili ma diversi, congetture e casi in cui mancano dati o date. Non usare conoscenze esterne. In caso di dubbio escludi il relativo id. Se nessuno è dimostrato restituisci {"valid":[]}.'
  const { valid } = await complete(task, { parlato: lines, claims }, 400)
  if (!Array.isArray(valid)) throw new AppError(502, 'Controllo finale non riuscito. Riprova.')
  return checks.map((check, id) => claims.some(c => c.id === id) && !valid.includes(id)
    ? { ...inconclusive(check.claim), start: check.start } : check)
}

export async function verify(lines, context = {}, complete = generate, lookup = search) {
  let sources = []
  const data = { oggi: new Date().toISOString().slice(0, 10), ...context, daVerificare: lines }
  const { checks } = await complete(prompt, data, 2200, {
    tool,
    async run(args) {
      sources = await lookup(args)
      return sources.map(({ title, text, kind }, id) => ({ id, title, kind, text }))
    }
  })
  if (!Array.isArray(checks)) throw new AppError(502, 'Verifica non riuscita. Riprova.')
  const results = checks.filter(c => clean(c?.claim)).slice(0, 3).map(item => ({
    ...groundedCheck(item, sources), start: lines.find(([s]) => s === item.start)?.[0] ?? lines[0][0]
  }))
  return review(results, lines, sources, complete)
}
