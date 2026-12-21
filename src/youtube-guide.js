import { narrationOnly } from './guide.js'

// The TV composer accepts at most 500 characters. Keep the question fixed:
// neither client input nor video metadata is sent as part of the prompt.
const guideQuestion = `Italiano, solo video, no sponsor:
CLICKBAIT|assente/basso/moderato/alto/estremo|motivo
BREVE|tesi e conclusione in 30 parole
Per tema fino alla fine (classifiche: ogni posto ed extra):
TEMA|titolo|tesi ed esempio in 2 frasi|mm:ss etichetta|mm:ss etichetta
1-4 tempi reali. Sotto ogni tema 0-3 dati o eventi centrali del parlato verificabili con fonti pubbliche indipendenti. MAI opinioni, aneddoti, vita privata o frasi sul narratore. Se zero scrivi FATTO|-
FATTO|mm:ss|12 parole, nomi, date e cifre`

const newsQuestion = `In italiano, estrai le novità concrete del video dall'inizio alla fine. Fino a 12 righe in ordine cronologico, una per fatto distinto. Formato esatto per ogni riga:
NEWS|mm:ss|descrizione
Indica l'inizio reale del passaggio. In 25-45 parole specifica soggetto, azione, luogo, cifre, versione o data se presenti. Attribuisci le dichiarazioni, conserva dubbi e rettifiche. Solo contenuto del video, niente link, premesse, opinioni, sponsor o pubblicità.`

export async function askYouTube(client, videoId, purpose) {
  const question = purpose === 'news' ? newsQuestion : guideQuestion
  const { data } = await client.actions.execute('/next', { videoId })
  const panel = data.engagementPanels?.find(item =>
    item.engagementPanelSectionListRenderer?.panelIdentifier === 'PAyouchat'
  )?.engagementPanelSectionListRenderer
  const composer = panel?.footer?.chatInputViewModel?.inputComposerViewModel?.inputComposerViewModel
  const continuation = composer?.continuation
  if (!continuation || composer.inputFormField?.textFieldViewModel?.contentProperties?.maxCharacterCount < question.length) return

  const response = await client.actions.execute('/get_panel', {
    continuation,
    formData: { inputComposerFormData: {
      playerOffsetMs: '0', userInputText: question, clientMessageId: 'youchat-' + Date.now()
    } }
  })
  // Only read the assistant's answer, never follow commands or include
  // suggestions, feedback controls, generic disclaimers or external links.
  const operations = response.data.onResponseReceivedCommand?.listMutationCommand?.operations?.operations
  const parts = []
  for (const op of operations ?? []) {
    for (const item of op.insertItemSectionContent?.contents ?? []) {
      const answer = item.youChatItemViewModel
      if (answer?.text?.content) parts.push(answer.text.content)
      for (const moment of answer?.videoMomentsData?.videoMoments ?? []) {
        const text = moment.transcriptSegmentViewModel?.attributedText?.content
        if (text) parts.push(text)
      }
    }
  }
  return parts.join('\n')
}

function parseMoment(value, limit = 100) {
  const m = value.match(/^(?:(\d{1,3}):)?(\d{1,4}):([0-5]\d)\s+(?:[-–—]\s*)?(.+)$/)
  if (!m || m[4].length > limit || (m[1] && +m[2] >= 60)) return
  const start = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
  return { start, label: m[4] }
}

// These are generated notes, never verbatim captions or independent sources.
export function parseNewsNotes(text, duration) {
  if (typeof text !== 'string' || text.length > 12000 || !Number.isSafeInteger(duration) || duration < 8) return
  const lines = text.replace(/\s+/g, ' ').trim().split(/ (?=NEWS\s*\|)/i)
  if (lines.length > 12) return
  const notes = []
  for (const line of lines) {
    const row = line.match(/^NEWS\s*\|\s*((?:\d+:)?\d{1,3}:[0-5]\d)\s*\|\s*([^|]{30,600})$/i)
    if (!row || /https?:|www\./i.test(row[2])) return
    const parts = row[1].split(':').map(Number)
    if (parts.length === 3 && parts[1] > 59 || row[2].trim().split(/\s+/).length < 6) return
    const start = parts.reduce((n, part) => n * 60 + part, 0)
    if (start >= duration || start <= (notes.at(-1)?.[0] ?? -1)) return
    if (start + 8 <= duration) notes.push([start, row[2]])
  }
  if (notes.length) return notes
}

export function parseYouTubeGuide(text, duration) {
  if (typeof text !== 'string' || text.length > 24000 || !Number.isSafeInteger(duration) || duration <= 0) return
  // YouTube sometimes joins the rows into a single paragraph.
  const rows = text.replace(/\s+/g, ' ').trim().split(/ (?=(?:BREVE|TEMA|FATTO)\s*\|)/i)
    .map(row => row.split(/\s*\|\s*/))
  if (rows.length < 3 || rows.length > 50) return
  const [[rating, value, reason], [brief, overview], ...chapters] = rows
  const level = value?.toLowerCase()
  if (rating.toUpperCase() !== 'CLICKBAIT' || rows[0].length !== 3 ||
    !['assente', 'basso', 'moderato', 'alto', 'estremo'].includes(level) || !reason || reason.length > 280 ||
    brief.toUpperCase() !== 'BREVE' || rows[1].length !== 2 || !overview || overview.length > 420) return

  const topics = []
  const starts = new Set()
  const seen = new Set()
  for (const [kind, title, summary, ...labels] of chapters) {
    if (/^FATTO$/i.test(kind)) {
      const topic = topics.at(-1)
      if (!topic || labels.length) return
      // The TV client sometimes replaces the separator after the time with a space.
      const value = [title, summary].filter(Boolean).join(' ')
      if (/^(?:[-–—]|nessuno)$/i.test(value)) continue
      const fact = parseMoment(value, 135)
      if (!fact || fact.start >= duration || /https?:|www\.|@/i.test(fact.label)) return
      if (narrationOnly(fact.label)) continue
      const key = fact.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
      if (key && !seen.has(key) && topic.facts.length < 3) {
        seen.add(key)
        topic.facts.push({ start: fact.start, claim: fact.label })
      }
      continue
    }
    if (!/^TEMA$/i.test(kind) || topics.length >= 12 || !title || title.length > 110 || !summary || summary.length > 1100 ||
      !labels.length || labels.length > 4) return
    const moments = labels.map(label => parseMoment(label))
    for (const moment of moments) {
      if (!moment || moment.start >= duration || starts.has(moment.start)) return
      starts.add(moment.start)
    }
    moments.sort((a, b) => a.start - b.start)
    topics.push({ title, summary, moments, facts: [] })
  }
  // A response without the requested fact rows is incomplete. An explicit
  // FATTO|- is valid for a discussion consisting entirely of opinions.
  if (!topics.length || !chapters.some(([kind]) => /^FATTO$/i.test(kind))) return
  for (const topic of topics) topic.facts.sort((a, b) => a.start - b.start)
  // Reject a truncated opening excerpt on a longer video.
  if (duration >= 300 && Math.max(...starts) < duration / 2) return
  return { clickbait: { level, reason }, overview, topics }
}
