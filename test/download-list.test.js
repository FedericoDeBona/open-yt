import { test } from 'node:test'
import assert from 'node:assert/strict'
import { downloadKind, downloadProgress } from '../public/downloads.js'

test('download rows distinguish standalone music, audio, video and collections', () => {
  const song = { item: { id: 'song0000001' } }
  assert.equal(downloadKind(song, true), 'music')
  assert.equal(downloadKind(song, false), 'audio')
  assert.equal(downloadKind({ ...song, height: 720 }, true), 'video')
  assert.equal(downloadKind({ item: { id: 'OLAKtest', kind: 'playlist' } }, true), 'album')
  assert.equal(downloadKind({ item: { id: 'PLtest', kind: 'playlist' } }, true), 'queue')
})

test('the list counts saved tracks and only a fraction of the current file', () => {
  const job = { done: 3, files: 8, bytes: 97, total: 100 }
  assert.deepEqual(downloadProgress(job), { status: '4 di 8', value: (3 + 0.97) / 8 })
  assert.deepEqual(downloadProgress({ ...job, waiting: 'offline' }), { status: 'In pausa', value: (3 + 0.97) / 8 })
  assert.deepEqual(downloadProgress({ ...job, total: 0 }), { status: '4 di 8', value: 3 / 8 })
  assert.deepEqual(downloadProgress({ bytes: 97, total: 100 }), { status: '97%', value: 0.97 })
  assert.deepEqual(downloadProgress({ stage: 'In coda…' }), { status: 'In coda…', value: null })
})
