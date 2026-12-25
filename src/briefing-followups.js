import { createHash } from 'node:crypto'
import { createAI } from './ai.js'
import { modelNumber, notesFor } from './briefing-analysis.js'
import { compressedMemory } from './compressed-memory.js'
import { agencyLookup, citedSource } from './briefing-origins.js'
import { timelineInput } from './briefing-timeline.js'
import { lifetime } from './briefing-memory.js'
import { routeFeatures } from './briefing-feature-updates.js'

const criteria = [
  'Confronta separatamente le coppie di appunti. Devono riguardare ESATTAMENTE lo stesso episodio. Le date indicano la pubblicazione, non provano la sequenza dei fatti.',
  'Sviluppo: dopo aggiunge una decisione, una reazione esplicita, un bilancio aggiornato o un cambiamento concreto successivo a prima. Non basta un dettaglio, una previsione o una conferma.',
  'In particolare due bilanci cumulativi diversi dello stesso episodio con orari espliciti in progressione sono uno sviluppo. Una data di pubblicazione successiva da sola non basta. Se le ore o i conteggi sono ambigui scarta la coppia.',
  'Discordanza: affermazioni fattuali esplicitamente incompatibili su uno stesso punto, allo stesso momento e con uguale definizione, perimetro e unità. Escludi bilanci progressivi, arrotondamenti, stime, smentite già risolte e dati senza riferimenti sufficienti.',
  'Interpretazioni: valutazioni, proposte o analisi esplicite in contrasto sul medesimo punto. Non basta una differenza di enfasi, tono, dettagli o omissioni. Rispetta le attribuzioni a intervistati e terzi.',
  'Una classe per OGNI coppia, anche se irrilevante. Scarta casi dubbi, fatti separati con protagonisti comuni, ripetizioni e riassunti storici. Non usare conoscenze esterne.',
  'Per ogni id indica prima il punto preciso di cambiamento o contrasto (massimo 10 parole), quindi classifica: sviluppo, discordanza, interpretazioni oppure scarta.',
  'Per uno sviluppo indica anche cambiamento copiando da dopo le esatte parole che provano un nuovo stato del medesimo fatto. Niente richiami storici o semplice contesto. Due prodotti diversi o due dichiarazioni simili non sono sviluppi.',
  'Per discordanza o interpretazioni copia in provaPrima e provaDopo le esatte parole dei rispettivi testi che esprimono le due posizioni incompatibili sul medesimo punto. Includi il soggetto e la negazione se presente. Se entrambi riportano la stessa dichiarazione scarta. Ometti le prove non pertinenti al tipo scelto.',
  'Rispondi con {"pairs":[{"id":0,"motivo":"...","tipo":"...","cambiamento":"...","provaPrima":"...","provaDopo":"..."}]}. Mantieni gli id ricevuti.'
].join(' ')
const prompt = 'Sei caporedattore di una rassegna quotidiana. ' + criteria
const review = 'Verifica ogni coppia in modo indipendente. Valuta anche spiegazioni alternative prima di classificare. ' + criteria

const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function sharedSource(a, b) {
  const name = n => n.citedSource || n.agency?.toLowerCase()
  return !!name(a) && name(a) === name(b)
}

function candidatesFor(rows) {
  const texts = rows.map(n => normalize(n.text))
  const words = texts.map((text, i) => {
    const names = rows[i].text.match(/\b[A-Z][a-z]{3}\b|\b[A-Z]{2,4}\b/g) || []
    return new Set([...text.split(' ').filter(w => w.length >= 5), ...names.map(normalize)])
  })
  const candidates = []
  const seen = new Set()
  const reported = new Set()
  const byEvent = new Map()
  for (const [j, b] of rows.entries()) {
    const event = b.eventId
    const keyText = JSON.stringify([event, texts[j]])
    const repeated = reported.has(keyText)
    reported.add(keyText)
    if (!byEvent.has(event)) byEvent.set(event, [])
    const prior = byEvent.get(event)
    prior.push(j)
    for (const i of prior) {
      const a = rows[i]
      if (a.videoId && a.videoId === b.videoId) continue
      if (a.agency && a.agency === b.agency) continue
      if (!(a.fresh || b.fresh) || texts[i] === texts[j]) continue
      const distinct = a.channelId && b.channelId && a.channelId !== b.channelId && !sharedSource(a, b)
      if (repeated && !distinct) continue
      if (a.published > b.published || (a.published === b.published && !distinct)) continue
      const common = [...words[i]].filter(w => words[j].has(w))
      if (a.article !== b.article && common.length < 2 && !common.some(w => w.length >= 7)) continue
      const key = JSON.stringify([event, texts[i], texts[j], !!distinct])
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ a, b, distinct, repeated, score: common.length + (a.article === b.article ? 2 : 0) + (distinct ? 1 : 0) })
    }
  }
  return candidates.sort((x, y) => y.score - x.score || y.b.published - x.b.published)
}

