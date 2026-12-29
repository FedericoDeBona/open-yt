import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codecProfile, extractedSelection, streamSelection } from '../src/formats.js'
import { sourcePath, supportedCodecs } from '../public/playback.js'

const avc = { has_video: true, has_audio: false, height: 1080, mime_type: 'video/mp4; codecs="avc1.640028"' }
const combined = { ...avc, has_audio: true, height: 360, mime_type: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"' }
const vp9 = { ...avc, height: 2160, mime_type: 'video/webm; codecs="vp9"', fps: 60, bitrate: 30000000 }
const aac = { has_audio: true, has_video: false, mime_type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000, is_original: true }
const opus = { ...aac, bitrate: 160000, mime_type: 'audio/webm; codecs="opus"' }

test('selects the highest playable resolution then frame rate and bitrate, with no 720p cap', () => {
  const info = { streaming_data: { formats: [combined], adaptive_formats: [
    { ...avc, height: 720 }, avc, { ...vp9, height: 4320, drm_families: ['x'] },
    { ...vp9, fps: 30, bitrate: 40000000 }, { ...vp9, bitrate: 20000000 }, vp9,
    { ...vp9, height: 4320, mime_type: 'video/mp4; codecs="av01.0.13M.08"' }
  ] } }
  assert.equal(streamSelection(info, 'visual').format, avc)
  assert.equal(streamSelection(info, 'visual', 'vp9').format, vp9)
  assert.equal(streamSelection(info, 'visual', 'vp9mp4').format, avc)
  assert.equal(streamSelection(info, 'visual', 'vp9,av1').format.height, 4320)
  assert.equal(streamSelection(info, 'video').format, combined)
})

test('audio stays audio-only, prefers original and ranks compatible tracks by bitrate', () => {
  const info = { streaming_data: { formats: [combined], adaptive_formats: [
    combined, vp9, { ...aac, bitrate: 64000 }, aac, { ...aac, is_original: false, bitrate: 256000 }, opus
  ] } }
  assert.equal(streamSelection(info, 'audio').format, aac)
  assert.equal(streamSelection(info, 'audio', 'opus').format, opus)
  info.streaming_data.adaptive_formats = [combined, avc]
  assert.equal(streamSelection(info, 'audio', 'opus').format, undefined)
})

test('yt-dlp selection respects browser compatibility and never substitutes muxed audio', () => {
  const base = { url: 'https://test.googlevideo.com', protocol: 'https', ext: 'mp4', acodec: 'none', vcodec: 'avc1', height: 1080 }
  const both = { ...base, acodec: 'mp4a.40.2', height: 360 }
  const high = { ...base, ext: 'webm', vcodec: 'vp9', height: 2160 }
  const result = { formats: [both, base, high, { ...base, height: 4320, protocol: 'm3u8_native' }] }
  assert.equal(extractedSelection(result, 'audio').format, undefined)
  assert.equal(extractedSelection(result, 'visual').format, base)
  assert.equal(extractedSelection(result, 'visual', 'vp9').format, high)
  const sound = { ...both, vcodec: 'none', ext: 'm4a' }
  result.formats.push(sound)
  assert.equal(extractedSelection(result, 'audio').format, sound)
})

test('codec negotiation is restricted by media type and never applied to HLS fragments', () => {
  const canPlayType = mime => mime.startsWith('video/webm') || mime.startsWith('audio/webm') ? 'probably' : ''
  const codecs = supportedCodecs({ canPlayType }, { canPlayType })
  assert.deepEqual(codecs, { visual: 'vp9', audio: 'opus' })
  assert.equal(codecProfile('audio', 'vp9,opus,other'), 'opus')
  assert.equal(codecProfile('visual', 'vp9,hevc,av1,opus,vp9'), 'av1,vp9,hevc')
  const path = attempt => sourcePath('t', 'id', 'visual', true, attempt, codecs.visual)
  assert.equal(path(0), '/api/media/play/t/visual/id/index.m3u8')
  assert.equal(path(1), '/api/media/play/t/visual/id?codecs=vp9')
  assert.equal(sourcePath('t', 'id', 'visual', false, 0, codecs.visual), '/api/media/play/t/visual/id?codecs=vp9')
  assert.equal(path(2), '/api/media/play/t/visual/id')
  assert.equal(sourcePath('t', 'id', 'audio', true, 0, codecs.audio), '/api/media/play/t/audio/id/index.m3u8')
  assert.equal(sourcePath('t', 'id', 'audio', true, 1, codecs.audio), '/api/media/play/t/audio/id?codecs=opus')
})

test('quality options are unique and limited to compatible streams, preserving the best fps at each height', () => {
  const fast = { ...avc, height: 720, fps: 60 }
  const info = { streaming_data: { adaptive_formats: [vp9, avc, { ...fast, fps: 30 }, fast, aac, combined] } }
  assert.deepEqual(streamSelection(info, 'visual'), { format: avc, qualities: [1080, 720] })
  assert.deepEqual(streamSelection(info, 'visual', 'vp9', 720), { format: fast, qualities: [2160, 1080, 720] })
  assert.equal(streamSelection(info, 'visual', '', 900).format, fast)
  assert.equal(streamSelection(info, 'visual', '', 480).format, fast)
  const low = { url: 'https://test.googlevideo.com', protocol: 'https', ext: 'mp4', acodec: 'none', vcodec: 'avc1', height: 480 }
  const result = { formats: [low, { ...low, height: 1080 }] }
  assert.deepEqual(extractedSelection(result, 'visual', '', 480), { format: low, qualities: [1080, 480] })
})

test('quality survives HLS and direct retries but is never sent with audio', () => {
  const path = (attempt, mode = 'visual', quality = 720) => sourcePath('t', 'id', mode, true, attempt, 'vp9', quality)
  assert.equal(path(0), '/api/media/play/t/visual/id/index.m3u8?quality=720')
  assert.equal(path(1), '/api/media/play/t/visual/id?codecs=vp9&quality=720')
  assert.equal(path(2), '/api/media/play/t/visual/id?quality=720')
  assert.equal(path(3, 'video'), '/api/media/play/t/video/id?quality=720')
  assert.equal(path(0, 'audio'), '/api/media/play/t/audio/id/index.m3u8')
  assert.equal(path(0, 'visual', 'direct'), '/api/media/play/t/visual/id?codecs=vp9')
  assert.equal(path(1, 'visual', 'direct'), '/api/media/play/t/visual/id/index.m3u8')
})

test('audio languages keep separate variants and choose the best compatible encoding for each', () => {
  const original = { ...aac, audio_track: { id: 'en-US.4', display_name: 'Inglese (US), originale' } }
  const italian = { ...aac, is_original: false, audio_track: { id: 'it.3', display_name: 'Italiano' } }
  const high = { ...italian, mime_type: opus.mime_type, bitrate: 250000 }
  const described = { ...italian, audio_track: { id: 'it.2', display_name: 'Italiano, audiodescrizione' } }
  const info = { streaming_data: { adaptive_formats: [
    high, described, original, italian, { ...aac, language: 'es', drm_track_type: 'protected' }
  ] } }
  const result = streamSelection(info, 'audio', 'opus')
  assert.equal(result.format, original)
  assert.equal(result.audioTrack, 'en-US.4')
  assert.deepEqual(result.audioTracks, [
    { id: 'en-US.4', label: 'Inglese (US), originale' },
    { id: 'it.3', label: 'Italiano' },
    { id: 'it.2', label: 'Italiano, audiodescrizione' }
  ])
  assert.equal(streamSelection(info, 'audio', '', 0, 'it.3').format, italian)
  assert.equal(streamSelection(info, 'audio', 'opus', 0, 'it.3').format, high)
  assert.equal(streamSelection(info, 'audio', 'opus', 0, 'fr.3').format, undefined)
  const fallback = { url: 'https://test.googlevideo.com', protocol: 'https', ext: 'm4a', acodec: 'mp4a', vcodec: 'none' }
  const formats = [{ ...fallback, language: 'fr' }, { ...fallback, language: 'it' }]
  assert.equal(extractedSelection({ formats }, 'audio', '', 0, 'it').format, formats[1])
})

test('audio choice survives direct and HLS retries without affecting picture requests', () => {
  const path = (attempt, mode = 'audio') => sourcePath('t', 'id', mode, true, attempt, 'opus', 0, 'en-US.4')
  assert.equal(path(0), '/api/media/play/t/audio/id/index.m3u8?track=en-US.4')
  assert.equal(path(1), '/api/media/play/t/audio/id?codecs=opus&track=en-US.4')
  assert.equal(path(2), '/api/media/play/t/audio/id?track=en-US.4')
  assert.equal(path(0, 'visual'), '/api/media/play/t/visual/id/index.m3u8')
})

test('the preferred locale selects the first audio stream, with variants, manual override and original fallback', () => {
  const track = (id, props) => ({ ...aac, is_original: false, audio_track: { id }, ...props })
  const original = track('en-US.4', { is_original: true })
  const italy = track('it.3')
  const description = track('it.2', { is_descriptive: true })
  const portugal = track('pt-PT.3')
  const brazil = track('pt-BR.3')
  const info = { streaming_data: { adaptive_formats: [original, description, italy, portugal, brazil] } }
  const pick = (lang, selected = '') => streamSelection(info, 'audio', '', 0, selected, lang).format
  assert.equal(pick('it-IT'), italy)
  assert.equal(pick('pt-BR'), brazil)
  assert.equal(pick('de'), original)
  assert.equal(pick('en', 'it.2'), description)
  assert.equal(pick('it', 'es.3'), undefined)
  const base = { url: 'https://test.googlevideo.com', protocol: 'https', ext: 'm4a', acodec: 'mp4a', vcodec: 'none' }
  const formats = [{ ...base, language: 'en', format_note: 'original' }, { ...base, language: 'it' }]
  assert.equal(extractedSelection({ formats }, 'audio', '', 0, '', 'it-IT').format, formats[1])
  assert.equal(sourcePath('t', 'id', 'audio', true, 0, '', 0, '', 'pt-BR'), '/api/media/play/t/audio/id/index.m3u8?lang=pt-BR')
  assert.equal(sourcePath('t', 'id', 'audio', true, 1, 'opus', 0, 'it.3', 'it'), '/api/media/play/t/audio/id?codecs=opus&lang=it&track=it.3')
})
