import { profile } from './briefing-profiles.js'
import { showActionMenu } from './action-menu.js'
import { briefingDesk } from './briefing-desk.js'
import { keepPlace } from './briefing-position.js'
import { browseScroll } from './orientation.js'
import { seriesPicker } from './briefing-series.js'
import { edition, sectionsFor, videoChannel } from './briefing-model.js'
import { glyph } from './icons.js'

const date = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' })
const shortDate = value => (new Date(value).toDateString() === new Date().toDateString() ? clock : day).format(value)
const verdicts = { confirmed: 'Confermata', partial: 'Conferma parziale', false: 'Smentita', unknown: 'Prove insufficienti' }

export function briefingView({ api, list, node, avatar, playItem, openChannel, openPlaylist, durationText, notify }) {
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
    node, button, notify, references, sourceRow, date, scrolling: inMotion,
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
    else document.querySelector('#search-open').before(toolbar)
    if (data) renderStatus()
  }
  desktop.addEventListener('change', placeToolbar)
  const stamp = node('span', 'news-update')
  stamp.setAttribute('role', 'status')
  const bookmarks = button('Salvate', () => select('', !saved), 'save', 'news-saved', true)
  bookmarks.append(node('span', '', 'Salvate'))
  const recordings = node('details', 'brief-recordings')
  const manage = button('Fonti', openChannels, 'plus', 'news-add-channel', true)
  manage.append(node('span', '', 'Fonti'))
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
  toolbar.append(stamp, exclude, bookmarks)
  box.append(topics, status, exclusions, content)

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
  input.maxLength = 2048
  input.autocomplete = 'off'
  const submit = node('button', 'button accent', 'Cerca')
  submit.type = 'submit'
  form.append(input, submit)
  const modes = node('div', 'brief-modes')
  const topic = button('Per tema', () => choose('topic'))
  topic.setAttribute('aria-label', 'Suggerisci per tema')
  const direct = button('Canali', () => choose('channel'))
  const series = button('Playlist e podcast', () => choose('playlist'))
  const shorts = button('Shorts', () => choose('shorts'))
  modes.append(direct, series, shorts, topic)
  function choose(value) {
    mode = value
    search++
    matches = []
    feedback.textContent = input.value = ''
    results.replaceChildren()
    submit.disabled = false
    topic.setAttribute('aria-pressed', String(mode === 'topic'))
    direct.setAttribute('aria-pressed', String(mode === 'channel'))
    series.setAttribute('aria-pressed', String(mode === 'playlist'))
    shorts.setAttribute('aria-pressed', String(mode === 'shorts'))
    input.placeholder = { topic: 'Es. geopolitica', channel: 'Nome, @ o link', playlist: 'Titolo o link', shorts: 'Nome, @ o link del canale' }[mode]
    input.setAttribute('aria-label', mode === 'playlist' ? 'Titolo, @canale o link della playlist o del podcast' : input.placeholder)
  }
  choose(mode)
  const intro = node('p', 'muted', 'Il canale intero include gli Shorts. Con Scegli serie puoi seguire solo gli Shorts o abbinarli a playlist e podcast. Le iscrizioni YouTube restano invariate.')
  const privacy = node('p', 'muted', 'Analizzo i video pubblici conclusi delle fonti scelte nelle ultime 48 ore. Se al primo controllo non ne trovo, recupero una sola volta l’ultima pubblicazione disponibile. Controllo ogni fonte a intervalli di 45–75 minuti. Uso Chiedi con il tuo account YouTube, il modello configurato e fonti web. Cerco immagini di contesto su Wikimedia usando i temi delle notizie. Se servono sottotitoli, i servizi esterni, incluso Apify, possono ricevere il link del video pubblico.')
  const heading = node('div', 'dialog-heading')
  const title = node('h2', '', 'Fonti delle notizie')
  title.id = 'brief-channel-title'
  const close = button('Chiudi', () => panel.close(), 'close', 'icon-button', true)
  heading.append(title, close)
  const activity = node('p', 'brief-status')
  activity.setAttribute('role', 'status')
  panel.append(heading, intro, modes, form, feedback, results, activity, notice, sources, recordings, privacy)
  const picker = seriesPicker({ node, button, avatar, api, async save(channel, ids) {
    const response = await api('/briefing/series', { method: 'POST', body: { channelId: channel.id, ids } })
    if (!box.isConnected) return
    matches = []
    update(response)
    schedule()
    feedback.textContent = channel.name + ' · ' + (ids.length === 1 ? '1 serie seguita' : ids.length + ' serie seguite')
    panel.scrollTop = 0
  } })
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
      feedback.textContent = matches.length ? '' : mode === 'shorts' ? 'Nessuna raccolta Shorts pubblica trovata.' : 'Nessun risultato. Prova un nome o un link.'
      if (panel.open && matches[0]?.browseSeries) picker.open(matches[0], data.channels)
      renderChannels()
    } catch (error) {
      if (search === token) feedback.textContent = error.message
    } finally {
      if (search === token) submit.disabled = false
    }
  }

  const expandedProfiles = new Set()
  function channelRow(channel, selected) {
    const playlist = channel.kind === 'playlist'
    const owner = playlist ? { id: channel.channelId, name: channel.channelName } : channel
    const label = channel.shorts ? 'Shorts di ' + owner.name : channel.name
    const whole = playlist && data.channels.some(c => c.id === owner.id)
    const row = node('div', playlist ? 'brief-channel brief-series' : 'brief-channel')
    const name = button('', () => {
      if (channel.shorts) return picker.open(owner, data.channels, channel)
      panel.close()
      if (playlist) openPlaylist(channel)
      else openChannel(channel)
    }, null, 'brief-name')
    const copy = node('span')
    copy.append(node('strong', '', channel.shorts ? owner.name : channel.name))
    const hint = channel.error || (channel.shorts ? (whole ? 'Shorts · Inclusi nel canale intero' : 'Shorts')
      : playlist ? (channel.podcast ? 'Podcast' : 'Playlist') + ' · ' + channel.channelName
      : channel.examples?.join(' · ') || channel.handle)
    if (hint) copy.append(node('small', '', hint))
    name.append(avatar(channel, label), copy)
    const added = data.channels.some(c => c.id === channel.id)
    const action = button(selected ? 'Rimuovi' : added ? 'Già presente' : whole ? 'Scegli' : 'Aggiungi', async () => {
      if (!selected && whole) return picker.open(owner, data.channels, channel)
      if (selected && !confirm('Smettere di seguire ' + label + ' nelle News?')) return
      action.disabled = true
      try {
        const response = await api('/briefing/channels' + (selected ? '/' + channel.id : ''),
          selected ? { method: 'DELETE' } : { method: 'POST', body: { id: channel.id, kind: playlist ? 'playlist' : 'channel' } })
        if (box.isConnected) {
          update(response)
          schedule()
          feedback.textContent = (selected ? 'Fonte rimossa · ' : 'Fonte aggiunta · ') + label
        }
      } catch (error) {
        action.disabled = false
        feedback.textContent = error.message
      }
    }, null, 'text-button')
    action.disabled = !selected && added
    action.setAttribute('aria-label', action.textContent + ' ' + label)
    row.append(name, action)
    if (!playlist || selected || !whole) {
      const browse = button(playlist && selected ? 'Modifica serie' : 'Scegli serie',
        () => picker.open(owner, data.channels, channel.shorts ? channel : undefined), null, 'series-browse')
      browse.setAttribute('aria-label', browse.textContent + ' di ' + owner.name)
      browse.setAttribute('aria-haspopup', 'dialog')
      row.append(browse)
    }
    if (selected && !playlist) {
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
    for (const [label, rows] of [['Shorts', data.channels.filter(c => c.shorts)],
      ['Playlist e podcast', data.channels.filter(c => c.kind === 'playlist' && !c.shorts)],
      ['Canali interi', data.channels.filter(c => c.kind !== 'playlist')]]) {
      if (rows.length) sources.append(node('h3', '', label + ' · ' + rows.length), ...rows.map(c => channelRow(c, true)))
    }
  }

  function player(video, start, channel, compact = false) {
    const el = button('', () => {
      desk.closeReader()
      picker.close()
      if (panel.open) panel.close()
      playItem({ id: video.id, title: video.title, duration: video.duration, author: channel.name, channel }, start ?? 0)
    }, null, compact ? 'chapter-play' : 'brief-play')
    el.title = 'Riproduci ' + video.title + (start != null ? ' da ' + durationText(start) : '')
    el.setAttribute('aria-label', el.title)
    if (compact) {
      el.append(glyph('play'), channel.name + ' · ' + durationText(start))
      return el
    }
    const image = node('img')
    image.alt = ''
    image.onerror = () => image.remove()
    image.loading = 'lazy'
    image.src = 'https://i.ytimg.com/vi/' + video.id + '/mqdefault.jpg'
    const time = node('span', '', durationText(start ?? video.duration))
    time.prepend(glyph('play'))
    el.append(image, time)
    return el
  }

  function evidence(check) {
    if (!check) return node('span', 'brief-unchecked', 'Sintesi del video · Nessuna verifica')
    const detail = node('details', 'brief-check')
    const heading = node('summary')
    const status = { pending: 'Verifica in coda', not_found: 'Nessun riscontro trovato' }
    const label = node('span', check.verdict, status[check.status] || verdicts[check.verdict] || 'Non verificata')
    const count = new Set(check.evidence.map(e => e.url)).size
    heading.append(node('strong', '', check.claim), glyph('verify'), label)
    if (count) heading.append(node('small', '', count === 1 ? '1 documento' : count + ' documenti'))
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

  function sourceRow(part, step, chapter = false, newChannel = false) {
    const { video } = part
    const { channel } = video
    const provenance = () => {
      if (!part.provenance || (step && part.originKeys && !part.originKeys.includes(step.key))) return
      const indices = part.originKeys?.map(k => part.keys.indexOf(k) + 1)
      const scope = !step && indices?.length < part.keys.length
        ? (indices.length > 1 ? 'Frasi ' : 'Frase ') + indices.join(', ') + ' · ' : ''
      return node('small', 'brief-unchecked', scope + part.provenance)
    }
    const attribution = provenance()
    if (chapter) {
      const passage = node('div', 'edition-passage')
      passage.append(node('p', 'topic-summary', part.reading || part.summary), player(video, part.start, channel, true), evidence(part.check))
      if (attribution) passage.append(attribution)
      return passage
    }
    const piece = node('section', 'brief-piece')
    const byline = node('div', 'brief-byline')
    const author = button(channel.name, () => {
      desk.closeReader()
      openChannel(channel)
    })
    author.prepend(avatar(channel, channel.name))
    byline.append(author, node('span', '', date.format(part.published)))
    if (newChannel) byline.append(node('span', 'changed', 'Nuovo canale'))
    if (video.series?.length) byline.append(node('span', '', video.series.join(' · ')))
    piece.append(player(video, part.start, channel), byline, node('p', '', step?.text || part.summary))
    if (attribution) piece.append(attribution)
    if (!step || part.checkKey === step.key) piece.append(evidence(part.check))
    const info = profile(channel, node)
    if (info) piece.append(info)
    return piece
  }

  function references(parts, newChannels = []) {
    const details = node('details', 'news-citations')
    const count = newChannels.length
    const label = count === 1 ? ' · 1 nuovo canale' : count ? ' · ' + count + ' nuovi canali' : ''
    const heading = node('summary', count ? 'changed' : '', 'Fonti e verifiche' + label)
    heading.append(glyph('down'))
    details.append(heading)
    details.ontoggle = () => {
      if (!details.open || !details.isConnected || details.childElementCount > 1) return
      const unseen = new Set(newChannels)
      for (const part of parts) details.append(sourceRow(part, null, false, unseen.delete(part.video.channel.id)))
    }
    return details
  }

  function videoRow(video) {
    const row = node('article', 'brief-recording')
    const copy = node('div')
    const channel = videoChannel(video, data.channels)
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
    renderFeed(true)
    topics.scrollIntoView({ block: 'nearest' })
  }

  // Keep polling during a swipe. Apply only the latest edition once the
  // scroll settles, including on browsers with no scrollend event.
  let scrolling, touching = false
  function inMotion() {
    return touching || !!scrolling
  }
  function settled() {
    clearTimeout(scrolling)
    scrolling = undefined
    if (touching) return
    if (deferred) renderFeed()
    desk.flushPictures()
  }
  function afterMotion() {
    clearTimeout(scrolling)
    // On a busy page WebKit can deliver successive scroll events further
    // apart than the idle delay. Wait for a quiet frame as well.
    const timer = setTimeout(() => requestAnimationFrame(() => {
      if (scrolling === timer) requestAnimationFrame(() => {
        if (scrolling === timer) settled()
      })
    }), 180)
    scrolling = timer
  }
  box.addEventListener('touchstart', () => { touching = true }, { passive: true })
  for (const type of ['touchend', 'touchcancel']) box.addEventListener(type, event => {
    if (event.touches.length) return
    touching = false
    afterMotion()
  }, { passive: true })
  function moving(event) {
    if ((event.target === document ? document.scrollingElement : event.target) !== browseScroll()) return
    afterMotion()
  }

  function renderFeed(reset = false) {
    if (!data || !box.isConnected) return
    if (desk.busy() || panel.open || menu.open || (inMotion() && !reset)) {
      deferred = true
      return
    }
    deferred = false
    if (reset) drawFeed()
    else keepPlace(desk.root, drawFeed)
  }

  function drawFeed() {
    const sections = sectionsFor(data.stories)
    if (!sections.includes(category)) category = ''
    manage.disabled = bookmarks.disabled = false
    bookmarks.setAttribute('aria-pressed', String(saved))
    const counts = new Map()
    for (const { section } of data.stories) counts.set(section, (counts.get(section) || 0) + 1)
    const tabs = new Map([...filters.querySelectorAll('.news-tab')].map(tab => [tab.dataset.section, tab]))
    let cursor = filters.firstChild
    for (const section of ['', ...sections]) {
      const tab = tabs.get(section) || button(section || 'Tutte', () => select(section), null, 'news-tab')
      tabs.delete(section)
      tab.dataset.section = section
      tab.dataset.count = section ? counts.get(section) : data.stories.length
      tab.setAttribute('aria-pressed', String(!saved && section === category))
      if (tab !== cursor) filters.insertBefore(tab, cursor)
      cursor = tab.nextSibling
    }
    for (const tab of tabs.values()) tab.remove()
    checkTopics()
    if (!saved && !data.stories.length) {
      desk.render([], category, false)
      content.replaceChildren()
      if (!data.channels.length) {
        content.append(button('Aggiungi il primo canale', openChannels, 'plus', 'text-button'))
        return
      }
      if (data.hiddenCount) {
        content.append(node('p', 'brief-empty', 'Tutte le notizie sono nascoste. Apri Temi esclusi per riattivarle.'))
        return
      }
      const message = data.progress || data.editing ? 'Preparo la rassegna. Puoi tornare qui anche più tardi.'
        : data.videos.length ? 'Nessuna notizia disponibile. Apri Fonti per vedere lo stato delle analisi.'
          : 'Nessun nuovo video pubblico nelle ultime 48 ore.'
      content.append(node('p', 'brief-empty', message))
    }
    desk.render(edition(data), category, saved)
    if (desk.root.parentElement !== content) content.replaceChildren(desk.root)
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
    if (data.channels.some(c => c.error)) warnings.push('Controlla le fonti non raggiungibili')
    if (data.unsaved) warnings.push('Salvataggio in attesa · modifiche solo in RAM')
    if (data.groupingError) warnings.push('Aggiornamento parziale · riprovo ' +
      (data.groupRetry > Date.now() ? 'dalle ' + clock.format(data.groupRetry) : 'a breve'))
    activity.textContent = [data.progress, ...warnings].filter(Boolean).join(' · ')
    status.textContent = ''
    const label = desktop.matches ? 'Ultimo aggiornamento' : 'Aggiornato'
    const text = data.progress ? 'Aggiornando…' : last ? label + ' ' + shortDate(last) : ''
    if (stamp.textContent !== text) stamp.textContent = text
    stamp.title = last ? 'Ultimo controllo ' + date.format(last) : ''
    notice.textContent = data.apify ? 'Apify · Richieste di trascrizione inviate: ' + data.apify : ''
  }

  function schedule() {
    clearTimeout(timer)
    if (box.isConnected) timer = setTimeout(load, data?.progress ? 3500 : 60000)
  }
  async function load() {
    const token = ++request
    clearTimeout(timer)
    try {
      const result = await api('/briefing' + (data ? '?after=' + data.revision : ''))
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
      document.addEventListener('scroll', moving, { capture: true, passive: true })
      if (data) {
        // Navigation can restore the saved position immediately. A late
        // response must never replay it after the reader has moved.
        renderFeed(true)
        void load()
        return
      }
      status.textContent = 'Carico la rassegna…'
      return load()
    },
    leave() {
      document.removeEventListener('scroll', moving, true)
      clearTimeout(scrolling)
      scrolling = undefined
      touching = false
      deferred = false
      observer.disconnect()
      toolbar.remove()
      if (menu.open) menu.close()
      picker.close()
      if (panel.open) panel.close()
      desk.stop()
      clearTimeout(timer)
      request++
    }
  }
}
