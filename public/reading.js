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
    const el = button('reading-time', timestamp(seconds), () => seek(seconds))
    el.setAttribute('aria-label', 'Vai a ' + timestamp(seconds))
    return el
  }

  async function load(body, target, done, retry, progress) {
    const controller = new AbortController()
    requests.add(controller)
    const message = body.action === 'summary' ? 'Riassumo…' : 'Individuo i fatti nei sottotitoli…'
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
    const section = node('section', 'reading-topic')
    const actions = node('div', 'topic-actions')
    section.append(node('h3', '', topic.title), node('p', 'topic-summary', topic.summary), actions)

    // Each topic owns its two panels. Switching panels leaves a running
    // verification and its results in place until the guide is closed.
    let activePanel
    function disclosure(name, label, icon, panel, onFirstOpen) {
      panel.id = 'topic-panel-' + ++panelId
      panel.hidden = true
      function setOpen(open) {
        control.setAttribute('aria-expanded', String(open))
        panel.hidden = !open
        activePanel = open ? setOpen : null
        if (open && onFirstOpen) {
          onFirstOpen()
          onFirstOpen = null
        }
      }
      const control = button(name, label, () => {
        const opening = panel.hidden
        activePanel?.(false)
        if (opening) {
          setOpen(true)
          keepChapterVisible(section)
        }
      }, icon)
      control.append(glyph('down'))
      control.setAttribute('aria-label', label + ' · ' + topic.title)
      control.setAttribute('aria-expanded', 'false')
      control.setAttribute('aria-controls', panel.id)
      actions.append(control)
      section.append(panel)
      return setOpen
    }

    const moments = node('div', 'moment-list')
    const count = topic.moments.length
    const showTimes = disclosure('topic-times', count === 1 ? '1 minutaggio' : count + ' minutaggi', 'clock', moments)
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
      if (!final.canVerify) return
      const box = node('div', 'reading-check')
      disclosure('topic-check', 'Verifica fatti', 'verify', box, () => verify(final, box))
    }
    return { section, preview: topic, finish, showTimes }
  }

  function brief() {
    close()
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
      showRating(data.clickbait)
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

  function verify(topic, box) {
    box.replaceChildren()
    const ranges = topic.moments.map(({ start, end }) => [start, end])
    const retry = () => verify(topic, box)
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
        if (item.evidence.length) {
          const sources = node('details', 'claim-sources')
          const count = new Set(item.evidence.map(source => source.url)).size
          const heading = node('summary', '', count === 1 ? '1 fonte' : count + ' fonti')
          heading.append(glyph('down'))
          sources.append(heading)
          for (const source of item.evidence) {
            sources.append(sourceLink(source), node('blockquote', '', source.quote))
          }
          part.append(sources)
        }
      }
      for (const part of pending.values()) part.append(node('strong', 'verdict', 'Esclusa dalla verifica'))
      const footer = node('div', 'reading-info')
      if (result.checks.length) footer.append('Verifica AI su estratti web')
      footer.append(button('text-button', 'Ripeti verifica', retry, 'refresh'))
      box.append(footer)
    }, retry, (event, status) => {
      if (event.type !== 'claims') return
      status.replaceChildren(glyph('loading'), 'Cerco riscontri sul web…')
      for (const item of event.claims) pending.set(key(item), showClaim(item))
    })
  }

  return { root, brief, sync, attachPlayer, close }
}
