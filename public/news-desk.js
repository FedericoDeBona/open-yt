import { showActionMenu } from './action-menu.js'
import { archivedVideos, newsVideoAllowed, videoFirst } from './news-quality.js'
import { brandIcons } from './news-brands.js'
import { glyph } from './icons.js'
import { mirrorCover, showPicture } from './news-pictures.js'
import { readerDetails, readerTitle, newsCardTitle, newsPage, newsLead, newsUpdate, primaryVideo, rankNews } from './news-model.js'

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
  const menu = node('dialog', 'contextual')
  menu.setAttribute('aria-label', 'Azioni notizia')
  document.body.append(dialog, menu)
  const read = stored('openyt-news-read')
  const stars = stored('openyt-news-bookmarks')
  const trailers = new Map()
  const updates = new Map()
  const expanded = new Set()
  let items = [], category, selected, selectedSection, change, disconnectCover
  let labels, readingOrder = [], pages = 1
  const lastRead = item => read.get(item.id) || read.get(item.parts.find(p => p.previousId && read.has(p.previousId))?.previousId)
  const isRead = item => !!lastRead(item) && !updates.has(item)
  const newCount = item => updates.get(item)?.added?.length || 0
  const newLabel = count => count === 1 ? '1 nuovo sviluppo' : count + ' nuovi sviluppi'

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
    if (newCount(item)) line.append(node('span', 'development-badge', newLabel(newCount(item))))
    else if (updates.has(item)) line.append(node('span', 'changed', updates.get(item).source ? 'Nuova fonte' : 'Aggiornata'))
    if (part.clip.type && part.clip.type !== 'Resoconto') line.append(node('span', '', part.clip.type))
    return line
  }

  function toggleSaved(item) {
    if (stars.has(item.id)) stars.delete(item.id)
    else stars.set(item.id, item)
    persist(stars)
    if (category === 'Salvate') {
      items = items.filter(other => other !== item)
      if (selected) closeReader()
      drawList()
      return
    }
    const card = originFor(item)?.closest('.edition-item')
    card?.querySelector('.tool')?.replaceWith(bookmark(item))
  }

  function bookmark(item) {
    const saved = stars.has(item.id)
    const b = button('tool', saved ? 'Rimuovi dalle salvate' : 'Salva notizia', 'save', () => toggleSaved(item), true)
    b.setAttribute('aria-pressed', String(saved))
    return b
  }

  function readerActions(item) {
    const top = node('div', 'kicker')
    const more = button('tool', 'Opzioni notizia', 'more', () => {
      const actions = node('div', 'action-list')
      actions.append(
        button('', stars.has(item.id) ? 'Rimuovi dalle salvate' : 'Salva', 'save', () => {
          menu.close()
          toggleSaved(item)
        }),
        button('', isRead(item) ? 'Segna come da leggere' : 'Segna come letta', 'watched', () => {
          menu.close()
          mark(item, !isRead(item))
          persist(read)
        })
      )
      menu.replaceChildren(actions)
      showActionMenu(menu, more)
    }, true)
    more.setAttribute('aria-haspopup', 'dialog')
    more.setAttribute('aria-expanded', 'false')
    top.append(more, button('tool', 'Chiudi', 'close', closeReader, true))
    return top
  }

  // Fetch pictures and trailers only as their rows approach the viewport.
  const loaders = new WeakMap()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      observer.unobserve(target)
      if (target.isConnected) loaders.get(target)?.()
    }
  }, { rootMargin: '500px' })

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
        const coverJob = cover && showPicture(picture, part)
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
            if (cover) {
              const replacement = node('div', 'edition-picture')
              picture.after(replacement)
              if (await showPicture(replacement, { clip: {}, videos: [trailer.video] })) picture.remove()
              else replacement.remove()
            }
          }
        }
        await coverJob
      }
      loaders.set(slot, () => load().catch(() => {}).finally(() => picture.classList.remove('pending')))
      observer.observe(slot)
    }
    return slot
  }

  function articleCopy(item, section, part) {
    const copy = node('div', 'edition-copy')
    const headline = newsCardTitle(item, part)
    const line = meta(item, part, section, headline)
    const title = button('edition-title', headline, null, () => open(item, section))
    title.dataset.id = item.id
    const heading = node('h3')
    heading.append(title)
    const developments = item.parts.length - 1
    if (developments && !newCount(item)) {
      const count = node('span', 'development-count', developments === 1 ? '1 sviluppo' : developments + ' sviluppi')
      count.append(glyph('right'))
      line.append(count)
    }
    copy.append(heading, line)
    return copy
  }

  function article(item, section) {
    const card = node('article', 'edition-item' + (isRead(item) ? ' was-read' : ''))
    const update = updates.get(item)
    const { part } = newsLead(item, update?.source ? undefined : update)
    card.append(media(item, part, true), articleCopy(item, section, part), bookmark(item))
    return card
  }

  function drawList() {
    observer.disconnect()
    const groups = newsPage(items, labels, category, pages)
    readingOrder = groups.flatMap(group => group.items)
    root.replaceChildren()
    for (const { title, items: stories } of groups) {
      const section = node('section', 'edition-group')
      if (title && title !== category) {
        const heading = node('h2', 'grouphead', title)
        const [latest, ...earlier] = stories
        const details = node('details', 'edition-earlier')
        const summary = node('summary', '', earlier.length === 1 ? 'Un’altra notizia' : 'Altre ' + earlier.length + ' notizie')
        summary.append(glyph('down'))
        details.open = expanded.has(latest.id)
        details.ontoggle = () => {
          if (!details.isConnected) return
          if (details.open) expanded.add(latest.id)
          else expanded.delete(latest.id)
        }
        details.append(summary, ...earlier.map(item => article(item, title)))
        section.append(heading, article(latest, title), details)
      } else section.append(...stories.map(item => article(item, title)))
      root.append(section)
    }
    if (readingOrder.length < items.length) {
      const more = button('edition-more', 'Mostra altre notizie', 'down', () => {
        const shown = new Set(readingOrder)
        pages++
        drawList()
        const added = readingOrder.filter(i => !shown.has(i)).map(originFor)
        const next = added.find(el => !el.closest('details:not([open])')) ||
          added[0]?.closest('details').querySelector('summary')
        next?.focus({ preventScroll: true })
        next?.scrollIntoView({ block: 'nearest' })
      })
      root.append(more)
    }
    if (!items.length) root.append(node('div', 'empty', category === 'Salvate'
      ? 'Usa il segnalibro nella notizia per ritrovarla qui.' : 'Premi Aggiorna per cercare notizie sul web e su YouTube.'))
  }

  function open(item, section) {
    if (!item) return
    selected = item
    selectedSection = section
    change = updates.get(item)
    mark(item, true)
    persist(read)
    drawReader()
    if (!dialog.open) dialog.showModal()
  }

  function originFor(item) {
    return [...root.querySelectorAll('.edition-title')].find(el => el.dataset.id === item.id)
  }

  function dismissReader() {
    selected = null
    disconnectCover?.()
    disconnectCover = null
    if (menu.open) menu.close()
    if (dialog.open) dialog.close()
    dialog.replaceChildren()
  }

  function closeReader() {
    const item = selected
    if (!item) return
    dismissReader()
    // Keep the actual cover, its in-flight request and the feed scroll position.
    const origin = originFor(item)
    const card = origin?.closest('.edition-item')
    card?.classList.toggle('was-read', isRead(item))
    if (change && card) {
      const copy = articleCopy(item, selectedSection, newsLead(item, change.source ? undefined : change).part)
      card.querySelector('.edition-copy').replaceWith(copy)
    }
    resumeFeed()
    originFor(item)?.focus({ preventScroll: true })
  }

  function disclosure(title, text) {
    const details = node('details', 'edition-insight reading-topic')
    const toggle = node('summary')
    toggle.append(glyph('menu'), node('span', '', title), glyph('down'))
    details.append(toggle, node('p', 'topic-summary', text))
    return details
  }

  function contents(section, part, index) {
    const { clip } = part
    const revision = change?.revised?.find(row => row.index === index) || (change?.index === index && change)
    if (revision?.earlier) {
      section.append(node('h4', 'changed', 'Dall’ultima lettura'))
    }
    const { detail, insights } = readerDetails(clip)
    const headline = readerTitle(part)
    const summary = !revision?.earlier && headline !== part.title && clip.label?.startsWith(headline + '.') &&
      (detail || clip.label.length > headline.length + 1)
      ? clip.label.slice(headline.length).replace(/^\.\s*/, '') : clip.label
    if (summary) {
      const paragraph = node('p')
      for (const sentence of summary.split(/(?<=[.!?])(?=\s)/)) {
        const changed = revision?.earlier && revision.text.includes(sentence.trim())
        paragraph.append(changed ? node('mark', '', sentence) : sentence)
      }
      section.append(paragraph)
    }
    if (detail) section.append(node('p', '', detail))
    const topics = node('div', 'reading-body edition-topics')
    if (revision?.earlier) topics.append(disclosure('Versione precedente', revision.earlier))
    for (const { title, text } of insights) topics.append(disclosure(title, text))
    if (topics.childElementCount) section.append(topics)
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
      toggle.append(line, node('span', 'development-title', readerTitle(part)), glyph('down'))
      section.append(toggle)
      if (item.videoFirst) section.append(media(item, part))
      contents(section, part, index)
      list.append(section)
    }
    return list
  }

  function drawReader() {
    const item = selected
    const body = node('article', 'edition-reader')
    const { part, index } = newsLead(item, change?.source ? undefined : change)
    const section = node('section', 'edition-part')
    const line = meta(item, part)
    if (change?.added?.includes(index)) line.append(node('span', 'development-badge', 'Nuovo sviluppo'))
    const heading = node('h2')
    heading.append(node('span', '', readerTitle(part)))
    if (item.videoFirst) section.append(media(item, part))
    else {
      const hero = node('div', 'edition-hero')
      hero.setAttribute('aria-hidden', 'true')
      section.append(hero)
      const cover = originFor(item)?.closest('.edition-item').querySelector('.edition-picture')
      if (cover) {
        disconnectCover = mirrorCover(cover, hero)
        if (!cover.firstElementChild && !cover.classList.contains('pending')) showPicture(cover, part).catch(() => {})
      } else queueMicrotask(() => showPicture(hero, part).catch(() => {}))
    }
    section.append(line, heading)
    contents(section, part, index)
    body.append(section)
    if (item.parts.length > 1) body.append(developments(item, index))
    dialog.replaceChildren(readerActions(item), body)
    dialog.scrollTop = 0
  }

  dialog.onclick = event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientY < box.top || event.clientY > box.bottom ||
        event.clientX < box.left || event.clientX > box.right) closeReader()
  }
  dialog.onclose = () => { if (!dialog.open && selected) closeReader() }

  function collectUpdates() {
    updates.clear()
    for (const item of items) {
      const update = newsUpdate(item, lastRead(item))
      if (update) updates.set(item, update)
    }
  }

  function render(entries, tab, counts, tags, sections) {
    if (category !== tab) {
      pages = 1
      expanded.clear()
    }
    category = tab
    labels = sections
    const current = new Map(entries.map(item => [item.id, item]))
    items = rankNews(category === 'Salvate' ? [...stars.values()].map(saved => current.get(saved.id) || saved).map(item => ({
      ...item, videoFirst: videoFirst(tags.find(tag => tag.name === item.tag) || item),
      parts: item.parts.map(part => ({ ...part, videos: archivedVideos(part.videos, counts) }))
    })) : entries)
    collectUpdates()
    drawList()
  }
  function stop() {
    observer.disconnect()
    dismissReader()
  }
  return { root, render, stop, busy: () => dialog.open }
}
