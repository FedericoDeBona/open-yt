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

export function newsTags(edition) {
  if (edition.settings?.tags?.length) return edition.settings.tags
  const names = new Set(edition.articles.map(newsTheme))
  return [...names].map(name => ({ name, theme: name, queries: name, scope: '' }))
}

// Scheduled updates can return several “tag · message” warnings together.
export function newsStatus({ updating, activeTag, settings, error, warning = '' }, category) {
  if (category === 'Salvate') return ''
  if (updating) return activeTag ? '' : 'Aggiorno la rassegna…'
  if (error || !warning || !settings.tags) return error || warning
  const prefix = category + ' · '
  const start = (' ' + warning).indexOf(' ' + prefix)
  if (start < 0) return warning.includes(' · ') ? '' : warning
  let message = warning.slice(start + prefix.length)
  for (const tag of settings.tags) message = message.split(' ' + tag.name + ' · ')[0]
  return message
}

export function taggedStories(articles, tag) {
  return articles.filter(story => {
    if (story.tag) return story.tag === tag.name
    if (newsTheme(story) !== tag.theme) return false
    if (tag.theme !== 'Locali' || tag.name === 'Locali') return true
    return [story.topic, story.title, story.summary].join(' ').toLowerCase().includes(tag.name.toLowerCase())
  })
}

export function tagFeed(edition, tag) {
  if (!tag) return []
  if (edition.draft?.tag === tag.name) return [edition.draft]
  const stories = taggedStories(edition.articles, tag)
  const recaps = stories.filter(story => story.clips?.length)
  // Only installations without configured tags still generate standalone articles.
  return edition.settings.tags || recaps.length ? recaps : stories
}

export function clipGroups(clips) {
  const groups = new Map()
  for (const clip of clips) {
    const section = clip.section?.trim() || ''
    const key = section.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim() || clip
    if (!groups.has(key)) groups.set(key, { key, section, items: [] })
    groups.get(key).items.push(clip)
  }
  return [...groups.values()]
}

