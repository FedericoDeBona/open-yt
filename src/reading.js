import { attribution, speakerContext } from './guide.js'
import { guideUpdates, answerUpdates } from './reading-stream.js'
import { AppError } from './state.js'
import { createAI } from './ai.js'
import { prepareClaims, verify } from './verification.js'

const invalid = () => new AppError(400, 'Richiesta di lettura non valida.')
const badOutput = () => new AppError(502, 'Risposta incompleta del modello. Riprova.')
const string = (s, max) => typeof s === 'string' ? s.trim().slice(0, max) : ''
const at = n => Number.isSafeInteger(n) && n >= 0 && n <= 604800

function validate(body) {
  if (body?.action === 'summary') return
  if (body?.action === 'recent' && at(body.time) && body.time > 0) return
  if (body?.action === 'chapter' && at(body.start) && at(body.end) && body.end > body.start) return
  if (body?.action === 'topic' && Array.isArray(body.ranges) && body.ranges.length > 0 &&
      body.ranges.length <= 48 && body.ranges.every((range, i, all) =>
        Array.isArray(range) && range.length === 2 && range.every(at) &&
        range[0] < range[1] && (!i || all[i - 1][1] <= range[0]))) return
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

const levels = ['assente', 'basso', 'moderato', 'alto', 'estremo']
const invalidGuide = () => new AppError(502, 'Sintesi incompleta. Riprova.', 'invalid_guide')
const expiredGuide = () => new AppError(409, 'I punti chiave sono scaduti.', 'guide_expired')
const visibleOverview = value => string(value, 420).replace(/\s+/g, ' ')

function visibleRating(video, rating) {
  const level = rating?.level
  const reason = string(rating?.reason, 280)
  if (!levels.includes(level) || !reason) return
  if (!video.title?.trim()) return { level: 'non valutabile', reason: 'Il video è privo di titolo.' }
  if (video.captionsUntil) return { level: 'non valutabile', reason: 'Manca la parte finale del video per valutare la promessa del titolo.' }
  return { level, reason }
}

function visibleTopic(topic, starts, duration) {
  const title = string(topic?.title, 110)
  const point = string(topic?.summary, 700)
  if (!title || !point || !Array.isArray(topic.moments)) return
  const detail = string(topic.detail, 400)
  const summary = detail && detail !== point ? point + ' ' + detail : point
  const moments = []
  for (const moment of topic.moments) {
    const start = moment?.start
    const label = string(moment?.label, 100)
    if (!label || !at(start) || start >= duration || !starts.delete(start)) continue
    moments.push({ start, label })
  }
  if (!moments.length) return
  moments.sort((a, b) => a.start - b.start)
  return { title, summary, moments }
}

export async function makeSummary(video, summarize = createAI().guide, plans = new Map(), emit) {
  const { published, language, duration, captionsUntil } = video
  const lines = sections(video.cues).flat()
  const starts = new Set(lines.map(([start]) => start))
  const pending = new Set(starts)
  const onText = emit && guideUpdates(rating => {
    const clickbait = visibleRating(video, rating)
    if (clickbait) emit({ type: 'clickbait', clickbait })
  }, value => {
    const overview = visibleOverview(value)
    if (overview) emit({ type: 'overview', overview })
  }, item => {
    const topic = visibleTopic(item, pending, duration)
    if (topic) emit({ type: 'topic', topic })
  })
  const guide = await summarize({ ...speakerContext(video), published, language, duration, captionsUntil, lines }, onText)
  const clickbait = visibleRating(video, guide?.clickbait)
  const overview = visibleOverview(guide?.overview)
  if (!clickbait || !overview || !Array.isArray(guide.topics)) throw invalidGuide()

  // Presentation order is thematic. Playback and verification use the next
  // timestamp across all topics, including returns to an earlier subject.
  const timeline = []
  const topics = []
  const candidates = []
  for (const topic of guide.topics) {
    const visible = visibleTopic(topic, starts, duration)
    if (!visible) continue
    timeline.push(...visible.moments)
    topics.push(visible)
    candidates.push(topic.claims)
  }
  if (!topics.length) throw invalidGuide()
  timeline.sort((a, b) => a.start - b.start)
  for (const [i, moment] of timeline.entries()) {
    moment.end = timeline[i + 1]?.start ?? captionsUntil ?? duration
  }
  // Only the visible guide is returned. The exact ranges identify a topic
  // within this account, video and model's in-memory guide.
  for (const [i, topic] of topics.entries()) {
    const ranges = topic.moments.map(m => [m.start, m.end])
    const prepared = prepareClaims(candidates[i], lines, ranges)
    topic.canVerify = prepared.length > 0
    plans.set(JSON.stringify(ranges), prepared)
  }
  return { clickbait, overview, topics }
}

const ask = attribution + ' Rispondi alla domanda usando esclusivamente i sottotitoli [secondo iniziale,testo] del video e il contesto della conversazione. Se manca la risposta dichiaralo. time indica dove si trova il lettore. In answer scrivi solo la risposta concisa senza markdown né riferimenti temporali. In starts riporta fino a 4 secondi iniziali esatti delle righe pertinenti, o [] se assenti. Formato {"answer":"...","starts":[12,34]}.'
const timestamps = maxItems => ({ type: 'array', maxItems, items: { type: 'integer' } })
const selectionSchema = {
  type: 'object', additionalProperties: false, required: ['starts'], properties: { starts: timestamps(8) }
}
const answerSchema = {
  type: 'object', additionalProperties: false, required: ['answer', 'starts'],
  properties: { answer: { type: 'string' }, starts: timestamps(4) }
}

async function chat(video, body, complete, emit, signal) {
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
      const { starts } = await complete('Seleziona fino a 8 passaggi pertinenti alla domanda indicando i secondi iniziali esatti dei sottotitoli [secondi,testo]. Rispondi {"starts":[3,17]}.',
        { ...context, sottotitoli: group }, 300, { schema: selectionSchema, signal })
      if (!Array.isArray(starts)) throw badOutput()
      lines.push(...group.filter(([start]) => starts.includes(start) || Math.abs(start - body.time) < 30))
    }
  }
  const result = await complete(ask, { ...context, ...speakerContext(video), sottotitoli: lines }, 1300, { schema: answerSchema, onText: emit && answerUpdates(emit), signal })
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

