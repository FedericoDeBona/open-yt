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

const summarize = [
  'Write a concise Italian viewing guide, one entry per id. The user needs to decide where to jump.',
  'Describe WHAT IS SAID in that specific block. Never add your own account of what happened or information from other blocks.',
  'Use present-tense reporting verbs such as «Si discute di», «Viene chiesto», «Il relatore contesta», «Il relatore cita», «Secondo chi parla».',
  'Report the dispute fairly, especially if >> marks a debate. Respect requests, corrections, reported speech and negative statements.',
  'In an exchange marked by >>, describe the issue impersonally. Never identify a speaker using a name from another block.',
  'Never infer outcomes, names, dates, motives or causes. Stick to the original nouns and actions in each block.',
  'Preserve the specific amount or date when given. Never mix numbers or people across blocks. Distinguish a proposal from its adoption.',
  'Where the speaker rebuts a claim, use «Il relatore contesta…» and state the claim being disputed. Where the speaker criticizes a person, use «Il relatore critica…». Keep the central point, skip incidental details.',
  'Use a distinct neutral Italian title of 2-5 words and one Italian sentence of 18-32 words per summary.',
  'Output {"chapters":[{"id":1,"title":"...","summary":"..."}]}.'
].join(' ')

// A caption can close one sentence and start the next. Prefer the cue that
// contains the new sentence, especially on the way out of a quoted exchange.
function boundary(lines, j) {
  const [start, current] = lines[j]
  const [previous, before] = lines[j - 1]
  const inside = /[.?!…]\s+[A-ZÀ-Ü]/.test(current)
  const sentence = !/\d+$/.test(before) && (/[.?!…]$/.test(before) || inside)
  const pause = Math.min(7, start - previous)
  const exchange = lines.slice(Math.max(0, j - 8), j).filter(([, t]) => t.includes('>>')).length
  const narration = exchange >= 3 && !lines.slice(j, j + 6).some(([, t]) => t.includes('>>')) &&
    /^[A-ZÀ-Ü]/.test(current)
  const transition = /(?:^|[.?!…] )(?:Allora|Dopodiché|Invece|Infine|Fatto sta|Intanto|Per concludere|In conclusione|[A-ZÀ-Ü]\p{Ll}+ dice)\b/u.test(current)
  const correction = /\b(?:sbagliat[oa]|correggo|rettifico|anzi|volevo dire)\b/i.test(current + ' ' + (lines[j + 1]?.[1] || ''))
  return pause - (correction ? 10 : 0) + (transition ? 6 : 0) + (sentence ? (inside ? 10 : 15) : 0) + (narration ? 20 : 0) + (/^>>/.test(current) ? 4 : 0)
}

// Prefer pauses and sentence boundaries near evenly spaced targets. Every cue
// belongs to exactly one block, and timestamps never have to come from the model.
function blocksFor(lines, interval) {
  const first = lines[0][0]
  const span = lines.at(-1)[0] - first
  const count = Math.min(lines.length, Math.max(1, Math.round(span / interval)))
  const width = span / count
  const cuts = [0]
  for (let i = 1; i < count; i++) {
    const center = first + i * width
    let best = -1
    let cost = Infinity
    for (let j = cuts.at(-1) + 1; j < lines.length; j++) {
      const [start] = lines[j]
      if (start < center - width * .45) continue
      if (start > center + width * .45) break
      const score = Math.abs(start - center) * .65 - boundary(lines, j)
      if (score < cost) {
        best = j
        cost = score
      }
    }
    if (best !== -1) cuts.push(best)
  }
  const blocks = []
  for (const [i, cut] of cuts.entries()) {
    const [start, firstLine] = lines[cut]
    let text = lines.slice(cut, cuts[i + 1]).map(([, text]) => text).join(' ')
    // Move the closing words of an interrupted sentence back to the
    // preceding summary while keeping the jump on the real caption.
    const tail = firstLine.match(/^.*?[.?!…]\s+(?=[A-ZÀ-Ü])/u)?.[0]
    if (i && tail && !/[.?!…]$/.test(lines[cut - 1][1]) && /^[\p{Ll}\d]/u.test(firstLine)) {
      blocks.at(-1).text += ' ' + tail.trim()
      text = text.slice(tail.length)
    }
    blocks.push({ start, text })
  }
  return blocks
}

