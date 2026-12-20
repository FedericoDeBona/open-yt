import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AudioRecovery, PlaybackClock, playbackMode, checkedDuration, reachedContentEnd, videoQuality, holdPicture, audioAdvanced,
  shouldWaitForPicture, watchPictureReady, pictureStalled, suspendPicture, resumePicture, catchUpRate,
  preferNativeHls, sourcePath, prioritizePlayback
} from '../public/playback.js'
import { hlsIndex } from '../src/hls.js'

test('video details wait for both tracks, including the initial audio hold', async () => {
  const now = { visual: true, mediaStarted: 1, alignTimer: 1 }
  const audio = Object.assign(new EventTarget(), { paused: true })
  const video = Object.assign(new EventTarget(), { paused: true })
  prioritizePlayback(now, audio, video)
  let loaded = false
  const details = now.startup.then(() => { loaded = true })
  audio.dispatchEvent(new Event('playing'))
  now.visualStarted = 2
  video.paused = false
  video.dispatchEvent(new Event('playing'))
  await Promise.resolve()
  assert.equal(loaded, false)
  now.alignTimer = null
  audio.paused = false
  audio.dispatchEvent(new Event('playing'))
  assert.equal(now.startup, null)
  await details
  assert.equal(loaded, true)
})

test('a stalled or cancelled startup does not keep the page waiting', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const now = { visual: true }
  const audio = new EventTarget()
  const video = new EventTarget()
  prioritizePlayback(now, audio, video)
  t.mock.timers.tick(2999)
  assert.ok(now.startup)
  now.finishStartup()
  assert.equal(now.startup, null)
  prioritizePlayback(now, audio, video)
  t.mock.timers.tick(1)
  assert.ok(now.startup)
  t.mock.timers.tick(2999)
  assert.equal(now.startup, null)
})

test('Music uses audio in the bar and restores video on the desktop watch page', () => {
  const song = { fromMusic: true }
  assert.equal(playbackMode('video', true, song, false), 'audio')
  assert.equal(playbackMode('audio', true, song, true), 'video')
  assert.equal(playbackMode('audio', true, { isMusic: true }, false), 'video')
  assert.equal(playbackMode('video', false, song, false), 'audio')
  assert.equal(playbackMode('audio', false, song, true), 'audio')
  assert.equal(playbackMode('video', false, song, true), 'video')
})

test('a delayed first picture holds audio without waiting for a seek', () => {
  const now = { visual: true, wantsPlayback: true, mediaStarted: 1 }
  const audio = { paused: false }
  const video = { readyState: 0, seeking: false }
  assert.equal(shouldWaitForPicture(now, video, audio), true)
  for (const change of [{ visual: false }, { wantsPlayback: false }, { visualFailed: true },
    { alignTimer: 1 }, { audioWaiting: { time: 0 } }, { rejoining: true }]) {
    assert.equal(shouldWaitForPicture({ ...now, ...change }, video, audio), false)
  }
  video.readyState = 3
  assert.equal(shouldWaitForPicture(now, video, audio), false)
})

test('an audio stall freezes the muted picture until sound advances, even without playing', t => {
  const now = { visual: true, wantsPlayback: true, mediaStarted: 1, visualWaiting: 30 }
  const video = { pause: t.mock.fn() }
  const audio = { paused: false, readyState: 2, currentTime: 12 }
  holdPicture(now, video, audio)
  holdPicture(now, video, audio)
  assert.equal(video.pause.mock.callCount(), 1)
  assert.equal(now.visualWaiting, null)
  audio.readyState = 4
  assert.equal(audioAdvanced(now, audio), false)
  audio.currentTime += .2
  assert.equal(audioAdvanced(now, audio), true)
  assert.equal(audioAdvanced(now, { ...audio, seeking: true }), false)
  assert.equal(audioAdvanced(now, { ...audio, paused: true }), false)
  assert.equal(audioAdvanced(now, { ...audio, readyState: 1 }), false)
  for (const change of [{ visual: false }, { wantsPlayback: false }, { mediaStarted: null }, { alignTimer: 1 }]) {
    holdPicture({ ...now, audioWaiting: null, ...change }, video, audio)
  }
  assert.equal(video.pause.mock.callCount(), 1)
})

