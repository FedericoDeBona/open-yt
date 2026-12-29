import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextCountdown, playerControls } from '../public/player-controls.js'

function setup(t, pip, orientPhone) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const elements = new Map()
  function element() {
    const classes = new Set()
    return Object.assign(new EventTarget(), {
      classList: {
        add: name => classes.add(name), remove: name => classes.delete(name),
        toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
        contains: name => classes.has(name)
      },
      setAttribute(name, value) { this[name] = value },
      before() {}, after() {},
      dataset: {}, append() {}, replaceChildren(...children) { this.children = children },
      querySelectorAll: () => [], querySelector: get,
      focus() { document.activeElement = this },
      click() { this.dispatchEvent(new Event('click')) },
      getBoundingClientRect: () => ({ left: 10, width: 400, top: 20, height: 800 })
    })
  }
  function get(name) {
    if (!elements.has(name)) elements.set(name, element())
    return elements.get(name)
  }
  globalThis.document = Object.assign(new EventTarget(), { createElement: element, createElementNS: element, querySelector: get })
  get('meta[name="theme-color"]').content = '#101011'
  const orientation = new EventTarget()
  const touch = { matches: true }
  const reduced = { matches: false }
  globalThis.matchMedia = query => query === '(orientation: landscape)' ? orientation
    : query === '(pointer: coarse)' ? touch : reduced
  globalThis.getComputedStyle = () => ({ borderRadius: '0px' })
  for (const selector of ['#stage', '#watch-rail']) {
    get(selector).animate = () => ({ cancel() {} })
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.matchMedia
    delete globalThis.getComputedStyle
  })
  const rotate = matches => {
    orientation.matches = matches
    orientation.dispatchEvent(Object.assign(new Event('change'), { matches }))
  }
  const media = { currentTime: 30, readyState: 4, paused: false }
  const jump = time => { media.currentTime = time; return true }
  const desktop = Object.assign(new EventTarget(), { matches: false })
  const controls = playerControls(get('#player'), () => media, jump, pip, desktop, orientPhone)
  controls.setMode('video')
  function tap(x, y) {
    get('#surface').dispatchEvent(Object.assign(new Event('click'), { clientX: x, clientY: y, detail: 1 }))
  }
  function finger(x, y, dy = 0, cancelable = true) {
    const surface = get('#surface')
    const point = { identifier: 1, clientX: x, clientY: y }
    const end = { ...point, clientY: y + dy }
    surface.dispatchEvent(Object.assign(new Event('touchstart'), { touches: [point] }))
    surface.dispatchEvent(Object.assign(new Event('touchmove'), { touches: [end] }))
    const up = Object.assign(new Event('touchend', { cancelable }), { touches: [], changedTouches: [end] })
    surface.dispatchEvent(up)
    if (!up.defaultPrevented) tap(x, y + dy)
  }
  return { get, controls, media, tap, finger, rotate, desktop, hidden: () => get('#stage').classList.contains('quiet') }
}

test('fullscreen restores the theme selected after player initialization', t => {
  const { get } = setup(t)
  const theme = get('meta[name="theme-color"]')
  for (const color of ['#eff1f5', '#101011']) {
    theme.content = color
    get('#fullscreen').click()
    assert.equal(theme.content, '#000000')
    get('#fullscreen').click()
    assert.equal(theme.content, color)
  }
})

test('desktop fullscreen preserves cinema mode when the browser exits', t => {
  const { get, desktop, controls } = setup(t)
  desktop.matches = true
  const player = get('#player')
  document.fullscreenEnabled = true
  player.requestFullscreen = () => {
    document.fullscreenElement = player
    document.dispatchEvent(new Event('fullscreenchange'))
  }
  get('#cinema').click()
  get('#fullscreen').click()
  assert.equal(document.fullscreenElement, player)
  assert.ok(player.classList.contains('theater'))
  document.fullscreenElement = null
  document.dispatchEvent(new Event('fullscreenchange'))
  assert.ok(!player.classList.contains('theater'))
  assert.ok(player.classList.contains('cinema'))
  controls.setMode('audio')
  assert.ok(!player.classList.contains('cinema'))
})

test('phone fullscreen follows rotation and returns to portrait when minimized', t => {
  const modes = []
  const { get, controls, rotate } = setup(t, null, mode => modes.push(mode))
  const player = get('#player')
  get('#fullscreen').click()
  assert.equal(modes.at(-1), 'landscape')
  rotate(true)
  assert.ok(player.classList.contains('theater'))
  rotate(false)
  assert.ok(!player.classList.contains('theater'))
  rotate(true)
  player.classList.add('floating')
  controls.reset()
  assert.equal(modes.at(-1), 'portrait')
  assert.ok(!player.classList.contains('theater'))
})

