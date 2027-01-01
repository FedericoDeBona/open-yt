import { album, exclusiveFiles, localTrack, playlistPlan, remaining, saveTracks, withCooldown } from './download-playlists.js'
import { entries, saveEntry, removeEntry, removeEntries, storeTrack } from './offline-store.js'
import { sourcePath } from './playback.js'
import { glyph } from './icons.js'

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

// Wait for both lengths before writing. On failure cancel the other reader
// and wait for its last IndexedDB transaction before removing partial data.
export async function downloadTracks(entry, urls, controller, report, store = storeTrack) {
  const { signal } = controller
  const kinds = Object.keys(urls)
  const open = async kind => {
    const response = await fetch(urls[kind], { signal })
    if (!response.ok) throw Object.assign(new Error('Formato non disponibile per il download.'), { status: response.status })
    if (kind === 'visual' && Number(response.headers.get('X-Video-Height')) !== entry.height) {
      throw new Error('Risoluzione non più disponibile. Scegli un’altra qualità.')
    }
    const size = Number(response.headers.get('content-length'))
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Dimensione del file non disponibile.')
    return { kind, response, size, bytes: 0 }
  }
  let pending = kinds.map(open)
  try {
    const tracks = await Promise.all(pending)
    entry.size = tracks.reduce((sum, track) => sum + track.size, 0)
    const storage = await navigator.storage?.estimate?.().catch(() => null)
    if (storage && storage.quota - storage.usage < entry.size) {
      throw new DOMException('Spazio insufficiente.', 'QuotaExceededError')
    }
    signal.throwIfAborted()
    report(0, entry.size)
    pending = tracks.map(async track => {
      entry[track.kind] = await store(entry.key, track.kind, track.response, bytes => {
        signal.throwIfAborted()
        track.bytes = bytes
        report(tracks.reduce((sum, part) => sum + part.bytes, 0), entry.size)
      })
    })
    await Promise.all(pending)
    signal.throwIfAborted()
  } catch (error) {
    controller.abort(error)
    await Promise.allSettled(pending)
    throw error
  }
}