// A reviewer sees the passages but neither the outlet names nor the first
// decision. Reject contradictory categories and never publish generated prose.
function decisions(result, pairs, candidates) {
  if (!Array.isArray(result?.pairs)) throw new Error('Invalid comparison')
  const labels = new Map()
  for (const { id } of pairs) {
    const matches = result.pairs.filter(p => modelNumber(p?.id) === id)
    if (matches.length !== 1) continue
    const { tipo, cambiamento, provaPrima, provaDopo } = matches[0]
    const { a, b } = candidates[id]
    if (tipo === 'sviluppo' && b.eventId) {
      if (typeof cambiamento !== 'string') continue
      const proof = normalize(cambiamento)
      if (!proof || !normalize(b.text).includes(proof) || normalize(a.text).includes(proof)) continue
    }
    if (tipo === 'discordanza' || tipo === 'interpretazioni') {
      if (![provaPrima, provaDopo].every(p => typeof p === 'string' && normalize(p))) continue
      if (!a.text.includes(provaPrima) || !b.text.includes(provaDopo) || normalize(provaPrima) === normalize(provaDopo)) continue
    }
    labels.set(id, tipo)
  }
  return labels
}

export async function compareDevelopments(rows, generate = createAI().generate, checkpoint) {
  const candidates = candidatesFor(rows)
  const pairs = candidates.map(({ a, b }, id) => ({
    id, prima: a.text, dopo: b.text, pubblicazioni: [a, b].map(n => new Date(n.published).toISOString())
  }))
  async function classify(task, batch) {
    if (!checkpoint) return decisions(await generate(task, { pairs: batch }, 3600), batch, candidates)
    const result = new Map()
    const keys = new Map()
    for (const { id, prima, dopo, pubblicazioni } of batch) {
      const key = createHash('sha256').update(JSON.stringify([task, prima, dopo, pubblicazioni])).digest('hex')
      keys.set(id, key)
      if (checkpoint.checked[key]) result.set(id, checkpoint.checked[key])
    }
    const pending = batch.filter(p => !result.has(p.id))
    if (pending.length) {
      const labels = decisions(await generate(task, { pairs: pending }, 3600), pending, candidates)
      for (const { id } of pending) {
        const label = labels.get(id) || 'scarta'
        checkpoint.checked[keys.get(id)] = label
        result.set(id, label)
      }
      checkpoint.save()
    }
    return result
  }
  const links = []
  for (let i = 0; i < pairs.length; i += 32) {
    const batch = pairs.slice(i, i + 32)
    const result = await classify(prompt, batch)
    const proposed = batch.filter(({ id }) => {
      const kind = result.get(id)
      const { a, b, distinct, repeated } = candidates[id]
      if (kind === 'sviluppo') return !repeated && a.published < b.published
      return !a.feature && !b.feature && distinct && (kind === 'discordanza' || kind === 'interpretazioni')
    })
    if (!proposed.length) continue
    const checked = await classify(review, proposed)
    for (const { id } of proposed) {
      const kind = result.get(id)
      if (checked.get(id) !== kind) continue
      const { a, b } = candidates[id]
      const link = { before: a.key, after: b.key }
      if (kind !== 'sviluppo') link.kind = kind === 'discordanza' ? 'conflicts' : 'opinions'
      links.push(link)
    }
  }
  // Many pairs may prove the same step. Keep one transition per update
  // and prefer the most recent predecessor over cumulative retellings.
  const steps = new Map()
  const byKey = new Map(rows.map(n => [n.key, n]))
  for (const link of links) {
    const b = byKey.get(link.after)
    if (link.kind || !b.eventId) continue
    const key = JSON.stringify([b.eventId, b.videoId])
    const old = steps.get(key)
    if (!old || byKey.get(old.before).published < byKey.get(link.before).published) steps.set(key, link)
  }
  return links.filter(l => l.kind || !byKey.get(l.after).eventId).concat([...steps.values()])
}

