import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Innertube } from 'youtubei.js'
import { startServer } from './helpers/server.js'

const origin = await startServer('http://127.0.0.1:8186')
const { createSession, write, remove } = await import('../src/state.js')
const { accountFile } = await import('../src/google.js')
const identity = { sub: '123', email: 'owner@example.com', clientId: 'test.apps.googleusercontent.com' }
write('google-web.json', { web: { client_id: identity.clientId, client_secret: 'test' } })
write('owner.json', { sub: identity.sub })
const { videoId } = await import('../src/media.js')

function signIn(t, version = 'test', tokens = {}, sub = identity.sub) {
  const account = { ...identity, sub, version, tokens: { expiry_date: '2099-01-01', ...tokens } }
  write(accountFile, account)
  t.after(() => remove(accountFile))
  return account
}

const sessionCookieFor = (sub = identity.sub) => 'oyt-session=' + createSession(sub)

test('links resolve only to YouTube video identifiers', () => {
  assert.equal(videoId('https://youtu.be/dQw4w9WgXcQ?t=30'), 'dQw4w9WgXcQ')
  assert.equal(videoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(videoId('https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ'), null)
  assert.equal(videoId('file:///etc/passwd'), null)
  assert.equal(videoId('https://youtube.com/shorts/dQw4w9WgXcQ'), null)
})

test('only sessions bound to the Google owner can use private routes', async t => {
  signIn(t)
  const sessionCookie = sessionCookieFor()
  const headers = { Cookie: sessionCookie }
  const get = path => fetch(origin + '/api' + path, { headers })
  const post = path => fetch(origin + '/api' + path, { method: 'POST', headers })
  const video = '/videos/dQw4w9WgXcQ'
  const stranger = await fetch(origin + '/api/session?account=1', { headers: { Cookie: sessionCookieFor('other') } })
  assert.deepEqual(await stranger.json(), { authenticated: false })
  for (const path of [
    '/briefing', '/briefing/find', '/account', '/library/history', video, video + '/comments', video + '/like',
    '/feeds/home', '/feeds/subscriptions', '/feeds/music', '/home/collections/RDtest', '/music/collections/RDtest'
  ]) {
    assert.equal((await fetch(origin + '/api' + path)).status, 401, path)
  }
  assert.deepEqual((await (await get('/briefing')).json()).channels, [])
  assert.equal((await get('/briefing/find?mode=channel')).status, 400)
  assert.equal((await post('/briefing/channels')).status, 400)
  assert.equal((await post('/briefing/refresh')).status, 404)
  const foreign = { method: 'POST', headers: { ...headers, Origin: 'https://example.net' } }
  for (const path of ['/briefing/channels', video + '/reading', video + '/comments/like', video + '/watched', '/session/end']) {
    assert.equal((await fetch(origin + '/api' + path, { method: 'POST' })).status, 401, path)
    assert.equal((await fetch(origin + '/api' + path, foreign)).status, 403, path)
  }
  const malformedReading = await post(video + '/reading')
  assert.equal(malformedReading.status, 400)
  assert.equal(malformedReading.headers.get('cache-control'), 'no-store')
  assert.equal((await fetch(origin + '/.env')).status, 404)
  for (const path of ['/pair', '/account/cookies', '/account/device/configure', '/account/device/start', '/account/device/poll']) {
    assert.equal((await post(path)).status, 404, path)
  }
  const account = await get('/account')
  assert.equal(account.status, 200)
  const connection = await account.json()
  assert.deepEqual(connection, { connected: true, name: identity.email })
  assert.deepEqual(await (await get('/session?account=1')).json(), { authenticated: true, account: connection })
  for (const path of [
    '/videos/invalid', '/videos/invalid/comments', '/videos/invalid/like', '/feeds/unknown',
    '/home/collections/RDtest?seed=invalid', '/music/collections/RDtest?seed=invalid',
    '/media/play/' + 'a'.repeat(64) + '/video/example'
  ]) {
    assert.equal((await get(path)).status, 400, path)
  }
  assert.equal((await get(video + '/comments?cursor=unknown')).status, 410)
  assert.equal((await get('/media/metadata/' + 'b'.repeat(64))).status, 404)
  const shortLink = await get('/search?q=https://youtube.com/shorts/dQw4w9WgXcQ')
  assert.deepEqual(await shortLink.json(), { items: [] })
  const musicLink = await get('/search?q=https://music.youtube.com/watch?v=dQw4w9WgXcQ')
  assert.equal((await musicLink.json()).items[0].fromMusic, true)
  const issue = { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
    body: JSON.stringify({ mode: 'audio', format: 'hls', ready: 0, error: 0, event: 'stall' }) }
  assert.equal((await fetch(origin + '/api/media/issue', { method: 'POST' })).status, 401)
  assert.equal((await fetch(origin + '/api/media/issue', issue)).status, 204)
  assert.equal((await fetch(origin + '/api/media/issue', { ...issue, body: issue.body.replace('stall', 'private') })).status, 400)
  const warm = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'foreign-stream', mode: 'audio' }) }
  assert.equal((await fetch(origin + '/api/media/prepare', warm)).status, 401)
  assert.equal((await fetch(origin + '/api/media/prepare', { ...warm, headers: { ...warm.headers, Cookie: sessionCookie } })).status, 400)
  assert.equal((await post('/session/end')).status, 204)
  assert.equal((await get('/account')).status, 401)
})

test('video likes read the signed-in rating and only submit an explicit positive vote', async t => {
  const id = 'dQw4w9WgXcQ'
  const endpoint = origin + '/api/videos/' + id + '/like'
  const request = globalThis.fetch
  const headers = { Cookie: sessionCookieFor() }
  signIn(t, 'test', { access_token: 'test-token' })
  t.mock.method(Innertube, 'create', async () => ({ session: { signIn: async () => {} } }))
  let liked = false
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-token')
    assert.equal(url.searchParams.get('id'), id)
    if (options.method === 'GET') {
      assert.equal(url.pathname, '/youtube/v3/videos/getRating')
      return Response.json({ items: [{ videoId: id, rating: liked ? 'like' : 'none' }] })
    }
    assert.equal(url.pathname, '/youtube/v3/videos/rate')
    assert.equal(options.method, 'POST')
    assert.equal(options.body, undefined)
    assert.equal(url.searchParams.get('rating'), 'like')
    if (liked) return new Response(null, { status: 403 })
    liked = true
    return new Response(null, { status: 204 })
  })
  assert.equal((await request(endpoint, { method: 'POST' })).status, 401)
  assert.equal((await request(endpoint, { headers, method: 'DELETE' })).status, 404)
  assert.deepEqual(await (await request(endpoint, { headers })).json(), { liked: false })
  assert.deepEqual(await (await request(endpoint, { headers, method: 'POST' })).json(), { liked: true })
  assert.deepEqual(await (await request(endpoint, { headers })).json(), { liked: true })
  assert.equal((await request(endpoint, { headers, method: 'POST' })).status, 403)
})

