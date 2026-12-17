import { glyph } from './icons.js'
import { clipRange, newsPlayer, timecode } from './news-player.js'

const $ = selector => document.querySelector(selector)

const storyId = story => story.id || story.videos[0]?.id
const feedbackLabels = { more: 'Più notizie come questa', less: 'Meno notizie come questa', follow: 'Segui argomento', hide: 'Nascondi argomento' }

export function newsTheme(story) {
  if (story.local) return 'Locali'
  if (story.listing) {
    const { icon } = collectionInfo(story)
    if (icon === 'clapper') return 'Cinema e TV'
    if (icon === 'gamepad') return 'Videogiochi'
  }
  // Existing editions and saved articles predate the separate subject labels.
  const text = [story.topic, story.title, story.summary].join(' ')
  if (['AI e tech', 'Mondo'].includes(story.category) && /\b(IA|ia|AI|intelligenza artificiale|Intelligenza artificiale|artificial intelligence)\b/.test(text)) return 'IA'
  if (story.category === 'AI e tech') return 'Tech'
  if (story.category === 'Mondo' && /\b(geopolitica|conflitt[oi]|guerra|tregua|cessate il fuoco|diploma\w+|sanzioni|negoziati|vertice|militar\w+|invasione)\b/i.test(text)) return 'Geopolitica'
  return story.category || 'Attualità'
}

export function clipGroups(clips) {
  const groups = new Map()
  for (const clip of clips) {
    const [model, ...features] = clip.model.split(' · ')
    const key = model.toLowerCase().trim()
    if (!groups.has(key)) groups.set(key, { model, items: [] })
    groups.get(key).items.push({ clip, feature: features.join(' · ') })
  }
  return [...groups.values()]
}

export function newsFilter(edition, category) {
  const { articles, main, forYou } = edition
  if (category === 'Per te' || category === 'Principali') {
    const ids = category === 'Per te' ? forYou : main
    return ids ? ids.map(id => articles.find(a => storyId(a) === id)).filter(Boolean) : articles
  }
  if (category === 'AI e tech') return articles.filter(a => a.category === category)
  if (category.startsWith('#')) return articles.filter(a => a.topic === category.slice(1))
  return articles.filter(a => category === 'Tutte' || newsTheme(a) === category)
}

export function newsSections(stories) {
  const headlines = [], local = [], roundups = [], releases = []
  for (const story of stories) {
    if (story.clips?.length) (story.listing ? releases : roundups).push(story)
    else (story.local ? local : headlines).push(story)
  }
  return { opening: headlines.slice(0, 3), roundups, releases, local, more: headlines.slice(3) }
}

export function clipVideo(story, clip) {
  if (clip.videoId) return story.videos.find(v => v.id === clip.videoId)
  // Older single-video chapters had no explicit video mapping.
  if (!clip.videoIds && Number.isInteger(clip.start) && story.videos.length === 1) return story.videos[0]
}

function collectionInfo(story) {
  const topic = story.topic || story.title || 'Raccolta'
  const title = topic.charAt(0).toUpperCase() + topic.slice(1)
  if (!story.listing) return { title, icon: 'sparkle' }
  if (/\b(videogiochi|giochi|gaming|games)\b/i.test(topic)) return { title, icon: 'gamepad' }
  if (/\b(film|cinema|serie tv|corti|cortometraggi)\b/i.test(topic)) {
    const combined = /film/i.test(topic) && /serie/i.test(topic) && /cort/i.test(topic)
    return { title: combined ? 'Film, serie TV e corti' : title, icon: 'clapper' }
  }
  return { title, icon: 'grid' }
}

