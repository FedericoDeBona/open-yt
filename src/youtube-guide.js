import { narrationOnly } from './guide.js'

// The TV composer accepts at most 500 characters. Keep the question fixed:
// neither client input nor video metadata is sent as part of the prompt.
const guideQuestion = `Italiano, solo video, no sponsor:
CLICKBAIT|assente/basso/moderato/alto/estremo|motivo
BREVE|tesi e conclusione in 30 parole
Per tema fino alla fine (classifiche: ogni posto ed extra):
TEMA|titolo|tesi ed esempio in 2 frasi|mm:ss etichetta|mm:ss etichetta
1-4 tempi reali. Sotto ogni tema 0-3 tesi del parlato su eventi o dati centrali verificabili con fonti pubbliche indipendenti. No vita privata, opinioni, menzioni. Se zero FATTO|-
FATTO|mm:ss|chi ha fatto cosa, quando e quanto in 12 parole`

const newsQuestion = `In italiano, estrai le novità di tutto il video. Fino a 12 fatti distinti in ordine cronologico, una riga per fatto:
NEWS|mm:ss|descrizione
Indica l'inizio reale. In 25-45 parole specifica soggetto, azione, luogo, cifre, versione o data se presenti. Per le demo descrivi il prodotto e la nuova capacità, evita i singoli gesti ed esempi. Attribuisci le dichiarazioni, conserva dubbi e rettifiche. Solo contenuto del video, niente link, premesse, opinioni, sponsor o pubblicità.`

export async function askYouTube(client, videoId, purpose, onUnavailable) {
  const question = purpose === 'news' ? newsQuestion : guideQuestion
  const { data } = await client.actions.execute('/next', { videoId })
  const panel = data.engagementPanels?.find(item =>
    item.engagementPanelSectionListRenderer?.panelIdentifier === 'PAyouchat'
  )?.engagementPanelSectionListRenderer
  const composer = panel?.footer?.chatInputViewModel?.inputComposerViewModel?.inputComposerViewModel
  const continuation = composer?.continuation
  if (!continuation || composer.inputFormField?.textFieldViewModel?.contentProperties?.maxCharacterCount < question.length) {
    onUnavailable?.(!panel ? 'panel_missing' : !continuation ? 'composer_missing' : 'prompt_too_long')
    return
  }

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

export function parseYouTubeGuide(text, duration, onReject) {
  function reject(reason) { onReject?.(reason) }
  if (typeof text !== 'string' || !text.trim()) return reject('empty_response')
  if (text.length > 24000) return reject('response_too_long')
  if (!Number.isSafeInteger(duration) || duration <= 0) return reject('invalid_duration')
  // YouTube sometimes joins the rows into a single paragraph.
  const rows = text.replace(/\s+/g, ' ').trim().split(/ (?=(?:BREVE|TEMA|FATTO)\s*\|)/i)
    .map(row => row.split(/\s*\|\s*/))
  if (rows.length < 3 || rows.length > 50) return reject('row_count')
  const [[rating, value, reason], [brief, overview], ...chapters] = rows
  const level = value?.toLowerCase()
  if (rating.toUpperCase() !== 'CLICKBAIT' || rows[0].length !== 3 ||
    !['assente', 'basso', 'moderato', 'alto', 'estremo'].includes(level) || !reason || reason.length > 280) return reject('invalid_clickbait')
  if (brief.toUpperCase() !== 'BREVE' || rows[1].length !== 2 || !overview || overview.length > 420) return reject('invalid_overview')

  const topics = []
  const starts = new Set()
  const seen = new Set()
  for (const [kind, title, summary, ...labels] of chapters) {
    if (/^FATTO$/i.test(kind)) {
      const topic = topics.at(-1)
      if (!topic || labels.length) return reject('invalid_fact_row')
      // The TV client sometimes replaces the separator after the time with a space.
      const value = [title, summary].filter(Boolean).join(' ')
      if (/^(?:[-–—]|nessuno)$/i.test(value)) continue
      const fact = parseMoment(value, 135)
      if (!fact) return reject('invalid_fact')
      if (fact.start >= duration) return reject('fact_out_of_range')
      if (/https?:|www\.|@/i.test(fact.label)) return reject('fact_link')
      if (narrationOnly(fact.label)) continue
      const key = fact.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
      if (key && !seen.has(key) && topic.facts.length < 3) {
        seen.add(key)
        topic.facts.push({ start: fact.start, claim: fact.label })
      }
      continue
    }
    if (topics.length >= 12) return reject('too_many_chapters')
    if (!/^TEMA$/i.test(kind) || !title || title.length > 110 || !summary || summary.length > 1100 ||
      !labels.length || labels.length > 4) return reject('invalid_chapter')
    const moments = labels.map(label => parseMoment(label))
    for (const moment of moments) {
      if (!moment) return reject('invalid_timestamp')
      if (moment.start >= duration) return reject('timestamp_out_of_range')
      if (starts.has(moment.start)) return reject('duplicate_timestamp')
      starts.add(moment.start)
    }
    moments.sort((a, b) => a.start - b.start)
    topics.push({ title, summary, moments, facts: [] })
  }
  // A response without the requested fact rows is incomplete. An explicit
  // FATTO|- is valid for a discussion consisting entirely of opinions.
  if (!topics.length || !chapters.some(([kind]) => /^FATTO$/i.test(kind))) return reject('missing_facts')
  for (const topic of topics) topic.facts.sort((a, b) => a.start - b.start)
  // Reject a truncated opening excerpt on a longer video.
  if (duration >= 300 && Math.max(...starts) < duration / 2) return reject('partial_coverage')
  return { clickbait: { level, reason }, overview, topics }
}