test('video details and comment pages use the public client and keep sort and video separate', async t => {
  const id = 'dQw4w9WgXcQ'
  t.mock.method(Innertube.prototype, 'getInfo', async video => {
    assert.equal(video, id)
    return {
      basic_info: { short_description: '0:01 Inizio', view_count: 123, like_count: 0 },
      primary_info: { published: '15 dic 2026' }
    }
  })
  t.mock.method(Innertube.prototype, 'getComments', async (video, sort) => {
    assert.equal(video, id)
    return {
      header: { comments_count: '2' },
      contents: [{ comment: { content: sort, author: { name: '@test', thumbnails: [{ url: 'https://yt3.ggpht.com/avatar', width: 64 }] }, published_time: 'oggi', like_count: '3' } }],
      has_continuation: true,
      getContinuation: async () => ({ contents: [{ comment: { content: 'Altro' } }] })
    }
  })
  const { videoDetails, videoComments } = await import('../src/account.js')
  assert.deepEqual(await videoDetails(id), { description: '0:01 Inizio', views: 123, likes: 0, published: '15 dic 2026' })
  const first = await videoComments(id, 'browser', null, 'TOP_COMMENTS')
  assert.equal(first.count, '2')
  assert.deepEqual(first.items, [{ text: 'TOP_COMMENTS', author: '@test', avatar: 'https://yt3.ggpht.com/avatar', published: 'oggi', likes: '3' }])
  assert.ok(first.next)
  const next = () => videoComments(id, 'browser', first.next, 'TOP_COMMENTS')
  await assert.rejects(videoComments(id, 'other', first.next, 'TOP_COMMENTS'), { status: 410 })
  await assert.rejects(videoComments('aaaaaaaaaaa', 'browser', first.next, 'TOP_COMMENTS'), { status: 410 })
  await assert.rejects(videoComments(id, 'browser', first.next, 'NEWEST_FIRST'), { status: 410 })
  // Reading or playing a video can easily outlast the old five-minute cursor.
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 30 * 60_000)
  const second = await next()
  assert.equal(second.items[0].text, 'Altro')
  assert.equal(second.next, undefined)
  await assert.rejects(next(), { status: 410 })
  const stale = await videoComments(id, 'browser', null, 'TOP_COMMENTS')
  clock.mock.mockImplementation(() => now + 3 * 60 * 60_000)
  await assert.rejects(videoComments(id, 'browser', stale.next, 'TOP_COMMENTS'), { status: 410 })
})

test('comments preserve GIFs and literal N/A and only accept likes for the displayed comment and session', async t => {
  signIn(t)
  const channelId = 'UC' + 'a'.repeat(22)
  const image = { url: 'https://i.ytimg.com/c_exp/one.webp', width: 280, height: 498 }
  const attachment = { image: [image], image_format_hint: 'IMAGE_FORMAT_ANIMATED_WEBP' }
  const empty = { text: '', toString: () => 'N/A' }
  const getComments = async () => ({
    header: { sort_menu: { sub_menu_items: [{ selected: true, endpoint: { payload: { token: 'first' } } }] } },
    contents: [
      { comment: { comment_id: 'one', author: { id: channelId }, content: empty, image_attachment: attachment, like_count: '0' } },
      { comment: { comment_id: 'two', content: { text: 'N/A' }, like_count: '5', like_count_liked: '6' } },
      { comment: { content: empty, author: { id: 'invalid' }, image_attachment: { image: [{ url: 'https://i.ytimg.com.example.org/test' }] } } }
    ]
  })
  t.mock.method(Innertube.prototype, 'getComments', getComments)
  const response = contents => ({ data: { continuationContents: { itemSectionContinuation: { contents } } } })
  const writes = []
  const command = { action: 'private-vote', clientActions: [{ updateCommentVoteAction: { voteStatus: 'LIKE', voteCount: { simpleText: '1' } } }] }
  const toggleButtonRenderer = { defaultServiceEndpoint: { performCommentActionEndpoint: command } }
  const row = { commentId: 'one', actionButtons: { commentActionButtonsRenderer: { likeButton: { toggleButtonRenderer } } } }
  const execute = async (path, params) => {
    if (path === '/next') {
      if (params.continuation === 'first') {
        return response([{ commentThreadRenderer: { comment: { commentRenderer: { commentId: 'two', isLiked: true } } } }])
      }
      return response([{ commentRenderer: row }])
    }
    writes.push({ path, params })
    return { data: { actionResults: [{ status: 'STATUS_SUCCEEDED' }] } }
  }
  t.mock.method(Innertube, 'create', async () => ({ getComments, session: { signIn: async () => {} }, actions: { execute } }))
  const headers = { Cookie: sessionCookieFor(), 'Content-Type': 'application/json' }
  const endpoint = origin + '/api/videos/dQw4w9WgXcQ/comments'
  const { items } = await (await fetch(endpoint, { headers })).json()
  assert.equal(items[0].id, 'one')
  assert.equal(items[0].text, '')
  assert.deepEqual(items[0].image, { ...image, label: 'GIF' })
  assert.equal(items[0].channelId, channelId)
  assert.equal(items[1].text, 'N/A')
  assert.equal(items[1].liked, true)
  assert.equal(items[1].likes, '6')
  assert.equal(items[2].image, undefined)
  assert.equal(items[2].channelId, undefined)
  assert.doesNotMatch(JSON.stringify(items), /private-vote/)
  const post = (key, cookie = headers.Cookie, url = endpoint) => fetch(url + '/like', {
    method: 'POST', headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ key, action: 'unexpected' })
  })
  const key = items[0].likeKey
  assert.equal((await post(key, sessionCookieFor())).status, 410)
  assert.equal((await post(key, headers.Cookie, endpoint.replace('dQw4w9WgXcQ', 'aaaaaaaaaaa'))).status, 410)
  assert.equal((await post(items[1].likeKey)).status, 404)
  toggleButtonRenderer.isDisabled = true
  assert.equal((await post(key)).status, 502)
  assert.deepEqual(writes, [])
  toggleButtonRenderer.isDisabled = false
  for (const result of await Promise.all([post(key), post(key)])) assert.deepEqual(await result.json(), { liked: true, likes: '1' })
  assert.deepEqual(writes, [{ path: '/comment/perform_comment_action', params: { action: 'private-vote' } }])
})

