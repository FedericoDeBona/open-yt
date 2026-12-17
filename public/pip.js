const mode = 'picture-in-picture'

// Only a video ID and a timestamp cross into Safari, never a playback ticket.
export function pipPosition(hash) {
  const match = /^#pip=([\w-]{11})&t=(\d{1,8})$/.exec(hash)
  if (match && Number(match[2]) <= 31_536_000) return { id: match[1], time: Number(match[2]) }
}

// Safari can expose both APIs and send both sets of events for one change.
export function pictureInPicture(video, buttons, changed, notify, { desktop, offerSafari }) {
  const page = video.ownerDocument
  const standard = () => page.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function'
  const documentPip = page.defaultView?.documentPictureInPicture
  let floating
  const active = () => !!floating || page.pictureInPictureElement === video || video.webkitPresentationMode === mode
  const webkit = () => typeof video.webkitSetPresentationMode === 'function' &&
    typeof video.webkitSupportsPresentationMode === 'function'
  const canOpenWindow = () => (desktop.matches || offerSafari) && documentPip?.requestWindow
  const safariShortcut = () => desktop.matches && offerSafari && webkit()
  let previous = false, pending, retry

  function method() {
    if (video.hidden || !video.readyState || video.error) return
    // Home Screen apps may advertise PiP on the document but reject it on
    // the actual video (WebKit 303885). Recheck after the first frame.
    if (webkit()) {
      if (!video.webkitSupportsPresentationMode(mode)) return offerSafari ? 'safari' : null
      if (retry !== 'standard' || !standard()) return 'webkit'
    }
    // Let the browser own the frame, aspect ratio and resize handles.
    if (standard() && (retry !== 'window' || !canOpenWindow())) return 'standard'
    if (canOpenWindow()) return 'window'
    if (offerSafari) return 'safari'
  }

  function cancel() {
    clearTimeout(pending)
    pending = null
  }

  function update(event) {
    const on = active()
    if (event?.type === 'emptied') retry = null
    if (on || event?.type === 'emptied' || event?.type === 'error') cancel()
    const action = on ? 'exit' : method()
    for (const button of buttons) {
      button.hidden = !action
      button.setAttribute('aria-pressed', String(on))
      button.title = on ? 'Esci da Picture in Picture' : action === 'safari' ? 'Picture in Picture in Safari' : 'Picture in Picture'
      button.setAttribute('aria-label', action === 'safari' ? button.title : 'Picture in Picture')
      if (safariShortcut() && action !== 'safari') button.title += ' · ⌥ + clic per aprire in Safari'
    }
    if (previous === on) return
    previous = on
    changed(on)
  }

  // Moving the same video into Document PiP preserves its source and clock.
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

  async function toggle(event) {
    // A Dock web app can enter native PiP even if macOS ignores a resize drag.
    if (event.altKey && safariShortcut()) {
      if (active()) exit()
      return offerSafari()
    }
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
      if (action === 'webkit' && standard()) retry = 'standard'
      else if (action === 'standard' && !webkit() && canOpenWindow()) retry = 'window'
      else retry = null
      if (retry) {
        return notify('Tocca di nuovo Picture in Picture per riprovare.')
      }
      if (offerSafari) return offerSafari()
      if (error?.name === 'NotAllowedError') return notify('Tocca Picture in Picture durante la riproduzione.')
      notify('Il browser non ha aperto Picture in Picture.')
    }
    try {
      if (action === 'window') {
        const win = await documentPip.requestWindow()
        if (pending !== timer) return win.close()
        attach(win)
      } else if (action === 'webkit') video.webkitSetPresentationMode(mode)
      else await video.requestPictureInPicture()
      if (active()) update()
    } catch (error) {
      failed(error)
    }
  }
  for (const button of buttons) button.addEventListener('click', toggle)
  for (const event of ['loadedmetadata', 'canplay', 'playing', 'emptied', 'error',
    'enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) {
    video.addEventListener(event, update)
  }
  update()
  return { active, exit }
}