test('reload fills the viewport until a gesture can finish native fullscreen', t => {
  const { get, controls } = setup(t)
  const player = get('#player')
  let requests = 0
  document.fullscreenEnabled = true
  player.requestFullscreen = () => {
    if (++requests === 1) throw new Error('Gesture required')
    document.fullscreenElement = player
    document.dispatchEvent(new Event('fullscreenchange'))
  }
  controls.restoreFullscreen()
  assert.ok(player.classList.contains('theater'))
  assert.ok(controls.completeFullscreen())
  assert.equal(document.fullscreenElement, player)
  assert.equal(controls.completeFullscreen(), false)
  assert.equal(requests, 2)
})

test('prefixed WebKit element fullscreen exits even if the player was minimized during entry', t => {
  const { get, controls } = setup(t)
  const player = get('#player')
  document.webkitFullscreenEnabled = true
  let requests = 0, exits = 0
  player.webkitRequestFullscreen = () => { requests++ }
  document.webkitExitFullscreen = () => { exits++ }
  get('#fullscreen').click()
  assert.equal(requests, 1)
  player.classList.add('floating')
  controls.reset()
  document.webkitFullscreenElement = player
  document.dispatchEvent(new Event('webkitfullscreenchange'))
  assert.equal(exits, 1)
  assert.ok(!player.classList.contains('theater'))
})

test('rotation leaves PiP alone, but an explicit fullscreen request exits PiP', t => {
  let exits = 0
  const { get, rotate } = setup(t, { active: () => true, exit: () => exits++ })
  rotate(true)
  assert.equal(exits, 0)
  assert.ok(!get('#player').classList.contains('theater'))
  get('#fullscreen').click()
  assert.equal(exits, 1)
  assert.ok(get('#player').classList.contains('theater'))
})

test('mobile taps toggle controls without pausing, and only playing video hides them on idle', t => {
  const { get, hidden, controls, media, tap } = setup(t)
  const toggle = t.mock.fn()
  get('[data-toggle]').addEventListener('click', toggle)
  tap(210)
  assert.ok(hidden())
  t.mock.timers.tick(500)
  tap(210)
  assert.ok(!hidden())
  assert.equal(toggle.mock.callCount(), 0)
  t.mock.timers.tick(4000)
  assert.ok(hidden())
  media.paused = true
  controls.reveal()
  t.mock.timers.tick(4000)
  assert.ok(!hidden())
  media.paused = false
  controls.setMode('audio')
  t.mock.timers.tick(4000)
  assert.ok(!hidden())
})

test('touchend seeks without a click and ignores compatibility clicks and swipes', t => {
  const { finger, media } = setup(t)
  finger(365, 100, 8)
  t.mock.timers.tick(320)
  finger(365, 100, 8, false)
  assert.equal(media.currentTime, 35)
  // The decoder has not reached the first target yet.
  media.currentTime = 30
  media.seeking = true
  finger(365, 100)
  assert.equal(media.currentTime, 40)
  finger(365, 100, 60)
  finger(365, 100)
  assert.equal(media.currentTime, 40)
})

test('touch gestures respect the hidden overlay, rotation and audio mode', t => {
  const { finger, media, get, controls, hidden } = setup(t)
  get('#fullscreen').click()
  t.mock.timers.tick(3000)
  assert.ok(hidden())
  finger(210, 740)
  finger(210, 740)
  assert.equal(media.currentTime, 35)
  finger(210, 70)
  finger(210, 70)
  assert.equal(media.currentTime, 30)
  controls.setMode('audio')
  finger(380, 100)
  finger(380, 100)
  assert.equal(media.currentTime, 30)
})

test('desktop video clicks pause and resume, while a double click leaves playback unchanged', t => {
  const { get, desktop, media } = setup(t)
  desktop.matches = true
  desktop.dispatchEvent(new Event('change'))
  const surface = get('#surface')
  const click = detail => surface.dispatchEvent(Object.assign(new Event('click'), { detail, pointerType: 'mouse' }))
  let toggles = 0
  get('[data-toggle]').addEventListener('click', () => {
    toggles++
    media.paused = !media.paused
  })
  click(1)
  t.mock.timers.tick(300)
  assert.equal(media.paused, true)
  click(1)
  t.mock.timers.tick(300)
  assert.equal(media.paused, false)
  click(1)
  t.mock.timers.tick(100)
  click(2)
  t.mock.timers.tick(300)
  assert.equal(toggles, 2)
  click(0)
  assert.equal(media.paused, true)
})

test('settings stay open during playback and dismiss on outside tap or reset', t => {
  const { get, controls, tap, hidden } = setup(t)
  const gear = get('#player-settings')
  const panel = get('#playback-settings')
  gear.click()
  t.mock.timers.tick(3500)
  assert.ok(!hidden() && !panel.hidden)
  tap(210)
  assert.ok(!hidden() && panel.hidden)
  gear.click()
  controls.reset()
  assert.equal(gear['aria-expanded'], 'false')
  assert.ok(panel.hidden)
})

