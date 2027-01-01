import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findChannels } from '../src/channel-finder.js'
import { playlists, playlistUploads, resolvePlaylist } from '../src/briefing-playlists.js'
import { createBriefing } from '../src/briefing.js'
import { edition } from '../public/briefing-model.js'
import { lifetime } from '../src/briefing-memory.js'

const channel = 'UC' + 'a'.repeat(22)
const guest = 'UC' + 'b'.repeat(22)
const one = 'PL12345678901', two = 'PL12345678902'
const now = Date.UTC(2026, 11, 24)
const since = now - lifetime
const series = id => ({ id, kind: 'playlist', name: id === one ? 'Stories' : 'Altre', channelId: channel, channelName: 'Chora Media' })
const row = id => ({ id, snippet: { channelId: channel, channelTitle: 'Chora Media', title: series(id).name },
  status: { privacyStatus: 'public', podcastStatus: id === one ? 'enabled' : undefined }, contentDetails: { itemCount: 6 } })
const video = (id, channelId = channel) => ({ id, channelId, channelName: channelId === channel ? 'Chora Media' : 'Ospite',
  title: 'Episodio ' + id, published: now - 60_000, duration: 300 })

test('playlist links, shared episodes, podcasts and YouTube Music resolve only validated YouTube lists', async () => {
  const calls = []
  const find = (q, mode = 'playlist') => findChannels({ q, mode }, 'session', async (q, session, cursor, type) => {
    calls.push(type)
    return { items: [{ id: one }, { id: one }, { id: 'RDmix' }] }
  }, async ref => ({ id: channel, name: ref }), async ({ ids }) => ids.map(series))
  for (const q of [one, 'youtube.com/playlist?list=' + one, 'https://youtu.be/12345678901?list=' + one,
    'https://music.youtube.com/playlist?list=' + one + '&si=abc', 'https://www.youtube.com/watch?v=12345678901&list=' + one]) {
    assert.deepEqual(await find(q, 'channel'), [series(one)])
  }
  for (const q of ['https://youtube.com.evil/playlist?list=' + one, 'https://youtube.com/playlist?list=WL',
    'https://user@youtube.com/playlist?list=' + one, 'https://youtube.com/playlist?list=PL%2Fbad']) {
    await assert.rejects(find(q), { status: 400 })
  }
  assert.equal((await find('@choramedia'))[0].browseSeries, true)
  assert.deepEqual(await find('Stories Chora Media'), [series(one)])
  assert.deepEqual(calls, ['playlist'])
})

test('the catalogue follows every page and filters private and unrelated series', async () => {
  const request = async (resource, args) => {
    assert.equal(resource, 'playlists')
    assert.equal(args.channelId, channel)
    return args.pageToken ? { items: [row(one), row(two)] } : { items: [
      row(one), { ...row('PLhidden'), status: { privacyStatus: 'unlisted' } },
      { ...row('PLother'), snippet: { title: 'Altro', channelId: guest } }], nextPageToken: 'next' }
  }
  const sources = await playlists({ channelId: channel }, request)
  assert.deepEqual(sources.map(c => [c.id, c.podcast]), [[one, true], [two, false]])
  await assert.rejects(resolvePlaylist(one, async () => ({ items: [row(two)] })), { status: 404 })
  await assert.rejects(playlists({ channelId: channel }, async () => ({ items: [], nextPageToken: 'loop' })), { status: 502 })
})

test('unordered playlists find all recent publications, check membership on retry and keep the real uploader', async () => {
  const item = (videoId, time) => ({ contentDetails: { videoId, videoPublishedAt: new Date(time).toISOString() } })
  let batches = []
  const request = async (resource, params) => {
    if (resource === 'playlists') return { items: [row(one)] }
    if (resource === 'playlistItems') return !params.pageToken
      ? { items: [item('old', since - 1), item('retry', since - 2)], nextPageToken: 'next' }
      : { items: [...Array.from({ length: 60 }, (_, i) => item(String(i), since)), item('live', now), item('hidden', now)] }
    const ids = params.id.split(',')
    batches.push(ids)
    return { items: ids.map(id => ({ id, contentDetails: { duration: 'PT30S' },
      status: { privacyStatus: id === 'hidden' ? 'private' : 'public' },
      snippet: { channelId: guest, channelTitle: 'Ospite', title: id, liveBroadcastContent: id === 'live' ? 'live' : 'none',
        publishedAt: new Date(id === 'retry' ? since - 2 : since).toISOString() } })) }
  }
  const results = await playlistUploads(one, since, new Set(['retry', 'removed']), false, request)
  assert.deepEqual(batches.map(b => b.length), [50, 13])
  assert.equal(results.length, 61)
  assert.ok(results.every(v => v.channelId === guest && v.channelName === 'Ospite'))
  assert.ok(results.some(v => v.id === 'retry'))
  assert.ok(!batches.flat().includes('removed'))
})

