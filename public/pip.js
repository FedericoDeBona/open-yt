const mode = 'picture-in-picture'

// Safari can expose both APIs and send both sets of events for one change.
export function pictureInPicture(video, button, changed, notify) {
  const page = video.ownerDocument
  const standard = () => page.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function'
  const active = () => page.pictureInPictureElement === video || video.webkitPresentationMode === mode
  let previous = false

  function available() {
    if (video.hidden || !video.readyState || video.error) return false
    return standard() || (typeof video.webkitSetPresentationMode === 'function' &&
      typeof video.webkitSupportsPresentationMode === 'function' && video.webkitSupportsPresentationMode(mode))
  }

  function update() {
    const on = active()
    button.hidden = !on && !available()
    button.setAttribute('aria-pressed', String(on))
    button.title = on ? 'Esci da Picture in Picture' : 'Picture in Picture'
    if (previous === on) return
    previous = on
    changed(on)
  }

  async function exit() {
    try {
      if (page.pictureInPictureElement === video) await page.exitPictureInPicture()
      else if (video.webkitPresentationMode === mode) video.webkitSetPresentationMode('inline')
    } catch {
      if (active()) notify('Impossibile chiudere Picture in Picture.')
    }
  }

  button.addEventListener('click', async () => {
    if (active()) return exit()
    // Request directly in the user gesture, before any asynchronous work.
    try {
      if (standard()) await video.requestPictureInPicture()
      else video.webkitSetPresentationMode(mode)
    } catch {
      notify('Picture in Picture non disponibile per questo video.')
    }
  })
  for (const event of ['loadedmetadata', 'canplay', 'emptied', 'error',
    'enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) {
    video.addEventListener(event, update)
  }
  update()
  return { active, exit }
}
