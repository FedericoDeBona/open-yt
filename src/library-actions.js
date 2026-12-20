import { AppError } from './state.js'
import { youtubeData, tvText, specialPlaylist, validPlaylistId } from './youtube-library.js'
import { videoId } from './media.js'

const invalid = () => new AppError(400, 'Richiesta non valida.')
const failed = () => new AppError(502, 'YouTube non ha confermato la modifica. Riprova.')
const channelId = id => typeof id === 'string' && /^UC[\w-]{22}$/.test(id)

export async function followed(account, pageToken) {
  if (pageToken && (typeof pageToken !== 'string' || pageToken.length > 512)) throw invalid()
  const data = await youtubeData(account, 'subscriptions', {
    part: 'snippet', mine: 'true', order: 'alphabetical', maxResults: '50', ...(pageToken && { pageToken })
  })
  return {
    items: data.items.flatMap(({ snippet }) => {
      const id = snippet.resourceId.channelId
      return channelId(id) ? [{ id, name: snippet.title, avatar: snippet.thumbnails?.default?.url }] : []
    }),
    next: data.nextPageToken
  }
}

export async function subscription(client, account, id, change) {
  if (!channelId(id)) throw invalid()
  const params = { part: 'id', mine: 'true', forChannelId: id }
  const current = (await youtubeData(account, 'subscriptions', params)).items[0]?.id
  if (change) {
    if (change.preference) {
      if (!current || !['ALL', 'PERSONALIZED', 'NONE'].includes(change.preference)) throw invalid()
      const result = await client.interact.setNotificationPreferences(id, change.preference)
      if (!result.success || result.data?.error) throw failed()
      return { subscribed: true, preference: change.preference }
    }
    if (typeof change.subscribed !== 'boolean') throw invalid()
    if (change.subscribed && !current) {
      const result = await youtubeData(account, 'subscriptions', { part: 'snippet' }, {
        method: 'POST', body: { snippet: { resourceId: { kind: 'youtube#channel', channelId: id } } }
      })
      if (!result.id) throw failed()
    } else if (!change.subscribed && current) {
      await youtubeData(account, 'subscriptions', { id: current }, { method: 'DELETE' })
    }
    return { subscribed: change.subscribed }
  }
  const data = await youtubeData(account, 'channels', { id, part: 'statistics' }).catch(() => null)
  const stats = data?.items[0]?.statistics
  return { subscribed: !!current, subscribers: !stats?.hiddenSubscriberCount ? stats?.subscriberCount : undefined }
}

export async function playlistInfo(account, id) {
  if (!validPlaylistId(id) || specialPlaylist(id)) throw invalid()
  const [detail, identity] = await Promise.all([
    youtubeData(account, 'playlists', { part: 'snippet,status', id }),
    youtubeData(account, 'channels', { part: 'id', mine: 'true' })
  ])
  const row = detail.items?.[0]
  if (!row) return null
  return {
    title: row.snippet?.title || 'Playlist YouTube', description: row.snippet?.description || '',
    privacy: row.status?.privacyStatus,
    editable: identity.items?.some(channel => channel.id === row.snippet?.channelId) || false
  }
}

export async function manageList(account, id, method, input) {
  if (id && !(await playlistInfo(account, id))?.editable) throw new AppError(403, 'Puoi modificare solo le tue playlist.')
  if (method === 'DELETE') {
    await youtubeData(account, 'playlists', { id }, { method })
    return { deleted: true }
  }
  const { title, description = '', privacy = 'private' } = input || {}
  if (typeof title !== 'string' || !title.trim() || title.length > 150 || typeof description !== 'string' ||
      description.length > 5000 || !['private', 'unlisted', 'public'].includes(privacy)) throw invalid()
  const body = { ...(id && { id }), snippet: { title: title.trim(), description }, status: { privacyStatus: privacy } }
  const result = await youtubeData(account, 'playlists', { part: 'snippet,status' }, { method, body })
  if (!result.id) throw failed()
  return { id: result.id, title: body.snippet.title, editable: true }
}

