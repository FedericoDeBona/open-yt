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
  const summary = $('#in-brief')
  const chat = $('#ask-video')
  const collapse = $('#close-reading')
  const rail = $('#watch-rail')
  let video, data, request, mode, active, timeline = [], history = [], draft = ''
  const time = () => Math.floor(audio.currentTime || 0)

  function place() {
    if (desktop.matches) rail.prepend(panel)
    else $('#comment-preview').before(panel)
  }
  desktop.addEventListener('change', place)
  place()

  function sync() {
    if (mode !== 'summary') return
    const t = time()
    const current = timeline.find(({ moment }) => t >= moment.start && t < moment.end)
    if (current?.link === active) return
    active?.removeAttribute('aria-current')
    active = current?.link
    active?.setAttribute('aria-current', 'true')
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
    active = null
    timeline = []
    summary.setAttribute('aria-expanded', String(next === 'summary' || next === 'topic'))
    chat.setAttribute('aria-expanded', String(next === 'chat'))
    content.hidden = collapse.hidden = !next
    content.replaceChildren()
    if (next) {
      $('.watch-sheet[open]')?.close()
      sync()
    }
  }

  function close() {
    if (!mode) return
    if (panel.contains(document.activeElement)) panel.querySelector('[aria-expanded=true]').focus({ preventScroll: true })
    show(null)
  }

  function setVideo(id) {
    if (id === video) return
    close()
    video = id
    data = null
    history = []
    draft = ''
  }

  function jump(seconds) {
    const el = button('reading-time', timestamp(seconds), () => seek(seconds))
    el.setAttribute('aria-label', 'Vai a ' + timestamp(seconds))
    return el
  }

  async function load(body, target, done, retry) {
    const controller = new AbortController()
    request = controller
    const message = body.action === 'summary' ? 'Riassumo…'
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
      if (error.code === 'guide_expired') {
        data = null
        status.append(button('text-button', 'Aggiorna punti chiave', () => brief()))
      } else if (error.code !== 'no_transcript') status.append(button('text-button', 'Riprova', retry))
    } finally {
      if (request === controller) request = null
    }
  }

  function list(reopen) {
    const { level, reason } = data.clickbait
    const rating = node('div', 'reading-rating')
    rating.dataset.level = level
    rating.append(node('strong', '', 'Clickbait – ' + level), node('p', '', reason))
    content.replaceChildren(rating)

    for (const topic of data.topics) {
      const section = node('details', 'reading-topic')
      const heading = node('summary', '', topic.title)
      heading.append(glyph('down'))
      const body = node('div', 'topic-body')
      body.append(node('p', '', topic.summary))
      const moments = node('div', 'moment-list')
      for (const [i, moment] of topic.moments.entries()) {
        const link = button('moment-jump', '', () => seek(moment.start))
        if (i > 0) {
          const continuous = topic.moments[i - 1].end === moment.start
          if (continuous) link.classList.add('continues')
          link.setAttribute('aria-description', continuous ? 'Segue subito il passaggio precedente' : 'Il tema riprende dopo altri argomenti')
        }
        const track = node('span', 'moment-track')
        const stamp = node('span', 'reading-time', timestamp(moment.start))
        stamp.prepend(glyph('speaking'))
        track.append(stamp)
        link.append(track, node('span', 'moment-label', moment.label))
        moments.append(link)
        timeline.push({ moment, link })
      }
      const check = button('topic-check', 'Verifica argomento', () => verify(topic), 'verify')
      check.setAttribute('aria-label', 'Verifica argomento · ' + topic.title)
      body.append(moments, check)
      section.append(heading, body)
      content.append(section)
      if (topic === reopen) section.open = true
    }
    sync()
  }

  function brief(reopen) {
    show('summary')
    if (data) list(reopen)
    else load({ action: 'summary' }, content, result => {
      data = result
      list()
    }, () => brief())
    reveal()
  }

  function verify(topic) {
    show('topic')
    const box = node('div', 'reading-check')
    const refs = node('div', 'reading-refs')
    const ranges = topic.moments.map(({ start, end }) => [start, end])
    for (const { start, label } of topic.moments) {
      const link = jump(start)
      link.title = label
      link.setAttribute('aria-label', 'Vai a ' + timestamp(start) + ' · ' + label)
      refs.append(link)
    }
    box.append(button('reading-back', 'Punti chiave', () => brief(topic), 'back'),
      node('h3', '', topic.title), refs)
    content.append(box)
    load({ action: 'topic', ranges }, box, result => {
      if (!result.checks.length) box.append(node('p', '', 'Nessuna affermazione verificabile per questo argomento.'))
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
      box.append(node('div', 'reading-info', 'Verifica AI su estratti web · Controlla le fonti'))
    }, () => verify(topic))
  }

  function conversation() {
    show('chat')
    const box = node('div', 'reading-chat')
    const messages = node('div', 'reading-messages')
    messages.setAttribute('aria-live', 'polite')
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
    box.append(messages, form)
    content.append(box)
    messages.scrollTop = messages.scrollHeight
    reveal()
  }

  summary.onclick = () => mode === 'summary' ? close() : brief()
  chat.onclick = () => mode === 'chat' ? close() : conversation()
  collapse.onclick = close
  return { setVideo, close }
}
