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

// Measure edge detail at card size. A high-resolution file can still
// contain a blurry scene between a sharp channel banner and subtitles.
export function hasDetail(data, width, height) {
  const gray = new Float32Array(width * height)
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = (data[j] + 2 * data[j + 1] + data[j + 2]) * data[j + 3] / 1020
  }
  // Mean squared Laplacian, excluding the borders of the crop.
  let energy = 0
  for (let y = 5; y < height - 5; y++) {
    for (let i = y * width + 5; i < (y + 1) * width - 5; i++) {
      const edge = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width]
      energy += edge * edge
    }
  }
  return energy > 45 * (width - 10) * (height - 10)
}

function verticalClip(image) {
  const aspect = (image.naturalWidth || image.width) / (image.naturalHeight || image.height)
  return aspect < 0.6 && (image.tagName === 'CANVAS' || image.src.startsWith('https://i.ytimg.com/'))
}

function usable(image) {
  const w = image.naturalWidth || image.width
  const h = image.naturalHeight || image.height
  const sample = document.createElement('canvas')
  const width = sample.width = 240
  const height = sample.height = verticalClip(image) ? 112 : 135
  const scale = Math.max(width / w, height / h)
  const top = verticalClip(image) ? 0.195 : h > w ? 0.24 : 0.5
  const ctx = sample.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, (width - w * scale) / 2, (height - h * scale) * top, w * scale, h * scale)
  return hasDetail(ctx.getImageData(0, 0, width, height).data, width, height)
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
  if (verticalClip(source)) image.classList.add('vertical-clip')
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
