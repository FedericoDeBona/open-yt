import { AppError } from './state.js'
import { youtubeData } from './youtube-library.js'
import { commentTarget } from './comment-likes.js'

function format(row) {
  const { snippet } = row
  return {
    id: row.id, author: snippet.authorDisplayName, channelId: snippet.authorChannelId?.value,
    avatar: snippet.authorProfileImageUrl, text: snippet.textOriginal || snippet.textDisplay,
    published: snippet.publishedAt?.slice(0, 10), likes: String(snippet.likeCount || 0)
  }
}

export async function replies(req, account) {
  const { cursor, key } = req.query
  const parentId = commentTarget(req.sessionId, account.version, req.params.id, key).commentId
  if (cursor && (typeof cursor !== 'string' || cursor.length > 512)) throw new AppError(400, 'Pagina non valida.')
  const data = await youtubeData(account, 'comments', {
    part: 'snippet', textFormat: 'plainText', parentId, maxResults: '50', ...(cursor && { pageToken: cursor })
  })
  return { items: data.items.map(format), next: data.nextPageToken }
}

export async function publish(req, account) {
  const { text, key } = req.body || {}
  if (typeof text !== 'string' || !text.trim() || text.length > 10000) throw new AppError(400, 'Controlla il testo del commento.')
  const videoId = req.params.id
  const textOriginal = text.trim()
  if (key !== undefined) {
    const parentId = commentTarget(req.sessionId, account.version, videoId, key).commentId
    const reply = await youtubeData(account, 'comments', { part: 'snippet' }, {
      method: 'POST', body: { snippet: { parentId, textOriginal } }
    })
    return format(reply)
  }
  const videos = await youtubeData(account, 'videos', { part: 'snippet', id: videoId, fields: 'items(snippet(channelId))' })
  const channelId = videos.items[0]?.snippet.channelId
  if (!channelId) throw new AppError(404, 'Video non trovato.')
  const thread = await youtubeData(account, 'commentThreads', { part: 'snippet' }, {
    method: 'POST', body: { snippet: { videoId, channelId, topLevelComment: { snippet: { textOriginal } } } }
  })
  return format(thread.snippet.topLevelComment)
}
