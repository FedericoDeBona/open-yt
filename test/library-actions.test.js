import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Innertube } from 'youtubei.js'
import { startServer } from './helpers/server.js'

const origin = await startServer('http://127.0.0.1:8186')
const { createSession, getSession, write } = await import('../src/state.js')
const { accountFile } = await import('../src/google.js')
const { offerCommentLike } = await import('../src/comment-likes.js')
const { rememberRemoval, historyControls } = await import('../src/watch-history.js')
const account = { sub: 'demo', email: 'owner@example.com', clientId: 'demo.apps.googleusercontent.com',
  version: 'v1', tokens: { expiry_date: '2099-01-01' } }
write('google-web.json', { web: { client_id: account.clientId, client_secret: 'test' } })
write('owner.json', { sub: account.sub })
write(accountFile, account)
const session = createSession('demo')
const video = 'aaaaaaaaaaa'
const channel = 'UC' + 'b'.repeat(22)
const request = globalThis.fetch
const call = (path, method = 'GET', body, cookie = session) => request(origin + '/api/' + path, {
  method, body: JSON.stringify(body), headers: { Cookie: 'oyt-session=' + cookie, 'Content-Type': 'application/json' }
})
function mock(t, data, execute) {
  t.mock.method(Innertube, 'create', async () => ({ session: { signIn: async () => {} }, actions: { execute } }))
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const result = await data(url.pathname.slice('/youtube/v3/'.length), options.method, Object.fromEntries(url.searchParams),
      options.body && JSON.parse(options.body))
    return result == null ? new Response(null, { status: 204 }) : Response.json(result)
  })
}

test('library writes require an owner session and check the origin', async () => {
  for (const [path, method] of [['subscriptions/' + channel, 'PUT'], ['library/playlists', 'POST'],
    ['library/playlists/PLid', 'DELETE'], ['library/history', 'POST'], ['videos/' + video + '/comments', 'POST']]) {
    assert.equal((await call(path, method, {}, 'invalid')).status, 401)
    const headers = { Cookie: 'oyt-session=' + session, Origin: 'https://other.invalid' }
    assert.equal((await request(origin + '/api/' + path, { method, headers })).status, 403)
  }
})

test('unsubscribe resolves the signed-in subscription, never a browser-provided subscription ID', async t => {
  const writes = []
  let subscribed = false
  mock(t, (resource, method, params, body) => {
    assert.equal(resource, 'subscriptions')
    if (method === 'GET') {
      assert.equal(params.forChannelId, channel)
      assert.equal(params.mine, 'true')
      return { items: subscribed ? [{ id: 'my-subscription' }] : [] }
    }
    writes.push([method, params.id, body?.snippet.resourceId.channelId])
    subscribed = method === 'POST'
    return subscribed ? { id: 'my-subscription' } : null
  })
  for (const value of [true, true, false]) {
    const response = await call('subscriptions/' + channel, 'PUT', { subscribed: value, id: 'untrusted' })
    assert.deepEqual(await response.json(), { subscribed: value })
  }
  assert.equal((await call('subscriptions/invalid', 'PUT', { subscribed: true })).status, 400)
  assert.deepEqual(writes, [['POST', undefined, channel], ['DELETE', 'my-subscription', undefined]])
})

test('new lists default to private, foreign lists and mismatched entries cannot be edited', async t => {
  const writes = []
  mock(t, (resource, method, params, body) => {
    if (method === 'GET') {
      if (resource === 'channels') return { items: [{ id: channel }] }
      if (resource === 'playlistItems') return { items: [{ id: params.id, snippet: {
        playlistId: params.id === 'wrong' ? 'PLother' : 'PLmine', resourceId: { kind: 'youtube#video', videoId: video }
      } }] }
      return { items: [{ snippet: { channelId: params.id === 'PLmine' ? channel : 'other' } }] }
    }
    writes.push([resource, method, body])
    return body ? { id: 'PLmine', ...body } : null
  })
  const lists = 'library/playlists'
  assert.equal((await call(lists, 'POST', { title: '  Test ' })).status, 200)
  assert.equal(writes[0][2].status.privacyStatus, 'private')
  assert.equal(writes[0][2].snippet.title, 'Test')
  assert.equal((await call(lists, 'POST', { title: '   ' })).status, 400)
  assert.equal((await call(lists + '/PLother', 'DELETE')).status, 403)
  assert.equal((await call(lists + '/WL', 'DELETE')).status, 400)
  assert.equal((await call(lists + '/PLmine', 'PUT', { title: 'Nuova', description: 'Descrizione', privacy: 'unlisted' })).status, 200)
  const move = entry => call(lists + '/PLmine/items/' + entry, 'PUT', { position: 2 })
  assert.equal((await move('wrong')).status, 404)
  assert.equal((await move('right')).status, 200)
  assert.equal(writes[2][2].snippet.position, 2)
  assert.equal(writes[2][2].snippet.resourceId.videoId, video)
  assert.equal((await call(lists + '/PLmine', 'DELETE')).status, 200)
  assert.equal(writes.length, 4)
})

