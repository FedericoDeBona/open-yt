import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFeedback } from '../src/feedback.js'
import { parseTvFeed } from '../src/feeds.js'

const id = 'dQw4w9WgXcQ'
const panel = { showEngagementPanelEndpoint: { identifier: { tag: 'PAcontext_menu' }, globalConfiguration: { params: 'opaque' } } }
const command = feedbackToken => ({ feedbackEndpoint: { feedbackToken } })
const menu = title => ({
  listItemViewModel: {
    title: { content: title },
    rendererContext: { commandContext: { onTap: { innertubeCommand: command(title + '-token') } } }
  }
})

test('personal recommendations expose only availability and confirm the exact feedback command once', async () => {
  const feedback = createFeedback()
  const tileRenderer = { contentId: id, contentType: 'TILE_CONTENT_TYPE_VIDEO', onLongPressCommand: panel }
  const response = { continuationContents: { horizontalListContinuation: { items: [{ tileRenderer }] } } }
  const feed = parseTvFeed(response, 'home', feedback.remember.bind(null, 'account1'))
  assert.equal(feed.shelves[0].items[0].canDismiss, true)
  assert.ok(!JSON.stringify(feed).includes('opaque'))
  const calls = []
  const client = { actions: { async execute(path, body) {
    calls.push([path, body])
    if (path === '/get_panel') {
      const listItems = [menu('Non consigliare il canale'), menu('Non mi interessa')]
      return { data: { content: { engagementPanelSectionListRenderer: { content: { listViewModel: { listItems } } } } } }
    }
    return { data: { feedbackResponses: [{ isProcessed: true }] } }
  } } }
  assert.deepEqual(await feedback.submit(client, 'account2', id), { sent: false })
  assert.deepEqual(await feedback.submit(client, 'account1', 'unrelated'), { sent: false })
  const send = () => feedback.submit(client, 'account1', id)
  assert.deepEqual(await Promise.all([send(), send()]), [{ sent: true }, { sent: true }])
  assert.deepEqual(await send(), { sent: false })
  assert.deepEqual(calls, [
    ['/get_panel', { panelId: 'PAcontext_menu', params: 'opaque' }],
    ['/feedback', { feedbackTokens: ['Non mi interessa-token'] }]
  ])
})

test('missing action does not send feedback and unconfirmed feedback is never a success', async () => {
  const feedback = createFeedback()
  const direct = text => ({ showMenuCommand: { menu: { menuRenderer: { items: [
    { menuServiceItemRenderer: { text: { simpleText: text }, serviceEndpoint: command('direct') } }
  ] } } } })
  let writes = 0
  const client = { actions: { async execute(path, body) {
    if (path === '/get_panel') return { data: {} }
    assert.equal(path, '/feedback')
    assert.deepEqual(body.feedbackTokens, ['direct'])
    writes++
    return { data: { feedbackResponses: [{ isProcessed: false }] } }
  } } }
  feedback.remember('a', id, direct('Rimuovi dalla cronologia'))
  assert.deepEqual(await feedback.submit(client, 'a', id), { sent: false })
  feedback.remember('a', id, panel)
  assert.deepEqual(await feedback.submit(client, 'a', id), { sent: false })
  assert.equal(writes, 0)
  feedback.remember('a', id, direct('Not interested'))
  await assert.rejects(feedback.submit(client, 'a', id), { status: 502 })
  assert.equal(writes, 1)
})

test('dismissing a channel uses its own token and never falls back to the video action', async () => {
  const commands = []
  const feedback = createFeedback()
  const client = { actions: { async execute(path, body) {
    if (path === '/get_panel') {
      const listItems = [menu('Non mi interessa'), menu('Non consigliare il canale')]
      return { data: { content: { engagementPanelSectionListRenderer: { content: { listViewModel: { listItems } } } } } }
    }
    commands.push(body)
    return { data: { feedbackResponses: [{ isProcessed: true }] } }
  } } }
  feedback.remember('user', id, panel)
  assert.deepEqual(await feedback.submit(client, 'user', id, true), { sent: true })
  assert.deepEqual(commands, [{ feedbackTokens: ['Non consigliare il canale-token'] }])
})
