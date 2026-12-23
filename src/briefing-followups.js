import { createAI } from './ai.js'
import { notesFor } from './briefing-analysis.js'
import { compressedMemory } from './compressed-memory.js'

const lifetime = 48 * 3600_000
const prompt = [
  'Ogni coppia di appunti ha un id. Prima è il resoconto di una fonte precedente, dopo quello di una pubblicazione successiva. Le date di pubblicazione non provano la sequenza dei fatti.',
  'Seleziona le coppie dove dopo aggiunge uno sviluppo concreto dello STESSO preciso episodio. Esempi: bilancio aggiornato dopo un ritrovamento, decisione dopo proposta, nuova reazione esplicita a un accordo. Leggi ogni coppia separatamente.',
  'Escludi ripetizioni, contesto, riepiloghi storici, previsioni, cifre discordanti senza spiegazione, temi o protagonisti comuni senza un fatto nuovo.',
  'Restituisci solo gli id delle coppie selezionate nel formato {"selected":[0,3]} oppure {"selected":[]}.'
].join(' ')

const review = [
  'Esamina separatamente ogni proposta di aggiornamento giornalistico. Approva solo se i testi si riferiscono allo stesso episodio e il dopo introduce un preciso sviluppo, una nuova decisione, una reazione esplicita o un bilancio aggiornato.',
  'Rifiuta una semplice conferma, una diversa formulazione, due versioni discordanti, semplici dettagli o contesto, commenti su possibili conseguenze già implicite, la sola affinità tematica e i casi dubbi. Non dedurre la sequenza dei fatti solo dall’ordine di pubblicazione.',
  'Rispondi con gli id delle coppie approvate nel formato {"approved":[0,1]} oppure {"approved":[]}.'
].join(' ')

const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// A new report may join an existing article or get a headline of its own.
function candidatesFor(rows) {
  const texts = rows.map(n => normalize(n.text))
  const words = texts.map(text => new Set(text.split(' ').filter(w => w.length >= 5)))
  const seen = new Set()
  const candidates = []
  for (const [j, b] of rows.entries()) {
    if (seen.has(texts[j])) continue
    seen.add(texts[j])
    for (let i = 0; i < j; i++) {
      const a = rows[i]
      if (!(a.fresh || b.fresh) || a.published >= b.published) continue
      const common = [...words[i]].filter(w => words[j].has(w))
      if (a.article !== b.article && common.length < 2 && !common.some(w => w.length >= 7)) continue
      candidates.push({ a, b, score: common.length + (a.article === b.article ? 2 : 0) })
    }
  }
  return candidates.sort((x, y) => y.score - x.score || y.b.published - x.b.published).slice(0, 64)
}

export async function compareDevelopments(rows, generate = createAI().generate) {
  const candidates = candidatesFor(rows)
  const pairs = candidates.map(({ a, b }, id) => ({ id, prima: a.text, dopo: b.text }))
  const proposed = []
  for (let i = 0; i < pairs.length; i += 32) {
    const batch = pairs.slice(i, i + 32)
    const { selected } = await generate(prompt, { pairs: batch }, 600)
    if (!Array.isArray(selected)) throw new Error('Invalid developments')
    proposed.push(...batch.filter(p => selected.includes(p.id)))
  }
  if (!proposed.length) return []
  const { approved } = await generate(review, { pairs: proposed }, 500)
  if (!Array.isArray(approved)) throw new Error('Invalid development review')
  // Only indexes may come from the model. The timeline always quotes existing notes.
  return proposed.filter(p => approved.includes(p.id)).map(({ id }) => ({
    before: candidates[id].a.key, after: candidates[id].b.key
  }))
}

export function followUpCache(now, compare) {
  const cache = compressedMemory(now)
  let expiry = Infinity
  function store(notes, links) {
    expiry = Math.min(...notes.map(n => n.published + lifetime))
    if (!notes.length) return cache.delete('recent')
    cache.set('recent', { notes, links }, Math.max(...notes.map(n => n.published)) + lifetime)
  }

  function prune(videos) {
    if (!videos && now() < expiry) return false
    const previous = cache.get('recent')
    const ids = videos && new Set(videos.map(v => v.id))
    const notes = (previous?.notes || []).filter(n => n.published + lifetime > now() && (!ids || ids.has(n.key.split('.')[0])))
    const keys = new Set(notes.map(n => n.key))
    const links = (previous?.links || []).filter(l => keys.has(l.before) && keys.has(l.after))
    store(notes, links)
    return !previous || links.length !== previous.links.length
  }

  async function update(videos, groups, current) {
    const previous = cache.get('recent') || { notes: [], links: [] }
    const old = new Map(previous.notes.map(n => [n.key, n]))
    const keys = new Map(groups.flatMap((g, i) => g.keys.map(k => [k, i])))
    const time = now()
    const notes = notesFor(videos).filter(({ key, check, video }) => keys.has(key) && check?.verdict !== 'false' &&
      video.published <= time && video.published + lifetime > time)
      .map(({ key, text, video }) => ({ key, text, published: video.published }))
      .sort((a, b) => a.published - b.published).slice(-120)
    const retained = new Set(notes.filter(n => old.get(n.key)?.text === n.text &&
      old.get(n.key).published === n.published).map(n => n.key))
    if (notes.length === retained.size && old.size === retained.size) return false
    const links = previous.links.filter(l => retained.has(l.before) && retained.has(l.after))
    if (notes.length > retained.size && notes[0].published < notes.at(-1).published) {
      const rows = notes.map(n => ({ ...n, fresh: !retained.has(n.key), article: keys.get(n.key) }))
      links.push(...await compare(rows))
    }
    if (!current()) return false
    store(notes, links)
    prune()
    return !!(links.length || previous.links.length)
  }

  // Resolve both ends against the visible edition so an exclusion, removal
  // or replacement of a passage also removes it from the timeline.
  function apply(owners) {
    const data = cache.get('recent')
    if (!data?.links.length) return
    const notes = new Map(data.notes.map(n => [n.key, n]))
    const history = new Map()
    for (const { before, after } of data.links) {
      const a = notes.get(before), b = notes.get(after)
      if (!a || !b || a.published >= b.published || owners.get(before)?.text !== a.text || owners.get(after)?.text !== b.text) continue
      if (!history.has(after) || notes.get(history.get(after)).published < a.published) history.set(after, before)
    }
    const superseded = new Set(history.values())
    for (const key of history.keys()) {
      if (superseded.has(key)) continue
      const story = owners.get(key).story
      if (story.timeline?.[0].published >= notes.get(key).published) continue
      story.timeline = []
      for (let id = key; id; id = history.get(id)) {
        const { text, published } = notes.get(id)
        story.timeline.push({ key: id, text, published })
      }
    }
  }

  return { update, apply, prune }
}
