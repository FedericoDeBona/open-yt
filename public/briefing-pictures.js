import { sourcePath, supportedCodecs } from './playback.js'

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
  if (img.naturalWidth >= 240 && img.naturalHeight >= 145) return img
}

export function pictureChoices(story) {
  const choices = []
  const photo = story.parts.find(p => /^\/api\/briefing\/photo\/[\w.-]+$/.test(p.photo))
  const cover = story.cover
  if (/^\/api\/briefing\/cover\/[a-f0-9]{64}$/.test(cover?.url)) choices.push({ url: cover.url })
  if (photo && (!choices.length || cover.subject)) choices.push({ url: photo.photo })
  const { videoId, start, shared } = story.parts[0]
  if (!/^[\w-]{11}$/.test(videoId)) return choices
  if (Number.isFinite(start) && start >= 0) choices.push({ id: videoId, time: start })
  // A roundup thumbnail may describe a completely different event.
  if (!shared) choices.push({ url: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg' })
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
export function mirrorCover(cover, hero, credit) {
  const sync = () => {
    const source = cover.firstElementChild
    if (source) paint(hero, source)
    if (credit) credit.hidden = source?.getAttribute('src') !== credit.dataset.cover
  }
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(cover, { childList: true })
  return () => observer.disconnect()
}

export async function showPicture(slot, story) {
  if (!slot.isConnected) return
  const choices = pictureChoices(story)
  // A contextual image is already resolved during research. Only start a
  // YouTube seek when all relevant external photos have actually failed.
  for (const choice of choices) {
    if (!slot.isConnected) return false
    if (choice.id && navigator.connection?.saveData) continue
    const source = await loadPicture(choice, slot)
    if (source && slot.isConnected) {
      paint(slot, source)
      return true
    }
  }
  return false
}
