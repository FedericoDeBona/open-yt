import { previewTile } from './seeking.js'
import { sourcePath, supportedCodecs } from './playback.js'

// Reuse decoded pictures across filter changes. Keep video elements alive
// only long enough to seek to one frame, without playing or recording history.
const pictures = new Map()
const waiting = []
let busy = 0

async function frame(id, time, connected, end) {
  if (busy === 2) await new Promise(resolve => waiting.push(resolve))
  else busy++
  const video = document.createElement('video')
  let timer
  try {
    if (!connected()) return
    const ticket = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
    video.muted = video.playsInline = true
    video.preload = 'metadata'
    await new Promise((resolve, reject) => {
      timer = setTimeout(reject, 12000)
      video.onerror = reject
      video.onloadedmetadata = () => {
        if (!connected() || !(video.duration > time)) return reject()
        video.currentTime = Math.min(video.duration - 0.1, time + 3, end > time ? (end + time) / 2 : Infinity)
      }
      video.onseeked = resolve
      video.src = sourcePath(ticket, id, 'visual', false, 0, supportedCodecs(video, video).visual, 480)
    })
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(854, video.videoWidth)
    canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth)
    if (!canvas.width || !canvas.height || canvas.height > 1200) return
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    return usable(canvas) ? canvas : undefined
  } finally {
    clearTimeout(timer)
    video.onloadedmetadata = video.onseeked = video.onerror = null
    video.removeAttribute('src')
    video.load()
    if (waiting.length) waiting.shift()()
    else busy--
  }
}

// Reject blank frames, including a black transition or a transparent
// placeholder. Only same-origin resources can be sampled on a canvas.
function usable(image) {
  const sample = document.createElement('canvas')
  sample.width = sample.height = 16
  const ctx = sample.getContext('2d')
  ctx.drawImage(image, 0, 0, 16, 16)
  const { data } = ctx.getImageData(0, 0, 16, 16)
  let min = 255, max = 0
  for (let i = 0; i < data.length; i += 4) {
    const light = (data[i] + data[i + 1] + data[i + 2]) * data[i + 3] / 765
    min = Math.min(min, light)
    max = Math.max(max, light)
  }
  return max - min > 12
}

// The first grid cell can still show the previous item or a fade. Prefer
// the next sample inside the passage, retaining narrow chapters.
export function passageTile(board, time, end = Infinity) {
  const { interval, count } = board
  const stop = Math.min(end, count * interval)
  const inside = time + Math.min(interval / 2, (stop - time) / 4)
  const preferred = Math.ceil(inside / interval)
  const index = preferred * interval < stop ? preferred : Math.ceil(time / interval)
  if (index * interval >= stop) return
  return previewTile(board, (index + 0.5) * interval)
}

const boards = new Map()
async function preview(id, time, connected, end) {
  const now = Date.now()
  for (const [key, entry] of boards) if (entry.until <= now) boards.delete(key)
  if (!boards.has(id)) {
    const job = fetch('/api/briefing/preview/' + id)
      .then(res => res.ok ? res.json() : null).catch(() => null)
    boards.set(id, { job, until: now + 600000 })
  }
  const board = await boards.get(id).job
  if (!board || !connected() || board.url !== '/api/briefing/sheet/' + id + '/$M') return
  const { width, height } = board
  const tile = passageTile(board, time, end)
  if (!tile) return
  const sheet = await photo(tile.url, true)
  if (!connected() || !sheet || tile.x + width > sheet.naturalWidth || tile.y + height > sheet.naturalHeight) return
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.dataset.preview = ''
  canvas.getContext('2d').drawImage(sheet, tile.x, tile.y, width, height, 0, 0, width, height)
  return usable(canvas) ? canvas : undefined
}

async function photo(url, sheet = false) {
  const img = new Image()
  img.referrerPolicy = 'no-referrer'
  img.src = url
  await img.decode()
  if (sheet || (img.naturalWidth >= 240 && img.naturalHeight >= 145 && (!url.startsWith('/') || usable(img)))) return img
}

export function pictureChoices(story) {
  const choices = []
  const cover = story.cover
  if (/^\/api\/briefing\/cover\/[a-f0-9]{64}$/.test(cover?.url)) choices.push({ url: cover.url })
  const { videoId, start, end, shared } = story.parts[0]
  if (!/^[\w-]{11}$/.test(videoId)) return choices
  if (Number.isFinite(start) && start >= 0) choices.push({ id: videoId, time: start, ...(end > start && { end }) })
  // A roundup thumbnail may describe a completely different event.
  if (!shared) choices.push({ url: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg' })
  return choices
}

function loadPicture({ url, id, time, end }, slot, full = false) {
  const key = url || [id, time, end, full].join('/')
  let entry = pictures.get(key)
  if (!entry) {
    const slots = new Set()
    const connected = () => [...slots].some(target => target.isConnected)
    slots.add(slot)
    async function load() {
      if (url) return photo(url)
      if (!full) {
        const tile = await preview(id, time, connected, end).catch(() => null)
        if (tile) return tile
      }
      if (connected() && !navigator.connection?.saveData) return frame(id, time, connected, end)
    }
    const job = load()
    entry = { slots, job: job.catch(() => null).then(source => {
      slots.clear()
      if (!source && pictures.get(key) === entry) pictures.delete(key)
      entry.source = source
      return source
    }) }
    if (pictures.size >= 24) pictures.delete(pictures.keys().next().value)
    pictures.set(key, entry)
  } else if (!entry.source) entry.slots.add(slot)
  return entry.job
}

function paint(slot, source) {
  const image = source.cloneNode()
  if (source.tagName === 'CANVAS') image.getContext('2d').drawImage(source, 0, 0)
  else image.alt = ''
  if ((source.naturalHeight || source.height) > (source.naturalWidth || source.width)) image.classList.add('portrait')
  slot.replaceChildren(image)
}

// Enlarge a low-resolution preview only for the open reader. A failed
// seek leaves the original image visible. Never overwrite another story.
export function mirrorCover(cover, hero, credit, story) {
  const picture = cover || hero
  const sync = () => {
    const source = picture.firstElementChild
    if (cover && source) paint(hero, source)
    if (source?.hasAttribute('data-preview') && !navigator.connection?.saveData) {
      const choice = pictureChoices(story).find(c => c.id)
      if (choice) queueMicrotask(async () => {
        if (!hero.isConnected) return
        const large = await loadPicture(choice, hero, true)
        if (large && hero.isConnected && picture.firstElementChild === source) paint(hero, large)
      })
    }
    if (credit) credit.hidden = source?.getAttribute('src') !== credit.dataset.cover
  }
  sync()
  // Compact headlines request a picture only when reopened in the reader.
  if (!cover) {
    preparePicture(hero, story).then(show => {
      if (!hero.isConnected || !show) return
      show()
      sync()
    }).catch(() => {})
    return () => {}
  }
  const observer = new MutationObserver(sync)
  observer.observe(cover, { childList: true })
  return () => observer.disconnect()
}

export async function preparePicture(slot, story) {
  if (!slot.isConnected) return
  const choices = pictureChoices(story)
  // Prefer the researched photo, then the lightweight timestamp grid.
  // Opening a video stream is a last resort and respects data saving.
  for (const choice of choices) {
    if (!slot.isConnected) return false
    const source = await loadPicture(choice, slot)
    if (source && slot.isConnected) {
      return () => paint(slot, source)
    }
  }
  return false
}
