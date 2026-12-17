import { glyph } from './icons.js'

const $ = selector => document.querySelector(selector)
const unavailable = {
  music: 'Riassunto non disponibile per i video musicali.',
  unknown_category: 'Riassunto non disponibile. Categoria del video sconosciuta.',
  no_transcript: 'Riassunto non disponibile. Mancano i sottotitoli.',
  caption_fetch: 'Riassunto non disponibile. Non riesco a leggere i sottotitoli.',
  caption_limit: 'Riassunto non disponibile. YouTube limita temporaneamente l’accesso ai sottotitoli.'
}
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

function sourceLink(source) {
  const link = node('a', 'reading-source', source.title + ' ↗')
  link.href = source.url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

export function createReading(api, desktop, audio, seek) {
  const panel = $('#reading')
  const tabs = $('.reading-tabs')
  const notice = node('div', 'reading-status')
  notice.setAttribute('role', 'status')
  panel.prepend(notice)
  const content = $('#reading-content')
  const summary = $('#in-brief')
  const chat = $('#ask-video')
  const collapse = $('#close-reading')
  const rail = $('#watch-rail')
  let video, data, request, mode, active, timeline = [], history = [], draft = ''
  let autoOpen = false, music = false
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
    if (desktop.matches && !$('#player').classList.contains('cinema')) rail.scrollTop = 0
    else panel.scrollIntoView({ block: 'nearest' })
  }

  function display(next) {
    mode = next
    summary.setAttribute('aria-expanded', String(next === 'summary' || next === 'topic'))
    chat.setAttribute('aria-expanded', String(next === 'chat'))
    content.hidden = collapse.hidden = !next
  }

  function show(next) {
    request?.abort()
    request = null
    active = null
    timeline = []
    display(next)
    content.replaceChildren()
    if (next) {
      $('.watch-sheet[open]')?.close()
      sync()
    }
  }

  function close() {
    // Opening the queue can collapse the panel while captions are still being checked.
    autoOpen = false
    if (!mode) return
    if (panel.contains(document.activeElement)) panel.querySelector('[aria-expanded=true]').focus({ preventScroll: true })
    show(null)
  }

  function setVideo(id, isMusic) {
    if (id === video && music === Boolean(isMusic)) return
    show(null)
    panel.hidden = !id
    video = id
    music = Boolean(isMusic)
    data = null
    history = []
    draft = ''
    if (!video) return
    if (music) explain('music')
    else checkCaptions()
  }

  function checkCaptions() {
    data = null
    autoOpen = true
    tabs.hidden = true
    notice.hidden = false
    notice.textContent = 'Controllo i sottotitoli…'
    brief(null, true)
  }

  function explain(reason) {
    show(null)
    tabs.hidden = true
    notice.hidden = false
    notice.textContent = unavailable[reason] || 'Riassunto al momento non disponibile.'
    if (!['music', 'no_transcript', 'unknown_category'].includes(reason)) {
      notice.append(button('text-button', 'Riprova', checkCaptions))
    }
  }

  function available() {
    notice.hidden = true
    tabs.hidden = false
    if (autoOpen) display('summary')
  }

  function jump(seconds) {
    const el = button('reading-time', timestamp(seconds), () => seek(seconds))
    el.setAttribute('aria-label', 'Vai a ' + timestamp(seconds))
    return el
  }

  async function load(body, target, done, retry, progress) {
    const controller = new AbortController()
    request = controller
    const message = body.action === 'summary' ? 'Riassumo…'
      : body.action === 'chat' ? 'Cerco nel video…' : 'Cerco riscontri sul web…'
    const status = node('div', 'reading-note', message)
    status.setAttribute('role', 'status')
    status.prepend(glyph('loading'))
    target.append(status)
    if (!body.automatic) reveal()
    try {
      const onUpdate = progress && (event => {
        if (!controller.signal.aborted) progress(event, status)
      })
      const result = await api('/videos/' + video + '/reading', { method: 'POST', body, signal: controller.signal, onUpdate })
      if (controller.signal.aborted) return
      if (body.automatic && result?.skipped) {
        explain(result.reason)
        return
      }
      done(result)
      status.remove()
    } catch (error) {
      if (controller.signal.aborted) return
      if (['no_transcript', 'caption_fetch', 'caption_limit'].includes(error.code) ||
          (body.action === 'summary' && error.status === 422) || (body.automatic && tabs.hidden)) {
        explain(error.code)
        return
      }
      status.hidden = false
      status.className = 'reading-note'
      status.removeAttribute('aria-label')
      status.replaceChildren(error.status ? error.message : 'Connessione interrotta.')
      if (error.code === 'guide_expired') {
        data = null
        status.append(button('text-button', 'Aggiorna punti chiave', () => brief()))
      } else status.append(button('text-button', 'Riprova', retry))
    } finally {
      if (request === controller) request = null
    }
  }

  function keepChapterVisible(section) {
    if (!section.open || !section.isConnected) return
    const player = $('#player')
    const scroller = desktop.matches && !player.classList.contains('cinema') ? rail : player
    if (!scroller) return
    const frame = scroller.getBoundingClientRect()
    const stage = $('#stage')
    const pinned = !desktop.matches && stage && getComputedStyle(stage).position === 'sticky'
    const top = (pinned ? stage.getBoundingClientRect().bottom : frame.top) + 4
    const bounds = section.getBoundingClientRect()
    if (bounds.top < top || bounds.bottom > frame.bottom) {
      scroller.scrollTop += Math.min(bounds.top - top, bounds.bottom - frame.bottom + 8)
    }
  }

  function chapter(topic) {
    const section = node('details', 'reading-topic')
    section.setAttribute('name', 'reading-topics')
    const heading = node('summary', '', topic.title)
    heading.append(glyph('down'))
    const body = node('div', 'topic-body')
    body.append(node('p', '', topic.summary))
    const moments = node('div', 'moment-list')
    for (const moment of topic.moments) {
      const link = button('moment-jump', '', () => seek(moment.start))
      const track = node('span', 'moment-track')
      const stamp = node('span', 'reading-time', timestamp(moment.start))
      stamp.prepend(glyph('speaking'))
      track.append(stamp)
      link.append(track, node('span', 'moment-label', moment.label))
      moments.append(link)
    }
    body.append(moments)
    section.append(heading, body)
    section.ontoggle = () => {
      if (!section.open || !section.isConnected) return
      // Older browsers do not support exclusive groups via details[name].
      for (const other of content.querySelectorAll('.reading-topic[open]')) {
        if (other !== section) other.open = false
      }
      keepChapterVisible(section)
    }
    return section
  }

  function brief(reopen, automatic = false) {
    // Keep both tabs hidden until the server has usable non-music captions.
    // A background response must not scroll the player or close an open sheet.
    if (!automatic) show('summary')
    const rating = node('details', 'reading-rating')
    const toggle = node('summary', '')
    const levelText = node('strong', '')
    const explanation = node('p', '')
    toggle.append(levelText, node('span', 'rating-why', 'Perché?'), node('span', 'rating-hide', 'Nascondi'))
    rating.append(toggle, explanation)
    const overview = node('p', 'reading-overview')
    rating.hidden = overview.hidden = true
    content.append(rating, overview)
    const sections = []
    function showRating({ level, reason }) {
      rating.hidden = false
      rating.dataset.level = level
      levelText.textContent = 'Clickbait – ' + level
      explanation.textContent = reason
    }
    function showOverview(text) {
      overview.textContent = text
      overview.hidden = !text
    }
    function progress(event, status) {
      if (event.type === 'clickbait') showRating(event.clickbait)
      if (event.type === 'ready') {
        available()
        return
      }
      if (event.type === 'overview') showOverview(event.overview)
      if (event.type === 'topic') {
        const section = chapter(event.topic)
        sections.push({ section, preview: event.topic })
        status.before(section)
      }
      if (!status.classList.contains('reading-progress')) {
        status.classList.add('reading-progress')
        status.setAttribute('aria-label', 'Analisi in corso')
        status.replaceChildren(glyph('loading'))
      }
    }
    function finish(result) {
      data = result
      if (automatic) available()
      showRating(data.clickbait)
      showOverview(data.overview)
      // Preserve focus, open state and scroll while filling in the final ranges.
      for (const [i, topic] of data.topics.entries()) {
        const { section: existing, preview } = sections[i] || {}
        let section = existing
        if (!section) {
          section = chapter(topic)
          content.append(section)
        } else if (preview.title !== topic.title || preview.summary !== topic.summary ||
          preview.moments.length !== topic.moments.length ||
          preview.moments.some((m, j) => m.start !== topic.moments[j].start || m.label !== topic.moments[j].label)) {
          section = chapter(topic)
          existing.replaceWith(section)
          section.open = existing.open
        }
        if (topic.canVerify) {
          const check = button('topic-check', 'Verifica argomento', () => verify(topic), 'verify')
          check.setAttribute('aria-label', 'Verifica argomento · ' + topic.title)
          section.querySelector('.topic-body').append(check)
        }
        const links = section.querySelectorAll('.moment-jump')
        for (const [j, moment] of topic.moments.entries()) {
          const link = links[j]
          if (j > 0) {
            const continuous = topic.moments[j - 1].end === moment.start
            link.classList.toggle('continues', continuous)
            link.setAttribute('aria-description', continuous ? 'Segue subito il passaggio precedente' : 'Il tema riprende dopo altri argomenti')
          }
          timeline.push({ moment, link })
        }
        if (topic === reopen) section.open = true
      }
      for (const extra of sections.slice(data.topics.length)) extra.section.remove()
      sync()
    }
    if (data) finish(data)
    else load({ action: 'summary', automatic }, content, finish, () => brief(), progress)
    if (!automatic) reveal()
  }

  function verify(topic) {
    show('topic')
    const box = node('div', 'reading-check')
    const ranges = topic.moments.map(({ start, end }) => [start, end])
    box.append(button('reading-back', 'Punti chiave', () => brief(topic), 'back'),
      node('h3', '', topic.title))
    content.append(box)
    const pending = new Map()
    const key = item => item.start + ':' + item.claim
    function showClaim(item) {
      const part = node('div', 'checked-claim')
      const claim = node('p', 'claim', item.claim)
      claim.prepend(jump(item.start), ' ')
      part.append(claim)
      box.append(part)
      return part
    }
    load({ action: 'topic', ranges }, box, result => {
      if (!pending.size && !result.checks.length) {
        box.append(node('p', '', 'Nessuna affermazione verificabile per questo argomento.'))
      }
      for (const item of result.checks) {
        const part = pending.get(key(item)) ?? showClaim(item)
        pending.delete(key(item))
        const verdict = node('strong', 'verdict ' + item.verdict, verdicts[item.verdict])
        verdict.prepend(glyph('verify'))
        part.append(verdict, node('p', '', item.reason))
        for (const source of item.evidence) {
          part.append(sourceLink(source), node('blockquote', '', source.quote))
        }
      }
      for (const part of pending.values()) part.append(node('strong', 'verdict', 'Esclusa dalla verifica'))
      if (result.checks.length) box.append(node('div', 'reading-info', 'Verifica AI su estratti web · Controlla le fonti'))
    }, () => verify(topic), event => {
      if (event.type !== 'claims') return
      for (const item of event.claims) pending.set(key(item), showClaim(item))
    })
  }

  function conversation() {
    show('chat')
    const box = node('div', 'reading-chat')
    const messages = node('div', 'reading-messages')
    messages.setAttribute('aria-live', 'polite')
    function answer(response, entry) {
      response.classList.remove('streaming')
      response.textContent = entry.answer
      if (entry.starts.length) {
        const refs = node('div', 'reading-refs')
        refs.append(...entry.starts.map(jump))
        response.append(refs)
      }
      if (entry.sources?.length) {
        const sources = node('div', 'reading-sources')
        sources.append(node('strong', '', 'Fonti web'), ...entry.sources.map(sourceLink))
        response.append(sources)
      }
    }
    for (const entry of history) {
      const response = node('div', 'reading-answer')
      answer(response, entry)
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
        messages.querySelectorAll('.pending, .reading-note').forEach(el => el.remove())
        const prompt = node('p', 'reading-question pending', question)
        const response = node('div', 'reading-answer pending')
        messages.append(prompt, response)
        input.disabled = send.disabled = true
        input.value = ''
        const follow = () => messages.scrollHeight - messages.clientHeight - messages.scrollTop < 36
        load(body, messages, result => {
          const bottom = follow()
          history = [...history.slice(-11), { question, ...result }]
          draft = ''
          prompt.classList.remove('pending')
          response.classList.remove('pending')
          answer(response, result)
          if (messages.querySelectorAll('.reading-question').length > 12) {
            messages.firstChild.remove()
            messages.firstChild.remove()
          }
          if (bottom) messages.scrollTop = messages.scrollHeight
        }, ask, (event, status) => {
          if (event.type === 'searching') {
            status.replaceChildren(glyph('loading'), 'Ricerca sul web…')
            return
          }
          if (event.type !== 'answer') return
          const bottom = follow()
          status.hidden = true
          response.classList.add('streaming')
          response.textContent += event.delta
          if (bottom) messages.scrollTop = messages.scrollHeight
        }).finally(() => {
          input.disabled = send.disabled = false
          input.value = draft
          if (response.classList.contains('pending')) response.remove()
        })
        messages.scrollTop = messages.scrollHeight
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
