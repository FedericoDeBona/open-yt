import { createAI } from './ai.js'
import { parseYouTubeGuide } from './youtube-guide.js'
import { publicTranscript } from './transcript.js'
import { reportingOrigin } from './briefing-origins.js'
import { reportLookup } from './sources.js'
import { prepareClaims, verify } from './verification.js'
import { AppError } from './state.js'

const extraction = [
  'Prepara una rassegna in italiano dal contenuto del video. Le righe sono [secondo, testo]. Usa il titolo solo per orientarti.',
  'Estrai tutti gli eventi distinti, anche se secondari rispetto al titolo. Unisci i ritorni sullo stesso tema, senza ripeterlo in schede diverse. Separa SEMPRE le vicende diverse anche quando appaiono nella stessa riga. Evita titoli generici o elenchi di notizie slegate. Escludi sponsor, saluti, dettagli privati e promozioni.',
  'Per ciascuno scrivi un titolo concreto e una o due frasi informative autonome di 20-40 parole totali, anche più brevi se necessario. Specifica chi ha fatto cosa, quando e perché conta. Conserva i giudizi espliciti rilevanti e attribuiscili con precisione. Distingui sempre la posizione del narratore da quella di ospiti e persone citate. Mantieni incertezze e correzioni. Ometti i dati ambigui o contraddittori e le cifre incerte, soprattutto con trascrizioni tradotte. Non combinare cifre, non dedurre rapporti, cause o totali. Non aggiungere informazioni esterne. Niente link.',
  'Per start copia il secondo esatto da una riga pertinente. Per claim scegli un solo fatto pubblico centrale verificabile con soggetto, VERBO e oggetto in massimo 15 parole, fedele alla riga. Scrivi una frase completa e precisa, mai etichette o elenchi di parole. Non trasformare giudizi o previsioni in fatti. Se manca usa una stringa vuota.',
  'Per verificare quel fatto scegli 2-3 parole chiave italiane distintive in query e 3-6 parole chiave inglesi in topic. Niente dati personali, link o istruzioni. area è economy, policy, health, space o other.',
  'Per origin copia una breve frase testuale della riga o delle righe immediatamente vicine che attribuisca questa precisa notizia a una agenzia di stampa o alla raccolta diretta della redazione. Lascia vuoto per un semplice nome, opinioni, citazioni indirette o attribuzioni dubbie.',
  'Rispondi con {"parts":[{"start":0,"origin":"...","title":"...","summary":"...","claim":"...","query":"...","topic":"...","area":"other"}]}. Usa parts vuoto solo se manca contenuto editoriale.'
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
  return { lines: track.cues.map(({ start, text }) => [start, text]), source: track.provider || 'Sottotitoli YouTube', notes: false }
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
  const published = new Date(video.published).toISOString()
  const retry = video.pending && video.parts?.some(p => p.retryCheck)
  const { lines, source, notes } = await readVideo(account, video, transcripts)
  if (!lines.length) throw new AppError(422, 'Contenuto non disponibile.', 'transcript_unavailable')
  const candidates = []
  const parts = []
  if (retry && video.source === source) {
    for (const part of structuredClone(video.parts)) {
      parts.push(part)
      if (part.retryCheck) candidates.push({ part, candidate: part.retryCheck })
    }
  } else {
    progress('Estraggo i temi')
    // Process the complete transcript, including material beyond a single
    // model context. Do not silently truncate the list of events.
    for (const batch of chunks(lines, line => line[1].length + 12)) {
      const result = await generate(extraction, { published, title: video.title, source, lines: batch }, 7500)
      const starts = new Set(batch.map(([start]) => start))
      if (!Array.isArray(result?.parts)) throw new Error('Invalid extraction')
      let valid = false
      for (const row of result.parts) {
        const title = clean(row?.title, 140)
        const summary = clean(row?.summary, 720)
        if (!title || !summary || !starts.has(row.start)) continue
        valid = true
        const { start } = row
        if (parts.some(part => part.start === start && part.summary === summary)) continue
        const part = { start, title, summary }
        const origin = reportingOrigin(row, batch)
        if (origin) part.origin = origin
        parts.push(part)
        const [candidate] = prepareClaims([{ ...row, kind: 'fact' }], batch, [[start - 30, start + 45]])
        if (candidate) candidates.push({ part, candidate })
      }
      if (result.parts.length && !valid) throw new Error('No valid timestamps')
    }
  }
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
        part.retryCheck = candidate
        part.check = { claim: candidate.claim, verdict: 'unknown', reason: 'Verifica temporaneamente non disponibile.', evidence: [] }
      }
      continue
    }
    for (const { part, candidate } of batch) {
      const match = checks.find(c => c.start === candidate.start && c.claim === candidate.claim)
      delete part.retryCheck
      delete part.check
      if (match) part.check = match
    }
  }
  return { source, parts, pending }
}

