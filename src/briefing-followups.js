import { createAI } from './ai.js'
import { notesFor } from './briefing-analysis.js'
import { compressedMemory } from './compressed-memory.js'

const lifetime = 48 * 3600_000
const maxAge = 7 * 86400_000
const criteria = [
  'Confronta separatamente le coppie di appunti. Devono riguardare ESATTAMENTE lo stesso episodio. Le date indicano la pubblicazione, non provano la sequenza dei fatti.',
  'Sviluppo: dopo aggiunge una decisione, una reazione esplicita, un bilancio aggiornato o un cambiamento concreto successivo a prima. Non basta un dettaglio, una previsione o una conferma.',
  'In particolare due bilanci cumulativi diversi dello stesso episodio con orari espliciti in progressione sono uno sviluppo. Una data di pubblicazione successiva da sola non basta. Se le ore o i conteggi sono ambigui scarta la coppia.',
  'Discordanza: affermazioni fattuali esplicitamente incompatibili su uno stesso punto, allo stesso momento e con uguale definizione, perimetro e unità. Escludi bilanci progressivi, arrotondamenti, stime, smentite già risolte e dati senza riferimenti sufficienti.',
  'Interpretazioni: valutazioni, proposte o analisi esplicite in contrasto sul medesimo punto. Non basta una differenza di enfasi, tono, dettagli o omissioni. Rispetta le attribuzioni a intervistati e terzi.',
  'Una classe per OGNI coppia, anche se irrilevante. Scarta casi dubbi, fatti separati con protagonisti comuni, ripetizioni e riassunti storici. Non usare conoscenze esterne.',
  'Per ogni id indica prima il punto preciso di cambiamento o contrasto (massimo 10 parole), quindi classifica: sviluppo, discordanza, interpretazioni oppure scarta.',
  'Rispondi con {"pairs":[{"id":0,"motivo":"...","tipo":"..."}]}. Mantieni gli id ricevuti.'
].join(' ')
const prompt = 'Sei caporedattore di una rassegna quotidiana. ' + criteria
const review = 'Verifica ogni coppia in modo indipendente. Valuta anche spiegazioni alternative prima di classificare. ' + criteria

const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function candidatesFor(rows) {
  const texts = rows.map(n => normalize(n.text))
  const words = texts.map((text, i) => {
    const names = rows[i].text.match(/\b[A-Z][a-z]{3}\b|\b[A-Z]{2,4}\b/g) || []
    return new Set([...text.split(' ').filter(w => w.length >= 5), ...names.map(normalize)])
  })
  const candidates = []
  const seen = new Set()
  const reported = new Set()
  for (const [j, b] of rows.entries()) {
    const repeated = reported.has(texts[j])
    reported.add(texts[j])
    for (let i = 0; i < j; i++) {
      const a = rows[i]
      if (!(a.fresh || b.fresh) || texts[i] === texts[j]) continue
      const distinct = a.channelId && b.channelId && a.channelId !== b.channelId
      if (repeated && !distinct) continue
      if (a.published > b.published || (a.published === b.published && !distinct)) continue
      const common = [...words[i]].filter(w => words[j].has(w))
      if (a.article !== b.article && common.length < 2 && !common.some(w => w.length >= 7)) continue
      const key = JSON.stringify([texts[i], texts[j], !!distinct])
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ a, b, distinct, repeated, score: common.length + (a.article === b.article ? 2 : 0) + (distinct ? 1 : 0) })
    }
  }
  return candidates.sort((x, y) => y.score - x.score || y.b.published - x.b.published).slice(0, 64)
}

// A reviewer sees the passages but neither the outlet names nor the first
// decision. Reject contradictory categories and never publish generated prose.
function decisions(result, pairs) {
  if (!Array.isArray(result?.pairs)) throw new Error('Invalid comparison')
  const labels = new Map()
  for (const { id } of pairs) {
    const matches = result.pairs.filter(p => p?.id === id)
    if (matches.length === 1) labels.set(id, matches[0].tipo)
  }
  return labels
}

export async function compareDevelopments(rows, generate = createAI().generate) {
  const candidates = candidatesFor(rows)
  const pairs = candidates.map(({ a, b }, id) => ({
    id, prima: a.text, dopo: b.text, pubblicazioni: [a, b].map(n => new Date(n.published).toISOString())
  }))
  const links = []
  for (let i = 0; i < pairs.length; i += 32) {
    const batch = pairs.slice(i, i + 32)
    const result = decisions(await generate(prompt, { pairs: batch }, 1800), batch)
    const proposed = batch.filter(({ id }) => {
      const kind = result.get(id)
      const { a, b, distinct, repeated } = candidates[id]
      if (kind === 'sviluppo') return !repeated && a.published < b.published
      return distinct && (kind === 'discordanza' || kind === 'interpretazioni')
    })
    if (!proposed.length) continue
    const checked = decisions(await generate(review, { pairs: proposed }, 1800), proposed)
    for (const { id } of proposed) {
      const kind = result.get(id)
      if (checked.get(id) !== kind) continue
      const { a, b } = candidates[id]
      const link = { before: a.key, after: b.key }
      if (kind !== 'sviluppo') link.kind = kind === 'discordanza' ? 'conflicts' : 'opinions'
      links.push(link)
    }
  }
  return links
}

