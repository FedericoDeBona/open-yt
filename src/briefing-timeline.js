import { createAI } from './ai.js'
import { modelNumber } from './briefing-analysis.js'

// Pairwise checks nominate possible changes. Only the complete account can
// show that a supposed next step was already known, or is a different story.
const instructions = [
  'Verifica la cronologia di ogni notizia in italiano. Ogni notizia è indipendente. Le righe di resoconti sono [id, testo], in ordine di pubblicazione delle fonti. Tale ordine NON prova la successione dei fatti.',
  'Normalizza mentalmente i resoconti per fatti reali. Diverse fonti che ripetono un fatto, aggiungono cifre, motivazioni, citazioni o dettagli dello stesso episodio raccontano UN fatto. Usa la prima attestazione di ogni fatto. Se descrivono tutti lo stesso esito restituisci passi vuoto.',
  'Accetta solo cambiamenti di stato concreti e successivi del fatto centrale indicato dal titolo. La successione deve essere dimostrabile dai testi anche senza conoscere la data dei video. Per esempio nomina e poi effettivo giuramento, chiusura e poi riapertura, proposta e poi voto. Mai invertire causa ed esito. Due bilanci richiedono orari o date espliciti in progressione e identico perimetro.',
  'Escludi anche dal primo passo antefatti, fatti storici, profili, ipotesi, commenti, esempi, eventi analoghi, altre operazioni della stessa organizzazione e contesto generale. Un vecchio test citato come precedente non costituisce una fase di un altro esperimento. Non trasformare azioni interne a una singola ricostruzione in aggiornamenti.',
  'Restituisci una sola catena cronologica, senza ripetizioni o salti tra storie. Dal secondo passo, prima coincide con il dopo precedente. Per ciascun passo copia in da e a due brevi espressioni letterali dei rispettivi resoconti contenenti i VERBI che provano due azioni o stati distinti. Controlla che gli id corrispondano alle frasi esatte. Se manca la prova o hai dubbi usa passi vuoto.',
  'La stessa decisione con una durata e con una data di scadenza è una ripetizione. Presentazione pubblica e dettagli della firma di un provvedimento possono essere lo stesso annuncio. Non trattare un confronto con fatti meno recenti come un progresso.',
  'Tipi ammessi: decisione, attuazione, esito, revoca, bilancio, cambiamento. Leggi anche i riferimenti a episodi precedenti nei resoconti. Se una frase della sintesi racconta un episodio descritto come precedente, metti il suo indice in antefatti anche quando la sintesi non lo specifica. Non indicare gli id dei resoconti in antefatti.',
  'Rispondi con un oggetto per ogni id anche quando non ci sono sviluppi. Formato {"notizie":[{"id":0,"antefatti":[],"passi":[{"prima":0,"dopo":3,"tipo":"attuazione","da":"è stato nominato","a":"ha prestato giuramento"}]}]}.'
].join(' ')

const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const history = /\b(in precedenza|precedentemente|in passato|a suo tempo|come precedente|a titolo di esempio|un mese fa|mesi fa|mesi prima|un anno fa|anni fa|anni prima|l anno scorso|lo scorso anno|il mese scorso|previously|earlier this year|months ago|years ago)\b/
const types = new Set(['decisione', 'attuazione', 'esito', 'revoca', 'bilancio', 'cambiamento'])

const months = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' ')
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

// Explicitly retrospective references can be retold without the time
// qualifier in other recordings. Keep distinctive names tied to that
// context when they occur only in a separate sentence of the summary.
function historicalSubjects(rows, title, sentences) {
  const subjects = new Set()
  for (const { text } of rows) {
    if (!history.test(normalize(text))) continue
    for (const name of text.match(/\b\p{Lu}[\p{L}-]+(?: \p{Lu}[\p{L}-]+)+/gu) || []) {
      if (!quote(title, name) && !quote(sentences[0], name) &&
          sentences.filter(s => quote(s, name)).length === 1) subjects.add(name)
    }
  }
  return [...subjects]
}

// Strip a trailing duration or deadline so either rendering of a
// single extension is treated alike, regardless of report order.
function withoutTerm(text) {
  return text.replace(/ (?:di|per) (?:\w+ )?(?:mesi|giorni|anni|settimane|ore)$| fino (?:a|al|alla) .+$/, '')
}

function transitions(rows, steps, historical) {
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
    if (history.test(normalize(a.text)) || history.test(normalize(b.text))) continue
    if (historical.some(name => quote(a.text, name) || quote(b.text, name))) continue
    if (!quote(a.text, step.da) || !quote(b.text, step.a)) continue
    if (step.tipo === 'bilancio' && !laterReport(a.text, b.text)) continue
    // Retellings often keep the same subject and verb but change dates,
    // units or the surrounding explanation.
    const state = normalize(step.a)
    const previous = normalize(step.da)
    if (step.tipo !== 'bilancio' && withoutTerm(previous) === withoutTerm(state)) continue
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
  const historical = historicalSubjects(rows, group.title, sentences)
  const context = sentences.filter(text => historical.some(name => quote(text, name)))
  return { group, rows, historical, context, retrospective: rows.some(n => history.test(normalize(n.text))), input: {
    titolo: group.title, sintesi: sentences.map((text, i) => [i, text]),
    resoconti: rows.map((n, i) => [i, n.text])
  } }
}

export async function reviewTimelines(events, generate = createAI().generate) {
  const notizie = events.map(({ input }, id) => ({ id, ...input }))
  const result = await generate(instructions, { notizie }, 5000)
  if (!Array.isArray(result?.notizie)) throw new Error('Invalid timeline review')
  return events.map(({ rows, input, retrospective, historical, context }, id) => {
    const matches = result.notizie.filter(r => modelNumber(r?.id) === id)
    if (matches.length !== 1 || !Array.isArray(matches[0].passi)) throw new Error('Incomplete timeline review')
    const { passi, antefatti } = matches[0]
    const background = new Set(retrospective && Array.isArray(antefatti) ? antefatti.map(modelNumber) : [])
    const combined = input.sintesi.filter(([i, text]) => background.has(i) || context.includes(text)).map(([, text]) => text)
    return { links: transitions(rows, passi, historical), context: combined.length < input.sintesi.length ? combined : context }
  })
}
