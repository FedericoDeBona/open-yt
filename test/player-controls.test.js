import { test } from 'node:test'
import assert from 'node:assert/strict'
import { playerControls } from '../public/player-controls.js'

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
      before(el) { this.previous = el }, after(el) { this.next = el },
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
  get('meta[name="theme-color"]').content = '#091215'
  const orientation = new EventTarget()
  const touch = { matches: true }
  const reduced = { matches: false }
  globalThis.matchMedia = query => query === '(orientation: landscape)' ? orientation
    : query === '(pointer: coarse)' ? touch : reduced
  globalThis.getComputedStyle = () => ({ borderRadius: get('#player').classList.contains('cinema') ? '0px' : '23px' })
  const transitions = [], rails = []
  const recordAnimation = list => (frames, options) => {
    const motion = { frames, options, cancel() { this.cancelled = true } }
    list.push(motion)
    return motion
  }
  get('#stage').animate = recordAnimation(transitions)
  get('#watch-rail').animate = recordAnimation(rails)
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
  return { get, controls, media, tap, finger, rotate, touch, desktop, reduced, transitions, rails, hidden: () => get('#stage').classList.contains('quiet') }
}

test('settings move to the desktop toolbar and back to the phone header on resize', t => {
  const { get, desktop } = setup(t)
  const gear = get('#player-settings')
  const menu = get('#playback-settings')
  desktop.matches = true
  desktop.dispatchEvent(new Event('change'))
  assert.equal(get('#pip').previous, gear)
  assert.equal(get('#timeline').next, menu)
  gear.click()
  assert.equal(menu.hidden, false)
  desktop.matches = false
  desktop.dispatchEvent(new Event('change'))
  assert.equal(menu.hidden, true)
  assert.equal(get('#player-mode').next, gear)
  assert.equal(get('.player-top').next, menu)
})

test('resume hides controls quickly even after Tab, but respects pause and open settings', t => {
  const { get, controls, hidden, media } = setup(t)
  get('#player').dispatchEvent(Object.assign(new Event('keydown'), { key: 'Tab' }))
  controls.resumed()
  t.mock.timers.tick(500)
  assert.ok(hidden())
  controls.reveal()
  t.mock.timers.tick(600)
  assert.ok(!hidden())
  controls.resumed()
  media.paused = true
  t.mock.timers.tick(600)
  assert.ok(!hidden())
  media.paused = false
  get('#player-settings').click()
  controls.resumed()
  t.mock.timers.tick(600)
  assert.ok(!hidden())
})

test('cinema animates the video and rail on user toggles only and can reverse immediately', t => {
  const { get, controls, desktop, reduced, transitions, rails } = setup(t)
  desktop.matches = true
  const player = get('#player')
  get('#stage').getBoundingClientRect = () => player.classList.contains('cinema')
    ? { left: 0, top: 68, width: 1440, height: 720 }
    : { left: 30, top: 90, width: 910, height: 512 }
  controls.setCinema(true)
  assert.equal(transitions.length, 0)
  get('#cinema').click()
  assert.equal(transitions[0].frames[0].width, '1440px')
  assert.equal(transitions[0].frames[1].height, '512px')
  assert.equal(transitions[0].frames[0].marginTop, '-22px')
  get('#cinema').click()
  assert.ok(transitions[0].cancelled && rails[0].cancelled)
  assert.equal(transitions[1].frames[1].width, '1440px')
  reduced.matches = true
  get('#cinema').click()
  assert.ok(transitions[1].cancelled && rails[1].cancelled)
  assert.equal(transitions.length, 2)
  assert.equal(rails.length, 2)
})

test('desktop keeps the full frame until native exit and cancels any cinema animation', t => {
  const { get, desktop, transitions, rails } = setup(t)
  desktop.matches = true
  const player = get('#player')
  const button = get('#fullscreen')
  let exits = 0
  document.fullscreenEnabled = true
  player.requestFullscreen = () => {
    document.fullscreenElement = player
    document.dispatchEvent(new Event('fullscreenchange'))
  }
  document.exitFullscreen = () => { exits++ }
  const finishExit = () => {
    document.fullscreenElement = null
    document.dispatchEvent(new Event('fullscreenchange'))
    assert.ok(!player.classList.contains('theater'))
    assert.equal(button['aria-label'], 'Schermo intero')
  }

  button.click()
  button.click()
  assert.equal(exits, 1)
  assert.ok(player.classList.contains('theater'))
  finishExit()
  assert.equal(transitions.length, 0)

  get('#cinema').click()
  button.click()
  assert.ok(transitions[0].cancelled && rails[0].cancelled)
  finishExit() // Browser-initiated exit.
  assert.ok(player.classList.contains('cinema'))
  assert.equal(transitions.length, 1)
})