// Both comparisons and timelines are always resolved against the current
// passages. A changed sentence at the same timestamp invalidates its links.
function validLinks(notes, links) {
  const index = new Map(notes.map(n => [n.key, n]))
  return links.filter(({ before, after, kind }) => {
    const a = index.get(before), b = index.get(after)
    if (!a || !b || normalize(a.text) === normalize(b.text)) return false
    if (a.agency && a.agency === b.agency) return false
    if ((a.feature || b.feature) && (kind || a.eventId !== b.eventId || a.videoId === b.videoId ||
        a.eventId === a.feature || b.eventId === b.feature)) return false
    // A one-off backfill can supply background, never a new change at
    // the time it was downloaded.
    if (!kind) return a.published < b.published && !(b.recoveredAt >= b.published + lifetime)
    return ['conflicts', 'opinions'].includes(kind) && a.channelId && b.channelId && a.channelId !== b.channelId && !sharedSource(a, b)
  })
}

// A significant development renews the entire event, including previous
// branches of its timeline. A repeat or a disagreement never moves the clock.
function deadlines(notes, links) {
  const events = new Map(notes.map(n => [n.key, n.eventId ?? n.key]))
  const published = new Map(notes.map(n => [n.key, n.published]))
  const until = new Map(notes.map(n => [n.key, (n.recoveredAt ?? n.published) + lifetime]))
  const developments = new Map()
  for (const { before, after, kind, pending } of links) {
    if (kind || pending) continue
    for (const key of [before, after]) {
      const event = events.get(key)
      developments.set(event, Math.max(developments.get(event) || 0, published.get(after) + lifetime))
    }
  }
  for (const note of notes) {
    const end = developments.get(events.get(note.key))
    if (end > until.get(note.key)) until.set(note.key, end)
  }
  return until
}

