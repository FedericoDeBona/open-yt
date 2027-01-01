import { showActionMenu } from './action-menu.js'
import { glyph } from './icons.js'
import { keepPlace } from './briefing-position.js'
import { mirrorCover, pictureChoices, preparePicture } from './briefing-pictures.js'
import { matching, changes, contributors, version, readingOrder } from './briefing-model.js'

const comparisonLabels = { conflicts: 'Versioni discordanti', opinions: 'Letture diverse' }

function age(time) {
  const minutes = Math.max(1, Math.floor((Date.now() - time) / 60000))
  if (minutes < 60) return minutes + ' min fa'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h fa'
  return new Date(time).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
}

function stored(key) {
  try { return new Map(JSON.parse(localStorage.getItem(key))) } catch { return new Map() }
}

export function briefingDesk({ node, button, notify, references, sourceRow, resumeFeed, scrolling, date }) {
  const root = node('section', 'news-desk')
  const readHeading = node('h2', 'edition-read-heading', 'Già lette')
  const readCount = node('span')
  readHeading.append(' ', readCount)
  const dialog = node('dialog', 'news-desk')
  dialog.id = 'news-mobile'
  dialog.setAttribute('aria-label', 'Dettagli della notizia')
  const menu = node('dialog', 'contextual')
  menu.setAttribute('aria-label', 'Azioni notizia')
  document.body.append(dialog, menu)
  const read = stored('openyt-briefing-read')
  const stars = stored('openyt-briefing-bookmarks')
  const cards = new Map()
  let category, saved, selected, disconnectCover

  function persist(map) {
    while (map.size > (map === read ? 500 : 80)) map.delete(map.keys().next().value)
    try { localStorage.setItem(map === read ? 'openyt-briefing-read' : 'openyt-briefing-bookmarks', JSON.stringify([...map])) }
    catch { notify('Salvataggio solo in questa sessione.') }
  }

  function mark(item, on) {
    const record = on && version(item, read)
    read.delete(matching(read, item))
    if (on) read.set(item.id, record)
    persist(read)
  }

  function meta(item, full = false, change) {
    const line = node('div', 'edition-meta')
    if (full || item.section !== category) line.append(node('b', '', item.section))
    if (item.chapters) line.append(node('span', 'edition-format', 'Approfondimento'))
    const published = item.timeline[0]?.published ?? item.published
    const recovered = item.recoveredAt && !item.timeline.length
    const label = full ? date.format(published) : age(published)
    const time = node('time', '', recovered ? 'Recuperata · ' + label : label)
    time.dateTime = new Date(published).toISOString()
    time.title = recovered ? 'Pubblicata il ' + date.format(published) + ' · Recuperata il ' + date.format(item.recoveredAt) : date.format(published)
    line.append(time)
    const channels = contributors(item)
    if (channels.size) {
      const names = [...channels.values()].map(c => c.name)
      const added = !full && change?.newChannels
      let label = channels.size === 1 ? names[0] : channels.size + ' canali'
      if (added?.length) {
        const channel = channels.get(added[0])
        label = added.length > 1 ? added.length + ' nuovi canali' : 'Ora anche ' + (channel.handle || channel.name)
      }
      const sources = node('span', added?.length ? 'edition-byline changed' : 'edition-byline', label)
      sources.title = names.join(' · ')
      line.append(sources)
    }
    const count = change?.added.length
    if (count) line.append(node('span', 'development-badge', count === 1 ? '1 nuovo sviluppo' : count + ' nuovi sviluppi'))
    else if (change && !change.source && !change.compared.length) line.append(node('span', 'changed', 'Aggiornata'))
    else if (!full && item.timeline.length > 1) {
      const n = item.timeline.length - 1
      const badge = node('span', 'development-count', n === 1 ? '1 sviluppo' : n + ' sviluppi')
      badge.append(glyph('right'))
      line.append(badge)
    }
    if (!full && item.comparisons?.length) {
      const kind = item.comparisons.some(p => p.kind === 'conflicts') ? 'conflicts' : 'opinions'
      line.append(node('span', 'comparison-label ' + kind, comparisonLabels[kind]))
    }
    return line
  }

  function toggleSaved(item) {
    const key = matching(stars, item)
    if (key) stars.delete(key)
    else stars.set(item.id, { ...item, timeline: [], comparisons: [] })
    persist(stars)
    if (saved) {
      if (selected) closeReader()
      else resumeFeed(true)
    } else updateBookmark(cards.get(item.id))
  }

  function updateBookmark({ item, action }) {
    const active = !!matching(stars, item)
    if (action.getAttribute('aria-pressed') === String(active)) return
    action.setAttribute('aria-label', action.title = active ? 'Rimuovi dalle salvate' : 'Salva notizia')
    action.setAttribute('aria-pressed', String(active))
  }

  function readerActions(item) {
    const top = node('div', 'kicker')
    const more = button('Opzioni notizia', () => {
      const actions = node('div', 'action-list')
      const wasRead = !!matching(read, item)
      actions.append(
        button(matching(stars, item) ? 'Rimuovi dalle salvate' : 'Salva', () => {
          menu.close()
          toggleSaved(item)
        }, 'save'),
        button(wasRead ? 'Segna come da leggere' : 'Segna come letta', () => {
          menu.close()
          mark(item, !wasRead)
        }, 'watched')
      )
      menu.replaceChildren(actions)
      showActionMenu(menu, more)
    }, 'more', 'tool', true)
    more.setAttribute('aria-haspopup', 'dialog')
    more.setAttribute('aria-expanded', 'false')
    top.append(more, button('Chiudi', closeReader, 'close', 'tool', true))
    return top
  }

  // Resolve pictures independently but commit those ready in the same frame
  // together. A delayed image must never paint over a newer source.
  const pictures = new Map()
  function flushPictures() {
    if (!pictures.size || scrolling()) return
    keepPlace(root, () => {
      for (const [slot, show] of pictures) {
        if (!root.contains(slot)) continue
        if (show) show()
        slot.classList.remove('pending')
      }
      pictures.clear()
    })
  }

  const loaders = new WeakMap()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      observer.unobserve(target)
      if (target.isConnected) loaders.get(target)?.()
    }
  }, { rootMargin: '400px' })

  function article(item) {
    const card = node('article', 'edition-item')
    const row = { card, item }
    const copy = node('div', 'edition-copy')
    const heading = node('h3')
    const title = button(item.title, () => open(row.item), null, 'edition-title')
    const action = button('Salva notizia', () => toggleSaved(row.item), 'save', 'tool', true)
    const deck = node('p', 'edition-deck')
    heading.append(title)
    copy.append(heading, deck)
    card.append(copy, action)
    return Object.assign(row, { copy, title, action, deck })
  }

  function updateCard(row, item, wasRead, change) {
    const { card, title, deck, copy } = row
    row.item = item
    card.classList.toggle('was-read', wasRead)
    if (title.textContent !== item.title) title.textContent = item.title
    const line = meta(item, false, change)
    if (!row.line?.isEqualNode(line)) {
      row.line?.remove()
      copy.insertBefore(line, deck)
      row.line = line
    }
    const summary = wasRead || item.summary === item.title ? '' : item.summary || ''
    if (deck.textContent !== summary) deck.textContent = summary
    deck.toggleAttribute('hidden', !summary)
    updateBookmark(row)
    const key = wasRead ? null : JSON.stringify(pictureChoices(item))
    if (key !== row.pictureKey) {
      if (row.slot) {
        observer.unobserve(row.slot)
        row.slot.remove()
        row.slot = undefined
      }
      row.pictureKey = key
      if (wasRead) return
      const slot = row.slot = node('div', 'edition-media')
      const picture = node('div', 'edition-picture pending')
      picture.setAttribute('aria-hidden', 'true')
      slot.append(picture)
      card.prepend(slot)
      loaders.set(slot, async () => {
        loaders.delete(slot)
        const paint = await preparePicture(picture, item).catch(() => undefined)
        if (slot !== row.slot) return
        if (!picture.isConnected && !paint) {
          // Leaving the feed cancels pending requests. Re-arm on return.
          row.pictureKey = undefined
          return
        }
        if (!pictures.size) requestAnimationFrame(flushPictures)
        pictures.set(picture, paint)
      })
    }
    if (row.slot && loaders.has(row.slot)) observer.observe(row.slot)
  }

  function open(item) {
    selected = item
    const change = item.chapters ? undefined : changes(item, read)
    const body = node('article', 'edition-reader')
    const section = node('section', 'edition-part')
    const hero = node('div', 'edition-hero')
    hero.setAttribute('aria-hidden', 'true')
    let credit
    if (item.cover?.page?.startsWith('https://')) {
      const { page, subject, url } = item.cover
      credit = node('a', 'edition-credit', subject ? 'Immagine di contesto · ' + subject + ' · Wikimedia Commons ↗'
        : (item.cover.context ? 'Immagine di contesto · ' : 'Foto · ') + new URL(page).hostname.replace(/^www\./, '') + ' ↗')
      credit.href = page
      credit.target = '_blank'
      credit.rel = 'noopener noreferrer'
      credit.dataset.cover = url
    }
    const heading = node('h2')
    heading.append(node('span', '', item.title))
    section.append(hero, meta(item, true, change), heading)
    if (credit) section.append(credit)
    contents(section, item, change)
    body.append(section)
    if (item.timeline.length) body.append(developments(item, change))
    dialog.replaceChildren(readerActions(item), body)
    dialog.showModal()
    dialog.scrollTop = 0
    disconnectCover = mirrorCover(cards.get(item.id).card.querySelector('.edition-picture'), hero, credit, item)
    mark(item, true)
  }

  function closeReader() {
    if (!selected) return
    const card = cards.get(selected.id).card
    const neighbour = card.nextElementSibling?.querySelector('.edition-title') ||
      card.previousElementSibling?.querySelector('.edition-title')
    const moved = card.classList.contains('was-read') !== !!matching(read, selected)
    selected = null
    disconnectCover()
    if (menu.open) menu.close()
    if (dialog.open) dialog.close()
    dialog.replaceChildren()
    // Reorder only after closing the dialog, inside the feed's scroll anchor.
    // Keyboard navigation should continue nearby instead of following a moved card.
    resumeFeed(true)
    const target = (moved || !card.isConnected) && neighbour?.isConnected ? neighbour : card.querySelector('.edition-title')
    target.focus({ preventScroll: true })
  }

  function disclosure(title, text) {
    const details = node('details', 'edition-insight reading-topic')
    const toggle = node('summary')
    toggle.append(glyph('menu'), node('span', '', title), glyph('down'))
    details.append(toggle)
    if (text) details.append(node('p', 'topic-summary', text))
    return details
  }

  function comparisons(section, item, change) {
    for (const [kind, label] of Object.entries(comparisonLabels)) {
      const pairs = item.comparisons?.filter(p => p.kind === kind)
      if (!pairs?.length) continue
      const details = node('details', 'edition-compare ' + kind)
      const toggle = node('summary', '', label)
      if (pairs.some(p => change?.compared.includes(p.id))) {
        toggle.append(node('span', 'development-badge', 'Novità'))
        details.open = true
      }
      toggle.append(glyph('down'))
      const note = kind === 'conflicts'
        ? 'I resoconti divergono sullo stesso fatto. Le verifiche riguardano solo le singole affermazioni indicate.'
        : 'I passaggi riportano valutazioni diverse. Il giudizio può essere di una persona citata o intervistata.'
      details.append(toggle, node('p', '', note + ' Le sintesi sono generate dall’IA.'))
      details.ontoggle = () => {
        if (!details.open || !details.isConnected || details.childElementCount > 2) return
        for (const { sides } of pairs) {
          const pair = node('div', 'comparison-pair')
          for (const side of sides) pair.append(sourceRow(side.part, side))
          details.append(pair)
        }
      }
      section.append(details)
    }
  }

  function contents(section, item, change) {
    if (change?.earlier) section.append(node('h4', 'changed', 'Dall’ultima lettura'))
    const paragraph = node('p')
    for (const sentence of item.summary.split(/(?<=[.!?])(?=\s)/)) {
      const changed = change?.earlier && !change.earlier.includes(sentence.trim())
      paragraph.append(changed ? node('mark', '', sentence) : sentence)
    }
    section.append(paragraph)
    if (!item.chapters) section.append(references(item.parts, change?.newChannels))
    comparisons(section, item, change)
    const topics = node('div', 'reading-body edition-topics')
    topics.setAttribute('aria-label', 'Approfondimenti IA')
    if (item.background) topics.append(disclosure('Antefatti', item.background))
    if (item.chapters) {
      const passages = new Map(item.parts.flatMap(p => p.keys.map(key => [key, p])))
      for (const chapter of item.chapters) {
        const details = disclosure(chapter.title)
        for (const key of chapter.keys) details.append(sourceRow(passages.get(key), null, true))
        topics.append(details)
      }
    } else if (change?.earlier) topics.append(disclosure('Versione precedente', change.earlier))
    for (const { title, text } of item.insights) topics.append(disclosure(title, text))
    if (topics.childElementCount) section.append(topics)
  }

  function developments(item, change) {
    const list = node('section', 'edition-developments')
    const heading = node('h3', '', 'Sviluppi')
    heading.append(node('span', '', String(item.timeline.length - 1)))
    list.append(heading)
    for (const [index, step] of item.timeline.entries()) {
      const section = node('details', 'edition-part')
      const toggle = node('summary')
      const line = node('div', 'edition-meta')
      if (change?.added.includes(step.key)) {
        line.append(node('span', 'development-badge', 'Nuovo'))
        section.classList.add('is-new')
        section.open = true
      }
      line.append(node('time', '', 'Fonte del ' + date.format(step.published)))
      if (step.part) line.append(node('span', '', step.part.video.channel.name))
      const title = !index ? 'Ultimo sviluppo' : index === item.timeline.length - 1 ? 'Prima segnalazione' : 'Aggiornamento'
      const name = step.title && step.title !== item.title && step.title !== step.text ? step.title : title
      toggle.append(line, node('span', 'development-title', name), glyph('down'))
      section.append(toggle, node('p', '', step.text))
      if (step.part) section.append(references([step.part]))
      list.append(section)
    }
    return list
  }

  dialog.onclick = event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientY < box.top || event.clientY > box.bottom ||
        event.clientX < box.left || event.clientX > box.right) closeReader()
  }
  dialog.onclose = () => { if (!dialog.open && selected) closeReader() }

  function render(entries, tab, bookmarks) {
    category = tab
    saved = bookmarks
    const stories = saved ? [...stars.values()].reverse().map(story =>
      entries.find(entry => entry.keys.some(key => story.keys.includes(key))) || story)
      : entries.filter(item => !tab || item.section === tab)
    const next = new Map(stories.map(item => [item.id, item]))
    for (const [id, row] of cards) {
      if (next.has(id)) continue
      if (row.slot) observer.unobserve(row.slot)
      row.card.remove()
      cards.delete(id)
    }
    const { pending, finished } = readingOrder(next.values(), read)
    if (!finished.length) readHeading.remove()
    if (!next.size && saved) {
      if (!root.firstChild) root.append(node('div', 'empty', 'Usa il segnalibro nella notizia per ritrovarla qui.'))
      return
    }
    root.querySelector('.empty')?.remove()
    // Move the newly read card itself, leaving the following headlines and
    // their loaded images in place even when the first story was opened.
    for (const item of finished) {
      const card = cards.get(item.id)?.card
      if (card && !card.classList.contains('was-read')) card.remove()
    }
    let cursor = root.firstChild
    function place(element) {
      if (element !== cursor) root.insertBefore(element, cursor)
      cursor = element.nextSibling
    }
    function show(item, wasRead, change) {
      const row = cards.get(item.id) || article(item)
      cards.set(item.id, row)
      updateCard(row, item, wasRead, change)
      place(row.card)
    }
    for (const { item, change } of pending) show(item, false, change)
    if (finished.length) {
      readCount.textContent = String(finished.length)
      place(readHeading)
      for (const item of finished) show(item, true)
    }
  }

  function stop() {
    closeReader()
    observer.disconnect()
    flushPictures()
  }
  return { root, render, stop, closeReader, flushPictures, busy: () => dialog.open }
}
