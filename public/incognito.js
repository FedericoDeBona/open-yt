const playerOrigin = 'https://www.youtube-nocookie.com'

// This dialog never hands a private ID to the normal player, queue, navigation,
// media session, watch positions, account controls or cross-device handoff.
export function setupIncognito({ api, node, icon, durationText, pausePlayback }) {
  const dialog = document.querySelector('#incognito')
  const get = selector => dialog.querySelector(selector)
  const form = get('form')
  const input = get('input')
  const status = get('#private-search .status')
  const results = get('#private-results')
  const more = get('#private-more')
  const now = get('#private-now')
  const area = get('#private-frame')
  const queue = get('#private-queue')
  const next = get('#private-next')
  const tracks = get('.private-tracks')
  const filters = ['date', 'duration'].map(key => {
    const select = document.querySelector('#search-' + key).cloneNode(true)
    select.removeAttribute('id')
    get('#private-filters').append(select)
    select.onchange = () => { if (input.value.trim()) search() }
    return select
  })
  let request, cursor, query
  const pending = []
  const thumbnails = new Set()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !results.contains(target)) continue
      observer.unobserve(target)
      loadImage(target)
    }
  }, { root: dialog, rootMargin: '200px' })

  async function loadImage(image) {
    try {
      const response = await fetch('/api/incognito/thumbnail', {
        method: 'POST', signal: request.signal, cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: image.dataset.id })
      })
      if (!response.ok) return
      const blob = await response.blob()
      if (!results.contains(image) || !dialog.open) return
      image.src = URL.createObjectURL(blob)
      thumbnails.add(image.src)
    } catch { /* The title stays usable without a preview. */ }
  }

  function clearSearch() {
    request?.abort()
    request = null
    cursor = query = undefined
    observer.disconnect()
    for (const url of thumbnails) URL.revokeObjectURL(url)
    thumbnails.clear()
    results.replaceChildren()
    more.hidden = true
    status.textContent = ''
  }

  function stop() {
    area.replaceChildren()
    now.hidden = true
    now.querySelector('h3').textContent = ''
    now.querySelector('.status').textContent = ''
  }

  function play(item) {
    if (!dialog.open || !/^[\w-]{11}$/.test(item.id)) return
    stop()
    now.hidden = false
    now.querySelector('h3').textContent = item.title
    const frame = document.createElement('iframe')
    frame.title = 'YouTube in modalità privacy avanzata'
    frame.setAttribute('credentialless', '')
    frame.sandbox = 'allow-scripts allow-same-origin allow-presentation'
    frame.allow = 'autoplay; encrypted-media; fullscreen'
    frame.referrerPolicy = 'origin'
    const params = new URLSearchParams({ autoplay: '1', playsinline: '1', enablejsapi: '1', origin: location.origin })
    frame.src = playerOrigin + '/embed/' + item.id + '?' + params
    frame.onload = () => {
      if (!area.contains(frame)) return
      frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), playerOrigin)
    }
    area.append(frame)
    dialog.scrollTop = 0
  }

  function advance() {
    if (!pending.length) return
    play(pending.shift())
    renderQueue()
  }

  window.addEventListener('message', event => {
    const frame = area.firstElementChild
    if (!dialog.open || !frame || event.origin !== playerOrigin || event.source !== frame.contentWindow) return
    let data
    try { data = JSON.parse(event.data) } catch { return }
    if (data?.event === 'onReady') {
      for (const name of ['onStateChange', 'onError']) {
        frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'addEventListener', args: [name] }), playerOrigin)
      }
    }
    if (data?.event === 'onStateChange' && data.info === 0) advance()
    if (data?.event === 'onError') {
      now.querySelector('.status').textContent = 'Video non disponibile in incognito. Il tuo account non verrà usato per riprovare.'
    }
  })

  function renderQueue() {
    queue.hidden = next.hidden = !pending.length
    tracks.replaceChildren()
    pending.forEach((item, index) => {
      const row = node('div', 'private-line')
      const start = node('button', 'private-track', item.title)
      const remove = () => {
        pending.splice(index, 1)
        renderQueue()
      }
      start.onclick = () => { remove(); play(item) }
      row.append(start, icon('close', 'Rimuovi dalla coda ' + item.title, remove))
      tracks.append(row)
    })
  }

  function card(item) {
    const row = node('div', 'private-card')
    const open = node('button', 'private-play')
    const image = node('img')
    image.alt = ''
    image.dataset.id = item.id
    const info = node('span')
    info.append(node('strong', '', item.title), node('span', 'muted', [item.author, durationText(item.duration)].filter(Boolean).join(' · ')))
    open.append(image, info)
    open.setAttribute('aria-label', 'Riproduci ' + item.title)
    open.onclick = () => play(item)
    const add = icon('add', 'Aggiungi alla coda ' + item.title, () => {
      pending.push(item)
      renderQueue()
      status.textContent = 'Aggiunto alla coda temporanea · ' + pending.length
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        add.animate?.([{ scale: 1 }, { scale: 1.2 }, { scale: 1 }], 200)
      }
    })
    row.append(open, add)
    observer.observe(image)
    return row
  }

  async function search(append = false) {
    if (!append) {
      clearSearch()
      query = input.value.trim()
      if (!query) return
      request = new AbortController()
      get('#private-welcome').hidden = true
    }
    const { signal } = request
    const [date, duration] = filters.map(select => select.value)
    status.textContent = 'Ricerca in corso…'
    more.hidden = true
    try {
      const page = await api('/incognito/search', {
        method: 'POST', body: { query, cursor, date, duration }, signal, cache: 'no-store'
      })
      if (signal.aborted || !dialog.open) return
      results.append(...page.items.map(card))
      cursor = page.next
      status.textContent = results.childElementCount ? '' : 'Nessun video trovato.'
    } catch (error) {
      if (signal.aborted || !dialog.open) return
      status.textContent = error.message
    }
    more.hidden = !cursor
  }

  form.onsubmit = event => {
    event.preventDefault()
    input.blur()
    search()
  }
  more.onclick = () => search(true)
  next.onclick = advance
  get('#private-stop').onclick = stop
  function emptyQueue() {
    pending.length = 0
    renderQueue()
  }
  queue.querySelector('button').onclick = emptyQueue
  function reset() {
    stop()
    clearSearch()
    emptyQueue()
    form.reset()
    input.value = ''
    for (const select of filters) select.selectedIndex = 0
    get('#private-welcome').hidden = false
    dialog.scrollTop = 0
  }
  document.querySelector('#incognito-open').onclick = () => {
    pausePlayback()
    dialog.showModal()
    input.focus({ preventScroll: true })
  }
  function exit() {
    if (!dialog.open) return
    dialog.close()
    reset()
  }
  get('#incognito-exit').onclick = exit
  dialog.oncancel = event => { event.preventDefault(); exit() }
  dialog.onclose = () => { if (!dialog.open) reset() }
  window.addEventListener('pagehide', exit)
}