test('chapter menu opens directly and seeks even when reselecting the current chapter', t => {
  const { get, controls, media } = setup(t)
  const trigger = get('#chapters')
  const choices = get('#setting-choices')
  const update = controls.setting(trigger, [[0, 'Intro'], [20, 'Demo']], time => { media.currentTime = time })
  update(0)
  trigger.click()
  assert.equal(trigger['aria-expanded'], 'true')
  assert.equal(get('#player-settings')['aria-expanded'], 'false')
  update(20)
  assert.equal(choices.children[1]['aria-pressed'], 'true')
  choices.children[1].click()
  assert.equal(media.currentTime, 20)
  assert.equal(document.activeElement, trigger)
  assert.ok(get('#playback-settings').hidden)
  trigger.click()
  get('#settings-back').click()
  assert.ok(get('#playback-settings').hidden)
  assert.equal(trigger['aria-expanded'], 'false')
})

test('playback choices highlight the current value and only apply on confirmation', t => {
  const { get, controls } = setup(t)
  const gear = get('#player-settings')
  const menu = get('#playback-settings')
  const choices = get('#setting-choices')
  const speed = get('#speed')
  let rate = 1
  const update = controls.setting(speed, [[1, '1×', '1× · Normale'], [1.25, '1,25×']], value => { rate = value })
  update(rate)
  gear.click()
  speed.click()
  assert.equal(choices.children[0].textContent, '1× · Normale')
  assert.equal(choices.children[0]['aria-pressed'], 'true')
  get('#settings-back').click()
  assert.equal(document.activeElement, speed)
  assert.equal(rate, 1)
  assert.equal(menu.hidden, false)
  speed.click()
  choices.children[1].click()
  assert.equal(rate, 1.25)
  assert.equal(menu.hidden, true)
  assert.equal(document.activeElement, gear)
  assert.ok(!menu.classList.contains('choosing'))
})

function setupCountdown(t, hidden = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const panel = new EventTarget()
  panel.ownerDocument = Object.assign(new EventTarget(), { hidden })
  const parts = new Map()
  panel.hidden = true
  panel.querySelector = selector => {
    if (!parts.has(selector)) parts.set(selector, new EventTarget())
    return parts.get(selector)
  }
  const advance = t.mock.fn()
  const render = t.mock.fn()
  const countdown = nextCountdown(panel, advance, render)
  countdown.start({ title: 'Secondo video' })
  return { countdown, advance, render, page: panel.ownerDocument, get: panel.querySelector }
}

test('the next video starts once after five seconds even if the tab skips ticks', t => {
  const { countdown, advance, render, get } = setupCountdown(t)
  assert.equal(get('[role=timer] span').textContent, 5)
  t.mock.timers.tick(3100)
  assert.equal(get('[role=timer] span').textContent, 2)
  const replacement = { id: 'b', title: 'Nuovo prossimo', author: 'Canale B' }
  countdown.update(replacement)
  assert.equal(render.mock.calls.at(-1).arguments[0], replacement)
  t.mock.timers.tick(1899)
  assert.equal(advance.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.equal(countdown.active, false)
  assert.equal(advance.mock.callCount(), 1)
})

test('staying cancels just this transition and immediate play never advances twice', t => {
  const { countdown, advance, get } = setupCountdown(t)
  t.mock.timers.tick(1000)
  get('#stay-here').dispatchEvent(new Event('click'))
  assert.equal(countdown.active, false)
  t.mock.timers.tick(6000)
  assert.equal(advance.mock.callCount(), 0)
  countdown.start({ title: 'Secondo video' })
  get('#play-next').dispatchEvent(new Event('click'))
  assert.equal(countdown.active, false)
  assert.equal(advance.mock.callCount(), 1)
  t.mock.timers.tick(6000)
  assert.equal(advance.mock.callCount(), 1)
})

test('losing the next item or leaving the finished video cancels the pending advance', t => {
  const { countdown, advance } = setupCountdown(t)
  countdown.update(null)
  assert.equal(countdown.active, false)
  t.mock.timers.tick(5000)
  countdown.start({ title: 'Altro video' })
  countdown.cancel()
  t.mock.timers.tick(5000)
  assert.equal(advance.mock.callCount(), 0)
})

test('a locked screen advances synchronously without rendering or waiting for timers', t => {
  const { countdown, advance, render } = setupCountdown(t, true)
  assert.equal(advance.mock.callCount(), 1)
  assert.equal(render.mock.callCount(), 0)
  assert.equal(countdown.active, false)
  t.mock.timers.tick(10000)
  assert.equal(advance.mock.callCount(), 1)
})

test('locking during the preview advances once and respects a cancelled countdown', t => {
  const { countdown, advance, page } = setupCountdown(t)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(advance.mock.callCount(), 1)
  t.mock.timers.tick(5000)
  page.hidden = false
  countdown.start({ title: 'Altro video' })
  countdown.cancel()
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(advance.mock.callCount(), 1)
})

test('minimizing into the audio bar finishes only an active preview and cancels its timer', t => {
  const { countdown, advance } = setupCountdown(t)
  countdown.play()
  assert.equal(countdown.active, false)
  assert.equal(advance.mock.callCount(), 1)
  countdown.play()
  t.mock.timers.tick(5000)
  assert.equal(advance.mock.callCount(), 1)
})
