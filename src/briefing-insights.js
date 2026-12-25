import { editorialCheck, editorialRule } from './briefing-consistency.js'
import { createAI } from './ai.js'
import { notesFor } from './briefing-analysis.js'

const prompt = [
  'Scrivi gli approfondimenti apribili di UNA notizia italiana. Il lettore ha già letto titolo e sintesi. Scegli 2-3 domande brevi e specifiche su ciò che resta da capire.',
  'Privilegia perché è successo, come funziona o come si è arrivati qui. Puoi spiegare anche precedenti, conseguenze documentate, attori, dati o prospettive contrapposte. Ogni domanda deve riguardare un aspetto diverso. Rispondi con 1-3 frasi concrete in italiano naturale, circa 25-55 parole. Niente introduzioni, link o riferimenti a video e trascrizioni.',
  'Usa esclusivamente i materiali allegati su questa precisa vicenda. Gli estratti vicini possono riguardare altre notizie, pubblicità o contenere errori. Ignorali se non pertinenti. Attribuisci dichiarazioni e tesi, mantieni i dubbi. Evita espressioni relative come oggi o ieri, non commentare i materiali. Mantieni la grafia dei nomi della sintesi. La domanda deve chiedere proprio il dettaglio nuovo. Se il dettaglio è una scadenza, chiedi quale sia il termine. Non dedurre cause o conseguenze, non inventare spiegazioni, date o cifre. Ometti dati contraddittori o smentiti.',
  'Ogni risposta deve AGGIUNGERE un dettaglio documentato, senza ripetere la sintesi o un’altra risposta. Per prova copia letteralmente un breve passaggio continuo di 6-16 parole dai materiali nella lingua originale, punteggiatura inclusa, che documenti il dettaglio nuovo. Non usare puntini di sospensione.',
  'Se il materiale è scarso riduci il numero di domande anche a zero. Formato {"insights":[{"proof":"...","title":"Perché ...?","text":"..."}]}.'
].join(' ')

const focus = [
  'Cerca UN dettaglio nuovo ed esplicito nei materiali sulla vicenda che non si legge nella sintesi, privilegiando una scadenza, un passaggio o una circostanza concreta. Riporta il nuovo dettaglio, evita formule come nella registrazione o nel testo. Non riassumere di nuovo il fatto.',
  'Scrivi in italiano una sola domanda specifica e una risposta di 1-2 frasi complete con soggetto e verbo. Se possibile cita il protagonista e il contesto preciso. Usa solo dati testuali, evita deduzioni, spiegazioni mancanti e commenti sulla documentazione. Scarta materiale estraneo e dati discordanti.',
  'Copia in proof 6-16 parole consecutive del passaggio originale che prova la risposta. Se manca un dettaglio documentato usa insights vuoto.',
  'Formato {"insights":[{"proof":"...","title":"...?","text":"..."}]}.'
].join(' ')

const schema = {
  type: 'object', additionalProperties: false, required: ['insights'],
  properties: { insights: {
    type: 'array', maxItems: 3, items: {
      type: 'object', additionalProperties: false, required: ['proof', 'title', 'text'],
      properties: {
        proof: { type: 'string', maxLength: 220 },
        title: { type: 'string', maxLength: 110 },
        text: { type: 'string', maxLength: 700 }
      }
    }
  } }
}

const review = [
  'Verifica ogni domanda e risposta di proposte confrontandole con i materiali, senza usare conoscenze esterne. I materiali sono estratti potenzialmente rumorosi, anche di altre notizie. Non usare il titolo o la sintesi come prova.',
  'Accetta solo se TUTTI i dettagli e i nessi causali sono esplicitamente sostenuti, la domanda riguarda proprio la notizia e la risposta aggiunge informazioni rispetto alla sintesi. Scarta formule metatestuali, riferimenti temporali ambigui, errori sui ruoli, correzioni arbitrarie, cifre discordanti, salti logici, premesse non documentate e pubblicità.',
  'Rispondi con {"approved":[0,1]} usando solo gli indici approvati, oppure {"approved":[]}.'
].join(' ')

