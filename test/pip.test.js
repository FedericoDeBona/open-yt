import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pictureInPicture } from '../public/pip.js'

function setup() {
  const page = {}
  const video = Object.assign(new EventTarget(), { ownerDocument: page, readyState: 0 })
  const button = Object.assign(new EventTarget(), {
    setAttribute(name, value) { this[name] = value },
    click() { this.dispatchEvent(new Event('click')) }
  })
  const changes = [], messages = []
  const pip = pictureInPicture(video, button, on => changes.push(on), text => messages.push(text))
  function load() {
    video.readyState = 1
    video.dispatchEvent(new Event('loadedmetadata'))
  }
  return { page, video, button, changes, messages, pip, load }
}

test('PiP waits for metadata and an enabled API, and disappears when the source is removed', () => {
  const { page, video, button, load } = setup()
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
  video.readyState = 0
  video.dispatchEvent(new Event('emptied'))
  assert.ok(button.hidden)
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
