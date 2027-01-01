import { sourcePath, supportedCodecs } from './playback.js'

// Reuse decoded pictures across filter changes. Keep video elements alive
// only long enough to seek to one frame, without playing or recording history.
const pictures = new Map()
const waiting = []
let busy = 0

export function frameTime(time, end, duration) {
  const stop = Math.min(end ?? duration, duration)
  if (stop > time) return time + Math.min(6, (stop - time) * 0.4)
}

export function largeEnough(width, height) {
  return width >= 640 && height >= 360
}

async function frame({ id, time, end, short }, connected) {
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
        const seek = frameTime(time, end, video.duration)
        if (!connected() || seek === undefined || !largeEnough(video.videoWidth, video.videoHeight)) return reject()
        video.currentTime = seek
      }
      video.onseeked = resolve
      video.src = sourcePath(ticket, id, 'visual', false, 0, supportedCodecs(video, video).visual, short ? 1920 : 1080)
    })
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1280 / video.videoWidth, 1920 / video.videoHeight)
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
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
// placeholder. Cross-origin thumbnails are loaded with CORS for sampling.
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

async function photo(url) {
  const img = new Image()
  img.referrerPolicy = 'no-referrer'
  img.crossOrigin = 'anonymous'
  img.src = url
  await img.decode()
  if (largeEnough(img.naturalWidth, img.naturalHeight) && usable(img)) return img
}

export function pictureChoices(story) {
  const choices = []
  const cover = story.cover
  if (/^\/api\/briefing\/cover\/[a-f0-9]{64}$/.test(cover?.url)) choices.push({ url: cover.url })
  const parts = story.parts.filter(p => /^[\w-]{11}$/.test(p.videoId))
  // Prefer a dedicated recording over a newer mention in a roundup.
  const dedicated = !parts[0]?.excerpt && parts.find(p => p.shared === false)
  const part = dedicated || parts[0]
  if (!part) return choices
  const { videoId, video, start, end } = part
  const short = video?.short || video?.duration <= 180
  if (dedicated) {
    const base = 'https://i.ytimg.com/vi/' + videoId + '/'
    // Original aspect ratio avoids the side bars baked into 16:9 thumbnails.
    if (short) choices.push({ url: base + 'oar2.jpg' })
    if (!video?.short) choices.push({ url: base + 'maxresdefault.jpg' })
  }
  if (Number.isFinite(start) && start >= 0) {
    choices.push({ id: videoId, time: start, ...(end > start && { end }), ...(short && { short: true }) })
  }
  return choices
}

function loadPicture(choice, slot) {
  const { url, id, time, end, short } = choice
  const key = url || [id, time, end, short].join('/')
  let entry = pictures.get(key)
  if (!entry) {
    const slots = new Set()
    const connected = () => [...slots].some(target => target.isConnected)
    slots.add(slot)
    async function load() {
      if (url) return photo(url)
      if (connected() && !navigator.connection?.saveData) return frame(choice, connected)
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
  const aspect = (source.naturalWidth || source.width) / (source.naturalHeight || source.height)
  if (aspect < 1) image.classList.add('portrait')
  if (aspect < 0.6 && (source.tagName === 'CANVAS' || source.src.startsWith('https://i.ytimg.com/'))) {
    image.classList.add('vertical-clip')
  }
  slot.replaceChildren(image)
}

export function mirrorCover(cover, hero, credit, story) {
  const picture = cover || hero
  const sync = () => {
    const source = picture.firstElementChild
    if (cover && source) paint(hero, source)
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
