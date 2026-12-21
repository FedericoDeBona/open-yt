import { showActionMenu } from './action-menu.js'
import { glyph } from './icons.js'

export function subscriptions({ api, node, avatar, openChannel, changed, notify }) {
  const cache = new Map()
  const directory = document.querySelector('#following')
  const rows = directory.querySelector('.following-rows')
  const more = directory.querySelector('.following-more')
  const message = directory.querySelector('.status')
  const preferences = document.querySelector('#notification-options')
  let selected, cursor, generation = 0

  function paint(container, info) {
    const { id, name } = container.dataset
    const button = node('button', 'follow', info.subscribed ? 'Iscritto' : 'Iscriviti')
    button.setAttribute('aria-pressed', String(info.subscribed))
    button.title = info.subscribed ? 'Annulla iscrizione' : 'Iscriviti'
    button.onclick = () => {
      if (info.subscribed && !confirm('Annullare l’iscrizione a ' + name + '?')) return
      change(id, { subscribed: !info.subscribed }, container)
    }
    container.replaceChildren(button)
    if (info.subscribed) {
      const bell = node('button', 'icon-button')
      bell.append(glyph('bell'))
      bell.setAttribute('aria-label', 'Notifiche di ' + name)
      bell.onclick = () => {
        selected = { id, container }
        preferences.querySelector('h2').textContent = 'Notifiche · ' + name
        preferences.querySelector('.status').textContent = ''
        showActionMenu(preferences, bell)
      }
      container.append(bell)
    }
    if (container.dataset.count && info.subscribers != null) {
      container.append(node('span', 'muted', Number(info.subscribers).toLocaleString('it-IT') + ' iscritti'))
    }
  }

  async function change(id, body, container) {
    const target = body.preference ? preferences : container
    const buttons = target.querySelectorAll('button')
    for (const button of buttons) button.disabled = true
    try {
      const result = await api('/subscriptions/' + id, { method: 'PUT', body })
      if (body.preference) {
        preferences.close()
        notify('Notifiche aggiornate su YouTube')
        return
      }
      cache.set(id, { ...cache.get(id), ...result, timestamp: Date.now() })
      for (const el of document.querySelectorAll('.follow-tools')) {
        if (el.dataset.id === id) paint(el, cache.get(id))
      }
      changed()
      notify(result.subscribed ? 'Iscrizione confermata' : 'Iscrizione annullata')
    } catch (error) {
      if (target.closest('dialog[open]')) target.closest('dialog').querySelector('.status').textContent = error.message
      else notify(error.message)
    } finally {
      for (const button of buttons) button.disabled = false
    }
  }

  for (const button of preferences.querySelectorAll('[data-pref]')) {
    button.onclick = () => change(selected.id, { preference: button.dataset.pref }, selected.container)
  }

  function mount(el, channel, count = false) {
    const id = channel?.id
    if (!/^UC[\w-]{22}$/.test(id || '')) return el.replaceChildren()
    const tools = node('div', 'follow-tools')
    Object.assign(tools.dataset, { id, name: channel.name || 'questo canale' })
    if (count) tools.dataset.count = '1'
    el.replaceChildren(tools)
    const previous = cache.get(id)
    if (previous && Date.now() - previous.timestamp < 60000 && (!count || previous.full)) return paint(tools, previous)
    api('/subscriptions/' + id).then(info => {
      if (previous === cache.get(id)) cache.set(id, { ...info, full: true, timestamp: Date.now() })
      if (cache.has(id)) paint(tools, cache.get(id))
    }).catch(() => {
      const retry = node('button', 'text-button', 'Riprova iscrizione')
      retry.onclick = () => mount(el, channel, count)
      tools.append(retry)
    })
  }

  function channelButton(channel) {
    const open = node('button', 'item-main')
    open.append(avatar(channel, channel.name), node('span', 'item-title', channel.name))
    open.onclick = () => {
      directory.close()
      openChannel(channel)
    }
    return open
  }

  async function load(next) {
    const request = ++generation
    more.hidden = true
    message.textContent = 'Caricamento…'
    try {
      const data = await api('/subscriptions' + (next ? '?cursor=' + encodeURIComponent(next) : ''))
      if (request !== generation) return
      for (const channel of data.items) {
        const row = node('div', 'following-row')
        const controls = node('div')
        cache.set(channel.id, { subscribed: true, timestamp: Date.now() })
        mount(controls, channel)
        row.append(channelButton(channel), controls)
        rows.append(row)
      }
      cursor = data.next
      more.hidden = !cursor
      more.textContent = 'Altri canali'
      message.textContent = rows.childElementCount ? '' : 'Nessuna iscrizione.'
    } catch (error) {
      message.textContent = error.message
      more.textContent = 'Riprova'
      more.hidden = false
    }
  }
  more.onclick = () => load(cursor)
  function show() {
    rows.replaceChildren()
    cursor = null
    directory.showModal()
    load()
  }
  return { mount, show, channelButton, reset: () => cache.clear() }
}
