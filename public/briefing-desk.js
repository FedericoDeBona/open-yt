import { showActionMenu } from './action-menu.js'
import { brandIcons } from './briefing-brands.js'
import { glyph } from './icons.js'
import { mirrorCover, showPicture } from './briefing-pictures.js'
import { groupsFor, matching, changes, version } from './briefing-model.js'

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

export function briefingDesk({ node, button, notify, references, sourceRow, resumeFeed, selectTag, date }) {
  const root = node('section', 'news-desk')
  const dialog = node('dialog', 'news-desk')
  dialog.id = 'news-mobile'
  dialog.setAttribute('aria-label', 'Dettagli della notizia')
  const menu = node('dialog', 'contextual')
  menu.setAttribute('aria-label', 'Azioni notizia')
  document.body.append(dialog, menu)
  const read = stored('openyt-briefing-read')
  const stars = stored('openyt-briefing-bookmarks')
  const expanded = new Set()
  const cards = new Map()
  let category, filter, saved, selected, disconnectCover, groups, limit

  function persist(map) {
    while (map.size > (map === read ? 500 : 80)) map.delete(map.keys().next().value)
    try { localStorage.setItem(map === read ? 'openyt-briefing-read' : 'openyt-briefing-bookmarks', JSON.stringify([...map])) }
    catch { notify('Salvataggio solo in questa sessione.') }
  }

  function mark(item, on) {
    read.delete(matching(read, item))
    if (on) read.set(item.id, version(item))
    persist(read)
    const card = cards.get(item)
    card.classList.toggle('was-read', on)
    card.querySelector('.edition-meta').replaceWith(meta(item, card.closest('.edition-group').querySelector('h2')?.textContent))
  }

  function meta(item, groupTitle, full = false, change) {
    const line = node('div', 'edition-meta')
    const icons = brandIcons(item)
    if (icons) line.append(icons)
    if (full || item.section !== category) line.append(node('b', '', item.section))
    if (item.topic && !['Altri temi', item.section, groupTitle].includes(item.topic)) line.append(node('span', '', item.topic))
    const published = item.timeline[0]?.published ?? item.published
    const time = node('time', '', full ? date.format(published) : age(published))
    time.dateTime = new Date(published).toISOString()
    time.title = date.format(published)
    line.append(time)
    const count = change?.added.length
    if (count) line.append(node('span', 'development-badge', count === 1 ? '1 nuovo sviluppo' : count + ' nuovi sviluppi'))
    else if (change && !change.compared.length) line.append(node('span', 'changed', change.source ? 'Nuova fonte' : 'Aggiornata'))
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
      closeReader()
      resumeFeed(true)
    } else cards.get(item).querySelector('.tool').replaceWith(bookmark(item))
  }

  function bookmark(item) {
    const active = !!matching(stars, item)
    const action = button(active ? 'Rimuovi dalle salvate' : 'Salva notizia', () => toggleSaved(item), 'save', 'tool', true)
    action.setAttribute('aria-pressed', String(active))
    return action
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

  const loaders = new WeakMap()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      observer.unobserve(target)
      if (target.isConnected) loaders.get(target)?.()
    }
  }, { rootMargin: '400px' })

  function article(item, groupTitle) {
    const change = changes(item, read)
    const card = node('article', 'edition-item')
    cards.set(item, card)
    if (!change && matching(read, item)) card.classList.add('was-read')
    const slot = node('div', 'edition-media')
    const picture = node('div', 'edition-picture pending')
    picture.setAttribute('aria-hidden', 'true')
    slot.append(picture)
    loaders.set(slot, () => showPicture(picture, item).catch(() => {}).finally(() => picture.classList.remove('pending')))
    observer.observe(slot)
    const copy = node('div', 'edition-copy')
    const heading = node('h3')
    heading.append(button(item.title, () => open(item), null, 'edition-title'))
    copy.append(heading, meta(item, groupTitle, false, change))
    card.append(slot, copy, bookmark(item))
    return card
  }

  function drawList() {
    observer.disconnect()
    cards.clear()
    root.replaceChildren()
    for (const { key, topic, stories } of groups.slice(0, limit)) {
      const section = node('section', 'edition-group')
      const [latest, ...earlier] = stories
      if (earlier.length) {
        const heading = node('h2', 'grouphead', topic)
        const details = node('details', 'edition-earlier')
        const summary = node('summary', '', earlier.length === 1 ? 'Un’altra notizia' : 'Altre ' + earlier.length + ' notizie')
        summary.append(glyph('down'))
        details.open = expanded.has(key)
        details.ontoggle = () => {
          if (!details.isConnected) return
          if (details.open) expanded.add(key)
          else expanded.delete(key)
        }
        details.append(summary, ...earlier.map(item => article(item, topic)))
        section.append(heading, article(latest, topic), details)
      } else section.append(article(latest))
      root.append(section)
    }
    if (limit < groups.length) {
      root.append(button('Mostra altre notizie', () => {
        const next = groups[limit].stories[0]
        limit += 8
        drawList()
        const title = cards.get(next).querySelector('.edition-title')
        title.focus({ preventScroll: true })
        title.scrollIntoView({ block: 'nearest' })
      }, 'down', 'edition-more'))
    }
    if (saved && !groups.length) root.append(node('div', 'empty', 'Usa il segnalibro nella notizia per ritrovarla qui.'))
  }

  function open(item) {
    selected = item
    const change = changes(item, read)
    const body = node('article', 'edition-reader')
    const section = node('section', 'edition-part')
    const hero = node('div', 'edition-hero')
    hero.setAttribute('aria-hidden', 'true')
    disconnectCover = mirrorCover(cards.get(item).querySelector('.edition-picture'), hero)
    const heading = node('h2')
    heading.append(node('span', '', item.title))
    section.append(hero, meta(item, '', true, change), heading)
    contents(section, item, change)
    body.append(section)
    if (item.timeline.length) body.append(developments(item, change))
    dialog.replaceChildren(readerActions(item), body)
    dialog.showModal()
    dialog.scrollTop = 0
    mark(item, true)
  }

  function closeReader() {
    if (!selected) return
    const card = cards.get(selected)
    selected = null
    disconnectCover()
    if (menu.open) menu.close()
    if (dialog.open) dialog.close()
    dialog.replaceChildren()
    card.querySelector('.edition-title').focus({ preventScroll: true })
    resumeFeed()
  }

  function disclosure(title, text) {
    const details = node('details', 'edition-insight reading-topic')
    const toggle = node('summary')
    toggle.append(glyph('menu'), node('span', '', title), glyph('down'))
    details.append(toggle, node('p', 'topic-summary', text))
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
    comparisons(section, item, change)
    const topics = node('div', 'reading-body edition-topics')
    topics.setAttribute('aria-label', 'Approfondimenti IA')
    if (change?.earlier) topics.append(disclosure('Versione precedente', change.earlier))
    for (const { title, text } of item.insights) topics.append(disclosure(title, text))
    if (topics.childElementCount) section.append(topics)
    section.append(references(item.parts, change?.source))
    if (item.tags.length && !saved) {
      const tags = node('div', 'brief-chips')
      for (const tag of item.tags) tags.append(button(tag, () => {
        closeReader()
        selectTag(tag)
      }, null, 'brief-tag'))
      section.append(tags)
    }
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
      line.append(node('time', '', date.format(step.published)))
      if (step.part) line.append(node('span', '', step.part.video.channel.name))
      const title = !index ? 'Ultimo sviluppo' : index === item.timeline.length - 1 ? 'Inizio' : 'Aggiornamento'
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

  function render(entries, tab, tag, bookmarks) {
    if (category !== tab || filter !== tag || saved !== bookmarks) {
      limit = 8
      expanded.clear()
    }
    category = tab
    filter = tag
    saved = bookmarks
    const stories = saved ? [...stars.values()].reverse().map(story =>
      entries.find(entry => entry.keys.some(key => story.keys.includes(key))) || story)
      : entries.filter(item => (!tab || item.section === tab) && (!tag || item.tags.includes(tag)))
    groups = groupsFor([...new Set(stories)])
    drawList()
  }

  function stop() {
    closeReader()
    observer.disconnect()
  }
  return { root, render, stop, closeReader, busy: () => dialog.open }
}
