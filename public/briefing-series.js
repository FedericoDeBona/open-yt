const normalize = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim()

export function seriesPicker({ node, button, avatar, api, save }) {
  const panel = node('dialog', 'brief-panel')
  panel.id = 'news-series'
  panel.setAttribute('aria-labelledby', 'news-series-title')
  const heading = node('div', 'dialog-heading')
  const title = node('h2')
  title.id = 'news-series-title'
  const close = button('Chiudi', () => panel.close(), 'close', 'icon-button', true)
  heading.append(title, close)
  const hint = node('p', 'muted')
  const search = node('input')
  search.type = 'search'
  search.placeholder = 'Filtra per titolo'
  search.setAttribute('aria-label', search.placeholder)
  const filters = node('div', 'series-filters')
  const items = node('div', 'series-items')
  const message = node('p', 'brief-status')
  message.setAttribute('role', 'status')
  const actions = node('div', 'series-actions')
  const total = node('span', 'muted')
  total.setAttribute('role', 'status')
  const submit = button('Salva', apply, null, 'button accent')
  actions.append(total, submit)
  panel.append(heading, hint, search, filters, message, items, actions)
  document.body.append(panel)

  let owner, selected, original, catalog, mode, loading, saving, whole
  const types = [['all', 'Tutte'], ['shorts', 'Shorts'], ['podcast', 'Podcast'], ['playlist', 'Playlist'], ['selected', 'Scelte']]
  for (const [key, name] of types) {
    const tab = button(name, () => {
      mode = key
      if (mode === 'selected') search.value = ''
      render()
    })
    tab.dataset.key = key
    filters.append(tab)
  }
  search.oninput = render
  panel.oncancel = event => { if (saving) event.preventDefault() }
  panel.onclose = () => {
    owner = catalog = null
    items.replaceChildren()
  }

  function count() {
    const n = selected.size
    total.textContent = n === 1 ? '1 selezionata' : n + ' selezionate'
    submit.disabled = saving || loading || !n ||
      (!whole && original.size === n && [...original].every(id => selected.has(id)))
  }

  function render() {
    if (loading) return
    const query = normalize(search.value)
    for (const tab of filters.children) tab.setAttribute('aria-pressed', String(mode === tab.dataset.key))
    let shown = 0
    for (const { id, title, type, row } of catalog) {
      const match = mode === 'all' || (mode === 'selected' ? selected.has(id) : type === mode)
      row.hidden = !match || !title.includes(query)
      if (!row.hidden) shown++
    }
    message.textContent = shown ? '' : mode === 'shorts' && !query ? 'Nessuna raccolta Shorts pubblica per questo canale.'
      : catalog.length ? 'Nessuna serie corrispondente.' : 'Nessuna serie pubblica disponibile.'
    items.scrollTop = 0
    count()
  }

  function option(c) {
    const row = node('label', 'series-option')
    const checkbox = node('input')
    checkbox.type = 'checkbox'
    checkbox.checked = selected.has(c.id)
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(c.id)
      else selected.delete(c.id)
      count()
      if (mode === 'selected' && !checkbox.checked) {
        row.hidden = true
        if (!items.querySelector('label:not([hidden])')) render()
      }
    }
    const copy = node('span')
    const type = c.shorts ? 'shorts' : c.podcast ? 'podcast' : 'playlist'
    const kind = c.shorts ? 'Tutti gli Shorts del canale' : c.podcast ? 'Podcast' : 'Playlist'
    const details = c.itemCount == null ? kind : kind + ' · ' + c.itemCount.toLocaleString('it-IT') + ' video'
    copy.append(node('strong', '', c.name), node('small', '', details))
    row.append(checkbox, avatar(c, c.name), copy)
    return { id: c.id, title: normalize(c.name), type, row }
  }

  async function apply() {
    const channel = owner
    saving = true
    close.disabled = submit.disabled = true
    items.inert = filters.inert = search.disabled = true
    message.textContent = 'Controllo i video delle fonti scelte…'
    try {
      await save(channel, [...selected])
      panel.close()
    } catch (error) {
      message.textContent = error.message
    } finally {
      saving = false
      close.disabled = items.inert = filters.inert = search.disabled = false
      count()
    }
  }

  async function open(channel, sources, preselect) {
    owner = channel
    whole = sources.some(c => c.id === channel.id)
    original = new Set(sources.filter(c => c.channelId === channel.id).map(c => c.id))
    selected = new Set(original)
    if (preselect) selected.add(preselect.id)
    mode = 'all'
    loading = true
    title.textContent = channel.name
    hint.textContent = whole
      ? 'Nelle News, le serie che scegli sostituiranno il canale intero.'
      : 'Puoi seguire gli Shorts, le playlist e i podcast di questo canale.'
    submit.textContent = whole ? 'Segui solo queste' : 'Salva selezione'
    search.value = ''
    items.replaceChildren()
    message.textContent = 'Cerco Shorts, playlist e podcast…'
    search.disabled = filters.inert = true
    count()
    panel.showModal()
    try {
      const result = await api('/briefing/find?' + new URLSearchParams({ mode: 'catalog', q: channel.id }))
      if (owner !== channel) return
      const rows = new Map(result.channels.map(c => [c.id, c]))
      // A linked playlist may be public but missing from the publisher's tab.
      for (const c of [...sources, preselect]) {
        if (c?.channelId === channel.id && !rows.has(c.id)) rows.set(c.id, c)
      }
      catalog = [...rows.values()].sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id))).map(option)
      items.replaceChildren(...catalog.map(c => c.row))
      loading = false
      search.disabled = filters.inert = false
      render()
    } catch (error) {
      if (owner === channel) message.textContent = error.message
    }
  }

  return { open, close: () => panel.close() }
}
