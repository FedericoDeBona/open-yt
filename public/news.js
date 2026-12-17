import { glyph } from './icons.js'

const $ = selector => document.querySelector(selector)
const timecode = time => [Math.floor(time / 60), time % 60].map(n => String(n).padStart(2, '0')).join(':')

export function newsSuggestions(story, articles) {
  const others = articles.filter(a => a.videos[0].id !== story.videos[0].id)
  const related = a => !!story.category && a.category === story.category
  return [
    { title: 'Dalla stessa categoria', items: others.filter(related) },
    { title: 'Altre notizie', items: others.filter(a => !related(a)) }
  ].filter(group => group.items.length)
}

export function createNewsView({ api, node, notify, list, active, play, stream, openStory, showFeed }) {
  const settings = $('#news-settings')
  const sheet = $('#news-sheet')
  const content = $('#news-content')
  const form = settings.querySelector('form')
  const mode = $('#news-mode')
  const hours = $('#news-hours')
  const times = $('#news-times')
  const engine = $('#news-engine')
  const note = settings.querySelector('.status')
  const controls = node('div', 'news-controls')
  const filters = node('div', 'news-filters')
  const heading = node('div', 'news-heading')
  const update = node('span', 'muted')
  const info = node('p', 'status')
  info.setAttribute('role', 'status')
  const cards = node('div', 'news-grid')
  let edition, poll, request, question, category = 'Tutte'
  let previews = []
  const saved = new Map()
  const storage = 'openyt-news-saved'
  try {
    for (const story of JSON.parse(localStorage.getItem(storage) || '[]')) {
      if (/^[\w-]{11}$/.test(story?.videos?.[0]?.id)) saved.set(story.videos[0].id, story)
    }
  } catch {}

  function button(className, label, icon, click, compact = false) {
    const b = node('button', className, compact ? '' : label)
    b.type = 'button'
    if (icon) b.prepend(glyph(icon))
    b.setAttribute('aria-label', label)
    b.title = label
    b.onclick = click
    return b
  }

  function dialog(title) {
    question?.abort()
    $('#news-sheet-title').textContent = title
    content.replaceChildren()
    if (!sheet.open) sheet.showModal()
    sheet.scrollTop = 0
    sync()
  }
  sheet.onclose = () => { question?.abort(); sync() }
  settings.onclose = () => sync()

  function sources(story) {
    dialog('Video e fonti')
    content.append(node('h3', '', story.title))
    references(content, story)
  }

  function references(container, story) {
    container.append(node('h3', '', 'Video della notizia'))
    for (const [i, video] of story.videos.entries()) {
      if (!/^[\w-]{11}$/.test(video.id)) continue
      const start = i === 0 && story.clip ? story.clip.start : 0
      const b = button('news-source', video.title, 'play', () => {
        if (sheet.open) sheet.close()
        play(video, start, true)
      })
      const label = i === 0 && story.clip ? ' · Da ' + timecode(start) : ''
      const text = node('span', '', video.title)
      text.append(node('small', '', video.author + ' · ' + timecode(video.duration) + label))
      b.lastChild.replaceWith(text)
      container.append(b)
    }
    container.append(node('h3', '', 'Riscontri esterni'))
    if (!story.sources.length) container.append(node('p', 'muted', 'Nessun riscontro esterno disponibile per questa sintesi.'))
    if (story.check) container.append(node('p', 'news-check', story.check))
    for (const source of story.sources) {
      const url = URL.parse(source.url)
      if (url?.protocol !== 'https:') continue
      const a = node('a', 'news-source')
      a.href = url.href
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      const text = node('span', '', source.title)
      text.append(node('small', '', url.hostname.replace(/^www\./, '') + ' · «' + source.quote + '»'))
      a.append(glyph('link'), text)
      container.append(a)
    }
  }

  function ask(story) {
    dialog('Chiedi alla notizia')
    const form = node('form')
    const input = node('input')
    input.required = true
    input.maxLength = 1000
    input.placeholder = 'Fai una domanda sulla notizia'
    input.setAttribute('aria-label', input.placeholder)
    const send = node('button', 'button accent', 'Chiedi')
    const answer = node('p', 'news-answer')
    answer.setAttribute('role', 'status')
    form.append(input, send)
    form.onsubmit = async event => {
      event.preventDefault()
      if (!input.value.trim() || send.disabled) return
      question = new AbortController()
      const { signal } = question
      send.disabled = true
      answer.textContent = 'Leggo la notizia…'
      try {
        const body = { id: story.videos[0].id, question: input.value.trim() }
        const data = await api('/news/ask', { method: 'POST', body, signal })
        answer.textContent = data.answer
      } catch (error) {
        if (!signal.aborted) answer.textContent = error.message
      } finally { send.disabled = false }
    }
    content.append(node('h3', '', story.title), form, answer)
    input.focus()
  }

  // Muted, low-resolution picture only. Never report previews as watched,
  // change the active queue or take over the main player's audio session.
  function preview(cover, story) {
    const { start, end, label } = story.clip
    const id = story.videos[0].id
    const video = node('video')
    video.playsInline = video.muted = video.defaultMuted = true
    video.disablePictureInPicture = true
    video.setAttribute('aria-hidden', 'true')
    let visible = false, paused = false, failed = false
    const toggle = button('news-toggle', 'Pausa anteprima', 'pause', () => {
      paused = !paused
      toggle.replaceChildren(glyph(paused ? 'refresh' : 'pause'))
      toggle.title = paused ? 'Riprendi anteprima' : 'Pausa anteprima'
      toggle.setAttribute('aria-label', toggle.title)
      sync()
    }, true)
    function stop() {
      if (!video.hasAttribute('src')) return
      video.pause()
      video.removeAttribute('src')
      video.load()
      video.classList.remove('ready')
    }
    function fallback() {
      failed = true
      toggle.hidden = true
      stop()
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= .45
      sync()
    }, { threshold: [0, .45] })
    observer.observe(cover)
    const enabled = () => visible && active(id) && !document.hidden && !sheet.open && !settings.open && !failed
    const resume = () => video.play().catch(error => {
      if (error.name !== 'AbortError' && enabled() && !paused) fallback()
    })
    video.onloadedmetadata = () => {
      if (start >= video.duration) return fallback()
      video.currentTime = start
      if (enabled() && !paused) resume()
    }
    video.onplaying = () => video.classList.add('ready')
    video.ontimeupdate = () => {
      if (video.currentTime >= end) video.currentTime = start
    }
    video.onended = () => {
      if (enabled() && !paused) { video.currentTime = start; resume() }
    }
    video.onerror = () => { if (video.hasAttribute('src')) fallback() }
    cover.prepend(video)
    cover.append(toggle)
    const caption = node('span', 'news-clip', timecode(start) + ' · ' + (end - start) + ' s')
    caption.title = label + ' · Minuto suggerito dal testo'
    cover.append(caption)
    previews.push({
      sync() {
        toggle.hidden = failed || !active(id)
        if (!enabled()) return stop()
        if (paused) return video.pause()
        if (!video.hasAttribute('src')) video.src = stream(id) + '#t=' + start
        else if (video.readyState && video.paused) resume()
      },
      remove() { observer.disconnect(); stop() }
    })
  }
  function sync() { for (const item of previews) item.sync() }
  function clearPreviews() {
    for (const item of previews) item.remove()
    previews = []
  }
  document.addEventListener('visibilitychange', sync)

  function poster(item, large = false) {
    const image = node('img', 'news-poster')
    image.alt = ''
    image.loading = 'lazy'
    const base = 'https://i.ytimg.com/vi/' + item.id + '/'
    if (large && !navigator.connection?.saveData) {
      image.onerror = () => {
        image.onerror = image.onload = null
        image.src = base + 'hqdefault.jpg'
      }
      image.onload = () => { if (image.naturalWidth <= 120) image.onerror() }
      image.src = base + 'maxresdefault.jpg'
    } else image.src = base + 'hqdefault.jpg'
    return image
  }

  function coverFor(story, large = false) {
    const item = story.videos[0]
    const cover = node('div', 'news-cover')
    const open = button('news-open', 'Riproduci nel mini player', 'play',
      () => play(item, story.clip?.start || 0, false), true)
    cover.append(poster(item, large), metadata(story), open)
    if (story.clip) preview(cover, story)
    return cover
  }

  function metadata(story) {
    const item = story.videos[0]
    const meta = node('span', 'news-meta')
    const relative = item.published?.match(/^(\d+) (minut[oi]|ora|ore|giorn[oi]) fa$/)
    let published = item.published
    if (relative && story.fetched) {
      const minutes = relative[1] * (relative[2].startsWith('min') ? 1 : relative[2].startsWith('or') ? 60 : 1440)
      const age = Math.max(1, Math.floor((Date.now() - story.fetched) / 60000) + minutes)
      published = age < 60 ? age + ' min fa' : age < 1440 ? Math.floor(age / 60) + ' h fa' : Math.floor(age / 1440) + ' g fa'
    }
    meta.append(node('strong', '', story.category || 'Attualità'))
    if (published) meta.append(glyph('clock'), node('span', '', published))
    return meta
  }

  function actionsFor(story, reading = false) {
    const item = story.videos[0]
    const actions = node('div', 'news-actions')
    if (reading) {
      actions.append(button('news-references', 'Tutte le news', 'back', showFeed))
    } else {
      const count = story.sources.length
      actions.append(button('news-references', story.videos.length + ' video · ' + (count ? count + (count === 1 ? ' fonte' : ' fonti') : 'Senza riscontri'),
        count ? 'link' : 'info', () => sources(story)))
    }
    const mark = button('icon-button', 'Salva notizia', 'save', () => {
      if (saved.has(item.id)) saved.delete(item.id)
      else {
        saved.set(item.id, story)
        if (saved.size > 80) saved.delete(saved.keys().next().value)
      }
      try { localStorage.setItem(storage, JSON.stringify([...saved.values()])) } catch { notify('Salvataggio solo in questa sessione.') }
      mark.setAttribute('aria-pressed', String(saved.has(item.id)))
      if (!reading && category === 'Salvate') renderCards()
    }, true)
    mark.setAttribute('aria-pressed', String(saved.has(item.id)))
    actions.append(mark)
    if (edition.articles.some(a => a.videos[0].id === item.id && !a.original)) {
      actions.append(button('news-ask', 'Chiedi', 'sparkle', () => ask(story)))
    }
    return actions
  }

  function article(story) {
    const card = node('article', 'news-card')
    const body = node('div', 'news-copy')
    const title = node('h2')
    title.append(button('news-title', story.title, null, () => openStory(story)))
    body.append(title, node('p', '', story.summary))
    card.append(coverFor(story), body, actionsFor(story))
    card.onclick = event => {
      if (event.target.closest('button, .news-actions') || !window.getSelection()?.isCollapsed) return
      openStory(story)
    }
    return card
  }

  function reader(story) {
    const layout = node('div', 'news-reader')
    const article = node('article', 'news-story')
    const body = node('div', 'news-text')
    body.append(node('h2', '', story.title), node('p', 'news-lead', story.summary))
    if (story.detail) body.append(node('p', '', story.detail))
    references(body, story)
    article.append(coverFor(story, true))
    if (story.clip) article.append(node('p', 'news-caption', story.clip.label + ' · Da ' + timecode(story.clip.start)))
    article.append(body)
    layout.append(article)
    const rail = node('aside', 'news-rail')
    for (const group of newsSuggestions(story, edition.articles)) {
      rail.append(node('h3', '', group.title))
      for (const other of group.items) {
        const link = button('news-related', other.title, null, () => openStory(other), true)
        const text = node('span')
        text.append(metadata(other), node('strong', '', other.title))
        link.append(poster(other.videos[0]), text)
        rail.append(link)
      }
    }
    if (rail.childElementCount) layout.append(rail)
    list.replaceChildren(actionsFor(story, true), layout)
  }

  function renderCards() {
    clearPreviews()
    const categories = ['Tutte', ...new Set(edition.articles.map(a => a.category).filter(Boolean)), 'Salvate']
    if (!categories.includes(category)) category = 'Tutte'
    filters.replaceChildren(...categories.map(name => {
      const filter = button('', name, name === 'Salvate' ? 'save' : null, () => {
        category = name
        renderCards()
        filters.querySelector('[aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
      filter.setAttribute('aria-pressed', String(category === name))
      return filter
    }))
    const stories = category === 'Salvate' ? [...saved.values()].reverse()
      : edition.articles.filter(a => category === 'Tutte' || a.category === category)
    cards.replaceChildren(...stories.map(article))
    if (!stories.length && category === 'Salvate') cards.append(node('p', 'muted', 'Le notizie salvate su questo dispositivo appariranno qui.'))
  }
  heading.append(update, button('icon-button', 'Impostazioni News', 'settings', preferences, true))
  controls.append(filters, heading)

  async function load(refresh = false) {
    clearTimeout(poll)
    request?.abort()
    request = new AbortController()
    const { signal } = request
    if (refresh) update.textContent = 'Aggiorno…'
    try {
      const data = await api(refresh ? '/news/refresh' : '/news', { method: refresh ? 'POST' : 'GET', signal })
      if (signal.aborted) return
      if (!data.articles.length && !data.error && !data.updating && !refresh) return load(true)
      const changed = !edition || edition.updated !== data.updated || edition.articles.length !== data.articles.length
      for (const story of data.articles) story.fetched = data.updated
      edition = data
      const when = data.updated && new Date(data.updated).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      update.textContent = data.updating ? 'Aggiorno…' : when || ''
      info.textContent = data.updating ? (data.updated ? 'Aggiorno la rassegna…' : 'Preparo la rassegna dal feed News di YouTube…') : data.error || data.warning || ''
      if (changed) renderCards()
      poll = setTimeout(() => load(), data.updating ? 4000 : 60000)
    } catch (error) {
      if (signal.aborted) return
      update.textContent = ''
      info.textContent = error.message
      poll = setTimeout(() => load(), 60000)
    }
  }

  function enter(story) {
    if (story) return reader(story)
    list.replaceChildren(controls, info, cards)
    if (edition) renderCards()
    else update.textContent = 'Carico…'
    return load()
  }
  function leave() {
    request?.abort()
    clearTimeout(poll)
    clearPreviews()
  }
  function scheduleMode() {
    hours.hidden = mode.value !== 'interval'
    $('#news-daily').hidden = mode.value !== 'daily'
  }
  function addTime(value) {
    const row = node('div')
    const field = node('input')
    field.type = 'time'
    field.required = true
    field.value = value
    field.setAttribute('aria-label', 'Orario')
    row.append(field, button('icon-button', 'Rimuovi orario', 'close', () => {
      if (times.children.length > 1) row.remove()
      else note.textContent = 'Scegli “Solo a richiesta” per disattivare gli orari.'
    }, true))
    times.append(row)
  }
  for (let i = 1; i <= 24; i++) hours.add(new Option('Ogni ' + i + (i === 1 ? ' ora' : ' ore'), i))
  mode.onchange = scheduleMode
  $('#news-add').onclick = () => {
    const used = [...times.querySelectorAll('input')].map(i => i.value)
    const next = [...hours.options].map((_, i) => timecode((i + 12) % 24 * 60)).find(t => !used.includes(t))
    if (next && used.length < 24) addTime(next)
  }
  async function preferences() {
    try {
      const { settings: s } = await api('/news')
      note.textContent = ''
      mode.value = s.mode
      hours.value = s.hours
      engine.value = s.engine
      times.replaceChildren()
      s.times.forEach(addTime)
      scheduleMode()
      settings.showModal()
      sync()
    } catch (error) { notify(error.message) }
  }
  $('#news-preferences').onclick = preferences
  form.onsubmit = async event => {
    event.preventDefault()
    const body = { mode: mode.value, engine: engine.value, hours: Number(hours.value),
      times: [...times.querySelectorAll('input')].map(i => i.value) }
    try {
      await api('/news/settings', { method: 'POST', body })
      settings.close()
      notify('Impostazioni News salvate')
    } catch (error) { note.textContent = error.message }
  }
  return { enter, leave, sync, refresh: () => load(true) }
}