test('a quiet series recovers the newest available episode regardless of playlist order, only initially', async () => {
  const request = async (resource, params) => {
    if (resource === 'playlists') return { items: [row(one)] }
    if (resource === 'playlistItems') return { items: [9, 2, 1, 4].map(n => ({
      contentDetails: { videoId: String(n), videoPublishedAt: new Date(since - n).toISOString() } })) }
    return { items: params.id.split(',').filter(id => id !== '1').map(id => ({
      id, status: { privacyStatus: 'public' }, contentDetails: { duration: 'PT30S' },
      snippet: { channelId: channel, title: id, liveBroadcastContent: 'none', publishedAt: new Date(since - id).toISOString() } })) }
  }
  assert.deepEqual((await playlistUploads(one, since, new Set(), true, request)).map(x => x.id), ['2'])
  assert.deepEqual(await playlistUploads(one, since, new Set(), false, request), [])
})

function fixture(initial, options = {}) {
  let snapshot = initial, time = now
  const calls = []
  const open = () => createBriefing({
    now: () => time, random: () => 0, account: () => ({}), load: () => structuredClone(snapshot),
    persist: (_, value) => { snapshot = structuredClone(value) },
    resolve: async id => ({ id, name: 'Chora Media' }), catalog: async ({ ids }) => ids.map(series),
    uploads: async () => [video('shared'), video('other')], episodes: async id => [video('shared'), video(id, guest)],
    group: async () => [], analyze: async (_, v) => {
      calls.push(v.id)
      return { parts: [{ title: 'Notizia', summary: 'Contenuto ' + v.id, start: 5 }] }
    }, ...options
  })
  return { open, calls, advance: ms => { time += ms } }
}

test('replacing a channel with two series reuses its analysis, preserves overlap and resumes after restart', async () => {
  const store = fixture()
  let feed = store.open()
  await feed.add(channel)
  await feed.refresh()
  await feed.selectSeries(channel, [one, two])
  await feed.refresh()
  const data = feed.view()
  assert.deepEqual(data.channels.map(c => c.id), [one, two])
  assert.notEqual(data.channels[0].nextCheck, data.channels[1].nextCheck)
  assert.deepEqual(store.calls.sort(), ['shared', 'other', one, two].sort())
  assert.equal(data.videos.length, 3)
  assert.equal(data.stories.length, 3)
  const articles = edition(data)
  const shared = articles.find(a => a.parts[0].videoId === 'shared').parts[0].video
  assert.deepEqual(shared.series, ['Stories', 'Altre'])
  assert.equal(shared.channel.id, channel)
  assert.equal(articles.find(a => a.parts[0].videoId === one).parts[0].video.channel.name, 'Ospite')
  feed = store.open()
  feed.remove(one)
  await feed.refresh()
  assert.deepEqual(new Set(feed.view().videos.map(v => v.id)), new Set(['shared', two]))
  assert.equal(store.calls.length, 4)
  feed.remove(two)
  assert.equal(feed.view().stories.length, 0)
})

test('source changes are atomic if a playlist is unavailable or belongs to another publisher', async () => {
  const store = fixture(undefined, { episodes: async id => {
    if (id === two) throw Error('failed page')
    return [video('new')]
  } })
  const feed = store.open()
  await feed.add(channel)
  await feed.refresh()
  const before = feed.view()
  await assert.rejects(feed.selectSeries(channel, [one, two]), /failed page/)
  await assert.rejects(feed.selectSeries(guest, [one]), { status: 400 })
  assert.deepEqual(feed.view(), before)
})

test('scheduled playlist scans never import other channel videos and drop removed episodes only after a complete scan', async () => {
  let count = 0
  const store = fixture(undefined, {
    uploads: () => assert.fail(),
    episodes: async () => {
      if (++count === 2) throw Error('unavailable')
      return [video(count === 1 ? 'before' : 'after')]
    }
  })
  const feed = store.open()
  await feed.selectSeries(channel, [one])
  await feed.refresh()
  store.advance(45 * 60_000)
  await feed.refresh()
  assert.equal(feed.view().videos[0].id, 'before')
  store.advance(45 * 60_000)
  await feed.refresh()
  assert.deepEqual(feed.view().videos.map(v => v.id), ['after'])
  assert.deepEqual(store.calls, ['before', 'after'])
})