test('mark watched requires YouTube history at 100%, reuses the playback nonce and skips confirmed retries', async t => {
  signIn(t, 'mark-watched')
  const id = 'a'.repeat(11)
  const other = 'b'.repeat(11)
  const done = 'c'.repeat(11)
  const headers = { Cookie: sessionCookieFor(), 'Content-Type': 'application/json' }
  const calls = []
  let loads = 0
  const tile = (contentId, percentDurationWatched) => ({ tileRenderer: {
    contentId, contentType: 'TILE_CONTENT_TYPE_VIDEO',
    header: { tileHeaderRenderer: { thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched } }] } }
  } })
  const base = 'https://s.youtube.com/api/stats/'
  let percent = 50
  let checks = 0
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {}, client_name: 'TV', client_version: '1' },
    getBasicInfo: async video => ({
      basic_info: { duration: 2428 }, cpn: 'test',
      page: [{ playback_tracking: {
        videostats_playback_url: base + 'playback',
        videostats_watchtime_url: video === id ? base + 'watchtime' : 'https://example.com/api/stats/watchtime'
      } }]
    }),
    actions: {
      execute: async (path, { browseId }) => {
        assert.equal(path, '/browse')
        if (browseId === 'FEhistory') {
          if (calls.length === 2 && ++checks >= 2) percent = 100
          return { data: { continuationContents: { gridContinuation: { items: [tile(id, percent)] } } } }
        }
        loads++
        return { data: { continuationContents: { horizontalListContinuation: { items: [tile(id, percent), tile(done, 100), tile(other, 0)] } } } }
      },
      stats: async (target, client, params) => { calls.push({ target, params }); return { ok: true } }
    }
  }))
  const home = async () => {
    const res = await fetch(origin + '/api/feeds/home', { headers })
    return (await res.json()).shelves[0].items.map(item => item.id)
  }
  const mark = async video => (await fetch(origin + '/api/videos/' + video + '/watched', {
    headers, method: 'POST', body: JSON.stringify({ duration: 9876 })
  })).json()
  assert.deepEqual(await home(), [id, other])
  assert.deepEqual(await mark(id), { id, verified: true, watchedPercent: 100 })
  assert.equal(checks, 2)
  assert.deepEqual(await home(), [other])
  assert.deepEqual(await mark(id), { id, verified: true, watchedPercent: 100 })
  assert.match((await mark(other)).error, /destinazione non valida/)
  assert.deepEqual(await home(), [other])
  assert.equal(loads, 2)
  const account = await (await fetch(origin + '/api/account', { headers })).json()
  assert.equal(account.watched, undefined)
  assert.deepEqual(calls, [
    { target: 'https://www.youtube.com/api/stats/playback', params: { cpn: 'test', rtn: 0, rt: 0 } },
    { target: 'https://www.youtube.com/api/stats/watchtime',
      params: { cpn: 'test', st: '2428.000', et: '2428.000', cmt: '2428.000', final: '1' } }
  ])
})

test('accepted tracking requests without a matching completed history entry do not confirm a mark', async t => {
  signIn(t, 'unconfirmed')
  const id = 'a'.repeat(11)
  const base = 'https://s.youtube.com/api/stats/'
  let writes = 0
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    getBasicInfo: async () => ({
      basic_info: { duration: 60 }, cpn: 'test',
      page: [{ playback_tracking: { videostats_playback_url: base + 'playback', videostats_watchtime_url: base + 'watchtime' } }]
    }),
    actions: {
      execute: async () => ({ data: { continuationContents: { gridContinuation: {
        items: writes ? [{ tileRenderer: { contentId: id } }] : []
      } } } }),
      stats: async () => { writes++; return { ok: true } }
    }
  }))
  const res = await fetch(origin + '/api/videos/' + id + '/watched', {
    headers: { Cookie: sessionCookieFor(), 'Content-Type': 'application/json' }, method: 'POST'
  })
  assert.equal(writes, 2)
  assert.equal(res.status, 502)
  assert.match((await res.json()).error, /non ha ancora confermato il 100%/)
})

test('position updates reuse one history entry, respect rewinds and stay bound to the playing account', async t => {
  const id = 'example1234'
  const ticket = 'e'.repeat(64)
  const account = signIn(t, 'test-account')
  const headers = { Cookie: sessionCookieFor(), 'Content-Type': 'application/json' }
  const get = globalThis.fetch
  const post = position => get(origin + '/api/media/watched', { method: 'POST', headers, body: JSON.stringify({ ticket, position }) })
  const actions = []
  const track = 'https://s.youtube.com/api/stats/'
  const format = { has_audio: true, has_video: false, mime_type: 'audio/mp4; codecs="mp4a"', decipher: () => 'https://test.googlevideo.com/item' }
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {}, client_name: 'TV', client_version: '1' },
    getBasicInfo: async () => ({
      basic_info: { duration: 330 }, cpn: 'private-nonce',
      streaming_data: { adaptive_formats: [format] },
      page: [{ playback_tracking: { videostats_playback_url: track + 'playback', videostats_watchtime_url: track + 'watchtime' } }]
    }),
    actions: {
      execute: async () => ({ data: { continuationContents: { gridContinuation: { items: [{ tileRenderer: { contentId: id } }] } } } }),
      stats: async (url, client, params) => {
        actions.push([url, params])
        return { ok: true }
      }
    }
  }))
  t.mock.method(globalThis, 'fetch', async () => new Response('ab', { headers: { 'content-length': '2' } }))
  const play = await get(origin + '/api/media/play/' + ticket + '/audio/' + id, { headers })
  assert.equal(await play.text(), 'ab')
  assert.equal((await post(-1)).status, 400)
  assert.equal((await post(12)).status, 409)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 5000)
  for (const position of [90, 90, 27, 331]) {
    const response = await post(position)
    assert.deepEqual(await response.json(), { submitted: true, verified: false, positionSent: true })
  }
  assert.equal(actions[0][0], 'https://www.youtube.com/api/stats/playback')
  assert.deepEqual(actions.slice(1).map(([url, params]) => {
    assert.equal(url, 'https://www.youtube.com/api/stats/watchtime')
    assert.equal(params.cpn, 'private-nonce')
    return params.cmt
  }), ['90.000', '27.000', '330.000'])
  write(accountFile, { ...account, version: 'other' })
  assert.equal((await post(50)).status, 412)
  assert.equal(actions.length, 4)
})

test('channel pages use only available tabs and keep pagination scoped to the tab and browser', async t => {
  const { channelPage, videoChannels } = await import('../src/account.js')
  const id = 'UC1234567890123456789012'
  const videoId = 'dQw4w9WgXcQ'
  const avatar = 'https://yt3.googleusercontent.com/channel'
  const short = {
    type: 'ShortsLockupView', on_tap_endpoint: { payload: { videoId } },
    overlay_metadata: { primary_text: 'Clip' }, thumbnail_view_model: { image: [{ url: 'https://i.ytimg.com/clip' }] }
  }
  const page = {
    metadata: { title: 'Test', avatar: [{ url: avatar, width: 240 }], vanity_channel_url: 'https://www.youtube.com/@test' },
    has_videos: true, has_shorts: true, has_community: true, videos: [short], playlists: [],
    getCommunity: async () => ({ posts: [{ content: 'Ciao', published: 'ieri' }] }),
    getVideos: async () => ({
      playlists: [], videos: [{
        id: videoId, metadata: { title: 'Video', metadata: { metadata_rows: [
          { metadata_parts: [{ text: '8,1K visualizzazioni' }, { text: 'ieri' }] }
        ] } }, content_image: { overlays: [{ badges: [{ text: '1:02' }] }] }
      }],
      has_continuation: true, getContinuation: async () => ({ videos: [], playlists: [] })
    })
  }
  t.mock.method(Innertube.prototype, 'getInfo', async () => ({ basic_info: { channel_id: id } }))
  t.mock.method(Innertube.prototype, 'getChannel', async channelId => {
    assert.equal(channelId, id)
    return page
  })
  const home = await channelPage(videoId, 'home', 'browser')
  assert.deepEqual(home.channel.tabs.map(tab => tab.key), ['home', 'videos', 'community'])
  assert.equal(home.channel.avatar, avatar)
  assert.equal(home.channel.handle, '@test')
  assert.deepEqual(home.items, [])
  assert.throws(() => channelPage(id, 'shorts', 'browser'), { status: 400 })
  const first = await channelPage(id, 'videos', 'browser')
  assert.equal(first.items[0].author, 'Test')
  assert.equal(first.items[0].views, '8,1K visualizzazioni')
  assert.equal(first.items[0].duration, 62)
  assert.ok(first.next)
  await assert.rejects(channelPage(id, 'home', 'browser', first.next), { status: 410 })
  await assert.rejects(channelPage(id, 'videos', 'other', first.next), { status: 410 })
  assert.deepEqual((await channelPage(id, 'videos', 'browser', first.next)).items, [])
  assert.equal((await channelPage(id, 'community', 'browser')).posts[0].text, 'Ciao')
  await assert.rejects(channelPage(id, 'podcasts', 'browser'), { status: 404 })
  assert.throws(() => channelPage(id, 'constructor', 'browser'), { status: 400 })
  await assert.rejects(videoChannels([videoId, 'bad-id']), { status: 400 })
  await assert.rejects(videoChannels(Array(51).fill(videoId)), { status: 400 })
  for (const route of ['/video-channels?ids=' + videoId, '/channels/' + id + '/videos']) {
    assert.equal((await fetch(origin + '/api' + route)).status, 401)
  }
})

