import { album, exclusiveFiles, localTrack, playlistPlan, remaining, saveTracks, withCooldown } from './download-playlists.js'
import { entries, readEntry, saveCover, saveEntry, removeEntry, removeEntries, storeTrack } from './offline-store.js'
import { sourcePath } from './playback.js'
import { glyph } from './icons.js'

export const coverPath = entry => entry?.cover ? '/offline/' + entry.key + '/cover' : ''

async function fetchCover(id, thumbnail, signal) {
  if (signal.aborted || !navigator.onLine) return
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, 10000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const response = await fetch('/api/media/cover/' + id, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thumbnail }), signal: controller.signal
    })
    if (!response.ok) return
    const blob = await response.blob()
    if (blob.size && blob.size <= 2 * 1024 * 1024 && ['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) return blob
  } catch { /* Cover art is optional on a poor connection. */ }
  finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export const ownerKey = 'openyt-download-owner'
const historyPrefix = 'openyt-offline-history-'
const lockName = id => 'nannitube-download-' + id
const label = height => height ? height + 'p' : 'Solo audio'
const number = new Intl.NumberFormat('it', { maximumFractionDigits: 1 })
function space(bytes) {
  if (bytes > 0 && bytes < 1e5) return Math.ceil(bytes / 1000) + ' kB'
  return bytes >= 1e9 ? number.format(bytes / 1e9) + ' GB' : number.format(bytes / 1e6) + ' MB'
}

export function transferStatus({ stage, bytes, total, rate }) {
  if (!total) return stage
  const parts = [Math.floor(bytes / total * 100) + '%', space(bytes) + ' di ' + space(total)]
  if (bytes === total) parts.push('Salvataggio…')
  else if (rate > 0) {
    const seconds = Math.ceil((total - bytes) / rate)
    parts.push(space(rate) + '/s', 'circa ' + (seconds < 60 ? seconds + ' s' : Math.ceil(seconds / 60) + ' min'))
  }
  return parts.join(' · ')
}

const kinds = { album: 'Album', queue: 'Playlist', video: 'Video', music: 'Musica', audio: 'Audio' }

export function downloadKind({ item, height, visual }, music) {
  if (item.kind === 'playlist') return album(item.id) ? 'album' : 'queue'
  if (height || visual) return 'video'
  return music ? 'music' : 'audio'
}

// Count each file once, including tracks already saved before a restart.
export function downloadProgress({ bytes, total, files, done, waiting, stage }) {
  const part = total ? bytes / total : 0
  const value = files ? Math.min(1, (done + part) / files) : total ? part : null
  const status = waiting ? 'In pausa' : files ? Math.min(done + 1, files) + ' di ' + files
    : total ? Math.floor(part * 100) + '%' : stage
  return { value, status }
}

const committed = entry => Object.values(entry.parts || {}).reduce((sum, part) => sum + part.bytes, 0)

// Only append a verified suffix of the same representation. If a signed
// source changed, replace that track from zero, leaving its sibling alone.
async function openTrack(url, kind, entry, signal) {
  const prior = entry.parts?.[kind]
  if (prior && prior.bytes === prior.size) return { kind, ...prior }
  let bytes = prior?.tag ? prior.bytes : 0
  let response = await fetch(url, { signal, headers: bytes ? {
    Range: 'bytes=' + bytes + '-', 'If-Match': prior.tag
  } : {} })
  if (bytes && [412, 416].includes(response.status)) {
    await response.body?.cancel()
    response = await fetch(url, { signal })
    bytes = 0
  }
  if (!response.ok) throw Object.assign(new Error('Formato non disponibile per il download.'), { status: response.status })
  if (kind === 'visual' && Number(response.headers.get('X-Video-Height')) !== entry.height) {
    throw new Error('Risoluzione non più disponibile. Scegli un’altra qualità.')
  }
  if (response.status === 200) bytes = 0
  const tag = response.headers.get('etag')
  const type = response.headers.get('content-type')?.split(';')[0]
  const size = bytes + Number(response.headers.get('content-length'))
  if (!Number.isSafeInteger(size) || size <= bytes) throw new Error('Dimensione del file non disponibile.')
  if (bytes && (tag !== prior.tag || type !== prior.type || size !== prior.size)) {
    throw new Error('Il file è cambiato durante il download.')
  }
  return { kind, response, size, bytes, type, tag }
}

export async function downloadTracks(entry, urls, controller, report, store = storeTrack) {
  const { signal } = controller
  const timers = new Map()
  function watchdog(kind) {
    clearTimeout(timers.get(kind))
    timers.set(kind, setTimeout(() => controller.abort(
      new DOMException('Connessione interrotta.', 'TimeoutError')), 45000))
  }
  let pending = Object.keys(urls).map(async kind => {
    watchdog(kind)
    return openTrack(urls[kind], kind, entry, signal)
  })
  try {
    const tracks = await Promise.all(pending)
    entry.size = tracks.reduce((sum, track) => sum + track.size, 0)
    const received = () => tracks.reduce((sum, track) => sum + track.bytes, 0)
    const storage = await navigator.storage?.estimate?.().catch(() => null)
    if (storage && storage.quota - storage.usage < entry.size - received()) {
      throw new DOMException('Spazio insufficiente.', 'QuotaExceededError')
    }
    signal.throwIfAborted()
    report(received(), entry.size)
    pending = tracks.map(async track => {
      const { kind, response, size, bytes, type, tag } = track
      if (response) {
        entry[kind] = await store(entry.key, kind, response, current => {
          signal.throwIfAborted()
          watchdog(kind)
          track.bytes = current
          report(received(), entry.size)
        }, { bytes, type, tag, size, total: entry.size })
      } else entry[kind] = { size, type }
      clearTimeout(timers.get(kind))
    })
    await Promise.all(pending)
    signal.throwIfAborted()
  } catch (error) {
    controller.abort(error)
    await Promise.allSettled(pending)
    throw signal.reason
  } finally {
    for (const timer of timers.values()) clearTimeout(timer)
  }
}

function waitForNetwork(signal, delay) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, delay)
    function visible() {
      if (!document.hidden) finish()
    }
    function finish() {
      clearTimeout(timer)
      window.removeEventListener('online', finish)
      document.removeEventListener('visibilitychange', visible)
      signal.removeEventListener('abort', finish)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    }
    window.addEventListener('online', finish)
    document.addEventListener('visibilitychange', visible)
    signal.addEventListener('abort', finish)
  })
}