test('a playlist added directly can overlap a channel, survives its removal, and cannot impersonate it', async () => {
  const store = fixture()
  const feed = store.open()
  await feed.add(one, 'playlist')
  await feed.add(one, 'playlist')
  await feed.add(channel)
  await feed.refresh()
  assert.equal(feed.view().channels.length, 2)
  assert.equal(store.calls.filter(id => id === 'shared').length, 1)
  assert.equal(feed.view().videos.find(v => v.id === 'shared').channelId, channel)
  feed.remove(channel)
  assert.deepEqual(new Set(feed.view().videos.map(v => v.id)), new Set(['shared', one]))
  await assert.rejects(feed.add(channel, 'playlist'), { status: 400 })
  await assert.rejects(feed.add('WL', 'playlist'), { status: 400 })
})

const shorts = 'UUSH' + 'a'.repeat(22)
const shortRow = { ...series(shorts), name: 'Shorts', shorts: true }

test('Shorts search and channel /shorts links resolve the public collection, not the whole channel', async () => {
  const search = async (q, session, cursor, type) => {
    assert.equal(type, 'channel')
    return { items: [{ id: channel, name: q }, { id: guest, name: 'No Shorts' }] }
  }
  const catalog = args => playlists(args, async (resource, params) => {
    assert.equal(resource, 'playlists')
    if (params.channelId) return { items: [row(one), row(two)] }
    assert.ok(params.id.split(',').includes(shorts))
    return { items: [row(shorts)] }
  })
  const find = (q, mode) => findChannels({ q, mode }, 'session', search, async () => ({ id: channel }), catalog)
  for (const [q, mode] of [['Chora', 'shorts'], ['@chora', 'shorts'], ['youtube.com/@chora/shorts?x', 'channel'],
    ['https://m.youtube.com/channel/' + channel + '/shorts/', 'playlist']]) {
    const [result, extra] = await find(q, mode)
    assert.equal(extra, undefined)
    assert.equal(result.id, shorts)
    assert.equal(result.name, 'Shorts')
    assert.equal(result.shorts, true)
    assert.equal(result.channelId, channel)
  }
  assert.deepEqual((await find(channel, 'catalog')).map(s => s.id), [shorts, one, two])
  await assert.rejects(find('https://youtube.com.evil/@chora/shorts', 'shorts'), { status: 400 })
  const hidden = { ...row(shorts), status: { privacyStatus: 'private' } }
  const unrelated = { ...row(shorts), snippet: { channelId: guest, title: 'Shorts' } }
  assert.deepEqual(await playlists({ ids: [shorts] }, async () => ({ items: [hidden, unrelated] })), [])
})

test('Shorts scan uses the generated list, validates the publisher and pages through retries without reading the full archive', async () => {
  const item = (videoId, date) => ({ contentDetails: { videoId, videoPublishedAt: new Date(date).toISOString() } })
  const pages = [[item('short', now), item('guest', now)], [item('old', since - 1)], [item('retry', since - 2)]]
  const results = await playlistUploads(shorts, since, new Set(['retry']), false, async (resource, params) => {
    if (resource === 'playlists') return { items: [row(shorts)] }
    if (resource === 'playlistItems') {
      assert.equal(params.playlistId, shorts)
      assert.ok(pages.length)
      return { items: pages.shift(), nextPageToken: String(pages.length) }
    }
    assert.equal(resource, 'videos')
    assert.equal(params.id, 'short,guest,retry')
    return { items: params.id.split(',').map(id => ({
      id, status: { privacyStatus: 'public' }, contentDetails: { duration: 'PT1M35S' },
      snippet: { channelId: id === 'guest' ? guest : channel, title: id, liveBroadcastContent: 'none',
        publishedAt: new Date(id === 'retry' ? since - 2 : now).toISOString() }
    })) }
  })
  assert.deepEqual(results.map(x => x.id), ['short', 'retry'])
})

test('Shorts can replace a channel, coexist with a podcast and be removed without losing shared stories', async () => {
  const store = fixture(undefined, {
    catalog: async ({ ids }) => ids.map(id => id === shorts ? shortRow : { ...series(id), podcast: true }),
    episodes: async id => [video('shared'), video(id)]
  })
  let feed = store.open()
  await feed.add(channel)
  await feed.refresh()
  await feed.selectSeries(channel, [shorts])
  await feed.refresh()
  assert.deepEqual(feed.view().channels.map(c => c.id), [shorts])
  assert.deepEqual(new Set(feed.view().videos.map(v => v.id)), new Set(['shared', shorts]))
  await feed.selectSeries(channel, [shorts, one])
  await feed.refresh()
  feed = store.open()
  assert.ok(feed.view().channels.find(c => c.shorts))
  const shared = edition(feed.view()).find(a => a.parts[0].videoId === 'shared').parts[0].video
  assert.deepEqual(shared.series, ['Shorts', 'Stories'])
  assert.equal(store.calls.filter(id => id === 'shared').length, 1)
  feed.remove(shorts)
  assert.deepEqual(new Set(feed.view().videos.map(v => v.id)), new Set(['shared', one]))
})