export function offlineOwner() {
  return localStorage.getItem(ownerKey)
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

export function createDownloads({ api, node, notify, positions, state, codecs, language, ticket, play, stop, durationText }) {
  const dialog = document.querySelector('#download-dialog')
  const content = dialog.querySelector('.download-body')
  const list = document.querySelector('#list')
  const saved = new Map()
  const jobs = new Map()
  const groups = new Map()
  const expanded = new Set()
  let owner, selected, request

  async function refresh() {
    const all = await entries()
    saved.clear()
    groups.clear()
    for (const entry of all) {
      if (entry.owner !== owner) continue
      if (entry.tracks) groups.set(entry.key, entry)
      else if (entry.ready) saved.set(entry.item.id, entry)
      else if (navigator.locks) {
        // A tab may have closed mid-download. Never reap another tab's work.
        await navigator.locks.request(lockName(entry.item.id), { ifAvailable: true }, async lock => {
          if (lock && !(await entries()).find(row => row.key === entry.key)?.ready) await removeEntry(entry.key)
        })
      }
    }
    render()
  }

  async function connect(key) {
    owner = key
    localStorage.setItem(ownerKey, key)
    if (navigator.serviceWorker?.controller) {
      await refresh()
      if (!state.offline && navigator.onLine) ensureWorker().catch(() => {})
    }
  }

  async function logout() {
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
    const art = node('span', 'download-art')
    art.append(glyph('music'))
    const copy = node('span', 'download-copy')
    const count = available === group.tracks.length ? available : available + ' di ' + group.tracks.length
    copy.append(node('strong', '', group.item.title), node('small', '',
      (album(group.item.id) ? 'Album' : 'Playlist') + ' · ' + count + (count === 1 ? ' brano' : ' brani') + ' · Solo audio'))
    heading.append(art, copy, glyph('down'))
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
        button.append(node('span', 'muted', String(index + 1)), title, glyph(button.disabled ? 'download' : 'play'))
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
        if (state.now?.download?.group?.key === group.key || files.some(file => file.key === state.now?.download?.key)) stop()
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
      item: { id: item.id, title: item.title || 'Playlist', kind: 'playlist' }
    }
    openGroup(group)
    if (jobs.has(group.key)) return showJob(jobs.get(group.key))
    const controller = request = new AbortController()
    const { signal } = controller
    const message = node('p', 'muted', 'Caricamento dei brani…')
    content.replaceChildren(message)
    try {
      if (!navigator.onLine || state.offline) throw new Error('Collegati a Internet per scaricare una playlist.')
      group.tracks = await playlistPlan(item, path => withCooldown(
        () => api(path, { signal }), signal, () => { message.textContent = 'In attesa di YouTube. Ripresa automatica tra un minuto…' }
      ))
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

  async function beginGroup(group) {
    if (jobs.has(group.key)) return
    openGroup(group)
    const job = { item: group.item, stage: 'In coda…', controller: new AbortController(), views: [] }
    const { signal } = job.controller
    jobs.set(group.key, job)
    showJob(job)
    render()
    navigator.storage?.persist?.().catch(() => {})
    let message
    try {
      await ensureWorker()
      await navigator.locks.request('nannitube-playlists', { signal }, async () => {
        await refresh()
        signal.throwIfAborted()
        if (!owner || group.owner !== owner || offlineOwner() !== owner) throw new Error('Accedi di nuovo per scaricare.')
        const tracks = remaining(group.tracks, saved)
        // Persist the order before the first transfer. After an interruption,
        // the missing set can be reconstructed from committed audio files.
        group.ready = Date.now()
        await saveEntry(group)
        groups.set(group.key, group)
        const failed = await saveTracks(tracks, signal, async (item, index) => {
          job.label = (index + 1) + ' di ' + tracks.length + ' · ' + item.title
          const show = text => {
            job.stage = text
            job.bytes = job.total = job.rate = 0
            update(job)
          }
          await withCooldown(async () => {
            show('Preparazione…')
            const child = { item, height: 0, bytes: 0, controller: new AbortController(), batch: job }
            const abort = () => child.controller.abort()
            signal.addEventListener('abort', abort, { once: true })
            try {
              await navigator.locks.request(lockName(item.id), { signal }, lock => transfer(child, lock))
            } finally { signal.removeEventListener('abort', abort) }
          }, signal, () => show('Pausa di un minuto. Ripresa automatica…'))
        })
        message = failed.length ? 'File non scaricati · ' + failed.length
          : album(group.item.id) ? 'Album disponibile offline' : 'Playlist disponibile offline'
      })
    } catch (error) {
      message = signal.aborted ? 'Download interrotto. I brani completati restano disponibili.'
        : error.name === 'QuotaExceededError' ? 'Spazio insufficiente. Libera spazio e riprova.'
        : error.name === 'TypeError' ? 'Connessione interrotta. Riprova quando torni online.' : error.message
    } finally {
      jobs.delete(group.key)
      const count = remaining(group.tracks, saved).length
      if (selected === group.key) {
        content.replaceChildren(node('p', count ? 'muted' : 'download-ready', message))
        if (count) content.append(action('Riprova mancanti', 'refresh', () => beginGroup(group)))
        if (localTrack(group, saved)) content.append(action('Riproduci', 'play', () => playGroup(group)))
      } else notify(message + ' · ' + group.item.title)
      render()
    }
  }

  function render() {
    if (state.section !== 'downloads') return
    const rows = [...saved.values()].sort((a, b) => b.ready - a.ready)
    const total = rows.reduce((sum, row) => sum + row.size, 0)
    const header = node('div', 'download-summary')
    header.append(glyph('download'), node('strong', '', space(total) + ' su questo dispositivo'))
    if (state.offline) header.append(action('Torna online', 'refresh', () => location.replace('/')))
    list.replaceChildren(header)
    if (!rows.length && !jobs.size && !groups.size) {
      list.append(node('p', 'muted', 'Nessun download. Scegli “Scarica” dal menu di un video, un brano o una playlist.'))
    }
    for (const job of jobs.values()) {
      const row = node('div', 'download-row')
      const copy = node('div', 'download-copy')
      copy.append(node('strong', '', job.item.title), progress(job))
      row.append(copy, action('Annulla', 'close', () => job.controller.abort()))
      list.append(row)
    }
    const grouped = new Set()
    for (const group of [...groups.values()].sort((a, b) => b.ready - a.ready)) {
      for (const track of group.tracks) grouped.add(track.id)
      if (!jobs.has(group.key)) list.append(groupRow(group))
    }
    for (const entry of rows) {
      if (entry.playlistOnly && grouped.has(entry.item.id)) continue
      const { item } = entry
      const row = node('div', 'download-row')
      const open = node('button', 'download-play')
      const art = node('span', 'download-art')
      art.append(glyph(entry.visual ? 'video' : 'audio'))
      const copy = node('span', 'download-copy')
      const time = resume(item)
      const info = [label(entry.height), space(entry.size), time ? 'Riprendi da ' + durationText(time)
        : item.duration && durationText(item.duration)].filter(Boolean)
      copy.append(node('strong', '', item.title), node('small', '', item.author), node('span', '', info.join(' · ')))
      open.append(art, copy)
      open.onclick = () => play(entry)
      const remove = action('', 'clear', async () => {
        if (!confirm('Eliminare “' + item.title + '” da questo dispositivo?')) return
        if (state.now?.download?.key === entry.key) stop()
        try {
          await removeEntry(entry.key)
          saved.delete(item.id)
          render()
        } catch { notify('Eliminazione non riuscita.') }
      })
      remove.setAttribute('aria-label', 'Elimina download · ' + item.title)
      row.append(open, remove)
      list.append(row)
    }
  }

  function progress(job) {
    const wrap = node('div', 'download-progress')
    const bar = node('progress')
    bar.setAttribute('aria-label', 'Avanzamento download')
    wrap.append(bar, node('small'))
    job.views = job.views.filter(view => view.isConnected)
    job.views.push(wrap)
    update(job)
    return wrap
  }

  function update(job) {
    if (job.batch) {
      const { total, bytes, rate } = job
      return update(Object.assign(job.batch, { total, bytes, rate }))
    }
    for (const wrap of job.views) {
      const bar = wrap.firstChild
      if (job.total) bar.value = job.bytes / job.total
      else bar.removeAttribute('value')
      wrap.lastChild.textContent = [job.label, transferStatus(job)].filter(Boolean).join(' · ')
    }
  }

  function showJob(job) {
    content.replaceChildren(progress(job),
      node('p', 'muted', 'Tieni NanniTube aperto fino al termine. Puoi chiudere questa finestra.'),
      action('Annulla download', 'close', () => job.controller.abort()))
  }

  function showSaved(entry) {
    content.replaceChildren(node('p', 'download-ready', 'Disponibile offline · ' + label(entry.height) + ' · ' + space(entry.size)),
      action('Riproduci', 'play', () => { dialog.close(); play(entry) }))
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

  async function transfer(job, lock) {
    if (!lock) throw new Error('Download già in corso in un’altra scheda.')
    const { item, height, controller } = job
    const { signal } = controller
    if (!owner || offlineOwner() !== owner) throw new Error('Accedi di nuovo per scaricare.')
    if (!job.batch) {
      await ensureWorker()
      await refresh()
    }
    signal.throwIfAborted()
    if (saved.has(item.id)) return saved.get(item.id)
    const entry = { key: crypto.randomUUID(), owner, item: positions.playerItem(item), height, size: 0, playlistOnly: !!job.batch }
    const lang = language()
    try {
      await saveEntry(entry)
      const urls = {}
      for (const kind of height ? ['audio', 'visual'] : ['audio']) {
        const path = sourcePath(ticket(), item.id, kind, false, 0, codecs[kind], kind === 'visual' ? height : 0, '', lang)
        urls[kind] = path + (path.includes('?') ? '&' : '?') + 'download=1'
      }
      const samples = []
      const sample = () => {
        const now = performance.now()
        while (samples.length > 1 && samples[1].at <= now - 5000) samples.shift()
        samples.push({ bytes: job.bytes, at: now })
        const elapsed = now - samples[0].at
        job.rate = elapsed >= 750 ? 1000 * (job.bytes - samples[0].bytes) / elapsed : 0
        update(job)
      }
      const timer = setInterval(sample, 500)
      try {
        await downloadTracks(entry, urls, controller, (bytes, total) => {
          job.bytes = bytes
          job.total = total
          if (!bytes || bytes === total || Date.now() - job.updated > 150) {
            job.updated = Date.now()
            update(job)
          }
        })
      } finally {
        clearInterval(timer)
      }
      if (offlineOwner() !== entry.owner) throw new Error('Account cambiato.')
      entry.ready = Date.now()
      await saveEntry(entry)
      saved.set(item.id, entry)
      return entry
    } catch (error) {
      controller.abort(error)
      await removeEntry(entry.key)
      throw error
    }
  }

  async function begin(item, height) {
    request?.abort()
    const job = { item, height, bytes: 0, stage: 'Preparazione…', controller: new AbortController(), views: [] }
    jobs.set(item.id, job)
    showJob(job)
    render()
    navigator.storage?.persist?.().catch(() => {})
    try {
      if (!navigator.locks) throw new Error('Questo browser non supporta i download offline.')
      const entry = await navigator.locks.request(lockName(item.id), { ifAvailable: true }, lock => transfer(job, lock))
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

  return { choose, chooseGroup, neighbor, connect, logout, render, refresh, resume, get: id => saved.get(id) }
}