test('search combines playable results and playlists, scopes continuations and limits suggestions', async t => {
  const { searchSuggestions, searchYouTube } = await import('../src/account.js')
  t.mock.method(Innertube.prototype, 'getSearchSuggestions', async () => ['Uno', 'Uno', null, '', 'Due', 'test shorts', 'x'.repeat(201)])
  assert.deepEqual(await searchSuggestions('u'), ['Uno', 'Due'])
  t.mock.method(Innertube.prototype, 'search', async (query, { type }) => {
    assert.equal(query, 'test')
    const playlist = { title: 'Raccolta', content_id: 'PLtest', endpoint: { payload: { videoId: 'aaaaaaaaaaa' } } }
    if (type === 'playlist') return { playlists: [playlist] }
    return {
      videos: [
        { id: 'aaaaaaaaaaa', title: 'Titolo' },
        { id: 'sssssssssss', title: 'Clip', endpoint: { metadata: { url: '/shorts/sssssssssss' } } },
        { id: 'ttttttttttt', content_type: 'SHORT' },
        { id: 'uuuuuuuuuuu', thumbnail_overlays: [{ style: 'SHORTS' }] }
      ],
      has_continuation: true, getContinuation: async () => ({ videos: [{ id: 'bbbbbbbbbbb' }] })
    }
  })
  const first = await searchYouTube('test', 'browser')
  assert.deepEqual(first.items.map(item => item.id), ['aaaaaaaaaaa', 'PLtest'])
  assert.equal(first.items[1].seed, undefined)
  assert.ok(first.next)
  await assert.rejects(searchYouTube('test', 'other', first.next), { status: 410 })
  await assert.rejects(searchYouTube('test', 'browser', first.next, 'video'), { status: 410 })
  const more = await searchYouTube('test', 'browser', first.next)
  assert.deepEqual(more.items.map(item => item.id), ['bbbbbbbbbbb'])
  assert.deepEqual((await searchYouTube('test', 'browser', null, 'playlist')).items.map(item => item.id), ['PLtest'])
  for (const route of ['/search/suggestions?q=test', '/videos/aaaaaaaaaaa/related']) {
    assert.equal((await fetch(origin + '/api' + route)).status, 401)
  }
})

test('search filters unmarked brief vertical clips with Google metadata while preserving short horizontal videos', async t => {
  const { searchYouTube } = await import('../src/account.js')
  signIn(t, 'test-vertical')
  t.mock.method(Innertube, 'create', async () => ({ session: { signIn: async () => {} } }))
  const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']
  t.mock.method(Innertube.prototype, 'search', async () => ({
    videos: ids.map((id, i) => ({ id, title: 'Video', duration: { seconds: i === 2 ? 600 : 55 } }))
  }))
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url.searchParams.get('id'))
    return Response.json({ items: ids.slice(0, 2).map((id, i) => ({
      id, snippet: { categoryId: '10' }, player: { embedWidth: '640', embedHeight: i ? '360' : '1138' }
    })) })
  })
  const results = await searchYouTube('clip', 'browser', null, 'video')
  assert.deepEqual(requests, [ids.slice(0, 2).join(',')])
  assert.deepEqual(results.items.map(item => item.id), ids.slice(1))
  assert.equal(results.items[0].isMusic, true)
})