export function clipTitle(story, clip) {
  // Legacy recaps combined the subject and headline in one field. Keep product
  // names on isolated releases, but avoid repeating the section above every row.
  const [subject, ...rest] = clip.model.split(' · ')
  const repeated = subject === clip.section && story.clips.some(other => other !== clip && other.section === clip.section)
  const legacy = (story.weekly || story.provisional || repeated) && rest.join(' · ')
  const title = clip.headline || legacy || clip.model
  return title.charAt(0).toUpperCase() + title.slice(1)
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

// Older recaps stored only the primary timestamp and a single citation.
export function clipReferences(story, clip) {
  const primary = clipVideo(story, clip)
  const ids = new Set([primary?.id, ...(clip.videoIds || [])])
  const videos = [...ids].map(id => story.videos.find(v => v.id === id)).filter(Boolean)
  const sources = (clip.sources || (clip.source ? [clip.source] : [])).filter(s =>
    story.sources.some(ref => ref.url === s.url))
  const channels = new Set(videos.map(v => v.author?.trim().toLowerCase()).filter(Boolean)).size
  return { videos, sources, channels }
}

export function clipStart(clip, video) {
  if (clip?.videoId === video.id) return clip.start || 0
  return clip?.passages?.find(p => p.videoId === video.id)?.start || 0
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
  const player = newsPlayer({ node, button, stream, pauseMain, onClose: resumeFeed })
  function resumeFeed() {
    if (deferred && cards.isConnected && !sheet.open && !cards.querySelector('.news-inline')) renderCards()
  }
  const settings = $('#news-settings')
  const sheet = $('#news-sheet')
  const content = $('#news-content')
  sheet.addEventListener('close', () => {
    if (sheet.open) return
    if (content.querySelector('.news-inline')) player.close()
    if (content.querySelector('.news-detail')) content.replaceChildren()
    resumeFeed()
  })
  const form = settings.querySelector('form')
  const mode = $('#news-mode')
  const hours = $('#news-hours')
  const times = $('#news-times')
  const engine = $('#news-engine')
  const note = settings.querySelector('.status')
  const filters = node('div', 'news-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'I tuoi tag')
  const menus = ['#refresh', '#desktop-refresh'].map(selector => {
    const menu = button('icon-button news-menu', 'Opzioni News', 'more', options, true)
    if (selector === '#refresh') menu.classList.add('glass')
    menu.setAttribute('aria-haspopup', 'dialog')
    menu.hidden = true
    $(selector).after(menu)
    return menu
  })
  const toolbar = node('div', 'news-toolbar')
  const refresh = button('news-refresh', 'Aggiorna', 'refresh', () => load(true))
  const info = node('p', 'status news-status')
  info.setAttribute('role', 'status')
  const apify = node('div', 'apify-notice')
  apify.setAttribute('role', 'status')
  const cards = node('div', 'news-grid')
  cards.setAttribute('role', 'region')
  const activity = node('div', 'news-activity')
  const phase = node('span')
  const counter = node('span', 'news-counter')
  const track = node('div', 'news-track')
  const fill = node('div')
  track.append(fill)
  activity.setAttribute('role', 'status')
  activity.setAttribute('aria-atomic', 'true')
  activity.append(phase, counter, track)
  let edition, poll, request, category
  let selectedMoment, live, deferred, showDraft = false, sending = false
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
    $('#news-sheet-title').textContent = title
    content.replaceChildren()
    if (!sheet.open) sheet.showModal()
    sheet.scrollTop = 0
  }

  function sources(story) {
    dialog(story.videos.length ? 'Video e fonti' : 'Fonti')
    content.append(node('h3', '', story.title))
    references(content, story)
  }

  function references(container, story, selected) {
    if (story.videos.length) {
      const label = story.channels > 1 ? 'Video da ' + story.channels + ' canali' : 'Video della notizia'
      container.append(node('h3', '', label))
    }
    for (const [i, video] of story.videos.entries()) {
      if (!/^[\w-]{11}$/.test(video.id)) continue
      const start = selected ? clipStart(selected, video) : i === 0 && !story.clips && story.clip ? story.clip.start : 0
      if (selected && i === 0 && clipRange(video, selected)) container.append(preview(video, selected, true, true))
      const b = button('news-source', video.title, 'play', () => {
        if (content.querySelector('.news-inline')) player.close()
        if (sheet.open) sheet.close()
        play(video, start, true)
      })
      const text = node('span', '', video.title)
      const info = [video.author, video.duration && timecode(video.duration)].filter(Boolean)
      if (!selected && start) info.push('Da ' + timecode(start))
      text.append(node('small', '', info.join(' · ')))
      if (selected) {
        const label = start ? 'Apri video a ' + timecode(start) : 'Apri video'
        text.append(node('small', 'news-watch', label))
        b.setAttribute('aria-label', [video.title, video.author, label].filter(Boolean).join(' · '))
      }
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
    const range = clipRange(item, clip)
    const time = timed ? (clip.demo ? 'Demo · ' : 'Da ') + timecode(range?.start ?? clip.start) : ''
    const label = (range ? 'Riproduci spezzone · ' : 'Riproduci nel mini player · ') + (clip?.headline || clip?.model || item.title) + (time ? ' · ' + time : '')
    const cover = node('div', 'news-cover')
    const open = button('news-open', label, 'play', () => {
      if (range) {
        player.open(cover, item, clip)
        const bounds = cover.getBoundingClientRect()
        if (bounds.top < 70 || bounds.bottom > innerHeight - 80) cover.scrollIntoView({ block: 'center' })
      } else play(item, timed ? clip.start : 0, false)
    }, true)
    if (chapter && range) {
      cover.classList.add('news-playable')
      cover.append(node('span', 'news-interval', timecode(range.end - range.start)))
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

  function toggleSaved(story) {
    const id = storyId(story)
    if (saved.has(id)) saved.delete(id)
    else {
      saved.set(id, story)
      if (saved.size > 80) saved.delete(saved.keys().next().value)
    }
    try { localStorage.setItem(storage, JSON.stringify([...saved.values()])) } catch { notify('Salvataggio solo in questa sessione.') }
  }

  function actionsFor(story, reading = false) {
    const id = storyId(story)
    const actions = node('div', 'news-actions')
    const count = story.sources.length
    const refs = (story.videos.length ? story.videos.length + ' video · ' : '') + count + (count === 1 ? ' fonte' : ' fonti')
    if (reading) {
      actions.append(button('news-references', 'Tutte le news', 'back', showFeed))
    }
    if (story.provisional) return actions
    const mark = button('icon-button news-save', 'Salva notizia', 'save', () => {
      toggleSaved(story)
      mark.setAttribute('aria-pressed', String(saved.has(id)))
      if (!reading && category === 'Salvate') renderCards()
    }, true)
    mark.setAttribute('aria-pressed', String(saved.has(id)))
    actions.append(mark)
    const current = edition.articles.find(a => storyId(a) === id)
    const canTune = current && (!current.original || edition.updated)
    if (!reading) {
      actions.classList.add('news-compact')
      actions.append(button('icon-button news-more', 'Altre opzioni per ' + story.title, 'more', () => {
        dialog('Opzioni')
        content.append(node('h3', '', story.title), button('news-source', refs, 'link', () => sources(story)))
        if (canTune) content.append(button('news-source', 'Personalizza il feed', 'sliders', () => tune(story, reading)))
      }, true))
    } else {
      if (canTune) actions.append(button('icon-button news-options', 'Personalizza il feed', 'more', () => tune(story, reading), true))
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
      copy.append(button('news-title', clipTitle(story, clip), null, () => openMoment(story, clip)))
      entry.onclick = event => {
        event.stopPropagation()
        if (!event.target.closest('button, a, .news-inline') && window.getSelection()?.isCollapsed) openMoment(story, clip)
      }
      return entry
    }

    if (selectedMoment === clip) entry.classList.add('news-selected')
    copy.append(node('strong', '', clipTitle(story, clip)), node('span', 'news-novelty', clip.label))
    const links = node('div', 'news-item-links')
    const { videos, sources } = clipReferences(story, clip)
    for (const other of videos) {
      if (other === video) continue
      const start = clipStart(clip, other)
      const label = (other.author || other.title) + (start ? ' · ' + timecode(start) : '')
      links.append(button('news-item-video', label, 'play', () => play(other, start, true)))
    }
    if (video && !sources.length && !story.listing) links.append(node('small', '', 'Senza riscontro esterno'))
    for (const source of sources) {
      if (URL.parse(source.url)?.protocol !== 'https:') continue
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

  function recap(story) {
    const card = cardFor(story, 'news-recap')
    if (story.provisional) live = { card, story, sections: new Map() }
    else if (category === 'Salvate') {
      const head = node('header', 'news-recap-head')
      head.append(button('news-title', collectionInfo(story).title, null, () => openStory(story)), actionsFor(story))
      card.append(head)
    }
    appendGroups(card, story.clips, clip => recapRow(story, clip), story.provisional ? live.sections : undefined)
    return card
  }

  // Append to existing sections during an update so a playing clip keeps its DOM node.
  function appendGroups(container, clips, render, sections = new Map()) {
    for (const { key, section, items } of clipGroups(clips)) {
      if (!section) {
        container.append(...items.map(render))
        continue
      }
      let group = sections.get(key)
      if (!group) {
        const block = node('section', 'news-cluster')
        const heading = node(container.classList.contains('news-recap') ? 'h2' : 'h3', 'news-cluster-title', section)
        const count = node('span')
        heading.append(count)
        block.append(heading)
        container.append(block)
        group = { block, heading, count }
        sections.set(key, group)
      }
      const { block, heading, count } = group
      block.append(...items.map(render))
      const size = block.childElementCount - 1
      heading.hidden = size < 2
      count.textContent = size
    }
  }

  function clipDetails(story, clip) {
    dialog('Dettagli della notizia')
    content.append(node('h3', '', clipTitle(story, clip)), node('p', 'news-detail', clip.label))
    references(content, clipReferences(story, clip), clip)
  }

  function recapRow(story, clip) {
    const video = clipVideo(story, clip)
    const row = node('h3', 'news-recap-row')
    const open = node('button', 'news-title')
    open.type = 'button'
    open.setAttribute('aria-haspopup', 'dialog')
    open.onclick = () => clipDetails(story, clip)
    open.append(node('span', '', clipTitle(story, clip)))
    const meta = node('span', 'news-recap-meta')
    const age = video && metadata({ ...story, videos: [video] }).querySelector('span')
    if (age) meta.append(age)
    const { videos, channels, sources } = clipReferences(story, clip)
    const reports = channels > 1 ? channels + ' canali' : videos.length && videos.length + ' video'
    const web = sources.length && sources.length + (sources.length === 1 ? ' articolo' : ' articoli')
    const refs = [reports, web].filter(Boolean).join(' · ')
    if (refs) {
      const link = node('span', 'news-references', story.provisional ? 'Fonti provvisorie' : 'Fonti · ' + refs)
      link.prepend(glyph('link'))
      meta.append(link)
    }
    if (meta.childElementCount) open.append(meta)
    open.append(glyph('right'))
    row.append(open)
    return row
  }

  function highlights(story, full = false) {
    const rows = node('div', 'news-highlights')
    if (story.listing && !full) rows.classList.add('news-gallery', 'rail')
    if (full && story.provisional) rows.append(node('p', 'news-comparison', 'Recap in preparazione'))
    else if (full && story.compared) {
      const count = story.analyzed || story.transcribed || story.compared
      const label = count === 1 ? '1 video esaminato' : count + ' video confrontati'
      rows.append(node('p', 'news-comparison', label + ((story.analyzed || story.transcribed) ? '' : ' · Da capitoli e descrizioni')))
    }
    if (story.listing) for (const clip of story.clips) rows.append(moment(story, clip, full))
    else appendGroups(rows, story.clips, clip => moment(story, clip, full))
    if (full) {
      const notes = []
      if (story.clips.some(c => c.demo)) notes.push('Le demo sono individuate dal parlato.')
      if (story.clips.some(c => Number.isInteger(c.start))) notes.push('Gli spezzoni includono fino a 5 secondi di contesto prima e dopo il passaggio.')
      if (story.incomplete) notes.push('Alcuni passaggi non sono stati analizzati.')
      if (story.captionLimited) notes.push('YouTube ha limitato l’accesso ai sottotitoli.')
      const analyzed = story.analyzed ?? story.transcribed
      if (analyzed < story.compared) notes.push('Sono stati analizzati ' + analyzed + ' video su ' + story.compared + '.')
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
    const link = button('news-title', title, null, () => openStory(story))
    link.append(glyph('right'))
    h.append(glyph(icon), link, node('span', 'news-count', story.clips.length))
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
    if (!story.listing) return recap(story)
    const card = cardFor(story, 'news-collection')
    const { title, icon } = collectionInfo(story)
    const header = sectionHeading(title, icon, story)
    const rows = highlights(story)
    const age = metadata(story).querySelector('span')
    if (age) header.append(age)
    header.append(actionsFor(story))
    if (story.listing && story.clips.length > 1) header.append(galleryControls(rows))
    card.append(header, rows)
    return card
  }

  function headlines(items) {
    const section = node('section', 'news-opening')
    const rows = node('div', 'news-briefs')
    section.append(article(items[0], true))
    for (const story of items.slice(1)) rows.append(article(story))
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
    if (story.clip && !story.clips) {
      const start = clipRange(story.videos[0], story.clip)?.start ?? story.clip.start
      article.append(node('p', 'news-caption', story.clip.label + ' · Da ' + timecode(start)))
    }
    article.append(body)
    layout.append(actionsFor(story, true), article)
    list.replaceChildren(layout)
    if (selectedMoment) {
      selectedMoment = null
      body.querySelector('.news-selected')?.scrollIntoView({ block: 'center' })
    }
  }

  function editTag(tag, tags) {
    dialog(tag ? 'Modifica tag' : 'Nuovo tag')
    const editor = node('form', 'news-tag-form')
    function field(label, value, max, placeholder, multiline = false) {
      const field = node(multiline ? 'textarea' : 'input')
      const wrap = node('label', '', label)
      field.value = value || ''
      field.maxLength = max
      field.placeholder = placeholder
      wrap.append(field)
      editor.append(wrap)
      return field
    }
    const name = field('Nome del tag', tag?.name, 40, 'Es. Robotica')
    name.required = true
    const queries = field('Ricerche su YouTube', tag?.queries, 250, 'Parole chiave separate da virgole', true)
    const scope = field('Cosa includere nel recap', tag?.scope, 320, 'Es. Nuovi robot e dimostrazioni pratiche', true)
    const status = node('p', 'status')
    status.setAttribute('role', 'status')
    const submit = node('button', 'button accent', tag ? 'Salva' : 'Aggiungi e cerca')
    submit.type = 'submit'
    const remove = button('text-button', 'Rimuovi tag', null, () => {
      if (remove.textContent === 'Conferma rimozione') save(null)
      else remove.textContent = 'Conferma rimozione'
    })
    async function save(next) {
      if (submit.disabled) return
      submit.disabled = true
      try {
        const updated = tag ? tags.flatMap(t => t === tag ? (next ? [next] : []) : [t]) : [...tags, next]
        const data = await api('/news/settings', { method: 'POST', body: { ...edition.settings, tags: updated } })
        category = next?.name || updated[0]?.name
        sheet.close()
        accept(data)
        renderCards()
        if (next && (!tag || tag.queries !== next.queries || tag.scope !== next.scope || tag.name !== next.name)) load(true)
      } catch (error) {
        status.textContent = error.message
      } finally { submit.disabled = false }
    }
    editor.onsubmit = event => {
      event.preventDefault()
      save({ name: name.value.trim(), queries: queries.value.trim() || name.value.trim(),
        scope: scope.value.trim(), theme: tag?.theme || '' })
    }
    editor.append(status, submit)
    if (tag && tags.length > 1) editor.append(remove)
    content.append(editor)
    name.focus()
  }

  function options() {
    const tags = newsTags(edition)
    const tag = tags.find(t => t.name === category)
    const story = tagFeed({ ...edition, draft: null }, tag).find(s => s.clips?.length && !s.listing && !s.provisional)
    dialog(tag?.name || 'News')
    if (tag) {
      const edit = button('news-source news-edit-tag', 'Modifica tag', 'sliders', () => editTag(tag, tags))
      edit.disabled = edition.updating
      content.append(edit)
    }
    if (story) {
      const read = button('news-source', 'Apri recap', 'news', () => {
        sheet.close()
        openStory(story)
      })
      content.append(read)
    }
    content.append(button('news-source', 'Impostazioni News', 'settings', () => {
      sheet.close()
      preferences()
    }))
  }

  function showProgress() {
    const warning = newsStatus(edition, category)
    info.textContent = warning === 'Analisi parziale delle trascrizioni.' ? 'Alcuni video non sono stati analizzati.' : warning
    refresh.disabled = !!edition.updating || sending
    const add = filters.querySelector('.news-add-tag')
    if (add) add.disabled = !!edition.updating || sending
    const countApify = edition.apifyRequests
    const requests = countApify === 1 ? '1 richiesta' : countApify + ' richieste'
    const when = (edition.updating ? 'in questo aggiornamento' : 'nell’ultimo aggiornamento') +
      (edition.apifyTag ? ' · ' + edition.apifyTag : '')
    const notice = countApify && category !== 'Salvate' ? 'Apify · ' + requests + ' ' + when : ''
    if (apify.textContent !== notice) apify.textContent = notice
    const active = edition.updating && edition.activeTag
    for (const tab of filters.children) tab.classList.toggle('is-updating', tab.textContent === active)
    activity.hidden = !active || category === 'Salvate'
    if (activity.hidden) return
    const { stage, done, total } = edition.progress || {}
    const labels = {
      search: 'Cerco i video', captions: edition.progress?.extracting ? 'Leggo i video e seleziono le notizie' : 'Leggo i video', sources: 'Cerco le fonti',
      extract: 'Seleziono le notizie', compare: 'Confronto le notizie', sections: 'Raggruppo le notizie', review: 'Controlli finali'
    }
    const label = active + ' · ' + (labels[stage] || 'Aggiornamento in corso')
    const count = total ? done + ' / ' + total : ''
    if (phase.textContent !== label) phase.textContent = label
    if (counter.textContent !== count) counter.textContent = count
    const steps = Object.keys(labels)
    const step = Math.max(0, steps.indexOf(stage))
    fill.style.width = 100 * (step + (total ? done / total : .5)) / steps.length + '%'
  }

  function recapHeader(stories, savedView, canPreview) {
    toolbar.replaceChildren()
    const story = stories[0]
    const count = stories.reduce((n, item) => n + (item.clips?.length || 1), 0)
    const stats = node('div', 'news-stats')
    const title = savedView ? 'Notizie salvate' : story?.provisional ? 'Anteprima' : category || 'News'
    const heading = node('h2', '', title)
    if (count) heading.append(node('span', '', count + (count === 1 ? ' notizia' : ' notizie')))
    stats.append(heading)
    if (story?.fetched && !savedView && !story.provisional) {
      const date = new Date(story.fetched).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      const n = story.analyzed ?? story.transcribed
      const videos = n && (n < story.compared ? n + '/' + story.compared : n) + ' video'
      stats.append(node('small', '', [date, videos].filter(Boolean).join(' · ')))
    }
    toolbar.append(stats)
    if (savedView || !category) return
    if (story?.clips && !story.listing && !story.provisional) {
      const mark = button('icon-button news-bookmark', 'Salva recap', 'save', () => {
        toggleSaved(story)
        sync()
        notify(saved.has(storyId(story)) ? 'Recap salvato' : 'Recap rimosso dalle salvate')
      }, true)
      function sync() {
        const on = saved.has(storyId(story))
        mark.setAttribute('aria-pressed', String(on))
        mark.setAttribute('aria-label', mark.title = on ? 'Rimuovi recap dalle salvate' : 'Salva recap')
      }
      sync()
      toolbar.append(mark)
    }
    if (canPreview) toolbar.append(button('news-refresh', showDraft ? 'Recap precedente' : 'Anteprima', null, () => {
      showDraft = !showDraft
      renderCards()
    }))
    else {
      refresh.setAttribute('aria-label', refresh.title = edition.settings.tags ? 'Aggiorna ' + category : 'Aggiorna News')
      toolbar.append(refresh)
    }
  }

  function renderCards() {
    live = deferred = null
    for (const menu of menus) menu.hidden = false
    player.close()
    galleries.disconnect()
    const tags = newsTags(edition)
    const savedView = category === 'Salvate'
    const tag = tags.find(t => t.name === category) || tags[0]
    if (!savedView) category = tag?.name
    const tabs = [...tags, { name: 'Salvate' }].map(t => {
      const b = button('news-tab', t.name, t.name === 'Salvate' ? 'save' : null, () => {
        if (category === t.name) return
        showDraft = false
        category = t.name
        renderCards()
        filters.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true })
      })
      b.setAttribute('aria-pressed', String(category === t.name))
      return b
    })
    const add = button('news-add-tag', 'Aggiungi tag', null, () => editTag(null, tags), true)
    filters.replaceChildren(...tabs, add)
    cards.replaceChildren()
    const current = tagFeed({ ...edition, draft: null }, tag)
    const draft = edition.draft?.tag === category && edition.draft
    if (!draft) showDraft = false
    const stories = savedView ? [...saved.values()].reverse() : draft && (showDraft || !current.length) ? [draft] : current
    cards.setAttribute('aria-label', category || 'News')
    recapHeader(stories, savedView, draft && current.length)
    showProgress()
    const { roundups, releases } = newsSections(stories)
    for (const story of [...roundups, ...releases]) cards.append(collection(story))
    const regular = stories.filter(s => !s.clips?.length)
    if (regular.length) cards.append(headlines(regular))
    if (!stories.length && (!edition.updating || savedView || edition.activeTag && edition.activeTag !== category)) {
      const message = savedView ? 'Usa il segnalibro accanto ad Aggiorna per salvare un recap su questo dispositivo.'
        : tag ? 'Premi Aggiorna per cercare le notizie degli ultimi 7 giorni.' : 'Aggiungi il primo tag per iniziare.'
      if (!info.textContent) cards.append(node('p', 'news-empty muted', message))
    }
  }

  function accept(data) {
    const changed = !edition || edition.updating !== data.updating || edition.updated !== data.updated || edition.articles.length !== data.articles.length ||
      edition.activeTag !== data.activeTag || edition.draft?.fetched !== data.draft?.fetched ||
      edition.error !== data.error || edition.warning !== data.warning ||
      JSON.stringify([edition.settings, edition.rules]) !== JSON.stringify([data.settings, data.rules])
    for (const story of data.articles) story.fetched ||= data.updated
    edition = data
    showProgress()
    // Keep existing nodes and clip references intact while more results arrive.
    const draft = data.draft
    if (live && draft && live.story.fetched === draft.fetched && live.story.tag === draft.tag) {
      const clips = live.story.clips
      const added = draft.clips.slice(clips.length)
      if (added.length) {
        clips.push(...added)
        Object.assign(live.story, draft, { clips })
        appendGroups(live.card, added, clip => recapRow(live.story, clip), live.sections)
        toolbar.querySelector('.news-stats span').textContent = clips.length + ' notizie'
      }
    }
    if (changed) {
      let dirty = false
      for (const story of data.articles) {
        const id = storyId(story)
        if (saved.has(id) && !story.original) { saved.set(id, story); dirty = true }
      }
      if (dirty) try { localStorage.setItem(storage, JSON.stringify([...saved.values()])) } catch {}
      if (cards.isConnected) {
        if (cards.querySelector('.news-inline') || (sheet.open && content.querySelector('.news-detail'))) deferred = true
        else renderCards()
      }
    }
  }

  async function load(update = false) {
    if (update && (edition?.updating || sending || category === 'Salvate')) return
    sending = update
    refresh.disabled = update || !!edition?.updating
    clearTimeout(poll)
    request?.abort()
    request = new AbortController()
    const { signal } = request
    if (update) info.textContent = 'Avvio aggiornamento…'
    try {
      const activeTag = edition?.settings.tags?.find(t => t.name === category)
      const data = await api(update ? '/news/refresh' : '/news', { method: update ? 'POST' : 'GET', signal,
        body: update && activeTag ? { tag: activeTag.name } : undefined })
      if (signal.aborted) return
      if (!data.settings.tags && !data.updated && !data.articles.length && !data.error && !data.updating && !update) return load(true)
      sending = false
      accept(data)
      poll = setTimeout(() => load(), data.updating ? 2000 : 60000)
    } catch (error) {
      if (signal.aborted) return
      sending = false
      refresh.disabled = !!edition?.updating
      info.textContent = error.message
      poll = setTimeout(() => load(), edition?.updating ? 4000 : 60000)
    }
  }

  function enter(story) {
    if (story) return reader(story)
    activity.hidden = true
    list.replaceChildren(filters, toolbar, activity, apify, info, cards)
    if (edition) renderCards()
    else info.textContent = 'Carico…'
    return load()
  }
  function leave() {
    sending = false
    for (const menu of menus) menu.hidden = true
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
      for (const key of ['interests', 'location']) {
        $('#news-' + key).hidden = !!s.tags
        settings.querySelector('label[for=news-' + key + ']').hidden = !!s.tags
      }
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
        category = undefined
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