test('desktop cinema survives fullscreen and exits on audio, minimize and narrow layouts', t => {
  const { get, desktop, controls } = setup(t)
  const cinema = get('#cinema')
  const player = get('#player')
  desktop.matches = true
  cinema.click()
  assert.equal(cinema['aria-pressed'], 'true')
  assert.ok(!player.classList.contains('theater'))
  get('#fullscreen').click()
  assert.ok(controls.exitFullscreen())
  assert.ok(!player.classList.contains('theater'))
  assert.ok(player.classList.contains('cinema'))
  controls.setMode('audio')
  assert.equal(cinema['aria-pressed'], 'false')
  controls.setMode('video')
  cinema.click()
  player.classList.add('floating')
  controls.reset()
  assert.ok(!player.classList.contains('cinema'))
  player.classList.remove('floating')
  cinema.click()
  desktop.matches = false
  desktop.dispatchEvent(new Event('change'))
  assert.equal(cinema['aria-pressed'], 'false')
})

test('iPhone keeps custom controls and follows the actual viewport even with native video fullscreen available', t => {
  const modes = []
  const { get, controls, rotate } = setup(t, null, mode => modes.push(mode))
  const player = get('#player')
  const theme = get('meta[name="theme-color"]')
  const video = get('#video')
  let nativeCalls = 0
  video.readyState = 4
  video.webkitEnterFullscreen = () => { nativeCalls++ }
  assert.equal(modes.at(-1), 'auto')
  get('#fullscreen').click()
  assert.equal(modes.at(-1), 'landscape')
  assert.ok(player.classList.contains('theater'))
  assert.ok(!player.classList.contains('rotated'))
  assert.equal(theme.content, '#000000')
  rotate(true)
  assert.ok(player.classList.contains('theater'))
  rotate(false)
  assert.ok(!player.classList.contains('theater'))
  assert.equal(theme.content, '#091215')
  assert.equal(modes.at(-1), 'auto')
  rotate(true)
  assert.ok(player.classList.contains('theater'))
  assert.equal(modes.at(-1), 'auto')
  player.classList.add('floating')
  controls.reset()
  assert.equal(modes.at(-1), 'portrait')
  assert.ok(!player.classList.contains('theater'))
  assert.equal(nativeCalls, 0)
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
  assert.equal(get('#fullscreen')['aria-label'], 'Schermo intero')
  assert.ok(controls.completeFullscreen())
  assert.equal(document.fullscreenElement, player)
  assert.equal(get('#fullscreen')['aria-label'], 'Esci da schermo intero')
  assert.equal(controls.completeFullscreen(), false)
  assert.equal(requests, 2)
})

test('leaving the restored player discards the pending fullscreen request', t => {
  const { get, controls } = setup(t)
  document.webkitFullscreenEnabled = true
  get('#player').webkitRequestFullscreen = () => {}
  controls.restoreFullscreen()
  get('#player').classList.add('floating')
  controls.reset()
  assert.ok(!get('#player').classList.contains('theater'))
  assert.equal(controls.completeFullscreen(), false)
})