// A topic can resume after an unrelated discussion. Partition the original
// track once, keeping the breaks explicit even when the ranges are adjacent.
async function checkTopic(video, ranges, check, candidates, generate, emit) {
  if (!candidates.length) return { checks: [] }
  // Reveal only the selected statements on demand. Search terms stay private.
  emit?.({
    type: 'claims',
    claims: candidates.map(({ start, claim }) => ({ start, claim })).sort((a, b) => a.start - b.start)
  })
  const rows = sections(video.cues).flat()
  const target = []
  const context = []
  let i = 0
  for (const row of rows) {
    while (i < ranges.length && row[0] >= ranges[i][1]) i++
    if (i < ranges.length && row[0] >= ranges[i][0]) target.push(row)
    else context.push(row)
  }
  const checks = await check(target, {
    intervalli: ranges, contesto: context, video: { published: video.published }, candidates
  }, generate)
  return { checks: checks.sort((a, b) => a.start - b.start) }
}

export function createReader(complete, check = verify, summarize) {
  const cache = new Map()
  let busy = 0
  return async (account, id, body, emit, signal) => {
    validate(body)
    if (!account) throw new AppError(401, 'Accedi di nuovo a YouTube.')
    if (busy >= 4) throw new AppError(429, 'Ci sono già più letture in corso. Riprova tra poco.')
    busy++
    const key = account.version + ':' + id
    try {
      for (const [k, item] of cache) if (item.until < Date.now()) cache.delete(k)
      let entry = cache.get(key)
      if (body.action === 'topic' && !entry?.summary) throw expiredGuide()
      if (!entry) {
        if (cache.size >= 16) cache.delete(cache.keys().next().value)
        entry = { until: Date.now() + 3600000, video: account.transcript(id) }
        cache.set(key, entry)
      }
      const automatic = body.action === 'summary' && body.automatic === true
      const video = await entry.video.catch(error => {
        if (entry === cache.get(key)) cache.delete(key)
        if (automatic && ['no_transcript', 'caption_fetch'].includes(error?.code)) return null
        if (error instanceof AppError) throw error
        throw new AppError(502, 'Non riesco a recuperare i sottotitoli da YouTube. Riprova.')
      })
      if (body.action === 'summary') {
        if (automatic) {
          if (signal?.aborted || video?.isMusic !== false || !video.cues?.length) return { skipped: true }
          emit?.({ type: 'ready' })
        }
        const { id, guide } = summarize ? { id: 'custom', guide: summarize } : createAI()
        if (entry.summary?.id !== id) {
          const plans = new Map()
          const events = []
          const listeners = new Set()
          const publish = emit && (event => {
            events.push(event)
            for (const listener of listeners) listener(event)
          })
          const result = makeSummary(video, guide, plans, publish).catch(error => {
            if (entry.summary?.result === result) delete entry.summary
            throw error
          }).finally(() => {
            events.length = 0
            listeners.clear()
          })
          entry.summary = { id, result, plans, events, listeners }
        }
        // Reopening the panel during generation joins the existing request.
        const { result, events, listeners } = entry.summary
        if (emit && !signal?.aborted) {
          events.forEach(emit)
          listeners.add(emit)
          signal?.addEventListener('abort', () => listeners.delete(emit), { once: true })
        }
        try { return await result } finally { listeners.delete(emit) }
      }
      if (body.action === 'chat') return await chat(video, body, complete ?? createAI().generate, emit, signal)
      if (body.action === 'topic') {
        const summary = entry.summary
        const engine = summarize ? { id: 'custom' } : createAI()
        if (summary?.id !== engine.id) throw expiredGuide()
        await summary.result
        const candidates = summary.plans.get(JSON.stringify(body.ranges))
        if (!candidates) throw expiredGuide()
        return await checkTopic(video, body.ranges, check, candidates, engine.generate, emit)
      }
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
