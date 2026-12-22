import test from 'node:test'
import assert from 'node:assert/strict'
import { createReleaseLookup } from '../src/music-releases.js'

const track = id => ({ video_id: id, album: { id: 'release-' + id }, title: 'Waves', author: 'Band' })
const detail = (id, date) => ({ id, snippet: {
  description: 'Released on: ' + date, categoryId: '10', publishedAt: '2024-06-05T00:00:00Z'
} })
const client = {
  async getUpNext(id) { return { contents: [track(id)] } },
  async getAlbum(id) { return { header: { subtitle: id.slice(8) + ' • 1999' } } }
}

test('discovery cards show the distributor date even decades later and preserve EP, album and single', async () => {
  let calls = 0
  const lookup = createReleaseLookup(async (_, resource, params) => {
    calls++
    assert.equal(resource, 'videos')
    return { items: params.id.split(',').reverse().map(id => detail(id, '1999-02-05')) }
  })
  const ids = ['EP', 'Album', 'Single']
  const rows = await lookup(ids, client, {})
  assert.deepEqual(rows.map(item => item.format), ['EP', 'Album', 'Singolo'])
  assert(rows.every(item => item.date === '1999-02-05' && !item.videoDate))
  assert.deepEqual(await lookup(['Album'], client, {}), [rows[1]])
  assert.equal(calls, 1)
})

test('verified audio counterparts and matching catalog entries can supply a video release', async () => {
  const music = {
    ...client,
    async getUpNext(id) {
      const video = { ...track(id), title: 'Band - Waves (Official Video)', author: 'Label', album: undefined }
      return { contents: [id === 'clip' ? { primary: video, counterpart: [track('EP')] } : video] }
    },
    async search() {
      const entry = { item_type: 'song', title: 'Waves', artists: [{ name: 'Band' }], id: 'audio', album: { id: 'release-Album' } }
      return { contents: [{ contents: [
        { ...entry, title: 'Waves (Live)', id: 'live' },
        { ...entry, artists: [{ name: 'Other' }], id: 'other' },
        entry
      ] }] }
    }
  }
  const lookup = createReleaseLookup(async () => ({ items: [detail('EP', '2000-02-29'), detail('audio', '1999-05-04')] }))
  const rows = await lookup(['clip', 'video'], music, {})
  assert.deepEqual(rows.map(x => [x.id, x.format, x.date]), [['clip', 'EP', '2000-02-29'], ['video', 'Album', '1999-05-04']])
})

test('an invalid date falls back to the catalog year and a video publication stays separate', async () => {
  const lookup = createReleaseLookup(async () => ({ items: [detail('EP', '1999-02-29'), detail('video', '')] }))
  const music = {
    ...client,
    async getUpNext(id) {
      if (id === 'error') throw Error('unavailable')
      return { contents: [track(id === 'video' ? 'unrelated' : id)] }
    }
  }
  const [album, video, unavailable] = await lookup(['EP', 'video', 'error'], music, {})
  assert.equal(album.date, '1999')
  assert.equal(album.videoDate, undefined)
  assert.equal(video.date, undefined)
  assert.equal(video.format, undefined)
  assert.equal(video.videoDate, '2024-06-05')
  assert.equal(unavailable.date, undefined)
  assert.equal(unavailable.format, undefined)
})
