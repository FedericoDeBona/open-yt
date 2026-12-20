// A separate document uses the same search, queue and player as the regular
// app, with no inherited playback state or account requests.
export const incognito = new URLSearchParams(location.search).has('incognito')

export function privateSource(media, mode, nativeHls, attempt, height) {
  const base = '/api/incognito/play/' + media.token + '/'
  if (!media.split) return base + 'video'
  const hls = nativeHls && (attempt === 0 || (mode === 'audio' && attempt === 3))
  const size = height === 'direct' ? media.qualities[0] : media.qualities.find(size => size <= height) || media.qualities.at(-1)
  const track = mode === 'audio' ? 'audio' : size ? 'visual-' + size : 'visual'
  return base + track + (hls ? '/index.m3u8' : '')
}

export function setupIncognito({ api, notify, pausePlayback, query }) {
  const toggle = document.querySelector('#incognito-open')
  toggle.onclick = () => {
    pausePlayback()
    if (incognito) stop()
    location.replace(incognito ? '/' : '/?incognito')
  }
  if (!incognito) return
  document.body.classList.add('incognito')
  toggle.setAttribute('aria-pressed', 'true')
  toggle.title = 'Esci da Incognito'
  toggle.setAttribute('aria-label', toggle.title)
  query.setAttribute('autocorrect', 'off')
  query.spellcheck = false
  query.autocapitalize = 'off'
  const dialog = document.querySelector('#private-consent')
  const images = new Map()
  let pending, active

  function thumbnail(image, id) {
    image.removeAttribute('src')
    if (!images.has(id)) {
      const request = fetch('/api/incognito/thumbnail', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      }).then(response => response.ok ? response.blob() : null)
        .then(blob => blob && URL.createObjectURL(blob)).catch(() => null)
      images.set(id, request)
    }
    images.get(id).then(url => {
      if (url && image.dataset.video === id) image.src = url
    })
  }

  function consent(item, reason, signal) {
    dialog.querySelector('h2').textContent = reason === 'age' ? 'Verifica dell’età' : 'Verifica anti-bot'
    dialog.querySelector('p').textContent = 'YouTube richiede l’accesso per “' + item.title +
      '”. Vuoi usare il tuo account solo per questo video? YouTube potrà associare la richiesta al tuo profilo.'
    dialog.returnValue = ''
    return new Promise(resolve => {
      const cancel = () => dialog.close()
      signal.addEventListener('abort', cancel, { once: true })
      dialog.addEventListener('close', () => {
        signal.removeEventListener('abort', cancel)
        resolve(!signal.aborted && dialog.returnValue === 'approve')
      }, { once: true })
      dialog.showModal()
    })
  }

  function release(token) {
    if (token) api('/incognito/play/' + token, { method: 'DELETE', keepalive: true }).catch(() => {})
  }
  function stop() {
    pending?.abort()
    release(active)
    active = null
  }

  async function open(item, config, start) {
    pending?.abort()
    pausePlayback()
    const { signal } = pending = new AbortController()
    const attempt = approval => api('/incognito/play', {
      method: 'POST', signal, body: { id: item.id, ...config, approval }
    })
    const timer = setTimeout(() => notify('Apertura senza account…'), 600)
    try {
      let result = await attempt()
      clearTimeout(timer)
      if (!signal.aborted && result.challenge) {
        if (!await consent(item, result.reason, signal)) return
        result = await attempt(result.challenge)
      }
      if (signal.aborted) return release(result.token)
      if (!result.token) throw new Error('Video non disponibile.')
      release(active)
      active = result.token
      start({ ...item, title: result.title || item.title, author: result.author || item.author,
        duration: result.duration || item.duration }, result)
    } catch (error) {
      if (!signal.aborted) notify(error.message)
    } finally {
      clearTimeout(timer)
    }
  }

  window.addEventListener('pagehide', () => {
    stop()
    for (const image of images.values()) image.then(url => { if (url) URL.revokeObjectURL(url) })
    images.clear()
    query.value = ''
    document.body.hidden = true
  })
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
  return { open, stop, thumbnail, cancel: () => pending?.abort() }
}
