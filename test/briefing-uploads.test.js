import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listUploads } from '../src/account.js'

const channelId = 'UC' + 'a'.repeat(22)
const since = Date.UTC(2026, 11, 20)
const playlist = { items: [{ contentDetails: { relatedPlaylists: { uploads: 'uploads' } } }] }
const item = (id, published = since) => ({
  contentDetails: { videoId: String(id), videoPublishedAt: new Date(published).toISOString() }
})

test('all pages of uploads and batches of metadata, including undated rows, overlap and older retries', async () => {
  const pages = [
    { items: Array.from({ length: 50 }, (_, i) => item(i)), nextPageToken: 'one' },
    { items: [], nextPageToken: 'two' },
    { items: [item('old', since - 1), item(49), { contentDetails: { videoId: 'unknown' } }], nextPageToken: 'three' },
    { items: Array.from({ length: 50 }, (_, i) => item(50 + i)), nextPageToken: 'four' },
    { items: [item(100), item('live'), item('hidden')], nextPageToken: 'five' },
    { items: [item('old', since - 1)], nextPageToken: 'unused' }
  ]
  const tokens = []
  const batches = []
  const results = await listUploads(channelId, since, new Set(['retry', 'hidden']), async (resource, params) => {
    if (resource === 'channels') return playlist
    if (resource === 'playlistItems') {
      tokens.push(params.pageToken)
      assert.equal(params.playlistId, 'uploads')
      return pages.shift()
    }
    assert.equal(resource, 'videos')
    const ids = params.id.split(',')
    batches.push(ids.length)
    return { items: ids.map(id => ({
      id, status: { privacyStatus: id === 'hidden' ? 'private' : 'public' },
      contentDetails: { duration: 'PT30S' },
      snippet: { channelId, title: id, publishedAt: new Date(id === 'retry' ? since - 10 : since).toISOString(),
        liveBroadcastContent: id === 'live' ? 'live' : 'none' }
    })) }
  })
  assert.deepEqual(tokens, [undefined, 'one', 'two', 'three', 'four', 'five'])
  assert.deepEqual(batches, [50, 50, 5])
  assert.equal(results.length, 103)
  assert.deepEqual(new Set(results.map(r => r.id)), new Set(['unknown', 'retry', ...Array.from({ length: 101 }, (_, i) => String(i))]))
})

test('a looping or broken continuation fails the scan instead of marking partial results complete', async () => {
  for (const page of [{ items: [], nextPageToken: 'same' }, {}]) {
    const read = async resource => resource === 'channels' ? playlist : page
    await assert.rejects(listUploads(channelId, since, new Set(), read), { status: 502 })
  }
})

test('an empty initial window falls back to the latest public release, paging past unavailable uploads', async () => {
  const dates = { live: since, hidden: since - 1, old: since - 200, latest: since - 100, simultaneous: since - 100 }
  async function fetch(initial) {
    const pages = [
      { items: [item('live')], nextPageToken: 'two' },
      { items: [item('hidden', dates.hidden)], nextPageToken: 'three' },
      { items: ['old', 'latest', 'simultaneous'].map(id => item(id, dates[id])), nextPageToken: 'unused' }
    ]
    return listUploads(channelId, since, new Set(), async (resource, params) => {
      if (resource === 'channels') return playlist
      if (resource === 'playlistItems') return pages.shift()
      return { items: params.id.split(',').map(id => ({
        id, status: { privacyStatus: id === 'hidden' ? 'private' : 'public' }, contentDetails: { duration: 'PT30S' },
        snippet: { channelId, title: id, publishedAt: new Date(dates[id]).toISOString(),
          liveBroadcastContent: id === 'live' ? 'upcoming' : 'none' }
      })) }
    }, initial)
  }
  assert.deepEqual((await fetch(true)).map(v => v.id), ['latest', 'simultaneous'])
  assert.deepEqual(await fetch(false), [])
})
