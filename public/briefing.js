import { glyph } from './icons.js'

const date = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const verdicts = { confirmed: 'Confermata', partial: 'Conferma parziale', false: 'Smentita', unknown: 'Prove insufficienti' }

export function briefingView({ api, list, node, avatar, playItem, openChannel, durationText, notify }) {
  const box = node('section', 'briefing')
  const toolbar = node('div', 'brief-tools')
  const status = node('p', 'brief-status')
  status.setAttribute('role', 'status')
  const notice = node('p', 'apify-notice')
  const panel = node('section', 'brief-panel')
  panel.id = 'brief-channels'
  const content = node('div', 'brief-content')
  const results = node('div', 'brief-results')
  const sources = node('div', 'brief-sources')
  const feedback = node('p', 'status')
  feedback.setAttribute('role', 'status')
  let data, timer, request = 0, search = 0, mode = 'topic', matches = [], category = '', tag = ''

  function button(label, click, icon, style = '') {
    const el = node('button', style, label)
    el.type = 'button'
    if (icon) el.prepend(glyph(icon))
    el.onclick = click
    return el
  }

  const filters = node('nav', 'brief-filters')
  filters.setAttribute('aria-label', 'Macroargomenti')
  function filterEdges() {
    filters.classList.toggle('more-right', filters.scrollLeft + filters.clientWidth < filters.scrollWidth - 1)
    filters.classList.toggle('more-left', filters.scrollLeft > 1)
  }
  filters.onscroll = filterEdges
  const observer = new ResizeObserver(filterEdges)
  const recordings = node('details', 'brief-recordings')
  const manage = button('Canali', togglePanel, 'plus', 'brief-manage')
  manage.setAttribute('aria-controls', panel.id)
  toolbar.append(filters, manage)
  box.append(toolbar, status, notice, panel, content)

  function togglePanel() {
    showPanel(panel.hidden)
    if (!data?.channels.length) renderFeed()
    if (data) renderStatus()
  }

  function showPanel(open) {
    panel.hidden = !open
    manage.setAttribute('aria-expanded', String(open))
    manage.replaceChildren(glyph(open ? 'close' : 'plus'), 'Canali' + (data?.channels.length ? ' · ' + data.channels.length : ''))
  }
  showPanel(false)

  const form = node('form', 'brief-find')
  const input = node('input')
  input.type = 'search'
  input.required = true
  input.maxLength = 200
  input.autocomplete = 'off'
  const submit = node('button', 'button accent', 'Cerca')
  submit.type = 'submit'
  form.append(input, submit)
  const modes = node('div', 'brief-modes')
  const topic = button('Suggerisci per tema', () => choose('topic'))
  const direct = button('Cerca canale', () => choose('channel'))
  modes.append(topic, direct)
  function choose(value) {
    mode = value
    search++
    matches = []
    feedback.textContent = input.value = ''
    results.replaceChildren()
    submit.disabled = false
    topic.setAttribute('aria-pressed', String(mode === 'topic'))
    direct.setAttribute('aria-pressed', String(mode === 'channel'))
    input.placeholder = mode === 'topic' ? 'Es. geopolitica, scienza…' : 'Nome, @handle o link YouTube'
    input.setAttribute('aria-label', mode === 'topic' ? 'Tema da cercare su YouTube' : 'Nome, handle o link del canale')
  }
  choose(mode)
  const intro = node('p', 'muted', 'Solo i canali che aggiungi alimentano la rassegna. Le tue iscrizioni YouTube restano invariate.')
  const privacy = node('p', 'muted', 'All’inizio includo fino a 3 video degli ultimi 7 giorni per canale. Ogni 30 minuti il server controlla i nuovi video. Usa Chiedi con il tuo account YouTube, il modello configurato e fonti web. Se servono sottotitoli, i servizi esterni, incluso Apify, possono ricevere il link del video pubblico.')
  panel.append(node('h2', '', 'Aggiungi una fonte'), intro, modes, form, feedback, results, sources, recordings, privacy)
  form.onsubmit = async event => {
    event.preventDefault()
    const token = ++search
    matches = []
    results.replaceChildren()
    submit.disabled = true
    feedback.textContent = 'Cerco su YouTube…'
    try {
      const result = await api('/briefing/find?' + new URLSearchParams({ q: input.value, mode }))
      if (search !== token) return
      matches = result.channels
      feedback.textContent = matches.length ? '' : 'Nessun canale trovato. Prova un nome o un link.'
      renderChannels()
    } catch (error) {
      if (search === token) feedback.textContent = error.message
    } finally {
      if (search === token) submit.disabled = false
    }
  }

  function channelRow(channel, selected) {
    const row = node('div', 'brief-channel')
    const name = button('', () => openChannel(channel), null, 'brief-name')
    const copy = node('span')
    copy.append(node('strong', '', channel.name))
    const hint = selected ? channel.error || channel.handle : channel.examples?.join(' · ') || channel.handle
    if (hint) copy.append(node('small', '', hint))
    name.append(avatar(channel, channel.name), copy)
    const added = data.channels.some(c => c.id === channel.id)
    const action = button(selected ? 'Rimuovi' : added ? 'Aggiunto' : 'Aggiungi', async () => {
      if (selected && !confirm('Rimuovere ' + channel.name + ' e i suoi contributi dalla rassegna?')) return
      action.disabled = true
      try {
        const response = await api('/briefing/channels' + (selected ? '/' + channel.id : ''),
          selected ? { method: 'DELETE' } : { method: 'POST', body: { id: channel.id } })
        if (box.isConnected) {
          update(response)
          schedule()
          notify(channel.name + (selected ? ' rimosso' : ' aggiunto'))
        }
      } catch (error) {
        action.disabled = false
        notify(error.message)
      }
    }, null, 'text-button')
    action.disabled = !selected && added
    action.setAttribute('aria-label', action.textContent + ' ' + channel.name)
    row.append(name, action)
    return row
  }

  function renderChannels() {
    if (!data) return
    results.replaceChildren(...matches.map(c => channelRow(c, false)))
    recordings.hidden = !data.videos.length
    const failures = data.videos.filter(v => v.error).length
    const caption = 'Video monitorati · ' + data.videos.length + (failures ? ' · ' + failures + ' in attesa di un nuovo tentativo' : '')
    recordings.replaceChildren(node('summary', '', caption), ...data.videos.map(videoRow))
    sources.replaceChildren()
    if (data.channels.length) sources.append(node('h3', '', 'I tuoi canali'), ...data.channels.map(c => channelRow(c, true)))
  }

  function player(video, start) {
    const channel = data.channels.find(c => c.id === video.channelId)
    const el = button('', () => playItem({ id: video.id, title: video.title, duration: video.duration, author: channel.name, channel }, start ?? 0), null, 'brief-play')
    const image = node('img')
    image.alt = ''
    image.loading = 'lazy'
    image.src = 'https://i.ytimg.com/vi/' + video.id + '/mqdefault.jpg'
    const time = node('span', '', durationText(start ?? video.duration))
    time.prepend(glyph('play'))
    el.title = 'Riproduci ' + video.title + (start != null ? ' da ' + durationText(start) : '')
    el.setAttribute('aria-label', el.title)
    el.append(image, time)
    return el
  }

  function evidence(check, key) {
    if (!check) return node('span', 'brief-unchecked', 'Sintesi del video · Nessuna verifica')
    const detail = node('details', 'brief-check')
    detail.dataset.key = key
    const heading = node('summary')
    const label = node('span', check.verdict, verdicts[check.verdict] || 'Non verificata')
    const count = new Set(check.evidence.map(e => e.url)).size
    heading.append(node('strong', '', check.claim), glyph('verify'), label)
    if (count) heading.append(node('small', '', count === 1 ? '1 articolo' : count + ' articoli'))
    detail.append(heading, node('p', '', check.reason))
    for (const ref of check.evidence) {
      if (!ref.url.startsWith('https://')) continue
      const link = node('a', '', ref.title + ' ↗')
      link.href = ref.url
      link.rel = 'noopener noreferrer'
      link.target = '_blank'
      detail.append(link, node('blockquote', '', ref.quote))
    }
    return detail
  }

  function references(story, opened) {
    const details = node('details', 'brief-references')
    details.dataset.key = JSON.stringify(story.parts.map(p => [p.videoId, p.title]))
    const heading = node('summary', '', 'Fonti e verifiche')
    heading.append(glyph('down'))
    details.append(heading)
    details.ontoggle = () => {
      if (!details.open || !details.isConnected || details.childElementCount > 1) return
      for (const part of story.parts) {
        const video = data.videos.find(v => v.id === part.videoId)
        const channel = data.channels.find(c => c.id === video.channelId)
        const piece = node('section', 'brief-piece')
        const byline = node('div', 'brief-byline')
        const author = button(channel.name, () => openChannel(channel))
        author.prepend(avatar(channel, channel.name))
        byline.append(author, node('span', '', date.format(part.published)))
        piece.append(player(video, part.start), byline, node('p', '', part.summary),
          evidence(part.check, part.videoId + '-' + part.title))
        const check = piece.querySelector('.brief-check')
        if (check) check.open = opened.has(check.dataset.key)
        details.append(piece)
      }
    }
    return details
  }

  function insights(story) {
    const topics = node('div', 'reading-body brief-insights')
    const heading = node('h4', '', 'Approfondimenti IA')
    heading.prepend(glyph('sparkle'))
    topics.append(heading)
    for (const { title, text } of story.insights) {
      const detail = node('details', 'reading-topic')
      detail.dataset.key = JSON.stringify(['insight', story.title, title])
      const toggle = node('summary')
      toggle.append(glyph('menu'), node('span', '', title), glyph('down'))
      detail.append(toggle, node('p', 'topic-summary', text))
      topics.append(detail)
    }
    return topics
  }

  function storyCard(story, expanded, opened) {
    const card = node('article', 'brief-story')
    const heading = node('h3')
    const body = node('div', 'brief-body')
    const title = button(story.title, () => {
      body.hidden = !body.hidden
      title.setAttribute('aria-expanded', String(!body.hidden))
    }, null, 'brief-title')
    title.append(glyph('down'))
    body.hidden = !expanded.has(story.title)
    title.setAttribute('aria-expanded', String(!body.hidden))
    heading.append(title)
    const meta = node('div', 'brief-meta')
    for (const tag of story.tags) {
      const chip = button(tag, () => select('', tag), null, 'brief-tag')
      chip.setAttribute('aria-label', 'Notizie su ' + tag)
      meta.append(chip)
    }
    meta.append(node('time', '', date.format(story.published)))
    body.append(node('p', '', story.summary))
    if (story.insights?.length) body.append(insights(story))
    body.append(references(story, opened))
    card.append(heading, meta, body)
    return card
  }

  function videoRow(video) {
    const row = node('article', 'brief-recording')
    const copy = node('div')
    const channel = data.channels.find(c => c.id === video.channelId)
    const result = video.error ? video.error + ' Nuovo tentativo dalle ' + date.format(video.retry)
      : video.count == null ? 'In attesa di analisi' : video.source + ' · ' + (video.count === 1 ? '1 tema' : video.count + ' temi')
    copy.append(node('small', '', channel.name + ' · ' + date.format(video.published)), node('h3', '', video.title), node('small', '', result))
    row.append(player(video), copy)
    return row
  }

  function select(section, label = '') {
    category = section
    tag = label
    showPanel(false)
    renderStatus()
    renderFeed()
    filters.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function renderFeed() {
    if (!data) return
    const expanded = new Set([...content.querySelectorAll('.brief-title[aria-expanded=true]')].map(el => el.textContent))
    const opened = new Set([...content.querySelectorAll('details[open]')].map(el => el.dataset.key))
    const sections = [...new Set(data.stories.map(s => s.section))]
    if (!sections.includes(category)) category = ''
    if (!data.stories.some(s => s.tags.includes(tag))) tag = ''
    const offset = filters.scrollLeft
    filters.replaceChildren()
    for (const section of ['', ...sections]) {
      const tab = button(section || 'Tutte', () => select(section))
      tab.setAttribute('aria-pressed', String(section === category))
      filters.append(tab)
    }
    filters.scrollLeft = offset
    filterEdges()
    content.replaceChildren()
    if (tag) {
      const reset = button(tag, () => select(''), 'close', 'brief-reset')
      reset.setAttribute('aria-label', 'Rimuovi filtro ' + tag)
      content.append(reset)
    }
    if (!data.stories.length) {
      if (!data.channels.length) {
        if (panel.hidden) content.append(button('Aggiungi il primo canale', togglePanel, 'plus', 'text-button'))
        return
      }
      const message = data.progress ? 'Preparo la rassegna. Puoi tornare qui anche più tardi.'
        : data.videos.length ? 'Nessuna notizia disponibile. Apri Canali per vedere lo stato delle analisi.'
          : 'Nessun nuovo video pubblico questa settimana.'
      content.append(node('p', 'brief-empty', message))
    }
    for (const section of sections) {
      if (category && category !== section) continue
      const items = data.stories.filter(s => s.section === section && (!tag || s.tags.includes(tag)))
      if (!items.length) continue
      const group = node('section', 'brief-group')
      const head = node('h2', '', section)
      head.append(node('span', '', items.length))
      group.append(head)
      const limit = category || tag ? 12 : 2
      for (const story of items.slice(0, limit)) group.append(storyCard(story, expanded, opened))
      if (items.length > limit) {
        const more = node('details', 'brief-more')
        more.dataset.key = 'section-' + section
        const n = items.length - limit
        const toggle = node('summary', '', n === 1 ? 'Un’altra notizia' : 'Altre ' + n + ' notizie')
        toggle.append(glyph('down'))
        more.append(toggle, ...items.slice(limit).map(s => storyCard(s, expanded, opened)))
        group.append(more)
      }
      content.append(group)
    }
    for (const detail of content.querySelectorAll('details')) detail.open = opened.has(detail.dataset.key)
  }

  function update(response) {
    if (data && response.revision < data.revision) return
    const initial = !data
    const changed = initial || response.revision !== data.revision
    const stopped = data?.progress && !response.progress
    data = { ...data, ...response, progress: response.progress }
    if (changed) {
      showPanel(!data.channels.length || (!initial && !panel.hidden))
      renderChannels()
    }
    if (changed || stopped) renderFeed()
    renderStatus()
  }

  function renderStatus() {
    const last = Math.max(0, ...data.channels.map(c => c.checked || 0))
    const warnings = []
    if (data.channels.some(c => c.error)) warnings.push('Controlla i canali non raggiungibili')
    if (data.groupingError) warnings.push('Raggruppamento in attesa')
    status.textContent = (data.progress && !panel.hidden ? data.progress : data.progress && 'Aggiorno la rassegna…') || [last && 'Ultimo controllo ' + date.format(last), ...warnings].filter(Boolean).join(' · ')
    status.classList.toggle('working', !!data.progress)
    notice.textContent = data.apify ? 'Apify · Richieste di trascrizione inviate: ' + data.apify : ''
  }

  function schedule() {
    clearTimeout(timer)
    if (box.isConnected) timer = setTimeout(() => load(false), data?.progress ? 3500 : 60000)
  }
  async function load(refresh) {
    const token = ++request
    clearTimeout(timer)
    try {
      const result = refresh ? await api('/briefing/refresh', { method: 'POST' })
        : await api('/briefing' + (data ? '?after=' + data.revision : ''))
      if (token === request && box.isConnected) update(result)
    } catch (error) {
      if (token === request) status.textContent = error.message
    } finally {
      if (token === request) schedule()
    }
  }
  return {
    enter() {
      list.append(box)
      observer.observe(filters)
      if (!data) status.textContent = 'Carico la rassegna…'
      return load(false)
    },
    refresh: () => load(true),
    leave() { observer.disconnect(); clearTimeout(timer); request++ }
  }
}