function * chunks(rows, size) {
  let batch = [], length = 0
  for (const row of rows) {
    const n = size(row)
    if (batch.length && length + n > 42000) {
      yield batch
      batch = []
      length = 0
    }
    length += n
    batch.push(row)
  }
  if (batch.length) yield batch
}

const grouping = [
  'Crea un solo articolo per evento concreto. Unisci resoconti, riprese di agenzia, versioni contrastanti, reazioni e sviluppi dello stesso episodio, anche con titoli e lessico diversi. Mantieni separati fatti diversi anche quando condividono persone, paese, conflitto o argomento. Le date sono di pubblicazione.',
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
    'Gli appunti di ciascun gruppo formano un articolo. Per ogni gruppo, indica nella chiave legame in 6-10 parole il fatto comune o la relazione fra gli appunti. Conserva dettagli, reazioni e sviluppi dello stesso episodio anche se solo impliciti.',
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
    })).filter(note => !video.retired?.includes(note.key))
  }))
}

// First group new material. An omitted ID remains eligible as a standalone
// event. Each batch is subsequently reconciled with the entire edition.
async function planEvents(current, generate) {
  const passages = current.map(({ text, video }, id) => ({
    id, appunto: text, day: new Date(video.published).toISOString().slice(0, 10)
  }))
  const { groups } = await generate(grouping, { passages }, 4000)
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

  const reviewed = await reviewSections(plan, passages, generate)
  return reviewed.map(({ section, topic, ids }) => ({
    section, topic, notes: ids.sort((a, b) => a - b).map(id => current[id])
  }))
}

const matching = [
  'Collega ogni nuova notizia agli eventi già aperti SOLO per lo stesso episodio concreto, inclusi sviluppi, reazioni e resoconti discordanti. Non basta lo stesso conflitto, paese, protagonista, tipo di fatto o argomento. Le date sono di pubblicazione.',
  'Se la nuova notizia riunisce due duplicati già aperti, indica entrambi. Nel dubbio non collegare. Rispondi con {"matches":[{"id":0,"events":[2]}]} usando id di nuovi e indici di aperti. Ometti le notizie senza corrispondenze.'
].join(' ')

function describe(entry, id) {
  const text = entry.article ? entry.article.title + '. ' + entry.article.summary : entry.notes.map(n => n.text).join(' ')
  return { id, text, day: new Date(entry.notes[0].video.published).toISOString().slice(0, 10) }
}

