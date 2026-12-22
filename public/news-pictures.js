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

export async function showPicture(slot, part) {
  for (const { url, id, time } of pictureChoices(part)) {
    if (!slot.isConnected) return
    if (!url && navigator.connection?.saveData) continue
    const key = url || id + '/' + time
    let job = pictures.get(key)
    if (!job) {
      job = (url ? photo(url) : frame(id, time, () => slot.isConnected)).catch(() => null)
      if (pictures.size >= 24) pictures.delete(pictures.keys().next().value)
      pictures.set(key, job)
    }
    const source = await job
    if (!source) {
      if (pictures.get(key) === job) pictures.delete(key)
      continue
    }
    if (!slot.isConnected) return
    const image = source.cloneNode()
    if (url) image.alt = ''
    else image.getContext('2d').drawImage(source, 0, 0)
    slot.replaceChildren(image)
    return true
  }
}
