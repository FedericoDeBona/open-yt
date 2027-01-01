import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WatchPositions } from '../public/progress.js'

const data = new Map()
globalThis.localStorage = {
  getItem: key => data.get(key),
  setItem: (key, value) => data.set(key, value),
  removeItem: key => data.delete(key)
}

test('prefer a YouTube timestamp over its rounded overlay and restart completed videos', () => {
  const positions = new WatchPositions()
  positions.open('first')
  const video = { id: 'one', duration: 200, watchedPercent: 10, resumeSeconds: 12 }
  positions.remember([video])
  assert.deepEqual(positions.get(video), { time: 12, percent: 6 })
  assert.deepEqual(positions.get({ id: 'two', duration: 80, watchedPercent: 25 }), { time: 20, percent: 25 })
  assert.deepEqual(positions.get({ id: 'three', duration: 80, watchedPercent: 100 }), { time: 0, percent: 100 })
  positions.save('one', 199, 200)
  assert.deepEqual(positions.get(video), { time: 0, percent: 100 })
})

test('finished and explicitly marked videos leave recommendations without suppressing Music, playlists or partial plays', () => {
  const positions = new WatchPositions()
  const video = { id: 'video', duration: 500, resumeSeconds: 100 }
  positions.open('marked')
  assert.equal(positions.watched(video), false)
  positions.save(video.id, 500, 500)
  assert.equal(positions.watched(video), true)
  assert.equal(positions.watched({ ...video, fromMusic: true }), false)
  assert.equal(positions.watched({ ...video, kind: 'playlist' }), false)
  assert.equal(positions.watchedOnYouTube(video), false)
  positions.open('reader')
  positions.save(video.id, 100, 500)
  assert.equal(positions.confirmWatched({ id: video.id, verified: false, watchedPercent: 100 }), false)
  assert.equal(positions.watched(video), false)
  assert.equal(positions.confirmWatched({ id: video.id, verified: true, watchedPercent: 100 }), true)
  positions.remember([{ ...video, watchedPercent: 20 }])
  assert.equal(positions.watchedOnYouTube(video), true)
  assert.deepEqual(positions.get(video), { time: 0, percent: 100 })
  positions.save(video.id, 31, 500)
  assert.equal(positions.watched(video), true)
  assert.equal(positions.get(video).time, 31)
  positions.confirmWatched({ id: video.id, verified: true, watchedPercent: 100 })
  assert.deepEqual(positions.get(video), { time: 0, percent: 100 })
  positions.open('reader')
  assert.equal(positions.local.has(video.id), false)
  assert.equal(positions.watched(video), false)
  assert.equal(positions.watched({ ...video, watchedPercent: 100 }), true)
})

test('retain multiple positions and rewinds across reloads, isolated by account', () => {
  const positions = new WatchPositions()
  localStorage.setItem('openyt-position', 'old:12')
  positions.open('account')
  positions.save('one', 40, 100)
  positions.save('two', 80, 100)
  positions.save('one', 25, 100)
  positions.open('other')
  assert.equal(positions.get({ id: 'one' }).time, 0)
  positions.open('account')
  assert.equal(positions.get({ id: 'old' }).time, 12)
  assert.equal(positions.get({ id: 'two' }).time, 80)
  assert.equal(positions.get({ id: 'one', resumeSeconds: 40 }).time, 25)
})

test('stale YouTube responses do not override a local seek, but a fresh timestamp can', t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const positions = new WatchPositions()
  positions.open('sync')
  const item = { id: 'one', duration: 100, resumeSeconds: 60 }
  positions.save(item.id, 12, 100)
  positions.sent(item.id, 12)
  positions.remember([item])
  now += 300000
  assert.equal(positions.get(item).time, 12)
  positions.remember([item])
  assert.equal(positions.get(item).time, 60)
})

test('Music skips bookmarks without resetting Home unless YouTube identifies a song', () => {
  const positions = new WatchPositions()
  positions.open('music')
  const item = { id: 'dQw4w9WgXcQ', title: 'Video', duration: 100, resumeSeconds: 30, watchedPercent: 30 }
  const song = { ...item, fromMusic: true }
  positions.remember([item])
  assert.deepEqual(positions.get(song), { time: 0, percent: 0 })
  positions.save(item.id, 65, 100)
  positions.rememberPlayer(song, 'audio')
  positions.open('music')
  assert.deepEqual(positions.get(song), { time: 0, percent: 0 })
  assert.deepEqual(positions.get(item), { time: 65, percent: 65 })
  assert.equal(positions.lastPlayer().keepPosition, 0)
  assert.equal(positions.lastPlayer().mode, 'audio')
  positions.remember([{ id: item.id, isMusic: true }])
  assert.equal(positions.get(item).time, 0)
})