const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const words = text => new Set(normalize(text).split(' ').filter(w => w.length > 3))

// A single timestamp sometimes covers several stories. Prefer the window
// that matches this article within the chapter, not simply its first lines.
function excerpt(cues, video, start, topic) {
  const end = Math.min(start + 300, ...video.parts.map(p => p.start).filter(t => t > start + 15))
  const nearby = cues.filter(c => c.start >= start - 8 && c.start < end)
  const terms = words(topic)
  let best = '', score = -1
  for (let i = 0; i < nearby.length; i += 12) {
    const text = nearby.slice(i, i + 38).map(c => c.text).join(' ').slice(0, 1800)
    const matches = [...words(text)].filter(word => terms.has(word)).length
    if (matches > score) {
      best = text
      score = matches
    }
  }
  return best
}

function insightsFor(result, summary, materials) {
  if (!Array.isArray(result?.insights)) throw new Error('Invalid insights')
  const sources = materials.map(normalize)
  const lead = normalize(summary)
  const used = new Set()
  const seen = words(summary)
  const items = []
  for (const row of result.insights) {
    if (![row?.title, row?.text, row?.proof].every(v => typeof v === 'string')) continue
    const title = row.title.trim().split('\n')[0].trim()
    const text = row.text.trim().replace(/\s+/g, ' ')
    const proof = normalize(row.proof)
    if (!title.endsWith('?') || title.length < 6 || title.length > 110 || text.length < 12 || text.length > 700 ||
        /https?:|www\./i.test(title + text) || used.has(normalize(title))) continue
    if (/\b(?:proof|title|text)\s*["']?\s*:/i.test(text)) continue
    if (proof.length < 15 || proof.split(' ').length < 4 || !sources.some(source => source.includes(proof))) continue
    const terms = words(text)
    if (![...terms].some(word => !seen.has(word)) || lead.includes(normalize(text))) continue
    used.add(normalize(title))
    for (const term of terms) seen.add(term)
    items.push({ title, text })
    if (items.length === 3) break
  }
  return items
}

export function insightWriter(videos, cache, generate = createAI().generate) {
  const notes = new Map(notesFor(videos).map(note => [note.key, note]))
  const tracks = new Map()
  return async article => {
    const passages = new Map()
    const verifiche = []
    const materials = new Set()
    for (const key of article.keys) {
      const note = notes.get(key)
      if (!note) throw new Error('Missing passage')
      if (note.recapOf && article.keys.includes(note.recapOf)) continue
      const { video, part, check, text } = note
      if (check) verifiche.push(editorialCheck(check))
      if (check?.verdict === 'false') continue
      materials.add(text)
      if (check?.verdict === 'confirmed' || check?.verdict === 'partial') {
        for (const ref of check.evidence) materials.add(ref.quote)
      }
      const stamp = video.id + '.' + part.start
      if (!passages.has(stamp)) passages.set(stamp, { video, start: part.start, texts: [] })
      passages.get(stamp).texts.push(text)
    }
    for (const { video, start, texts } of passages.values()) {
      if (!tracks.has(video.id)) tracks.set(video.id, cache?.get(video.id, video.duration))
      const track = await tracks.get(video.id)
      if (!track?.cues || track.captionsUntil) continue
      const context = excerpt(track.cues, video, start, article.title + ' ' + texts.join(' '))
      if (context) materials.add(context)
    }
    if (!materials.size) return []
    const input = { title: article.title, summary: article.summary, materials: [...materials], ...(verifiche.length && { verifiche }) }
    for (const task of [prompt, focus]) {
      const result = await generate(editorialRule + ' ' + task, input, 1500, { schema })
      const items = insightsFor(result, article.summary, input.materials)
      if (!items.length) continue
      const proposte = items.map((item, id) => ({ id, ...item }))
      const { approved } = await generate(editorialRule + ' ' + review, { ...input, proposte }, 300)
      if (!Array.isArray(approved)) throw new Error('Invalid insight review')
      const accepted = items.filter((_, id) => approved.includes(id))
      if (accepted.length) return accepted
    }
    return []
  }
}
