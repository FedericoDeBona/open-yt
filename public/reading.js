import { glyph } from './icons.js'

const $ = selector => document.querySelector(selector)
const verdicts = {
  confirmed: 'Confermata', partial: 'Parzialmente confermata', false: 'Smentita',
  unknown: 'Prove insufficienti', opinion: 'Opinione o previsione'
}

function timestamp(time) {
  const pad = n => String(n).padStart(2, '0')
  return (time >= 3600 ? Math.floor(time / 3600) + ':' : '') + pad(Math.floor(time / 60) % 60) + ':' + pad(Math.floor(time) % 60)
}

function node(tag, name, text) {
  const el = document.createElement(tag)
  el.className = name
  if (text) el.textContent = text
  return el
}

function button(name, text, click, icon) {
  const el = node('button', name, text)
  el.type = 'button'
  if (icon) el.prepend(glyph(icon))
  el.onclick = click
  return el
}

export function createReading(api, desktop, audio, seek) {
  const panel = $('#reading')
  const content = $('#reading-content')
  const recent = $('#verify-recent')
  const summary = $('#in-brief')
  const chat = $('#ask-video')
  const collapse = $('#close-reading')
  const spoken = $('#spoken')
  const rail = $('#watch-rail')
  let video, data, request, mode, currentCue, active, history = [], draft = ''
  const time = () => Math.floor(audio.currentTime || 0)

  function place() {
    if (desktop.matches) rail.prepend(panel)
    else $('#comment-preview').before(panel)
  }
  desktop.addEventListener('change', place)
  place()

  function sync() {
    const t = time()
    recent.disabled = !video || !t
    const label = t > 0 && t < 60 ? 'Verifica fin qui' : 'Verifica ultimi 60 s'
    if (recent.lastElementChild.textContent !== label) recent.lastElementChild.textContent = label
    if (!data || !mode) return
    const chapter = data.chapters.findIndex(c => t >= c.start && t < c.end)
    if (chapter !== active) {
      content.querySelector('[aria-current]')?.removeAttribute('aria-current')
      content.querySelectorAll('.reading-chapter')[chapter]?.setAttribute('aria-current', 'true')
      active = chapter
    }
    const cue = data.cues.findLast(c => c.start <= t)
    if (cue !== currentCue) {
      currentCue = cue
      if (cue) {
        spoken.querySelector('span').textContent = timestamp(cue.start)
        spoken.querySelector('p').textContent = '«' + cue.text + '»'
      }
    }
    spoken.hidden = !cue || t >= cue.end
  }
  audio.addEventListener('timeupdate', sync)
  audio.addEventListener('seeked', sync)

  function reveal() {
    if (desktop.matches) rail.scrollTop = 0
    else panel.scrollIntoView({ block: 'nearest' })
  }

  function show(next) {
    request?.abort()
    request = null
    mode = next
    active = -1
    summary.setAttribute('aria-expanded', String(!!next && next !== 'chat'))
    chat.setAttribute('aria-expanded', String(next === 'chat'))
    content.hidden = collapse.hidden = !next
    spoken.hidden = true
    content.replaceChildren()
    if (next) {
      $('.watch-sheet[open]')?.close()
      sync()
    }
  }

  function close() {
    if (!mode) return
    if (panel.contains(document.activeElement)) summary.focus({ preventScroll: true })
    show(null)
  }

  function setVideo(id) {
    if (id === video) return
    close()
    video = id
    data = currentCue = null
    history = []
    draft = ''
    sync()
  }

  function jump(seconds) {
    const el = button('reading-time', timestamp(seconds), () => seek(seconds))
    el.setAttribute('aria-label', 'Vai a ' + timestamp(seconds))
    return el
  }

  async function load(body, target, done, retry) {
    const controller = new AbortController()
    request = controller
    const message = body.action === 'summary' ? 'Leggo i sottotitoli e preparo i punti chiave…'
      : body.action === 'chat' ? 'Cerco nel video…' : 'Cerco riscontri sul web…'
    const status = node('div', 'reading-note', message)
    status.setAttribute('role', 'status')
    status.prepend(glyph('loading'))
    target.append(status)
    reveal()
    try {
      const result = await api('/videos/' + video + '/reading', { method: 'POST', body, signal: controller.signal })
      if (controller.signal.aborted) return
      status.remove()
      done(result)
    } catch (error) {
      if (controller.signal.aborted) return
      status.replaceChildren(error.status ? error.message : 'Connessione interrotta.')
      if (error.code !== 'no_transcript') status.append(button('text-button', 'Riprova', retry))
    } finally {
      if (request === controller) request = null
    }
  }

  function list() {
    content.replaceChildren()
    for (const chapter of data.chapters) {
      const section = node('section', 'reading-chapter')
      const row = node('div', 'reading-row')
      const go = button('chapter-jump', chapter.title, () => seek(chapter.start))
      const stamp = node('span', 'reading-time', timestamp(chapter.start))
      stamp.prepend(glyph('speaking'))
      go.prepend(stamp)
      const check = button('chapter-check', 'Verifica', () => verify(chapter), 'verify')
      check.setAttribute('aria-label', 'Verifica · ' + chapter.title)
      row.append(go, check)
      section.append(row, node('p', '', chapter.summary))
      content.append(section)
    }
    const language = data.language?.toUpperCase() || ''
    content.append(node('div', 'reading-info', 'NVIDIA · Sottotitoli ' + (data.automatic ? 'automatici ' : '') + language))
    active = -1
    sync()
  }

  function brief() {
    show('summary')
    if (data) list()
    else load({ action: 'summary' }, content, result => {
      data = result
      list()
    }, brief)
    reveal()
  }

  function verify(chapter, position = time()) {
    const body = chapter ? { action: 'chapter', start: chapter.start, end: chapter.end } : { action: 'recent', time: position }
    show('check')
    const box = node('div', 'reading-check')
    box.append(button('reading-back', 'Punti chiave', brief, 'back'),
      node('h3', '', chapter?.title || 'Verifica del parlato'),
      node('span', 'reading-range', timestamp(chapter?.start ?? Math.max(0, position - 60)) + ' – ' + timestamp(chapter?.end ?? position)))
    content.append(box)
    load(body, box, result => {
      if (!result.checks.length) box.append(node('p', '', 'Nessuna affermazione verificabile in questo passaggio.'))
      for (const item of result.checks) {
        const part = node('div', 'checked-claim')
        const claim = node('p', 'claim', item.claim)
        claim.prepend(jump(item.start), ' ')
        const verdict = node('strong', 'verdict ' + item.verdict, verdicts[item.verdict])
        verdict.prepend(glyph('verify'))
        part.append(claim, verdict, node('p', '', item.reason))
        for (const source of item.evidence) {
          const link = node('a', 'reading-source', source.title + ' ↗')
          link.href = source.url
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          part.append(link, node('blockquote', '', source.quote))
        }
        box.append(part)
      }
      box.append(button('text-button', 'Riascolta da ' + timestamp(result.start), () => seek(result.start), 'refresh'),
        node('div', 'reading-info', 'Verifica AI su estratti web · Controlla le fonti'))
    }, () => verify(chapter, position))
  }

  function conversation() {
    show('chat')
    const box = node('div', 'reading-chat')
    const messages = node('div', 'reading-messages')
    messages.setAttribute('aria-live', 'polite')
    if (!history.length) messages.append(node('p', '', 'Fai una domanda sul video o sul punto che stai ascoltando.'))
    for (const entry of history) {
      const response = node('div', 'reading-answer', entry.answer)
      const refs = node('div', 'reading-refs')
      refs.append(...entry.starts.map(jump))
      response.append(refs)
      messages.append(node('p', 'reading-question', entry.question), response)
    }
    const form = node('form', 'reading-form')
    const input = node('input', '')
    input.placeholder = 'Chiedi al video…'
    input.setAttribute('aria-label', 'Domanda sul video')
    input.maxLength = 1500
    input.value = draft
    input.oninput = () => { draft = input.value }
    const send = node('button', '')
    send.setAttribute('aria-label', 'Invia domanda')
    send.append(glyph('send'))
    form.append(input, send)
    form.onsubmit = event => {
      event.preventDefault()
      const question = input.value.trim()
      if (!question || request) return
      const body = { action: 'chat', question, time: time(), history: history.slice(-6).map(({ question, answer }) => ({ question, answer })) }
      const ask = () => {
        if (input.value.trim() !== question) return form.requestSubmit()
        box.querySelector('.reading-note')?.remove()
        input.disabled = send.disabled = true
        load(body, box, result => {
          history = [...history.slice(-11), { question, ...result }]
          draft = ''
          conversation()
        }, ask).finally(() => { input.disabled = send.disabled = false })
      }
      ask()
    }
    box.append(messages, form, node('div', 'reading-info', 'NVIDIA · Risposte basate sui sottotitoli'))
    content.append(box)
    messages.scrollTop = messages.scrollHeight
    reveal()
  }

  summary.onclick = () => mode === 'summary' ? close() : brief()
  chat.onclick = () => mode === 'chat' ? close() : conversation()
  collapse.onclick = close
  recent.onclick = () => verify(null)
  return { setVideo, close }
}
