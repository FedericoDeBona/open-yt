import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AudioRecovery, PlaybackClock, startMode, playbackMode, downloadMode, onlinePicture, checkedDuration, reachedContentEnd, videoQuality, holdPlayback, audioAdvanced,
  shouldWaitForPicture, pictureSource, watchFirstFrame, retryPicture, watchPictureReady, pictureStalled, suspendPicture, resumePicture, catchUpRate,
  preferNativeHls, sourcePath, directQueueAudio, audioPath, retryOnMediaEvent, prioritizePlayback
} from '../public/playback.js'
import { ahead, loadingReason, playableRanges } from '../public/buffer.js'
import { hlsIndex } from '../src/hls.js'

function buffered(...slices) {
  return { length: slices.length, start: i => slices[i][0], end: i => slices[i][1] }
}

test('downloaded audio needs an explicit switch and connectivity for an online picture', () => {
  const now = { item: {}, download: {}, file: { audio: {} }, visual: false }
  assert.equal(downloadMode('video', now, true, false, true), 'audio')
  assert.equal(downloadMode('video', now, true, true, false), 'audio')
  assert.equal(downloadMode('video', now, true, true, true), 'video')
  assert.equal(onlinePicture(now), false)
  now.visual = true
  assert.equal(onlinePicture(now), true)
  assert.equal(downloadMode('audio', now, true, true, true), 'audio')
  assert.equal(downloadMode('video', now, true, false, false), 'audio')
  now.item.fromMusic = true
  assert.equal(downloadMode('video', now, false, true, false), 'audio')
  now.file.visual = {}
  assert.equal(downloadMode('video', now, true, false, true), 'video')
  assert.equal(onlinePicture(now), false)
})

test('a stalled online picture cannot hold the local audio clock', () => {
  const now = { visual: true, download: {}, file: { audio: {} }, wantsPlayback: true, mediaStarted: 1 }
  assert.equal(shouldWaitForPicture(now, { readyState: 1 }, { paused: false }), false)
  now.file.visual = {}
  assert.equal(shouldWaitForPicture(now, { readyState: 1 }, { paused: false }), true)
})

test('buffering counts only playable ranges for the active tracks', () => {
  const audio = buffered([0, 15], [20, 36])
  const video = buffered([0, 7], [9, 40])
  const ranges = playableRanges(audio, video, 30)
  assert.deepEqual(ranges, [[0, 7], [9, 15], [20, 30]])
  assert.equal(ahead(ranges, 4), 3)
  assert.equal(ahead(ranges, 18), 0)
  assert.deepEqual(playableRanges(audio, null, 30), [[0, 15], [20, 30]])
  assert.deepEqual(playableRanges(audio, buffered(), 30), [])
})

test('the loading prompt appears only while playback is waiting for media', () => {
  const ready = { readyState: 4 }
  const loading = { readyState: 2 }
  const now = { wantsPlayback: true, mediaStarted: 1, visualStarted: 2 }
  assert.ok(loadingReason(now, loading))
  assert.ok(loadingReason(now, ready, loading))
  assert.equal(loadingReason(now, ready, ready), '')
  assert.equal(loadingReason({ ...now, wantsPlayback: false }, loading), '')
  assert.equal(loadingReason({ ...now, exhausted: true }, loading), '')
})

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

test('a stalled startup eventually releases the page', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const now = { visual: true }
  prioritizePlayback(now, new EventTarget(), new EventTarget())
  const pending = now.startup
  assert.ok(pending)
  t.mock.timers.tick(10000)
  await pending
})

test('songs default to audio across tabs and devices, with an explicit video option', () => {
  for (const song of [{ fromMusic: true }, { isMusic: true }]) {
    for (const desktop of [false, true]) {
      const mode = startMode(song, 'video')
      assert.equal(playbackMode(mode, desktop, song, false), 'audio')
      assert.equal(playbackMode(mode, desktop, song, true), 'audio')
      assert.equal(playbackMode('video', desktop, song, true), 'video')
      assert.equal(playbackMode('video', desktop, song, false), 'audio')
    }
  }
  assert.equal(playbackMode('audio', true, {}, true), 'video')
  assert.equal(playbackMode('audio', false, {}, true), 'audio')
})

