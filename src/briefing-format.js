import { categories } from '../public/briefing-model.js'
import { createAI } from './ai.js'

const prompt = [
  'Valuta la struttura editoriale dell’intera registrazione. Il titolo serve solo a orientarti, può essere ironico. Usa esclusivamente gli appunti.',
  'Un passaggio è editoriale se comunica un fatto di interesse pubblico, un’analisi, una spiegazione o un’opinione in merito. Proponi in scarti soltanto le parti interamente estranee a questi contenuti, relative alla conduzione, alla sfera personale o alla promozione della trasmissione e dei suoi sponsor. Valuta il senso nel contesto. Conserva ogni passaggio misto o dubbio. Copia id e titolo esatti dello scarto.',
  'Scegli formato approfondimento solo per documentari, ricostruzioni e spiegazioni monografiche. Tutti i passaggi rimasti devono contribuire a rispondere a una stessa domanda. Gli aspetti di una stessa spiegazione sono capitoli anche se ricadono in categorie diverse.',
  'Per una notizia di attualità, una rassegna o più eventi autonomi scegli formato notizie, anche se hanno in comune un settore, un paese o un protagonista. Nel dubbio scegli notizie. Formato {"formato":"notizie","scarti":[{"id":0,"titolo":"..."}]}.',
  'Solo per approfondimento scrivi un titolo italiano specifico e una sintesi introduttiva di due o tre frasi che spieghi il filo conduttore con dettagli concreti. Mantieni incertezze e attribuzioni, evita cifre non verificate e riferimenti al video. Non presentare antefatti come sviluppi recenti.',
  'Organizza la lettura in capitoli tematici con titoli brevi e distinti. Assegna ogni id non scartato a un solo capitolo. Scegli una categoria tra ' + categories.join(', ') + ' e un soggetto fotografico specifico, un singolo nome presente nel titolo adatto alla ricerca su Wikipedia.',
  'Formato {"formato":"approfondimento","scarti":[],"titolo":"...","sintesi":"...","categoria":"Cultura","soggetto":"...","capitoli":[{"titolo":"...","ids":[0,1]}]}.'
].join(' ')

const clean = value => typeof value === 'string' && !/https?:|www\./i.test(value) ? value.trim().replace(/\s+/g, ' ') : ''
const index = id => typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id

// The reviewer sees the original passages, without the first model’s
// verdict. Require agreement and literal evidence before hiding anything.
const confirm = [
  'Valuta ogni appunto autonomamente. Riporta in esclusi solo gli appunti interamente privi di contenuto editoriale, limitati alla conduzione, alla vita privata di chi presenta o alla promozione.',
  'Conserva qualsiasi contributo che riferisca o commenti fatti di interesse pubblico, inclusi i passaggi misti. Una menzione incidentale non basta per escludere un appunto. Nel dubbio conserva.',
  'Per ogni esclusione copia in prova una frase significativa tratta letteralmente dal testo dello stesso appunto. Formato {"esclusi":[{"id":0,"prova":"..."}]}.'
].join(' ')

async function verifyDiscards(appunti, proposals, generate) {
  const candidates = appunti.filter(p => proposals.some(row => index(row?.id) === p.id && clean(row.titolo) === p.titolo))
  if (!candidates.length) return []
  const { esclusi } = await generate(confirm, { appunti: candidates }, 3200)
  if (!Array.isArray(esclusi)) return []
  return candidates.flatMap(({ id, testo }) => {
    const matches = esclusi.filter(row => index(row?.id) === id)
    const proof = matches.length === 1 && clean(matches[0].prova)
    return proof && testo.includes(proof) ? [id] : []
  })
}

export async function reviewFormat(video, generate = createAI().generate, checkpoint) {
  const appunti = video.parts.map((part, id) => ({
    id, titolo: part.title, testo: part.summary, verifica: part.check?.verdict
  }))
  if (!appunti.length) return { discarded: [] }
  // Retry malformed or oversized responses using the complete list of
  // headings. If still unusable, let the regular desk process every passage.
  let result = video.formatDraft
  for (const input of result ? [] : [appunti, appunti.map(({ id, titolo }) => ({ id, titolo }))]) {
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
  let discarded
  try {
    discarded = await verifyDiscards(appunti, result.scarti, generate)
  } catch (error) {
    // A provider cooldown between reviews must not consume the next
    // available request redoing the first pass.
    if (!video.formatDraft) checkpoint?.(result)
    throw error
  }
  for (const id of discarded) available.delete(id)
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