test('the last player is scoped to the account and ignores invalid or expired stream data', () => {
  const positions = new WatchPositions()
  positions.open('player')
  const item = { id: 'dQw4w9WgXcQ', title: 'Video', duration: 120, author: 'Canale', ticket: 'private' }
  positions.rememberPlayer(item, 'video')
  positions.save(item.id, 52, 124)
  positions.open('someone-else')
  assert.equal(positions.lastPlayer(), null)
  positions.open('player')
  assert.deepEqual(positions.lastPlayer(), {
    item: { id: item.id, title: item.title, author: item.author, duration: 124, fromMusic: false },
    mode: 'video', keepPosition: 52
  })
  positions.save(item.id, 124, 124)
  assert.equal(positions.lastPlayer().keepPosition, 0)
  for (const value of ['invalid', '{"item":{"id":"../bad"},"mode":"audio"}']) {
    localStorage.setItem(positions.playerKey, value)
    assert.equal(positions.lastPlayer(), null)
  }
})

test('only a reload of this account restores the expanded video and its exact playhead', t => {
  const tab = new Map()
  globalThis.sessionStorage = {
    getItem: key => tab.get(key), setItem: (key, value) => tab.set(key, value), removeItem: key => tab.delete(key)
  }
  t.after(() => { delete globalThis.sessionStorage })
  const positions = new WatchPositions()
  positions.open('first')
  const item = { id: 'abcdefghijk', title: 'Music', fromMusic: true, ticket: 'private' }
  const view = { time: 23.75, playing: true, fullscreen: true, cinema: false }
  positions.rememberReload(item, view)
  assert.ok(!tab.get('openyt-reload').includes('private'))
  const reload = positions.takeReload('reload')
  assert.equal(reload.item.id, item.id)
  assert.equal(reload.keepPosition, view.time)
  assert.equal(reload.paused, false)
  assert.equal(reload.fullscreen, true)
  assert.equal(positions.takeReload('reload'), null)

  positions.rememberReload(item, { ...view, playing: false, fullscreen: false, cinema: true })
  const paused = positions.takeReload('reload')
  assert.ok(paused.paused && paused.cinema && !paused.fullscreen)
  for (const type of ['navigate', 'back_forward']) {
    positions.rememberReload(item, view)
    assert.equal(positions.takeReload(type), null)
  }
  positions.rememberReload(item, view)
  positions.rememberReload(null)
  assert.equal(positions.takeReload('reload'), null)
  positions.rememberReload(item, view)
  positions.open('second')
  assert.equal(positions.takeReload('reload'), null)
})

test('restoring the player distinguishes an explicit queue entry from a direct play of the same video', () => {
  const positions = new WatchPositions()
  positions.open('queue')
  const item = { id: 'abcdefghijk', title: 'Video' }
  positions.rememberPlayer({ ...item, order: 0 }, 'video')
  assert.equal(positions.lastPlayer().item.order, 0)
  positions.rememberPlayer(item, 'video')
  assert.equal(positions.lastPlayer().item.order, undefined)
})

test('cold restart remembers the occurrence in a downloaded collection without copying its contents', () => {
  const positions = new WatchPositions()
  positions.open('offline')
  const item = { id: 'example1234', title: 'Esempio', fromMusic: true, duration: 90 }
  const group = { key: 'playlist:offline:PLdemo', tracks: [item, item] }
  positions.rememberPlayer(item, 'audio', { group, index: 1, key: 'private-file' })
  assert.doesNotMatch(localStorage.getItem(positions.playerKey), /tracks|private-file/)
  positions.open('different')
  assert.equal(positions.lastPlayer(), null)
  positions.open('offline')
  assert.deepEqual(positions.lastPlayer().collection, { key: group.key, index: 1 })
  positions.rememberPlayer(item, 'audio')
  assert.equal(positions.lastPlayer().collection, undefined)
})
