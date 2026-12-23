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
  'Per ciascuno scrivi un titolo concreto e una o due frasi informative autonome di 20-40 parole totali, anche più brevi se necessario. Specifica chi ha fatto cosa, quando e perché conta. Conserva i giudizi espliciti rilevanti e attribuiscili con precisione. Distingui sempre la posizione del narratore da quella di ospiti e persone citate. Mantieni incertezze e correzioni. Ometti i dati ambigui o contraddittori e le cifre incerte, soprattutto con trascrizioni tradotte. Non combinare cifre, non dedurre rapporti, cause o totali. Non aggiungere informazioni esterne. Niente link.',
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

const grouping = count => [
  'Sei caporedattore. Costruisci un indice sintetico per un quotidiano italiano. Hai molti frammenti che ripetono o approfondiscono la stessa notizia. Punta a circa ' + Math.ceil(count / 3) + ' articoli autonomi se il contenuto lo consente. Non forzare accorpamenti per raggiungere il numero.',
  'Prima trova tutti i frammenti della stessa storia ovunque nella lista. Un articolo può riunire molti id di sviluppi, dichiarazioni, ricordi e retroscena. Un solo articolo per una legge e relative polemiche, uno per le tappe di un caso storico, uno per i diversi aspetti della stessa tecnologia, uno per i ricordi della stessa competizione sportiva. Non fondere vicende estranee.',
  'Assegna ogni articolo a una delle 4-7 grandi sezioni che emergono dai contenuti. Usa un nome breve e coerente. Indica per ciascun articolo un solo argomento preciso di 2-5 parole evitando elenchi di notizie slegate.',
  'Includi ogni id esattamente una volta anche gli isolati. Formato {"groups":[{"section":"Economia","topic":"La riforma fiscale","ids":[0,3,7]}]}.'
].join(' ')

const writing = [
  'Scrivi in italiano un articolo breve per ogni gruppo di appunti. Rispetta gli id degli articoli. Integra i contributi in un’unica sintesi di 2-4 frasi informative, senza ripetizioni. Tratta un solo fatto coerente. Usa topic solo come indicazione, mai come prova. In ogni campo, anche nei tag, ESCLUDI le informazioni estranee al fatto principale, anche se compaiono nella stessa frase.',
  'Titolo giornalistico autonomo di 7-14 parole, con soggetto e verbo. Non parlare di video, canali, puntate, fonti o capitoli. Le date sono di pubblicazione, non dei fatti. Non presentare una rievocazione come attualità. Non inventare nessi o dati, attribuisci le dichiarazioni, mantieni dubbi e divergenze. Se i resoconti indicano cifre discordanti sullo stesso fatto, non sceglierne una. Spiega l’evoluzione se datata oppure ometti il numero anche nel titolo. Includi i punti salienti di tutta la vicenda e gli ultimi sviluppi, evitando i dettagli marginali dell’apertura.',
  'Per tags scegli 1-2 etichette specifiche di 1-3 parole, con luoghi, protagonisti o temi. Evita ripetizioni della sezione.',
  'Formato {"articles":[{"id":0,"tags":["Lavoro","Salari"],"title":"...","summary":"..."}]}.'
].join(' ')

// Review short, ambiguous clusters without the proposed headline, so the
// label itself cannot persuade the reviewer that two events are connected.
async function reviewSections(groups, passages, generate) {
  const index = groups.flatMap(({ ids }, id) => ids.length === 2 || ids.length === 3
    ? [{ id, notes: ids.map(n => passages[n].appunto) }] : [])
  if (!index.length) return groups
  const prompt = [
    'Gli appunti di ciascun gruppo formano un articolo. Per ogni gruppo, indica nella chiave legame in 6-10 parole il fatto comune o la relazione fra gli appunti. Conserva dettagli, reazioni e sviluppi dello stesso tema anche se solo impliciti.',
    'Usa separa=true SOLO se ogni appunto è una notizia autonoma, con protagonisti ed eventi diversi e nessun legame diretto. La notorietà dei protagonisti non basta per unirli. In caso di dubbio mantieni il gruppo.',
    'Rispondi per ogni id. Formato {"checks":[{"id":0,"legame":"...","separa":false}]}.'
  ].join(' ')
  const { checks } = await generate(prompt, { index }, 2200)
  if (!Array.isArray(checks)) return groups
  const split = new Set(checks.filter(c => c?.separa === true && c.legame).map(c => c.id))
  return groups.flatMap((group, id) => {
    if (!split.has(id) || !index.some(entry => entry.id === id)) return [group]
    return group.ids.map(n => ({ section: group.section, ids: [n] }))
  })
}

function sectionName(value) {
  const name = clean(value, 38)
  if (/^(esteri|mondo|internazional[ei]|politica (estera|internazionale))$/i.test(name)) return 'Esteri'
  return name || 'Altre notizie'
}

