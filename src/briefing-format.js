import { categories } from '../public/briefing-model.js'
import { createAI } from './ai.js'

// Never discard a public report just because the model listed its ID.
// The passage itself must support the specific reason for skipping it.
const asideSignals = new Map([
  ['saluti', /\b(?:salut[io]|saluta(?:no|re)?|ringrazia\w*|benvenut[ioe]|arrivederci|sigla|prossima puntata|aftershow)\b/i],
  ['promozione', /\b(?:sponsor(?:izzato|izzata)?|promozione (?:del canale|commerciale|sponsor)|codice sconto|link in descrizione|iscriver\w*|abbonar\w*|abbonati al canale|contenuti extra)\b/i],
  ['regia', /\b(?:prov[ae] (?:audio|tecniche)|microfono|problemi (?:tecnici|di connessione|audio)|gestione della (?:live|diretta))\b/i],
  ['privato', /\b(?:scherza\w*|battute|chiacchier\w*|(?:malessere|febbre|raffreddore|indisposizione) (?:in diretta|del(?:la)? (?:conduttore|conduttrice))|aneddot\w* personal\w*|vita privata|cosa ha mangiato)\b/i]
])

export function supportsAside(part, reason) {
  const text = part.title + ' ' + part.summary
  if (reason) return asideSignals.get(reason)?.test(text) === true
  return [...asideSignals.values()].some(pattern => pattern.test(text))
}

// Catch explicit studio chatter before requesting checks, including old
// extractions. A host commenting on public affairs is still editorial.
export function studioAside({ title, summary }) {
  if (/^(?:saluti (?:iniziali|finali)|(?:apertura|chiusura|conclusione) (?:della (?:trasmissione|diretta|live|puntata)|del (?:video|programma)))$/i.test(title) &&
      /\b(?:saluta\w*|ringrazia\w*|abbonati|aftershow|sigla|appuntamento)\b/i.test(summary)) return true
  return /\b(?:conduttor[ei]|conduttric[ei]|presentator[ei]|streamer|youtuber)\b/i.test(title) &&
    /\b(?:diretta|live|puntata|trasmissione)\b/i.test(title) &&
    /\b(?:scherza\w*|battute|chiacchier\w*|prima di passare|gestione della live)\b/i.test(summary) &&
    /\b(?:febbre|malessere|raffreddore|disturbi|indisposizione|pranzo|cena|microfono|connessione)\b/i.test(title)
}

const prompt = [
  'Valuta la struttura editoriale dell’intera registrazione. Il titolo serve solo a orientarti, può essere ironico. Usa esclusivamente gli appunti.',
  'In scarti metti solo passaggi INTERAMENTE privi di contenuto editoriale. Copia id e titolo esatti dell’appunto e scegli il motivo tra saluti, regia, privato, promozione. Escludi convenevoli, sigle, problemi tecnici della trasmissione, battute e malanni personali di chi conduce, inviti ad abbonarsi. Conserva cronaca pubblica, opinioni sui fatti e ogni passaggio misto. Se hai dubbi conserva.',
  'Scegli formato approfondimento solo per documentari, ricostruzioni e spiegazioni monografiche. Tutti i passaggi rimasti devono contribuire a rispondere a una stessa domanda. Origini, esempi, dati economici e conseguenze di un fenomeno sono capitoli anche se ricadono in categorie diverse.',
  'Per una notizia di attualità, una diretta con più temi, rassegne e raccolte di novità o lanci indipendenti scegli formato notizie, anche se hanno in comune un settore, un paese o un protagonista. Nel dubbio scegli notizie. Formato {"formato":"notizie","scarti":[{"id":0,"titolo":"...","motivo":"saluti"}]}.',
  'Solo per approfondimento scrivi un titolo italiano specifico e una sintesi introduttiva di due o tre frasi che spieghi il filo conduttore con dettagli concreti. Mantieni incertezze e attribuzioni, evita cifre non verificate e riferimenti al video. Non presentare antefatti come sviluppi recenti.',
  'Organizza la lettura in capitoli tematici con titoli brevi e distinti. Assegna ogni id non scartato a un solo capitolo. Scegli una categoria tra ' + categories.join(', ') + ' e un soggetto fotografico specifico, un singolo nome presente nel titolo adatto alla ricerca su Wikipedia.',
  'Formato {"formato":"approfondimento","scarti":[],"titolo":"...","sintesi":"...","categoria":"Cultura","soggetto":"...","capitoli":[{"titolo":"...","ids":[0,1]}]}.'
].join(' ')

const clean = value => typeof value === 'string' && !/https?:|www\./i.test(value) ? value.trim().replace(/\s+/g, ' ') : ''
const index = id => typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id

export async function reviewFormat(video, generate = createAI().generate) {
  const appunti = video.parts.flatMap((part, id) => part.aside ? [] : [{
    id, titolo: part.title, testo: part.summary, verifica: part.check?.verdict
  }])
  if (!appunti.length) return { discarded: [] }
  // Retry malformed or oversized responses using the complete list of
  // headings. If still unusable, let the regular desk process every passage.
  let result
  for (const input of [appunti, appunti.map(({ id, titolo }) => ({ id, titolo }))]) {
    try {
      result = await generate(prompt, { titolo: video.title, appunti: input }, 3200)
      if (['notizie', 'approfondimento'].includes(result?.formato) && Array.isArray(result.scarti)) break
      result = undefined
    } catch (error) {
      if (error.code !== 'model_error') throw error
    }
  }
  if (!result) return { discarded: [] }
  const available = new Set(appunti.map(p => p.id))
  const discarded = []
  for (const row of result.scarti) {
    const id = index(row?.id)
    if (!available.has(id) || !row.motivo || clean(row.titolo) !== video.parts[id].title ||
        !supportsAside(video.parts[id], row.motivo)) continue
    available.delete(id)
    discarded.push(id)
  }
  const decision = { discarded }
  if (result.formato !== 'approfondimento' || available.size < 2 || !Array.isArray(result.capitoli) ||
      [...available].some(id => video.parts[id].check?.verdict === 'false')) return decision

  // Reuse the actual passages and checks, never invented timestamps or
  // chapter bodies. An incomplete outline cannot swallow independent news.
  const title = clean(result.titolo), summary = clean(result.sintesi)
  const section = categories.find(c => c === result.categoria)
  if (!title || !summary || !section) return decision
  const chapters = []
  for (const chapter of result.capitoli) {
    const title = clean(chapter?.titolo)
    if (!title || !Array.isArray(chapter.ids) || !chapter.ids.length) return decision
    const ids = chapter.ids.map(index)
    if (!ids.every(id => available.delete(id))) return decision
    chapters.push({ title, ids })
  }
  if (available.size || chapters.length < 2) return decision
  return { discarded, feature: { title, summary, section, chapters, tags: [clean(result.soggetto)].filter(Boolean) } }
}
