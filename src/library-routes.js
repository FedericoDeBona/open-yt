import { publish, replies } from './discussion.js'
import { editHistory, removeView } from './watch-history.js'
import { followed, subscription, manageList, reorderVideo, choices, removeSelected, saveCollection } from './library-actions.js'

export function libraryRoutes(app, allow, run, refresh) {
  function route(method, path, action) {
    app[method]('/api/' + path, async (req, res) => {
      const write = method !== 'get'
      allow(write ? 'library-write' : 'library-read', req.sessionId, write ? 30 : 100, 60000)
      const result = await run((client, account) => action(req, client, account))
      if (write && (path.startsWith('subscriptions') || path.startsWith('library/history'))) refresh()
      res.json(result)
    })
  }
  route('get', 'subscriptions', (req, _, account) => followed(account, req.query.cursor))
  route('get', 'subscriptions/:id', (req, client, account) => subscription(client, account, req.params.id))
  route('put', 'subscriptions/:id', (req, client, account) => subscription(client, account, req.params.id, req.body || {}))
  route('delete', 'library/history/:id', (req, client, account) => removeView(client, account.version, req.params.id))
  route('post', 'library/history', (req, client) => editHistory(client, req.body))
  route('get', 'videos/:id/replies', (req, _, account) => replies(req, account))
  route('post', 'videos/:id/comments', (req, _, account) => publish(req, account))
  const lists = 'library/playlists'
  for (const method of ['post', 'put', 'delete']) {
    route(method, lists + (method === 'post' ? '' : '/:id'), (req, _, account) =>
      manageList(account, req.params.id, req.method, req.body))
  }
  route('put', lists + '/:id/items/:entry', (req, _, account) =>
    reorderVideo(account, req.params.id, req.params.entry, req.body?.position))
  route('get', 'videos/:id/playlists', (req, client) => choices(client, req.params.id))
  route('delete', lists + '/:id/videos/:video', (req, client) => removeSelected(client, req.params.id, req.params.video))
  route('put', lists + '/:id/saved', (req, client) => saveCollection(client, req.params.id, req.body?.saved))
}
