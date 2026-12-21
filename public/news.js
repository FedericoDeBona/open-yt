import { showActionMenu } from './action-menu.js'
import { glyph } from './icons.js'

import { storyId, newsTheme, newsTags, tagFeed, newsStatus, clipTitle, clipGroups, citations, clipReferences, collectionInfo, deskItems } from './news-model.js'
import { archivedVideos, videoFirst } from './news-quality.js'
import { newsDesk } from './news-desk.js'
export * from './news-model.js'

const $ = selector => document.querySelector(selector)
const feedbackLabels = { more: 'Più notizie come questa', less: 'Meno notizie come questa', follow: 'Segui argomento', hide: 'Nascondi argomento' }

export function createNewsView({ api, node, notify, list, play, openStory, showFeed, openAccount }) {
  const desk = newsDesk({ api, node, button, notify, play, references, resumeFeed, openStory })
  function resumeFeed() {
    if (deferred && cards.isConnected && !sheet.open && !desk.busy()) renderCards()
  }
  const settings = $('#news-settings')
  const sheet = $('#news-sheet')
  const content = $('#news-content')
  sheet.addEventListener('close', () => {
    if (sheet.open) return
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
  const topics = node('div', 'news-topics')
  const moreTopics = button('news-all-topics', 'Altro', 'down', () => {
    dialog('Argomenti', moreTopics)
    for (const tab of filters.children) {
      const action = button('news-source', tab.title, tab.classList.contains('news-add-tag') ? 'plus' : 'right', () => {
        sheet.close()
        tab.click()
      })
      action.disabled = tab.disabled
      content.append(action)
    }
  })
  moreTopics.setAttribute('aria-label', moreTopics.title = 'Tutti gli argomenti')
  moreTopics.hidden = true
  topics.append(filters, moreTopics)
  function checkTopics() {
    if (!topics.clientWidth) return
    const buttons = [...filters.children]
    for (const tab of buttons) tab.hidden = false
    moreTopics.hidden = true
    if (filters.scrollWidth <= topics.clientWidth + 1) return
    moreTopics.hidden = false
    for (const tab of buttons.reverse()) {
      if (filters.scrollWidth <= filters.clientWidth + 1) break
      if (!tab.classList.contains('news-add-tag') && tab.getAttribute('aria-pressed') !== 'true') tab.hidden = true
    }
  }
  new ResizeObserver(checkTopics).observe(topics)
  const menus = ['#refresh', '#desktop-refresh'].map(selector => {
    const menu = button('icon-button news-menu', 'Opzioni News', 'more', options, true)
    if (selector === '#refresh') menu.classList.add('glass')
    menu.setAttribute('aria-haspopup', 'dialog')
    menu.hidden = true
    $(selector).after(menu)
    return menu
  })
  const toolbar = node('div', 'news-toolbar')
  const desktop = matchMedia($('link[href="/desktop.css"]').media)
  function placeToolbar() {
    if (!cards.isConnected) return
    if (desktop.matches) {
      $('#desktop-heading').append(toolbar)
      toolbar.prepend(apify)
    } else {
      $('#refresh').before(toolbar)
      topics.after(apify)
    }
  }
  desktop.addEventListener('change', placeToolbar)
  const refresh = button('news-refresh', 'Aggiorna', 'refresh', refreshNews, true)
  const stamp = node('span')
  refresh.append(stamp)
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
  let deferred, showDraft = true, sending = false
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

  function dialog(title, anchor) {
    $('#news-sheet-title').textContent = title
    content.replaceChildren()
    if (anchor?.isConnected && anchor.offsetWidth) showActionMenu(sheet, anchor)
    else if (!sheet.open) {
      sheet.classList.remove('contextual')
      sheet.showModal()
    }
    sheet.scrollTop = 0
  }

  function sources(story) {
    dialog('Fonti')
    content.append(node('h3', '', story.title))
    references(content, story)
  }

  function references(container, part) {
    const links = citations(part)
    if (!links.length) return
    const section = node('section', 'news-citations')
    if (container !== content) section.append(node('h3', '', 'Fonti'))
    if (part.check) section.append(node('p', 'news-check', part.check))
    for (const [i, source] of links.entries()) {
      const link = node('a', 'news-source')
      link.href = source.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      const text = node('span', '', source.title)
      text.prepend(node('strong', '', (source.youtube ? 'YouTube · ' : '') + source.publisher))
      if (source.summary) text.append(node('small', '', source.summary))
      link.append(node('span', 'ref-number', String(i + 1)), text, glyph('link'))
      section.append(link)
    }
    container.append(section)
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

  function tune(story, reading, anchor) {
    const topic = story.topic || story.title.slice(0, 80)
    dialog('Personalizza il feed', anchor)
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
    const count = citations(story).length
    const refs = count + (count === 1 ? ' fonte' : ' fonti')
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
      actions.append(button('icon-button news-more', 'Altre opzioni per ' + story.title, 'more', event => {
        dialog('Opzioni', event.currentTarget)
        content.append(node('h3', '', story.title), button('news-source', refs, 'link', () => sources(story)))
        if (canTune) content.append(button('news-source', 'Personalizza il feed', 'sliders', () => tune(story, reading)))
      }, true))
    } else {
      if (canTune) actions.append(button('icon-button news-options', 'Personalizza il feed', 'more', event => tune(story, reading, event.currentTarget), true))
    }
    return actions
  }

  function highlights(story) {
    const rows = node('div', 'news-digest')
    for (const { section, items } of clipGroups(story.clips)) {
      if (section && items.length > 1) rows.append(node('h3', '', section))
      for (const entry of items) {
        const article = node('section')
        article.append(node('h4', '', clipTitle(story, entry)), node('p', '', entry.label))
        if (entry.detail) article.append(node('p', '', entry.detail))
        references(article, clipReferences(story, entry))
        rows.append(article)
      }
    }
    return rows
  }

  function cardFor(story, style) {
    const card = node('article', 'news-card ' + style)
    card.onclick = event => {
      if (event.target.closest('button, a, .news-actions') || !window.getSelection()?.isCollapsed) return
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
    if (story.summary) body.append(node('p', '', story.summary))
    card.append(body)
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
    body.append(node('h2', '', story.clips ? collectionInfo(story).title : story.title), story.clips ? highlights(story) : node('p', 'news-lead', story.summary))
    if (story.change) {
      const change = node('div', 'news-change')
      change.append(node('strong', '', 'Cosa è cambiato'), node('p', '', story.change))
      body.append(change)
    }
    if (story.detail) body.append(node('p', '', story.detail))
    if (!story.clips) references(body, story)
    body.prepend(metadata(story))
    article.append(body)
    layout.append(actionsFor(story, true), article)
    list.replaceChildren(layout)
  }

  function editTag(tag, tags) {
    if (sheet.open) sheet.close()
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
    const queries = field('Ricerche sul web e su YouTube', tag?.queries, 250, 'Parole chiave separate da virgole', true)
    const scope = field('Cosa includere nella rassegna', tag?.scope, 320, 'Es. Nuovi robot e dimostrazioni pratiche', true)
    const mode = node('label', 'news-video-mode')
    const enabled = node('input')
    enabled.type = 'checkbox'
    enabled.checked = !!tag && videoFirst(tag)
    let manual = !!tag
    enabled.onchange = () => { manual = true }
    name.oninput = () => { if (!manual) enabled.checked = videoFirst({ name: name.value }) }
    const description = node('span', '', 'Video in primo piano')
    description.append(node('small', '', 'Mostra i video interi e, per film e giochi, i trailer. Se disattivato, YouTube compare solo tra le fonti.'))
    mode.append(enabled, description)
    editor.append(mode)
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
        scope: scope.value.trim(), theme: tag?.theme || '', videoFirst: enabled.checked })
    }
    editor.append(status, submit)
    if (tag && tags.length > 1) editor.append(remove)
    content.append(editor)
    name.focus()
  }

  function options(event) {
    const tags = newsTags(edition)
    const tag = tags.find(t => t.name === category)
    const story = tagFeed({ ...edition, draft: null }, tag).find(s => s.clips?.length && !s.listing && !s.provisional)
    dialog(tag?.name || 'News', event.currentTarget)
    if (!desktop.matches && category !== 'Salvate' && stamp.textContent.startsWith('Aggiornato')) {
      content.append(node('p', 'muted', stamp.textContent))
    }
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
      content.append(read, button('news-source', saved.has(storyId(story)) ? 'Rimuovi recap dalle salvate' : 'Salva recap', 'save', () => {
        toggleSaved(story)
        sheet.close()
        notify(saved.has(storyId(story)) ? 'Recap salvato' : 'Recap rimosso dalle salvate')
      }))
    }
    content.append(button('news-source', 'Impostazioni News', 'settings', () => {
      sheet.close()
      openAccount()
      preferences()
    }))
  }

  function showProgress() {
    const warning = newsStatus(edition, category)
    info.textContent = warning === 'Analisi parziale delle trascrizioni.' ? 'Alcuni video non sono stati analizzati.' : warning
    refresh.disabled = !!edition.updating || sending
    refresh.classList.toggle('busy', refresh.disabled)
    const add = filters.querySelector('.news-add-tag')
    if (add) add.disabled = !!edition.updating || sending
    const countApify = edition.apifyRequests
    const requests = countApify === 1 ? '1 richiesta' : countApify + ' richieste'
    const when = (edition.updating ? 'in questo aggiornamento' : 'nell’ultimo aggiornamento') +
      (edition.apifyTag ? ' · ' + edition.apifyTag : '')
    const notice = countApify && category !== 'Salvate' && (!category || !edition.apifyTag || edition.apifyTag === category) ? 'Apify · ' + requests + ' ' + when : ''
    if (apify.title !== notice) {
      apify.title = notice
      apify.setAttribute('aria-label', notice)
      apify.textContent = notice ? 'Apify · ' + requests + (!category && edition.apifyTag ? ' · ' + edition.apifyTag : '') : ''
    }
    const jobs = edition.active || []
    const job = jobs.find(j => j.tag === category) || jobs[0]
    const active = edition.updating && (job?.tag || edition.activeTag)
    for (const tab of filters.children) tab.classList.toggle('is-updating', jobs.some(j => j.tag === tab.textContent) || tab.textContent === active)
    activity.hidden = !active || category === 'Salvate'
    if (activity.hidden) return
    const { stage, done, total, extracting } = job?.progress || edition.progress || {}
    const labels = {
      search: 'Cerco articoli e video', captions: extracting ? 'Confronto articoli e video' : 'Analizzo le fonti', sources: 'Cerco le fonti',
      extract: 'Seleziono le notizie', compare: 'Confronto le notizie', sections: 'Raggruppo le notizie', review: 'Controlli finali'
    }
    const label = active + (jobs.length > 1 ? ' (+1)' : '') + ' · ' + (labels[stage] || 'Aggiornamento in corso')
    const count = total ? done + ' / ' + total : ''
    if (phase.textContent !== label) phase.textContent = label
    if (counter.textContent !== count) counter.textContent = count
    const steps = Object.keys(labels)
    const step = Math.max(0, steps.indexOf(stage))
    fill.style.width = 100 * (step + (total ? done / total : .5)) / steps.length + '%'
  }

  function refreshNews() {
    if (!edition || sending || edition.updating || category === 'Salvate') return
    if (category || !edition.settings.tags) return load(true)
    dialog('Cosa vuoi aggiornare?', refresh)
    content.append(button('news-source', 'Aggiorna tutti gli argomenti', 'refresh', () => {
      sheet.close()
      load(true)
    }))
    for (const tag of newsTags(edition)) content.append(button('news-source', tag.name, 'refresh', () => {
      sheet.close()
      switchTo(tag.name)
      load(true)
    }))
  }

  function switchTo(tab) {
    if (category === tab) return
    showDraft = true
    category = tab
    renderCards()
    const active = filters.querySelector('[aria-pressed=true]')
    active?.focus({ preventScroll: true })
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function renderCards() {
    deferred = false
    for (const menu of menus) menu.hidden = false
    const tags = newsTags(edition)
    const savedView = category === 'Salvate'
    const tag = tags.find(t => t.name === category)
    if (!savedView && !tag) category = undefined
    const tabs = [{}, ...tags].map(t => {
      const b = button('news-tab', t.name || 'Per te', t.name ? null : 'sparkle', () => switchTo(t.name))
      b.setAttribute('aria-pressed', String(category === t.name))
      return b
    })
    const add = button('news-add-tag', 'Aggiungi tag', 'plus', () => editTag(null, tags), true)
    filters.replaceChildren(...tabs, add)
    checkTopics()
    const entries = [], regular = []
    const drafts = edition.active?.map(j => j.draft).filter(Boolean) || (edition.draft ? [edition.draft] : [])
    const draft = drafts.find(d => !category || d.tag === category)
    if (!draft) showDraft = true
    const current = tagFeed({ ...edition, draft: null }, tag)
    if (!savedView) for (const topic of tag ? [tag] : tags) {
      const stories = tag ? current : tagFeed({ ...edition, draft: null }, topic)
      const pending = drafts.find(d => d.tag === topic.name)
      for (const story of pending && (showDraft || !stories.length) ? [pending] : stories) {
        if (story.clips?.length || edition.sections?.labels?.[storyId(story)]) entries.push(...deskItems(story, topic))
        else regular.push(story)
      }
    }
    const updated = tag ? current[0]?.fetched : edition.updated
    const today = updated >= new Date().setHours(0, 0, 0, 0)
    stamp.textContent = updated ? (today ? 'Aggiornato alle ' : 'Aggiornato il ') + new Date(updated).toLocaleString('it-IT', {
      ...(!today && { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit'
    }) : 'Aggiorna'
    refresh.setAttribute('aria-label', refresh.title = 'Aggiorna ' + (category || 'News'))
    const savedButton = button('news-saved', 'Salvate', 'save', () => switchTo(savedView ? undefined : 'Salvate'), true)
    savedButton.append(node('span', '', 'Salvate'))
    savedButton.setAttribute('aria-pressed', String(savedView))
    toolbar.replaceChildren()
    if (!savedView) toolbar.append(refresh)
    activity.querySelector('button')?.remove()
    if (draft && (current.length || !category)) activity.append(button('news-refresh', showDraft ? 'Recap precedente' : 'Anteprima', null, () => {
      showDraft = !showDraft
      renderCards()
    }))
    toolbar.append(savedButton)
    placeToolbar()
    cards.setAttribute('aria-label', category || 'Per te')
    showProgress()
    const counts = savedView && new Map(edition.articles.flatMap(story => story.videos.map(v => [v.id, v.views])))
    const old = savedView ? [...saved.values()].reverse().map(story => {
      const row = node('div', 'news-legacy')
      const archived = { ...story, id: storyId(story), videos: archivedVideos(story.videos, counts) }
      row.append(button('news-title', story.title, null, () => openStory(archived)), actionsFor(archived))
      return row
    }) : []
    cards.replaceChildren()
    if (savedView || entries.length || !regular.length) {
      cards.append(desk.root)
      desk.render(entries, category, old, counts, tags, edition.sections?.labels)
    } else desk.stop()
    if (regular.length) cards.append(headlines(regular))
  }

  function accept(data) {
    const drafts = value => JSON.stringify(value.active?.map(j => [j.tag, j.draft?.id, j.draft?.clips.length]))
    const changed = !edition || edition.sections?.version !== data.sections?.version ||
      edition.updating !== data.updating || edition.updated !== data.updated || edition.articles.length !== data.articles.length ||
      drafts(edition) !== drafts(data) || edition.activeTag !== data.activeTag || edition.draft?.fetched !== data.draft?.fetched ||
      edition.draft?.clips?.length !== data.draft?.clips?.length ||
      edition.error !== data.error || edition.warning !== data.warning ||
      JSON.stringify([edition.settings, edition.rules]) !== JSON.stringify([data.settings, data.rules])
    for (const story of data.articles) story.fetched ||= data.updated
    edition = data
    showProgress()
    if (changed) {
      let dirty = false
      for (const story of data.articles) {
        const id = storyId(story)
        if (saved.has(id) && !story.original) { saved.set(id, story); dirty = true }
      }
      if (dirty) try { localStorage.setItem(storage, JSON.stringify([...saved.values()])) } catch {}
      if (cards.isConnected) {
        if (desk.busy()) deferred = true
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
      const revision = edition?.updating && edition.revision ? '?revision=' + encodeURIComponent(edition.revision) : ''
      const data = await api(update ? '/news/refresh' : '/news' + revision, { method: update ? 'POST' : 'GET', signal,
        body: update && activeTag ? { tag: activeTag.name } : undefined })
      if (signal.aborted) return
      sending = false
      if (data.progressOnly) {
        edition.apifyRequests = data.apifyRequests
        edition.apifyTag = data.apifyTag
        for (const job of edition.active) job.progress = data.active.find(j => j.tag === job.tag)?.progress
        showProgress()
      } else {
        if (!data.settings.tags && !data.updated && !data.articles.length && !data.error && !data.updating && !update) return load(true)
        accept(data)
      }
      poll = setTimeout(() => load(), data.updating || data.organizing ? 1000 : 60000)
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
    list.replaceChildren(topics, activity, apify, info, cards)
    placeToolbar()
    if (edition) renderCards()
    else info.textContent = 'Carico…'
    return load()
  }
  function leave() {
    sending = false
    for (const menu of menus) menu.hidden = true
    request?.abort()
    desk.stop()
    toolbar.remove()
    clearTimeout(poll)
  }
  function scheduleMode() {
    const value = mode.querySelector(':checked').value
    $('#news-interval').hidden = hours.disabled = value !== 'interval'
    hours.required = !hours.disabled
    $('#news-daily').hidden = value !== 'daily'
    for (const input of times.querySelectorAll('input')) input.disabled = value !== 'daily'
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
  mode.onchange = scheduleMode
  $('#news-add').onclick = () => {
    const used = [...times.querySelectorAll('input')].map(i => i.value)
    const next = Array.from({ length: 24 }, (_, i) => timecode((i + 12) % 24 * 60)).find(t => !used.includes(t))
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
  const preferencesButton = $('#news-preferences')
  let preferencesRequest = 0
  function closeSettings() {
    preferencesRequest++
    settings.hidden = true
    preferencesButton.setAttribute('aria-expanded', 'false')
    preferencesButton.removeAttribute('aria-busy')
  }
  async function preferences() {
    if (!settings.hidden || preferencesButton.hasAttribute('aria-busy')) return closeSettings()
    const request = ++preferencesRequest
    preferencesButton.setAttribute('aria-busy', 'true')
    try {
      const { settings: s, rules } = await api('/news')
      if (request !== preferencesRequest) return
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
      for (const group of [mode, engine]) {
        const value = s[group.id.slice(5)]
        const choices = [...group.querySelectorAll('input')]
        const selected = choices.find(radio => radio.value === value) || choices[0]
        selected.checked = true
      }
      hours.value = s.hours || 1
      times.replaceChildren()
      s.times.forEach(addTime)
      scheduleMode()
      settings.hidden = false
      preferencesButton.setAttribute('aria-expanded', 'true')
      preferencesButton.scrollIntoView({ block: 'start' })
    } catch (error) { notify(error.message) }
    finally { if (request === preferencesRequest) preferencesButton.removeAttribute('aria-busy') }
  }
  preferencesButton.onclick = preferences
  $('#news-cancel').onclick = () => {
    closeSettings()
    preferencesButton.focus()
  }
  form.onsubmit = async event => {
    event.preventDefault()
    const body = { interests: $('#news-interests').value, exclude: $('#news-exclude').value, location: $('#news-location').value,
      international: $('#news-world').checked, mode: mode.querySelector(':checked').value,
      engine: engine.querySelector(':checked').value, hours: hours.disabled ? initialSettings.hours : Number(hours.value),
      times: $('#news-daily').hidden ? initialSettings.times : [...times.querySelectorAll('input')].map(i => i.value) }
    try {
      const changed = ['interests', 'exclude', 'location', 'international'].some(key => initialSettings[key] !== body[key])
      const data = await api('/news/settings', { method: 'POST', body })
      accept(data)
      closeSettings()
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
      if (!settings.hidden) note.textContent = error.message
      else notify(error.message)
    }
  }
  return { enter, leave, closeSettings, refresh: refreshNews }
}
