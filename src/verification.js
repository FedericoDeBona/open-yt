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
  'Separa fatti distinti. Preferisci date, atti, soggetti, cifre e criteri specifici alla tesi generale. Non trarre alcun fatto da una domanda o da una richiesta.',
  'Il merito politico, il valore di una proposta e il peso decisivo di una persona sono giudizi. Assegna opinion oppure verifica solo la specifica azione documentabile.',
  'Non confondere una proposta con la sua adozione, una stima con il pagamento, un fondo con uno dei piani finanziati. Una cifra non dimostra chi ne abbia il merito.',
  'Il resto del video non è una prova. Non attribuire al relatore un mito che smentisce. Considera data del video, luogo e periodo.',
  'Riporta claim in italiano senza virgolette e start esatto da daVerificare. Non nominare gli editori delle fonti nella spiegazione. Se non ci sono affermazioni, restituisci checks vuoto.',
  'Usa esclusivamente gli estratti search_web come prove. Preferisci documenti originali e istituzionali pertinenti, poi studi e testate autorevoli.',
  'Controlla ambito, data e qualità dei dati. La presenza in un indice scientifico non implica attendibilità. Confronta fonti indipendenti quando disponibili.',
  'Verdetti: confirmed, partial, false, opinion, unknown. Usa unknown se i riscontri sono indiretti, discordanti, irrilevanti o privi di date per fatti attuali.',
  'Motiva brevemente in italiano riportando esclusivamente dettagli documentati. Per ogni prova indica solo id del passaggio che la dimostra. Il server mostra il testo originale.',
  'Formato {"checks":[{"claim":"...","start":12,"verdict":"unknown","reason":"...","evidence":[{"id":0}]}]}'
].join(' ')

// Give each passage its own ID. The model can select a passage without
// having to transcribe it or splice unrelated sentences into a quotation.
function passages(sources) {
  const all = []
  for (const source of sources) {
    const limit = all.length + 4
    for (const paragraph of source.text.split(' […] ')) {
      let rest = paragraph.trim()
      while (rest.length >= 15 && all.length < limit) {
        const window = rest.slice(0, 520)
        const period = window.lastIndexOf('. ')
        const end = rest.length <= 520 ? rest.length : period > 220 ? period + 1 : window.lastIndexOf(' ')
        const cut = end > 0 ? end : window.length
        all.push({ ...source, text: rest.slice(0, cut) })
        rest = rest.slice(cut).trimStart()
      }
    }
  }
  return all.slice(0, 36)
}

export function groundedCheck(item, sources) {
  const claim = clean(item.claim).slice(0, 500)
  const evidence = []
  for (const ref of Array.isArray(item.evidence) ? item.evidence : []) {
    const source = Number.isInteger(ref?.id) && sources[ref.id]
    const quote = ref?.quote === undefined ? source?.text : clean(ref.quote)
    if (!source || quote.length < 15 || quote.length > 520 || !source.text.includes(quote) ||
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

function namesInSpeech(lines) {
  // A repeated capitalized name in the middle of sentences is a useful
  // conservative check against attributing an action to the wrong person.
  const text = lines.map(([, t]) => t).join(' ')
  const names = text.match(/(?<=[\p{Ll},] )\p{Lu}\p{Ll}{3,}/gu) || []
  const seen = new Set()
  const repeated = new Set()
  for (const name of names) {
    if (seen.has(name)) repeated.add(name)
    seen.add(name)
  }
  return [...repeated]
}

async function review(checks, lines, complete) {
  const names = namesInSpeech(lines)
  const claims = []
  for (const [id, check] of checks.entries()) {
    if (check.verdict === 'opinion' || !check.evidence.length) continue
    const cited = check.evidence.map(e => e.quote).join(' ').toLowerCase()
    const unsupported = names.some(name => check.claim.includes(name) && !cited.includes(name.toLowerCase()))
    if (unsupported) {
      checks[id] = { ...inconclusive(check.claim), start: check.start }
      continue
    }
    const evidence = check.evidence.map(({ title, quote }) => ({ title, context: quote }))
    claims.push({ id, claim: check.claim, start: check.start, verdict: check.verdict, explanation: check.reason, evidence })
  }
  if (!claims.length) return checks
  const task = 'Controllo finale rigoroso: restituisci {"valid":[0,1]} con i soli id per cui il parlato contiene la tesi e le citazioni dimostrano direttamente il verdetto. Controlla anche ogni dettaglio della spiegazione: scarta il risultato se contiene date, ruoli, nomi o cause assenti dalle fonti. Un importo non dimostra una responsabilità o un merito, la cronologia non prova un nesso causale. Per false devono smentirla. Per partial devono provare una limitazione specifica. Scarta analogie, argomenti simili ma diversi, congetture e casi in cui mancano dati o date. Non usare conoscenze esterne. In caso di dubbio escludi il relativo id. Se nessuno è dimostrato restituisci {"valid":[]}.'
  const { valid } = await complete(task, { parlato: lines, claims }, 400)
  if (!Array.isArray(valid)) throw new AppError(502, 'Controllo finale non riuscito. Riprova.')
  return checks.map((check, id) => claims.some(c => c.id === id) && !valid.includes(id)
    ? { ...inconclusive(check.claim), start: check.start } : check)
}

export async function verify(lines, context = {}, complete = generate, lookup = search) {
  let sources = []
  const excerpts = () => sources.map(({ title, text, kind }, id) => ({ id, title, kind, text }))
  const data = { oggi: new Date().toISOString().slice(0, 10), ...context, daVerificare: lines }
  const { checks } = await complete(prompt, data, 1600, {
    tool,
    async run(args) {
      sources = passages(await lookup(args, lines))
      return excerpts()
    }
  })
  if (!Array.isArray(checks)) throw new AppError(502, 'Verifica non riuscita. Riprova.')
  // A claim from the wider context must never be reassigned to the first
  // second of the selected chapter.
  const starts = new Set(lines.map(([start]) => start))
  const numbers = value => value.match(/\d+/g) || []
  const spoken = new Set(numbers(lines.map(([, text]) => text).join(' ')))
  const selected = list => list.filter(c => clean(c?.claim) && starts.has(c.start) &&
    numbers(c.claim).every(n => spoken.has(n)))
  let matched = selected(checks)
  if (checks.length && !matched.length) {
    // When the model picked a different part of the transcript, retry with
    // just the target and the same retrieved evidence. No second web search.
    const retry = await complete(prompt, {
      daVerificare: lines, search_web: excerpts()
    }, 1400)
    if (!Array.isArray(retry.checks)) throw new AppError(502, 'Verifica non riuscita. Riprova.')
    matched = selected(retry.checks)
  }
  const results = matched.slice(0, 3).map(item => ({
    ...groundedCheck(item, sources), start: item.start
  }))
  return review(results, lines, complete)
}