test('fullscreen targets the player with its controls, retries orientation and follows system exit', t => {
  const modes = []
  const { get } = setup(t, null, (mode, retry) => modes.push([mode, retry]))
  const player = get('#player')
  let options
  document.fullscreenEnabled = true
  player.requestFullscreen = opts => { options = opts }
  get('#fullscreen').click()
  assert.deepEqual(options, { navigationUI: 'hide' })
  document.fullscreenElement = player
  document.dispatchEvent(new Event('fullscreenchange'))
  assert.deepEqual(modes.at(-1), ['landscape', true])
  document.fullscreenElement = null
  document.dispatchEvent(new Event('fullscreenchange'))
  assert.ok(!player.classList.contains('theater'))
  assert.deepEqual(modes.at(-1), ['auto', true])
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

test('a phone held sideways keeps browsing, PiP and audio upright, including denied fullscreen', t => {
  const modes = []
  let pip = false
  const { get, controls, rotate } = setup(t, { active: () => pip }, mode => modes.push(mode))
  const player = get('#player')
  document.fullscreenEnabled = true
  player.requestFullscreen = () => Promise.reject(new Error('User gesture required'))
  player.hidden = true
  controls.reset()
  rotate(true)
  assert.equal(modes.at(-1), 'portrait')
  assert.ok(!player.classList.contains('theater'))
  player.hidden = false
  controls.reset()
  assert.equal(modes.at(-1), 'auto')
  assert.ok(player.classList.contains('theater'))
  controls.setMode('audio')
  assert.equal(modes.at(-1), 'portrait')
  pip = true
  controls.setMode('video')
  assert.equal(modes.at(-1), 'portrait')
  assert.ok(!player.classList.contains('theater'))
  pip = false
  controls.updateOrientation()
  assert.equal(modes.at(-1), 'auto')
  rotate(false)
  get('#fullscreen').click()
  assert.ok(player.classList.contains('theater'))
  assert.ok(!player.classList.contains('rotated'))
})

test('fullscreen animates in both directions, replaces unfinished motion and respects reduced motion', t => {
  const { get, rotate, reduced, transitions } = setup(t)
  rotate(true)
  assert.equal(transitions.length, 1)
  assert.match(transitions[0].frames[0].transform, /rotate\(0deg\).*scale\(0\./)
  rotate(false)
  assert.equal(transitions.length, 2)
  assert.ok(transitions[0].cancelled)
  assert.equal(transitions[1].frames.at(-1).transform, 'none')
  get('#fullscreen').click()
  assert.match(transitions.at(-1).frames[0].transform, /rotate\(-90deg\)/)
  get('#fullscreen').click()
  assert.match(transitions.at(-1).frames[0].transform, /rotate\(90deg\)/)
  reduced.matches = true
  rotate(true)
  assert.ok(get('#player').classList.contains('theater'))
  assert.equal(transitions.length, 4)
  assert.ok(transitions.at(-1).cancelled)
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

test('rotation expands only an open touch video and preserves manual fullscreen', t => {
  const { get, controls, rotate, touch } = setup(t)
  const player = get('#player')
  const full = () => player.classList.contains('theater')
  const rotated = () => player.classList.contains('rotated')
  rotate(true)
  assert.ok(full())
  assert.ok(!rotated())
  rotate(false)
  assert.ok(!full())
  get('#fullscreen').click()
  assert.ok(rotated())
  rotate(true)
  assert.ok(full() && !rotated())
  rotate(false)
  assert.ok(full() && rotated())
  controls.setMode('audio')
  assert.ok(!rotated())
  rotate(true)
  assert.ok(!full())
  rotate(false)
  player.hidden = true
  controls.setMode('video')
  rotate(true)
  assert.ok(!full())
  rotate(false)
  player.hidden = false
  touch.matches = false
  rotate(true)
  assert.ok(!full())
  rotate(false)
  get('#fullscreen').click()
  assert.ok(full() && !rotated())
})

test('the overlay fades only during playback and stays visible on pause and in expanded audio mode', t => {
  const { hidden, controls, media, tap } = setup(t)
  t.mock.timers.tick(3000)
  assert.ok(hidden())
  tap(210)
  assert.ok(!hidden())
  media.paused = true
  controls.reveal()
  t.mock.timers.tick(4000)
  assert.ok(!hidden())
  media.paused = false
  controls.setMode('audio')
  t.mock.timers.tick(4000)
  assert.ok(!hidden())
})

test('mouse movement reveals the desktop overlay and restarts its idle timer', t => {
  const { get, desktop, hidden } = setup(t)
  desktop.matches = true
  const move = () => get('#stage').dispatchEvent(Object.assign(new Event('pointermove'), { pointerType: 'mouse' }))
  t.mock.timers.tick(2500)
  move()
  t.mock.timers.tick(2999)
  assert.ok(!hidden())
  t.mock.timers.tick(1)
  assert.ok(hidden())
  move()
  assert.ok(!hidden())
})

test('the compact music bar keeps its controls visible during playback', t => {
  const { get, controls, hidden } = setup(t)
  get('#player').classList.add('floating')
  get('#player').classList.add('music-bar')
  controls.setMode('audio')
  t.mock.timers.tick(5000)
  assert.ok(!hidden())
})

test('mini-player backgrounds fade after inactivity for both video and audio', t => {
  const { get, controls, hidden } = setup(t)
  get('#player').classList.add('floating')
  for (const mode of ['video', 'audio']) {
    controls.setMode(mode)
    t.mock.timers.tick(2900)
    assert.ok(!hidden())
    t.mock.timers.tick(100)
    assert.ok(hidden())
    controls.reveal()
    assert.ok(!hidden())
  }
  get('#player').classList.remove('floating')
  controls.reset()
  t.mock.timers.tick(3000)
  assert.ok(!hidden())
})

test('double taps seek five seconds and consecutive taps accumulate until timeout or a side change', t => {
  const { get, tap, media } = setup(t)
  const feedback = get('#skip-feedback')
  tap(380)
  tap(385)
  assert.equal(media.currentTime, 35)
  assert.equal(feedback.textContent, '+5 s')
  t.mock.timers.tick(370)
  tap(380)
  assert.equal(media.currentTime, 40)
  assert.equal(feedback.textContent, '+10 s')
  t.mock.timers.tick(370)
  tap(380)
  assert.equal(media.currentTime, 45)
  assert.equal(feedback.textContent, '+15 s')
  tap(55)
  assert.equal(media.currentTime, 45)
  tap(56)
  assert.equal(feedback.textContent, '−5 s')
  tap(55)
  assert.equal(media.currentTime, 35)
  assert.equal(feedback.textContent, '−10 s')
  t.mock.timers.tick(700)
  assert.ok(feedback.hidden)
  tap(55)
  assert.equal(media.currentTime, 35)
})

test('touchend seeks without a click and ignores compatibility clicks and swipes', t => {
  const { finger, media, get } = setup(t)
  finger(365, 100, 8)
  t.mock.timers.tick(320)
  finger(365, 100, 8, false)
  assert.equal(media.currentTime, 35)
  // The decoder has not reached the first target yet.
  media.currentTime = 30
  media.seeking = true
  finger(365, 100)
  assert.equal(media.currentTime, 40)
  assert.equal(get('#skip-feedback').textContent, '+10 s')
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

test('left and right follow the rotated video and reset between tracks', t => {
  const { get, tap, media, controls, hidden } = setup(t)
  get('#fullscreen').click()
  tap(210, 740)
  tap(210, 740)
  assert.equal(media.currentTime, 35)
  tap(210, 90)
  tap(210, 90)
  assert.equal(media.currentTime, 30)
  controls.reset()
  tap(210, 90)
  assert.equal(media.currentTime, 30)
  get('#fullscreen').click()
  tap(50)
  controls.reset()
  t.mock.timers.tick(350)
  assert.ok(!hidden())
})

test('viewport fullscreen exits on minimize or audio switch', t => {
  const { get, controls } = setup(t)
  const player = get('#player')
  get('#fullscreen').click()
  assert.ok(player.classList.contains('theater'))
  controls.setMode('audio')
  assert.ok(!player.classList.contains('theater'))
  controls.setMode('video')
  get('#fullscreen').click()
  player.hidden = true
  controls.reset()
  assert.ok(!player.classList.contains('theater'))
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
  assert.equal(surface['aria-label'], 'Riproduci o metti in pausa')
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

test('a desktop click dismisses settings first and never follows a video into the mini-player', t => {
  const { get, desktop, controls, tap } = setup(t)
  desktop.matches = true
  desktop.dispatchEvent(new Event('change'))
  let toggles = 0
  get('[data-toggle]').addEventListener('click', () => toggles++)
  get('#player-settings').click()
  tap(210)
  t.mock.timers.tick(300)
  assert.equal(get('#playback-settings').hidden, true)
  tap(210)
  get('#player').classList.add('floating')
  controls.reset()
  t.mock.timers.tick(300)
  get('#player').classList.remove('floating')
  controls.setMode('audio')
  tap(210)
  t.mock.timers.tick(300)
  assert.equal(toggles, 0)
})

test('mobile surface taps only toggle the controls for video, mouse and audio, even when paused', t => {
  const { get, controls, media, tap, hidden } = setup(t)
  let toggles = 0
  get('[data-toggle]').addEventListener('click', () => toggles++)
  tap(75)
  assert.ok(hidden())
  t.mock.timers.tick(300)
  tap(210)
  assert.ok(!hidden())
  const mouse = { pointerType: 'mouse', clientX: 230, clientY: 100 }
  get('#surface').dispatchEvent(Object.assign(new Event('click'), mouse))
  get('#stage').dispatchEvent(Object.assign(new Event('pointermove'), mouse))
  assert.ok(hidden())
  get('#surface').dispatchEvent(Object.assign(new Event('click'), mouse))
  assert.ok(!hidden())
  controls.setMode('audio')
  tap(80)
  assert.ok(hidden())
  tap(210)
  media.paused = true
  tap(210)
  assert.ok(hidden())
  assert.equal(toggles, 0)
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

test('rotating a visible floating video leaves it in the chosen corner', t => {
  const { get, rotate, transitions } = setup(t)
  const player = get('#player')
  player.hidden = false
  player.classList.add('floating')
  rotate(true)
  assert.ok(!player.classList.contains('theater'))
  assert.equal(transitions.length, 0)
})
