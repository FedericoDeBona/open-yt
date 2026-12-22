import { sourcePath, supportedCodecs } from './playback.js'
import { newsVideoAllowed } from './news-quality.js'

// Reuse decoded pictures across filter changes. Keep video elements alive
// only long enough to seek to one frame, without playing or recording history.
const pictures = new Map()
const waiting = []
let busy = 0

async function frame(id, time, connected) {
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
        video.currentTime = Math.min(video.duration - 0.1, time + 3)
      }
      video.onseeked = resolve
      video.src = sourcePath(ticket, id, 'visual', false, 0, supportedCodecs(video, video).visual, 480)
    })
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(854, video.videoWidth)
    canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth)
    if (!canvas.width || !canvas.height || canvas.height > 1200) return
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    clearTimeout(timer)
    video.onloadedmetadata = video.onseeked = video.onerror = null
    video.removeAttribute('src')
    video.load()
    if (waiting.length) waiting.shift()()
    else busy--
  }
}

async function photo(url) {
  const img = new Image()
  img.referrerPolicy = 'no-referrer'
  img.src = url
  await img.decode()
  if (img.naturalWidth >= 300 && img.naturalHeight >= 145) return img
}

export function pictureChoices(part) {
  const choices = []
  if (/^\/api\/news\/photo\/[\w-]+\/\d+$/.test(part.photo)) choices.push({ url: part.photo })
  const { videoId, imageTime } = part.clip
  const video = videoId ? part.videos.find(v => v.id === videoId) : part.videos[0]
  if (!newsVideoAllowed(video) || !/^[\w-]{11}$/.test(video.id)) return choices
  if (videoId && Number.isInteger(imageTime) && imageTime >= 0 && imageTime < video.duration) {
    choices.push({ id: videoId, time: imageTime })
  }
  // The cover of a roundup cannot illustrate every story mentioned in it.
  if (!part.shared) choices.push({ url: 'https://i.ytimg.com/vi/' + video.id + '/hqdefault.jpg' })
  return choices
}

function loadPicture({ url, id, time }, slot) {
  const key = url || id + '/' + time
  let entry = pictures.get(key)
  if (!entry) {
    const slots = new Set()
    const connected = () => [...slots].some(target => target.isConnected)
    slots.add(slot)
    const job = url ? photo(url) : frame(id, time, connected)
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
  slot.replaceChildren(image)
}

// Mirror the visible cover, including a frame that finishes while reading.
// A second video seek or publisher request is unnecessary.
export function mirrorCover(cover, hero) {
  const sync = () => {
    if (cover.firstElementChild) paint(hero, cover.firstElementChild)
  }
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(cover, { childList: true })
  return () => observer.disconnect()
}

export async function showPicture(slot, part) {
  if (!slot.isConnected) return
  const choices = pictureChoices(part)
  // Prefer a decoded cover immediately on returning to a topic, even if a
  // higher priority source was unavailable on the previous visit.
  for (const { url, id, time } of choices) {
    const source = pictures.get(url || id + '/' + time)?.source
    if (source) {
      paint(slot, source)
      return true
    }
  }
  const thumb = choices.find(c => c.url?.startsWith('https://i.ytimg.com/'))
  const article = choices.find(c => c.url?.startsWith('/api/'))
  const video = !navigator.connection?.saveData && choices.find(c => c.id)
  // Paint the first usable result, then upgrade to a more specific one.
  // Never wait on a slow frame before showing a single-topic thumbnail.
  let priority = 0
  async function display(choice, rank) {
    if (!choice || !slot.isConnected || priority >= rank) return false
    const source = await loadPicture(choice, slot)
    if (!source || !slot.isConnected || priority >= rank) return false
    priority = rank
    paint(slot, source)
    return true
  }
  const quick = display(thumb, 1)
  const publisher = display(article, 3)
  // Roundups have no safe generic thumbnail. Give the publisher a head
  // start, then allow a frame in parallel if it is still pending.
  if (article && video && !thumb) {
    let timer
    await Promise.race([publisher, new Promise(resolve => { timer = setTimeout(resolve, 800) })])
    clearTimeout(timer)
  } else if (article) await publisher
  await Promise.all([quick, publisher, display(video, 2)])
  return priority > 0
}
