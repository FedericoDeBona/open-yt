// The TV composer accepts at most 500 characters. Keep the question fixed:
// neither client input nor video metadata is sent as part of the prompt.
const question = `Italiano, una riga per voce, solo video, ignora sponsor. CLICKBAIT|grado (assente se titolo fedele, basso, moderato, alto, estremo)|motivo concreto
BREVE|tesi e conclusione in 30 parole
Per ciascun tema fino alla fine: TEMA|titolo|tesi ed esempio preciso in due frasi|mm:ss etichetta|mm:ss etichetta
Usa 1-4 tempi reali per tema. Scrivi FATTO invece di TEMA se ci sono dati verificabili. Se classifica, righe distinte per criteri, ogni posizione e ciascun extra. Cura nomi, voci e rettifiche.`

export async function askYouTube(client, videoId) {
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