test('mixed queues choose the mode for each entry, including back-to-back songs', () => {
  const items = [{}, { isMusic: true }, { fromMusic: true }, {}, { isMusic: true }, {}]
  let mode = 'video'
  const modes = items.map((item, i) => mode = startMode(item, mode, items[i - 1]))
  assert.deepEqual(modes, ['video', 'audio', 'audio', 'video', 'audio', 'video'])
  assert.equal(startMode({}, 'audio', {}), 'audio')
})

test('iOS Auto goes from native HLS to combined MP4 before fragmented direct playback', () => {
  const paths = [0, 1, 2, 3].map(attempt => {
    const { mode, profile, height } = pictureSource(attempt, 0, true, true)
    return sourcePath('t', 'id', mode, true, profile, 'vp9', height)
  })
  assert.deepEqual(paths, [
    '/api/media/play/t/visual/id/index.m3u8?quality=720',
    '/api/media/play/t/video/id?quality=360',
    '/api/media/play/t/visual/id?codecs=vp9&quality=480',
    '/api/media/play/t/visual/id/index.m3u8?quality=360'
  ])
  assert.deepEqual(pictureSource(1, 1080, true, true), { mode: 'visual', profile: 1, height: 1080 })
  assert.deepEqual(pictureSource(1, 0, false, false), { mode: 'visual', profile: 1, height: 480 })
})

test('wait for a presented frame even if WebKit already reports enough data', () => {
  const now = { visual: true, wantsPlayback: true, mediaStarted: 1 }
  const audio = { paused: false }
  const callbacks = []
  const video = { readyState: 4, requestVideoFrameCallback: cb => callbacks.push(cb) }
  const watch = () => watchFirstFrame(video, () => { now.cancelFrame = null })
  now.cancelFrame = watch()
  now.cancelFrame()
  now.cancelFrame = watch()
  callbacks[0]()
  assert.equal(shouldWaitForPicture(now, video, audio), true)
  callbacks[1]()
  assert.equal(shouldWaitForPicture(now, video, audio), false)
  assert.equal(watchFirstFrame({}, () => assert.fail()), null)
})

test('Play after the last timeout reuses a late picture or reloads one that is still stuck', () => {
  for (const [video, reuse] of [[{ readyState: 4 }, true], [{ readyState: 0 }, false],
    [{ readyState: 4, error: {} }, false], [{ readyState: 4, ended: true }, false]]) {
    const now = { visualAttempts: 3, visualFailed: true, visualWaiting: 1, visualPlaying: true }
    assert.equal(retryPicture(now, video), reuse)
    assert.equal(now.visualFailed, false)
    assert.equal(now.visualAttempts, 0)
    assert.equal(now.visualPlaying, false)
    assert.equal(pictureStalled(now, video, 30000), false)
  }
})

test('audio waits for the picture on manual playback but not on automatic resume', () => {
  const now = { visual: true, wantsPlayback: true, mediaStarted: 1 }
  const audio = { paused: false }
  const video = { readyState: 1, seeking: true }
  assert.ok(shouldWaitForPicture(now, video, audio))
  assert.ok(!shouldWaitForPicture({ ...now, autoResumed: true }, video, audio))
  assert.ok(!shouldWaitForPicture({ ...now, visualFailed: true }, video, audio))
  assert.ok(!shouldWaitForPicture(now, { readyState: 4 }, audio))
})

test('an audio stall freezes the muted picture until sound advances, even without playing', t => {
  const now = { visual: true, wantsPlayback: true, mediaStarted: 1, visualWaiting: 30 }
  const video = { pause: t.mock.fn() }
  const audio = { paused: false, readyState: 2, currentTime: 12 }
  holdPlayback(now, video, audio)
  holdPlayback(now, video, audio)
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
    holdPlayback({ ...now, audioWaiting: null, ...change }, video, audio)
  }
  assert.equal(video.pause.mock.callCount(), 1)
})

