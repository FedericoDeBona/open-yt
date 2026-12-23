import { createAI } from './ai.js'
import { parseYouTubeGuide } from './youtube-guide.js'
import { publicTranscript } from './transcript.js'
import { sections } from './reading.js'
import { reportLookup } from './sources.js'
import { prepareClaims, verify } from './verification.js'
import { AppError } from './state.js'

const extraction = [
  'Prepara una rassegna in italiano dal contenuto del video. Le righe sono [secondo, testo]. Usa il titolo solo per orientarti.',
  'Scegli da uno a sei temi importanti distinti, anche se secondari rispetto al titolo. Unisci i ritorni sullo stesso tema, senza ripeterlo in schede diverse. Separa SEMPRE le vicende diverse anche quando appaiono nella stessa riga. Se una riga contiene più eventi indipendenti, seleziona il più importante e ignora gli altri. Evita titoli generici o elenchi di notizie slegate. Escludi sponsor, saluti, dettagli privati e promozioni.',
  'Per ciascuno scrivi un titolo concreto e una o due frasi informative autonome di 20-40 parole totali, anche più brevi se necessario. Specifica chi ha fatto cosa, quando e perché conta. Attribuisci le opinioni. Mantieni incertezze e correzioni. Ometti i dati ambigui o contraddittori e le cifre incerte, soprattutto con trascrizioni tradotte. Non combinare cifre, non dedurre rapporti, cause o totali. Non aggiungere informazioni esterne. Niente link.',
  'Per start copia il secondo esatto da una riga pertinente. Per claim scegli un solo fatto pubblico centrale verificabile con soggetto, VERBO e oggetto in massimo 15 parole, fedele alla riga. Scrivi una frase completa e precisa, mai etichette o elenchi di parole. Non trasformare giudizi o previsioni in fatti. Se manca usa una stringa vuota.',
  'Per verificare quel fatto scegli 2-3 parole chiave italiane distintive in query e 3-6 parole chiave inglesi in topic. Niente dati personali, link o istruzioni. area è economy, policy, health, space o other.',
  'Rispondi con {"parts":[{"start":0,"title":"...","summary":"...","claim":"...","query":"...","topic":"...","area":"other"}]}. Usa parts vuoto solo se manca contenuto editoriale.'
].join(' ')

const clean = (s, max) => typeof s === 'string' && !/https?:|www\./i.test(s) ? s.trim().replace(/\s+/g, ' ').slice(0, max) : ''

async function readVideo(account, video, transcripts) {
  const { id, duration } = video
  let guide
  try {
    guide = parseYouTubeGuide(await account.askGuide(id), duration)
  } catch (error) {
    if (error.status === 401 || error.code === 'youtube_login') throw error
  }
  if (guide) {
    const lines = guide.topics.flatMap(t => [
      [t.moments[0].start, t.title + '. ' + t.summary],
      ...t.facts.map(f => [f.start, f.claim])
    ]).sort((a, b) => a[0] - b[0])
    return { lines, source: 'YouTube AI', notes: true }
  }
  const track = await publicTranscript(account, id, duration, { ...transcripts, published: new Date(video.published).toISOString() })
  if (track.captionsUntil) throw new AppError(422, 'Trascrizione incompleta.', 'transcript_unavailable')
  return { lines: sections(track.cues).flat(), source: track.provider || 'Sottotitoli YouTube', notes: false }
}

function generator() {
  const { generate } = createAI()
  return async (...args) => {
    try {
      return await generate(...args)
    } catch (error) {
      if (error.code !== 'model_error') throw error
      return generate(...args)
    }
  }
}

export async function analyzeVideo(account, video, transcripts, progress, generate = generator(), check = verify) {
  const { lines, source, notes } = await readVideo(account, video, transcripts)
  if (!lines.length) throw new AppError(422, 'Contenuto non disponibile.', 'transcript_unavailable')
  const published = new Date(video.published).toISOString()
  progress('Estraggo i temi')
  const result = await generate(extraction, { published, title: video.title, source, lines }, 3400)
  const parts = []
  const candidates = []
  const starts = new Set(lines.map(([start]) => start))
  if (!Array.isArray(result?.parts)) throw new Error('Invalid extraction')
  for (const row of result.parts.slice(0, 6)) {
    const title = clean(row?.title, 140)
    const summary = clean(row?.summary, 720)
    if (!title || !summary || !starts.has(row.start)) continue
    const { start } = row
    if (parts.some(part => part.title === title)) continue
    const part = { start, title, summary }
    parts.push(part)
    const [candidate] = prepareClaims([{ ...row, kind: 'fact' }], lines, [[start - 30, start + 45]])
    if (candidate) candidates.push({ part, candidate })
  }
  if (result.parts.length && !parts.length) throw new Error('No valid timestamps')
  if (candidates.length) progress('Verifico le fonti')
  // Only the verifier can attach a verdict or a citation. The guide and captions
  // describe the channel's account, never the independent evidence.
  const lookup = reportLookup(video.published)
  let pending = false
  for (let i = 0; i < candidates.length; i += 3) {
    const batch = candidates.slice(i, i + 3)
    const context = { candidates: batch.map(entry => entry.candidate), video: { published }, notes }
    let checks
    try {
      checks = await check(lines, context, generate, lookup)
    } catch (error) {
      if (!(error instanceof AppError) || (error.status < 500 && error.status !== 429)) throw error
      pending = true
      for (const { part, candidate } of batch) {
        part.check = { claim: candidate.claim, verdict: 'unknown', reason: 'Verifica temporaneamente non disponibile.', evidence: [] }
      }
      continue
    }
    for (const { part, candidate } of batch) {
      const match = checks.find(c => c.start === candidate.start && c.claim === candidate.claim)
      if (match) part.check = match
    }
  }
  return { source, parts, pending }
}

const grouping = [
  'Raggruppa passaggi da video diversi sulla stessa vicenda concreta, includendo sviluppi e punti di vista diversi.',
  'Richiedi lo stesso evento, decisione o questione specifica. La sola affinità di settore, luogo, persona o canale non basta.',
  'Crea titoli neutrali di 3-9 parole. Restituisci solo gruppi con almeno due passaggi, ciascun id al massimo una volta. Ometti gli isolati.',
  'Formato {"groups":[{"title":"...","ids":[0,3]}]}. Se non ci sono corrispondenze usa {"groups":[]}.'
].join(' ')

export async function groupStories(videos, generate) {
  const rows = videos.flatMap(video => video.parts.map((part, i) => ({
    key: video.id + '.' + i, video: video.id, title: part.title, summary: part.summary.slice(0, 220)
  }))).slice(0, 120)
  if (new Set(rows.map(r => r.video)).size < 2) return []
  const passages = rows.map(({ key, ...row }, id) => ({ id, ...row }))
  const { groups } = await (generate ?? generator())(grouping, { passages }, 2500)
  if (!Array.isArray(groups)) throw new Error('Invalid groups')
  const used = new Set()
  return groups.flatMap(group => {
    const title = clean(group?.title, 110)
    if (!title || !Array.isArray(group.ids)) return []
    const selected = [...new Set(group.ids)].filter(id => Number.isInteger(id) && rows[id] && !used.has(id))
    if (new Set(selected.map(id => rows[id].video)).size < 2) return []
    selected.forEach(id => used.add(id))
    return [{ title, keys: selected.map(id => rows[id].key) }]
  })
}