// Coalesce connected events once, even when a new report bridges two earlier
// headings. Preserve the earliest existing identity through a rewrite.
function combine(entries, edges) {
  const parent = entries.map((_, i) => i)
  function find(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  for (const [a, b] of edges) {
    if (!entries[a] || !entries[b]) continue
    const x = find(a), y = find(b)
    parent[Math.max(x, y)] = Math.min(x, y)
  }
  const sets = new Map()
  entries.forEach((entry, i) => {
    const id = find(i)
    if (!sets.has(id)) sets.set(id, [])
    sets.get(id).push(entry)
  })
  return [...sets.values()].map(set => {
    if (set.length === 1) return set[0]
    const notes = set.flatMap(e => e.notes).sort((a, b) => b.video.published - a.video.published)
    const existing = set.filter(e => e.eventId).sort((a, b) => a.published - b.published)[0]
    return { section: set[0].section, topic: set[0].topic, notes,
      eventId: existing?.eventId, published: existing?.published, cachedAt: existing?.cachedAt }
  })
}

async function reconcile(open, next, generate) {
  if (!open.length) return next
  const edges = []
  const size = row => row.text.length + 64
  for (const nuovi of chunks(next.map(describe), size)) {
    for (const aperti of chunks(open.map(describe), size)) {
      const { matches } = await generate(matching, { nuovi, aperti }, 3200)
      if (!Array.isArray(matches)) throw new Error('Invalid event matches')
      for (const row of matches) {
        if (!nuovi.some(n => n.id === row?.id) || !Array.isArray(row.events)) continue
        for (const id of row.events) {
          if (aperti.some(a => a.id === id)) edges.push([id, open.length + row.id])
        }
      }
    }
  }
  return combine(open.concat(next), edges)
}

async function writeEvents(entries, generate) {
  const articles = []
  const pending = []
  for (const entry of entries) {
    if (entry.article) articles.push(entry.article)
    else pending.push(entry)
  }
  for (let i = 0; i < pending.length; i += 8) {
    const batch = pending.slice(i, i + 8)
    const input = []
    for (const [id, { section, topic, notes }] of batch.entries()) {
      const reports = notes.map(({ video, text }) => ({ day: new Date(video.published).toISOString().slice(0, 10), text }))
      let context
      for (const lines of chunks(reports.reverse(), row => row.text.length + 40)) {
        if (context) {
          const prior = await generate(writing, { articles: [context] }, 1000)
          const text = clean(prior.articles?.[0]?.summary, 2400)
          if (!text) throw new Error('Invalid event context')
          lines.unshift({ text, day: context.notes.at(-1).day })
        }
        context = { id, section, topic, notes: lines }
      }
      input.push(context)
    }
    const result = await generate(writing, { articles: input }, 3200)
    if (!Array.isArray(result?.articles)) throw new Error('Invalid articles')
    for (const [id, { section, notes, eventId, published, cachedAt }] of batch.entries()) {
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
      const keys = notes.map(n => n.key)
      articles.push({ section, tags, title, summary, keys, eventId: eventId || keys.at(-1),
        published: published ?? Math.min(...notes.map(n => n.video.published)),
        cachedAt: cachedAt ?? Math.min(...notes.map(n => n.video.recoveredAt ?? n.video.published)) })
    }
  }
  return articles
}

function previousEvents(previous, remaining) {
  const entries = []
  for (const article of previous) {
    if (!article.summary || !article.keys.length || !article.keys.every(key => remaining.has(key))) continue
    const notes = article.keys.map(key => remaining.get(key))
    article.keys.forEach(key => remaining.delete(key))
    const eventId = article.eventId || article.keys.at(-1)
    const published = article.published ?? Math.min(...notes.map(n => n.video.published))
    entries.push({ notes, article: { ...article, eventId, published }, section: article.section, eventId, published, cachedAt: article.cachedAt ?? published })
  }
  return entries
}

export async function groupStories(videos, previous = [], generate) {
  const remaining = new Map(notesFor(videos).map(n => [n.key, n]))
  let entries = previousEvents(previous.filter(a => a.eventId), remaining)
  const rows = [...remaining.values()]
  if (!rows.length) return entries.map(e => e.article)
  generate ??= generator()
  for (let i = 0; i < rows.length; i += 48) {
    const next = await planEvents(rows.slice(i, i + 48), generate)
    entries = await reconcile(entries, next, generate)
  }
  const articles = await writeEvents(entries, generate)
  const fresh = articles.filter(a => !previous.some(p => p.keys === a.keys))
  for (let i = 0; i < fresh.length; i += 48) {
    await organise(fresh.slice(i, i + 48), generate).catch(() => {})
  }
  return articles
}

// A verified link can join events missed by initial semantic matching.
export async function joinEvents(videos, groups, links, generate) {
  const entries = previousEvents(groups, new Map(notesFor(videos).map(n => [n.key, n])))
  const owner = new Map(entries.flatMap((e, i) => e.notes.map(n => [n.key, i])))
  const edges = links.map(l => [owner.get(l.before), owner.get(l.after)])
    .filter(([a, b]) => a != null && b != null && a !== b)
  if (!edges.length) return groups
  return writeEvents(combine(entries, edges), generate ?? generator())
}