// Both comparisons and timelines are always resolved against the current
// passages. A changed sentence at the same timestamp invalidates its links.
function validLinks(notes, links) {
  const index = new Map(notes.map(n => [n.key, n]))
  return links.filter(({ before, after, kind }) => {
    const a = index.get(before), b = index.get(after)
    if (!a || !b || normalize(a.text) === normalize(b.text)) return false
    if (!kind) return a.published < b.published
    return ['conflicts', 'opinions'].includes(kind) && a.channelId && b.channelId && a.channelId !== b.channelId
  })
}

// Only dated developments carry the deadline backwards through their chain.
// Refreshing the page, a repeated account or a disagreement cannot extend it.
function deadlines(notes, links) {
  const until = new Map(notes.map(n => [n.key, n.published + lifetime]))
  const parents = new Map()
  for (const { before, after, kind } of links) {
    if (kind) continue
    if (!parents.has(after)) parents.set(after, [])
    parents.get(after).push(before)
  }
  for (const n of [...notes].reverse()) {
    const end = Math.min(until.get(n.key), n.published + maxAge)
    until.set(n.key, end)
    for (const parent of parents.get(n.key) || []) until.set(parent, Math.max(until.get(parent), end))
  }
  return until
}

export function followUpCache(now, compare) {
  const cache = compressedMemory(now)
  let expiry = Infinity
  function store(notes, links) {
    const until = deadlines(notes, links)
    expiry = Math.min(...until.values())
    if (!notes.length) return cache.delete('recent')
    cache.set('recent', { notes, links }, Math.max(...until.values()))
  }

  function prune(videos) {
    if (!videos && now() < expiry) return false
    const previous = cache.get('recent')
    const ids = videos && new Set(videos.map(v => v.id))
    const available = (previous?.notes || []).filter(n => !ids || ids.has(n.videoId))
    const links = validLinks(available, previous?.links || [])
    const until = deadlines(available, links)
    const notes = available.filter(n => until.get(n.key) > now())
    const remaining = validLinks(notes, links)
    store(notes, remaining)
    return !previous || remaining.length !== previous.links.length
  }

  // Reserve a small part of the existing archive for active timelines when
  // a high-volume channel would otherwise evict their source recordings.
  function activeSources() {
    const data = cache.get('recent')
    if (!data) return { videos: new Set(), keys: new Set() }
    const active = new Set(data.links.flatMap(l => l.kind ? [] : [l.before, l.after]))
    const videos = new Set(data.notes.filter(n => active.has(n.key)).reverse().map(n => n.videoId))
    return { videos: new Set([...videos].slice(0, 12)), keys: active }
  }

  async function update(videos, groups, current) {
    const previous = cache.get('recent') || { notes: [], links: [] }
    const old = new Map(previous.notes.map(n => [n.key, n]))
    const until = deadlines(previous.notes, previous.links)
    const keys = new Map(groups.flatMap((g, i) => g.keys.map(k => [k, i])))
    const time = now()
    const retained = new Set()
    const eligible = []
    for (const { key, text, video, check } of notesFor(videos)) {
      if (!keys.has(key) || check?.verdict === 'false' || video.published > time) continue
      const prior = old.get(key)
      const same = prior?.text === text && prior.published === video.published && prior.channelId === video.channelId
      if (video.published + lifetime <= time && !(same && until.get(key) > time)) continue
      if (same) retained.add(key)
      eligible.push({ key, text, published: video.published, videoId: video.id, channelId: video.channelId })
    }
    const active = new Set(previous.links.flatMap(l => l.kind ? [] : [l.before, l.after]))
    const sorted = eligible.sort((a, b) => a.published - b.published)
    const notes = sorted.slice(0, -120).filter(n => active.has(n.key)).slice(-40).concat(sorted.slice(-120))
    if (notes.length === old.size && notes.every(n => retained.has(n.key))) return false
    const links = previous.links.filter(l => retained.has(l.before) && retained.has(l.after))
    if (notes.length > 1 && notes.some(n => !retained.has(n.key))) {
      const rows = notes.map(n => ({ ...n, fresh: !retained.has(n.key), article: keys.get(n.key) }))
      links.push(...await compare(rows))
    }
    if (!current()) return false
    const valid = validLinks(notes, links)
    store(notes, valid)
    prune()
    return !!(valid.length || previous.links.length)
  }

  function apply(owners) {
    const data = cache.get('recent')
    if (!data?.links.length) return
    const notes = new Map(data.notes.map(n => [n.key, n]))
    const history = new Map()
    const step = key => {
      const { text, published } = notes.get(key)
      return { key, text, published }
    }
    for (const { before, after, kind } of data.links) {
      const a = notes.get(before), b = notes.get(after)
      if (owners.get(before)?.text !== a.text || owners.get(after)?.text !== b.text) continue
      if (kind) {
        const pair = { kind, sides: [step(before), step(after)] }
        for (const story of new Set([owners.get(before).story, owners.get(after).story])) {
          story.comparisons ??= []
          story.comparisons.push(pair)
        }
      } else if (!history.has(after) || notes.get(history.get(after)).published < a.published) {
        history.set(after, before)
      }
    }
    const superseded = new Set(history.values())
    for (const key of history.keys()) {
      if (superseded.has(key)) continue
      const story = owners.get(key).story
      if (story.timeline?.[0].published >= notes.get(key).published) continue
      story.timeline = []
      for (let id = key; id; id = history.get(id)) story.timeline.push(step(id))
    }
  }

  return { update, apply, prune, activeSources }
}
