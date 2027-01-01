import { test } from 'node:test'
import assert from 'node:assert/strict'
import { downloadCover } from '../src/download-cover.js'
import { coverPath } from '../public/downloads.js'
import { playlistPlan } from '../public/download-playlists.js'

const id = 'example1234'
const thumbnail = 'https://lh3.googleusercontent.com/album=s640'
const base = 'https://i.ytimg.com/vi/' + id + '/'
const fetchCover = value => downloadCover(id, value, new AbortController().signal)
const jpeg = () => new Response('image', { headers: { 'content-type': 'image/jpeg' } })

test('album art is passed to the downloader without persisting the signed URL in playlist metadata', async t => {
  const covers = new Map()
  const plan = await playlistPlan({ id: 'OLAKtest', thumbnail }, async () => ({ items: [{ id, thumbnail: base + 'hqdefault.jpg' }] }),
    (key, url) => covers.set(key, url))
  assert.equal(covers.get(id), thumbnail)
  assert.ok(!JSON.stringify(plan).includes(thumbnail))
  const upstream = t.mock.method(globalThis, 'fetch', jpeg)
  assert.equal((await fetchCover(thumbnail)).data.toString(), 'image')
  assert.equal(upstream.mock.calls[0].arguments[0], thumbnail)
  assert.equal(upstream.mock.calls[0].arguments[1].redirect, 'error')
})

test('only approved image URLs are tried, other inputs fall back to the video thumbnail', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', jpeg)
  for (const url of ['https://lh3.googleusercontent.com.invalid/image', 'https://example.org/a',
    'http://lh3.googleusercontent.com/image', 'https://music.youtube.com/watch',
    'https://yt3.ggpht.com:444/cover', 'https://i.ytimg.com/vi/other000000/custom.jpg',
    base + 'hqdefault.jpg']) {
    await fetchCover(url)
    assert.equal(upstream.mock.calls.at(-1).arguments[0], base + 'maxresdefault.jpg')
  }
})

test('missing or non-image covers fall back and oversized streams are discarded', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', jpeg)
  fetch.mock.mockImplementationOnce(() => new Response('unavailable', { status: 404 }))
  fetch.mock.mockImplementationOnce(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }), 1)
  assert.equal((await fetchCover(thumbnail)).type, 'image/jpeg')
  assert.equal(fetch.mock.calls[2].arguments[0], base + 'hqdefault.jpg')
  fetch.mock.mockImplementation(() => new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } }))
  assert.equal(await fetchCover(), undefined)
})

test('offline artwork is addressed only by the local key and a missing cover needs no network', () => {
  assert.equal(coverPath({ key: 'demo', cover: 500, item: { id, thumbnail } }), '/offline/demo/cover')
  assert.equal(coverPath({ key: 'demo', item: { id, thumbnail } }), '')
})