// Normalise the sections and shared labels across writing batches. Titles
// alone are sufficient here and keep the original channel context out.
async function organise(articles, generate) {
  if (articles.length < 6) return articles
  const titles = articles.map(({ title }, id) => ({ id, title }))
  const prompt = [
    'Impagina un quotidiano italiano. Raggruppa i titoli in 4-8 macroargomenti brevi, scegliendo in base al contenuto. Ogni id in una sola sezione. Una notizia sullo sport o la tecnologia resta in quel settore anche se ambientata all’estero.',
    'Trova anche etichette specifiche di 1-3 parole condivise da più articoli, anche in sezioni diverse. Niente etichette generiche. Ometti le etichette senza collegamenti.',
    'Formato {"sections":[{"name":"Economia","ids":[0,3]}],"labels":[{"name":"Manovra","ids":[0,1]}]}.'
  ].join(' ')
  const result = await generate(prompt, { titles }, 1800)
  const sections = new Map()
  for (const section of Array.isArray(result?.sections) ? result.sections : []) {
    if (!Array.isArray(section?.ids) || !clean(section.name, 38)) continue
    for (const id of section.ids) sections.set(id, sectionName(section.name))
  }
  for (const [id, article] of articles.entries()) {
    if (sections.has(id)) article.section = sections.get(id)
  }
  for (const label of Array.isArray(result?.labels) ? result.labels : []) {
    const name = clean(label?.name, 36)
    if (!name || !Array.isArray(label.ids)) continue
    const ids = new Set(label.ids.filter(id => Number.isInteger(id) && articles[id]))
    const years = name.match(/\b(?:19|20)\d{2}\b/g) || []
    if (ids.size < 2 || [...ids].some(id => years.some(year => !articles[id].title.includes(year)))) continue
    for (const id of ids) {
      const article = articles[id]
      const different = tag => tag.toLowerCase() !== name.toLowerCase()
      if (different(article.section)) article.tags = [name, ...article.tags.filter(different)].slice(0, 2)
    }
  }
  return articles
}

// A chapter can contain several unrelated events. Give each sentence its
// own editorial reference while retaining the timestamp of the original note.
export function notesFor(videos) {
  return videos.flatMap(video => (video.parts || []).flatMap((part, i) => {
    const sentences = part.summary.replace(/, mentre (?=[A-ZÀ-Ú])/gu, '. ').split(/(?<=[.!?]) (?=[A-ZÀ-Ú])/u)
    const claim = part.check?.claim.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []
    const overlap = sentences.map(text => claim.filter(word => text.toLowerCase().includes(word)).length)
    const checked = overlap.indexOf(Math.max(...overlap))
    const source = video.id + '.' + i
    return sentences.map((text, j) => ({
      key: source + '.' + j, source, video, part, text, check: j === checked ? part.check : undefined
    }))
  }))
}

// Source IDs stay out of both editorial steps. Establish story boundaries
// across all the notes before writing headlines and copy.
export async function groupStories(videos, previous = [], generate, active = new Set()) {
  const rows = notesFor(videos)
  if (!rows.length) return []
  generate ??= generator()
  const current = rows.slice(0, 120)
  while (rows[current.length] && current.at(-1).source === rows[current.length].source) current.push(rows[current.length])
  // An ongoing event can outlive the ordinary grouping window. Keep its
  // anchors eligible even if a previous article straddles the cutoff.
  const tail = rows.slice(current.length)
  const anchors = tail.filter(row => active.has(row.key)).slice(0, 40)
  current.push(...anchors)
  const passages = current.map(({ text }, id) => ({ id, appunto: text.slice(0, 200) }))
  const count = new Set(current.map(row => row.source)).size
  const { groups } = await generate(grouping(count), { passages }, 4000)
  if (!Array.isArray(groups) || !groups.length) throw new Error('Invalid sections')
  const used = new Set()
  const plan = []
  function add(section, ids, topic) {
    const selected = [...new Set(ids)].filter(id => Number.isInteger(id) && current[id] && !used.has(id))
    if (!selected.length) return
    selected.forEach(id => used.add(id))
    plan.push({ section: sectionName(section), topic: clean(topic, 80), ids: selected })
  }
  for (const group of groups) if (Array.isArray(group?.ids)) add(group.section, group.ids, group.topic)
  if (!plan.length) throw new Error('No matching notes')
  for (let id = 0; id < current.length; id++) if (!used.has(id)) add('', [id])

  const articles = []
  const pending = []
  const cached = new Map(previous.map(article => [article.keys.join(','), article]))
  const reviewed = await reviewSections(plan, passages, generate)
  for (const { section, topic, ids } of reviewed) {
    const notes = ids.sort((a, b) => a - b).map(id => current[id])
    const entry = { section: sectionName(section), topic: clean(topic, 80), notes, keys: notes.map(row => row.key) }
    const article = cached.get(entry.keys.join(','))
    if (article?.summary) articles.push({ ...article, section: entry.section })
    else pending.push(entry)
  }
  for (let i = 0; i < pending.length; i += 8) {
    const batch = pending.slice(i, i + 8)
    const input = batch.map(({ section, topic, notes }, id) => ({
      id, section, topic,
      notes: notes.map(({ video, text }) => ({ day: new Date(video.published).toISOString().slice(0, 10), text }))
    }))
    const result = await generate(writing, { articles: input }, 3200)
    if (!Array.isArray(result?.articles)) throw new Error('Invalid articles')
    for (const [id, { section, keys }] of batch.entries()) {
      const match = rows => rows?.filter(a => a?.id === id && clean(a.title, 140) && clean(a.summary, 1000))
      let matches = match(result.articles)
      // Retry just a missing or ambiguous item, keeping the other articles.
      if (matches.length !== 1) {
        const retry = await generate(writing, { articles: [input[id]] }, 800)
        matches = match(retry?.articles)
      }
      if (matches?.length !== 1) throw new Error('Incomplete article')
      const [row] = matches
      const title = clean(row.title, 140)
      const summary = clean(row.summary, 2400)
      const labels = Array.isArray(row.tags) ? row.tags.map(t => clean(t, 36)) : []
      const tags = [...new Set(labels)].filter(t => t && t !== section).slice(0, 2)
      articles.push({ section, tags, title, summary, keys })
    }
  }
  const older = new Set(tail.map(row => row.key))
  for (const row of anchors) older.delete(row.key)
  const archive = previous.filter(a => a.summary && a.keys.every(key => older.has(key)))
  const edition = await organise(articles, generate).catch(() => articles)
  return edition.concat(archive)
}