export function createNewsView({ api, node, notify, list, play, stream, pauseMain, openStory, showFeed }) {
  const player = newsPlayer({ node, button, stream, pauseMain })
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
  const config = button('icon-button', 'Impostazioni News', 'settings', preferences, true)
  const update = node('span', 'muted')
  const info = node('p', 'status')
  info.setAttribute('role', 'status')
  const cards = node('div', 'news-grid')
  let edition, poll, request, question, category = 'Per te'
  let selectedMoment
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

  function preview(item, clip, large = false, chapter = false) {
    const timed = Number.isInteger(clip?.start)
    const time = timed ? (clip.demo ? 'Demo · ' : 'Da ') + timecode(clip.start) : ''
    const range = clipRange(item, clip)
    const label = (range ? 'Riproduci spezzone · ' : 'Riproduci nel mini player · ') + (clip?.model || item.title) + (time ? ' · ' + time : '')
    const cover = node('div', 'news-cover')
    const open = button('news-open', label, 'play', () => {
      if (range) player.open(cover, item, clip)
      else play(item, timed ? clip.start : 0, false)
    }, true)
    if (chapter && range) {
      cover.classList.add('news-playable')
      cover.append(node('span', 'news-interval', (clip.demo ? 'Demo · ' : '') + timecode(range.start) + ' – ' + timecode(range.end)))
    } else if (time) open.append(node('span', '', time))
    cover.append(poster(item, large), open)
    return cover
  }

  function metadata(story) {
    const item = story.videos[0]
    const meta = node('div', 'news-meta')
    let published = item?.published?.replace(/^(?:Streamed|Premiered|Trasmesso in streaming|Trasmesso in diretta) /i, '')
    const relative = published?.match(/^(\d+) (minut[oi]|ora|ore|giorn[oi]|minutes?|hours?|days?) (?:fa|ago)$/)
    const ageMinutes = relative && story.fetched
      ? (Date.now() - story.fetched) / 60000 + relative[1] * (/^min/.test(relative[2]) ? 1 : /^(or|hour)/.test(relative[2]) ? 60 : 1440)
      : story.publishedAt ? (Date.now() - story.publishedAt) / 60000 : null
    if (ageMinutes !== null) {
      const age = Math.max(1, Math.floor(ageMinutes))
      published = age < 60 ? age + ' min fa' : age < 1440 ? Math.floor(age / 60) + ' h fa' : Math.floor(age / 1440) + ' g fa'
    }
    meta.append(node('strong', '', newsTheme(story)))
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
    const count = story.sources.length
    const refs = (story.videos.length ? story.videos.length + ' video · ' : '') + count + (count === 1 ? ' fonte' : ' fonti')
    if (reading) {
      actions.append(button('news-references', 'Tutte le news', 'back', showFeed))
    }
    const mark = button('icon-button news-save', 'Salva notizia', 'save', () => {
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
    const canTune = current && (!current.original || edition.updated)
    const canAsk = current && !current.original
    if (!reading) {
      actions.classList.add('news-compact')
      actions.append(button('icon-button news-more', 'Altre opzioni per ' + story.title, 'more', () => {
        dialog('Opzioni')
        content.append(node('h3', '', story.title), button('news-source', refs, 'link', () => sources(story)))
        if (canAsk) content.append(button('news-source', 'Chiedi', 'sparkle', () => ask(story)))
        if (canTune) content.append(button('news-source', 'Personalizza il feed', 'sliders', () => tune(story, reading)))
      }, true))
    } else {
      if (canTune) actions.append(button('icon-button news-options', 'Personalizza il feed', 'more', () => tune(story, reading), true))
      if (canAsk) actions.append(button('news-ask', 'Chiedi', 'sparkle', () => ask(story)))
    }
    return actions
  }

  function openMoment(story, clip) {
    selectedMoment = clip
    openStory(story)
  }

  function moment(story, clip, full) {
    const video = clipVideo(story, clip)
    const entry = node('div', 'news-moment')
    if (video && (story.listing || clipRange(video, clip))) entry.append(preview(video, clip))
    const copy = node('div', 'news-item-copy')
    entry.append(copy)
    if (!full) {
      copy.append(button('news-title', clip.model, null, () => openMoment(story, clip)))
      entry.onclick = event => {
        event.stopPropagation()
        if (!event.target.closest('button, a, .news-inline') && window.getSelection()?.isCollapsed) openMoment(story, clip)
      }
      return entry
    }

    if (selectedMoment === clip) entry.classList.add('news-selected')
    copy.append(node('strong', '', clip.model), node('span', 'news-novelty', clip.label))
    const links = node('div', 'news-item-links')
    if (video) {
      for (const id of clip.videoIds || []) {
        const other = story.videos.find(v => v.id === id)
        if (other && other !== video) links.append(button('news-item-video', other.author, 'play', () => play(other, 0, false)))
      }
      if (!clip.source && !story.listing) links.append(node('small', '', 'Senza riscontro esterno'))
    }
    const source = clip.source && story.sources.find(s => s.url === clip.source.url)
    if (source && URL.parse(source.url)?.protocol === 'https:') {
      const a = node('a', 'news-item-source', new URL(source.url).hostname.replace(/^www\./, ''))
      a.href = source.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.prepend(glyph('link'))
      links.append(a)
    }
    if (links.childElementCount) copy.append(links)
    return entry
  }

  // A single screen for the roundup. Changing chapter never starts a video
  // unless the user pressed a play button.
  function chapters(story) {
    const board = node('div', 'news-chapters')
    const stage = node('div', 'news-stage')
    const menu = node('div', 'news-program')
    const rows = new Map()
    const groups = clipGroups(story.clips)
    const details = category === newsTheme(story)
    const heading = node('div', 'news-program-heading', 'Novità')
    heading.append(node('span', '', story.clips.length === 1 ? '1 passaggio' : story.clips.length + ' passaggi'))
    const scroll = node('div', 'news-tracks')
    menu.append(heading, scroll)
    function select(clip, launch) {
      player.close()
      for (const [other, row] of rows) {
        row.classList.toggle('is-current', other === clip)
        row.querySelector('.news-pick').setAttribute('aria-pressed', String(other === clip))
      }
      const video = clipVideo(story, clip)
      const cover = clipRange(video, clip) && preview(video, clip, true, true)
      const copy = node('div', 'news-feature-copy')
      const [model, ...features] = clip.model.split(' · ')
      const title = button('news-title', features.join(' · ') || model, null, () => openMoment(story, clip))
      title.append(glyph('right'))
      if (features.length) copy.append(node('span', 'news-model', model))
      copy.append(title)
      if (details) {
        const description = clip.label || ''
        copy.append(node('span', 'news-novelty', description.charAt(0).toUpperCase() + description.slice(1)))
      }
      stage.replaceChildren()
      if (cover) stage.append(cover)
      stage.append(copy)
      if (launch && cover) {
        player.open(cover, video, clip)
        if (cover.getBoundingClientRect().top < 70) cover.scrollIntoView({ block: 'center' })
      }
    }
    for (const { model, items } of groups) {
      const group = node('div', 'news-product')
      group.append(node('strong', '', model))
      for (const { clip, feature } of items) {
        const row = node('div', 'news-track')
        rows.set(clip, row)
        const video = clipVideo(story, clip)
        const range = clipRange(video, clip)
        const choose = button('news-pick', feature || clip.label || model, null, () => select(clip, false))
        row.append(choose)
        if (range) {
          const play = button('news-sample', 'Riproduci ' + clip.model, 'play', () => select(clip, true), true)
          play.append(node('span', '', timecode(range.end - range.start)))
          row.append(play)
        }
        group.append(row)
      }
      scroll.append(group)
    }
    select(story.clips.find(c => clipRange(clipVideo(story, c), c)) || story.clips[0], false)
    board.append(stage, menu)
    return board
  }

  function highlights(story, full = false) {
    const rows = node('div', 'news-highlights')
    if (story.listing && !full) rows.classList.add('news-gallery', 'rail')
    if (full && story.compared) {
      const count = story.transcribed || story.compared
      const label = count === 1 ? '1 video esaminato' : count + ' video confrontati'
      rows.append(node('p', 'news-comparison', label + (story.transcribed ? '' : ' · Da capitoli e descrizioni')))
    }
    for (const clip of story.clips) rows.append(moment(story, clip, full))
    if (full) {
      const notes = []
      if (story.clips.some(c => c.demo)) notes.push('Le demo sono individuate dal parlato.')
      if (story.clips.some(c => !c.demo && Number.isInteger(c.start))) notes.push('I minutaggi indicano l’inizio dei passaggi nel video.')
      if (story.incomplete) notes.push('Il modello ha analizzato solo una parte delle trascrizioni.')
      if (story.captionLimited) notes.push('YouTube ha limitato l’accesso ai sottotitoli.')
      if (story.compared) notes.push('Trascrizioni disponibili per ' + story.transcribed + ' video su ' + story.compared + ' selezionati.')
      if (notes.length) rows.append(node('p', 'news-caption', notes.join(' ')))
    }
    return rows
  }

  function cardFor(story, style) {
    const card = node('article', 'news-card ' + style)
    card.onclick = event => {
      if (event.target.closest('button, a, .news-actions, .news-program, .news-inline') || !window.getSelection()?.isCollapsed) return
      openStory(story)
    }
    return card
  }

  function article(story, feature = false) {
    const card = cardFor(story, feature ? 'news-feature' : 'news-brief')
    const body = node('div', 'news-copy')
    const title = node('h2')
    title.append(button('news-title', story.title, null, () => openStory(story)))
    const meta = metadata(story)
    if (story.change) meta.append(node('span', 'news-updated', 'Aggiornata'))
    const actions = actionsFor(story)
    if (feature) {
      meta.append(actions)
      body.append(meta)
    } else card.append(meta, actions)
    body.append(title)
    if (story.videos.length) card.append(preview(story.videos[0], story.clip, feature))
    card.append(body)
    return card
  }

  function sectionHeading(title, icon, story) {
    const header = node('header', 'news-section-head')
    const h = node('h2')
    h.append(glyph(icon))
    if (story) {
      const link = button('news-title', title, null, () => openStory(story))
      link.append(glyph('right'))
      h.append(link, node('span', 'news-count', story.clips.length))
    } else h.append(title)
    header.append(h)
    return header
  }

  const galleries = new ResizeObserver(entries => {
    for (const { target } of entries) target.onscroll()
  })

  function galleryControls(rows) {
    const nav = node('div', 'news-arrows')
    function move(direction) {
      rows.scrollBy({ left: direction * rows.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    }
    const prev = button('icon-button', 'Scorri indietro', 'back', () => move(-1), true)
    const next = button('icon-button', 'Scorri avanti', 'right', () => move(1), true)
    nav.append(prev, next)
    rows.onscroll = () => {
      const end = rows.scrollWidth - rows.clientWidth
      nav.hidden = end <= 1
      prev.disabled = rows.scrollLeft < 1
      next.disabled = rows.scrollLeft >= end - 1
    }
    galleries.observe(rows)
    return nav
  }

  function collection(story) {
    const card = cardFor(story, 'news-collection')
    const { title, icon } = collectionInfo(story)
    const header = sectionHeading(title, icon, story)
    const rows = story.listing ? highlights(story) : chapters(story)
    const age = metadata(story).querySelector('span')
    if (age) header.append(age)
    header.append(actionsFor(story))
    if (story.listing && story.clips.length > 1) header.append(galleryControls(rows))
    card.append(header, rows)
    return card
  }

  function headlines(items, title, icon) {
    const section = node('section', title ? 'news-group' : 'news-opening')
    if (title) section.append(sectionHeading(title, icon))
    const rows = node('div', 'news-briefs')
    for (const [i, story] of items.entries()) {
      if (!title && !i) section.append(article(story, true))
      else rows.append(article(story))
    }
    if (rows.childElementCount) section.append(rows)
    return section
  }

  function reader(story) {
    const layout = node('div', 'news-reader')
    const article = node('article', 'news-story')
    const body = node('div', 'news-text')
    body.append(node('h2', '', story.clips ? collectionInfo(story).title : story.title), story.clips ? highlights(story, true) : node('p', 'news-lead', story.summary))
    if (story.change) {
      const change = node('div', 'news-change')
      change.append(node('strong', '', 'Cosa è cambiato'), node('p', '', story.change))
      body.append(change)
    }
    if (story.detail) body.append(node('p', '', story.detail))
    references(body, story)
    if (story.videos.length && !story.clips) article.append(preview(story.videos[0], story.clip, true))
    body.prepend(metadata(story))
    if (story.clip && !story.clips) article.append(node('p', 'news-caption', story.clip.label + ' · Da ' + timecode(story.clip.start)))
    article.append(body)
    layout.append(actionsFor(story, true), article)
    list.replaceChildren(layout)
    if (selectedMoment) {
      selectedMoment = null
      body.querySelector('.news-selected')?.scrollIntoView({ block: 'center' })
    }
  }

  function renderCards() {
    const topics = edition.articles.map(a => a.topic).filter(Boolean)
    const recurring = topics.filter(name => topics.indexOf(name) !== topics.lastIndexOf(name) ||
      edition.rules?.some(r => r.action === 'follow' && r.topic === name))
    player.close()
    const themes = new Set(['Geopolitica', 'IA', 'Locali', 'Scienza', ...edition.articles.map(newsTheme)])
    const primary = ['Per te', ...themes, 'Tutte', 'Principali']
    const extra = [...new Set(recurring.map(name => '#' + name))]
    if (![...primary, ...extra, 'Salvate'].includes(category)) category = 'Per te'
    const label = name => name.replace(/^#/, '')
    function filterButton(name, style, icon, compact) {
      const filter = button(style, label(name), icon, () => {
        if (sheet.open) sheet.close()
        category = name
        renderCards()
      }, compact)
      filter.setAttribute('aria-pressed', String(category === name))
      return filter
    }
    const choose = button('icon-button news-topics', 'Tutti i temi', 'sliders', () => {
      dialog('Temi e preferenze')
      content.append(button('news-source', 'Impostazioni News', 'settings', () => {
        sheet.close()
        preferences()
      }), filterButton('Salvate', 'news-source news-rule', 'save'))
      for (const name of [...primary, ...extra]) content.append(filterButton(name, 'news-source news-rule'))
    }, true)
    choose.setAttribute('aria-pressed', String(extra.includes(category) || category === 'Salvate'))
    const tabs = primary.map(name => filterButton(name, 'news-tab'))
    filters.replaceChildren(...tabs)
    heading.replaceChildren(update, choose, filterButton('Salvate', 'icon-button news-saved', 'save', true), config)
    const active = tabs[primary.indexOf(category)]
    if (active) {
      const offset = active.offsetLeft
      if (offset < filters.scrollLeft || offset + active.offsetWidth > filters.scrollLeft + filters.clientWidth) {
        filters.scrollLeft = Math.max(0, offset - 30)
      }
    }
    const stories = category === 'Salvate' ? [...saved.values()].reverse()
      : newsFilter(edition, category)
    galleries.disconnect()
    cards.replaceChildren()
    if (extra.includes(category) || category === 'Salvate') {
      const reset = button('news-reset', label(category), null, () => {
        category = 'Per te'
        renderCards()
      })
      reset.append(glyph('close'))
      reset.setAttribute('aria-label', 'Rimuovi filtro ' + label(category))
      cards.append(reset)
    }
    const { opening, roundups, releases, local, more } = newsSections(stories)
    const focused = themes.has(category)
    if (opening.length && !focused) cards.append(headlines(opening))
    for (const story of [...roundups, ...releases]) cards.append(collection(story))
    if (opening.length && focused) cards.append(roundups.length ? headlines([...opening, ...more], 'Altre notizie', 'news') : headlines(opening))
    if (local.length) cards.append(headlines(local, 'Notizie locali', 'pin'))
    if (more.length && !(focused && roundups.length)) cards.append(headlines(more, 'Altre notizie', 'news'))
    if (!stories.length && !edition.updating) {
      const message = category === 'Salvate' ? 'Le notizie salvate su questo dispositivo appariranno qui.'
        : 'Nessuna notizia per “' + label(category) + '” in questa edizione.'
      cards.append(node('p', 'muted', message))
    }
  }
  heading.append(update, config)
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
    player.close()
    request?.abort()
    galleries.disconnect()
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
  return { enter, leave, pause: player.pause, refresh: () => load(true) }
}
