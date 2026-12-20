import { AppError } from './state.js'
import { tvText } from './youtube-library.js'
import { videoId } from './media.js'

const offers = new Map()
const failed = () => new AppError(502, 'YouTube non ha confermato la modifica della cronologia.')

export function historyControls(data) {
  const buttons = data.contents?.tvBrowseRenderer?.content?.tvSurfaceContentRenderer?.header?.tvSurfaceHeaderRenderer?.buttons || []
  const toggle = buttons.map(row => row.toggleButtonRenderer).find(button =>
    button?.defaultServiceEndpoint?.pauseWatchHistoryEndpoint && button.toggledServiceEndpoint?.resumeWatchHistoryEndpoint)
  const clear = buttons.map(row => row.buttonRenderer).find(button => button?.icon?.iconType === 'CLEAR_WATCH_HISTORY')
  const dialog = clear?.command?.openPopupAction?.popup?.overlaySectionRenderer?.overlay?.overlayPanelRenderer
  const actions = dialog?.content?.overlayPanelItemListRenderer?.items || []
  const canClear = !clear?.isDisabled && actions.some(({ buttonRenderer: button }) =>
    !button?.isDisabled && button?.command?.commandExecutorCommand?.commands?.some(cmd => cmd.clearWatchHistoryEndpoint))
  return { canClear, ...(!toggle?.isDisabled && toggle && { paused: !!toggle.isToggled }) }
}

export function rememberRemoval(version, item, tile) {
  const entries = tile.onLongPressCommand?.showMenuCommand?.menu?.menuRenderer?.items || []
  const entry = entries.map(row => row.menuServiceItemRenderer).find(row =>
    /^(rimuovi da(?:lla)? cronologia(?: visualizzazioni)?|remove from watch history)$/i.test(tvText(row?.text).trim()))
  const token = entry?.serviceEndpoint?.feedbackEndpoint?.feedbackToken
  if (!token) return
  offers.delete(item.id)
  if (offers.size >= 2000) offers.delete(offers.keys().next().value)
  offers.set(item.id, { token, version, until: Date.now() + 3600000 })
  item.canRemoveHistory = true
}

export async function removeView(client, version, id) {
  if (!id || videoId(id) !== id) throw new AppError(400, 'Video non valido.')
  const offer = offers.get(id)
  if (!offer || offer.version !== version || offer.until <= Date.now()) {
    throw new AppError(410, 'Aggiorna la cronologia e riprova.')
  }
  const { data } = await client.actions.execute('/feedback', { feedbackTokens: [offer.token] })
  if (!data.feedbackResponses?.[0]?.isProcessed) throw failed()
  offers.delete(id)
  return { removed: true }
}

export async function editHistory(client, input) {
  const command = input?.action
  if (!['pause', 'resume', 'clear'].includes(command) || (command === 'clear' && input.confirm !== true)) {
    throw new AppError(400, 'Azione sulla cronologia non valida.')
  }
  const read = async () => (await client.actions.execute('/browse', { browseId: 'FEhistory' })).data
  const info = historyControls(await read())
  const clear = command === 'clear'
  if (clear ? !info.canClear : info.paused == null) throw new AppError(403, 'Comando non disponibile su YouTube.')
  if (!clear && info.paused === (command === 'pause')) return info
  const response = await client.actions.execute('/history/' + command + '_watch_history', {})
  if (!response.success || response.data?.error) throw failed()
  const after = await read()
  const updated = historyControls(after)
  if (clear) {
    const content = after.contents?.tvBrowseRenderer?.content?.tvSurfaceContentRenderer?.content
    const entries = content?.gridRenderer?.items || content?.gridRenderer?.contents
    if (!content || (!entries && updated.paused == null) || entries?.some(item => item.tileRenderer)) throw failed()
    offers.clear()
  } else if (updated.paused !== (command === 'pause')) throw failed()
  return updated
}
