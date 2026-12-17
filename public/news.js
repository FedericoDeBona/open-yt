import { glyph } from './icons.js'

const $ = selector => document.querySelector(selector)
const timecode = time => [Math.floor(time / 60), time % 60].map(n => String(n).padStart(2, '0')).join(':')

const storyId = story => story.id || story.videos[0]?.id
const feedbackLabels = { more: 'Più notizie come questa', less: 'Meno notizie come questa', follow: 'Segui argomento', hide: 'Nascondi argomento' }

export function newsFilter(edition, category) {
  const { articles, main, forYou } = edition
  if (category === 'Per te' || category === 'Principali') {
    const ids = category === 'Per te' ? forYou : main
    return ids ? ids.map(id => articles.find(a => storyId(a) === id)).filter(Boolean) : articles
  }
  if (category === 'Locali') return articles.filter(a => a.local)
  if (category.startsWith('#')) return articles.filter(a => a.topic === category.slice(1))
  return articles.filter(a => category === 'Tutte' || a.category === category)
}

export function newsSuggestions(story, articles) {
  const others = articles.filter(a => storyId(a) !== storyId(story))
  const related = a => !!story.category && a.category === story.category
  return [
    { title: 'Dalla stessa categoria', items: others.filter(related) },
    { title: 'Altre notizie', items: others.filter(a => !related(a)) }
  ].filter(group => group.items.length)
}