export function offlineOwner() {
  return localStorage.getItem(ownerKey)
}

// A cached shell can open the local library without waiting for a failed
// connection. An explicit session rejection still goes to the login screen.
export async function startupSession(api, owner, online) {
  if (owner && !online) return { offlineKey: owner }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), owner ? 3500 : 12000)
  try {
    return await api('/session?account=1', { signal: controller.signal })
  } catch (error) {
    const unavailable = error.status ? error.status >= 500
      : controller.signal.aborted || ['TypeError', 'TimeoutError'].includes(error.name)
    if (!owner || !unavailable) throw error
    return { offlineKey: owner }
  } finally { clearTimeout(timeout) }
}

export function downloadHistory({ api, positions, updated }) {
  let timer
  function enqueue(key, record) {
    if (!key || offlineOwner() !== key) return false
    try {
      localStorage.setItem(historyPrefix + key + '-' + record.id, JSON.stringify({ ...record, key, at: Date.now() }))
      sync(key)
    } catch { return false }
    return true
  }

  async function send(key) {
    const prefix = historyPrefix + key + '-'
    const pending = Object.keys(localStorage).filter(name => name.startsWith(prefix))
      .map(name => [name, localStorage.getItem(name)]).filter(([, raw]) => raw)
      .sort((a, b) => JSON.parse(a[1]).at - JSON.parse(b[1]).at)
    let retry = false
    for (const [name, raw] of pending) {
      if (!navigator.onLine || offlineOwner() !== key) return
      if (localStorage.getItem(name) !== raw) continue
      const record = JSON.parse(raw)
      const newer = positions.local.get(record.id)
      if (!(newer?.sent && newer.at > record.at)) {
        let result
        try {
          result = await api('/media/offline-history', { method: 'POST', body: record })
          if (result.positionSent === false) {
            retry = true
            continue
          }
        } catch (error) {
          if (!error.status || [401, 412, 429].includes(error.status)) throw error
          // An unavailable video should not hold up the rest of the library.
          retry = true
          continue
        }
        if (offlineOwner() !== key) return
        if (result.positionSent) positions.sent(record.id, record.position)
        updated()
      }
      if (localStorage.getItem(name) === raw) localStorage.removeItem(name)
    }
    if (retry) timer = setTimeout(() => sync(key), 60000)
  }

  function sync(key) {
    clearTimeout(timer)
    if (!key || !navigator.onLine || !navigator.locks) return
    navigator.locks.request('nannitube-history', () => send(key)).catch(() => {
      timer = setTimeout(() => sync(key), 60000)
    })
  }
  return { enqueue, sync }
}

async function ensureWorker() {
  if (!navigator.serviceWorker || !navigator.locks || !window.indexedDB) {
    throw new Error('Questo browser non supporta i download offline.')
  }
  await navigator.serviceWorker.register('/sw.js', { type: 'module', updateViaCache: 'none' })
  if (navigator.serviceWorker.controller) return
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      navigator.serviceWorker.removeEventListener('controllerchange', ready)
      reject(new Error('Preparazione offline non riuscita. Riprova con una connessione stabile.'))
    }, 30000)
    function ready() {
      clearTimeout(timeout)
      resolve()
    }
    navigator.serviceWorker.addEventListener('controllerchange', ready, { once: true })
  })
}

