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
    if (!content.hidden && current?.isSummary()) return close()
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

function createGuide(api, item, desktop, watchedButton, seek, reveal) {
  const video = item.id
  const root = node('div', 'reading-guide')
  const content = node('div', 'reading-body')
  const watched = watchedButton(item)
  root.append(content, watched)
  let data, request, mode, active, timeline = []
  let position

  function sync(seconds = position) {
    position = seconds
    if (mode !== 'summary' || seconds == null) return
    const current = timeline.find(({ moment }) => seconds >= moment.start && seconds < moment.end)
    if (current?.link === active) return
    active?.removeAttribute('aria-current')
    active = current?.link
    active?.setAttribute('aria-current', 'true')
  }

  function show(next) {
    request?.abort()
    request = null
    active = null
    timeline = []
    mode = next
    content.replaceChildren()
    content.scrollTop = 0
    root.classList.toggle('has-summary', next === 'summary' && !!data)
  }

  function attachPlayer(playerSeek, playerReveal, seconds) {
    seek = playerSeek
    reveal = playerReveal
    if (mode !== 'summary') brief()
    sync(seconds)
    const section = content.querySelector('.reading-topic[open]')
    if (section) keepChapterVisible(section)
  }

  function jump(seconds) {
    const el = button('reading-time', timestamp(seconds), () => seek(seconds))
    el.setAttribute('aria-label', 'Vai a ' + timestamp(seconds))
    return el
  }

  async function load(body, target, done, retry, progress) {
    const controller = new AbortController()
    request = controller
    const message = body.action === 'summary' ? 'Riassumo…' : 'Individuo i fatti nei sottotitoli…'
    const status = node('div', 'reading-note', message)
    status.setAttribute('role', 'status')
    status.prepend(glyph('loading'))
    const apify = node('div', 'apify-notice')
    apify.setAttribute('role', 'status')
    target.prepend(apify)
    target.append(status)
    reveal()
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
      if (request === controller) request = null
    }
  }

  function keepChapterVisible(section) {
    if (!section.open || !section.isConnected) return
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
      // Keep chapters exclusive within this guide, independently of other views.
      for (const other of content.querySelectorAll('.reading-topic[open]')) {
        if (other !== section) other.open = false
      }
      keepChapterVisible(section)
    }
    return section
  }

  function brief(reopen) {
    show('summary')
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
      if (data.captionsUntil) {
        const coverage = node('div', 'reading-note', 'Sintesi parziale · Sottotitoli disponibili fino a ' + timestamp(data.captionsUntil) + '.')
        coverage.setAttribute('role', 'status')
        rating.before(coverage)
      }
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
      root.classList.add('has-summary')
      sync()
    }
    if (data) {
      finish(data)
      reveal()
    } else load({ action: 'summary' }, content, finish, () => brief(), progress)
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
    }, () => verify(topic), (event, status) => {
      if (event.type !== 'claims') return
      status.replaceChildren(glyph('loading'), 'Cerco riscontri sul web…')
      for (const item of event.claims) pending.set(key(item), showClaim(item))
    })
  }

  return { root, brief, sync, attachPlayer, close: () => show(null), isSummary: () => mode === 'summary' }
}
