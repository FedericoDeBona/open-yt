import { archivedVideos, newsVideoAllowed, videoFirst } from './news-quality.js'
import { glyph } from './icons.js'
import { sectionGroups, newsUpdate, rankNews, sourcesFor } from './news-model.js'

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
  let labels, readingOrder = []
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

  function meta(item, part) {
    const line = node('div', 'edition-meta')
    line.append(node('b', '', item.tag))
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

  // Only video-first stories request a trailer, and only near the viewport.
  const loaders = new WeakMap()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      observer.unobserve(target)
      if (target.isConnected) loaders.get(target)?.()
    }
  }, { rootMargin: '220px' })

  function media(item, part) {
    const slot = node('div', 'edition-media')
    const original = part.videos.find(v => v.id === part.clip.videoId) || part.videos[0]
    function show(video, caption) {
      if (!newsVideoAllowed(video) || !/^[\w-]{11}$/.test(video.id)) return
      const watch = button('full-video', caption + ' · ' + video.title, null, () => {
        mark(item, true)
        persist(read)
        if (selected) closeReader()
        else drawList()
        play(video)
      }, true)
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
    show(original, 'Video completo')
    if (item.kind) {
      const key = item.kind + '/' + item.topic
      loaders.set(slot, async () => {
        if (!trailers.has(key)) {
          const request = api('/news/trailer', { method: 'POST', body: { title: item.topic, kind: item.kind } }).catch(() => null)
          trailers.set(key, request)
          if (trailers.size > 80) trailers.delete(trailers.keys().next().value)
        }
        const { trailer } = await trailers.get(key) || {}
        if (trailer && slot.isConnected) show(trailer.video, ['Trailer', trailer.language].filter(Boolean).join(' · '))
      })
      observer.observe(slot)
    }
    return slot
  }

  function article(item, size) {
    const card = node('article', 'edition-item ' + size + (isRead(item) ? ' was-read' : ''))
    const update = updates.get(item)
    const best = sourcesFor(item)
    const part = item.parts[update?.index ?? best.index]
    const copy = node('div', 'edition-copy')
    const line = meta(item, part)
    line.append(bookmark(item))
    const title = button('edition-title', part.title, null, () => open(item))
    title.dataset.id = item.id
    const heading = node(size === 'lead' ? 'h2' : 'h3')
    heading.append(title)
    copy.append(line, heading, node('p', '', update?.text || part.clip.label))
    const { publishers } = sourcesFor({ parts: [part] })
    const by = publishers.slice(0, 2).join(' · ') + (publishers.length > 2 ? ' +' + (publishers.length - 2) : '')
    const foot = button('edition-by', by || 'Leggi', null, () => open(item))
    if (item.parts.length > 1) foot.append(node('span', '', item.parts.length + ' sviluppi'))
    foot.append(glyph('right'))
    copy.append(foot)
    if (item.videoFirst) card.append(media(item, part))
    card.append(copy)
    return card
  }

  function filters(list) {
    const summary = node('div', 'edition-heading')
    const label = category || 'In primo piano'
    summary.append(node('h2', '', label))
    const options = node('details', 'reading-filters')
    const toggle = node('summary', '', filter === 'all' ? 'Filtri' : filter === 'unread' ? 'Da leggere' : 'Più fonti')
    toggle.prepend(glyph('sliders'))
    const views = node('div', 'views')
    function choice(key, name, count) {
      const tab = button('view-choice', name + (count == null ? '' : ' · ' + count), null, () => {
        filter = key
        drawList()
      })
      tab.setAttribute('aria-pressed', String(filter === key))
      views.append(tab)
    }
    choice('all', 'Tutte')
    choice('unread', 'Da leggere', items.filter(item => !isRead(item)).length)
    choice('multi', 'Più fonti', items.filter(multi).length)
    const all = button('view-choice', 'Segna tutte come lette', 'checks', () => {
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
    root.replaceChildren()
    if (items.length) root.append(filters(list))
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
    const groups = sectionGroups(list, labels, !category)
    readingOrder = groups.length ? groups.flatMap(group => group.items) : list
    const index = node('nav', 'edition-index')
    index.setAttribute('aria-label', 'Sezioni della rassegna')
    if (groups.length > 1) root.append(index)
    const group = (name, stories, featured = false) => {
      const section = node('section', 'edition-group')
      if (name) {
        const heading = node('h3', 'grouphead', name)
        if (groups.length) {
          const count = stories.length
          heading.append(node('span', '', count === 1 ? '1 notizia' : count + ' notizie'))
          heading.tabIndex = -1
          const jump = button('edition-jump', name, null, () => {
            heading.focus({ preventScroll: true })
            heading.scrollIntoView({ block: 'start' })
          })
          jump.append(node('span', '', String(count)))
          index.append(jump)
        }
        section.append(heading)
      }
      if (featured) {
        section.append(opening(stories))
        stories = stories.slice(3)
      }
      const columns = node('div', 'edition-columns')
      columns.append(...stories.map(item => article(item, 'brief')))
      if (stories.length) section.append(columns)
      root.append(section)
    }
    function opening(stories) {
      const top = node('div', 'edition-opening')
      top.append(article(stories[0], 'lead'))
      if (stories.length > 1) {
        const side = node('div', 'edition-side')
        side.append(...stories.slice(1, 3).map(item => article(item, 'secondary')))
        top.append(side)
      }
      return top
    }
    if (groups.length) {
      groups.forEach(({ title, items }, i) => group(title, items, !category && i === 0 && items.length >= 3))
    } else if (!category && list.length) {
      root.append(opening(list))
      const rest = Map.groupBy(list.slice(3), item => item.tag)
      readingOrder = [...list.slice(0, 3), ...[...rest.values()].flat()]
      for (const [name, stories] of rest) group(name, stories)
    } else if (category === 'Salvate') group('', list)
    else if (category) {
      const today = new Date().toDateString()
      const day = item => {
        if (!item.published) return 'Altre notizie'
        const date = new Date(item.published)
        return date.toDateString() === today ? 'Oggi' : date.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' })
      }
      for (const [date, stories] of Object.entries(Object.groupBy(list, day))) group(date, stories)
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
    const first = change?.index ?? sourcesFor(item).index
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
    }
    category = tab
    labels = sections
    legacy = old
    items = category === 'Salvate' ? [...stars.values()].reverse().map(item => ({
      ...item, videoFirst: videoFirst(tags.find(tag => tag.name === item.tag) || item),
      parts: item.parts.map(part => ({ ...part, videos: archivedVideos(part.videos, counts) }))
    })) : rankNews(entries, !category)
    collectUpdates()
    drawList()
  }
  return { root, render, stop, busy: () => dialog.open }
}
