import { youtubeLanguage } from '../public/language.js'
import { AppError, secret } from './state.js'
import { youtubeData } from './youtube-library.js'
import { commentTarget } from './comment-likes.js'

// Only translate text already returned by YouTube. Keep drafts and client
// supplied text out of the translation endpoint.
const translations = new Map()
export function offerTranslations(items, sessionId, version, lang) {
  if (!lang || !version) return
  const now = Date.now()
  for (const [key, entry] of translations) {
    if (entry.expires > now) break
    translations.delete(key)
  }
  for (const item of items) {
    if (!item.id || !item.text || !/\p{L}/u.test(item.text) || item.text.length > 10000) continue
    const key = secret()
    if (translations.size >= 1000) translations.delete(translations.keys().next().value)
    translations.set(key, { sessionId, version, lang, text: item.text, expires: now + 2 * 3600000 })
    item.translationKey = key
  }
}

export async function translateComment(key, sessionId, version, getClient) {
  const entry = translations.get(key)
  if (!entry || entry.sessionId !== sessionId || entry.version !== version || entry.expires <= Date.now()) {
    throw new AppError(410, 'Commento scaduto.')
  }
  entry.pending ??= getClient(entry.lang).then(async client => {
    const target = youtubeLanguage(entry.lang)
    let source = entry.text
    let result
    try {
      result = await client.interact.translate(source, target)
    } catch (error) {
      // YouTube rejects some emoji in translations. Retry with the same
      // character set as CommentView.translate, keeping the original intact.
      const plain = source.replace(/[^\p{L}\p{N}\p{P}\p{Z}]/gu, ' ').trim()
      if (plain === source || !error.message.includes('status code 400')) return null
      source = plain
      result = await client.interact.translate(source, target)
    }
    const text = result.translated_content?.trim()
    return text && text !== source ? text : null
  }).catch(() => null)
  return { text: await entry.pending }
}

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
  const items = data.items.map(format)
  offerTranslations(items, req.sessionId, account.version, req.playerLanguage)
  return { items, next: data.nextPageToken }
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