export function createDownloads({ api, node, notify, positions, state, codecs, language, ticket, play, stop, durationText, coverChanged }) {
  const dialog = document.querySelector('#download-dialog')
  const content = dialog.querySelector('.download-body')
  const list = document.querySelector('#list')
  const saved = new Map()
  const jobs = new Map()
  const partials = new Map()
  const groups = new Map()
  const expanded = new Set()
  const groupCovers = new WeakMap()
  let owner, selected, request, recoveryTimer, filling

  async function attachCover(entry, blob) {
    if (!blob || entry.owner !== offlineOwner()) return
    try {
      await saveCover(entry.key, blob)
      entry.cover = blob.size
      const current = saved.get(entry.item.id)
      if (current?.key === entry.key) current.cover = blob.size
      const partial = partials.get(entry.item.id)
      if (partial?.key === entry.key) partial.cover = blob.size
      if (state.now?.file?.key === entry.key) {
        state.now.file.cover = blob.size
        coverChanged(state.now.file)
      }
      for (const art of document.querySelectorAll('.download-art[data-id="' + entry.item.id + '"]')) {
        showImage(art, entry)
      }
      return blob.size
    } catch { /* A cover must never invalidate a completed media file. */ }
  }

  async function fillCovers() {
    if (filling || !owner || !navigator.onLine || owner !== offlineOwner()) return
    filling = new AbortController()
    try {
      for (const entry of [...saved.values()].sort((a, b) => b.ready - a.ready)) {
        if (filling.signal.aborted || !navigator.onLine || owner !== offlineOwner()) break
        if (entry.cover || jobs.has(entry.item.id)) continue
        const blob = await fetchCover(entry.item.id, undefined, filling.signal)
        await attachCover(entry, blob)
      }
    } finally { filling = null }
  }

  function showImage(art, entry) {
    const image = node('img')
    image.alt = ''
    image.loading = 'lazy'
    image.onerror = () => image.remove()
    image.src = coverPath(entry)
    art.querySelector('img')?.remove()
    art.append(image)
  }

  function artwork(entry, icon, time = 0) {
    const art = node('span', 'download-art')
    art.append(glyph(icon))
    if (entry) {
      art.dataset.id = entry.item.id
      if (entry.cover) showImage(art, entry)
      if (time && entry.item.duration) {
        const bar = node('progress')
        bar.max = entry.item.duration
        bar.value = time
        bar.setAttribute('aria-label', 'Riprendi da ' + durationText(time))
        art.append(bar)
      }
    }
    return art
  }

  function groupArt(group, current) {
    for (const track of group.tracks) {
      const file = saved.get(track.id) || partials.get(track.id)
      if (file?.cover) return file
    }
    return current ? { item: current } : localTrack(group, saved) || { item: group.tracks[0] }
  }

  function kind(entry) {
    return downloadKind(entry, positions.isMusic(entry.item))
  }

  function caption(icon, detail) {
    const line = node('span', 'download-kind')
    line.append(glyph(icon), kinds[icon], node('span', '', detail))
    return line
  }

  function description(item, icon, detail) {
    const copy = node('span', 'download-copy')
    copy.append(node('strong', '', item.title))
    if (item.author) copy.append(node('small', '', item.author))
    copy.append(caption(icon, detail))
    return copy
  }

  async function refresh() {
    const all = await entries()
    saved.clear()
    partials.clear()
    groups.clear()
    for (const entry of all) {
      if (entry.owner !== owner) continue
      if (entry.tracks) groups.set(entry.key, entry)
      else if (entry.ready) saved.set(entry.item.id, entry)
      else if (entry.parts) partials.set(entry.item.id, entry)
      else if (navigator.locks) {
        // Legacy downloads have no offsets or validators.
        await navigator.locks.request(lockName(entry.item.id), { ifAvailable: true }, async lock => {
          if (lock && !(await readEntry(entry.key))?.ready) await removeEntry(entry.key)
        })
      }
    }
    render()
  }

  async function recover() {
    clearTimeout(recoveryTimer)
    if (!owner || owner !== offlineOwner() || !navigator.onLine || !navigator.locks) return
    const unfinished = [...partials.values()].filter(entry => entry.pending && !entry.playlistOnly && !jobs.has(entry.item.id))
    const batches = [...groups.values()].filter(group => group.pending && !jobs.has(group.key))
    if (!unfinished.length && !batches.length) return
    if (state.offline) {
      // The first online event can precede usable Internet access.
      try {
        const session = await api('/session?account=1', { signal: AbortSignal.timeout?.(12000) })
        if (!session.authenticated || session.account?.progressKey !== owner) return
      } catch {
        recoveryTimer = setTimeout(() => recover().catch(() => {}), 10000)
        return
      }
    }
    for (const entry of unfinished) begin(entry.item, entry.height, entry)
    for (const group of batches) beginGroup(group, true)
  }

  navigator.serviceWorker?.addEventListener('controllerchange', () => {
    if (state.now?.file?.cover) coverChanged(state.now.file)
    render()
  })
  window.addEventListener('online', () => {
    recover().catch(() => {})
    fillCovers()
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) refresh().then(recover).catch(() => {})
  })
  async function connect(key) {
    owner = key
    localStorage.setItem(ownerKey, key)
    if (!navigator.serviceWorker || !window.indexedDB) return
    const setup = !state.offline && navigator.onLine ? ensureWorker().catch(() => {}) : null
    await refresh()
    // On the first visit there are no media files to wait for. A browser
    // restoring IndexedDB without its worker must claim the page first.
    if (!navigator.serviceWorker.controller && (saved.size || partials.size || groups.size)) await setup
    recover().catch(() => {})
    fillCovers()
  }

  async function logout() {
    clearTimeout(recoveryTimer)
    filling?.abort()
    localStorage.removeItem(ownerKey)
    for (const job of jobs.values()) job.controller.abort()
    for (const name of Object.keys(localStorage)) {
      if (name.startsWith(historyPrefix)) localStorage.removeItem(name)
    }
    if (window.indexedDB) await removeEntries((await entries()).map(entry => entry.key))
  }

  function resume(item) {
    // Music has its own local bookmark and never changes a video's position.
    return positions.get(positions.isMusic(item) ? { id: 'download-' + item.id, duration: item.duration } : item).time
  }

  function action(title, icon, click) {
    const button = node('button', 'download-action', title)
    button.prepend(glyph(icon))
    button.onclick = click
    return button
  }

  function playGroup(group, index = 0) {
    const track = localTrack(group, saved, index)
    if (!track) return notify('Nessun brano disponibile offline.')
    dialog.close()
    play(track)
  }

  function groupRow(group) {
    const row = node('details', 'download-group')
    row.open = expanded.has(group.key)
    row.ontoggle = () => {
      if (!row.isConnected) return
      if (row.open) {
        expanded.add(group.key)
        if (!row.querySelector('.download-song')) showTracks()
      } else expanded.delete(group.key)
    }
    const available = group.tracks.filter(item => saved.has(item.id)).length
    const heading = node('summary', 'download-row')
    const icon = kind(group)
    const count = available === group.tracks.length ? available : available + ' di ' + group.tracks.length
    const copy = description(group.item, icon, count + (count === 1 ? ' brano' : ' brani'))
    heading.append(artwork(groupArt(group), icon), copy, glyph('down'))
    const controls = node('div', 'download-buttons')
    if (available) controls.append(action('Riproduci', 'play', () => playGroup(group)))
    if (available < group.tracks.length && !state.offline) {
      controls.append(action('Completa', 'download', () => beginGroup(group)))
    }
    const remove = action('', 'clear', () => deleteGroup(group))
    remove.setAttribute('aria-label', 'Elimina download · ' + group.item.title)
    controls.append(remove)
    row.append(heading, controls)
    function showTracks() {
      for (const [index, item] of group.tracks.entries()) {
        const button = node('button', 'download-song')
        button.disabled = !saved.has(item.id)
        const title = node('span', 'download-copy')
        title.append(node('strong', '', item.title), node('small', '', button.disabled ? 'Non scaricato' : item.author))
        button.append(icon === 'album' ? node('span', 'muted', String(index + 1))
          : artwork(saved.get(item.id) || partials.get(item.id), 'music'), title, glyph(button.disabled ? 'download' : 'play'))
        button.onclick = () => playGroup(group, index)
        row.append(button)
      }
    }
    if (row.open) showTracks()
    return row
  }

  async function deleteGroup(group) {
    if (!confirm('Eliminare “' + group.item.title + '” dai download? I brani condivisi con altre playlist o scaricati singolarmente resteranno sul dispositivo.')) return
    try {
      await navigator.locks.request('nannitube-playlists', { ifAvailable: true }, async lock => {
        if (!lock) return notify('Attendi la fine del download in corso.')
        const files = exclusiveFiles(group, await entries())
        if (state.now?.download?.group?.key === group.key || files.some(file => file.key === state.now?.file?.key)) stop()
        await removeEntries([group.key, ...files.map(file => file.key)])
        expanded.delete(group.key)
        await refresh()
      })
    } catch { notify('Eliminazione non riuscita.') }
  }

  function openGroup(group) {
    selected = group.key
    dialog.querySelector('.download-title').textContent = group.item.title
    if (!dialog.open) dialog.showModal()
  }

  async function chooseGroup(item) {
    const group = {
      key: 'playlist:' + owner + ':' + item.id, owner,
      item: { id: item.id, title: item.title || 'Playlist', author: item.author || '', kind: 'playlist' }
    }
    openGroup(group)
    if (jobs.has(group.key)) return showJob(jobs.get(group.key))
    const controller = request = new AbortController()
    const { signal } = controller
    const message = node('p', 'muted', 'Caricamento dei brani…')
    content.replaceChildren(message)
    try {
      if (!navigator.onLine || state.offline) throw new Error('Collegati a Internet per scaricare una playlist.')
      const covers = new Map()
      groupCovers.set(group, covers)
      group.tracks = await playlistPlan(item, path => withCooldown(
        () => api(path, { signal }), signal, () => { message.textContent = 'In attesa di YouTube. Ripresa automatica tra un minuto…' }
      ), (id, url) => covers.set(id, url))
      signal.throwIfAborted()
      if (!group.tracks.length) throw new Error('Nessun brano disponibile in questa playlist.')
      const count = remaining(group.tracks, saved).length
      const summary = group.tracks.length + (group.tracks.length === 1 ? ' brano' : ' brani') + ' · Solo audio'
      content.replaceChildren(node('p', '', summary),
        node('p', 'muted', count ? 'File da scaricare su questo dispositivo · ' + count : 'Tutti i file sono già su questo dispositivo.'),
        action(count ? 'Scarica tutto' : 'Salva nei download', 'download', () => beginGroup(group)))
    } catch (error) {
      if (!signal.aborted) content.replaceChildren(node('p', 'muted', error.message), action('Riprova', 'refresh', () => chooseGroup(item)))
    }
  }

  async function beginGroup(group, restored = false) {
    if (jobs.has(group.key)) return
    if (!restored) openGroup(group)
    const job = { group, item: group.item, stage: 'In coda…', controller: new AbortController(), views: [] }
    const { signal } = job.controller
    jobs.set(group.key, job)
    if (!restored) showJob(job)
    render()
    navigator.storage?.persist?.().catch(() => {})
    let message
    try {
      if (!navigator.serviceWorker?.controller) await ensureWorker()
      await navigator.locks.request('nannitube-playlists', { signal }, async () => {
        await refresh()
        signal.throwIfAborted()
        if (!owner || group.owner !== owner || offlineOwner() !== owner) throw new Error('Accedi di nuovo per scaricare.')
        if (restored && !groups.get(group.key)?.pending) return
        const tracks = remaining(group.tracks, saved)
        job.files = new Set(group.tracks.map(item => item.id)).size
        job.done = job.files - tracks.length
        // Persist the order before the first transfer. After an interruption,
        // the missing set can be reconstructed from committed audio files.
        group.pending = true
        group.ready = Date.now()
        await saveEntry(group)
        groups.set(group.key, group)
        try {
          const failed = await saveTracks(tracks, signal, async item => {
            job.current = item
            for (const { art } of job.views) {
              if (!art.querySelector('img')) art.dataset.id = item.id
            }
            job.stage = 'Preparazione…'
            job.waiting = ''
            job.bytes = job.total = job.rate = 0
            update(job)
            const child = { item, thumbnail: groupCovers.get(group)?.get(item.id), height: 0, bytes: 0, controller: job.controller, batch: job }
            await navigator.locks.request(lockName(item.id), { signal }, lock => transfer(child, lock))
            job.done++
          })
          message = failed.length ? 'File non scaricati · ' + failed.length
            : album(group.item.id) ? 'Album disponibile offline' : 'Playlist disponibile offline'
        } finally {
          group.pending = false
          if (offlineOwner() === owner) await saveEntry(group)
        }
      })
    } catch (error) {
      message = signal.aborted ? 'Download interrotto. I brani completati restano disponibili.'
        : error.name === 'QuotaExceededError' ? 'Spazio insufficiente. Libera spazio e riprova.'
        : error.name === 'TypeError' ? 'Connessione interrotta. Riprova quando torni online.' : error.message
    } finally {
      jobs.delete(group.key)
      if (!message) return render()
      const count = remaining(group.tracks, saved).length
      if (selected === group.key) {
        content.replaceChildren(node('p', count ? 'muted' : 'download-ready', message))
        if (count) content.append(action('Riprova mancanti', 'refresh', () => beginGroup(group)))
        if (localTrack(group, saved)) content.append(action('Riproduci', 'play', () => playGroup(group)))
      } else notify(message + ' · ' + group.item.title)
      render()
    }
  }

  function tool(icon, title, click) {
    const button = node('button', 'icon-button')
    button.setAttribute('aria-label', title)
    button.title = title
    button.append(glyph(icon))
    button.onclick = click
    return button
  }

  function jobArt(job) {
    const file = job.group ? groupArt(job.group, job.current) : partials.get(job.item.id) || job
    return artwork(file, kind(job))
  }

  function transferRow(job, paused = false) {
    const { item, group } = job
    const row = node('div', 'download-row download-transfer')
    const open = node('button', 'download-play')
    const icon = kind(job)
    const copy = node('span', 'download-copy')
    const line = caption(icon)
    const bar = node('progress')
    bar.setAttribute('aria-label', 'Avanzamento download')
    copy.append(line, node('strong', '', item.title), bar)
    const art = jobArt(job)
    open.append(art, copy)
    if (paused) {
      line.lastChild.textContent = state.offline ? 'In pausa' : 'Riprendi'
      if (job.size) bar.value = committed(job) / job.size
      open.disabled = state.offline
      open.setAttribute('aria-label', 'Riprendi download · ' + item.title)
      open.onclick = () => choose(item)
      row.append(open, tool('clear', 'Elimina download parziale · ' + item.title, () => deletePartial(job)))
    } else {
      watch(job, { art, bar, status: line.lastChild })
      open.setAttribute('aria-haspopup', 'dialog')
      open.onclick = () => {
        if (!group) return choose(item)
        openGroup(group)
        showJob(job)
      }
      row.append(open, tool('close', 'Annulla download · ' + item.title, () => job.controller.abort()))
    }
    return row
  }

  async function deletePartial(entry) {
    const { item } = entry
    if (!confirm('Eliminare il download parziale di “' + item.title + '”?')) return
    try {
      await navigator.locks.request(lockName(item.id), { ifAvailable: true }, async lock => {
        if (!lock) return notify('Download in corso in un’altra scheda.')
        if (!(await readEntry(entry.key))?.ready) await removeEntry(entry.key)
        await refresh()
      })
    } catch { notify('Eliminazione non riuscita.') }
  }

  function savedRow(entry) {
    const { item } = entry
    const icon = kind(entry)
    const row = node('div', 'download-row')
    const open = node('button', 'download-play')
    open.append(artwork(entry, icon, resume(item)), description(item, icon, durationText(item.duration)))
    open.onclick = () => play(entry)
    const more = tool('more', 'Dettagli · ' + item.title, () => choose(item))
    more.setAttribute('aria-haspopup', 'dialog')
    row.append(open, more)
    return row
  }

  function render() {
    if (state.section !== 'downloads') return
    const rows = [...saved.values(), ...groups.values()].sort((a, b) => b.ready - a.ready)
    const total = rows.reduce((sum, row) => sum + (row.size || 0) + (row.cover || 0), 0) +
      [...partials.values()].reduce((sum, row) => sum + committed(row) + (row.cover || 0), 0)
    const header = node('div', 'download-summary')
    header.append(glyph('download'), node('span', '', space(total) + ' occupati'))
    if (state.offline) header.append(action('Torna online', 'refresh', () => location.replace('/')))
    list.replaceChildren(header)
    if (!rows.length && !jobs.size && !partials.size) {
      list.append(node('p', 'muted', 'Nessun download. Scegli “Scarica” dal menu di un video, un brano o una playlist.'))
      return
    }
    const grouped = new Set()
    for (const group of groups.values()) {
      for (const track of group.tracks) grouped.add(track.id)
    }
    const visible = entry => !entry.playlistOnly || !grouped.has(entry.item.id)
    for (const job of jobs.values()) list.append(transferRow(job))
    for (const entry of partials.values()) {
      if (!jobs.has(entry.item.id) && visible(entry)) list.append(transferRow(entry, true))
    }
    const ready = rows.filter(entry => visible(entry) && !jobs.has(entry.key))
    if (ready.length && list.childElementCount > 1) list.append(node('h3', 'download-saved', 'Salvati'))
    for (const entry of ready) list.append(entry.tracks ? groupRow(entry) : savedRow(entry))
  }

  function progress(job) {
    const wrap = node('div', 'download-progress')
    const bar = node('progress')
    bar.setAttribute('aria-label', 'Avanzamento download')
    const art = jobArt(job)
    const copy = node('div', 'download-copy')
    const line = caption(kind(job))
    const detail = node('small')
    copy.append(line, bar, detail)
    wrap.append(art, copy)
    watch(job, { art, bar, detail, status: line.lastChild })
    return wrap
  }

  function watch(job, view) {
    job.views = job.views.filter(view => view.bar.isConnected)
    job.views.push(view)
    update(job)
  }

  function update(job) {
    if (job.batch) {
      const { total, bytes, rate } = job
      return update(Object.assign(job.batch, { total, bytes, rate, waiting: job.waiting }))
    }
    const { value, status } = downloadProgress(job)
    for (const view of job.views) {
      const { bar, detail } = view
      if (value === null) bar.removeAttribute('value')
      else bar.value = value
      if (!detail || job.group) view.status.textContent = status
      if (detail) detail.textContent = [job.current?.title, job.waiting,
        (job.waiting && !job.total) ? '' : transferStatus(job)].filter(Boolean).join(' · ')
    }
  }

  function showJob(job) {
    content.replaceChildren(progress(job),
      node('p', 'muted', 'Puoi chiudere questa finestra. La ripresa è automatica.'),
      action('Annulla download', 'close', () => job.controller.abort()))
  }

  function showSaved(entry) {
    const { item } = entry
    const time = resume(item)
    const details = [label(entry.height), space(entry.size), time && 'Riprendi da ' + durationText(time)]
    content.replaceChildren(node('p', 'muted', details.filter(Boolean).join(' · ')),
      action('Riproduci', 'play', () => { dialog.close(); play(entry) }),
      action('Elimina', 'clear', async () => {
        if (!confirm('Eliminare “' + item.title + '” da questo dispositivo?')) return
        if (state.now?.file?.key === entry.key) stop()
        try {
          await removeEntry(entry.key)
          saved.delete(item.id)
          dialog.close()
          render()
        } catch { notify('Eliminazione non riuscita.') }
      }))
  }

  async function choose(item) {
    selected = item.id
    dialog.querySelector('.download-title').textContent = item.title || 'Video YouTube'
    if (!dialog.open) dialog.showModal()
    if (jobs.has(item.id)) return showJob(jobs.get(item.id))
    if (saved.has(item.id)) return showSaved(saved.get(item.id))
    if (!navigator.onLine || state.offline) {
      content.replaceChildren(node('p', 'muted', 'Collegati a Internet per scaricare questo contenuto.'))
      return
    }
    const partial = partials.get(item.id)
    if (partial) return begin(item, partial.height)
    const controller = request = new AbortController()
    const options = node('div', 'download-options')
    const status = node('p', 'muted', 'Verifica delle risoluzioni…')
    const add = height => options.append(action(label(height), height ? 'video' : 'audio', () => begin(item, height)))
    add(0)
    content.replaceChildren(options, status, node('p', 'muted', 'Disponibile solo in questo browser. Se esci dall’account i download verranno eliminati.'))
    try {
      const { qualities } = await api('/media/qualities/' + item.id + '?' +
        new URLSearchParams({ codecs: codecs.visual, lang: language() }), { signal: controller.signal })
      if (controller.signal.aborted) return
      const sizes = qualities.filter(h => h <= 1080)
      for (const height of sizes) add(height)
      if (sizes.length) status.remove()
      else status.textContent = 'Nessuna risoluzione video disponibile.'
    } catch { status.textContent = 'Risoluzioni video non disponibili. Puoi riprovare più tardi.' }
  }

  async function attempt(job, entry) {
    const { item, controller } = job
    const reader = new AbortController()
    const abort = () => reader.abort(controller.signal.reason)
    const offline = () => reader.abort(new DOMException('Connessione assente.', 'NetworkError'))
    const urls = {}
    for (const kind of entry.height ? ['audio', 'visual'] : ['audio']) {
      const path = sourcePath(ticket(), item.id, kind, false, 0, codecs[kind], kind === 'visual' ? entry.height : 0, '', entry.lang)
      urls[kind] = path + (path.includes('?') ? '&' : '?') + 'download=1'
    }
    const samples = []
    job.waiting = ''
    job.rate = 0
    const sample = () => {
      const now = performance.now()
      while (samples.length > 1 && samples[1].at <= now - 5000) samples.shift()
      samples.push({ bytes: job.bytes, at: now })
      const elapsed = now - samples[0].at
      job.rate = elapsed >= 750 ? 1000 * (job.bytes - samples[0].bytes) / elapsed : 0
      update(job)
    }
    const timer = setInterval(sample, 500)
    controller.signal.addEventListener('abort', abort, { once: true })
    window.addEventListener('offline', offline)
    try {
      await downloadTracks(entry, urls, reader, (bytes, total) => {
        job.bytes = bytes
        job.total = total
        if (!job.updated || bytes === total || Date.now() - job.updated > 150) {
          job.updated = Date.now()
          update(job)
        }
      })
    } finally {
      clearInterval(timer)
      controller.signal.removeEventListener('abort', abort)
      window.removeEventListener('offline', offline)
    }
  }

  async function transfer(job, lock, restored) {
    if (!lock && restored) return
    if (!lock) throw new Error('Download già in corso in un’altra scheda.')
    const { item, height, controller } = job
    const { signal } = controller
    if (!owner || offlineOwner() !== owner) throw new Error('Accedi di nuovo per scaricare.')
    if (!job.batch) {
      if (!navigator.serviceWorker?.controller) await ensureWorker()
      await refresh()
    }
    signal.throwIfAborted()
    if (saved.has(item.id)) return saved.get(item.id)
    let entry = partials.get(item.id)
    if (restored && (!entry?.pending || restored.key !== entry.key)) return
    entry ??= { key: crypto.randomUUID(), owner, item: positions.playerItem(item), height, size: 0,
      lang: language(), playlistOnly: !!job.batch, parts: {} }
    entry.pending = true
    if (!job.batch) entry.playlistOnly = false
    await saveEntry(entry)
    partials.set(item.id, entry)
    const thumbnail = job.thumbnail || item.thumbnail
    const cover = entry.cover || fetchCover(item.id, thumbnail, signal).then(blob => attachCover(entry, blob))
    let interrupted = false
    try {
      let failures = 0
      for (;;) {
        signal.throwIfAborted()
        if (offlineOwner() !== entry.owner) throw new Error('Account cambiato.')
        try {
          if (!navigator.onLine) throw new DOMException('Connessione assente.', 'NetworkError')
          await withCooldown(() => attempt(job, entry), signal, () => {
            job.rate = 0
            job.waiting = 'Pausa di un minuto. Ripresa automatica…'
            update(job)
          })
          break
        } catch (error) {
          signal.throwIfAborted()
          const network = ['TypeError', 'NetworkError', 'TimeoutError', 'AbortError'].includes(error.name)
          if (!network && (![408, 500, 502, 503, 504].includes(error.status) || failures >= 2)) throw error
          interrupted = true
          const current = await readEntry(entry.key)
          if (!current) throw error
          if (committed(current) > committed(entry)) failures = 0
          entry = current
          partials.set(item.id, entry)
          job.bytes = committed(entry)
          job.total = entry.size
          job.rate = 0
          job.waiting = 'In attesa della connessione · Ripresa automatica'
          update(job)
          await waitForNetwork(signal, Math.min(30000, 1500 * 2 ** failures++))
        }
      }
      signal.throwIfAborted()
      const coverSize = await cover
      signal.throwIfAborted()
      if (offlineOwner() !== entry.owner) throw new Error('Account cambiato.')
      const complete = { ...entry, ready: Date.now() }
      if (coverSize) complete.cover = coverSize
      delete complete.parts
      delete complete.pending
      await saveEntry(complete)
      partials.delete(item.id)
      saved.set(item.id, complete)
      if (!complete.cover && interrupted) {
        fetchCover(item.id, thumbnail, signal).then(retry => attachCover(complete, retry))
      }
      return complete
    } catch (error) {
      if (!signal.aborted) await cover
      const current = await readEntry(entry.key)
      if (current && !signal.aborted && offlineOwner() === entry.owner && committed(current)) {
        current.pending = false
        await saveEntry(current)
        partials.set(item.id, current)
      } else {
        partials.delete(item.id)
        await removeEntry(entry.key)
      }
      throw error
    }
  }

  async function begin(item, height, restored) {
    if (jobs.has(item.id)) return
    if (!restored) request?.abort()
    const job = { item, height, bytes: 0, stage: 'Preparazione…', controller: new AbortController(), views: [] }
    jobs.set(item.id, job)
    if (!restored) showJob(job)
    render()
    navigator.storage?.persist?.().catch(() => {})
    try {
      if (!navigator.locks) throw new Error('Questo browser non supporta i download offline.')
      const entry = await navigator.locks.request(lockName(item.id), { ifAvailable: true }, lock => transfer(job, lock, restored))
      if (!entry) return
      if (selected === item.id) showSaved(entry)
      else notify('Download completato · ' + item.title)
    } catch (error) {
      const message = error.name === 'QuotaExceededError' ? 'Spazio insufficiente. Elimina un download e riprova.'
        : error.name === 'AbortError' ? 'Download annullato.' : error.name === 'Error' ? error.message : 'Download interrotto. Riprova.'
      if (selected === item.id) content.replaceChildren(node('p', 'muted', message), action('Riprova', 'refresh', () => choose(item)))
      else notify(message)
    } finally {
      jobs.delete(item.id)
      render()
    }
  }

  dialog.addEventListener('close', () => {
    selected = null
    request?.abort()
  })
  function neighbor(download, step, repeat = false) {
    if (!download?.group) return
    const next = localTrack(download.group, saved, download.index + step, step)
    if (next || !repeat) return next
    return localTrack(download.group, saved, step > 0 ? 0 : download.group.tracks.length - 1, step)
  }

  function get(id, collection) {
    if (!navigator.serviceWorker?.controller || !owner || !saved.has(id) || offlineOwner() !== owner) return
    const group = collection && groups.get(collection.key)
    if (group?.tracks[collection.index]?.id === id) return localTrack(group, saved, collection.index)
    return saved.get(id)
  }
  return { choose, chooseGroup, neighbor, connect, logout, render, refresh, resume, get }
}