test('handoff waits for a successful take, persists a playlist and fences out stale devices', async t => {
  signIn(t)
  t.after(() => remove('playback.json'))
  const { createHandoff } = await import('../src/handoff.js')
  const url = origin + '/api/handoff'
  const headers = () => ({ Cookie: sessionCookieFor(), 'Content-Type': 'application/json' })
  const phone = headers(), mac = headers()
  const send = (headers, body) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  const from = crypto.randomUUID(), to = crypto.randomUUID()
  const item = { id: 'dQw4w9WgXcQ', title: 'Brano', duration: 300, fromMusic: true }
  const data = {
    item: { ...item, ticket: 'not transferable', url: 'https://example.org' }, mode: 'audio',
    playlist: { id: 'PLtest', title: 'Album' }, shuffle: true, repeat: 'all', autoplay: false,
    queue: [{ id: 'abcdefghijk', title: 'Secondo', order: 2 }, { id: '12345678901', title: 'Terzo', order: 1 }],
    history: [{ id: '98765432101', title: 'Primo' }]
  }
  const start = { action: 'start', owner: from, device: 'iPhone', seq: 1, position: 72, playing: true, data }
  assert.equal((await fetch(url)).status, 401)
  assert.equal((await send({}, start)).status, 401)
  assert.equal((await send(phone, { ...start, position: -1 })).status, 400)
  assert.equal((await send(phone, { ...start, data: { ...data, queue: Array(101).fill(item) } })).status, 400)
  assert.equal((await send(phone, { ...start, data: { ...data, item: { id: '../' } } })).status, 400)
  const waiting = fetch(url + '?after=empty', { headers: mac, signal: AbortSignal.timeout(3000) })
  assert.equal((await send(phone, start)).status, 200)
  const first = await (await waiting).json()
  assert.equal(first.data.item.ticket, undefined)
  assert.equal(first.data.item.url, undefined)
  assert.equal(first.session, undefined)
  assert.equal(first.owner, from)
  // A second tab shares the login cookie, even if it has no playback history.
  const local = await (await fetch(url, { headers: phone })).json()
  assert.deepEqual(local, { owner: from, revision: first.revision })
  const otherPhone = await (await fetch(url, { headers: headers() })).json()
  assert.equal(otherPhone.data.item.id, item.id)
  const tick = { action: 'tick', id: item.id, seq: 3, owner: from, position: 77.25, playing: false }
  assert.equal((await send(mac, tick)).status, 409)
  await send(phone, tick)
  await send(phone, { ...tick, seq: 2, position: 12 })
  const current = await (await fetch(url + '?list=' + first.list, { headers: mac })).json()
  assert.equal(current.position, 77.25)
  assert.equal(current.data, undefined)
  const take = { action: 'take', from, owner: to, device: 'Mac', seq: 1, id: item.id, mode: 'audio' }
  assert.equal((await send(phone, take)).status, 409)
  assert.equal((await send(mac, { ...take, id: 'abcdefghijk' })).status, 409)
  assert.equal((await send(mac, { ...take, mode: 'video' })).status, 409)
  const moved = fetch(url + '?owner=' + from, { headers: phone, signal: AbortSignal.timeout(3000) })
  const otherTab = fetch(url + '?after=' + current.revision + '&list=' + first.list, { headers: mac, signal: AbortSignal.timeout(3000) })
  const result = await (await send(mac, take)).json()
  assert.equal((await (await moved).json()).owner, to)
  assert.deepEqual(await (await otherTab).json(), { owner: to, revision: result.revision })
  assert.equal(result.position, 77.25)
  assert.deepEqual(result.data.queue.map(row => row.order), [2, 1])
  assert.equal(result.data.history[0].title, 'Primo')
  assert.deepEqual(result.data.playlist, data.playlist)
  assert.ok(result.data.shuffle && result.data.item.fromMusic && !result.data.autoplay)
  assert.equal(result.data.repeat, 'all')
  assert.equal((await send(phone, { ...tick, seq: 4 })).status, 409)
  assert.equal((await send(phone, { action: 'clear', owner: from, seq: 5 })).status, 409)
  assert.equal((await send(phone, { ...start, expected: first.revision, seq: 6 })).status, 409)
  assert.equal((await send(headers(), { ...take, owner: crypto.randomUUID() })).status, 409)
  const restored = createHandoff()
  assert.throws(() => restored.publish('other', 'test', { ...take, from: to, owner: from }), { status: 409 })
  const { getSession } = await import('../src/state.js')
  const sid = getSession(mac.Cookie.split('=')[1], identity.sub)
  const playback = restored.publish(identity.sub, sid, { ...tick, owner: to })
  assert.equal(playback.owner, to)
  assert.equal((await send(mac, { action: 'clear', owner: to, seq: 10 })).status, 200)
  assert.deepEqual(await (await fetch(url, { headers: phone })).json(), { revision: 'empty' })
  assert.equal((await send(phone, { ...start, expected: 'empty' })).status, 200)
  const attempts = await Promise.all([mac, headers()].map(client =>
    send(client, { ...take, owner: crypto.randomUUID() })))
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409])
})

function mockMediaRanges(t, formats) {
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    getBasicInfo: async () => ({ basic_info: {}, streaming_data: { adaptive_formats: formats } })
  }))
  // Minimal moov and sidx followed by one two-byte fragment.
  const bytes = Buffer.alloc(54)
  bytes.writeUInt32BE(8)
  bytes.write('moov', 4)
  bytes.writeUInt32BE(44, 8)
  bytes.write('sidx', 12)
  bytes.writeUInt32BE(1000, 24)
  bytes.writeUInt16BE(1, 38)
  bytes.writeUInt32BE(2, 40)
  bytes.writeUInt32BE(4000, 44)
  const upstream = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    upstream.push(url.pathname)
    if (options.headers.range === 'bytes=52-53') {
      return new Response('ab', { status: 206, headers: { 'content-range': 'bytes 52-53/54' } })
    }
    return new Response(bytes, { headers: { 'content-length': '54' } })
  })
  return { upstream, bytes }
}

test('audio tickets bind metadata, initialization and media ranges to the selected language', async t => {
  signIn(t, 'audio-tracks')
  const headers = { Cookie: sessionCookieFor() }
  const get = globalThis.fetch
  const read = url => get(url, { headers })
  const token = 'd'.repeat(64)
  const base = origin + '/api/media/play/' + token + '/audio/example1234'
  const { upstream } = mockMediaRanges(t, ['en.4', 'it.3'].map(id => ({
    has_audio: true, mime_type: 'audio/mp4; codecs="mp4a"', is_original: id === 'en.4',
    audio_track: { id, display_name: id === 'en.4' ? 'Inglese' : 'Italiano' },
    decipher: () => 'https://test.googlevideo.com/' + id
  })))
  assert.equal((await read(base.replace('/audio/', '/visual/') + '?track=it.3')).status, 400)
  assert.equal((await read(base + '?track=it.3&track=en.4')).status, 400)
  assert.equal((await read(base + '?track=../bad')).status, 400)
  assert.equal((await read(base.replace(token, 'f'.repeat(64)))).status, 200)
  const playlist = await (await read(base + '/index.m3u8?track=it.3')).text()
  assert.match(playlist, /URI="0-7\.m4s\?track=it\.3"/)
  assert.match(playlist, /52-53\.m4s\?track=it\.3/)
  assert.equal((await read(base + '/0-7.m4s?track=it.3')).status, 200)
  assert.equal((await read(base + '/52-53.m4s?track=en.4')).status, 404)
  assert.equal((await read(base + '/52-53.m4s')).status, 404)
  assert.equal(await (await read(base + '/52-53.m4s?track=it.3')).text(), 'ab')
  const data = await (await read(origin + '/api/media/metadata/' + token)).json()
  assert.equal(data.audioTrack, 'it.3')
  assert.deepEqual(data.audioTracks, [{ id: 'en.4', label: 'Inglese' }, { id: 'it.3', label: 'Italiano' }])
  assert.equal(data.hasSubtitles, false)
  assert.deepEqual(upstream, ['/en.4', '/it.3', '/it.3'])
})

test('quality stays bound to HLS segments and metadata without changing the default stream', async t => {
  signIn(t, 'quality-test')
  const headers = { Cookie: sessionCookieFor() }
  const get = globalThis.fetch
  const token = 'b'.repeat(64)
  const base = origin + '/api/media/play/' + token + '/visual/example1234'
  const formats = [720, 1080].map(height => ({
    height, fps: height === 720 ? 60 : 30, has_video: true, mime_type: 'video/mp4; codecs="avc1"',
    decipher: () => 'https://test.googlevideo.com/' + height
  }))
  const { upstream, bytes } = mockMediaRanges(t, formats)
  const read = url => get(url, { headers })
  const qualities = origin + '/api/media/qualities/example1234'
  assert.equal((await get(qualities)).status, 401)
  assert.deepEqual(await (await read(qualities)).json(), { qualities: [1080, 720] })
  assert.equal((await read(base + '?quality=bogus')).status, 400)
  assert.equal((await read(base.replace('/visual/', '/audio/') + '?quality=720')).status, 400)
  const manifest = await read(base + '/index.m3u8?quality=720')
  const playlist = await manifest.text()
  assert.match(playlist, /URI="0-7\.m4s\?quality=720"/)
  const init = await read(base + '/0-7.m4s?quality=720')
  assert.equal(init.headers.get('content-type'), 'video/mp4')
  assert.deepEqual(Buffer.from(await init.arrayBuffer()), bytes.subarray(0, 8))
  assert.equal(await (await read(base + '/index.m3u8?quality=720')).text(), playlist)
  assert.deepEqual(upstream, ['/720'])
  const segment = playlist.split('\n').find(line => line.startsWith('52-53.m4s'))
  assert.equal(segment, '52-53.m4s?quality=720')
  const { item, fps } = await (await read(origin + '/api/media/metadata/' + token)).json()
  assert.equal(item.height, 720)
  assert.equal(fps, 60)
  assert.deepEqual(item.qualities, [1080, 720])
  assert.equal((await read(base + '?quality=1080')).status, 404)
  const direct = await read(base.replace(token, 'c'.repeat(64)))
  assert.equal(direct.status, 200)
  assert.equal(direct.headers.get('x-video-height'), '1080')
  assert.equal(await (await read(base + '/' + segment)).text(), 'ab')
  assert.deepEqual(upstream, ['/720', '/1080', '/720'])
})

