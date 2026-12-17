import { createHash } from 'node:crypto'
import { blocked } from './news-feed.js'

const str = { type: 'string' }
const int = { type: 'integer' }
const array = items => ({ type: 'array', items })
const object = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties })
const schema = object({ entries: array(object({ list: int, name: str, label: str, items: array(int) })) })
const task = [
  'Organizza solo gli argomenti richiesti in lists. Per ciascuna lista seleziona fino a 6 novità diverse. Se mancano novità pertinenti salta la lista. Non inventare titoli, date o informazioni. Rispetta interessi ed esclusioni.',
  'Per film, serie TV, cortometraggi e videogiochi solo nuovi titoli, confermati da annunci, trailer ufficiali e date di uscita. Riunisci tutti i formati audiovisivi richiesti nella stessa lista, dando spazio a ciascun formato disponibile. Indica se è un film, una serie o un corto in label. Verifica il mezzo, decidi in base al tipo di opera e non all’evento né al canale che la presenta. Anche un evento di giochi può annunciare una serie TV. Ignora fan trailer, concept, riassunti di episodi, DLC, guide, recensioni, anticipazioni non confermate, classifiche e raccolte di trailer.',
  'Se esiste una lista con highlights, includi tutte le uscite di modelli e tecnologie dello stesso tema in candidates, anche quelle già presenti in highlights per collegare le altre fonti. Lascia separati gli articoli di geopolitica, cronaca, finanza e altri argomenti.',
  'Ogni entry contiene list (id numerico della raccolta), name (titolo originale dell’opera o nome e versione), label (una breve frase in italiano sul solo annuncio, massimo 100 caratteri, includi le date documentate, ometti canali ed editori), items (indici numerici delle sole righe che documentano quel titolo preciso, incluse fonti e video, preferisci articoli e trailer originali). Accorpa i duplicati anche in lingue diverse.',
  'Formato {"entries":[{"list":0,"name":"...","label":"...","items":[1,2]}]}'
].join(' ')
const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const norm = value => clean(value).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\d]+/gu, ' ').trim()
const unique = (values, field) => [...new Map(values.map(v => [v[field], v])).values()]

// A release card is assembled from existing reports and fresh public
// trailers. Links and player targets are resolved locally from known rows.
export async function collectLists({ lists, plan, roundup, articles, prefs, rules, search, ai, now }) {
  const targets = lists.map(({ title }) => ({ title }))
  if (plan) targets.unshift({ title: plan.topic, highlights: roundup?.clips.map(c => c.model) || [] })
  if (!targets.length) return articles
  const hits = await Promise.all(lists.flatMap(l => l.queries).map(q => search(...q, true).catch(() => [])))
  const reports = articles.filter(a => !a.clips && !a.local && (a.category !== 'Mondo' || a.collection) && !blocked(a, prefs, rules))
  const candidates = reports.concat(unique(hits.flat(), 'id').filter(v => !blocked(v, prefs, rules))
    .map(({ snippet, ...video }) => ({ title: video.title, summary: snippet, videos: [video], sources: [] })))
  if (!candidates.length) return articles
  const candidatesText = candidates.map(({ title, summary, videos }, id) => ({
    id, title, summary: summary?.slice(0, 200), channel: videos[0]?.author
  }))
  const result = await ai.generate(task, { lists: targets.map((t, id) => ({ id, ...t })),
    interests: prefs.interests, exclude: prefs.exclude, candidates: candidatesText }, 3400, { schema }).catch(() => null)
  // Prefer releases already documented by an article. Keep its references
  // even when the trailer shortlist contains only other titles.
  const entries = reports.flatMap((report, index) => {
    const list = targets.findIndex(t => t.title === report.collection)
    return list < 0 ? [] : [{ list, name: report.release, label: report.title, items: [index] }]
  })
  if (Array.isArray(result?.entries)) entries.push(...result.entries)
  const used = new Set(), cards = []
  for (const [id, target] of targets.entries()) {
    const base = target.highlights ? roundup : null
    const clips = (base?.clips || []).map(c => ({ ...c }))
    const videos = [...(base?.videos || [])], sources = [...(base?.sources || [])]
    for (const entry of entries) {
      if (entry?.list !== id || !Array.isArray(entry.items)) continue
      const model = clean(entry.name), label = clean(entry.label)
      if (!target.highlights && /\b(?:riassunto|recap|spoiler|dlc)\b/i.test(model + ' ' + label)) continue
      if (!model || !label || model.length > 110 || label.length > 185 || blocked({ title: model, summary: label }, prefs, rules)) continue
      const words = norm(model).split(' ').filter(w => w.length > 2 || /\d/.test(w))
      const matches = report => {
        const tokens = new Set(norm(report.title + ' ' + (report.summary || '')).split(' '))
        return words.length && words.filter(w => tokens.has(w)).length >= Math.ceil(words.length * .6)
      }
      const rows = entry.items.flatMap(i => Number.isInteger(i) && candidates[i] ? [candidates[i]] : [])
        .filter(row => !used.has(row) && matches(row) && (!target.highlights || reports.includes(row)))
      if (!rows.length || rows.some(r => /\b(?:riassunto episodi|episode recap|fan made|concept trailer)\b/i.test(r.title + ' ' + (r.summary || '')))) continue
      const media = unique(rows.flatMap(r => r.videos), 'id')
      const refs = unique(rows.flatMap(r => r.sources), 'url')
      if (!media.length && !refs.length) continue
      const same = clips.find(c => norm(c.model) === norm(model))
      if (!same && clips.length >= (base ? 10 : 6) && !rows.some(r => r.collection)) continue
      for (const row of rows) used.add(row)
      videos.push(...media)
      sources.push(...refs)
      if (same) {
        same.videoIds = [...new Set([...(same.videoIds || []), ...media.map(v => v.id)])]
        same.source ||= refs[0]
        same.videoId ||= media[0]?.id
      } else {
        clips.push({ model, label, videoId: media[0]?.id, videoIds: media.map(v => v.id), source: refs[0] })
      }
    }
    // Keep reports that name an existing release attached to that item,
    // even if the editor only returned new titles.
    for (const clip of clips) {
      const name = norm(clip.model)
      if (name.length < 5) continue
      for (const report of reports) {
        if (used.has(report) || !(' ' + norm(report.title) + ' ').includes(' ' + name + ' ')) continue
        videos.push(...report.videos)
        sources.push(...report.sources)
        clip.videoIds = [...new Set([...(clip.videoIds || []), ...report.videos.map(v => v.id)])]
        clip.source ||= report.sources[0]
        clip.videoId ||= report.videos[0]?.id
        used.add(report)
      }
    }
    if (!clips.length) continue
    const key = JSON.stringify([target.title, ...clips.map(c => norm(c.model)).sort()])
    cards.push({
      id: 'web-' + createHash('sha256').update(key).digest('hex').slice(0, 20),
      firstSeen: now, category: target.highlights ? plan.category : 'Cultura', topic: target.title,
      title: target.title, interest: 100, importance: 78, listing: !target.highlights, ...base,
      summary: clips.map(c => c.model).join(', '), clips, videos: unique(videos, 'id'), sources: unique(sources, 'url')
    })
  }
  return [...cards, ...articles.filter(a => !used.has(a) && a !== roundup)]
}

