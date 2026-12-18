// The TV composer accepts at most 500 characters. Keep the question fixed:
// neither client input nor video metadata is sent as part of the prompt.
const guideQuestion = `Italiano, una riga per voce, solo video, ignora sponsor. CLICKBAIT|grado (assente se titolo fedele, basso, moderato, alto, estremo)|motivo concreto
BREVE|tesi e conclusione in 30 parole
Per ciascun tema fino alla fine: TEMA|titolo|tesi ed esempio preciso in due frasi|mm:ss etichetta|mm:ss etichetta
Usa 1-4 tempi reali per tema. Scrivi FATTO invece di TEMA se ci sono dati verificabili. Se classifica, righe distinte per criteri, ogni posizione e ciascun extra. Cura nomi, voci e rettifiche.`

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

function parseMoment(value) {
  const m = value.match(/^(?:(\d{1,3}):)?(\d{1,4}):([0-5]\d)\s+(?:[-–—]\s*)?(.{1,100})$/)
  if (!m || (m[1] && +m[2] >= 60)) return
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
  if (rows.length < 3 || rows.length > 14) return
  const [[rating, value, reason], [brief, overview], ...chapters] = rows
  const level = value?.toLowerCase()
  if (rating.toUpperCase() !== 'CLICKBAIT' || rows[0].length !== 3 ||
    !['assente', 'basso', 'moderato', 'alto', 'estremo'].includes(level) || !reason || reason.length > 280 ||
    brief.toUpperCase() !== 'BREVE' || rows[1].length !== 2 || !overview || overview.length > 420) return

  const topics = []
  const starts = new Set()
  for (const [kind, title, summary, ...labels] of chapters) {
    if (!/^(TEMA|FATTO)$/i.test(kind) || !title || title.length > 110 || !summary || summary.length > 1100 ||
      !labels.length || labels.length > 4) return
    const moments = labels.map(parseMoment)
    for (const moment of moments) {
      if (!moment || moment.start >= duration || starts.has(moment.start)) return
      starts.add(moment.start)
    }
    moments.sort((a, b) => a.start - b.start)
    topics.push({ title, summary, moments, canVerify: kind.toUpperCase() === 'FATTO' })
  }
  // Reject a truncated opening excerpt on a longer video.
  if (duration >= 300 && Math.max(...starts) < duration / 2) return
  return { clickbait: { level, reason }, overview, topics }
}
