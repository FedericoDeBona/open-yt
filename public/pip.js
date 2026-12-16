const mode = 'picture-in-picture'

// Only a video ID and a timestamp cross into Safari, never a playback ticket.
export function pipPosition(hash) {
  const match = /^#pip=([\w-]{11})&t=(\d{1,8})$/.exec(hash)
  if (match && Number(match[2]) <= 31_536_000) return { id: match[1], time: Number(match[2]) }
}

// Safari can expose both APIs and send both sets of events for one change.
export function pictureInPicture(video, button, changed, notify, offerSafari) {
  const page = video.ownerDocument
  const standard = () => page.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function'
  const documentPip = page.defaultView?.documentPictureInPicture
  let floating
  const active = () => !!floating || page.pictureInPictureElement === video || video.webkitPresentationMode === mode
  const webkit = () => typeof video.webkitSetPresentationMode === 'function' &&
    typeof video.webkitSupportsPresentationMode === 'function'
  let previous = false, pending, retryStandard = false

  function method() {
    if (video.hidden || !video.readyState || video.error) return
    // Home Screen apps may advertise PiP on the document but reject it on
    // the actual video (WebKit 303885). Recheck after the first frame.
    if (webkit()) {
      if (!video.webkitSupportsPresentationMode(mode)) return offerSafari ? 'safari' : null
      if (!retryStandard || !standard()) return 'webkit'
    }
    if (!retryStandard && offerSafari && documentPip?.requestWindow) return 'window'
    if (standard()) return 'standard'
    if (offerSafari) return 'safari'
  }

  function cancel() {
    clearTimeout(pending)
    pending = null
  }

  function update(event) {
    const on = active()
    if (event?.type === 'emptied') retryStandard = false
    if (on || event?.type === 'emptied' || event?.type === 'error') cancel()
    const action = on ? 'exit' : method()
    button.hidden = !action
    button.setAttribute('aria-pressed', String(on))
    button.title = on ? 'Esci da Picture in Picture' : action === 'safari' ? 'Picture in Picture in Safari' : 'Picture in Picture'
    button.setAttribute('aria-label', action === 'safari' ? button.title : 'Picture in Picture')
    if (previous === on) return
    previous = on
    changed(on)
  }

  // Use Chrome's native PiP window with a fresh position in the installed
  // Mac app. Moving the same video preserves its source and playback clock.
  function attach(win) {
    const parent = video.parentNode
    const next = video.nextSibling
    floating = win
    win.addEventListener('pagehide', () => {
      floating = null
      video.controls = false
      video.style.removeProperty('width')
      video.style.removeProperty('height')
      video.removeAttribute('controlslist')
      parent.insertBefore(video, next)
      update()
    }, { once: true })
    const body = win.document.body
    body.style.cssText = 'margin:0;background:black;overflow:hidden'
    video.controls = true
    video.style.width = '100vw'
    video.style.height = '100vh'
    video.setAttribute('controlslist', 'nodownload nofullscreen noremoteplayback')
    body.append(video)
  }

  async function exit() {
    cancel()
    try {
      if (floating) floating.close()
      else if (video.webkitPresentationMode === mode && webkit()) video.webkitSetPresentationMode('inline')
      else if (page.pictureInPictureElement === video) await page.exitPictureInPicture()
    } catch {
      if (active()) notify('Impossibile chiudere Picture in Picture.')
    }
  }

  button.addEventListener('click', async () => {
    if (active()) return exit()
    const action = method()
    if (!action || pending) return
    if (action === 'safari') return offerSafari()

    // WebKit can silently ignore a presentation request. Confirm the mode
    // even if no event fires or the standard promise never settles.
    const timer = setTimeout(failed, 2500)
    pending = timer
    function failed(error) {
      if (pending !== timer) return
      cancel()
      if (active()) return update()
      if ((action === 'webkit' || action === 'window') && standard()) {
        retryStandard = true
        return notify('Tocca di nuovo Picture in Picture per riprovare.')
      }
      if (offerSafari) return offerSafari()
      if (error?.name === 'NotAllowedError') return notify('Tocca Picture in Picture durante la riproduzione.')
      notify('Il browser non ha aperto Picture in Picture.')
    }
    try {
      if (action === 'window') {
        const win = await documentPip.requestWindow({ width: 448, height: 252, preferInitialWindowPlacement: true })
        if (pending !== timer) return win.close()
        attach(win)
      } else if (action === 'webkit') video.webkitSetPresentationMode(mode)
      else await video.requestPictureInPicture()
      if (active()) update()
    } catch (error) {
      failed(error)
    }
  })
  for (const event of ['loadedmetadata', 'canplay', 'playing', 'emptied', 'error',
    'enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) {
    video.addEventListener(event, update)
  }
  update()
  return { active, exit }
}
