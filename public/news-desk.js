import { archivedVideos, newsVideoAllowed, videoFirst } from './news-quality.js'
import { glyph } from './icons.js'
import { showPicture } from './news-pictures.js'
import { newsPage, newsLead, newsUpdate, rankNews, sourcesFor } from './news-model.js'

function age(time) {
  const minutes = Math.max(1, Math.floor((Date.now() - time) / 60000))
  if (minutes < 60) return minutes + ' min fa'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h fa'
  return new Date(time).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
}

function stored(key) {
  try { return new Map(JSON.parse(localStorage.getItem(key))) } catch { return new Map() }
}

export function newsDesk({ api, node, button, notify, play, references, resumeFeed, openStory }) {
  const root = node('section', 'news-desk')
  const dialog = node('dialog', 'news-desk')
  dialog.id = 'news-mobile'
  dialog.setAttribute('aria-label', 'Dettagli della notizia')
  document.body.append(dialog)
  const read = stored('openyt-news-read')
  const stars = stored('openyt-news-bookmarks')
  const trailers = new Map()
  const updates = new Map()
  let items = [], legacy = [], category, selected, filter = 'all', undo, change
  let labels, readingOrder = [], pages = 1
  const isRead = item => read.get(item.id) === item.version
  const multi = item => sourcesFor(item).publishers.length > 1
  const visible = () => filter === 'multi' ? items.filter(multi)
    : filter === 'unread' ? items.filter(item => !isRead(item) || item === selected) : items

  function persist(map) {
    while (map.size > (map === read ? 500 : 80)) map.delete(map.keys().next().value)
    try { localStorage.setItem(map === read ? 'openyt-news-read' : 'openyt-news-bookmarks', JSON.stringify([...map])) }
    catch { notify('Salvataggio solo in questa sessione.') }
  }

  function mark(item, on) {
    read.delete(item.id)
    updates.delete(item)
    if (on) read.set(item.id, item.version)
  }

  function meta(item, part, section) {
    const line = node('div', 'edition-meta')
    if (item.tag !== section) line.append(node('b', '', item.tag))
    if (part.published) line.append(node('span', '', age(part.published)))
    if (item.provisional) line.append(node('span', 'changed', 'Anteprima'))
    else if (updates.has(item)) line.append(node('span', 'changed', 'Aggiornata'))
    if (part.clip.type && part.clip.type !== 'Resoconto') line.append(node('span', '', part.clip.type))
    return line
  }

  function bookmark(item) {
    const saved = stars.has(item.id)
    const b = button('tool', saved ? 'Rimuovi dalle salvate' : 'Salva notizia', 'save', () => {
      if (saved) stars.delete(item.id)
      else stars.set(item.id, item)
      persist(stars)
      if (category === 'Salvate') {
        items = items.filter(other => other !== item)
        if (selected) return closeReader()
      }
      drawList()
      if (selected) b.replaceWith(bookmark(item))
    }, true)
    b.setAttribute('aria-pressed', String(saved))
    return b
  }

  // Fetch pictures and trailers only as their rows approach the viewport.
  const loaders = new WeakMap()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      observer.unobserve(target)
      if (target.isConnected) loaders.get(target)?.()
    }
  }, { rootMargin: '220px' })

  function media(item, part, cover = false) {
    const slot = node('div', 'edition-media')
    const original = part.videos.find(v => v.id === part.clip.videoId) || part.videos[0]
    const picture = node('div', 'edition-picture pending')
    picture.setAttribute('aria-hidden', 'true')
    if (cover) slot.append(picture)
    function show(video, caption, trailer = false) {
      if (!newsVideoAllowed(video) || !/^[\w-]{11}$/.test(video.id)) return
      const watch = button('full-video', caption + ' · ' + video.title, null, () => {
        mark(item, true)
        persist(read)
        if (selected) closeReader()
        else drawList()
        play(video)
      }, true)
      if (cover) {
        watch.append(glyph('play'), node('span', '', trailer ? 'Trailer' : 'Video'))
        slot.querySelector('.full-video')?.remove()
        slot.append(watch)
        return
      }
      const image = node('img')
      image.alt = ''
      image.loading = 'lazy'
      image.src = 'https://i.ytimg.com/vi/' + video.id + '/hqdefault.jpg'
      image.onerror = () => image.remove()
      const label = node('span', '', caption)
      label.prepend(glyph('play'))
      watch.append(image, label)
      slot.replaceChildren(watch)
    }
    if (item.videoFirst) show(original, 'Video completo')
    if (cover || item.kind) {
      async function load() {
        if (item.kind && item.videoFirst) {
          const key = item.kind + '/' + item.topic
          if (!trailers.has(key)) {
            const request = api('/news/trailer', { method: 'POST', body: { title: item.topic, kind: item.kind } }).catch(() => null)
            trailers.set(key, request)
          }
          const { trailer } = await trailers.get(key) || {}
          if (!slot.isConnected) return
          if (trailer) {
            show(trailer.video, ['Trailer', trailer.language].filter(Boolean).join(' · '), true)
            if (!cover || await showPicture(picture, { clip: {}, videos: [trailer.video] })) return
          }
        }
        if (cover) await showPicture(picture, part)
      }
      loaders.set(slot, () => load().catch(() => {}).finally(() => picture.classList.remove('pending')))
      observer.observe(slot)
    }
    return slot
  }

  function article(item, section) {
    const card = node('article', 'edition-item' + (isRead(item) ? ' was-read' : ''))
    const { part } = newsLead(item, updates.get(item))
    const copy = node('div', 'edition-copy')
    const line = meta(item, part, section)
    const title = button('edition-title', part.title, null, () => open(item))
    title.dataset.id = item.id
    const heading = node('h3')
    heading.append(title)
    copy.append(line, heading)
    const { publishers } = sourcesFor({ parts: [part] })
    const by = publishers.length > 1 ? publishers.length + ' fonti' : publishers[0] || 'Leggi'
    const foot = button('edition-by', by, null, () => open(item))
    if (item.parts.length > 1) foot.append(node('span', '', item.parts.length + ' sviluppi'))
    foot.append(glyph('right'))
    copy.append(foot)
    card.append(media(item, part, true), copy, bookmark(item))
    return card
  }

  function filters(list, grouped) {
    const summary = node('div', 'edition-heading')
    const order = grouped ? 'Per popolarità in ogni sezione' : 'Per popolarità'
    summary.append(node('span', 'edition-order', category === 'Salvate' ? 'Salvate' : order))
    const options = node('details', 'reading-filters')
    const toggle = node('summary', '', filter === 'all' ? 'Filtri' : filter === 'unread' ? 'Da leggere' : 'Più fonti')
    toggle.prepend(glyph('sliders'))
    const views = node('div', 'views')
    function choice(key, name, count) {
      const tab = button('view-choice', name + (count == null ? '' : ' · ' + count), null, () => {
        pages = 1
        filter = key
        drawList()
      })
      tab.setAttribute('aria-pressed', String(filter === key))
      views.append(tab)
    }
    choice('all', 'Tutte')
    choice('unread', 'Da leggere', items.filter(item => !isRead(item)).length)
    choice('multi', 'Più fonti', items.filter(multi).length)
    const all = button('view-choice', 'Segna le visibili come lette', 'checks', () => {
      undo = new Map(read)
      for (const item of list) mark(item, true)
      persist(read)
      drawList()
    })
    all.disabled = list.every(isRead)
    views.append(all)
    options.append(toggle, views)
    summary.append(options)
    return summary
  }

  function drawList() {
    observer.disconnect()
    const list = visible()
    const groups = newsPage(list, labels, category, pages)
    readingOrder = groups.flatMap(group => group.items)
    root.replaceChildren()
    if (items.length) root.append(filters(readingOrder, groups.length > 1))
    if (undo) {
      const message = node('div', 'notice', 'Notizie segnate come lette')
      message.append(button('', 'Annulla', null, () => {
        read.clear()
        for (const [key, value] of undo) read.set(key, value)
        undo = null
        collectUpdates()
        persist(read)
        drawList()
      }))
      root.append(message)
    }
    for (const { title, items: stories } of groups) {
      const section = node('section', 'edition-group')
      if (title && title !== category) {
        const heading = node('h2', 'grouphead', title)
        heading.append(node('span', '', stories.length === 1 ? '1 notizia' : stories.length + ' notizie'))
        section.append(heading)
      }
      section.append(...stories.map(item => article(item, title)))
      root.append(section)
    }
    if (readingOrder.length < list.length) {
      const more = button('edition-more', 'Mostra altre notizie', 'down', () => {
        const shown = new Set(readingOrder)
        pages++
        drawList()
        const first = readingOrder.find(i => !shown.has(i))
        const next = [...root.querySelectorAll('.edition-title')].find(el => el.dataset.id === first?.id)
        next?.focus({ preventScroll: true })
        next?.scrollIntoView({ block: 'nearest' })
      })
      root.append(more)
    }
    if (!list.length && (!legacy.length || filter !== 'all')) {
      const empty = node('div', 'empty', filter === 'multi' ? 'Nessuna notizia riportata da più fonti.' : items.length ? 'Hai letto tutte le notizie.' : category === 'Salvate'
        ? 'Usa il segnalibro nella notizia per ritrovarla qui.' : 'Premi Aggiorna per cercare notizie sul web e su YouTube.')
      if (items.length) empty.append(button('', 'Mostra tutte', null, () => { filter = 'all'; drawList() }))
      root.append(empty)
    }
    if (legacy.length && filter === 'all') root.append(node('h3', 'grouphead', 'Rassegne e articoli salvati'), ...legacy)
  }

  function open(item) {
    if (!item) return
    selected = item
    change = updates.get(item)
    undo = null
    mark(item, true)
    persist(read)
    drawReader()
    if (!dialog.open) dialog.showModal()
  }

  function move(direction) {
    open(readingOrder[readingOrder.indexOf(selected) + direction])
  }

  function stop() {
    selected = null
    observer.disconnect()
    if (dialog.open) dialog.close()
    dialog.replaceChildren()
  }

  function closeReader() {
    const id = selected?.id
    stop()
    drawList()
    resumeFeed()
    const origin = [...root.querySelectorAll('.edition-title')].find(el => el.dataset.id === id)
    origin?.focus({ preventScroll: true })
  }

  function drawReader() {
    const item = selected
    const list = readingOrder
    const top = node('div', 'kicker')
    const prev = button('tool', 'Notizia precedente', 'back', () => move(-1), true)
    const next = button('tool', 'Notizia successiva', 'right', () => move(1), true)
    prev.disabled = list.indexOf(item) <= 0
    next.disabled = list.at(-1) === item
    top.append(button('return', 'News', 'close', closeReader), bookmark(item), prev, next)
    const body = node('article', 'edition-reader')
    const first = newsLead(item, change).index
    for (const index of new Set([first, ...item.parts.keys()])) {
      const part = item.parts[index]
      const section = node('section', 'edition-part')
      section.append(meta(item, part), node(index === first ? 'h2' : 'h3', '', part.title))
      if (item.videoFirst) section.append(media(item, part))
      if (change?.index === index) {
        section.append(node('h4', '', 'Dall’ultima lettura'), node('p', '', change.text))
        if (change.earlier) {
          const before = node('details', 'earlier')
          before.append(node('summary', '', 'Versione precedente'), node('p', '', change.earlier))
          section.append(before)
        }
      }
      if (change?.index !== index || !change.earlier && change.text !== part.clip.label) section.append(node('p', '', part.clip.label))
      if (part.clip.detail) section.append(node('h4', '', 'Il contesto'), node('p', '', part.clip.detail))
      references(section, part)
      if (item.standalone) section.append(button('news-source', 'Apri articolo', 'right', () => {
        closeReader()
        openStory(item.standalone)
      }))
      body.append(section)
    }
    const actions = node('div', 'edition-links')
    const readButton = button('', isRead(item) ? 'Segna da leggere' : 'Segna come letta', 'watched', () => {
      mark(item, !isRead(item))
      persist(read)
      drawReader()
    })
    const onward = button('', 'Successiva', 'right', () => move(1))
    onward.disabled = next.disabled
    actions.append(readButton, onward)
    dialog.replaceChildren(top, body, actions)
    dialog.scrollTop = 0
  }

  dialog.onclose = () => { if (!dialog.open && selected) closeReader() }
  let touch
  dialog.ontouchstart = event => { touch = event.touches.length === 1 && event.touches[0] }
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

  function collectUpdates() {
    updates.clear()
    for (const item of items) {
      const previous = item.parts.find(p => p.previousId && read.has(p.previousId))
      const update = newsUpdate(item, read.get(item.id) || read.get(previous?.previousId))
      if (update) updates.set(item, update)
    }
  }

  function render(entries, tab, old, counts, tags, sections) {
    if (category !== tab) {
      undo = null
      filter = 'all'
      pages = 1
    }
    category = tab
    labels = sections
    legacy = old
    items = category === 'Salvate' ? [...stars.values()].reverse().map(item => ({
      ...item, videoFirst: videoFirst(tags.find(tag => tag.name === item.tag) || item),
      parts: item.parts.map(part => ({ ...part, videos: archivedVideos(part.videos, counts) }))
    })) : rankNews(entries)
    collectUpdates()
    drawList()
  }
  return { root, render, stop, busy: () => dialog.open }
}