test('audio-only buffering freezes remote playback even with no visible picture', t => {
  const now = { visual: false, wantsPlayback: true, mediaStarted: 1 }
  const video = { pause: t.mock.fn() }
  const session = { playbackState: 'playing' }
  const audio = { currentTime: 19, readyState: 2, paused: false }
  holdPlayback(now, video, audio, session)
  assert.equal(session.playbackState, 'paused')
  assert.equal(video.pause.mock.callCount(), 0)
  audio.readyState = 4
  assert.ok(loadingReason(now, audio))
  assert.equal(audioAdvanced(now, audio), false)
  audio.currentTime += .2
  assert.equal(audioAdvanced(now, audio), true)
})

test('a doubled audio duration does not delay or repeat the end of playback', () => {
  assert.equal(checkedDuration(252.029, 126), 126)
  assert.equal(checkedDuration(126.015, 126), 126.015)
  assert.equal(checkedDuration(252.029), 252.029)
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
  const initial = videoQuality(0, 0, false)
  assert.ok(videoQuality(0, 1, false) < initial)
  assert.ok(videoQuality(0, 0, true) <= initial)
  assert.ok(videoQuality(0, 0, false, { saveData: true }) < initial)
  for (const quality of [1080, 'direct']) {
    assert.equal(videoQuality(quality, 2, true, { saveData: true }), quality)
  }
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
  assert.equal(clock.stalled(media, 8050), true)
  media.readyState = 3
  assert.equal(clock.stalled(media, 8100), false)
  media.currentTime += 1
  assert.equal(clock.stalled(media, 9200), false)
  assert.equal(clock.stalled(media, 17200), true)
  media.ended = true
  assert.equal(clock.stalled(media, 20000), false)
})

test('a frozen clock retries the same source once, even after background timers were suspended', t => {
  const media = { currentTime: 12, readyState: 4, paused: false, pause: t.mock.fn(), play: t.mock.fn(async () => {}) }
  const clock = new PlaybackClock()
  clock.reset(12, 0)
  clock.restart(media, 2400)
  assert.equal(media.play.mock.callCount(), 0)
  clock.restart(media, 60000)
  clock.restart(media, 61000)
  assert.equal(media.pause.mock.callCount(), 1)
  assert.equal(media.play.mock.callCount(), 1)
  assert.equal(media.currentTime, 12)
  assert.equal(clock.stalled(media, 62000), false)
  assert.equal(clock.stalled(media, 63000), true)
  media.currentTime += .4
  assert.equal(clock.stalled(media, 64000), false)
  clock.restart(media, 67000)
  assert.equal(media.play.mock.callCount(), 2)
})

test('no automatic pause/play during a seek, pause, error, end or before metadata', t => {
  const clock = new PlaybackClock()
  clock.reset(0, 0)
  const media = { readyState: 4, currentTime: 0, pause: t.mock.fn(), play: t.mock.fn() }
  for (const change of [{ paused: true }, { seeking: true }, { ended: true }, { error: {} }, { readyState: 0 }]) {
    clock.restart({ ...media, ...change }, 4000)
  }
  assert.equal(media.pause.mock.callCount(), 0)
  assert.equal(media.play.mock.callCount(), 0)
})

test('a delayed first chunk can start normally at the retry deadline', t => {
  const media = { currentTime: 0, readyState: 0, pause: t.mock.fn(), play: t.mock.fn() }
  const clock = new PlaybackClock()
  clock.reset(0, 0)
  assert.equal(clock.stalled(media, 7900, false), false)
  assert.equal(clock.stalled(media, 10000, false), true)
  media.readyState = 4
  clock.readyAt = 10100
  assert.equal(clock.stalled(media, 10400, false), false)
  clock.restart(media, 10400)
  assert.equal(media.pause.mock.callCount(), 0)
  media.currentTime = .25
  assert.equal(clock.stalled(media, 11500, true), false)
  assert.equal(clock.since, 11500)
})

