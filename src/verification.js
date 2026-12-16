import { createAI } from './ai.js'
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

const editorial = 'Ignora le inserzioni promozionali del video. Distingui la pubblicità dalle discussioni editoriali su prodotti, aziende e sponsorizzazioni.'
const prompt = [
  'Verifica solo le affermazioni in daVerificare, elenco [secondo, testo]. Seleziona fino a tre fatti importanti.',
  editorial,
  'Se ci sono più intervalli [inizio incluso, fine esclusa], considera insieme tutti i passaggi dello stesso argomento, anche distanti. Non unire frasi separate da un salto temporale.',
  'Distingui voci, citazioni e repliche. Evita doppioni, considera le rettifiche e indica per ogni fatto il secondo preciso in cui viene espresso.',
  'Leggi anche il contesto prima e dopo per interpretare riferimenti, correzioni, citazioni, ironia e negazioni.',
  'Riformula ogni claim in massimo 12 parole, soggetto + verbo + oggetto. Niente citazioni del parlato. Una sola affermazione semplice per oggetto. Separa cifre, date, partecipanti e giudizi.',
  'Se il passaggio cita un importo, crea un primo claim con solo il nome del progetto e la cifra. Verifica date e persone in claim separati. In claim usa solo numeri presenti in daVerificare, senza aggiungere anni ricavati dal contesto.',
  'Preferisci atti e criteri specifici alla tesi generale. Non trarre alcun fatto da una domanda o da una richiesta.',
  'Il merito politico, il valore di una proposta e il peso decisivo di una persona sono giudizi. Assegna opinion oppure verifica solo la specifica azione documentabile.',
  'Non confondere una proposta con la sua adozione, una stima con il pagamento, un fondo con uno dei piani finanziati. Una cifra non dimostra chi ne abbia il merito.',
  'Il resto del video non è una prova. Non attribuire al relatore un mito che smentisce. Considera data del video, luogo e periodo.',
  'Riporta claim in italiano senza virgolette e start esatto da daVerificare. Non nominare gli editori delle fonti nella spiegazione. Se non ci sono affermazioni, restituisci checks vuoto.',
  'Usa esclusivamente gli estratti search_web come prove. Preferisci documenti originali e istituzionali pertinenti, poi studi e testate autorevoli.',
  'Controlla ambito, data e qualità dei dati. La presenza in un indice scientifico non implica attendibilità. Confronta fonti indipendenti quando disponibili.',
  'Verdetti: confirmed, partial, false, opinion, unknown. Usa unknown se i riscontri sono indiretti, discordanti, irrilevanti o privi di date per fatti attuali.',
  'Motiva in una sola frase italiana senza aggiungere altre date, informazioni o riferimenti agli editori. Per ogni prova indica solo id del passaggio che la dimostra. Il server mostra il testo originale.',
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

const numbers = value => value.match(/\d+/g) || []

// A chronological sequence is not sufficient evidence for causation.
const causation = /\b(?:sblocc\w*|caus(?:a|ano|ato|ata|ed|es)?|provoc\w*|determina\w*|grazie a|per colpa|ha portato a|led to|triggered|paved the way|resulted in|enabled|unlocked)\b/i

async function review(checks, lines, complete, context) {
  const names = namesInSpeech(lines)
  const claims = []
  for (const [id, check] of checks.entries()) {
    if (check.verdict === 'opinion' || !check.evidence.length) continue
    const cited = check.evidence.map(e => e.quote).join(' ').toLowerCase()
    const unsupported = names.some(name => check.claim.includes(name) && !cited.includes(name.toLowerCase()))
    const figures = new Set(numbers(cited))
    const asserted = check.verdict === 'confirmed' ? check.claim + ' ' + check.reason : check.reason
    const causal = check.verdict === 'confirmed' && causation.test(check.claim) && !causation.test(cited)
    if (unsupported || causal || numbers(asserted).some(n => !figures.has(n))) {
      checks[id] = { ...inconclusive(check.claim), start: check.start }
      continue
    }
    const evidence = check.evidence.map(({ title, quote }) => ({ title, context: quote }))
    claims.push({ id, claim: check.claim, start: check.start, verdict: check.verdict, explanation: check.reason, evidence })
  }
  if (!claims.length) return checks
  const task = 'Controllo finale rigoroso: restituisci {"valid":[0,1]} con i soli id per cui il parlato contiene la tesi e le citazioni dimostrano direttamente il verdetto. Controlla anche ogni dettaglio della spiegazione: scarta il risultato se contiene date, ruoli, nomi o cause assenti dalle fonti. Un importo non dimostra una responsabilità o un merito, la cronologia non prova un nesso causale. Se un criterio si applica solo a una parte del totale, rifiuta una conferma generalizzata. Non confondere organi o istituzioni con nomi simili. Per false devono smentirla. Per partial devono provare una limitazione specifica. Scarta analogie, argomenti simili ma diversi, congetture e casi in cui mancano dati o date. Non usare conoscenze esterne. In caso di dubbio escludi il relativo id. Se nessuno è dimostrato restituisci {"valid":[]}.'
  const { valid } = await complete(task + ' Usa il contesto solo per interpretare il parlato e le eventuali rettifiche, mai come prova.',
    { ...context, parlato: lines, claims }, 400)
  if (!Array.isArray(valid)) throw new AppError(502, 'Controllo finale non riuscito. Riprova.')
  return checks.map((check, id) => claims.some(c => c.id === id) && !valid.includes(id)
    ? { ...inconclusive(check.claim), start: check.start } : check)
}

// Keep a closely related passage available for manual inspection when
// the whole claim cannot be established. Never promote it to a verdict.
function relatedPassage(check, sources) {
  if (check.verdict !== 'unknown' || check.evidence.length) return check
  const figures = numbers(check.claim)
  if (!figures.length) return check
  const terms = value => new Set(value.toLowerCase().match(/\p{L}{4,}/gu) || [])
  const words = [...terms(check.claim)].filter(w => !['della', 'delle', 'degli', 'sono', 'stato', 'stata', 'hanno', 'come', 'questo', 'quello'].includes(w))
  let best
  let score = 2
  for (const source of sources) {
    if (source.kind !== 'pagina') continue
    const values = numbers(source.text)
    if (!figures.some(n => values.includes(n))) continue
    const tokens = terms(source.text)
    const overlap = words.filter(word => tokens.has(word)).length
    if (overlap > score) {
      best = source
      score = overlap
    }
  }
  if (!best) return check
  return { ...check, reason: 'Ho trovato un passaggio sul tema. Non basta per verificare l’intera affermazione.',
    evidence: [{ title: best.title, url: best.url, quote: best.text }] }
}

function spokenClaims(lines, ranges = [[0, Infinity]]) {
  // Never borrow a number from an unrelated part of the track or transfer it
  // between different passages of the same topic.
  const spoken = new Map()
  for (const [start, end] of ranges) {
    const figures = new Set()
    for (const [second, text] of lines) {
      if (second < start || second >= end) continue
      for (const number of numbers(text)) figures.add(number)
      spoken.set(second, figures)
    }
  }
  return list => list.filter(c => {
    const claim = clean(c?.claim)
    const figures = spoken.get(c?.start)
    return figures && claim && claim.length <= 135 && claim.split(' ').length <= 18 &&
      numbers(claim).every(n => figures.has(n))
  })
}

export function prepareClaims(candidates, lines, ranges) {
  if (!Array.isArray(candidates) || !candidates.length) return []
  const result = []
  const seen = new Set()
  for (const candidate of spokenClaims(lines, ranges)(candidates)) {
    const claim = clean(candidate.claim)
    const key = claim.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const query = clean(candidate.query)
    const topic = clean(candidate.topic)
    if (!key || seen.has(key) || !query || !topic || /https?:|@|www\./i.test(query + ' ' + topic)) continue
    seen.add(key)
    const area = tool.function.parameters.properties.area.enum.includes(candidate.area) ? candidate.area : 'other'
    result.push({ claim, start: candidate.start, search: { query: query.slice(0, 110), topic: topic.slice(0, 110), area } })
    if (result.length === 3) break
  }
  return result
}

const verdictSchema = {
  type: 'object', additionalProperties: false, required: ['checks'],
  properties: {
    checks: {
      type: 'array', maxItems: 3, items: {
        type: 'object', additionalProperties: false, required: ['id', 'verdict', 'reason', 'evidence'],
        properties: {
          id: { type: 'integer' },
          verdict: { type: 'string', enum: ['confirmed', 'partial', 'false', 'unknown', 'discard'] },
          reason: { type: 'string' },
          evidence: { type: 'array', maxItems: 3, items: { type: 'integer' } }
        }
      }
    }
  }
}

const preparedPrompt = [
  'Verifica esclusivamente le affermazioni numerate in daVerificare. Restituisci un esito per ogni id, senza aggiungere, scegliere o riformulare affermazioni.',
  'Controlla nel parlato al secondo indicato e nel contesto globale citazioni, repliche, correzioni, negazioni e voci. Usa discard solo per tesi assenti, attribuzioni errate, opinioni o pubblicità.',
  'Le prove sono esclusivamente i passaggi in search_web. Confronta date, ambito, numeri e fonti indipendenti, privilegiando documenti originali e istituzionali.',
  'Usa confirmed se la tesi è dimostrata integralmente, false se direttamente smentita, partial per limiti documentati, unknown se le prove sono insufficienti o indirette.',
  'Motiva in una sola frase italiana. In evidence inserisci solo gli id numerici dei passaggi che dimostrano il verdetto. Formato {"checks":[{"id":0,"verdict":"unknown","reason":"...","evidence":[]}]}'
].join(' ')

async function verifyPrepared(lines, { candidates, ...context }, complete, lookup) {
  if (!candidates.length) return []
  // Fetch only on demand. Reserve space for each search so the first claim
  // cannot use the entire evidence budget.
  const searches = new Map()
  for (const { search } of candidates) searches.set(JSON.stringify(search), search)
  const batches = await Promise.allSettled([...searches.values()].map(args => lookup(args, lines)))
  const available = batches.filter(batch => batch.status === 'fulfilled')
  if (!available.length) throw new AppError(502, 'Ricerca web non disponibile. Riprova tra poco.')
  const sources = available.flatMap(batch => passages(batch.value).slice(0, Math.floor(36 / available.length)))
  const claims = candidates.map(({ claim, start }, id) => ({ id, claim, start }))
  const { checks } = await complete(preparedPrompt, {
    oggi: new Date().toISOString().slice(0, 10), ...context, parlato: lines,
    search_web: sources.map(({ title, text, kind }, id) => ({ id, title, kind, text })),
    daVerificare: claims
  }, 1300, { schema: verdictSchema })
  if (!Array.isArray(checks)) throw new AppError(502, 'Verifica non riuscita. Riprova.')
  const results = []
  for (const { id, claim, start } of claims) {
    const matching = checks.filter(check => check?.id === id)
    const item = matching.length === 1 ? matching[0] : null
    if (item?.verdict === 'discard') continue
    const evidence = Array.isArray(item?.evidence) ? item.evidence.map(id => ({ id })) : []
    const checked = groundedCheck({ claim, verdict: item?.verdict, reason: item?.reason, evidence }, sources)
    results.push({ ...checked, start })
  }
  const reviewed = await review(results, lines, complete, context)
  return reviewed.map(check => relatedPassage(check, sources))
}

export async function verify(lines, context = {}, complete = createAI().generate, lookup = search) {
  if (context.candidates) return verifyPrepared(lines, context, complete, lookup)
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
  const selected = spokenClaims(lines, context.intervalli)
  let matched = selected(checks)
  if (checks.length && !matched.length) {
    // When the model picked a different part of the transcript, retry with
    // just the target and the same retrieved evidence. No second web search.
    const retryTask = [
      editorial,
      'Individua nel parlato UN fatto centrale semplice e misurabile. Riformula claim in massimo 12 parole, soggetto + verbo + oggetto.',
      'Niente citazioni del parlato. Se il parlato intreccia più affermazioni, separale in oggetti diversi o scegli la più verificabile. Nessuna frase composta.',
      'Se si citano molte persone, la data di una proposta e una cifra, verifica singolarmente l’ente che propone e l’importo.',
      'Attribuire un merito politico è un giudizio. Non scambiare stime per erogazioni. Usa soltanto i documenti per verificare, indica nel campo evidence gli id degli estratti che provano il verdetto.',
      'Scrivi reason in una sola frase, senza aggiungere altre date o informazioni. Usa start dai secondi del parlato.',
      'Verdetti confirmed, false, partial, opinion, unknown. Rispondi con {"checks":[{"claim":"...","start":0,"verdict":"...","reason":"...","evidence":[{"id":0}]}]}.'
    ].join(' ')
    const retry = await complete(retryTask, { intervalli: context.intervalli, search_web: excerpts(), parlato: lines }, 1000)
    if (!Array.isArray(retry.checks)) throw new AppError(502, 'Verifica non riuscita. Riprova.')
    matched = selected(retry.checks)
  }
  const results = matched.slice(0, 3).map(item => ({
    ...groundedCheck(item, sources), start: item.start
  }))
  const reviewed = await review(results, lines, complete, context.intervalli ? context : undefined)
  return reviewed.map(check => relatedPassage(check, sources))
}
