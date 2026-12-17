import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pictureInPicture, pipPosition } from '../public/pip.js'

function setup(offerSafari, defaultView, desktop = false) {
  const page = { defaultView }
  const video = Object.assign(new EventTarget(), { ownerDocument: page, readyState: 0 })
  const makeButton = () => Object.assign(new EventTarget(), {
    setAttribute(name, value) { this[name] = value },
    click() { this.dispatchEvent(new Event('click')) }
  })
  const button = makeButton(), mini = makeButton()
  const changes = [], messages = []
  const pip = pictureInPicture(video, [button, mini], on => changes.push(on), text => messages.push(text), {
    desktop: { matches: desktop }, offerSafari
  })
  function load() {
    video.readyState = 1
    video.dispatchEvent(new Event('loadedmetadata'))
  }
  return { page, video, button, mini, changes, messages, pip, load }
}

test('PiP waits for metadata and an enabled API, and disappears when the source is removed', () => {
  const { page, video, button, mini, load } = setup()
  assert.ok(mini.hidden)
  assert.ok(button.hidden)
  load()
  assert.ok(button.hidden)
  video.requestPictureInPicture = async () => {}
  page.pictureInPictureEnabled = false
  load()
  assert.ok(button.hidden)
  page.pictureInPictureEnabled = true
  load()
  assert.equal(button.hidden, false)
  assert.equal(mini.hidden, false)
  video.readyState = 0
  video.dispatchEvent(new Event('emptied'))
  assert.ok(button.hidden)
  assert.ok(mini.hidden)
})

test('standard PiP starts in the click gesture and reflects system changes only once', async () => {
  const { page, video, button, changes, pip, load } = setup()
  page.pictureInPictureEnabled = true
  let requested = false
  video.requestPictureInPicture = async () => { requested = true }
  page.exitPictureInPicture = async () => {
    page.pictureInPictureElement = null
    video.dispatchEvent(new Event('leavepictureinpicture'))
  }
  load()
  button.click()
  assert.ok(requested)
  assert.equal(button['aria-pressed'], 'false')
  page.pictureInPictureElement = video
  video.dispatchEvent(new Event('enterpictureinpicture'))
  video.dispatchEvent(new Event('webkitpresentationmodechanged'))
  assert.equal(button['aria-pressed'], 'true')
  assert.ok(pip.active())
  await page.exitPictureInPicture()
  assert.deepEqual(changes, [true, false])
  assert.equal(button['aria-pressed'], 'false')
  page.pictureInPictureElement = new EventTarget()
  await pip.exit()
  assert.ok(page.pictureInPictureElement)
})

test('Safari checks support on the current video and toggles the native presentation mode', () => {
  const { video, button, changes, load } = setup()
  video.webkitSetPresentationMode = mode => {
    video.webkitPresentationMode = mode
    video.dispatchEvent(new Event('webkitpresentationmodechanged'))
  }
  video.webkitSupportsPresentationMode = () => false
  load()
  assert.ok(button.hidden)
  video.webkitSupportsPresentationMode = mode => mode === 'picture-in-picture'
  video.dispatchEvent(new Event('canplay'))
  assert.equal(button.hidden, false)
  button.click()
  assert.equal(video.webkitPresentationMode, 'picture-in-picture')
  button.click()
  assert.equal(video.webkitPresentationMode, 'inline')
  assert.deepEqual(changes, [true, false])
})

test('Option-click in the Safari Dock app offers the same video in Safari, including from active PiP', () => {
  let offers = 0
  const { video, mini, button, pip, load } = setup(() => offers++, {}, true)
  video.webkitSupportsPresentationMode = () => true
  video.webkitSetPresentationMode = mode => {
    video.webkitPresentationMode = mode
    video.dispatchEvent(new Event('webkitpresentationmodechanged'))
  }
  load()
  assert.match(mini.title, /⌥/)
  mini.dispatchEvent(Object.assign(new Event('click'), { altKey: true }))
  assert.equal(offers, 1)
  assert.equal(pip.active(), false)
  button.click()
  assert.ok(pip.active())
  button.dispatchEvent(Object.assign(new Event('click'), { altKey: true }))
  assert.equal(offers, 2)
  assert.equal(video.webkitPresentationMode, 'inline')
})

test('a denied request leaves the inline player active and gives feedback', async () => {
  const { page, video, button, changes, messages, load } = setup()
  page.pictureInPictureEnabled = true
  video.requestPictureInPicture = async () => { throw new DOMException('Denied', 'NotAllowedError') }
  load()
  button.click()
  await Promise.resolve()
  assert.deepEqual(changes, [])
  assert.equal(button['aria-pressed'], 'false')
  assert.match(messages[0], /Picture in Picture/)
})