test('a slow buffer gets bounded extra time, even if the reported position drifts', () => {
  const media = { currentTime: 0, readyState: 1 }
  const clock = new PlaybackClock()
  clock.reset(0, 0)
  clock.loadingAt = 8200
  assert.equal(clock.stalled(media, 10500, false), false)
  assert.equal(clock.stalled(media, 12200, false), true)
  media.currentTime = 3
  media.readyState = 2
  clock.loadingAt = 14500
  assert.equal(clock.stalled(media, 14999, false), false)
  assert.equal(clock.stalled(media, 15000, false), true)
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

test('an iPhone queue prefers direct audio when locked or listening, preserving indexed seeks', () => {
  const audio = { visual: false, queued: {} }
  const video = { ...audio, visual: true }
  assert.equal(directQueueAudio(true, true, video), true)
  assert.equal(directQueueAudio(true, false, video), false)
  assert.equal(directQueueAudio(true, false, audio), true)
  assert.equal(directQueueAudio(true, false, { visual: false, autoplaySeed: {} }), true)
  assert.equal(directQueueAudio(true, true, { ...audio, initialPosition: 60 }), false)
  assert.equal(directQueueAudio(false, true, audio), false)
})

test('a fresh iPhone queue starts directly and keeps its fallback order across unlock', () => {
  const now = { item: { id: 'id' }, ticket: 'ticket', directAudio: true, lang: 'it' }
  const base = '/api/media/play/ticket/audio/id'
  const opus = base + '?codecs=opus&lang=it'
  const aac = base + '?lang=it'
  const hls = base + '/index.m3u8?lang=it'
  const paths = codecs => [0, 1, 2, 3].map(mediaAttempts => audioPath({ ...now, mediaAttempts }, true, codecs))
  assert.deepEqual(paths('opus'), [opus, aac, hls, opus])
  assert.deepEqual(paths(''), [aac, hls, aac, hls])
  now.directAudio = false
  assert.deepEqual(paths('opus'), [hls, opus, aac, hls])
  assert.equal(audioPath({ ...now, mediaAttempts: 0, audioTrack: 'it.3' }, true, 'opus'), hls + '&track=it.3')
  assert.equal(audioPath({ ...now, mediaAttempts: 0 }, false, 'opus'), opus)
})

test('only the first background startup stall or error bypasses suspended timers', () => {
  const now = { directAudio: true, wantsPlayback: true, mediaAttempts: 0 }
  const media = { readyState: 1, currentTime: 0, paused: false }
  assert.ok(retryOnMediaEvent(now, media, true, false))
  assert.ok(retryOnMediaEvent(now, { readyState: 0, error: { code: 2 } }, true, false))
  assert.equal(retryOnMediaEvent(now, media, false, false), false)
  assert.equal(retryOnMediaEvent(now, media, true, true), false)
  for (const change of [{ directAudio: false }, { wantsPlayback: false }, { mediaStarted: 1 }, { mediaAttempts: 1 },
    { initialPosition: 60 }, { mediaRetry: 1 }, { recovery: { pending: {} } }, { alignTimer: 1 }]) {
    assert.equal(retryOnMediaEvent({ ...now, ...change }, media, true, false), false)
  }
  for (const change of [{ readyState: 0 }, { readyState: 3 }, { currentTime: 30 }, { ended: true }, { paused: true }, { seeking: true }]) {
    assert.equal(retryOnMediaEvent(now, { ...media, ...change }, true, false), false)
  }
})

test('a stalled picture recovers when playback starts and stops timing out at the end', () => {
  const now = { mediaStarted: 10 }
  const video = { readyState: 0, paused: false }
  assert.ok(!pictureStalled(now, video, 100))
  assert.ok(pictureStalled(now, video, 10000))
  now.visualStarted = 10000
  video.readyState = 4
  assert.ok(!pictureStalled(now, video, 10100))
  video.ended = true
  assert.ok(!pictureStalled(now, video, 30000))
})

test('switching back to video resynchronizes the same stream during playback or pause', t => {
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

  suspendPicture(now, video)
  resumePicture(now, video, { currentTime: 0, paused: true })
  assert.equal(video.currentTime, 0)
  assert.ok(video.paused)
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
