import { createAI } from './ai.js'
import { italianMonths as months } from './sources.js'
import { modelNumber } from './briefing-analysis.js'

// Pairwise checks nominate possible changes. Only the complete account can
// show that a supposed next step was already known, or is a different story.
const instructions = [
  'Verifica la cronologia di ogni notizia in italiano. Ogni notizia è indipendente. Le righe di resoconti sono [id, testo], in ordine di pubblicazione delle fonti. Tale ordine NON prova la successione dei fatti.',
  'Normalizza mentalmente i resoconti per fatti reali. Diverse fonti che ripetono un fatto, aggiungono cifre, motivazioni, citazioni o dettagli dello stesso episodio raccontano UN fatto. Usa la prima attestazione di ogni fatto. Se descrivono tutti lo stesso esito restituisci passi vuoto.',
  'Accetta solo cambiamenti di stato concreti e successivi del fatto centrale indicato dal titolo. La successione deve essere dimostrabile dai testi anche senza conoscere la data dei video. Mai invertire causa ed esito. Due bilanci richiedono orari o date espliciti in progressione e identico perimetro.',
  'Escludi anche dal primo passo antefatti, fatti storici, profili, ipotesi, commenti, esempi, eventi analoghi, altre operazioni della stessa organizzazione e contesto generale. Non trasformare azioni interne a una singola ricostruzione in aggiornamenti.',
  'Restituisci una sola catena cronologica, senza ripetizioni o salti tra storie. Dal secondo passo, prima coincide con il dopo precedente. Per ciascun passo copia in da e a due brevi espressioni letterali dei rispettivi resoconti contenenti i VERBI che provano due azioni o stati distinti. Seleziona il nucleo dell’azione, omettendo dettagli accessori. Formulazioni equivalenti dello stesso stato sono ripetizioni. Controlla che gli id corrispondano alle frasi esatte. Se manca la prova o hai dubbi usa passi vuoto.',
  'Tipi ammessi: decisione, attuazione, esito, revoca, bilancio, cambiamento. Leggi anche i riferimenti a episodi precedenti nei resoconti. Se una frase della sintesi racconta un episodio descritto come precedente, metti il suo indice in antefatti anche quando la sintesi non lo specifica. In contesto indica invece gli id dei resoconti di sfondo o estranei all’evento, anche se il loro carattere storico emerge da altri appunti. Escludili dai passi.',
  'Rispondi con un oggetto per ogni id anche quando non ci sono sviluppi. Formato {"notizie":[{"id":0,"antefatti":[],"contesto":[],"passi":[{"prima":0,"dopo":3,"tipo":"attuazione","da":"...","a":"..."}]}]}.'
].join(' ')

const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const types = new Set(['decisione', 'attuazione', 'esito', 'revoca', 'bilancio', 'cambiamento'])

function reportTime(text) {
  const day = [...text.toLowerCase().matchAll(/\b(\d{1,2}) (\p{L}+)(?: (\d{4}))?\b/gu)].find(m => months.includes(m[2]))
  const clock = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/)
  return {
    year: day?.[3],
    date: day ? months.indexOf(day[2]) * 31 + Number(day[1]) : undefined,
    minutes: clock ? Number(clock[1]) * 60 + Number(clock[2]) : undefined
  }
}

function laterReport(a, b) {
  const first = reportTime(a), next = reportTime(b)
  if (first.year !== next.year) return next.year > first.year
  if (first.date !== next.date) return next.date > first.date
  return next.minutes > first.minutes
}

function quote(text, proof) {
  if (typeof proof !== 'string') return false
  const words = normalize(proof)
  return words && (' ' + normalize(text) + ' ').includes(' ' + words + ' ')
}

function transitions(rows, steps, context) {
  const links = []
  const recordings = new Set()
  const seen = new Set()
  for (const step of steps) {
    const i = modelNumber(step?.prima), j = modelNumber(step?.dopo)
    const a = rows[i], b = rows[j]
    if (!a || !b || !types.has(step.tipo) || a.published >= b.published ||
        a.videoId === b.videoId || (a.agency && a.agency === b.agency)) continue
    if (links.length && links.at(-1).after !== a.key) continue
    if (recordings.has(b.videoId)) continue
    if (context.has(i) || context.has(j)) continue
    if (!quote(a.text, step.da) || !quote(b.text, step.a)) continue
    if (step.tipo === 'bilancio' && !laterReport(a.text, b.text)) continue
    // Retellings often keep the same subject and verb but change dates,
    // units or the surrounding explanation.
    const state = normalize(step.a)
    const previous = normalize(step.da)
    if (previous === state) continue
    if (seen.has(state) || rows.slice(0, j).some(n => quote(n.text, step.a))) continue
    seen.add(previous)
    seen.add(state)
    recordings.add(a.videoId)
    recordings.add(b.videoId)
    links.push({ before: a.key, after: b.key })
  }
  return links
}

export function timelineInput(group, rows) {
  const sentences = group.summary.split(/(?<=[.!?])\s+/u)
  return { group, rows, input: {
    titolo: group.title, sintesi: sentences.map((text, i) => [i, text]),
    resoconti: rows.map((n, i) => [i, n.text])
  } }
}

export async function reviewTimelines(events, generate = createAI().generate) {
  const notizie = events.map(({ input }, id) => ({ id, ...input }))
  const result = await generate(instructions, { notizie }, 5000)
  if (!Array.isArray(result?.notizie)) throw new Error('Invalid timeline review')
  return events.map(({ rows, input }, id) => {
    const matches = result.notizie.filter(r => modelNumber(r?.id) === id)
    if (matches.length !== 1 || !Array.isArray(matches[0].passi)) throw new Error('Incomplete timeline review')
    const { passi, antefatti, contesto } = matches[0]
    const excluded = new Set(Array.isArray(contesto) ? contesto.map(modelNumber) : [])
    const background = new Set(Array.isArray(antefatti) ? antefatti.map(modelNumber) : [])
    const context = input.sintesi.filter(([i]) => background.has(i)).map(([, text]) => text)
    return { links: transitions(rows, passi, excluded), context: context.length < input.sintesi.length ? context : [] }
  })
}