export function followUpCache(now, compare, cache = compressedMemory(now, Infinity), reviewTimeline, matchFeatures) {
  let expiry = 0
  function store(notes, links) {
    // Drop unsuccessful proposals. The feature keeps ownership of its text.
    const linked = new Set(links.flatMap(l => [l.before, l.after]))
    for (const n of notes) if (n.feature && !linked.has(n.key)) n.eventId = n.feature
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
    return !!previous && (remaining.length !== previous.links.length || notes.length !== previous.notes.length)
  }

  function regroup(groups) {
    const data = cache.get('recent')
    if (!data) return
    const keys = new Map(groups.flatMap(g => g.keys.map(k => [k, g.eventId || g.keys.at(-1)])))
    for (const note of data.notes) note.eventId = keys.get(note.key)
    store(data.notes, data.links)
  }

  function links() {
    return cache.get('recent')?.links.filter(l => !l.pending) || []
  }

  function citations(includePending = false) {
    const data = cache.get('recent')
    if (!data?.links.length) return new Map()
    const used = new Set(data.links.flatMap(l => l.kind || (!includePending && l.pending) ? [] : [l.before, l.after]))
    return new Map(data.notes.filter(n => n.feature && used.has(n.key) && n.feature !== n.eventId).map(n => [n.key, n]))
  }

  // Timers and requests can run before the next comparison pass. A link
  // to a replaced or disproved sentence cannot keep an old event alive.
  function renewedKeys(videos, time) {
    const data = cache.get('recent')
    const active = new Set()
    if (!data?.links.length) return active
    const notes = new Map(data.notes.map(n => [n.key, n]))
    const current = new Map(notesFor(videos, citations()).map(n => [n.key, n]))
    const matches = key => {
      const row = current.get(key), saved = notes.get(key)
      return row && saved && row.check?.verdict !== 'false' && row.text === saved.text && row.video.published === saved.published
    }
    for (const { before, after, kind, pending } of data.links) {
      if (kind || pending || !matches(before) || !matches(after)) continue
      const end = notes.get(after).published
      if (end > time || end + lifetime <= time) continue
      // Only the specific news event is renewed. Its donor feature
      // retains its own independent deadline.
      for (const key of [before, after]) {
        const n = notes.get(key)
        if (n.feature) {
          for (const row of data.notes) if (!row.feature && row.eventId === n.eventId) active.add(row.key)
        } else active.add(key)
      }
    }
    return active
  }

  async function update(videos, groups, current, checkpoint) {
    const previous = cache.get('recent') || { notes: [], links: [] }
    const old = new Map(previous.notes.map(n => [n.key, n]))
    const until = deadlines(previous.notes, previous.links)
    const keys = new Map(groups.flatMap(g => g.keys.map(k => [k, g.eventId || g.keys.at(-1)])))
    const features = new Set(groups.filter(g => g.chapters).map(g => g.eventId))
    const targets = new Set(groups.filter(g => !g.chapters).map(g => g.eventId))
    const cited = citations(true)
    for (const [key, n] of cited) {
      if (!keys.has(key) && targets.has(n.eventId)) keys.set(key, n.feature)
    }
    const time = now()
    const retained = new Set()
    const queued = new Set(groups.filter(g => g.needsComparison || g.awaitingExpiryReview || g.pendingFeatureKeys).flatMap(g => g.keys))
    const eligible = []
    const reports = notesFor(videos, cited).filter(n => !n.recapOf || keys.get(n.key) !== keys.get(n.recapOf))
    const byEvent = Map.groupBy(reports, n => keys.get(n.key))
    const sources = new Map()
    for (const [id, rows] of byEvent) sources.set(id, agencyLookup(rows))
    for (const note of reports) {
      const { key, text, video, check } = note
      if (!keys.has(key) || check?.verdict === 'false' || video.published > time) continue
      const prior = old.get(key)
      const agency = sources.get(keys.get(key))(note, video)
      const citedName = citedSource(note)
      const same = !prior?.review && prior?.citedSource === citedName && (prior?.agency === agency || cited.has(key)) &&
        prior?.text === text && prior.published === video.published && prior.channelId === video.channelId
      if ((video.recoveredAt ?? video.published) + lifetime <= time && !(same && until.get(key) > time) && !queued.has(key)) continue
      if (same) retained.add(key)
      const eventId = keys.get(key)
      const feature = matchFeatures && (features.has(eventId) || cited.get(key)?.feature === eventId)
      eligible.push({ key, text, agency, citedSource: citedName, recoveredAt: video.recoveredAt, eventId, ...(feature && { feature: eventId }),
        published: video.published, videoId: video.id, channelId: video.channelId })
    }
    const notes = eligible.sort((a, b) => a.published - b.published)
    if (matchFeatures && reviewTimeline && notes.some(n => n.feature)) {
      await routeFeatures(notes, groups, old, retained, cited, reports, matchFeatures, checkpoint)
      if (!current()) return false
      for (const n of notes) keys.set(n.key, n.eventId)
      // Recompute declared agency origins for just the projected episode.
      const raw = new Map(reports.map(n => [n.key, n]))
      for (const rows of Map.groupBy(notes, n => n.eventId).values()) {
        if (!rows.some(n => n.feature && n.eventId !== n.feature)) continue
        const lookup = agencyLookup(rows.map(n => raw.get(n.key)))
        for (const row of rows) {
          const report = raw.get(row.key)
          row.agency = lookup(report, report.video)
          if (row.agency !== old.get(row.key)?.agency) retained.delete(row.key)
        }
      }
    }
    if (notes.length === old.size && notes.every(n => retained.has(n.key) && n.eventId === old.get(n.key).eventId && n.feature === old.get(n.key).feature)) return false
    const links = previous.links.filter(l => retained.has(l.before) && retained.has(l.after) &&
      (!reviewTimeline || keys.get(l.before) === keys.get(l.after)))
    if (reviewTimeline) {
      // A merger can place two independent chains in one article even
      // when the new pairs don't supply a further development.
      const moved = new Set(notes.filter(n => retained.has(n.key) && n.eventId !== old.get(n.key).eventId).map(n => n.eventId))
      for (const [i, link] of links.entries()) {
        if (!link.kind && moved.has(keys.get(link.after))) links[i] = { ...link, pending: true }
      }
    }
    if (notes.length > 1) {
      const rows = notes.map(n => ({ ...n, fresh: !retained.has(n.key) ||
        ((compare === compareDevelopments || !!n.feature) && n.eventId !== old.get(n.key)?.eventId), article: keys.get(n.key) }))
      if (rows.some(n => n.fresh)) {
        const proposed = await compare(rows, undefined, checkpoint)
        for (const link of proposed) {
          if (reviewTimeline && !link.kind) links.push({ ...link, pending: true })
          else links.push(link)
        }
      }
    }
    if (!current()) return false
    const valid = validLinks(notes, [...new Map(links.map(l => [JSON.stringify(l), l])).values()])
    store(notes, valid)
    // A final timeline review can straddle the original deadline. Keep
    // the candidate's evidence available to that review, never public.
    if (!awaitingReview()) prune()
    return true
  }

  function awaitingReview() {
    return !!reviewTimeline && cache.get('recent')?.links.some(l => l.pending)
  }

  // Pending pairs are private suggestions. Never extend a deadline or
  // promote a story until a coherent sequence has passed the final review.
  async function review(groups, current, save) {
    if (!awaitingReview()) return
    const { notes, links } = cache.get('recent')
    const byKey = new Map(notes.map(n => [n.key, n]))
    const byEvent = Map.groupBy(notes, n => n.eventId)
    const pending = new Set(links.filter(l => l.pending).map(l => byKey.get(l.after)?.eventId))
    const events = groups.filter(g => pending.has(g.eventId)).map(g => timelineInput(g, byEvent.get(g.eventId)))
    const active = new Set(groups.map(g => g.eventId))
    const retained = links.filter(l => !l.pending || active.has(byKey.get(l.after)?.eventId))
    if (retained.length !== links.length) {
      store(notes, retained)
      save()
    }
    const nominated = new Set(links.filter(l => !l.kind).map(l => l.after))
    let batch = [], size = 0
    async function publish() {
      const results = await reviewTimeline(batch)
      if (!current()) return false
      const reviewed = new Set(batch.map(e => e.group.eventId))
      const remaining = cache.get('recent').links.filter(l => l.kind || !reviewed.has(byKey.get(l.after)?.eventId))
      for (const [i, { group }] of batch.entries()) {
        const accepted = results[i].links
        const hasBulletin = accepted.some(l => [l.before, l.after].some(key => !byKey.get(key)?.feature))
        // Both the independent pair checks and the whole-event review
        // must identify the same new evidence. Stop at any broken link.
        for (const link of accepted) {
          if (!nominated.has(link.after)) break
          if (byKey.get(link.before)?.feature || byKey.get(link.after)?.feature) {
            if (!hasBulletin || !links.some(l => !l.kind && l.before === link.before && l.after === link.after)) break
          }
          remaining.push(link)
        }
        group.background = results[i].context
      }
      store(notes, validLinks(notes, remaining))
      save()
      return true
    }
    for (const event of events) {
      const length = JSON.stringify(event.input).length
      // Batch whole events, never split a timeline at a prompt boundary.
      if (batch.length && size + length > 24000) {
        if (!await publish()) return
        batch = []
        size = 0
      }
      batch.push(event)
      size += length
    }
    if (batch.length) await publish()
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
    for (const { before, after, kind, pending } of data.links) {
      if (pending) continue
      const a = notes.get(before), b = notes.get(after)
      if (owners.get(before)?.text !== a.text || owners.get(after)?.text !== b.text) continue
      if (kind) {
        const pair = { kind, sides: [step(before), step(after)] }
        for (const story of new Set([owners.get(before).story, owners.get(after).story])) {
          story.comparisons ??= []
          story.comparisons.push(pair)
        }
      } else {
        const story = owners.get(after).story
        if (!history.has(story)) history.set(story, new Set())
        history.get(story).add(before).add(after)
      }
    }
    for (const [story, keys] of history) {
      const shown = new Set(), recordings = new Set()
      story.timeline = [...keys].map(step).sort((a, b) => b.published - a.published).filter(n => {
        const text = normalize(n.text)
        const recording = notes.get(n.key).videoId
        if (shown.has(text) || recordings.has(recording)) return false
        recordings.add(recording)
        shown.add(text)
        return true
      })
    }
  }

  return { update, apply, prune, links, renewedKeys, citations, regroup, awaitingReview, review }
}
