import { showActionMenu } from './action-menu.js'
import { glyph } from './icons.js'

import { citations, newsStatus } from './news-model.js'
import { promptLimit, siteLimit, topicName, topicTheme } from './news-topic.js'
import { videoFirst } from './news-quality.js'
import { newsDesk } from './news-desk.js'
export * from './news-model.js'

const $ = selector => document.querySelector(selector)
const feedbackLabels = { more: 'Più notizie come questa', less: 'Meno notizie come questa', follow: 'Segui argomento', hide: 'Nascondi argomento' }

export function createNewsView({ api, node, notify, list, play, openAccount }) {
  const desk = newsDesk({ api, node, button, notify, play, references, resumeFeed })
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
    const menu = button('icon-button news-menu', 'Impostazioni News', 'settings', () => {
      openAccount()
      preferences()
    }, true)
    if (selector === '#refresh') menu.classList.add('glass')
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
  const loading = node('strong', 'news-loading', 'Caricamento')
  const phase = node('span')
  const counter = node('span', 'news-counter')
  const track = node('div', 'news-track')
  const fill = node('div')
  track.append(fill)
  activity.setAttribute('role', 'status')
  activity.setAttribute('aria-atomic', 'true')
  activity.append(loading, phase, counter, track)
  let edition, poll, request, category
  let deferred, sending = false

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

  function references(container, part) {
    const links = citations(part)
    if (!links.length) return
    const section = node('details', 'news-citations')
    const toggle = node('summary', '', 'Fonti')
    toggle.append(glyph('down'))
    section.append(toggle)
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
    const subject = part.clip.model?.split(' · ')[0] || part.title
    const reddit = node('a', 'news-discussion', 'Cerca discussioni su Reddit')
    reddit.href = 'https://www.reddit.com/search/?' + new URLSearchParams({ q: subject, sort: 'new', t: 'week' })
    reddit.target = '_blank'
    reddit.rel = 'noopener noreferrer'
    reddit.append(glyph('link'))
    container.append(reddit)
  }

  function editTag(tag, tags) {
    if (sheet.open) sheet.close()
    dialog(tag ? 'Modifica tag' : 'Nuovo tag')
    const editor = node('form', 'news-tag-form')
    const label = node('label', '', 'Cosa vuoi seguire?')
    const prompt = node('textarea')
    prompt.placeholder = 'AI news, nuovi modelli rilasciati, nuove repo SOTA'
    prompt.rows = 3
    prompt.required = true
    prompt.maxLength = promptLimit
    prompt.value = tag?.prompt || tag?.name || ''
    const hint = node('small', 'muted', 'Puoi indicare priorità ed esclusioni.')
    const count = node('small', 'muted')
    label.append(prompt, hint, count)
    const advanced = node('details')
    const name = node('input')
    name.maxLength = 40
    name.value = tag?.name || ''
    const nameLabel = node('label', '', 'Nome breve della scheda')
    nameLabel.append(name)
    advanced.append(node('summary', '', 'Personalizza il nome'), nameLabel)
    const sites = node('section', 'news-sites')
    const rows = node('div', 'news-site-rows')
    const add = button('news-site-add', 'Aggiungi sito', 'plus', () => addSite('').focus())
    const header = node('div', 'news-sites-head')
    header.append(node('strong', '', 'Siti da controllare'), add)
    sites.append(header, node('small', 'muted', 'A ogni aggiornamento cerco anche nei siti e nei feed RSS indicati qui.'), rows)
    function addSite(value) {
      const row = node('div', 'news-site')
      const input = node('input')
      input.inputMode = 'url'
      input.autocapitalize = 'none'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.maxLength = 400
      input.placeholder = 'www.studionord.news'
      input.setAttribute('aria-label', 'Sito o feed RSS')
      input.value = value
      row.append(input, button('news-site-remove', 'Rimuovi sito', 'close', () => {
        row.remove()
        add.hidden = false
        add.focus()
      }, true))
      rows.append(row)
      add.hidden = rows.childElementCount >= siteLimit
      return input
    }
    for (const site of tag?.sites || []) addSite(site)
    editor.append(label, sites, advanced)
    const mode = node('label', 'news-video-mode')
    const enabled = node('input')
    enabled.type = 'checkbox'
    enabled.checked = !!tag && videoFirst(tag)
    let manual = !!tag
    enabled.onchange = () => { manual = true }
    function sync() {
      name.placeholder = topicName(prompt.value) || 'Automatico'
      count.textContent = prompt.value.length + ' / ' + promptLimit
      if (!manual) enabled.checked = videoFirst({ name: name.value || name.placeholder, theme: topicTheme(prompt.value) })
    }
    prompt.oninput = name.oninput = sync
    sync()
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
        const saved = data.tags.find(t => t.name === next?.name)
        if (saved && (!tag || tag.prompt !== saved.prompt || tag.name !== saved.name ||
            JSON.stringify(tag.sites) !== JSON.stringify(saved.sites))) load(true)
      } catch (error) {
        status.textContent = error.message
      } finally { submit.disabled = false }
    }
    editor.onsubmit = event => {
      event.preventDefault()
      const text = prompt.value.trim()
      if (!text) return prompt.focus()
      const title = name.value.trim() || topicName(text)
      if (tags.some(t => t !== tag && t.name.toLowerCase() === title.toLowerCase())) {
        advanced.open = true
        status.textContent = 'Scegli un nome diverso per questa scheda.'
        return name.focus()
      }
      const sites = [...rows.querySelectorAll('input')].map(input => input.value.trim()).filter(Boolean)
      save({ name: title, prompt: text, sites, theme: tag?.theme || topicTheme(text), videoFirst: enabled.checked })
    }
    editor.append(status, submit)
    if (tag && tags.length > 1) editor.append(remove)
    content.append(editor)
    prompt.focus()
  }

  function showProgress() {
    const warning = newsStatus(edition, category)
    info.textContent = warning === 'Analisi parziale delle trascrizioni.' ? 'Alcuni video non sono stati analizzati.' : warning
    refresh.disabled = !!edition.updating || edition.organizing || sending
    refresh.classList.toggle('busy', refresh.disabled)
    for (const action of filters.querySelectorAll('.news-add-tag, .news-edit-tag')) action.disabled = refresh.disabled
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
    const job = category ? jobs.find(j => j.tag === category) : jobs[0]
    const waiting = edition.waiting || jobs.map(j => j.tag)
    const active = edition.organizing || edition.updating && (!category || waiting.includes(category) || !edition.settings.tags)
    for (const tab of filters.children) tab.classList.toggle('is-updating', waiting.includes(tab.textContent))
    activity.hidden = !active || category === 'Salvate'
    if (activity.hidden) return
    const { stage, done, total, extracting } = job?.progress || {}
    const labels = {
      plan: 'Preparo le ricerche', search: 'Cerco articoli e video', reddit: 'Cerco discussioni su Reddit', explore: 'Approfondisco gli eventi', captions: extracting ? 'Confronto articoli e video' : 'Analizzo le fonti', sources: 'Cerco le fonti',
      extract: 'Seleziono le notizie', compare: 'Confronto le notizie', audit: 'Verifico le notizie mancanti', recover: 'Recupero le fonti mancanti', sections: 'Raggruppo le notizie', details: 'Scrivo gli approfondimenti', review: 'Verifico le esclusioni', reviewRetry: 'Riprovo le verifiche mancanti', categorize: 'Organizzo le sezioni'
    }
    const topics = category || jobs.map(j => j.tag).join(', ')
    const label = edition.organizing ? labels.categorize : category ? (job ? labels[stage] || 'Avvio ricerca' : 'In coda')
      : topics || 'Aggiorno la rassegna'
    const overview = !category && waiting.length > 1
    const count = overview ? (edition.tags.length - waiting.length) + ' / ' + edition.tags.length + ' argomenti' : total ? done + ' / ' + total : ''
    if (phase.textContent !== label) phase.textContent = label
    if (counter.textContent !== count) counter.textContent = count
    const steps = Object.keys(labels)
    const step = Math.max(0, steps.indexOf(stage))
    const fraction = (step + (total ? done / total : .5)) / steps.length
    fill.style.width = 100 * (overview ? 1 - (waiting.length - fraction) / edition.tags.length : job ? fraction : 0) + '%'
  }

  function refreshNews() {
    if (!edition || sending || edition.updating || edition.organizing || category === 'Salvate') return
    if (category || !edition.settings.tags) return load(true)
    dialog('Cosa vuoi aggiornare?', refresh)
    content.append(button('news-source', 'Aggiorna tutti gli argomenti', 'refresh', () => {
      sheet.close()
      load(true)
    }))
    for (const tag of edition.tags) content.append(button('news-source', tag.name, 'refresh', () => {
      sheet.close()
      switchTo(tag.name)
      load(true)
    }))
  }

  function switchTo(tab) {
    if (category === tab) return
    category = tab
    renderCards()
    const active = filters.querySelector('[aria-pressed=true]')
    active?.focus({ preventScroll: true })
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function renderCards() {
    deferred = false
    for (const menu of menus) menu.hidden = false
    const tags = edition.tags
    const savedView = category === 'Salvate'
    const tag = tags.find(t => t.name === category)
    if (!savedView && !tag) category = undefined
    const tabs = [{}, ...tags].map(t => {
      const b = button('news-tab', t.name || 'Per te', t.name ? null : 'sparkle', () => switchTo(t.name))
      b.setAttribute('aria-pressed', String(category === t.name))
      return b
    })
    if (tag) tabs.push(button('news-edit-tag', 'Modifica tag', 'pencil', () => editTag(tag, tags), true))
    const add = button('news-add-tag', 'Aggiungi tag', 'plus', () => editTag(null, tags), true)
    filters.replaceChildren(...tabs, add)
    checkTopics()
    const entries = tag ? edition.articles.filter(item => item.tag === category) : edition.articles
    const updated = tag ? entries[0]?.fetched : edition.updated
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
    toolbar.append(savedButton)
    placeToolbar()
    cards.setAttribute('aria-label', category || 'Per te')
    showProgress()
    const counts = savedView && new Map(edition.articles.flatMap(item =>
      item.parts.flatMap(part => part.videos.map(v => [v.id, v.views]))))
    const loadingOnly = !activity.hidden && (!entries.length || !!category)
    activity.classList.toggle('loading-only', loadingOnly)
    apify.hidden = loadingOnly
    if (loadingOnly) {
      desk.stop()
      cards.replaceChildren()
      stamp.textContent = ''
      return
    }
    cards.replaceChildren(desk.root)
    const sections = edition.sections
    desk.render(entries, category, counts, tags, category || edition.updating ? sections?.panels :
      { ...sections?.panels, ...sections?.labels })
  }

  function accept(data) {
    // A different tag finishing should not rebuild the open tab or its covers.
    const unchangedTab = category && category !== 'Salvate' && edition?.updating && cards.childElementCount &&
      !edition.waiting?.includes(category) && !data.waiting?.includes(category) && edition.since === data.since
    const changed = !edition || !cards.childElementCount || edition.revision !== data.revision || edition.updating !== data.updating || edition.organizing !== data.organizing ||
      edition.error !== data.error || edition.warning !== data.warning
    edition = data
    showProgress()
    if (changed && !unchangedTab && cards.isConnected) {
      if (desk.busy()) deferred = true
      else renderCards()
    }
  }

  async function load(update = false, initial = false) {
    const busy = edition?.updating || edition?.organizing
    if (update && (busy || sending || category === 'Salvate')) return
    sending = update
    refresh.disabled = update || !!busy
    clearTimeout(poll)
    request?.abort()
    request = new AbortController()
    const { signal } = request
    if (update) {
      cards.replaceChildren()
      info.textContent = 'Caricamento…'
    }
    try {
      const activeTag = edition?.settings.tags?.find(t => t.name === category)
      const revision = !initial && edition?.updating && edition.revision ? '?revision=' + encodeURIComponent(edition.revision) : ''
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
      refresh.disabled = !!busy
      if (update && edition) renderCards()
      info.textContent = error.message
      poll = setTimeout(() => load(), busy ? 4000 : 60000)
    }
  }

  function enter() {
    activity.hidden = true
    list.replaceChildren(topics, activity, apify, info, cards)
    placeToolbar()
    cards.replaceChildren()
    info.textContent = 'Caricamento…'
    apify.textContent = apify.title = ''
    return load(false, true)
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