test('Home Screen app checks the video even when the document claims to support PiP', () => {
  let offers = 0, requests = 0
  const { page, video, button, changes, messages, load } = setup(() => offers++)
  page.pictureInPictureEnabled = true
  video.requestPictureInPicture = () => { requests++ }
  video.webkitSupportsPresentationMode = () => false
  video.webkitSetPresentationMode = mode => {
    video.webkitPresentationMode = mode
    video.dispatchEvent(new Event('webkitpresentationmodechanged'))
  }
  load()
  assert.match(button.title, /Safari/)
  button.click()
  assert.equal(offers, 1)
  assert.deepEqual(messages, [])
  video.webkitSupportsPresentationMode = () => true
  video.dispatchEvent(new Event('playing'))
  button.click()
  assert.deepEqual(changes, [true])
  assert.equal(requests, 0)
})

test('a silent presentation request can be retried with a fresh gesture using the standard API', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { page, video, button, changes, messages, load } = setup()
  page.pictureInPictureEnabled = true
  video.webkitSupportsPresentationMode = () => true
  video.webkitSetPresentationMode = () => {}
  video.requestPictureInPicture = () => {
    page.pictureInPictureElement = video
    video.dispatchEvent(new Event('enterpictureinpicture'))
  }
  load()
  button.click()
  t.mock.timers.tick(2600)
  assert.equal(messages.length, 1)
  button.click()
  assert.deepEqual(changes, [true])
  t.mock.timers.tick(3000)
  assert.equal(messages.length, 1)
})

test('a stalled request offers Safari only for the current video', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let offers = 0
  const { page, video, button, load } = setup(() => offers++)
  page.pictureInPictureEnabled = true
  video.requestPictureInPicture = () => new Promise(() => {})
  load()
  button.click()
  video.dispatchEvent(new Event('emptied'))
  t.mock.timers.tick(3000)
  assert.equal(offers, 0)
  load()
  button.click()
  t.mock.timers.tick(3000)
  assert.equal(offers, 1)
})

test('without video PiP, installed Chrome can move the video into Document PiP and restore it', async () => {
  const win = Object.assign(new EventTarget(), {
    document: { body: { style: {}, append(child) { this.child = child } } },
    close() { this.dispatchEvent(new Event('pagehide')) }
  })
  const { video, button, pip, changes, load } = setup(() => {}, {
    documentPictureInPicture: { requestWindow: async () => win }
  })
  const next = {}
  let restored
  Object.assign(video, {
    style: { removeProperty() {} }, setAttribute() {}, removeAttribute() {},
    parentNode: { insertBefore(child, target) { restored = [child, target] } }, nextSibling: next
  })
  load()
  button.click()
  await Promise.resolve()
  assert.equal(win.document.body.child, video)
  assert.ok(video.controls)
  assert.ok(pip.active())
  await pip.exit()
  assert.equal(restored[0], video)
  assert.equal(restored[1], next)
  assert.equal(video.controls, false)
  assert.deepEqual(changes, [true, false])
})

test('both desktop buttons prefer native video PiP even in installed apps', async () => {
  let windows = 0
  const { page, video, button, mini, changes, load } = setup(() => assert.fail('Unexpected Safari prompt'), {
    documentPictureInPicture: { requestWindow() { windows++ } }
  }, true)
  page.pictureInPictureEnabled = true
  video.requestPictureInPicture = () => {
    page.pictureInPictureElement = video
    video.dispatchEvent(new Event('enterpictureinpicture'))
  }
  page.exitPictureInPicture = () => {
    page.pictureInPictureElement = null
    video.dispatchEvent(new Event('leavepictureinpicture'))
  }
  load()
  for (const [open, close] of [[mini, button], [button, mini]]) {
    open.click()
    assert.equal(page.pictureInPictureElement, video)
    assert.equal(close['aria-pressed'], 'true')
    close.click()
    assert.equal(open['aria-pressed'], 'false')
  }
  assert.equal(windows, 0)
  assert.deepEqual(changes, [true, false, true, false])
})

test('Document PiP is a fallback on the next gesture, limited to the failed video', async () => {
  let requests = 0, windows = 0
  const { page, video, mini, button, load, messages } = setup(null, {
    documentPictureInPicture: { requestWindow() {
      windows++
      return new Promise(() => {})
    } }
  }, true)
  page.pictureInPictureEnabled = true
  video.requestPictureInPicture = async () => { requests++; throw new Error('Unavailable') }
  load()
  mini.click()
  await Promise.resolve()
  assert.match(messages[0], /riprovare/)
  assert.equal(windows, 0)
  button.click()
  assert.equal(windows, 1)
  video.dispatchEvent(new Event('emptied'))
  load()
  mini.click()
  await Promise.resolve()
  assert.equal(requests, 2)
  assert.equal(windows, 1)
})

test('Safari resume link accepts only a video ID and a bounded position', () => {
  assert.deepEqual(pipPosition('#pip=abc_-012345&t=1168'), { id: 'abc_-012345', time: 1168 })
  for (const hash of ['', '#pip=bad&t=2', '#pip=abc_-012345&t=-1', '#pip=abc_-012345&t=99999999',
    '#pip=abc_-012345&t=4&next=https://example.com']) assert.equal(pipPosition(hash), undefined)
})
