import { BinaryWriter } from '@bufbuild/protobuf/wire'
import { AppError, secret } from './state.js'
import { tvText } from './youtube-library.js'

const offers = new Map()
const failed = () => new AppError(502, 'YouTube non ha confermato il Mi piace. Riprova.')
const liked = row => row.isLiked === true || row.voteStatus === 'LIKE'

// Public comment pages contain the author links and media. The signed-in TV
// list supplies the viewer's votes, sometimes in a different order.
export async function commentRatings(client, continuation) {
  const { data } = await client.actions.execute('/next', { continuation })
  const rows = data.continuationContents?.itemSectionContinuation?.contents || []
  return new Set(rows.map(row => row.commentThreadRenderer?.comment?.commentRenderer)
    .filter(row => row && liked(row)).map(row => row.commentId))
}

export function offerCommentLike(sessionId, version, videoId, commentId) {
  if (!commentId) return
  const key = secret()
  if (offers.size >= 3000) offers.delete(offers.keys().next().value)
  offers.set(key, { sessionId, version, videoId, commentId, expires: Date.now() + 2 * 60 * 60_000 })
  return key
}

// The TV detail view, unlike the list, includes YouTube's actual like button.
// Encode only the request to read that view. Never synthesize a write action.
async function commentDetail(client, { videoId, commentId }) {
  const request = new BinaryWriter()
    .tag(2, 2).fork().tag(2, 2).string(videoId).join()
    .tag(3, 0).uint32(6) // comments section
    .tag(6, 2).fork().tag(3, 2).fork()
    .tag(2, 2).string(commentId).tag(6, 2).string(videoId)
    .tag(18, 0).uint32(2) // include the parent comment
    .join().join().finish()
  const continuation = encodeURIComponent(Buffer.from(request).toString('base64'))
  const { data } = await client.actions.execute('/next', { continuation })
  const rows = data.continuationContents?.itemSectionContinuation?.contents
  const row = rows?.find(item => item.commentRenderer?.commentId === commentId)?.commentRenderer
  if (!row) throw new AppError(404, 'Commento non disponibile.')
  return row
}

async function submit(client, offer) {
  let row = await commentDetail(client, offer)
  if (!liked(row)) {
    const button = row.actionButtons?.commentActionButtonsRenderer?.likeButton?.toggleButtonRenderer
    const command = button?.defaultServiceEndpoint?.performCommentActionEndpoint
    const vote = command?.clientActions?.find(item => item.updateCommentVoteAction)?.updateCommentVoteAction
    if (button?.isDisabled || button?.isToggled || !command?.action || vote?.voteStatus !== 'LIKE') throw failed()
    const { data } = await client.actions.execute('/comment/perform_comment_action', { action: command.action })
    if (data?.actionResults?.[0]?.status === 'STATUS_SUCCEEDED') {
      return { liked: true, likes: tvText(vote.voteCount) }
    }
    row = await commentDetail(client, offer)
    if (!liked(row)) throw failed()
  }
  return { liked: true, likes: tvText(row.voteCount) }
}

export async function submitCommentLike(client, sessionId, version, videoId, key) {
  const offer = offers.get(key)
  if (!offer || offer.sessionId !== sessionId || offer.version !== version ||
      offer.videoId !== videoId || offer.expires <= Date.now()) {
    throw new AppError(410, 'Commento scaduto. Ricarica i commenti.')
  }
  if (offer.pending) return offer.pending
  offer.pending = submit(client, offer)
  try {
    return await offer.pending
  } catch (error) {
    offer.pending = null
    throw error
  }
}
