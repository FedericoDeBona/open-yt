import { blocked } from './news-feed.js'
import { modelSources } from './sources.js'

const str = { type: 'string' }
const int = { type: 'integer' }
const object = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties })
const schema = object({ clips: { type: 'array', items: object({
  model: str, novelty: str, start: int, end: int, demo: str, source: int, quote: str
}) } })
const task = [
  'Estrai da questa rassegna IA fino a sei novità concrete su nuovi modelli, versioni e funzioni appena rilasciate, in ordine di interesse. Una per modello.',
  'Salta intro, sponsor anche impliciti, autopromozioni, voci, opinioni, tutorial e riassunti. Rispetta le esclusioni.',
  'model è il nome esatto con versione. novelty è una frase italiana entro 125 caratteri su cosa ora si può fare, con un esempio concreto. Niente slogan, link o markdown.',
  'Cerca il punto in cui viene mostrato o ascoltato il risultato. start è un secondo esatto di cues [secondo, parlato]. In demo copia 4-10 parole consecutive del parlato lì che segnalano la prova. end è il primo secondo dopo il risultato, da 8 a 35 secondi dopo start. Fermati prima di sponsor e cambi di argomento.',
  'Senza prova dimostrativa usa solo un inizio esatto di chapters [secondo,titolo], demo vuoto e fine al capitolo successivo. Mai inventare secondi.',
  'In source indica l’id di una fonte che documenta la novità e in quote copia 6-12 parole consecutive esatte da text, in lingua originale. Senza riscontro usa -1 e stringa vuota e conserva solo demo documentate dal parlato.',
  'Formato {"clips":[{"model":"...","novelty":"...","start":120,"end":141,"demo":"...","source":0,"quote":"..."}]}'
].join(' ')

const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const norm = value => clean(value).toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
const promo = /\b(?:sponsor\w*|pubblicit\w*|promozione|promo code|discount code|codice sconto|subscribe|iscriviti|intro|introduzione|introduction|outro)\b/i
const demonstration = /\b(?:look|watch|listen|hear|see|show\w*|example\w*|demo\w*|here['’]s|here (?:is|are)|generat\w*|outputs?|results?|sounds?|prompt|ecco|guard\w*|sentite|ascolt\w*|ved\w*|mostr\w*|esempi\w*|prova|risultat\w*|gener\w*)\b/i

export function chapters(text, duration) {
  const result = []
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:(\d):)?(\d{1,2}):([0-5]\d)\s+[-–|]?\s*(.{2,110})$/)
    if (!m) continue
    const start = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
    if (start >= duration || start <= (result.at(-1)?.[0] ?? -1)) continue
    result.push([start, clean(m[4])])
  }
  return result
}

export function selectClips(rows, { duration, chapters, cues, sources, text }, prefs, rules) {
  const clips = []
  const ads = text.replace(/https?:\S+/g, '').split(/\n|[.!?]\s+/).filter(line => promo.test(line)).map(norm)
  for (const row of Array.isArray(rows) ? rows : []) {
    const model = clean(row?.model)
    const label = clean(row?.novelty)
    const key = norm(model)
    if (!key || !label || model.length > 70 || label.length > 210 || promo.test(model + ' ' + label) ||
        blocked({ title: model + ' ' + label }, prefs, rules) || clips.some(c => norm(c.model) === key)) continue
    const { start, end } = row
    if (!Number.isInteger(start) || start < 0 || start + 8 > duration) continue
    const chapter = chapters.findLast(([time]) => time <= start)
    const next = chapters.find(([time]) => time > start)?.[0] ?? duration
    if (chapter && (promo.test(chapter[1]) || ads.some(line => line.includes(norm(chapter[1]))))) continue
    const passage = cues.filter(([t]) => t >= start && t < Math.min(next, start + 12)).map(([, line]) => line).join(' ')
    const evidence = norm(row.demo)
    const demo = evidence.split(' ').length >= 4 && cues.some(([t]) => t === start) &&
      norm(passage).includes(evidence) && demonstration.test(passage)
    const source = Number.isInteger(row.source) && sources[row.source]
    const quote = clean(row.quote)
    const names = key.split(' ').filter(w => w.length >= 3)
    const matchesModel = line => names.some(word => norm(line).split(' ').includes(word))
    if (demo && !matchesModel([chapter?.[1], ...cues.filter(([t]) => t >= start - 60 && t < start + 12).map(([, line]) => line)].join(' '))) continue
    const supported = source && matchesModel(source.title + ' ' + source.text) && quote.split(' ').length >= 5 && quote.length <= 180 &&
      clean(source.text).toLowerCase().includes(quote.toLowerCase())
    // Without a demonstrative cue, only a named chapter backed by a
    // publisher document can be offered. Never shift a guessed time.
    if (!demo && (!supported || start !== chapter?.[0] ||
        (!norm(chapter[1]).includes(key) && !key.includes(norm(chapter[1]))))) continue
    const stop = demo && Number.isInteger(end) ? Math.min(next, end, start + 35) : Math.min(next, start + 35)
    if (stop - start < 8 || clips.some(c => c.start < stop && start < c.end) ||
        cues.some(([t, line]) => t >= start && t < stop && promo.test(line))) continue
    clips.push({ model, label, start, end: stop, demo,
      source: supported ? { url: source.url, title: source.title, quote } : undefined })
    if (clips.length === 6) break
  }
  return clips.sort((a, b) => Number(b.demo) - Number(a.demo))
}

