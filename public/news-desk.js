import { archivedVideos, newsVideoAllowed, videoFirst } from './news-quality.js'
import { brandIcons } from './news-brands.js'
import { glyph } from './icons.js'
import { showPicture } from './news-pictures.js'
import { insightsFor, newsCardTitle, newsPage, newsLead, newsUpdate, primaryVideo, rankNews, sourcesFor } from './news-model.js'

function age(time) {
  const minutes = Math.max(1, Math.floor((Date.now() - time) / 60000))
  if (minutes < 60) return minutes + ' min fa'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h fa'
  return new Date(time).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
}

function stored(key) {
  try { return new Map(JSON.parse(localStorage.getItem(key))) } catch { return new Map() }
}

export function newsDesk({ api, node, button, notify, play, references, resumeFeed }) {
  const root = node('section', 'news-desk')
  const dialog = node('dialog', 'news-desk')
  dialog.id = 'news-mobile'
  dialog.setAttribute('aria-label', 'Dettagli della notizia')
  document.body.append(dialog)
  const read = stored('openyt-news-read')
  const stars = stored('openyt-news-bookmarks')
  const trailers = new Map()
  const updates = new Map()
  let items = [], category, selected, filter = 'all', undo, change
  let labels, readingOrder = [], pages = 1
  const lastRead = item => read.get(item.id) || read.get(item.parts.find(p => p.previousId && read.has(p.previousId))?.previousId)
  const isRead = item => !!lastRead(item) && !updates.has(item)
  const newCount = item => updates.get(item)?.added?.length || 0
  const newLabel = count => count === 1 ? '1 nuovo sviluppo' : count + ' nuovi sviluppi'
  const multi = item => sourcesFor(item).publishers.length > 1
  const visible = () => filter === 'multi' ? items.filter(multi)
    : filter === 'developments' ? items.filter(newCount)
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
    else for (const part of item.parts) if (part.previousId) read.delete(part.previousId)
  }

  function meta(item, part, section, headline) {
    const line = node('div', 'edition-meta')
    const icons = brandIcons(part, headline)
    if (icons) line.append(icons)
    if (item.tag !== category && item.tag !== section) line.append(node('b', '', item.tag))
    if (part.published) line.append(node('span', '', age(part.published)))
    if (item.provisional) line.append(node('span', 'changed', 'Anteprima'))
    else if (newCount(item)) line.append(node('span', 'development-badge', newLabel(newCount(item))))
    else if (updates.has(item)) line.append(node('span', 'changed', updates.get(item).source ? 'Nuova fonte' : 'Aggiornata'))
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
    const original = primaryVideo(part)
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
    const update = updates.get(item)
    const { part } = newsLead(item, update?.source ? undefined : update)
    const copy = node('div', 'edition-copy')
    const headline = newsCardTitle(item, part)
    const line = meta(item, part, section, headline)
    const title = button('edition-title', headline, null, () => open(item))
    title.dataset.id = item.id
    const heading = node('h3')
    heading.append(title)
    copy.append(line, heading)
    const { publishers } = sourcesFor({ parts: [part] })
    const by = publishers.length > 1 ? publishers.length + ' fonti' : publishers[0] || 'Leggi'
    const foot = button('edition-by', by, null, () => open(item))
    const developments = item.parts.length - 1
    if (developments && !newCount(item)) foot.append(node('span', '', developments === 1 ? '1 sviluppo' : developments + ' sviluppi'))
    foot.append(glyph('right'))
    copy.append(foot)
    card.append(media(item, part, true), copy, bookmark(item))
    return card
  }

  function filters(list, grouped) {
    const summary = node('div', 'edition-heading')
    const order = grouped ? 'Popolarità e rilevanza per sezione' : 'Popolarità e rilevanza'
    summary.append(node('span', 'edition-order', category === 'Salvate' ? 'Salvate' : order))
    const options = node('details', 'reading-filters')
    const toggle = node('summary', '', { all: 'Filtri', unread: 'Da leggere', developments: 'Nuovi sviluppi', multi: 'Più fonti' }[filter])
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
    choice('developments', 'Nuovi sviluppi', items.filter(newCount).length)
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
    if (!list.length) {
      const empty = node('div', 'empty', filter === 'developments' ? 'Nessun nuovo sviluppo da leggere.' : filter === 'multi' ? 'Nessuna notizia riportata da più fonti.' : items.length ? 'Hai letto tutte le notizie.' : category === 'Salvate'
        ? 'Usa il segnalibro nella notizia per ritrovarla qui.' : 'Premi Aggiorna per cercare notizie sul web e su YouTube.')
      if (items.length) empty.append(button('', 'Mostra tutte', null, () => { filter = 'all'; drawList() }))
      root.append(empty)
    }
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

  function disclosure(title, text) {
    const details = node('details', 'edition-insight')
    const toggle = node('summary', '', title)
    toggle.append(glyph('down'))
    details.append(toggle, node('p', '', text))
    return details
  }

  function contents(section, part, index) {
    const { clip } = part
    const revision = change?.revised?.find(row => row.index === index) || (change?.index === index && change)
    if (revision?.earlier) {
      section.append(node('h4', 'changed', 'Dall’ultima lettura'))
    }
    if (clip.label) {
      const paragraph = node('p')
      for (const sentence of clip.label.split(/(?<=[.!?])(?=\s)/)) {
        const changed = revision?.earlier && revision.text.includes(sentence.trim())
        paragraph.append(changed ? node('mark', '', sentence) : sentence)
      }
      section.append(paragraph)
    }
    if (clip.insights?.length && clip.detail && clip.detail !== clip.label) section.append(node('p', '', clip.detail))
    if (revision?.earlier) section.append(disclosure('Versione precedente', revision.earlier))
    for (const { title, text } of insightsFor(clip)) section.append(disclosure(title, text))
    references(section, part)
    if (revision?.source) {
      const toggle = section.querySelector('.news-citations summary')
      toggle?.classList.add('changed')
      toggle?.querySelector('.glyph')?.before(node('span', '', '· Nuova fonte'))
    }
  }

  function developments(item, first) {
    const list = node('section', 'edition-developments')
    const heading = node('h3', '', 'Sviluppi')
    heading.append(node('span', '', String(item.parts.length - 1)))
    list.append(heading)
    for (const [index, part] of item.parts.entries()) {
      if (index === first) continue
      const section = node('details', 'edition-part')
      const toggle = node('summary')
      const line = meta(item, part, item.tag)
      if (change?.added?.includes(index)) {
        line.prepend(node('span', 'development-badge', 'Nuovo'))
        section.classList.add('is-new')
        section.open = true
      } else if (change?.index === index || change?.revised?.some(row => row.index === index)) {
        line.prepend(node('span', 'changed', change.source ? 'Nuova fonte' : 'Aggiornato'))
        section.open = true
      }
      toggle.append(line, node('span', 'development-title', part.title), glyph('down'))
      section.append(toggle)
      if (item.videoFirst) section.append(media(item, part))
      contents(section, part, index)
      list.append(section)
    }
    return list
  }

  function drawReader() {
    const item = selected
    const list = readingOrder
    const top = node('div', 'kicker')
    const prev = button('tool', 'Notizia precedente', 'back', () => move(-1), true)
    const next = button('tool', 'Notizia successiva', 'right', () => move(1), true)
    prev.disabled = list.indexOf(item) <= 0
    next.disabled = list.at(-1) === item
    top.append(button('return', 'Torna alle News', 'back', closeReader, true), bookmark(item), prev, next)
    const body = node('article', 'edition-reader')
    const { part, index } = newsLead(item, change?.source ? undefined : change)
    const section = node('section', 'edition-part')
    const line = meta(item, part)
    if (change?.added?.includes(index)) line.append(node('span', 'development-badge', 'Nuovo sviluppo'))
    const heading = node('h2')
    heading.append(node('span', '', part.title))
    if (item.videoFirst) section.append(media(item, part))
    else {
      const hero = node('div', 'edition-hero')
      hero.setAttribute('aria-hidden', 'true')
      section.append(hero)
      // Let the reader mount before asking the existing photo/frame cache.
      queueMicrotask(() => showPicture(hero, part).catch(() => {}))
    }
    section.append(line, heading)
    contents(section, part, index)
    body.append(section)
    if (item.parts.length > 1) body.append(developments(item, index))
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
      const update = newsUpdate(item, lastRead(item))
      if (update) updates.set(item, update)
    }
  }

  function render(entries, tab, counts, tags, sections) {
    if (category !== tab) {
      undo = null
      filter = 'all'
      pages = 1
    }
    category = tab
    labels = sections
    const current = new Map(entries.filter(item => !item.provisional).map(item => [item.id, item]))
    items = category === 'Salvate' ? [...stars.values()].reverse().map(saved => current.get(saved.id) || saved).map(item => ({
      ...item, videoFirst: videoFirst(tags.find(tag => tag.name === item.tag) || item),
      parts: item.parts.map(part => ({ ...part, videos: archivedVideos(part.videos, counts) }))
    })) : rankNews(entries)
    collectUpdates()
    drawList()
  }
  return { root, render, stop, busy: () => dialog.open }
}
