import { profile } from './briefing-profiles.js'
import { showActionMenu } from './action-menu.js'
import { briefingDesk } from './briefing-desk.js'
import { edition, sectionsFor } from './briefing-model.js'
import { glyph } from './icons.js'

const date = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' })
const shortDate = value => (new Date(value).toDateString() === new Date().toDateString() ? clock : day).format(value)
const verdicts = { confirmed: 'Confermata', partial: 'Conferma parziale', false: 'Smentita', unknown: 'Prove insufficienti' }

export function briefingView({ api, list, node, avatar, playItem, openChannel, durationText, notify }) {
  const box = node('section', 'briefing')
  const toolbar = node('div', 'news-toolbar')
  const status = node('p', 'brief-status')
  status.setAttribute('role', 'status')
  const notice = node('p', 'apify-notice')
  const panel = node('dialog', 'brief-panel')
  panel.id = 'brief-channels'
  panel.setAttribute('aria-labelledby', 'brief-channel-title')
  document.body.append(panel)
  const content = node('div', 'brief-content')
  const results = node('div', 'brief-results')
  const sources = node('div', 'brief-sources')
  const feedback = node('p', 'status')
  feedback.setAttribute('role', 'status')
  let data, timer, request = 0, search = 0, mode = 'channel', matches = [], category = '', saved = false, deferred = false

  function button(label, click, icon, style = '', iconOnly = false) {
    const el = node('button', style, iconOnly ? '' : label)
    if (iconOnly) el.setAttribute('aria-label', el.title = label)
    el.type = 'button'
    if (icon) el.prepend(glyph(icon))
    el.onclick = click
    return el
  }

  const desk = briefingDesk({
    node, button, notify, references, sourceRow, date,
    resumeFeed: force => { if (deferred || force) renderFeed() }
  })
  const topics = node('nav', 'news-topics')
  topics.setAttribute('aria-label', 'Argomenti')
  const filters = node('div', 'news-filters')
  const menu = node('dialog', 'contextual news-section-menu')
  menu.setAttribute('aria-label', 'Altri argomenti')
  document.body.append(menu)
  const moreTopics = button('Altro', () => {
    const actions = node('div', 'news-section-options')
    for (const tab of filters.querySelectorAll('.news-tab[hidden]')) {
      const option = button(tab.textContent, () => {
        menu.close()
        select(tab.dataset.section)
      })
      const count = node('small', '', tab.dataset.count)
      count.setAttribute('aria-hidden', 'true')
      option.append(count)
      actions.append(option)
    }
    menu.replaceChildren(actions)
    showActionMenu(menu, moreTopics)
  }, 'down', 'news-all-topics')
  menu.addEventListener('close', () => { if (deferred) renderFeed() })
  moreTopics.setAttribute('aria-haspopup', 'dialog')
  moreTopics.setAttribute('aria-expanded', 'false')
  moreTopics.hidden = true
  topics.append(filters, moreTopics)
  function checkTopics() {
    if (!topics.clientWidth) return
    const buttons = [...filters.querySelectorAll('.news-tab')]
    for (const tab of buttons) tab.hidden = false
    moreTopics.hidden = true
    if (filters.scrollWidth <= topics.clientWidth + 1) return
    moreTopics.hidden = false
    for (const tab of buttons.reverse()) {
      if (filters.scrollWidth <= filters.clientWidth + 1) break
      if (tab.getAttribute('aria-pressed') !== 'true') tab.hidden = true
    }
  }
  const observer = new ResizeObserver(checkTopics)
  const desktop = matchMedia(document.querySelector('link[href="/desktop.css"]').media)
  function placeToolbar() {
    if (!box.isConnected) return
    if (desktop.matches) document.querySelector('#desktop-heading').append(toolbar)
    else document.querySelector('#refresh').before(toolbar)
  }
  desktop.addEventListener('change', placeToolbar)
  const refresh = button('Aggiorna News', () => load(true), 'refresh', 'news-refresh', true)
  const stamp = node('span')
  refresh.append(stamp)
  const bookmarks = button('Salvate', () => select('', !saved), 'save', 'news-saved', true)
  bookmarks.append(node('span', '', 'Salvate'))
  const recordings = node('details', 'brief-recordings')
  const manage = button('Canali', openChannels, 'plus', 'news-add-channel', true)
  manage.append(node('span', '', 'Canali'))
  manage.setAttribute('aria-haspopup', 'dialog')
  manage.setAttribute('aria-controls', panel.id)
  filters.append(manage)
  const exclusions = node('section', 'brief-panel brief-exclusions')
  exclusions.id = 'brief-exclusions'
  exclusions.hidden = true
  const exclude = button('Temi esclusi', () => {
    showExclusions(exclusions.hidden)
    if (!exclusions.hidden) exclusions.scrollIntoView({ block: 'nearest' })
    renderStatus()
  }, 'sliders', 'news-menu', true)
  exclude.append(node('span', '', 'Temi esclusi'))
  exclude.setAttribute('aria-controls', exclusions.id)
  exclude.setAttribute('aria-expanded', 'false')
  manage.disabled = exclude.disabled = bookmarks.disabled = true
  toolbar.append(refresh, exclude, bookmarks)
  box.append(topics, status, notice, exclusions, content)

  const blocked = node('div', 'brief-chips')
  const suggestions = node('div', 'brief-chips')
  const explanation = node('p', 'muted')
  const exclusionForm = node('form', 'brief-find')
  const term = node('input')
  term.required = true
  term.minLength = 2
  term.maxLength = 48
  term.autocomplete = 'off'
  term.placeholder = 'Es. energia'
  term.setAttribute('aria-label', 'Tema da escludere')
  const apply = node('button', 'button accent', 'Escludi')
  apply.type = 'submit'
  exclusionForm.append(term, apply)
  exclusions.append(node('h2', '', 'Temi esclusi'), explanation, blocked, exclusionForm, suggestions)
  exclusionForm.onsubmit = async event => {
    event.preventDefault()
    if (await setExcluded(term.value.trim(), true)) term.value = ''
  }

  function showExclusions(open) {
    exclusions.hidden = !open
    exclude.setAttribute('aria-expanded', String(open))
    exclude.replaceChildren(glyph(open ? 'close' : 'sliders'), node('span', '', 'Temi esclusi'))
  }

  async function setExcluded(topic, excluded) {
    exclusionForm.inert = blocked.inert = suggestions.inert = true
    try {
      const result = await api('/briefing/exclusions', { method: 'POST', body: { topic, excluded } })
      update(result)
      schedule()
      return true
    } catch (error) {
      notify(error.message)
    } finally {
      exclusionForm.inert = blocked.inert = suggestions.inert = false
    }
  }

  function renderExclusions() {
    exclude.disabled = !data.exclusions
    if (exclude.disabled) return
    showExclusions(!exclusions.hidden)
    const count = data.hiddenCount
    explanation.textContent = (count === 1 ? '1 notizia nascosta. ' : count ? count + ' notizie nascoste. ' : '') +
      'Tocca × per riattivare un tema su tutti i canali.'
    blocked.replaceChildren()
    for (const name of data.exclusions) {
      const chip = button(name, () => setExcluded(name, false), 'close', 'brief-reset')
      chip.setAttribute('aria-label', 'Riattiva ' + name)
      blocked.append(chip)
    }
    const names = new Set(data.stories.flatMap(s => [s.section, s.topic]))
    for (const name of ['Sport', 'Clima', 'Sponsor', 'Pubblicità']) if (!data.exclusions.includes(name)) names.add(name)
    suggestions.replaceChildren()
    for (const name of names) {
      if (!name || name === 'Altri temi' || name === 'Altre notizie') continue
      const chip = button(name, () => setExcluded(name, true), 'plus', 'brief-tag')
      chip.setAttribute('aria-label', 'Escludi ' + name)
      suggestions.append(chip)
    }
  }

  function openChannels() {
    showExclusions(false)
    renderChannels()
    panel.showModal()
    panel.scrollTop = 0
    manage.setAttribute('aria-expanded', 'true')
    if (desktop.matches) input.focus()
  }
  manage.setAttribute('aria-expanded', 'false')
  panel.onclose = () => {
    manage.setAttribute('aria-expanded', 'false')
    if (deferred && box.isConnected) renderFeed()
  }
  panel.onclick = event => {
    if (event.target !== panel) return
    const rect = panel.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) panel.close()
  }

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
  const topic = button('Per tema', () => choose('topic'))
  topic.setAttribute('aria-label', 'Suggerisci per tema')
  const direct = button('Cerca canale', () => choose('channel'))
  modes.append(direct, topic)
  function choose(value) {
    mode = value
    search++
    matches = []
    feedback.textContent = input.value = ''
    results.replaceChildren()
    submit.disabled = false
    topic.setAttribute('aria-pressed', String(mode === 'topic'))
    direct.setAttribute('aria-pressed', String(mode === 'channel'))
    input.placeholder = mode === 'topic' ? 'Es. geopolitica' : 'Nome, @handle o link'
    input.setAttribute('aria-label', mode === 'topic' ? 'Tema da cercare su YouTube' : 'Nome, handle o link del canale')
  }
  choose(mode)
  const intro = node('p', 'muted', 'Solo i canali che aggiungi alimentano la rassegna. Le tue iscrizioni YouTube restano invariate.')
  const privacy = node('p', 'muted', 'Analizzo tutti i video pubblici conclusi delle ultime 48 ore, inclusi gli Shorts. Se al primo controllo non ne trovo, recupero una sola volta l’ultima pubblicazione disponibile. Controllo ogni canale a intervalli di 45–75 minuti. Uso Chiedi con il tuo account YouTube, il modello configurato e fonti web. Cerco immagini di contesto su Wikimedia usando i temi delle notizie. Se servono sottotitoli, i servizi esterni, incluso Apify, possono ricevere il link del video pubblico.')
  const heading = node('div', 'dialog-heading')
  const title = node('h2', '', 'Canali delle notizie')
  title.id = 'brief-channel-title'
  const close = button('Chiudi', () => panel.close(), 'close', 'icon-button', true)
  heading.append(title, close)
  const activity = node('p', 'brief-status')
  activity.setAttribute('role', 'status')
  panel.append(heading, intro, modes, form, feedback, results, activity, sources, recordings, privacy)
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

  const expandedProfiles = new Set()
  function channelRow(channel, selected) {
    const row = node('div', 'brief-channel')
    const name = button('', () => {
      panel.close()
      openChannel(channel)
    }, null, 'brief-name')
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
          feedback.textContent = channel.name + (selected ? ' rimosso' : ' aggiunto')
        }
      } catch (error) {
        action.disabled = false
        feedback.textContent = error.message
      }
    }, null, 'text-button')
    action.disabled = !selected && added
    action.setAttribute('aria-label', action.textContent + ' ' + channel.name)
    row.append(name, action)
    if (selected) {
      const info = profile(channel, node)
      if (info) {
        info.open = expandedProfiles.has(channel.id)
        info.ontoggle = () => {
          if (!info.isConnected) return
          if (info.open) expandedProfiles.add(channel.id)
          else expandedProfiles.delete(channel.id)
        }
        row.append(info)
      }
    }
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
    if (data.channels.length) sources.append(node('h3', '', 'I tuoi canali · ' + data.channels.length), ...data.channels.map(c => channelRow(c, true)))
  }

  function player(video, start, channel) {
    const el = button('', () => {
      desk.closeReader()
      if (panel.open) panel.close()
      playItem({ id: video.id, title: video.title, duration: video.duration, author: channel.name, channel }, start ?? 0)
    }, null, 'brief-play')
    const image = node('img')
    image.alt = ''
    image.onerror = () => image.remove()
    image.loading = 'lazy'
    image.src = 'https://i.ytimg.com/vi/' + video.id + '/mqdefault.jpg'
    const time = node('span', '', durationText(start ?? video.duration))
    time.prepend(glyph('play'))
    el.title = 'Riproduci ' + video.title + (start != null ? ' da ' + durationText(start) : '')
    el.setAttribute('aria-label', el.title)
    el.append(image, time)
    return el
  }

  function evidence(check) {
    if (!check) return node('span', 'brief-unchecked', 'Sintesi del video · Nessuna verifica')
    const detail = node('details', 'brief-check')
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

  function sourceRow(part, step) {
    const { video } = part
    const { channel } = video
    const piece = node('section', 'brief-piece')
    const byline = node('div', 'brief-byline')
    const author = button(channel.name, () => {
      desk.closeReader()
      openChannel(channel)
    })
    author.prepend(avatar(channel, channel.name))
    byline.append(author, node('span', '', date.format(part.published)))
    piece.append(player(video, part.start, channel), byline, node('p', '', step?.text || part.summary))
    if (part.provenance) piece.append(node('small', 'brief-unchecked', part.provenance))
    if (!step || part.checkKey === step.key) piece.append(evidence(part.check))
    const info = profile(channel, node)
    if (info) piece.append(info)
    return piece
  }

  function references(parts, changed) {
    const details = node('details', 'news-citations')
    const heading = node('summary', changed ? 'changed' : '', 'Fonti e verifiche' + (changed ? ' · Nuova fonte' : ''))
    heading.append(glyph('down'))
    details.append(heading)
    details.ontoggle = () => {
      if (!details.open || !details.isConnected || details.childElementCount > 1) return
      for (const part of parts) details.append(sourceRow(part))
    }
    return details
  }

  function videoRow(video) {
    const row = node('article', 'brief-recording')
    const copy = node('div')
    const channel = data.channels.find(c => c.id === video.channelId)
    const result = video.unavailable ? 'In attesa di pubblicazione verificabile' : video.error ? video.error + ' Nuovo tentativo dalle ' + date.format(video.retry)
      : video.count == null ? 'In attesa di analisi' : video.source + ' · ' + (video.count === 1 ? '1 tema' : video.count + ' temi')
    copy.append(node('small', '', channel.name + ' · ' + date.format(video.published)), node('h3', '', video.title), node('small', '', result))
    row.append(player(video, null, channel), copy)
    return row
  }

  function select(section, bookmarksOnly = false) {
    category = section
    saved = bookmarksOnly
    showExclusions(false)
    renderStatus()
    renderFeed()
    topics.scrollIntoView({ block: 'nearest' })
  }

  function renderFeed() {
    if (!data) return
    if (desk.busy() || panel.open || menu.open) {
      deferred = true
      return
    }
    deferred = false
    const sections = sectionsFor(data.stories)
    if (!sections.includes(category)) category = ''
    manage.disabled = bookmarks.disabled = false
    bookmarks.setAttribute('aria-pressed', String(saved))
    const counts = new Map()
    for (const { section } of data.stories) counts.set(section, (counts.get(section) || 0) + 1)
    filters.querySelectorAll('.news-tab').forEach(tab => tab.remove())
    for (const section of ['', ...sections]) {
      const tab = button(section || 'Tutte', () => select(section), null, 'news-tab')
      tab.dataset.section = section
      tab.dataset.count = section ? counts.get(section) : data.stories.length
      tab.setAttribute('aria-pressed', String(!saved && section === category))
      filters.insertBefore(tab, manage)
    }
    checkTopics()
    content.replaceChildren()
    if (!saved && !data.stories.length) {
      if (!data.channels.length) {
        content.append(button('Aggiungi il primo canale', openChannels, 'plus', 'text-button'))
        return
      }
      if (data.hiddenCount) {
        content.append(node('p', 'brief-empty', 'Tutte le notizie sono nascoste. Apri Temi esclusi per riattivarle.'))
        return
      }
      const message = data.progress || data.editing ? 'Preparo la rassegna. Puoi tornare qui anche più tardi.'
        : data.videos.length ? 'Nessuna notizia disponibile. Apri Canali per vedere lo stato delle analisi.'
          : 'Nessun nuovo video pubblico nelle ultime 48 ore.'
      content.append(node('p', 'brief-empty', message))
    }
    desk.render(edition(data), category, saved)
    content.append(desk.root)
  }

  function update(response) {
    if (data && response.revision < data.revision) return
    const changed = !data || response.revision !== data.revision
    const stopped = data?.progress && !response.progress
    data = { ...data, ...response, progress: response.progress }
    if (changed) {
      renderExclusions()
      if (panel.open) renderChannels()
    }
    if (changed || stopped) renderFeed()
    renderStatus()
  }

  function renderStatus() {
    const last = Math.max(0, ...data.channels.map(c => c.checked || 0))
    const warnings = []
    if (data.channels.some(c => c.error)) warnings.push('Controlla i canali non raggiungibili')
    if (data.unsaved) warnings.push('Salvataggio in attesa · modifiche solo in RAM')
    if (data.groupingError) warnings.push('Aggiornamento parziale · riprovo ' +
      (data.groupRetry > Date.now() ? 'dalle ' + clock.format(data.groupRetry) : 'a breve'))
    activity.textContent = data.progress || warnings.join(' · ')
    status.textContent = warnings.join(' · ') || (data.progress ? 'Aggiorno…' : '')
    stamp.textContent = last ? 'Aggiornato ' + shortDate(last) : 'Aggiorna'
    refresh.classList.toggle('busy', !!data.progress)
    refresh.disabled = !!data.progress
    status.title = last ? 'Ultimo controllo ' + date.format(last) : ''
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
      placeToolbar()
      observer.observe(topics)
      if (data) renderFeed()
      if (!data) status.textContent = 'Carico la rassegna…'
      return load(false)
    },
    refresh: () => load(true),
    leave() {
      observer.disconnect()
      toolbar.remove()
      if (menu.open) menu.close()
      if (panel.open) panel.close()
      desk.stop()
      clearTimeout(timer)
      request++
    }
  }
}