export async function reorderVideo(account, id, entry, position) {
  if (!Number.isSafeInteger(position) || position < 0 || !/^[\w-]{4,150}$/.test(entry)) throw invalid()
  if (!(await playlistInfo(account, id))?.editable) throw new AppError(403, 'Playlist non modificabile.')
  const { items } = await youtubeData(account, 'playlistItems', { id: entry, part: 'snippet' })
  const original = items.find(row => row.id === entry && row.snippet.playlistId === id)
  if (!original) throw new AppError(404, 'Video non trovato nella playlist.')
  const snippet = { playlistId: id, resourceId: original.snippet.resourceId, position }
  const result = await youtubeData(account, 'playlistItems', { part: 'snippet' }, { method: 'PUT', body: { id: entry, snippet } })
  if (result.id !== entry) throw failed()
  return { position: result.snippet.position }
}

export async function choices(client, id) {
  if (!id || videoId(id) !== id) throw invalid()
  const { data } = await client.actions.execute('/playlist/get_add_to_playlist', { videoIds: [id] })
  const rows = data.contents?.[0]?.addToPlaylistRenderer?.playlists
  if (!rows) throw new AppError(502, 'Impossibile verificare le playlist di questo video.')
  return rows.flatMap(({ playlistAddToOptionRenderer: row }) => {
    if (!validPlaylistId(row?.playlistId) || !['ALL', 'NONE'].includes(row.containsSelectedVideos)) return []
    return [{ id: row.playlistId, title: tvText(row.title), selected: row.containsSelectedVideos === 'ALL' }]
  })
}

export async function removeSelected(client, list, id) {
  if (!validPlaylistId(list) || list === 'LL') throw invalid()
  const choice = (await choices(client, id)).find(row => row.id === list)
  if (!choice) throw new AppError(403, 'Playlist non disponibile per questo video.')
  if (!choice.selected) return { removed: true }
  const { data } = await client.actions.execute('/browse/edit_playlist', {
    playlistId: list, actions: [{ action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: id }]
  })
  if (data.status !== 'STATUS_SUCCEEDED') throw failed()
  return { removed: true }
}

export function bookmark(data) {
  const layout = data.contents?.tvBrowseRenderer?.content?.tvSurfaceContentRenderer?.content?.twoColumnRenderer
  const buttons = layout?.leftColumn?.entityMetadataRenderer?.buttons || []
  return buttons.map(row => row.toggleButtonRenderer).find(button =>
    button?.defaultIcon?.iconType === 'BOOKMARK_BORDER' && !button.isDisabled)
}

export async function saveCollection(client, id, save) {
  if (!validPlaylistId(id) || specialPlaylist(id) || typeof save !== 'boolean') throw invalid()
  const read = async () => bookmark((await client.actions.execute('/browse', { browseId: 'VL' + id })).data)
  const button = await read()
  if (!button) throw new AppError(403, 'YouTube non offre il salvataggio per questa raccolta.')
  if (!!button.isToggled === save) return { saved: save }
  const endpoint = save ? button.defaultServiceEndpoint : button.toggledServiceEndpoint
  const command = endpoint?.authDeterminedCommand?.authenticatedCommand || endpoint
  const actions = command?.commandExecutorCommand?.commands || [command]
  const like = actions.map(action => action?.likeEndpoint).find(action =>
    action?.target?.playlistId === id && action.status === (save ? 'LIKE' : 'INDIFFERENT'))
  if (!like) throw failed()
  const params = save ? like.likeParams : like.removeLikeParams
  const response = await client.actions.execute(save ? '/like/like' : '/like/removelike', { target: { playlistId: id }, params })
  if (!response.success || response.data?.error) throw failed()
  const updated = await read()
  if (!updated || !!updated.isToggled !== save) throw failed()
  return { saved: save }
}
