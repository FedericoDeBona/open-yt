import { tvText } from './youtube-library.js'
import { AppError } from './state.js'

// YouTube may offer several feedback commands, including "Don't recommend
// channel". Only use the direct action of the exact item the user requested.
function notInterested(text) {
  return /^(non mi interessa|not interested)$/i.test(text.trim())
}

function menuToken(menu) {
  for (const { menuServiceItemRenderer: entry } of menu?.menuRenderer?.items || []) {
    if (entry && notInterested(tvText(entry.text))) {
      return entry.serviceEndpoint?.feedbackEndpoint?.feedbackToken
    }
  }
}

async function panelToken(client, params) {
  const { data } = await client.actions.execute('/get_panel', { panelId: 'PAcontext_menu', params })
  const list = data.content?.engagementPanelSectionListRenderer?.content?.listViewModel
  for (const { listItemViewModel: entry } of list?.listItems || []) {
    if (entry && notInterested(entry.title?.content || '')) {
      const tap = entry.rendererContext?.commandContext?.onTap
      return tap?.innertubeCommand?.feedbackEndpoint?.feedbackToken
    }
  }
}

// Keep YouTube's opaque parameters entirely on the server. They belong to
// this recommendation and this account, not to a video ID supplied by a client.
export function createFeedback() {
  const offers = new Map()
  function remember(version, id, command) {
    const panel = command?.showEngagementPanelEndpoint
    const params = panel?.identifier?.tag === 'PAcontext_menu' && panel.globalConfiguration?.params
    const token = menuToken(command?.showMenuCommand?.menu)
    if (!token && !params) return
    offers.delete(id)
    if (offers.size >= 1000) offers.delete(offers.keys().next().value)
    offers.set(id, { version, token, params, expires: Date.now() + 30 * 60_000 })
    return true
  }
  async function submit(client, version, id) {
    const offer = offers.get(id)
    if (!offer || offer.version !== version || offer.expires <= Date.now()) return { sent: false }
    if (offer.pending) return offer.pending
    offer.pending = (async () => {
      const token = offer.token || await panelToken(client, offer.params)
      if (!token) return { sent: false }
      const { data } = await client.actions.execute('/feedback', { feedbackTokens: [token] })
      if (data?.feedbackResponses?.[0]?.isProcessed !== true) {
        throw new AppError(502, 'YouTube non ha confermato la preferenza.')
      }
      if (offers.get(id) === offer) offers.delete(id)
      return { sent: true }
    })()
    try { return await offer.pending } finally { offer.pending = null }
  }
  return { remember, submit }
}