test('a silent startup retries earlier than an established clock', () => {
  const clock = new PlaybackClock()
  clock.reset(0, 0)
  const audio = { currentTime: 0 }
  assert.equal(clock.stalled(audio, 4999, false), false)
  assert.equal(clock.stalled(audio, 5000, false), true)
  assert.equal(clock.stalled(audio, 5000, true), false)
  audio.currentTime = .5
  assert.equal(clock.stalled(audio, 5300, false), false)
})

test('WebKit uses indexed audio from the start and retains independent direct fallbacks', () => {
  const direct = '/api/media/play/t/audio/id'
  const hls = direct + '/index.m3u8'
  const opus = direct + '?codecs=opus'
  const paths = (native, codecs = 'opus') => [0, 1, 2, 3].map(attempt =>
    sourcePath('t', 'id', 'audio', native, attempt, codecs))
  assert.deepEqual(paths(true), [hls, opus, direct, hls])
  assert.deepEqual(paths(true, ''), [hls, direct, direct, hls])
  assert.deepEqual(paths(false), [opus, direct, direct, direct])
})

test('a doubled audio clock uses the known running time without rounding normal files or guessing', () => {
  assert.equal(checkedDuration(252.029, 126, 125.958), 126)
  assert.equal(checkedDuration(252.029, 126), 126)
  assert.equal(checkedDuration(252.029, undefined, 125.958), 125.958)
  assert.equal(checkedDuration(250, 126, 125.958), 126)
  assert.equal(checkedDuration(126.015, 126, 125.958), 126.015)
  assert.equal(checkedDuration(252.029), 252.029)
  assert.equal(checkedDuration(252.029, 180), 252.029)
  assert.equal(checkedDuration(Infinity, 126), Infinity)
  assert.ok(Number.isNaN(checkedDuration(NaN, 126)))
})

test('the real end advances once even if the browser waits for a nonexistent second half', () => {
  const now = { item: { duration: 126 }, visual: true, wantsPlayback: true, mediaStarted: 10 }
  const audio = { currentTime: 125.96, duration: 252.029 }
  const video = { duration: 125.958, ended: true }
  assert.equal(reachedContentEnd(now, audio, video), true)
  assert.equal(reachedContentEnd(now, audio, { ...video, ended: false }), false)
  assert.equal(reachedContentEnd({ ...now, visual: false }, audio, null, true), true)
  assert.equal(reachedContentEnd({ ...now, visual: false }, { ...audio, currentTime: 126 }, null), true)
  for (const change of [{ finished: true }, { wantsPlayback: false }, { initialPosition: 60 }, { mediaStarted: null }]) {
    assert.equal(reachedContentEnd({ ...now, ...change }, audio, video, true), false)
  }
  for (const change of [{ currentTime: 64 }, { seeking: true }, { duration: 126.015 }, { ended: true }, { error: {} }]) {
    assert.equal(reachedContentEnd(now, { ...audio, ...change }, video, true), false)
  }
})

test('Auto limits initial bandwidth and steps down on retries while explicit choices survive', () => {
  const heights = (mobile, connection, selected = 0) => [0, 1, 2, 3].map(attempt =>
    videoQuality(selected, attempt, mobile, connection))
  assert.deepEqual(heights(true), [720, 480, 360, 360])
  assert.deepEqual(heights(false), [1080, 480, 360, 360])
  assert.deepEqual(heights(false, { saveData: true }), [480, 360, 360, 360])
  assert.deepEqual(heights(true, { effectiveType: '3g' }), [480, 360, 360, 360])
  for (const quality of [1080, 2160, 'direct']) {
    assert.deepEqual(heights(true, { saveData: true }, quality), Array(4).fill(quality))
  }
})

test('a reload never pauses autoplay for a video seek, including after the first frame', () => {
  const now = { visual: true, autoResumed: true, wantsPlayback: true, mediaStarted: 10 }
  const audio = { paused: false }
  const video = { readyState: 1, seeking: true }
  assert.equal(shouldWaitForPicture(now, video, audio), false)
  now.visualStarted = 100
  assert.equal(shouldWaitForPicture(now, video, audio), false)

  // A manual restart restores normal buffering for slow keyframes.
  now.autoResumed = false
  assert.equal(shouldWaitForPicture(now, video, audio), true)
  now.rejoining = true
  assert.equal(shouldWaitForPicture(now, video, audio), false)
  now.rejoining = false
  video.readyState = 4
  video.seeking = false
  assert.equal(shouldWaitForPicture(now, video, audio), false)
})