test('Rapidi are private to the owner, merged once and ordered across sessions', async t => {
  signIn(t)
  const endpoint = origin + '/api/quick'
  const first = { Cookie: sessionCookieFor() }
  const second = { Cookie: sessionCookieFor() }
  const post = (body, headers = first) => fetch(endpoint, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const a = { kind: 'video', id: 'abcdefghijk', title: 'Uno', author: '' }
  const b = { kind: 'playlist', id: 'PLtest', source: 'library', title: 'Due', author: '' }
  const c = { ...a, id: 'lmnopqrstuv', title: 'Tre', fromMusic: true }
  assert.equal((await fetch(endpoint)).status, 401)
  assert.equal((await post({ action: 'add', item: a }, {})).status, 401)
  assert.equal((await post({ action: 'add', item: a }, { ...first, Origin: 'https://example.net' })).status, 403)
  assert.equal((await post({ action: 'add', item: { id: '../' } })).status, 400)
  assert.equal((await post({ action: 'move', item: a, before: 'bad' })).status, 400)
  const one = await (await post({ action: 'import', items: [{ ...a, ticket: 'private' }, b, a] })).json()
  assert.deepEqual(one.entries, [a, b])
  const watching = fetch(endpoint + '?after=' + one.revision, { headers: second, signal: AbortSignal.timeout(3000) })
  await post({ action: 'import', items: [b, c] }, second)
  assert.deepEqual((await (await watching).json()).entries, [a, b, c])
  assert.deepEqual((await (await post({ action: 'move', item: c, before: 'playlist:PLtest' })).json()).entries, [a, c, b])
  await post({ action: 'remove', item: a }, second)
  await post({ action: 'move', item: a, before: null })
  await post({ action: 'import', items: [a, b] })
  assert.deepEqual((await (await fetch(endpoint, { headers: first })).json()).entries, [c, b])
  await post({ action: 'add', item: a })
  assert.deepEqual((await (await fetch(endpoint, { headers: second })).json()).entries, [a, c, b])
  const { createShortcuts } = await import('../src/shortcuts.js')
  const restarted = createShortcuts()
  const get = sub => restarted.watch(sub, undefined, { json: data => data.entries })
  assert.deepEqual(get(identity.sub), [a, c, b])
  assert.deepEqual(get('someone-else'), [])
})

test('playlist rows keep YouTube covers and fill gaps from saved playlists without duplicates', async t => {
  const request = globalThis.fetch
  const headers = { Cookie: sessionCookieFor() }
  signIn(t, 'playlist-list', { access_token: 'test-token' })
  const own = 'https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg'
  const saved = 'https://i.ytimg.com/pl_c/PLsaved/square_thumbnail.jpg'
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.pathname, '/youtube/v3/playlists')
    return Response.json({ items: [
      { id: 'PLown', snippet: { title: 'Viaggi', thumbnails: {
        default: { url: 'https://i.ytimg.com/vi/abcdefghijk/default.jpg', width: 120 },
        medium: { url: own, width: 320 }
      } } },
      { id: 'PLsaved', snippet: { title: 'Live', thumbnails: { default: { url: 'https://i.ytimg.com/img/no_thumbnail.jpg' } } } }
    ] })
  })
  const tile = (id, url) => ({ tileRenderer: {
    contentType: 'TILE_CONTENT_TYPE_PLAYLIST', contentId: 'VL' + id,
    header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url, width: 480 }] } } },
    metadata: { tileMetadataRenderer: { title: id } }
  } })
  const items = [tile('PLsaved', saved), tile('WL', own), tile('LL', 'https://example.net/bad.jpg')]
  const surface = { content: { gridRenderer: { items } } }
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    actions: { execute: async (route, body) => {
      assert.equal(body.browseId, 'FEplaylist_aggregation')
      return { data: { contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: surface } } } } }
    } }
  }))
  const response = await request(origin + '/api/library/playlists', { headers })
  assert.deepEqual((await response.json()).playlists, [
    { id: 'PLown', title: 'Viaggi', editable: true, thumbnail: own },
    { id: 'PLsaved', title: 'Live', editable: true, thumbnail: saved },
    { id: 'WL', title: 'WL', editable: false, thumbnail: own },
    { id: 'LL', title: 'LL', editable: false }
  ])
})

test('Rapidi renew signed playlist covers without replacing metadata or undoing edits', async t => {
  const sub = 'playlist-covers'
  write('owner.json', { sub })
  signIn(t, 'covers', {}, sub)
  t.after(() => write('owner.json', { sub: identity.sub }))
  const headers = { Cookie: sessionCookieFor(sub), 'Content-Type': 'application/json' }
  const quick = origin + '/api/quick'
  const post = body => fetch(quick, { method: 'POST', headers, body: JSON.stringify(body) })
  const path = origin + '/api/playlists/PLtest/cover'
  const url = 'https://i.ytimg.com/pl_c/PLtest/square_thumbnail.jpg'
  const item = { kind: 'playlist', source: 'home', title: 'Raccolta', author: '', id: 'PLtest', thumbnail: url + '?old' }
  const thumbnail = url + '?new'
  const video = { kind: 'video', id: 'abcdefghijk', title: 'Test', author: '' }
  const columns = {
    leftColumn: { entityMetadataRenderer: { thumbnail: { thumbnails: [
      { width: 720, url: 'https://example.net/bad.jpg' }, { width: 480, url: thumbnail }
    ] } } },
    rightColumn: { playlistVideoListRenderer: { contents: [
      { tileRenderer: { contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: video.id } }
    ] } }
  }
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    actions: { execute: async (route, body) => {
      assert.equal(route, '/browse')
      assert.equal(body.browseId, 'VLPLtest')
      const surface = { content: { twoColumnRenderer: columns } }
      return { data: { contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: surface } } } } }
    } }
  }))
  assert.equal((await fetch(path)).status, 401)
  assert.equal((await fetch(origin + '/api/playlists/bad!/cover', { headers })).status, 400)
  const fallback = 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg'
  assert.deepEqual(await (await fetch(path, { headers })).json(), { thumbnail, fallback })
  delete columns.leftColumn
  assert.deepEqual(await (await fetch(path, { headers })).json(), { fallback })
  await post({ action: 'add', item })
  await post({ action: 'add', item: video })
  const update = { action: 'cover', previous: item.thumbnail, item: { ...item, title: 'Stale', thumbnail } }
  const renewed = await (await post(update)).json()
  assert.deepEqual(renewed.entries, [video, { ...item, thumbnail }])
  assert.deepEqual(await (await post({ ...update, item: { ...item, thumbnail: url + '?late' } })).json(), renewed)
  assert.equal((await post({ ...update, item: { ...item, thumbnail: '/api/session' } })).status, 400)
  const removed = await (await post({ action: 'remove', item })).json()
  assert.deepEqual(await (await post(update)).json(), removed)
})