export async function modelHighlights({ prefs, rules, search, describe, account, ai, previous, now, documents = modelSources }) {
  if (!search || !describe || !/\b(?:ia|ai|intelligenza artificiale)\b/i.test(prefs.interests) ||
      !/\b(?:modell[oi]|models?|demo|novità|rilasci)(?!\p{L})/iu.test(prefs.interests) ||
      blocked({ title: 'Modelli IA', category: 'AI e tech' }, prefs, rules)) return
  const channel = /\bAI Search\b/i.test(prefs.interests)
  const query = prefs.international ? (channel ? 'AI Search AI News' : 'AI news this week new models demos') : 'novità intelligenza artificiale settimana modelli'
  const videos = await search(query, prefs.international, true)
  const candidates = videos.filter(v => v.duration >= 180 && (v.author === 'AI Search' ||
    /\b(?:ai news|news ai|novità|models?|modelli|intelligenza artificiale|llm|gemini|claude|gpt|openai|deepseek)\b/i.test(v.title)) && !blocked(v, prefs, rules) &&
    !/\b(?:leaks?|leaked|rumou?rs?|tutorial|guida|corso|incoming)\b/i.test(v.title))
  if (channel) candidates.sort((a, b) => Number(b.author === 'AI Search') - Number(a.author === 'AI Search'))
  for (const video of candidates.slice(0, 2)) {
    const prior = previous.find(a => a.clips && a.videos[0]?.id === video.id)
    const reuse = prior && prefs.international && prior.firstSeen > now - 7 * 86400000 &&
      !blocked(prior, prefs, rules) && !prior.clips.some(c => blocked({ title: c.model + ' ' + c.label }, prefs, rules))
    if (reuse && prior.clips.some(c => c.demo)) return { ...prior, videos: [video] }
    const [{ text, links }, transcript] = await Promise.all([
      describe(video.id).catch(() => ({ text: '', links: [] })),
      account.transcript(video.id).catch(() => null)
    ])
    const sections = chapters(text, video.duration)
    // Keep the entire timeline for normal long-form recaps, not just
    // the beginning, midpoint and end used for general news.
    const cues = (transcript?.cues || []).slice(0, 3600).map(c => [c.start, clean(c.text).slice(0, 200)])
    if (!cues.length && reuse) return { ...prior, videos: [video] }
    if (!sections.length && !cues.length) continue
    const sources = prefs.international ? await documents(links) : []
    if (!cues.length && !sources.length) continue
    const input = { title: video.title, chapters: sections, description: text.replace(/https?:\/\/\S+/g, '').slice(0, 1500),
      cues, exclude: prefs.exclude, sources: sources.map(({ title, text }, id) => ({ id, title, text: text.slice(0, 1500) })) }
    const result = await ai.generate(task, input, 2500, { schema })
    const clips = selectClips(result?.clips, { ...input, duration: video.duration, text, sources }, prefs, rules)
    if (!clips.length) continue
    const refs = [...new Map(clips.filter(c => c.source).map(c => [c.source.url, c.source])).values()]
    const names = clips.slice(0, 2).map(c => c.model).join(clips.length > 2 ? ', ' : ' e ')
    return { id: video.id, videos: [video], title: clips.length > 2 ? names + ' e altre novità IA' : 'Novità IA · ' + names,
      summary: clips[0].label, category: 'AI e tech', topic: 'Modelli IA', firstSeen: prior?.firstSeen || now,
      importance: 83, interest: 100, clip: clips[0], clips, sources: refs }
  }
}
