import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeFeed } from '../src/home.js'

const video = (id, fields) => ({
  id, kind: 'video', duration: 600, title: 'Racconto ' + id, author: 'Autore ' + id, ...fields
})
const videos = (count, prefix) => Array.from({ length: count }, (_, i) => video(prefix + i))
const batch = (items, next) => ({ shelves: [{ items }], more: next && (async () => next) })
const rows = page => page.shelves.flatMap(row => row.items)
const services = {
  load: async () => batch(videos(13, 'base')),
  history: async () => [],
  related: async () => videos(15, 'vicino'),
  search: async query => videos(10, query).map(item => ({ ...item, title: 'Altrove ' + item.id }))
}

test('Home keeps the first four, then delivers 60/25/15 across uneven, independently resumed pages', async () => {
  const native = videos(25, 'base')
  native[3] = { id: 'mix', kind: 'playlist' }
  const last = batch(native.slice(16))
  const middle = batch(native.slice(6, 16), last)
  const feed = createHomeFeed({ ...services, load: async () => batch(native.slice(0, 7), middle) })
  const first = await feed({}, 'v1')
  assert.deepEqual(rows(first), native.slice(0, 4))
  const second = await first.more({})
  assert.deepEqual(rows(await first.more({})), rows(second))
  const all = [...rows(first), ...rows(second), ...rows(await second.more({}))]
  assert.deepEqual(all.filter(item => !item.homeDiscovery), native)
  assert.equal(new Set(all.map(item => item.id)).size, all.length)
  for (const cards of [all.slice(0, 20), all.slice(20, 40)]) {
    assert.equal(cards.filter(item => !item.homeDiscovery).length, 12)
    assert.equal(cards.filter(item => item.homeDiscovery === 'near').length, 5)
    assert.equal(cards.filter(item => item.homeDiscovery === 'outside').length, 3)
  }
})

test('discoveries exclude familiar authors, watched videos, music, duplicates and overlapping outside topics', async () => {
  const feed = createHomeFeed({
    ...services,
    load: async () => ({ ...batch(videos(13, 'base')), topics: [video('shelf', { title: 'Racconto locale' })] }),
    history: async () => [video('old', { title: 'Astronomia', author: 'Già noto' })],
    related: async () => [
      video('old'), video('same', { author: 'gia noto' }), video('music', { isMusic: true }),
      video('short', { duration: 90 }), video('mix', { kind: 'playlist' }), video('resume', { resumeSeconds: 60 }),
      video('seen', { watchedPercent: 100 }), video('dup', { title: 'Racconto base3' }),
      video('copy', { author: 'Autore shelf' }), video('bait', { title: 'Non crederai ai tuoi occhi!!!' }),
      video('valid')
    ],
    search: async () => [video('known', { title: 'Astronomia moderna' }), video('outside', { title: 'Restauro' })]
  })
  const cards = rows(await feed({}, 'v1'))
  assert.deepEqual(cards.filter(i => i.homeDiscovery).map(i => i.id), ['shelf', 'outside', 'valid'])
  assert.deepEqual(cards.filter(i => !i.homeDiscovery), videos(13, 'base'))
})

test('Home rotates public topics and skips recent discoveries only for the same account', async () => {
  const queries = []
  const feed = createHomeFeed({ ...services, search: async query => {
    queries.push(query)
    return services.search(query)
  } })
  const ids = async version => rows(await feed({}, version)).filter(i => i.homeDiscovery).map(i => i.id)
  const first = await ids('aa')
  const second = await ids('aa')
  assert.equal(new Set(queries).size, 6)
  assert.ok(second.length && !second.some(id => first.includes(id)))
  assert.ok((await ids('bb')).includes('vicino0'))
})

test('unavailable extra sources leave native recommendations in order, filtering completed videos', async () => {
  const unavailable = async () => { throw Error('offline') }
  const original = videos(13, 'base')
  const feed = createHomeFeed({
    load: async () => batch([video('done', { watchedPercent: 100 }), ...original]),
    history: unavailable, related: unavailable, search: unavailable
  })
  assert.deepEqual(rows(await feed({}, 'v1')), original)
})