test('the subtitle endpoint reads and caches the selected YouTube track', async t => {
  const request = globalThis.fetch
  const headers = { Cookie: sessionCookieFor() }
  signIn(t, 'subtitles')
  const id = 'subtitles01'
  const path = origin + '/api/videos/' + id + '/subtitles'
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    getBasicInfo: async () => ({
      basic_info: { duration: 10 },
      captions: { caption_tracks: ['it', 'en'].map(language_code => ({
        language_code, base_url: 'https://www.youtube.com/api/timedtext?v=' + id + '&lang=' + language_code
      })) }
    })
  }))
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    const lang = url.searchParams.get('lang')
    calls.push(lang)
    return Response.json({ events: [{ tStartMs: 0, segs: [{ utf8: lang }] }] })
  })
  for (const language of ['', 'en_1', 'en_1']) {
    const response = await request(path + '?language=' + language, { headers })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.selected, language || 'it_0')
    assert.equal(result.cues[0].text, result.selected.slice(0, 2))
  }
  const preferred = await request(path + '?lang=en-US', { headers })
  assert.equal((await preferred.json()).selected, 'en_1')
  assert.deepEqual(calls, ['it', 'en', 'en'])
})

test('reading over POST streams public fields, checks the session and still supports ordinary JSON', async t => {
  const request = globalThis.fetch
  const id = 'streamGuide'
  const endpoint = origin + '/api/videos/' + id + '/reading'
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  const old = { ...process.env }
  process.env.OPEN_YT_AI = 'nvidia:test/model'
  process.env.NVIDIA_API_KEY = 'test'
  signIn(t, 'stream')
  t.after(() => {
    for (const key of ['OPEN_YT_AI', 'NVIDIA_API_KEY']) {
      if (old[key] == null) delete process.env[key]
      else process.env[key] = old[key]
    }
  })
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    getBasicInfo: async video => ({
      basic_info: { title: 'Prova', duration: 10 },
      captions: { caption_tracks: [{ language_code: 'it', base_url: 'https://www.youtube.com/api/timedtext?v=' + video }] }
    })
  }))
  const guide = {
    clickbait: { level: 'basso', reason: 'Una ragione.' },
    overview: 'Un riassunto.',
    topics: [{ title: 'Tema', summary: 'Testo.', moments: [{ start: 0, label: 'Inizio' }], claims: [{ claim: 'Privato' }] }]
  }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/api/timedtext') return Response.json({ events: [{ tStartMs: 0, segs: [{ utf8: 'Prova' }] }] })
    if (url.pathname === '/youtube/v3/videos') {
      assert.match(url.searchParams.get('fields'), /privacyStatus/)
      assert.equal(url.searchParams.get('id'), id)
      return Response.json({ items: [{ id, status: { privacyStatus: 'public' }, contentDetails: { duration: 'PT10S' },
        snippet: { publishedAt: '2026-03-01T10:00:00Z', title: 'Prova', liveBroadcastContent: 'none' } }] })
    }
    calls++
    assert.match(JSON.parse(options.body).messages[1].content, /2026-03-01T10:00:00Z/)
    assert.equal(JSON.parse(options.body).stream, true)
    const content = JSON.stringify(guide)
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
  })
  const post = (automatic = false, video = id) => request(endpoint.replace(id, video), {
    headers, method: 'POST', body: JSON.stringify({ action: 'summary', automatic })
  })
  assert.equal((await post()).status, 401)
  headers.Cookie = sessionCookieFor()
  const music = await post(true, 'streamMusic')
  assert.match(await music.text(), /"skipped":true/)
  assert.equal(calls, 0)
  const response = await post()
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  assert.match(response.headers.get('cache-control'), /no-store/)
  const text = await response.text()
  assert.doesNotMatch(text, /Privato|claims/)
  const events = text.trim().split('\n\n').map(line => JSON.parse(line.slice(6)))
  assert.deepEqual(events.map(event => event.type), ['clickbait', 'overview', 'topic', 'done'])
  delete headers.Accept
  assert.equal(events[1].overview, guide.overview)
  assert.deepEqual(await (await post()).json(), events[3].result)
  assert.equal(calls, 1)
})

test('localized HLS and direct playback default to original audio even when a matching dub exists', async t => {
  signIn(t, 'automatic-audio')
  const headers = { Cookie: sessionCookieFor() }
  const get = globalThis.fetch
  const read = url => get(url, { headers })
  const endpoint = token => origin + '/api/media/play/' + token.repeat(64) + '/audio/languages01'
  const { upstream } = mockMediaRanges(t, ['it.3', 'en.4'].map(id => ({
    has_audio: true, mime_type: 'audio/mp4; codecs="mp4a"', is_original: id === 'en.4',
    audio_track: { id }, decipher: () => 'https://test.googlevideo.com/' + id
  })))
  assert.equal((await read(endpoint('1') + '?lang=it&lang=en')).status, 400)
  assert.equal((await read(endpoint('1') + '?lang=../bad')).status, 400)
  assert.equal((await read(endpoint('1') + '?lang=en')).status, 200)
  const base = endpoint('2')
  const playlist = await (await read(base + '/index.m3u8?lang=it-IT')).text()
  assert.match(playlist, /URI="0-7\.m4s\?lang=it-IT"/)
  assert.match(playlist, /52-53\.m4s\?lang=it-IT/)
  assert.equal((await read(base + '/52-53.m4s?lang=en')).status, 404)
  assert.equal(await (await read(base + '/52-53.m4s?lang=it-IT')).text(), 'ab')
  const data = await (await read(origin + '/api/media/metadata/' + '2'.repeat(64))).json()
  assert.equal(data.audioTrack, 'en.4')
  assert.deepEqual(upstream, ['/en.4', '/en.4', '/en.4'])
})