// A showcase can announce both adaptations and games. Use explicit medium
// descriptions to repair mismatches, including in an already saved edition.
export function reconcileLists(articles) {
  const games = articles.find(a => a.listing && /\b(?:videogiochi|giochi|gaming|games)\b/i.test(a.topic))
  const screen = articles.find(a => a.listing && /\b(?:cinema|film|serie tv|corti|cortometraggi)\b/i.test(a.topic))
  if (!games || !screen || games === screen) return articles
  const screenOnly = /\b(?:serie (?:tv|televisiva|animata|antologica)|cortometraggio|miniserie|film (?:di|in|al|diretto)|al cinema)\b/i
  const gameOnly = /\b(?:nuovo (?:video)?gioco|videogioco (?:in|di)|gameplay)\b/i
  const groups = new Map([[games, []], [screen, []]])
  for (const card of [games, screen]) {
    for (const entry of card.clips) {
      const target = screenOnly.test(entry.label) ? screen : gameOnly.test(entry.label) ? games : card
      const group = groups.get(target)
      if (!group.some(c => norm(c.model) === norm(entry.model))) group.push(entry)
    }
  }
  const media = [...games.videos, ...screen.videos]
  return articles.flatMap(card => {
    if (!groups.has(card)) return [card]
    const clips = groups.get(card).flatMap(entry => {
      const videos = media.filter(v => entry.videoIds?.includes(v.id) || v.id === entry.videoId)
        .filter(v => !/\b(?:my thoughts|reaction|recensione|analisi del trailer|trailer breakdown)\b/i.test(v.title))
      if (!videos.length && !entry.source) return []
      return [{ ...entry, videoIds: videos.map(v => v.id), videoId: videos[0]?.id }]
    })
    if (!clips.length) return []
    const ids = new Set(clips.flatMap(c => c.videoIds))
    const sources = [...card.sources, ...clips.flatMap(c => c.source || [])]
      .filter(s => !card.clips.some(c => c.source?.url === s.url) || clips.some(c => c.source?.url === s.url))
    return [{ ...card, clips, summary: clips.map(c => c.model).join(', '),
      videos: unique(media.filter(v => ids.has(v.id)), 'id'), sources: unique(sources, 'url') }]
  })
}