test('Watch Later reflects membership and removes only a checked item', async t => {
  const writes = []
  mock(t, null, async (path, body) => {
    if (path === '/playlist/get_add_to_playlist') {
      const playlists = ['WL', 'PLother'].map((playlistId, i) => ({ playlistAddToOptionRenderer: {
        playlistId, title: { simpleText: playlistId }, containsSelectedVideos: i ? 'NONE' : 'ALL'
      } }))
      return { data: { contents: [{ addToPlaylistRenderer: { playlists } }] } }
    }
    writes.push([path, body])
    return { data: { status: 'STATUS_SUCCEEDED' } }
  })
  assert.deepEqual((await (await call('videos/' + video + '/playlists')).json()).map(row => row.selected), [true, false])
  for (const id of ['WL', 'PLother']) assert.equal((await call('library/playlists/' + id + '/videos/' + video, 'DELETE')).status, 200)
  assert.deepEqual(writes, [['/browse/edit_playlist', { playlistId: 'WL', actions: [
    { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: video }
  ] }]])
})

test('history commands follow the available controls and require explicit confirmation to clear', async t => {
  const commands = []
  let paused = false
  function page() {
    const toggleButtonRenderer = { isToggled: paused, defaultServiceEndpoint: { pauseWatchHistoryEndpoint: {} },
      toggledServiceEndpoint: { resumeWatchHistoryEndpoint: {} } }
    const items = [{ buttonRenderer: { command: { commandExecutorCommand: { commands: [{ clearWatchHistoryEndpoint: {} }] } } } }]
    const overlayPanelRenderer = { content: { overlayPanelItemListRenderer: { items } } }
    const buttonRenderer = { icon: { iconType: 'CLEAR_WATCH_HISTORY' },
      command: { openPopupAction: { popup: { overlaySectionRenderer: { overlay: { overlayPanelRenderer } } } } } }
    const header = { tvSurfaceHeaderRenderer: { buttons: [{ toggleButtonRenderer }, { buttonRenderer }] } }
    return { contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { header, content: { gridRenderer: { items: [] } } } } } } }
  }
  assert.deepEqual(historyControls(page()), { canClear: true, paused: false })
  mock(t, null, async (path, body) => {
    if (path === '/browse') return { data: page() }
    if (path === '/feedback') {
      assert.deepEqual(body.feedbackTokens, ['private'])
      return { data: { feedbackResponses: [{ isProcessed: true }] } }
    }
    commands.push(path)
    paused = path.includes('pause')
    return { success: true, data: {} }
  })
  const id = { id: video }
  const action = { text: 'Rimuovi da cronologia visualizzazioni', serviceEndpoint: { feedbackEndpoint: { feedbackToken: 'private' } } }
  rememberRemoval(account.version, id, { onLongPressCommand: { showMenuCommand: { menu: {
    menuRenderer: { items: [{ menuServiceItemRenderer: action }] }
  } } } })
  assert.deepEqual(id, { id: video, canRemoveHistory: true })
  assert.equal((await call('library/history/' + video, 'DELETE')).status, 200)
  assert.equal((await call('library/history/' + video, 'DELETE')).status, 410)
  assert.equal((await call('library/history', 'POST', { action: 'clear' })).status, 400)
  for (const action of ['pause', 'resume', 'clear']) {
    assert.equal((await call('library/history', 'POST', { action, confirm: true })).status, 200)
  }
  assert.deepEqual(commands, ['/history/pause_watch_history', '/history/resume_watch_history', '/history/clear_watch_history'])
})