test('localized watch pages isolate titles, comment pagination and translations by language and session', async t => {
  signIn(t, 'localized-watch')
  const headers = { Cookie: sessionCookieFor(), 'Content-Type': 'application/json' }
  const base = origin + '/api/videos/languages01'
  const calls = []
  t.mock.method(Innertube, 'create', async ({ lang }) => ({
    getInfo: async () => ({ basic_info: { title: 'original' }, primary_info: { title: 'title ' + lang } }),
    getComments: async () => ({
      contents: [{ comment: { comment_id: 'one', content: { text: 'Hello 👋' }, published_time: lang } }],
      has_continuation: true, getContinuation: async () => ({ contents: [] })
    }),
    interact: { translate: async (text, target) => {
      calls.push([text, target])
      if (text.includes('👋')) throw new Error('status code 400')
      return { translated_content: 'Bonjour' }
    } }
  }))
  const read = async path => (await fetch(base + path, { headers })).json()
  assert.equal((await read('?lang=fr-CA')).title, 'title fr')
  assert.equal((await read('?lang=de')).title, 'title de')
  assert.equal((await read('?lang=fr')).title, 'title fr')
  const { items, next } = await read('/comments?lang=fr')
  assert.equal(items[0].published, 'fr')
  assert.equal((await fetch(base + '/comments?lang=de&cursor=' + next, { headers })).status, 410)
  assert.equal((await fetch(base + '/comments?lang=fr&cursor=' + next, { headers })).status, 200)
  const translate = (cookie = headers.Cookie) => fetch(origin + '/api/comment-translation', {
    method: 'POST', headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ key: items[0].translationKey, text: 'ignore' })
  })
  assert.equal((await translate(sessionCookieFor())).status, 410)
  assert.equal(calls.length, 0)
  assert.deepEqual(await (await translate()).json(), { text: 'Bonjour' })
  assert.deepEqual(await (await translate()).json(), { text: 'Bonjour' })
  assert.deepEqual(calls, [['Hello 👋', 'fr'], ['Hello', 'fr']])
})

test('Home keeps both YouTube cursors private and continues if a collection row fails', async t => {
  signIn(t, 'home-sections')
  const headers = { Cookie: sessionCookieFor() }
  const video = { tileRenderer: { contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: 'aaaaaaaaaaa' } }
  const mix = { tileRenderer: { contentType: 'TILE_CONTENT_TYPE_PLAYLIST',
    onSelectCommand: { watchEndpoint: { playlistId: 'RDexample', videoId: 'bbbbbbbbbbb' } } } }
  const more = continuation => [{ nextContinuationData: { continuation } }]
  const shelf = (title, items, cursor) => ({ shelfRenderer: { title,
    content: { horizontalListRenderer: { items, continuations: more(cursor) } } } })
  const first = { contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: {
    sectionListRenderer: { contents: [shelf('Consigliati', [video], 'main-2')], continuations: more('rows-2') }
  } } } } } }
  const requests = []
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {} },
    actions: { async execute(path, { browseId, continuation }) {
      requests.push(browseId || continuation)
      if (browseId) return { data: first }
      if (continuation === 'rows-3') throw new Error('row unavailable')
      if (continuation === 'rows-2') return { data: { continuationContents: {
        sectionListContinuation: { contents: [shelf('Mix', [mix])], continuations: more('rows-3') }
      } } }
      return { data: { continuationContents: { horizontalListContinuation: {
        items: [video], continuations: continuation === 'main-2' ? more('main-3') : []
      } } } }
    } }
  }))
  const home = async cursor => {
    const response = await fetch(origin + '/api/feeds/home' + (cursor ? '?cursor=' + cursor : ''), { headers })
    assert.equal(response.status, 200)
    const page = await response.json()
    assert.doesNotMatch(JSON.stringify(page), /(?:main|rows)-[23]/)
    return page
  }
  const page = await home()
  const second = await home(page.next)
  assert.deepEqual(second.shelves.flatMap(row => row.items.map(i => i.id)), ['RDexample', 'aaaaaaaaaaa'])
  const third = await home(second.next)
  assert.equal(third.next, undefined)
  assert.deepEqual(third.shelves[0].items.map(i => i.id), ['aaaaaaaaaaa'])
  assert.deepEqual(requests, ['FEwhat_to_watch', 'main-2', 'rows-2', 'main-3', 'rows-3'])
})

test('the offline cache manifest includes the app shell only', async () => {
  const response = await fetch(origin + '/offline-assets.js')
  assert.equal(response.status, 200)
  const manifest = await response.text()
  const assets = JSON.parse(manifest.match(/assets = (\[.*\])/)[1])
  for (const name of ['/index.html', '/app.js', '/downloads.js', '/offline-store.js', '/inter.woff2', '/library.css']) {
    assert.ok(assets.includes(name), name)
  }
  assert.ok(assets.every(name => /^\/[a-z\d-]+\.\w+$/.test(name) && name !== '/sw.js'))
  assert.match(manifest, /revision = "[0-9a-f]{64}"/)
})

test('offline history requires the downloading account and deduplicates replayed checkpoints', async t => {
  const account = signIn(t, 'download-test')
  write(accountFile, { ...account, progressKey: 'personal' })
  const id = 'example1234'
  const headers = { Cookie: sessionCookieFor(), 'Content-Type': 'application/json' }
  const record = { id, play: 'a'.repeat(64), key: 'personal', mode: 'video', seconds: 10, position: 75 }
  const post = (body, options = headers) => fetch(origin + '/api/media/offline-history',
    { method: 'POST', headers: options, body: JSON.stringify({ ...record, ...body }) })
  assert.equal((await post({}, {})).status, 401)
  assert.equal((await post({ key: 'someone-else' })).status, 412)
  for (const body of [{ play: 'no' }, { id: 'no' }, { seconds: 3 }, { position: -1 }, { mode: 'other' }]) {
    assert.equal((await post(body)).status, 400)
  }
  const stats = []
  const base = 'https://s.youtube.com/api/stats/'
  t.mock.method(Innertube, 'create', async () => ({
    session: { signIn: async () => {}, client_name: 'TV', client_version: '1' },
    getBasicInfo: async () => ({
      basic_info: { duration: 100 }, cpn: 'test',
      page: [{ playback_tracking: { videostats_playback_url: base + 'playback', videostats_watchtime_url: base + 'watchtime' } }]
    }),
    actions: {
      execute: async () => ({ data: { continuationContents: { gridContinuation: { items: [{ tileRenderer: { contentId: id } }] } } } }),
      stats: async (_, client, params) => { stats.push(params.cmt || 'play'); return { ok: true } }
    }
  }))
  for (const position of [75, 75, 44]) {
    assert.equal((await (await post({ position })).json()).positionSent, true)
  }
  assert.equal((await post({ id: 'another1234' })).status, 409)
  assert.deepEqual(stats, ['play', '75.000', '44.000'])
})

test('download covers require a session, accept only video IDs and return a private image', async t => {
  signIn(t, 'cover-test')
  const client = globalThis.fetch
  const request = (id, headers = { Cookie: sessionCookieFor() }) =>
    client(origin + '/api/media/cover/' + id, { method: 'POST', headers })
  const image = Buffer.from([255, 216, 255, 217])
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(image, { headers: { 'Content-Type': 'image/jpeg' } }))
  assert.equal((await request('example1234', {})).status, 401)
  assert.equal((await request('invalid')).status, 400)
  const response = await request('example1234')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image)
  assert.equal(upstream.mock.callCount(), 1)
  assert.equal(upstream.mock.calls[0].arguments[0], 'https://i.ytimg.com/vi/example1234/maxresdefault.jpg')
})
