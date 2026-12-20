import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeFeed } from '../src/home.js'
import { createHomeProfile, homeChannels } from '../src/home-profile.js'

const video = (id, fields) => ({
  id, kind: 'video', duration: 600, title: 'Racconto ' + id, author: 'Autore ' + id, ...fields
})
const videos = (count, prefix) => Array.from({ length: count }, (_, i) => video(prefix + i))
const batch = (items, next) => ({ shelves: [{ items }], more: next && (async () => next) })
const rows = page => page.shelves.flatMap(row => row.items)
const services = {
  load: async () => batch(videos(13, 'base')),
  profile: async () => ({ subscriptions: [], history: [] }),
  channels: async (_, videos) => new Map(videos.map(item => [item.id, { id: 'channel-' + item.id }])),
  related: async () => videos(15, 'vicino'),
  search: async query => videos(10, query).map(item => ({ ...item, title: 'Altrove ' + item.id }))
}

test('Home keeps the first four, then delivers 60/25/15 across uneven, independently resumed pages', async () => {
  const native = videos(25, 'base')
  native[3] = { id: 'mix', kind: 'playlist' }
  const last = batch(native.slice(16))
  const middle = batch(native.slice(6, 16), last)
  const feed = createHomeFeed({ ...services, load: async () => batch(native.slice(0, 7), middle) })
  const first = await feed({}, { version: 'v1' })
  assert.deepEqual(rows(first), native.slice(0, 4))
  const second = await first.more({}, { version: 'v1' })
  assert.deepEqual(rows(await first.more({}, { version: 'v1' })), rows(second))
  const all = [...rows(first), ...rows(second), ...rows(await second.more({}, { version: 'v1' }))]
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
    profile: async () => ({ subscriptions: [], history: [video('old', { title: 'Astronomia', author: 'Già noto' })] }),
    related: async () => [
      video('old'), video('same', { author: 'gia noto' }), video('music', { isMusic: true }),
      video('short', { duration: 90 }), video('mix', { kind: 'playlist' }), video('resume', { resumeSeconds: 60 }),
      video('seen', { watchedPercent: 100 }), video('dup', { title: 'Racconto base3' }),
      video('copy', { author: 'Autore shelf' }), video('bait', { title: 'Non crederai ai tuoi occhi!!!' }),
      video('valid')
    ],
    search: async () => [video('known', { title: 'Astronomia moderna' }), video('outside', { title: 'Restauro' })]
  })
  const cards = rows(await feed({}, { version: 'v1' }))
  assert.deepEqual(cards.filter(i => i.homeDiscovery).map(i => i.id), ['shelf', 'outside', 'valid'])
  assert.deepEqual(cards.filter(i => !i.homeDiscovery), videos(13, 'base'))
})

test('Home rotates public topics and skips recent discoveries only for the same account', async () => {
  const queries = []
  const feed = createHomeFeed({ ...services, search: async query => {
    queries.push(query)
    return services.search(query)
  } })
  const ids = async version => rows(await feed({}, { version })).filter(i => i.homeDiscovery).map(i => i.id)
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
    ...services, related: unavailable, search: unavailable,
    load: async () => batch([video('done', { watchedPercent: 100 }), ...original])
  })
  assert.deepEqual(rows(await feed({}, { version: 'v1' })), original)
})

test('both discovery pools reject subscriptions and older history by channel ID, even after a rename', async () => {
  const account = { version: 'v1' }
  const watched = [video('old1'), video('old2'), video('old3')]
  const history = async () => ({ items: watched.slice(0, 1), more: async () => ({
    items: watched.slice(1, 2), more: async () => ({ items: watched.slice(2) })
  }) })
  const requests = []
  const data = async (_, resource, params) => {
    if (resource === 'subscriptions') {
      assert.equal(params.mine, 'true')
      requests.push(params.pageToken)
      if (!params.pageToken) return { items: [], nextPageToken: 'next' }
      return { items: [{ snippet: { title: 'Original name', resourceId: { channelId: 'followed' } } }] }
    }
    const ids = { old3: 'familiar', known: 'familiar', renamed: 'followed', music: 'song' }
    return { items: params.id.split(',').filter(id => id !== 'unknown').map(id => ({
      id, snippet: { channelId: ids[id] || id, categoryId: id === 'music' ? '10' : '22' }
    })) }
  }
  const blocked = ['known', 'renamed', 'unknown', 'music'].map(id => video(id, { title: 'Altro ' + id }))
  const native = videos(13, 'base')
  native[0].author = 'Original name'
  const feed = createHomeFeed({
    ...services, load: async () => batch(native),
    profile: createHomeProfile(history, data), channels: (account, items) => homeChannels(account, items, data),
    related: async () => [...blocked, video('near')],
    search: async () => [...blocked, video('outside', { title: 'Geologia' })]
  })
  const result = rows(await feed({}, account))
  assert.deepEqual(requests, [undefined, 'next'])
  assert.deepEqual(result.filter(item => item.homeDiscovery).map(item => item.id), ['near', 'outside'])
  assert.deepEqual(result.filter(item => !item.homeDiscovery), native)
})

test('incomplete subscription pages, history errors or unavailable channel metadata never certify discoveries', async () => {
  const fail = async () => { throw Error('offline') }
  const incomplete = createHomeProfile(async () => ({ items: [] }), async (_, resource, params) => {
    if (params.pageToken) return fail()
    return { items: [], nextPageToken: 'missing' }
  })
  for (const overrides of [{ profile: incomplete }, { profile: fail }, { channels: fail }]) {
    const feed = createHomeFeed({ ...services, ...overrides })
    assert.deepEqual(rows(await feed({}, { version: 'v1' })), videos(13, 'base'))
  }
})

test('profile caches per account, updates subscriptions on refresh and resolves only new history IDs', async () => {
  let subscriptionCalls = 0
  let current = videos(110, 'history')
  const batches = []
  const profile = createHomeProfile(async () => ({ items: current }), async (account, resource, params) => {
    if (resource === 'subscriptions') {
      subscriptionCalls++
      return { items: [{ snippet: { title: 'Creator', resourceId: { channelId: account.version + subscriptionCalls } } }] }
    }
    const ids = params.id.split(',')
    batches.push(ids.length)
    return { items: ids.map(id => ({ id, snippet: { channelId: 'owner' + id } })) }
  })
  const account = { version: 'a' }
  const [first, concurrent] = await Promise.all([profile({}, account), profile({}, account)])
  assert.equal(first, concurrent)
  assert.equal(await profile({}, account), first)
  current = [video('new'), current[0]]
  const updated = await profile({}, account, true)
  assert.equal(updated.history.length, 111)
  assert.equal(updated.subscriptions[0].id, 'a2')
  const different = await profile({}, { version: 'b' })
  assert.equal(different.history.length, 2)
  assert.equal(different.subscriptions[0].id, 'b3')
  assert.deepEqual(batches, [50, 50, 10, 1, 2])
})