test('a late seeked or playing event releases audio when canplay was early or missing', () => {
  for (const event of ['seeked', 'playing', 'timeupdate', 'canplaythrough']) {
    const video = Object.assign(new EventTarget(), { readyState: 3, seeking: true })
    let ready = false
    watchPictureReady(video, () => { ready = true })
    video.dispatchEvent(new Event('canplay'))
    assert.equal(ready, false)
    video.seeking = false
    video.readyState = 2
    video.dispatchEvent(new Event('seeked'))
    assert.equal(ready, false)
    video.readyState = 4
    video.dispatchEvent(new Event(event))
    assert.equal(ready, true)
  }
})

test('a pending play with no error times out, even with repeated metadata and seeks', () => {
  const clock = new PlaybackClock()
  clock.reset(0, 0)
  const media = { currentTime: 0, readyState: 0, error: null }
  assert.equal(clock.stalled(media, 1000), false)
  media.readyState = 1
  media.currentTime = 500
  media.seeking = true
  assert.equal(clock.stalled(media, 8000), true)
  media.seeking = false
  assert.equal(clock.stalled(media, 8100), false)
  media.currentTime += 1
  assert.equal(clock.stalled(media, 9200), false)
  assert.equal(clock.stalled(media, 17200), true)
  media.ended = true
  assert.equal(clock.stalled(media, 20000), false)
})

test('native HLS has a direct MP4 fallback and progressive MP4 stays direct', () => {
  for (const mode of ['audio', 'visual', 'video']) {
    const direct = '/api/media/play/ticket/' + mode + '/id'
    assert.equal(sourcePath('ticket', 'id', mode, false, 0), direct)
    assert.equal(sourcePath('ticket', 'id', mode, true, 0), mode === 'video' ? direct : direct + '/index.m3u8')
    assert.equal(sourcePath('ticket', 'id', mode, true, 1), direct)
  }
})

test('Safari on Mac resumes both tracks with indexed HLS while Chrome keeps direct formats', () => {
  const video = { canPlayType: type => type === 'application/vnd.apple.mpegurl' ? 'maybe' : '' }
  assert.equal(preferNativeHls(video, false), false)
  assert.equal(preferNativeHls(video, true), true)
  // Installed Safari apps can expose the WebKit API but disable PiP.
  video.webkitSupportsPresentationMode = () => false
  const native = preferNativeHls(video, false)
  assert.equal(native, true)
  assert.equal(sourcePath('t', 'id', 'audio', native, 0, 'opus'), '/api/media/play/t/audio/id/index.m3u8')
  assert.equal(sourcePath('t', 'id', 'visual', native, 0, 'av1,vp9'), '/api/media/play/t/visual/id/index.m3u8')
  video.canPlayType = () => ''
  assert.equal(preferNativeHls(video, false), false)
})

test('Safari can explicitly request maximum quality and still recover via HLS', () => {
  const path = (quality, attempt) => sourcePath('t', 'id', 'visual', true, attempt, 'av1,vp9', quality)
  assert.equal(path('direct', 0), '/api/media/play/t/visual/id?codecs=av1,vp9')
  assert.equal(path('direct', 1), '/api/media/play/t/visual/id/index.m3u8')
  assert.equal(path('direct', 2), '/api/media/play/t/visual/id')
  assert.equal(path(2160, 0), '/api/media/play/t/visual/id?codecs=av1,vp9&quality=2160')
  assert.equal(path(2160, 1), '/api/media/play/t/visual/id/index.m3u8?quality=2160')
  assert.equal(path(1080, 0), '/api/media/play/t/visual/id/index.m3u8?quality=1080')
})