test('ratings can be reversed and public replies are bound to their actual video and session', async t => {
  const ratings = []
  mock(t, (resource, method, params, body) => {
    if (resource === 'videos/rate') return void ratings.push(params.rating)
    if (resource === 'videos') return { items: [{ snippet: { channelId: channel } }] }
    if (resource === 'commentThreads') {
      assert.equal(body.snippet.videoId, video)
      return { snippet: { topLevelComment: { id: 'new', ...body.snippet.topLevelComment } } }
    }
    assert.equal(body.snippet.parentId, 'parent')
    return { id: 'reply', snippet: body.snippet }
  })
  for (const rating of ['like', 'none', 'dislike']) {
    assert.equal((await call('videos/' + video + '/like', 'POST', { rating })).status, 200)
  }
  assert.equal((await call('videos/' + video + '/like', 'POST', { rating: 'bad' })).status, 400)
  assert.deepEqual(ratings, ['like', 'none', 'dislike'])
  const key = offerCommentLike(getSession(session, account.sub), account.version, video, 'parent')
  const endpoint = 'videos/' + video + '/comments'
  const other = createSession('demo')
  assert.equal((await call(endpoint, 'POST', { text: 'ciao', key }, other)).status, 410)
  assert.equal((await call(endpoint, 'POST', { text: ' ' })).status, 400)
  assert.equal((await (await call(endpoint, 'POST', { text: 'ciao' })).json()).id, 'new')
  assert.equal((await (await call(endpoint, 'POST', { text: 'ciao', key })).json()).id, 'reply')
})

test('saving a collection uses the matching YouTube command and checks the resulting state', async t => {
  let saved = false
  const actions = []
  mock(t, null, async (path, body) => {
    if (path === '/browse') {
      const toggleButtonRenderer = {
        defaultIcon: { iconType: 'BOOKMARK_BORDER' }, isToggled: saved,
        defaultServiceEndpoint: { likeEndpoint: { target: { playlistId: 'PLone' }, status: 'LIKE', likeParams: 'add' } },
        toggledServiceEndpoint: { likeEndpoint: { target: { playlistId: 'PLone' }, status: 'INDIFFERENT', removeLikeParams: 'remove' } }
      }
      const leftColumn = { entityMetadataRenderer: { buttons: [{ toggleButtonRenderer }] } }
      const content = { twoColumnRenderer: { leftColumn } }
      return { data: { contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content } } } } } }
    }
    actions.push([path, body.params])
    saved = path === '/like/like'
    return { success: true }
  })
  const save = (id, value) => call('library/playlists/' + id + '/saved', 'PUT', { saved: value })
  assert.equal((await save('PLother', true)).status, 502)
  for (const value of [true, true, false]) assert.deepEqual(await (await save('PLone', value)).json(), { saved: value })
  assert.deepEqual(actions, [['/like/like', 'add'], ['/like/removelike', 'remove']])
})

test('comment like and unlike use separate, verified YouTube actions', async t => {
  let liked = false
  const writes = []
  const endpoint = (action, voteStatus) => ({ performCommentActionEndpoint: {
    action, clientActions: [{ updateCommentVoteAction: { voteStatus } }]
  } })
  mock(t, null, async (path, body) => {
    if (path === '/next') {
      const toggleButtonRenderer = { isToggled: liked, defaultServiceEndpoint: endpoint('add', 'LIKE'),
        toggledServiceEndpoint: endpoint('remove', 'INDIFFERENT') }
      const actionButtons = { commentActionButtonsRenderer: { likeButton: { toggleButtonRenderer } } }
      const contents = [{ commentRenderer: { commentId: 'comment', isLiked: liked, actionButtons } }]
      return { data: { continuationContents: { itemSectionContinuation: { contents } } } }
    }
    writes.push(body.action)
    liked = body.action === 'add'
    return { data: { actionResults: [{ status: 'STATUS_SUCCEEDED' }] } }
  })
  const key = offerCommentLike(getSession(session, account.sub), account.version, video, 'comment')
  for (const remove of [false, false, true, false]) {
    const response = await call('videos/' + video + '/comments/like', 'POST', { key, remove })
    assert.equal((await response.json()).liked, !remove)
  }
  assert.deepEqual(writes, ['add', 'remove', 'add'])
})
