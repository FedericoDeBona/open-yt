// This dialog never hands a private ID to the normal player, queue, navigation,
// media session, watch positions, account controls or cross-device handoff.
export function setupIncognito({ api, node, icon, durationText, pausePlayback, codecs, nativeHls }) {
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

  let playback
  const message = now.querySelector('.status')
  function tell(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }

  function release(token) {
    api('/incognito/play/' + token, { method: 'DELETE', keepalive: true }).catch(() => {})
  }

  function stop() {
    const previous = playback
    playback = null
    previous?.controller.abort()
    for (const media of area.querySelectorAll('audio,video')) {
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
    area.replaceChildren()
    if (previous?.token) release(previous.token)
    now.hidden = true
    now.querySelector('h3').textContent = ''
    tell('')
  }

  async function play(item) {
    if (!dialog.open || !/^[\w-]{11}$/.test(item.id)) return
    stop()
    now.hidden = false
    now.querySelector('h3').textContent = item.title
    dialog.scrollTop = 0
    const current = playback = { controller: new AbortController() }
    const { signal } = current.controller
    tell('Apertura del video…')
    const height = navigator.connection?.saveData ? 480 : innerWidth < 800 ? 720 : 1080
    try {
      const data = await api('/incognito/play', {
        method: 'POST', signal, body: { id: item.id, height, codecs: nativeHls ? {} : codecs }
      })
      if (signal.aborted || !dialog.open) return release(data.token)
      current.token = data.token
      if (data.title) now.querySelector('h3').textContent = data.title
      const base = '/api/incognito/play/' + data.token + '/'
      const video = node('video')
      video.playsInline = true
      video.disablePictureInPicture = true
      video.disableRemotePlayback = true
      area.append(video)
      const separate = data.split && !nativeHls
      const media = separate ? node('audio') : video
      media.controls = true
      media.setAttribute('controlslist', 'nodownload noremoteplayback')
      function failed() {
        if (signal.aborted) return
        media.pause()
        video.pause()
        tell('Riproduzione non disponibile. Riapri il video per riprovare.', true)
      }
      media.addEventListener('error', failed, { signal })
      media.addEventListener('ended', advance, { signal })
      media.addEventListener('playing', () => tell(''), { signal })
      media.addEventListener('waiting', () => tell('Caricamento…'), { signal })
      if (separate) {
        video.muted = true
        video.defaultMuted = true
        const controls = node('div', 'private-line')
        controls.append(media)
        if (area.requestFullscreen) {
          controls.append(icon('fullscreen', 'Schermo intero', () => {
            const action = document.fullscreenElement ? document.exitFullscreen() : area.requestFullscreen()
            action.catch(() => {})
          }))
        }
        area.append(controls)
        // Audio drives both clocks just as in the main player. Neither element
        // participates in that player's position updates or media session.
        const align = () => {
          if (video.readyState && Math.abs(video.currentTime - media.currentTime) > .25) video.currentTime = media.currentTime
        }
        const resume = () => {
          if (signal.aborted || media.paused) return
          align()
          video.play().catch(error => { if (error.name !== 'AbortError') failed() })
        }
        video.addEventListener('error', failed, { signal })
        video.addEventListener('click', () => media.paused ? media.play().catch(failed) : media.pause(), { signal })
        for (const event of ['pause', 'waiting', 'seeking']) media.addEventListener(event, () => video.pause(), { signal })
        media.addEventListener('playing', resume, { signal })
        media.addEventListener('timeupdate', align, { signal })
        media.addEventListener('seeked', () => { align(); resume() }, { signal })
        media.addEventListener('ratechange', () => { video.playbackRate = media.playbackRate }, { signal })
        video.src = base + 'visual'
        media.src = base + 'audio'
      } else {
        video.src = base + (data.split ? 'master.m3u8' : 'video')
      }
      await media.play()
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError') return
      if (error.name === 'NotAllowedError') tell('Tocca Play per avviare il video.')
      else tell(error.status ? error.message : 'Impossibile avviare il video. Riprova.', true)
    }
  }

  function advance() {
    if (!pending.length || !dialog.open) return
    play(pending.shift())
    renderQueue()
  }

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