test('iOS can use indexed streams even when the browser advertises every extra codec', () => {
  const visual = attempt => sourcePath('t', 'id', 'visual', true, attempt, 'av1,vp9,vp9mp4,hevc')
  assert.equal(visual(0), '/api/media/play/t/visual/id/index.m3u8')
  assert.equal(visual(1), '/api/media/play/t/visual/id?codecs=av1,vp9,vp9mp4,hevc')
  assert.equal(visual(2), '/api/media/play/t/visual/id')
  assert.equal(sourcePath('t', 'id', 'audio', true, 0, 'opus'), '/api/media/play/t/audio/id/index.m3u8')
  assert.equal(sourcePath('t', 'id', 'audio', true, 1, 'opus'), '/api/media/play/t/audio/id?codecs=opus')
  assert.equal(sourcePath('t', 'id', 'video', true, 3), '/api/media/play/t/video/id')
})

test('a picture stuck before its first playing event times out independently of the audio', () => {
  const now = { mediaStarted: 10 }
  const video = { readyState: 0, paused: false }
  assert.equal(pictureStalled(now, video, 100), false)
  now.mediaStarted = 3200
  assert.equal(pictureStalled(now, video, 3400), false)
  video.readyState = 4
  assert.equal(pictureStalled(now, video, 4100), true)
  now.visualStarted = 4200
  assert.equal(pictureStalled(now, video, 4200), false)
  video.readyState = 2
  assert.equal(pictureStalled(now, video, 5000), false)
  assert.equal(pictureStalled(now, video, 9100), false)
  assert.equal(pictureStalled(now, video, 13000), true)
  video.ended = true
  assert.equal(pictureStalled(now, video, 13100), false)
})

test('hiding the picture preserves the stream and cancels pending pause and stall checks', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pauseAudio = t.mock.fn()
  const now = { visualStarted: 1, visualWaiting: 10, visualPause: setTimeout(pauseAudio, 350) }
  const video = {
    src: '/visual/index.m3u8', currentTime: 15, duration: 300, readyState: 4,
    hasAttribute(name) { return name === 'src' && !!this.src },
    pause() { this.paused = true }
  }
  suspendPicture(now, video)
  t.mock.timers.tick(30_000)
  assert.equal(pauseAudio.mock.callCount(), 0)
  assert.equal(now.visualPause, null)
  assert.equal(video.paused, true)
  assert.equal(video.src, '/visual/index.m3u8')
  assert.equal(pictureStalled(now, video, 30_000), false)
  const audio = Object.freeze({ currentTime: 45, paused: false })
  resumePicture(now, video, audio)
  assert.equal(video.currentTime, 45)
  assert.equal(now.visualSeek, 45)
  assert.equal(now.rejoining, true)
})

test('the picture follows a paused seek from the mini-player without starting playback', () => {
  const video = { readyState: 4, paused: true, currentTime: 30, duration: 90 }
  const now = {}
  resumePicture(now, video, Object.freeze({ currentTime: 0, paused: true }))
  assert.equal(video.currentTime, 0)
  assert.equal(now.visualSeek, 0)
  assert.equal(video.paused, true)
})

test('a brief switch catches up without seeking and returns to the selected speed', () => {
  const video = Object.freeze({ readyState: 4, currentTime: 20, duration: 90 })
  const now = {}
  resumePicture(now, video, { currentTime: 20.2, paused: false })
  assert.equal(now.rejoining, true)
  assert.equal(now.visualSeek, undefined)
  const rate = 1.5
  let lag = .45
  for (let i = 0; i < 8; i++) lag -= (catchUpRate(lag, rate) - rate) * .25
  assert.ok(lag >= 0 && lag <= .06)
  assert.equal(catchUpRate(lag, rate), rate)
  assert.equal(catchUpRate(-.5, rate), rate)
  assert.equal(catchUpRate(3, rate), rate)
})

test('switching again while a frame is decoding preserves the pending seek', () => {
  const now = { visualSeek: 8, rejoining: true }
  const video = Object.freeze({
    hasAttribute: () => true, pause() {}, seeking: true, readyState: 1, duration: 90, currentTime: 8
  })
  suspendPicture(now, video)
  resumePicture(now, video, { currentTime: 8.01, paused: false })
  assert.equal(now.rejoining, true)
  assert.equal(now.visualSeek, 8)
})

