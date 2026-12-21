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

function sourceLink(source) {
  const link = node('a', 'reading-source', source.title + ' ↗')
  link.href = source.url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

export function createReading(api, desktop, audio, { seek, watchedButton, playMoment }) {
  const panel = $('#reading')
  const content = $('#reading-content')
  const summary = $('#in-brief')
  const collapse = $('#close-reading')
  const rail = $('#watch-rail')
  const dialog = $('#brief-dialog')
  const preview = $('#brief-preview')
  let playing, current, browsing

  function place() {
    if (desktop.matches) rail.prepend(panel)
    else $('#comment-preview').before(panel)
  }
  desktop.addEventListener('change', place)
  place()

  function reveal() {
    if (desktop.matches && !$('#player').classList.contains('cinema')) rail.scrollTop = 0
    else panel.scrollIntoView({ block: 'nearest' })
  }

  function display(open) {
    summary.setAttribute('aria-expanded', String(open))
    content.hidden = collapse.hidden = !open
    if (open) $('.watch-sheet[open]')?.close()
  }

  function close() {
    if (content.hidden) return
    if (panel.contains(document.activeElement)) summary.focus({ preventScroll: true })
    current?.close()
    display(false)
  }

  function setVideo(item, isMusic) {
    if (playing && playing.id === item?.id && !isMusic) return
    close()
    playing = isMusic ? null : item
    current = null
    content.replaceChildren()
    panel.hidden = !playing
  }

  function sync() {
    if (!content.hidden) current?.sync(Math.floor(audio.currentTime || 0))
  }
  audio.addEventListener('timeupdate', sync)
  audio.addEventListener('seeked', sync)

  function clearPreview() {
    browsing?.close()
    browsing = null
    preview.replaceChildren()
  }

  const cover = $('#brief-cover')
  cover.onerror = () => { cover.hidden = true }

  function openPreview(item, thumbnail) {
    clearPreview()
    $('#brief-feedback').textContent = ''
    cover.hidden = !thumbnail
    if (thumbnail) cover.src = thumbnail
    else cover.removeAttribute('src')
    $('#brief-title').textContent = item.title || 'Video YouTube'
    $('#brief-author').textContent = item.author || ''
    const guide = createGuide(api, item, desktop, watchedButton, seconds => {
      if (guide !== browsing) return
      // Move the live guide, including an unfinished stream and open chapters.
      browsing = null
      dialog.close()
      playMoment(item, seconds)
      current?.close()
      current = guide
      panel.hidden = false
      content.replaceChildren(guide.root)
      display(true)
      guide.attachPlayer(seek, reveal, seconds)
    }, () => {})
    browsing = guide
    preview.replaceChildren(guide.root)
    dialog.showModal()
    guide.brief()
  }

  dialog.addEventListener('close', () => {
    if (!dialog.open) clearPreview()
  })
  summary.onclick = () => {
    if (!playing) return
    if (!content.hidden) return close()
    if (!current) {
      current = createGuide(api, playing, desktop, watchedButton, seek, reveal)
      content.append(current.root)
    }
    display(true)
    current.brief()
    sync()
  }
  collapse.onclick = close
  return { setVideo, close, openPreview }
}

let panelId = 0

function createGuide(api, item, desktop, watchedButton, seek, reveal) {
  const video = item.id
  const root = node('div', 'reading-guide')
  const content = node('div', 'reading-body')
  const chapterGroup = 'reading-chapters-' + ++panelId
  const watched = watchedButton(item)
  root.append(content, watched)
  const requests = new Set()
  let data, active, timeline = []
  let position

  function sync(seconds = position) {
    position = seconds
    if (seconds == null) return
    const current = timeline.find(({ moment }) => seconds >= moment.start && seconds < moment.end)
    if (current?.link === active) return
    active?.removeAttribute('aria-current')
    active = current?.link
    active?.setAttribute('aria-current', 'true')
  }

  function close() {
    for (const controller of requests) controller.abort()
    requests.clear()
    active = null
    timeline = []
    content.replaceChildren()
    content.scrollTop = 0
    root.classList.toggle('has-summary', false)
  }

  function attachPlayer(playerSeek, playerReveal, seconds) {
    seek = playerSeek
    reveal = playerReveal
    sync(seconds)
    // Streamed timestamps are clickable before the final ranges arrive.
    const section = content.querySelector(active
      ? '.reading-topic:has([aria-current])'
      : `.reading-topic:has(.moment-jump[data-start="${seconds}"])`)
    if (section) keepChapterVisible(section)
  }

  function jump(seconds) {
    const el = button('reading-time', timestamp(seconds), () => seek(seconds), 'play')
    el.setAttribute('aria-label', 'Vai a ' + timestamp(seconds))
    return el
  }

  async function load(body, target, done, retry, progress) {
    const controller = new AbortController()
    requests.add(controller)
    const message = body.action === 'summary' ? 'Riassumo…' : 'Verifico questa affermazione…'
    const status = node('div', 'reading-note', message)
    status.setAttribute('role', 'status')
    status.prepend(glyph('loading'))
    const apify = node('div', 'apify-notice')
    apify.setAttribute('role', 'status')
    target.prepend(apify)
    target.append(status)
    if (body.action === 'summary') reveal()
    try {
      const onUpdate = event => {
        if (controller.signal.aborted) return
        if (event.type === 'apify') apify.textContent = 'Apify · Richiesta di trascrizione inviata'
        else progress?.(event, status)
      }
      const result = await api('/videos/' + video + '/reading', { method: 'POST', body, signal: controller.signal, onUpdate })
      if (controller.signal.aborted) return
      done(result)
      status.remove()
    } catch (error) {
      if (controller.signal.aborted) return
      status.hidden = false
      status.className = 'reading-note'
      status.removeAttribute('aria-label')
      status.replaceChildren(error.status ? error.message : 'Connessione interrotta.')
      if (error.code === 'guide_expired') {
        data = null
        status.append(button('text-button', 'Aggiorna punti chiave', () => brief()))
      } else status.append(button('text-button', 'Riprova', retry))
    } finally {
      requests.delete(controller)
    }
  }

  function keepChapterVisible(section) {
    if (!section.isConnected) return
    const player = $('#player')
    const modal = root.closest('dialog')
    const scroller = modal ? content : desktop.matches && !player.classList.contains('cinema') ? $('#watch-rail') : player
    if (!scroller) return
    const frame = scroller.getBoundingClientRect()
    const stage = $('#stage')
    const pinned = !modal && !desktop.matches && stage && getComputedStyle(stage).position === 'sticky'
    const top = (pinned ? stage.getBoundingClientRect().bottom : frame.top) + 4
    const bounds = section.getBoundingClientRect()
    if (bounds.top < top || bounds.bottom > frame.bottom) {
      scroller.scrollTop += Math.min(bounds.top - top, bounds.bottom - frame.bottom + 8)
    }
  }

  function chapter(topic) {
    const section = node('details', 'reading-topic')
    section.name = chapterGroup
    const heading = node('summary', '', topic.title)
    heading.append(glyph('down'))
    const actions = node('div', 'topic-actions')
    section.append(heading, node('p', 'topic-summary', topic.summary), actions)
    section.ontoggle = () => {
      if (section.open) keepChapterVisible(section)
    }

    // Keep the selected tab and any results when the chapter closes.
    actions.setAttribute('role', 'group')
    actions.setAttribute('aria-label', topic.title)
    let activePanel
    const collapse = button('topic-collapse', '', () => {
      actions.querySelector('[aria-expanded=true]')?.focus({ preventScroll: true })
      activePanel?.(false)
    }, 'down')
    collapse.hidden = true
    collapse.setAttribute('aria-label', 'Chiudi dettagli · ' + topic.title)
    function tab(name, label, panel) {
      panel.id = 'topic-panel-' + ++panelId
      panel.hidden = true
      function setOpen(open) {
        control.setAttribute('aria-expanded', String(open))
        panel.hidden = !open
        collapse.hidden = !open
        activePanel = open ? setOpen : null
      }
      const control = button(name, label, () => {
        const opening = panel.hidden
        activePanel?.(false)
        if (opening) {
          setOpen(true)
          keepChapterVisible(section)
        }
      })
      const count = node('span', 'topic-count')
      control.append(count)
      control.setAttribute('aria-expanded', 'false')
      control.setAttribute('aria-controls', panel.id)
      actions.append(control)
      section.append(panel)
      function ready(total) {
        count.textContent = String(total)
        control.disabled = false
      }
      return { control, ready, setOpen }
    }

    const facts = node('div', 'reading-check')
    const factTab = tab('topic-facts', 'Fatti', facts)
    factTab.control.disabled = true
    const moments = node('div', 'moment-list')
    const times = tab('topic-times', 'Minutaggi', moments)
    times.ready(topic.moments.length)
    actions.append(collapse)
    actions.onkeydown = event => {
      if (event.target === collapse || !['ArrowLeft', 'ArrowRight'].includes(event.key) || factTab.control.disabled) return
      event.preventDefault()
      const next = event.target === times.control ? factTab.control : times.control
      next.focus()
      if (next.getAttribute('aria-expanded') !== 'true') next.click()
    }
    for (const moment of topic.moments) {
      const link = button('moment-jump', '', () => seek(moment.start))
      link.dataset.start = moment.start
      const track = node('span', 'moment-track')
      const stamp = node('span', 'reading-time', timestamp(moment.start))
      stamp.prepend(glyph('speaking'))
      track.append(stamp)
      link.append(track, node('span', 'moment-label', moment.label))
      moments.append(link)
    }
    function finish(final) {
      const items = final.facts ?? []
      factTab.ready(items.length)
      if (!items.length) facts.append(node('p', 'no-facts', 'Nessun fatto verificabile individuato in questo capitolo.'))
      for (const item of items) facts.append(factRow(item))
    }
    return { section, preview: topic, finish, showTimes: times.setOpen }
  }

  function brief() {
    close()
    const rating = node('details', 'reading-rating')
    const toggle = node('summary', '')
    const controls = node('span', 'rating-controls')
    const levelText = node('strong', '')
    const source = node('small', 'summary-source')
    const explanation = node('p', '')
    controls.append(levelText, node('span', 'rating-why', 'Perché?'), node('span', 'rating-hide', 'Nascondi'))
    toggle.append(controls, source)
    rating.append(toggle, explanation)
    const overview = node('p', 'reading-overview')
    rating.hidden = overview.hidden = true
    content.append(rating, overview)
    const sections = []
    function showRating({ level, reason }, summarySource) {
      rating.hidden = false
      rating.dataset.level = level
      levelText.textContent = 'Clickbait – ' + level
      source.textContent = summarySource ? 'Sunto di ' + summarySource : ''
      explanation.textContent = reason
    }
    function showOverview(text) {
      overview.textContent = text
      overview.hidden = !text
    }
    function progress(event, status) {
      if (event.type === 'clickbait') showRating(event.clickbait, event.summarySource)
      if (event.type === 'overview') showOverview(event.overview)
      if (event.type === 'topic') {
        const entry = chapter(event.topic)
        sections.push(entry)
        status.before(entry.section)
      }
      if (!status.classList.contains('reading-progress')) {
        status.classList.add('reading-progress')
        status.setAttribute('aria-label', 'Analisi in corso')
        status.replaceChildren(glyph('loading'))
      }
    }
    function finish(result) {
      data = result
      if (data.captionsUntil) {
        const coverage = node('div', 'reading-note', 'Sintesi parziale · Sottotitoli disponibili fino a ' + timestamp(data.captionsUntil) + '.')
        coverage.setAttribute('role', 'status')
        rating.before(coverage)
      }
      showRating(data.clickbait, data.summarySource)
      showOverview(data.overview)
      // Preserve focus, open state and scroll while filling in the final ranges.
      for (const [i, topic] of data.topics.entries()) {
        let entry = sections[i]
        if (!entry) {
          entry = chapter(topic)
          content.append(entry.section)
        } else {
          const { preview, section } = entry
          if (preview.title !== topic.title || preview.summary !== topic.summary ||
            preview.moments.length !== topic.moments.length ||
            preview.moments.some((m, j) => m.start !== topic.moments[j].start || m.label !== topic.moments[j].label)) {
            entry = chapter(topic)
            section.replaceWith(entry.section)
            entry.section.open = section.open
            if (section.querySelector('[aria-expanded=true]')) entry.showTimes(true)
          }
        }
        entry.finish(topic)
        const links = entry.section.querySelectorAll('.moment-jump')
        for (const [j, moment] of topic.moments.entries()) {
          const link = links[j]
          if (j > 0) {
            const continuous = topic.moments[j - 1].end === moment.start
            link.classList.toggle('continues', continuous)
            link.setAttribute('aria-description', continuous ? 'Segue subito il passaggio precedente' : 'Il tema riprende dopo altri argomenti')
          }
          timeline.push({ moment, link })
        }
      }
      for (const extra of sections.slice(data.topics.length)) extra.section.remove()
      root.classList.add('has-summary')
      sync()
    }
    if (data) {
      finish(data)
      reveal()
    } else load({ action: 'summary' }, content, finish, () => brief(), progress)
  }

  function factRow(fact) {
    const part = node('div', 'checked-claim')
    const claim = node('p', 'claim', fact.claim)
    const result = node('div', 'fact-result')
    const check = button('verify-fact', 'Verifica', verify)
    check.setAttribute('aria-label', 'Verifica · ' + fact.claim)
    part.append(claim, jump(fact.start), check, result)
    function verify() {
      check.hidden = true
      result.replaceChildren()
      load({ action: 'fact', factId: fact.id }, result, showResult, verify)
    }
    function showResult({ checks }) {
      const [item] = checks
      if (item) {
        const verdict = node('strong', 'verdict ' + item.verdict, verdicts[item.verdict])
        verdict.prepend(glyph('verify'))
        result.append(verdict, node('p', '', item.reason))
        if (item.evidence.length) {
          const sources = node('details', 'claim-sources')
          const grouped = new Map()
          for (const source of item.evidence) {
            if (!grouped.has(source.url)) grouped.set(source.url, [])
            grouped.get(source.url).push(source)
          }
          const count = grouped.size
          const heading = node('summary', '', count === 1 ? '1 fonte' : count + ' fonti')
          heading.append(glyph('down'))
          sources.append(heading)
          for (const excerpts of grouped.values()) {
            sources.append(sourceLink(excerpts[0]))
            for (const excerpt of excerpts) sources.append(node('blockquote', '', excerpt.quote))
          }
          result.append(sources)
        }
      } else {
        result.append(node('p', 'no-facts', 'Non ho potuto verificare questa frase nel contesto del video.'))
      }
      const footer = node('div', 'reading-info')
      if (item) footer.append('Verifica AI su estratti web')
      footer.append(button('text-button', 'Ripeti verifica', verify, 'refresh'))
      result.append(footer)
    }
    return part
  }

  return { root, brief, sync, attachPlayer, close }
}
