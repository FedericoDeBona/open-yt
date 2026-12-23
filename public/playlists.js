import { readPage } from './pagination.js'
import { glyph } from './icons.js'

const $ = selector => document.querySelector(selector)
const path = '/library/playlists'
export function playlistEditor({ node, api, notify, changed, status, isQuick, setQuick }) {
  const editor = $('#edit-list')
  const form = editor.querySelector('form')
  const dialog = $('#save-dialog')
  const destinations = $('#playlist-choice')
  const choices = $('#youtube-playlists')
  const quick = $('#save-quick')
  const submit = $('#save-submit')
  const retry = $('#save-more')
  const message = $('#save-status')
  const create = $('#save-create')
  let editing, afterCreate, generation = 0, selection, moving, quickItem

  function edit(list, callback) {
    editing = list
    afterCreate = callback
    $('#edit-title').textContent = list ? 'Modifica playlist' : 'Nuova playlist'
    $('#list-name').value = list?.title || ''
    $('#list-description').value = list?.description || ''
    const privacy = ['unlisted', 'public'].includes(list?.privacy) ? list.privacy : 'private'
    $('#list-privacy [value=' + privacy + ']').checked = true
    $('#edit-submit').textContent = list ? 'Salva modifiche' : 'Crea playlist'
    $('#edit-error').textContent = ''
    editor.showModal()
    $('#list-name').focus()
  }

  form.onsubmit = async event => {
    event.preventDefault()
    const title = $('#list-name').value.trim()
    if (!title) return status($('#edit-error'), 'Scrivi un titolo.', true)
    const body = { title, description: $('#list-description').value, privacy: $('#list-privacy :checked').value }
    const list = editing, callback = afterCreate
    $('#edit-submit').disabled = true
    try {
      const result = await api(path + (list ? '/' + list.id : ''), { method: list ? 'PUT' : 'POST', body })
      editor.close()
      changed(result.id)
      if (callback) callback(result)
      else notify(list ? 'Playlist aggiornata' : 'Playlist creata')
    } catch (error) { status($('#edit-error'), error.message, true) }
    finally { $('#edit-submit').disabled = false }
  }

  async function destroy(list) {
    if (!confirm('Eliminare definitivamente la playlist «' + list.title + '» da YouTube?')) return
    try {
      await api(path + '/' + list.id, { method: 'DELETE' })
      changed(list.id, true)
      notify('Playlist eliminata')
    } catch (error) { notify(error.message) }
  }

  function modified(input) {
    return input.checked !== input.defaultChecked
  }

  function update() {
    submit.disabled = destinations.disabled || ![...destinations.querySelectorAll('input')].some(modified)
  }

  function syncQuick() {
    if (!quickItem || destinations.disabled) return
    const pending = modified(quick)
    quick.defaultChecked = isQuick(quickItem)
    if (!pending) quick.checked = quick.defaultChecked
    update()
  }

  function add(row, check = false) {
    if (row.id === moving?.list || row.id === 'LL' || row.editable === false && row.id !== 'WL') return
    if ([...choices.querySelectorAll('input')].some(input => input.value === row.id)) return
    const input = node('input')
    input.type = moving ? 'radio' : 'checkbox'
    input.name = 'list'
    input.value = row.id
    input.defaultChecked = !!row.selected && !moving
    input.checked = check || input.defaultChecked
    const label = node('label', 'playlist-option')
    label.append(input, node('span', '', row.id === 'WL' ? 'Guarda più tardi' : row.title))
    if (check || row.id === 'WL') choices.prepend(label)
    else choices.append(label)
    if (check) destinations.scrollTop = 0
    update()
  }

  async function load() {
    const current = ++generation
    retry.hidden = true
    choices.replaceChildren()
    update()
    status(message, 'Caricamento playlist…')
    try {
      if (selection.length === 1) {
        const options = await api('/videos/' + selection[0] + '/playlists')
        if (generation !== current) return
        for (const row of options) add(row)
        // Keep the existing selection when YouTube includes WL, otherwise offer it first.
        add({ id: 'WL' })
      } else {
        add({ id: 'WL' })
        let cursor
        do {
          const data = await readPage(cursor, token => api(path + (token ? '?cursor=' + encodeURIComponent(token) : '')))
          if (current !== generation) return
          for (const row of data.playlists) add(row)
          cursor = data.next
        } while (cursor)
      }
      status(message, choices.childElementCount ? '' : 'Crea una playlist per iniziare.')
    } catch (error) {
      if (current !== generation) return
      status(message, error.message, true)
      retry.hidden = false
    }
  }

  function choosePlaylist(item, source) {
    for (const control of [create, retry, destinations]) control.disabled = false
    moving = source
    quickItem = source || Array.isArray(item) ? null : item
    quick.parentElement.hidden = !quickItem
    quick.checked = quick.defaultChecked = !!quickItem && isQuick(quickItem)
    selection = Array.isArray(item) ? [...new Set(item.map(track => track.id))] : [item.id]
    $('#save-title').textContent = source ? 'Sposta in playlist' : Array.isArray(item) ? 'Salva coda · ' + selection.length : 'Salva in playlist'
    submit.textContent = source ? 'Sposta' : 'Salva'
    dialog.showModal()
    destinations.scrollTop = 0
    load()
  }

  retry.onclick = load
  destinations.onchange = update
  create.onclick = () => edit(null, result => {
    add(result, true)
    status(message, 'Playlist creata. Conferma per aggiungere i video.')
  })
  dialog.onclose = () => { if (!dialog.open) generation++ }
  $('#save-form').onsubmit = async event => {
    event.preventDefault()
    if (submit.disabled) return
    const request = ++generation
    const ids = selection, source = moving
    const fields = [...choices.querySelectorAll('input')].filter(modified)
    const controls = [create, retry, destinations, submit]
    for (const control of controls) control.disabled = true
    let completed = 0
    try {
      // Save to every destination before removing anything from the source.
      for (const field of fields.sort((a, b) => Number(b.checked) - Number(a.checked))) {
        for (const id of ids) {
          if (request !== generation) return
          if (completed && completed % 30 === 0) {
            status(message, 'Salvati ' + completed + '. Ripresa tra un minuto…')
            await new Promise(resolve => setTimeout(resolve, 60000))
            if (request !== generation) return
          }
          status(message, 'Salvataggio · ' + (completed + 1) + ' / ' + (ids.length * fields.length))
          if (field.checked) await api(path + '/' + field.value + '/items', { method: 'POST', body: { id } })
          else {
            await api(path + '/' + field.value + '/videos/' + id, { method: 'DELETE' })
          }
          completed++
          if (id === ids.at(-1) || request !== generation) changed(field.value)
        }
        if (!source) field.defaultChecked = field.checked
      }
      if (request !== generation) return
      if (source && completed) {
        await api(path + '/' + source.list + '/items/' + encodeURIComponent(source.entry), { method: 'DELETE' })
        changed(source.list)
      }
      if (request !== generation) return
      let confirmation = source ? 'Video spostato' : 'Playlist aggiornate su YouTube'
      if (quickItem && modified(quick)) {
        if (!setQuick(quickItem, quick.checked)) throw new Error('Impossibile aggiornare i Rapidi.')
        confirmation = fields.length ? 'Rapidi e playlist aggiornati' : quick.checked ? 'Aggiunto a Rapidi' : 'Rimosso da Rapidi'
      }
      dialog.close()
      notify(confirmation)
    } catch (error) {
      if (completed) for (const field of fields) changed(field.value)
      if (request === generation) status(message, (source && completed ? 'Video copiato. Rimozione non riuscita. ' : '') + error.message, true)
    } finally {
      if (request === generation || !dialog.open) {
        for (const control of controls) control.disabled = false
        update()
      }
    }
  }
  return { edit, destroy, choosePlaylist, syncQuick }
}

// Both touch and mouse use the same row handle. Keyboard users can move one step at a time.
export function moveHandle(node, row, move) {
  const handle = node('button', 'move-handle')
  handle.append(glyph('grip'))
  handle.title = 'Trascina per riordinare o usa le frecce su e giù'
  handle.setAttribute('aria-label', handle.title)
  handle.onkeydown = event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const other = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling
    if (other) move(other)
  }
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return
    event.stopPropagation()
    handle.setPointerCapture(event.pointerId)
    let target
    const rows = [...row.parentElement.children].filter(other => other.querySelector('.move-handle'))
    handle.onpointermove = e => {
      target?.classList.remove('drop-before', 'drop-after')
      target = rows.find(other => {
        const box = other.getBoundingClientRect()
        return e.clientY >= box.top && e.clientY <= box.bottom
      })
      if (target && target !== row) target.classList.add(rows.indexOf(target) > rows.indexOf(row) ? 'drop-after' : 'drop-before')
    }
    handle.onlostpointercapture = () => {
      target?.classList.remove('drop-before', 'drop-after')
      handle.onpointermove = handle.onpointerup = null
    }
    handle.onpointerup = () => { if (target && target !== row && target.isConnected) move(target) }
  }
  row.prepend(handle)
}