export function createNewsView({ api, node, notify, list, play, openStory, showFeed }) {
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
  let edition, poll, request, question, category = 'Per te'
  const saved = new Map()
  const storage = 'openyt-news-saved'
  try {
    for (const story of JSON.parse(localStorage.getItem(storage) || '[]')) {
      if (Array.isArray(story?.videos) && Array.isArray(story.sources) && /^(?:[\w-]{11}|web-[a-f0-9]{20})$/.test(storyId(story))) {
        saved.set(storyId(story), story)
      }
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
  }
  sheet.onclose = () => question?.abort()

  function sources(story) {
    dialog(story.videos.length ? 'Video e fonti' : 'Fonti')
    content.append(node('h3', '', story.title))
    references(content, story)
  }

  function references(container, story) {
    if (story.videos.length) container.append(node('h3', '', 'Video della notizia'))
    for (const [i, video] of story.videos.entries()) {
      if (!/^[\w-]{11}$/.test(video.id)) continue
      const start = i === 0 && !story.clips && story.clip ? story.clip.start : 0
      const b = button('news-source', video.title, 'play', () => {
        if (sheet.open) sheet.close()
        play(video, start, true)
      })
      const label = i === 0 && !story.clips && story.clip ? ' · Da ' + timecode(start) : ''
      const text = node('span', '', video.title)
      text.append(node('small', '', video.author + ' · ' + timecode(video.duration) + label))
      b.lastChild.replaceWith(text)
      container.append(b)
    }
    container.append(node('h3', '', story.videos.length ? 'Riscontri esterni' : 'Fonti della notizia'))
    if (!story.sources.length) container.append(node('p', 'muted', 'Nessun riscontro esterno disponibile per questa sintesi.'))
    if (story.check) container.append(node('p', 'news-check', story.check))
    for (const source of story.sources) {
      const url = URL.parse(source.url)
      if (url?.protocol !== 'https:') continue
      const a = node('a', 'news-source')
      a.href = url.href
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      const text = node('span', '', source.title.replace(url.hostname + ' · ', ''))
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
        const body = { id: storyId(story), question: input.value.trim() }
        const data = await api('/news/ask', { method: 'POST', body, signal })
        answer.textContent = data.answer
      } catch (error) {
        if (!signal.aborted) answer.textContent = error.message
      } finally { send.disabled = false }
    }
    content.append(node('h3', '', story.title), form, answer)
    input.focus()
  }

  function poster(item, large = false) {
    if (!item) {
      const icon = node('span', 'news-poster news-paper')
      icon.append(glyph('news'))
      return icon
    }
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
    const item = story.clips && !story.clip ? null : story.videos[0]
    if (!item) {
      const header = node('div', 'news-web')
      header.append(metadata(story), glyph('news'))
      return header
    }
    const cover = node('div', 'news-cover')
    const open = button('news-open', 'Riproduci nel mini player', 'play',
      () => play(item, story.clip?.start || 0, false, story.clips && story.clip?.end), true)
    cover.append(poster(item, large), metadata(story), open)
    if (story.clip && !large) {
      const caption = node('span', 'news-clip', story.clips ? story.clips.length + ' novità' : 'Da ' + timecode(story.clip.start))
      caption.title = story.clip.label + ' · Minuto suggerito dal testo'
      cover.append(caption)
    }
    return cover
  }

  function metadata(story) {
    const item = story.videos[0]
    const meta = node('span', 'news-meta')
    const relative = item?.published?.match(/^(\d+) (minut[oi]|ora|ore|giorn[oi]|minutes?|hours?|days?) (?:fa|ago)$/)
    let published = item?.published
    const ageMinutes = relative && story.fetched
      ? (Date.now() - story.fetched) / 60000 + relative[1] * (/^min/.test(relative[2]) ? 1 : /^(or|hour)/.test(relative[2]) ? 60 : 1440)
      : story.publishedAt ? (Date.now() - story.publishedAt) / 60000 : null
    if (ageMinutes !== null) {
      const age = Math.max(1, Math.floor(ageMinutes))
      published = age < 60 ? age + ' min fa' : age < 1440 ? Math.floor(age / 60) + ' h fa' : Math.floor(age / 1440) + ' g fa'
    }
    meta.append(node('strong', '', story.category || 'Attualità'))
    if (published) meta.append(glyph('clock'), node('span', '', published))
    return meta
  }

  function tune(story, reading) {
    const topic = story.topic || story.title.slice(0, 80)
    dialog('Personalizza il feed')
    content.append(node('h3', '', topic))
    const current = edition.rules?.find(r => r.topic === topic)?.action
    for (const [action, label] of Object.entries(feedbackLabels)) {
      const icon = { more: 'like', less: 'like', follow: 'add', hide: 'dismiss' }[action]
      const b = button('news-source news-rule ' + action, label, icon, async () => {
        if (b.disabled) return
        b.disabled = true
        const clear = action === current
        try {
          const data = await api('/news/feedback', { method: 'POST', body: { id: storyId(story), topic, action: clear ? 'clear' : action } })
          accept(data)
          sheet.close()
          if (reading && action === 'hide') showFeed()
          notify(clear ? 'Preferenza rimossa' : 'Preferenza salvata per “' + topic + '”')
        } catch (error) {
          content.append(node('p', 'error', error.message))
        } finally { b.disabled = false }
      })
      b.setAttribute('aria-pressed', String(current === action))
      content.append(b)
    }
    content.append(node('p', 'muted', 'Le preferenze orientano anche le prossime ricerche. Puoi rimuoverle nelle impostazioni News.'))
  }

  function actionsFor(story, reading = false) {
    const id = storyId(story)
    const actions = node('div', 'news-actions')
    if (reading) {
      actions.append(button('news-references', 'Tutte le news', 'back', showFeed))
    } else {
      const count = story.sources.length
      actions.append(button('news-references', (story.videos.length ? story.videos.length + ' video · ' : '') + (count ? count + (count === 1 ? ' fonte' : ' fonti') : '0 fonti'),
        count ? 'link' : 'info', () => sources(story)))
    }
    const mark = button('icon-button', 'Salva notizia', 'save', () => {
      if (saved.has(id)) saved.delete(id)
      else {
        saved.set(id, story)
        if (saved.size > 80) saved.delete(saved.keys().next().value)
      }
      try { localStorage.setItem(storage, JSON.stringify([...saved.values()])) } catch { notify('Salvataggio solo in questa sessione.') }
      mark.setAttribute('aria-pressed', String(saved.has(id)))
      if (!reading && category === 'Salvate') renderCards()
    }, true)
    mark.setAttribute('aria-pressed', String(saved.has(id)))
    actions.append(mark)
    const current = edition.articles.find(a => storyId(a) === id)
    if (current && (!current.original || edition.updated)) {
      actions.append(button('icon-button news-options', 'Personalizza il feed', 'more', () => tune(story, reading), true))
      if (!current.original) actions.append(button('news-ask', 'Chiedi', 'sparkle', () => ask(story)))
    }
    return actions
  }

  function highlights(story, full = false) {
    const rows = node('div', 'news-highlights')
    if (story.listing) rows.classList.add('news-listing')
    if (story.compared) {
      const count = story.compared
      const label = count === 1 ? '1 video esaminato' : count + ' video confrontati'
      rows.append(node('p', 'news-comparison', label + (story.transcribed ? '' : ' · Da capitoli e descrizioni')))
    }
    const clips = full ? story.clips : story.clips.slice(0, story.listing ? 4 : 3)
    for (const clip of clips) {
      const video = clip.videoId ? story.videos.find(v => v.id === clip.videoId) : story.videos[0]
      const kind = clip.demo ? 'Demo' : 'Capitolo'
      const timed = video && Number.isInteger(clip.start)
      const time = timed ? timecode(clip.start) : ''
      const row = timed ? button('news-moment', 'Riproduci ' + clip.model + ' · ' + kind + ' da ' + time,
        'play', () => play(video, clip.start, false, clip.end), true) : node('div', 'news-moment news-brief')
      const heading = node('span', 'news-moment-head')
      heading.append(node('strong', '', clip.model))
      if (timed) heading.append(node('small', '', kind + ' · ' + time))
      const text = node('span')
      text.append(heading, node('span', 'news-novelty', clip.label))
      if (clip.videoIds?.length > 1) text.append(node('small', 'news-common', 'Ne parlano ' + clip.videoIds.length + ' video'))
      if (full && clip.videoId && !clip.source && !story.listing) text.append(node('small', 'news-common', 'Dal video · Senza riscontro esterno'))
      row.append(text)
      rows.append(row)
      const links = node('div', 'news-item-links')
      if (!timed && video) {
        links.append(button('news-item-video', 'Video', 'play', () => play(video, 0, false)))
      }
      if (full) {
        for (const id of clip.videoIds || []) {
          const other = story.videos.find(v => v.id === id)
          if (other && other !== video) links.append(button('news-item-video', other.author, 'play', () => play(other, 0, false)))
        }
      }
      const source = clip.source && story.sources.find(s => s.url === clip.source.url)
      if (source && URL.parse(source.url)?.protocol === 'https:') {
        const a = node('a', 'news-item-source', full ? new URL(source.url).hostname.replace(/^www\./, '') : 'Fonte')
        a.href = source.url
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        a.prepend(glyph('link'))
        links.append(a)
      }
      if (links.childElementCount) rows.append(links)
    }
    if (!full && clips.length < story.clips.length) {
      rows.append(button('news-all-moments', 'Tutte le novità (' + story.clips.length + ')', null, () => openStory(story)))
    }
    if (full) {
      const notes = []
      if (story.clips.some(c => c.demo)) notes.push('Le demo sono individuate dal parlato.')
      if (story.clips.some(c => !c.demo && Number.isInteger(c.start))) notes.push('I capitoli partono dai tempi indicati dall’autore.')
      if (story.captionLimited) notes.push('YouTube ha limitato l’accesso ai sottotitoli.')
      if (story.compared) notes.push('Trascrizioni disponibili per ' + story.transcribed + ' video su ' + story.compared + '.')
      rows.append(node('p', 'news-caption', notes.join(' ')))
    }
    return rows
  }

  function article(story) {
    const card = node('article', 'news-card')
    const body = node('div', 'news-copy')
    const title = node('h2')
    title.append(button('news-title', story.title, null, () => openStory(story)))
    if (!story.clips && story.category === 'Mondo') card.classList.add('news-headline')
    if (story.change) body.append(node('span', 'news-updated', 'Aggiornata'))
    body.append(title)
    if (story.clips) body.append(highlights(story))
    else if (story.category !== 'Mondo') body.append(node('p', '', story.summary))
    card.append(coverFor(story), body, actionsFor(story))
    card.onclick = event => {
      if (event.target.closest('button, a, .news-actions') || !window.getSelection()?.isCollapsed) return
      openStory(story)
    }
    return card
  }

  function reader(story) {
    const layout = node('div', 'news-reader')
    const article = node('article', 'news-story')
    const body = node('div', 'news-text')
    body.append(node('h2', '', story.title), story.clips ? highlights(story, true) : node('p', 'news-lead', story.summary))
    if (story.change) {
      const change = node('div', 'news-change')
      change.append(node('strong', '', 'Cosa è cambiato'), node('p', '', story.change))
      body.append(change)
    }
    if (story.detail) body.append(node('p', '', story.detail))
    references(body, story)
    article.append(coverFor(story, true))
    if (story.clip && !story.clips) article.append(node('p', 'news-caption', story.clip.label + ' · Da ' + timecode(story.clip.start)))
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
    const topics = edition.articles.map(a => a.topic).filter(Boolean)
    const recurring = topics.filter(name => topics.indexOf(name) !== topics.lastIndexOf(name) ||
      edition.rules?.some(r => r.action === 'follow' && r.topic === name))
    const categories = [...new Set(['Per te', 'Principali', 'Tutte',
      ...(edition.settings?.location ? ['Locali'] : []), ...edition.articles.map(a => a.category).filter(Boolean),
      ...recurring.map(name => '#' + name), 'Salvate'])]
    if (!categories.includes(category)) category = 'Per te'
    filters.replaceChildren(...categories.map(name => {
      const filter = button('', name.replace(/^#/, ''), name === 'Salvate' ? 'save' : null, () => {
        category = name
        renderCards()
        filters.querySelector('[aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
      filter.setAttribute('aria-pressed', String(category === name))
      return filter
    }))
    const stories = category === 'Salvate' ? [...saved.values()].reverse()
      : newsFilter(edition, category)
    cards.replaceChildren(...stories.map(article))
    if (!stories.length && !edition.updating) {
      const message = category === 'Salvate' ? 'Le notizie salvate su questo dispositivo appariranno qui.'
        : category === 'Locali' ? 'Nessuna notizia locale in questa edizione.' : 'Nessuna notizia per questi filtri.'
      cards.append(node('p', 'muted', message))
    }
  }
  heading.append(update, button('icon-button', 'Impostazioni News', 'settings', preferences, true))
  controls.append(filters, heading)

  function accept(data) {
    const changed = !edition || edition.updated !== data.updated || edition.articles.length !== data.articles.length ||
      JSON.stringify([edition.settings, edition.rules]) !== JSON.stringify([data.settings, data.rules])
    for (const story of data.articles) story.fetched = data.updated
    edition = data
    const when = data.updated && new Date(data.updated).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    update.textContent = data.updating ? 'Aggiorno…' : when || ''
    info.textContent = data.updating ? (data.updated ? 'Aggiorno la rassegna…' : 'Preparo la rassegna dal feed News di YouTube…') : data.error || data.warning || ''
    if (changed) {
      let dirty = false
      for (const story of data.articles) {
        const id = storyId(story)
        if (saved.has(id) && !story.original) { saved.set(id, story); dirty = true }
      }
      if (dirty) try { localStorage.setItem(storage, JSON.stringify([...saved.values()])) } catch {}
      if (cards.isConnected) renderCards()
    }
  }

  async function load(refresh = false) {
    clearTimeout(poll)
    request?.abort()
    request = new AbortController()
    const { signal } = request
    if (refresh) update.textContent = 'Aggiorno…'
    try {
      const data = await api(refresh ? '/news/refresh' : '/news', { method: refresh ? 'POST' : 'GET', signal })
      if (signal.aborted) return
      if (!data.updated && !data.articles.length && !data.error && !data.updating && !refresh) return load(true)
      accept(data)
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
  let initialSettings
  function showRules(rules = []) {
    const panel = $('#news-rules')
    panel.hidden = !rules.length
    const rows = panel.querySelector('div')
    rows.replaceChildren()
    for (const { topic, action } of rules) {
      const row = node('div', 'news-rule-row')
      const text = node('span', '', topic)
      text.append(node('small', 'muted', feedbackLabels[action]))
      row.append(text, button('icon-button', 'Rimuovi preferenza per ' + topic, 'close', async () => {
        try {
          const data = await api('/news/feedback', { method: 'POST', body: { topic, action: 'clear' } })
          accept(data)
          showRules(data.rules)
        } catch (error) { note.textContent = error.message }
      }, true))
      rows.append(row)
    }
  }
  async function preferences() {
    try {
      const { settings: s, rules } = await api('/news')
      initialSettings = s
      for (const key of ['interests', 'exclude', 'location']) $('#news-' + key).value = s[key] || ''
      $('#news-world').checked = s.international !== false
      showRules(rules)
      form.querySelector('details.news-schedule').open = false
      note.textContent = ''
      mode.value = s.mode
      hours.value = s.hours
      engine.value = s.engine
      times.replaceChildren()
      s.times.forEach(addTime)
      scheduleMode()
      settings.showModal()
      settings.scrollTop = 0
    } catch (error) { notify(error.message) }
  }
  $('#news-preferences').onclick = preferences
  form.onsubmit = async event => {
    event.preventDefault()
    const body = { interests: $('#news-interests').value, exclude: $('#news-exclude').value, location: $('#news-location').value,
      international: $('#news-world').checked, mode: mode.value, engine: engine.value, hours: Number(hours.value),
      times: [...times.querySelectorAll('input')].map(i => i.value) }
    try {
      const changed = ['interests', 'exclude', 'location', 'international'].some(key => initialSettings[key] !== body[key])
      const data = await api('/news/settings', { method: 'POST', body })
      accept(data)
      settings.close()
      if (changed && body.mode !== 'manual') {
        category = 'Per te'
        if (cards.isConnected) {
          renderCards()
          load(true)
        } else {
          accept(await api('/news/refresh', { method: 'POST' }))
          notify('Preferenze salvate. Aggiorno le News…')
        }
      } else notify(changed ? 'Preferenze salvate. Aggiorna News per cercare nuove notizie.' : 'Impostazioni News salvate')
    } catch (error) {
      if (settings.open) note.textContent = error.message
      else notify(error.message)
    }
  }
  return { enter, leave, refresh: () => load(true) }
}