function index(version) {
  const init = Buffer.from('0000000866747970000000086d6f6f76', 'hex')
  const header = version ? 40 : 32
  const sidx = Buffer.alloc(header + 24)
  sidx.writeUInt32BE(sidx.length)
  sidx.write('sidx', 4)
  sidx[8] = version
  sidx.writeUInt32BE(1000, 16)
  sidx.writeUInt32BE(3, header - 8)
  sidx.writeUInt16BE(2, header - 2)
  sidx.writeUInt32BE(1200, header)
  sidx.writeUInt32BE(5500, header + 4)
  sidx.writeUInt32BE(300, header + 12)
  sidx.writeUInt32BE(2500, header + 16)
  return Buffer.concat([init, sidx])
}

test('HLS indexes preserve initialization, first offset, durations and every segment byte', () => {
  for (const version of [0, 1]) {
    const bytes = index(version)
    const start = bytes.length + 3
    const { playlist, init } = hlsIndex(bytes, start + 1500)
    assert.deepEqual(init, bytes.subarray(0, 16))
    assert.ok(playlist.includes('#EXT-X-MAP:URI="0-15.m4s"'))
    assert.ok(playlist.includes('#EXT-X-TARGETDURATION:6'))
    assert.ok(playlist.includes('#EXTINF:5.500000,\n' + start + '-' + (start + 1199) + '.m4s'))
    assert.ok(playlist.endsWith('#EXTINF:2.500000,\n' + (start + 1200) + '-' + (start + 1499) + '.m4s\n#EXT-X-ENDLIST\n'))
    assert.throws(() => hlsIndex(bytes, start + 1499), { code: 'media_index' })
    assert.throws(() => hlsIndex(bytes.subarray(0, -1), 2000), { code: 'media_index' })
    bytes[bytes.length - 24] = 128
    assert.throws(() => hlsIndex(bytes, 2000), { code: 'media_index' })
  }
})

function interruption(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const media = { paused: true, ownerDocument: { hidden: true }, play: t.mock.fn(async () => {}) }
  const session = { state: 'active' }
  const blocked = t.mock.fn()
  const recovery = new AudioRecovery(media, session, blocked)
  const change = state => {
    session.state = state
    recovery.sessionChanged()
  }
  return { recovery, media, change, blocked, plays: () => media.play.mock.callCount() }
}

test('a late background pause can recover whichever interruption event comes first', t => {
  const { recovery, change, plays } = interruption(t)
  t.mock.timers.tick(60000)
  recovery.pause(true)
  change('interrupted')
  t.mock.timers.tick(20000)
  assert.equal(plays(), 0)
  change('active')
  recovery.resume()
  assert.equal(plays(), 1)
  recovery.cancel()
  change('interrupted')
  recovery.pause(true)
  change('inactive')
  assert.equal(plays(), 2)
})

test('explicit pauses and switching tracks cancel pending automatic playback', t => {
  const { recovery, change, plays, media } = interruption(t)
  assert.equal(recovery.pause(false), false)
  recovery.pause(true)
  recovery.cancel()
  t.mock.timers.tick(500)
  change('interrupted')
  recovery.pause(true)
  recovery.cancel()
  change('active')
  assert.equal(plays(), 0)
  media.ended = true
  assert.equal(recovery.pause(true), false)
  media.ended = false
  media.error = { code: 2 }
  assert.equal(recovery.pause(true), false)
})

test('a blocked background play retries on return, and cancellation beats a late rejection', async t => {
  const { recovery, plays, blocked, media } = interruption(t)
  media.play.mock.mockImplementation(async () => { throw new Error('denied') })
  recovery.pause(true)
  t.mock.timers.tick(300)
  await Promise.resolve()
  assert.equal(plays(), 1)
  assert.equal(blocked.mock.callCount(), 0)
  media.ownerDocument.hidden = false
  recovery.resume()
  recovery.cancel()
  await Promise.resolve()
  assert.equal(plays(), 2)
  assert.equal(blocked.mock.callCount(), 0)
})

test('repeated unsolicited pauses cannot cause a background restart loop', t => {
  const { recovery, plays, blocked } = interruption(t)
  for (let i = 0; i < 3; i++) {
    recovery.pause(true)
    t.mock.timers.tick(300)
  }
  assert.equal(plays(), 2)
  assert.equal(blocked.mock.callCount(), 1)
  recovery.reset()
  recovery.pause(true)
  t.mock.timers.tick(300)
  assert.equal(plays(), 3)
})
