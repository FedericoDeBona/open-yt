import { AppError } from './state.js'
import { generate } from './nvidia.js'
import { verify } from './verification.js'

const invalid = () => new AppError(400, 'Richiesta di lettura non valida.')
const badOutput = () => new AppError(502, 'Risposta incompleta di NVIDIA. Riprova.')
const string = (s, max) => typeof s === 'string' ? s.trim().slice(0, max) : ''
const at = n => Number.isSafeInteger(n) && n >= 0 && n <= 604800

function validate(body) {
  if (body?.action === 'summary') return
  if (body?.action === 'recent' && at(body.time) && body.time > 0) return
  if (body?.action === 'chapter' && at(body.start) && at(body.end) && body.end > body.start) return
  if (body?.action === 'chat' && at(body.time) && string(body.question, 1) && body.question.length <= 1500 &&
      Array.isArray(body.history) && body.history.length <= 6 &&
      body.history.every(row => string(row?.question, 1) && string(row?.answer, 1))) return
  throw invalid()
}

export function sections(cues) {
  const groups = []
  let size = 0
  for (const { start, text } of cues) {
    if (!groups.length || size + text.length > 42000) {
      groups.push([])
      size = 0
    }
    groups.at(-1).push([start, text])
    size += text.length + 12
  }
  if (groups.length > 8) throw new AppError(422, 'La trascrizione è troppo lunga. Puoi verificare gli ultimi 60 secondi.')
  return groups
}

const summarize = 'Suddividi i sottotitoli [secondo iniziale, testo] in punti chiave cronologici, senza inventare contenuti. Per ogni cambio di argomento scegli come start il numero ESATTO del primo sottotitolo pertinente. Il primo punto parte dal primo sottotitolo. Titoli concreti di 2-6 parole e una sintesi specifica di 1-2 brevi frasi per punto. Presenta ipotesi e opinioni come tali. Copri anche la fine. Rispetta il limite massimo di punti indicato. Formato {"chapters":[{"start":0,"title":"...","summary":"..."}]}.'
const ask = 'Rispondi alla domanda usando esclusivamente i sottotitoli [secondo iniziale,testo] del video e il contesto della conversazione. Se manca la risposta dichiaralo. time indica dove si trova il lettore. Rispondi in testo semplice conciso senza markdown. Per i riferimenti riporta solo valori numerici esatti dei secondi selezionati dai sottotitoli, nel campo starts, massimo 4. Formato {"answer":"...","starts":[12,34]}.'

export async function makeSummary(video, complete) {
  const groups = sections(video.cues)
  const chapters = []
  for (const lines of groups) {
    const limit = groups.length > 1 ? 5 : Math.max(1, Math.min(10, Math.ceil(video.duration / 120)))
    const { chapters: items } = await complete(summarize + ' Raggruppa i temi in massimo ' + limit + ' punti.', { sottotitoli: lines }, 3200)
    if (!Array.isArray(items) || !items.length) throw badOutput()
    const starts = new Set(lines.map(([start]) => start))
    // Keep later topics even when the model exceeds the requested chapter count.
    for (const [i, item] of items.entries()) {
      const start = i === 0 ? lines[0][0] : item?.start
      const title = string(item?.title, 110)
      const summary = string(item?.summary, 700)
      if (!title || !summary) throw badOutput()
      if (!starts.has(start) || start <= (chapters.at(-1)?.start ?? -1)) continue
      chapters.push({ start, title, summary })
    }
  }
  chapters[0].start = 0
  return { ...video, chapters: chapters.map((item, i) => ({ ...item, end: chapters[i + 1]?.start ?? video.duration })) }
}

async function chat(video, body, complete) {
  const groups = sections(video.cues)
  const context = {
    question: body.question.trim(), time: body.time,
    history: body.history.map(row => ({ question: string(row.question, 1500), answer: string(row.answer, 2500) }))
  }
  let lines = groups.flat()
  // For very long videos, select supporting transcript passages before answering.
  if (groups.length > 2) {
    lines = []
    for (const group of groups) {
      const { starts } = await complete('Seleziona fino a 8 passaggi pertinenti alla domanda indicando i secondi iniziali esatti dei sottotitoli [secondi,testo]. Rispondi {"starts":[3,17]}.', { ...context, sottotitoli: group })
      if (!Array.isArray(starts)) throw badOutput()
      lines.push(...group.filter(([start]) => starts.includes(start) || Math.abs(start - body.time) < 30))
    }
  }
  const result = await complete(ask, { ...context, sottotitoli: lines })
  const answer = string(result.answer, 4000)
  if (!answer) throw badOutput()
  const starts = Array.isArray(result.starts) ? result.starts : []
  return { answer, starts: lines.map(([s]) => s).filter(s => starts.includes(s)).slice(0, 4) }
}

export function createReader(complete = generate, check = verify) {
  const cache = new Map()
  let busy = 0
  return async (account, id, body) => {
    validate(body)
    if (!account) throw new AppError(401, 'Accedi di nuovo a YouTube.')
    if (busy >= 4) throw new AppError(429, 'Ci sono già più letture in corso. Riprova tra poco.')
    busy++
    const key = account.version + ':' + id
    try {
      for (const [k, item] of cache) if (item.until < Date.now()) cache.delete(k)
      let entry = cache.get(key)
      if (!entry) {
        if (cache.size >= 16) cache.delete(cache.keys().next().value)
        entry = { until: Date.now() + 3600000, video: account.transcript(id) }
        cache.set(key, entry)
      }
      const video = await entry.video.catch(error => {
        if (entry === cache.get(key)) cache.delete(key)
        if (error instanceof AppError) throw error
        throw new AppError(502, 'Non riesco a recuperare i sottotitoli da YouTube. Riprova.')
      })
      if (body.action === 'summary') {
        entry.summary ??= makeSummary(video, complete).catch(error => {
          delete entry.summary
          throw error
        })
        return await entry.summary
      }
      if (body.action === 'chat') return await chat(video, body, complete)
      const recent = body.action === 'recent'
      const end = recent ? body.time : body.end
      const start = recent ? Math.max(0, end - 60) : body.start
      if (end > video.duration + 1) throw invalid()
      const lines = video.cues.filter(c => c.start >= start && c.start < end).map(c => [c.start, c.text])
      if (!lines.length) throw new AppError(422, 'Nessun sottotitolo in questo intervallo.')
      if (JSON.stringify(lines).length > 85000) throw new AppError(422, 'Capitolo troppo lungo. Verifica gli ultimi 60 secondi.')
      return { start, end, checks: await check(lines) }
    } finally {
      busy--
    }
  }
}