async function describe(blocks, complete, metadata, retry = true) {
  const input = blocks.map(({ text }, i) => ({ id: i + 1, text }))
  const task = retry ? summarize : summarize + ' Usa solo nomi e cifre scritti nel blocco. Ometti le identità incerte e riassumi la tesi principale.'
  const { chapters } = await complete(task, { ...metadata, blocchi: input }, 3200)
  const items = new Map()
  for (const item of Array.isArray(chapters) ? chapters : []) {
    const title = string(item?.title, 110)
    const summary = string(item?.summary, 700)
    const id = Number(item?.id)
    const source = input[id - 1]?.text
    if (!source || !title || !summary) continue
    // Reject numbers copied from another chapter. A date or amount expressed
    // in words may be normalized to digits, so check against the other blocks.
    const numbers = (title + ' ' + summary).match(/\b\d+\b/g) || []
    const misplaced = numbers.some(n => !source.includes(n) && input.some(b => b.text.includes(n)))
    // A surname in automatic captions is not permission to guess a full
    // name or an honorific. Check multi-word names for Italian speech.
    const names = (title.replace(/^[^ ]+ /, '') + '. ' + summary).match(/\b\p{Lu}\p{Ll}{2,}(?: +\p{Lu}\p{Ll}{2,})+/gu) || []
    const invented = metadata.lingua === 'it' && names.some(name =>
      name.split(' ').some(word => !source.toLowerCase().includes(word.toLowerCase())))
    if (!misplaced && !invented) items.set(id, { title, summary })
  }
  const missing = blocks.filter((_, i) => !items.has(i + 1))
  if (missing.length && !retry) throw badOutput()
  const repaired = missing.length ? await describe(missing, complete, metadata, false) : []
  return blocks.map(({ start }, i) => ({ start, ...(items.get(i + 1) || repaired.shift()) }))
}

export async function makeSummary(video, complete) {
  const chapters = []
  const metadata = { lingua: video.language }
  const dense = video.cues.length > video.duration / 8
  const short = video.duration <= 360 && dense
  const interval = short ? 39 : video.duration <= 1200 ? 75 : video.duration <= 3600 ? 105 : 150
  for (const lines of sections(video.cues)) {
    const blocks = blocksFor(lines, interval)
    const size = short ? 2 : 8
    for (let i = 0; i < blocks.length; i += size * 2) {
      const pair = [blocks.slice(i, i + size), blocks.slice(i + size, i + size * 2)]
      const summaries = await Promise.all(pair.filter(batch => batch.length).map(batch => describe(batch, complete, metadata)))
      chapters.push(...summaries.flat())
    }
  }
  chapters[0].start = 0
  return { ...video, chapters: chapters.map((item, i) => ({ ...item, end: chapters[i + 1]?.start ?? video.duration })) }
}

const ask = 'Rispondi alla domanda usando esclusivamente i sottotitoli [secondo iniziale,testo] del video e il contesto della conversazione. Se manca la risposta dichiaralo. time indica dove si trova il lettore. Rispondi in testo semplice conciso senza markdown. Per i riferimenti riporta solo valori numerici esatti dei secondi selezionati dai sottotitoli, nel campo starts, massimo 4. Formato {"answer":"...","starts":[12,34]}.'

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

// Leave space for web evidence and the reply even with non-Latin captions.
// The requested interval is always sent intact and separately from the context.
export function verificationContext(video, start, end, lines) {
  const { title, author, published, duration, language, automatic } = video
  const other = video.cues.filter(c => c.start < start || c.start >= end)
  let room = 165000 - Buffer.byteLength(JSON.stringify(lines))
  const context = []
  function include(cue) {
    const row = [cue.start, cue.text]
    const cost = Buffer.byteLength(JSON.stringify(row)) + 1
    if (cost > room) return
    room -= cost
    context.push(row)
  }
  // Keep the opening, conclusion and a sample across the whole video first.
  const nearby = []
  const stride = Math.max(1, Math.ceil(other.length / 120))
  for (const [i, cue] of other.entries()) {
    if (i % stride === 0 || i === other.length - 1) include(cue)
    else nearby.push(cue)
  }
  const distance = c => Math.max(start - c.start, c.start - end)
  nearby.sort((a, b) => distance(a) - distance(b)).forEach(include)
  context.sort((a, b) => a[0] - b[0])
  return {
    video: { title, author, published, duration, language, automatic },
    intervallo: [start, end], contesto: context, contestoParziale: context.length !== other.length
  }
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
      if (Buffer.byteLength(JSON.stringify(lines)) > 130000) throw new AppError(422, 'Capitolo troppo lungo. Verifica gli ultimi 60 secondi.')
      return { start, end, checks: await check(lines, verificationContext(video, start, end, lines)) }
    } finally {
      busy--
    }
  }
}
