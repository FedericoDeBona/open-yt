import { archivedVideos, newsVideoAllowed } from './news-quality.js'
import { glyph } from './icons.js'
import { coverage, clipStart, rankNews } from './news-model.js'
import { clipRange, timecode } from './news-player.js'

const themes = {
  IA: ['sparkle', '#beaafa'], Scienza: ['bolt', '#83c1f3'], Geopolitica: ['news', '#71ddcf'],
  Videogiochi: ['gamepad', '#f2bd84'], 'Cinema e TV': ['clapper', '#ff96aa'], Locali: ['pin', '#84dcaf']
}
function age(time) {
  if (!time) return ''
  const minutes = Math.max(1, Math.floor((Date.now() - time) / 60000))
  return minutes < 60 ? minutes + ' min fa' : minutes < 1440 ? Math.floor(minutes / 60) + ' h fa' : Math.floor(minutes / 1440) + ' g fa'
}

function stored(key) {
  try { return new Map(JSON.parse(localStorage.getItem(key))) } catch { return new Map() }
}

export function newsDesk({ api, node, button, preview, player, play, notify, resumeFeed }) {
  const root = node('div', 'news-desk')
  const work = node('div', 'work')
  const feed = node('section', 'feed')
  const reader = node('article', 'reader')
  const dialog = node('dialog', 'news-desk')
  dialog.id = 'news-mobile'
  dialog.setAttribute('aria-label', 'Dettagli della notizia')
  document.body.append(dialog)
  root.append(work)
  work.append(feed)
  const read = stored('openyt-news-read')
  const stars = stored('openyt-news-bookmarks')
  let items = [], category, selected, narrow, filter = 'all'
  let undo, trailerRequest, partIndex = 0, legacy
  const isRead = item => read.get(item.id) === item.version
  const multi = item => coverage(item).channels.length > 1
  const visible = () => filter === 'multi' ? items.filter(multi)
    : filter === 'unread' ? items.filter(item => !isRead(item) || item === selected) : items

  function persist(map) {
    while (map.size > (map === read ? 500 : 80)) map.delete(map.keys().next().value)
    try { localStorage.setItem(map === read ? 'openyt-news-read' : 'openyt-news-bookmarks', JSON.stringify([...map])) }
    catch { notify('Salvataggio solo in questa sessione.') }
  }

  function mark(item, on) {
    read.delete(item.id)
    if (on) read.set(item.id, item.version)
  }

  function avatar({ author, avatar }) {
    const disc = node('span', 'disc', author?.slice(0, 1).toUpperCase() || '▶')
    disc.setAttribute('aria-hidden', 'true')
    disc.style.backgroundColor = 'hsl(' + ([...(author || '')].reduce((n, c) => n + c.charCodeAt(0), 0) % 360) + ' 46% 41%)'
    if (/^https:\/\/yt3\.(googleusercontent\.com|ggpht\.com)\//.test(avatar)) {
      const img = node('img')
      img.alt = ''
      img.onerror = () => img.remove()
      img.loading = 'lazy'
      img.src = avatar
      disc.append(img)
    }
    return disc
  }

  function meta(item, detail) {
    const el = node('span', detail ? 'eyebrow' : 'metadata')
    const [icon, color] = Object.hasOwn(themes, item.theme) ? themes[item.theme] : ['news', '#71ddcf']
    el.style.setProperty('--cat', color)
    if (detail) el.append(glyph(icon))
    if (detail || !category || category === 'Salvate') {
      el.append(node('b', '', item.tag))
      if (item.published) el.append(' · ')
    }
    if (detail || !category || category === 'Salvate' || Date.now() - item.published < 86400000) el.append(age(item.published))
    if (item.provisional) el.append(node('span', 'update', 'Anteprima'))
    else if (read.has(item.id) && !isRead(item)) el.append(node('span', 'update', 'Aggiornata'))
    return el
  }

  function row(item) {
    const current = item === selected
    const status = isRead(item) ? 'old' : read.has(item.id) ? 'renewed' : ''
    const b = node('button', 'entry ' + status + (current ? ' current' : ''))
    b.setAttribute('aria-pressed', String(current))
    b.onclick = () => current ? closeReader() : open(item, b)
    b.dataset.id = item.id
    const story = node('span', 'story')
    const title = node('span', 'rowtitle', item.title)
    if (item.parts.length > 1) title.append(node('span', 'updates', item.parts.length + ' passaggi'))
    if (stars.has(item.id)) title.append(glyph('save'))
    const line = meta(item, false)
    const { channels } = coverage(item)
    const count = channels.length
    if (count > 1) {
      const by = node('span', 'avatars')
      by.title = channels.map(v => v.author).join(', ')
      by.append(...channels.slice(0, 3).map(avatar), node('em', '', count + ' canali'))
      line.append(by)
    }
    story.append(title)
    if (line.childNodes.length) story.append(line)
    b.append(node('span', 'signal'), story)
    return b
  }

  function group(label, entries) {
    if (!entries.length) return
    const section = node('section', 'group')
    section.append(node('h3', 'grouphead', label), ...entries.map(row))
    feed.append(section)
  }

  function drawList() {
    const summary = node('div', 'summary')
    const views = node('div', 'views')
    views.setAttribute('role', 'group')
    views.setAttribute('aria-label', 'Filtra notizie')
    const unread = items.filter(item => !isRead(item)).length
    const reports = items.filter(multi).length
    function choice(key, label, count) {
      const tab = button('view-choice', label, null, () => {
        if (key === filter) return
        selected = null
        filter = key
        display()
      })
      tab.setAttribute('aria-pressed', String(filter === key))
      if (count != null) tab.append(node('span', '', count))
      views.append(tab)
    }
    choice('all', 'Tutte')
    choice('unread', 'Da leggere', unread)
    if (reports || filter === 'multi') choice('multi', 'Più canali', reports)
    const list = visible()
    const all = button('tool', 'Segna come lette le notizie in elenco', 'checks', () => {
      undo = new Map(read)
      for (const item of list) mark(item, true)
      persist(read)
      if (filter === 'unread') selected = null
      display()
    }, true)
    all.disabled = list.every(isRead)
    summary.append(views, all)
    feed.replaceChildren()
    if (items.length) feed.append(summary)
    if (undo) {
      const message = node('div', 'notice', 'Notizie segnate come lette')
      message.append(button('', 'Annulla', null, () => {
        read.clear()
        for (const [key, value] of undo) read.set(key, value)
        persist(read)
        undo = null
        display()
      }))
      feed.append(message)
    }
    if (category === 'Salvate') feed.append(...list.map(row))
    else if (category) {
      const today = new Date()
      const yesterday = new Date()
      yesterday.setDate(today.getDate() - 1)
      const day = item => {
        if (!item.published) return 'Altre notizie'
        const date = new Date(item.published)
        if (date.toDateString() === today.toDateString()) return 'Oggi'
        if (date.toDateString() === yesterday.toDateString()) return 'Ieri'
        return date.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' })
      }
      const days = new Map()
      for (const item of list) {
        const label = day(item)
        if (!days.has(label)) days.set(label, [])
        days.get(label).push(item)
      }
      for (const [label, rows] of days) group(label, rows)
    } else {
      group('In primo piano', list.slice(0, 3))
      group('Altre notizie', list.slice(3))
    }
    if (!list.length && (!legacy?.length || filter !== 'all')) {
      const empty = node('div', 'empty', filter === 'multi' ? 'Nessuna notizia riportata da più canali.' : items.length ? 'Hai letto tutte le notizie.' : category === 'Salvate'
        ? 'Usa il segnalibro nella notizia per ritrovarla qui.' : 'Premi Aggiorna per cercare le notizie degli ultimi 7 giorni.')
      if (items.length) empty.append(button('', 'Mostra tutte', null, () => views.firstChild.click()))
      feed.append(empty)
    }
    if (legacy?.length && filter === 'all') feed.append(node('h3', 'legacy', 'Recap e articoli salvati'), ...legacy)
  }

  function open(item, origin) {
    const top = origin?.getBoundingClientRect().top
    undo = null
    selected = item
    partIndex = coverage(item).index
    mark(item, true)
    persist(read)
    display()
    if (!narrow) {
      const row = feed.querySelector('.current')
      row?.focus({ preventScroll: true })
      if (row && top != null) window.scrollBy(0, row.getBoundingClientRect().top - top)
      else row?.scrollIntoView({ block: 'nearest' })
    }
  }

  function move(direction) {
    const list = visible()
    const next = list[list.indexOf(selected) + direction]
    if (next) open(next)
  }

  function closeReader() {
    const previous = feed.querySelector('.current')
    const top = previous?.getBoundingClientRect().top
    selected = null
    display()
    if (previous) {
      const row = [...feed.querySelectorAll('.entry')].find(el => el.dataset.id === previous.dataset.id)
      if (row) {
        row.focus({ preventScroll: true })
        if (!narrow) window.scrollBy(0, row.getBoundingClientRect().top - top)
      }
    }
    resumeFeed()
  }
  root.onkeydown = event => {
    if (event.key === 'Escape' && selected && !narrow) closeReader()
  }

  function stop() {
    trailerRequest?.abort()
    player.close()
    if (dialog.open) dialog.close()
    reader.remove()
    reader.replaceChildren()
  }

  function sourceLinks(part) {
    const box = node('section', 'srcs')
    const heading = selected.provisional ? 'Fonti provvisorie' : part.videos.length === 1 ? 'Ne parla' : 'Ne parlano'
    if (part.videos.length) box.append(node('h3', '', heading))
    for (const video of part.videos) {
      const start = clipStart(part.clip, video)
      const link = button('source', video.author || video.title, null, () => {
        if (narrow) closeReader()
        play(video, start, true)
      })
      link.title = video.title
      link.prepend(avatar(video))
      const jump = node('span', 'jump', start ? timecode(start) : 'Apri video')
      jump.append(glyph('play'))
      link.append(jump)
      link.removeAttribute('aria-label')
      box.append(link)
    }
    if (part.sources.length) box.append(node('h3', '', 'Riscontri esterni'))
    for (const source of part.sources) {
      const url = URL.parse(source.url)
      if (url?.protocol !== 'https:') continue
      const link = node('a', 'source', source.title || url.hostname)
      link.title = source.quote || url.hostname
      link.href = url.href
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.prepend(glyph('link'))
      box.append(link)
    }
    return box
  }

  async function findTrailer(slot, item) {
    trailerRequest = new AbortController()
    const { signal } = trailerRequest
    const status = node('div', 'trailer', 'Cerco il trailer italiano…')
    slot.prepend(status)
    try {
      const { trailer } = await api('/news/trailer', { method: 'POST', signal, body: { title: item.topic, kind: item.kind } })
      if (signal.aborted || !newsVideoAllowed(trailer?.video) || slot.querySelector('.news-inline')) return status.remove()
      const { video, language } = trailer
      const full = button('trailer full-trailer', ['Trailer', language, video.author].filter(Boolean).join(' · '), null, () => {
        if (narrow) closeReader()
        play(video, 0, true)
      })
      full.title = 'Apri nel lettore · ' + video.title
      full.append(glyph('fullscreen'))
      slot.replaceChildren(full, preview(video, { start: 0, end: video.duration, model: video.title }, true, true))
    } catch { status.remove() }
  }

  function controls() {
    const bar = node('div', 'kicker')
    const actions = node('div', 'buttons')
    const item = selected
    const saved = stars.has(item.id)
    const mark = button('tool', saved ? 'Rimuovi dalle salvate' : 'Salva notizia', 'save', () => {
      if (saved) stars.delete(item.id)
      else stars.set(item.id, item)
      persist(stars)
      if (category === 'Salvate') {
        items = items.filter(other => other !== item)
        closeReader()
      } else {
        drawList()
        bar.replaceWith(controls())
      }
    }, true)
    mark.setAttribute('aria-pressed', String(saved))
    const list = visible()
    const prev = button('tool up', 'Notizia precedente', 'down', () => move(-1), true)
    prev.disabled = list.indexOf(item) <= 0
    const next = button('tool', 'Notizia successiva', 'down', () => move(1), true)
    next.disabled = list.at(-1) === item
    actions.append(mark, prev, next)
    if (!narrow) actions.append(button('tool', 'Chiudi notizia', 'close', closeReader, true))
    bar.append(narrow ? button('mobileback', 'News', 'back', closeReader) : meta(item, true), actions)
    return bar
  }

  function drawReader() {
    trailerRequest?.abort()
    player.close()
    const item = selected
    const part = item.parts[partIndex] || item.parts[0]
    reader.replaceChildren(controls())
    if (narrow) reader.append(meta(item, true))
    reader.append(node('h2', '', item.title), node('p', '', part.clip.label))
    const media = node('div', 'visual')
    const video = part.videos.find(v => v.id === part.clip.videoId) || (!part.clip.videoId && part.videos[0])
    media.addEventListener('click', event => {
      if (!event.target.closest('.news-open, .full-trailer') || isRead(item)) return
      mark(item, true)
      persist(read)
      drawList()
      readButton.lastChild.textContent = 'Segna da leggere'
      readButton.setAttribute('aria-label', readButton.title = 'Segna da leggere')
    }, true)
    if (video) {
      const excerpt = clipRange(video, part.clip) ? part.clip : { ...part.clip, start: part.clip.start || 0, end: video.duration }
      media.append(preview(video, excerpt, true, true))
    }
    reader.append(media)
    if (item.kind) findTrailer(media, item)
    reader.append(sourceLinks(part))
    if (item.parts.length > 1) {
      reader.append(node('h3', 'parts-title', 'Tutti i passaggi'))
      for (const [i, entry] of item.parts.entries()) {
        const title = entry.title.startsWith(item.topic + ' ') ? entry.title.slice(item.topic.length + 1) : entry.title
        const link = button('passage', title.charAt(0).toUpperCase() + title.slice(1), null, () => {
          if (!isRead(item)) {
            mark(item, true)
            persist(read)
            drawList()
          }
          partIndex = i
          drawReader()
        })
        link.setAttribute('aria-pressed', String(entry === part))
        link.prepend(node('span', 'idx', i + 1))
        if (Number.isInteger(entry.clip.start)) link.append(node('span', 'time', timecode(entry.clip.start)))
        reader.append(link)
      }
    }
    const links = node('div', 'links')
    const readButton = button('', isRead(item) ? 'Segna da leggere' : 'Segna come letta', 'watched', () => {
      undo = null
      mark(item, !isRead(item))
      persist(read)
      drawList()
      drawReader()
    })
    const next = button('next', 'Successiva', null, () => move(1))
    next.append(glyph('right'))
    next.disabled = visible().at(-1) === item
    links.append(readButton, next)
    reader.append(links)
    reader.scrollTop = dialog.scrollTop = 0
  }

  function display() {
    work.classList.toggle('closed', !selected || narrow)
    drawList()
    if (!selected) return stop()
    if (narrow) {
      dialog.append(reader)
      if (!dialog.open) dialog.showModal()
    } else work.append(reader)
    drawReader()
  }

  dialog.onclose = () => { if (!dialog.open && dialog.contains(reader)) closeReader() }
  let touch
  dialog.ontouchstart = event => {
    touch = !event.target.closest('.visual') && event.touches.length === 1 && event.touches[0]
  }
  dialog.ontouchend = event => {
    if (!touch) return
    const end = event.changedTouches[0]
    const dx = end.clientX - touch.clientX
    if (Math.abs(dx) > 75 && Math.abs(dx) > 2 * Math.abs(end.clientY - touch.clientY)) {
      if (dx > 0) closeReader()
      else move(1)
    }
    touch = null
  }

  new ResizeObserver(() => {
    if (!root.isConnected || !root.clientWidth || narrow === (root.clientWidth < 720)) return
    narrow = root.clientWidth < 720
    stop()
    selected = null
    display()
  }).observe(root)

  function render(entries, tab, old, counts) {
    if (category !== tab) {
      selected = undo = null
      filter = 'all'
    }
    category = tab
    legacy = old
    items = category === 'Salvate' ? [...stars.values()].reverse().map(item => ({
      ...item, parts: item.parts.map(part => ({ ...part, videos: archivedVideos(part.videos, counts) }))
    })) : rankNews(entries, !category)
    const current = visible().find(item => item.id === selected?.id)
    if (!current || current.version !== selected?.version) partIndex = current ? coverage(current).index : 0
    selected = current
    narrow = root.clientWidth < 720
    if (!reader.isConnected || (narrow && !dialog.open)) selected = null
    display()
  }
  return { root, render, stop, busy: () => dialog.open || !!reader.querySelector('.news-inline') }
}
