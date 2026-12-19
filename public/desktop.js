import { glyph } from './icons.js'

export const desktop = matchMedia('(min-width: 1000px), (min-width: 800px) and (pointer: fine)')
const $ = selector => document.querySelector(selector)
const $$ = selector => document.querySelectorAll(selector)

export function addRailControls(header, rail) {
  const box = document.createElement('div')
  box.className = 'rail-tools desktop-only'
  for (const dir of [-1, 1]) {
    const button = document.createElement('button')
    button.append(glyph(dir < 0 ? 'back' : 'right'))
    button.setAttribute('aria-label', dir < 0 ? 'Scorri a sinistra' : 'Scorri a destra')
    button.onclick = () => rail.scrollBy({
      left: dir * rail.clientWidth * .85,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    })
    box.append(button)
  }
  function update() {
    const end = rail.scrollWidth - rail.clientWidth
    box.hidden = end <= 1
    box.firstChild.disabled = rail.scrollLeft <= 1
    box.lastChild.disabled = rail.scrollLeft >= end - 1
  }
  header.append(box)
  rail.addEventListener('scroll', update, { passive: true })
  new ResizeObserver(update).observe(rail)
  new MutationObserver(update).observe(rail, { childList: true })
}

// Only the audio element is audible. Keep this preference out of handoff
// snapshots and never read or apply it on phones, even in landscape.
export function setupVolume(audio, group, isIOS) {
  if (isIOS || navigator.userAgentData?.mobile || /Android|Mobi/i.test(navigator.userAgent) ||
      matchMedia('(pointer: coarse) and (hover: none)').matches) return
  if (!desktop.matches) {
    desktop.addEventListener('change', () => setupVolume(audio, group, isIOS), { once: true })
    return
  }

  const button = group.querySelector('#mute')
  const slider = group.querySelector('#volume')
  const key = 'nt-desktop-volume'
  let level = 100
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    if (Number.isInteger(saved?.level) && saved.level > 0 && saved.level <= 100) {
      level = saved.level
      audio.volume = level / 100
      audio.muted = saved.muted === true
    }
  } catch { /* Storage is optional. */ }

  function render() {
    const value = audio.muted ? 0 : Math.round(audio.volume * 100)
    const name = audio.muted ? 'Riattiva audio' : 'Disattiva audio'
    const icon = audio.muted ? 'volumeOff' : value < 50 ? 'volumeLow' : 'volumeHigh'
    if (button.dataset.icon !== icon) {
      button.dataset.icon = icon
      button.replaceChildren(glyph(icon))
    }
    button.setAttribute('aria-label', name)
    button.title = name + ' (M)'
    slider.value = String(value)
    slider.title = value + '%'
    slider.setAttribute('aria-valuetext', slider.title)
    slider.style.setProperty('--level', slider.title)
  }
  function save() {
    try { localStorage.setItem(key, JSON.stringify({ level, muted: audio.muted })) } catch {}
  }
  button.addEventListener('click', () => {
    audio.muted = !audio.muted
    render()
    save()
  })
  slider.addEventListener('input', () => {
    const value = slider.valueAsNumber
    // Dragging to zero should restore the level from before the drag on unmute.
    audio.muted = value === 0
    audio.volume = (value || level) / 100
    render()
  })
  slider.addEventListener('change', () => {
    if (!audio.muted) level = slider.valueAsNumber
    save()
  })
  render()
  group.hidden = false
}

export function setupPlaybackRefresh(audio, state, refreshView) {
  // Cmd+R also applies with focus in search. Leave Cmd+Shift+R to the browser.
  document.addEventListener('keydown', event => {
    if (!event.metaKey || event.shiftKey || event.altKey || event.ctrlKey || event.key.toLowerCase() !== 'r' ||
        !desktop.matches || !event.cancelable || event.defaultPrevented || event.isComposing) return
    // Audio can be temporarily paused while the picture catches up.
    if (!state.now || audio.ended || (audio.paused && !state.now.alignTimer)) return
    event.preventDefault()
    if (!event.repeat) refreshView()
  })
}

export function setupDesktop(ui, state, { isIOS, skip, jumpTo, stepFrame, desktopShell, expandPlayer, closeSuggestions, pagination, refreshView }) {
  const { app, player, audio, query } = ui
  const volume = $('#volume-control')
  setupVolume(audio, volume, isIOS)
  if (!isIOS) setupPlaybackRefresh(audio, state, refreshView)
  const compact = matchMedia('(max-width: 1199px)')
  const applyWidth = () => {
    const pref = localStorage.getItem('nt-nav')
    app.classList.toggle('compact-nav', pref ? pref === 'small' : compact.matches)
    desktopShell()
  }
  compact.addEventListener('change', applyWidth)
  applyWidth()
  $('#nav-toggle').onclick = () => {
    if (state.expanded) app.classList.toggle('watch-nav')
    else localStorage.setItem('nt-nav', app.classList.toggle('compact-nav') ? 'small' : 'wide')
    desktopShell()
  }
  for (const item of $$('.desktop-nav button')) {
    item.title = item.textContent.trim()
    item.setAttribute('aria-label', item.title)
  }
  const layout = value => {
    app.dataset.layout = value
    for (const b of $$('#layouts button')) {
      b.setAttribute('aria-pressed', String(b.dataset.layout === value))
    }
  }
  layout(localStorage.getItem('nt-layout') || 'grid')
  for (const b of $$('#layouts button')) b.onclick = () => {
    localStorage.setItem('nt-layout', b.dataset.layout)
    layout(b.dataset.layout)
  }
  for (const b of $$('#feed-types button')) b.onclick = () => {
    app.dataset.kind = state.page.kind = b.dataset.kind
    for (const item of $$('#feed-types button')) item.setAttribute('aria-pressed', String(item === b))
    if (state.libraryNext && !ui.loadMore.hidden && ui.loadMore.textContent === 'Carica altro' && !state.page.emptyPages) {
      pagination(state.libraryNext)
    }
    window.scrollTo({ top: 0 })
  }

  new MutationObserver(() => {
    if (player.classList.contains('theater')) {
      $('dialog.docked[open]')?.close()
      closeSuggestions()
    }
    desktopShell()
  }).observe(player, { attributes: true, attributeFilter: ['class'] })

  const suggestions = $('#suggestions')
  query.addEventListener('keydown', e => {
    if (!desktop.matches || suggestions.hidden) return
    const current = suggestions.querySelector('.selected')
    if (e.key === 'Enter' && current) {
      e.preventDefault()
      current.querySelector('.item-main').click()
    }
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    const forward = e.key === 'ArrowDown'
    const next = forward ? current?.nextElementSibling || suggestions.firstElementChild
      : current?.previousElementSibling || suggestions.lastElementChild
    current?.classList.remove('selected')
    next?.classList.add('selected')
    next?.scrollIntoView({ block: 'nearest' })
  })

  $('#surface').addEventListener('dblclick', e => {
    if (desktop.matches && e.pointerType !== 'touch' && state.now?.visual) $('#fullscreen').click()
  })
  document.addEventListener('keydown', e => {
    if (!desktop.matches || !state.now || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
        e.target.isContentEditable || e.target.closest('input:not([type=range]),textarea,select,dialog') || $('dialog:modal')) return
    const key = e.key.toLowerCase()
    if (key === 'arrowleft' || key === 'j') skip(-10)
    else if (key === 'arrowright' || key === 'l') skip(10)
    else if ((key === ',' || key === '.') && state.now.visual) stepFrame(key === ',' ? -1 : 1)
    else if ((key === 'arrowup' || key === 'arrowdown') && !volume.hidden) {
      const slider = $('#volume')
      slider.valueAsNumber += key === 'arrowup' ? 5 : -5
      slider.dispatchEvent(new Event('input'))
      slider.dispatchEvent(new Event('change'))
    } else if (key === '0') {
      if (!e.repeat) jumpTo(0)
    } else if (key === 'm' && !volume.hidden) {
      if (!e.repeat) $('#mute').click()
    } else if (key === 'k' || key === ' ') {
      if (!e.repeat) $('.transport [data-toggle]').click()
    } else if ((key === 'f' || key === 't') && state.now.visual && state.expanded) {
      if (!e.repeat) $(key === 't' ? '#cinema' : '#fullscreen').click()
    } else if (key === 'i') {
      if (!e.repeat) expandPlayer(!state.expanded)
    } else return
    e.preventDefault()
  })
}

let clearMenu

// A non-modal dialog shares the mobile actions without a backdrop or scroll lock.
export function showActionMenu(menu, anchor) {
  // Switching buttons can reopen the same dialog before its queued close event.
  clearMenu?.()
  const box = anchor.getBoundingClientRect()
  const gap = 6, edge = 10
  const below = innerHeight - box.bottom - gap - edge
  const above = box.top - gap - edge
  menu.style.maxHeight = Math.max(above, below) + 'px'
  menu.show()
  const up = menu.offsetHeight > below && above > below
  menu.style.top = (up ? box.top - gap - menu.offsetHeight : box.bottom + gap) + 'px'
  menu.style.left = Math.max(edge, Math.min(box.right, innerWidth - edge) - menu.offsetWidth) + 'px'
  menu.style.transformOrigin = up ? 'bottom right' : 'top right'
  anchor.setAttribute('aria-expanded', 'true')

  const events = new AbortController()
  const { signal } = events
  function outside(event) {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) menu.close()
  }
  document.addEventListener('pointerdown', outside, { capture: true, signal })
  document.addEventListener('focusin', outside, { signal })
  document.addEventListener('scroll', () => {
    const current = anchor.getBoundingClientRect()
    if (current.top !== box.top || current.left !== box.left) menu.close()
  }, { capture: true, signal })
  window.addEventListener('resize', () => menu.close(), { signal })
  menu.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const items = [...menu.querySelectorAll('.action-list button:not([hidden])')]
    const step = event.key === 'ArrowDown' ? 1 : -1
    const index = (items.indexOf(document.activeElement) + step + items.length) % items.length
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index].focus()
  }, { signal })
  clearMenu = () => {
    clearMenu = null
    events.abort()
    anchor.setAttribute('aria-expanded', 'false')
    for (const prop of ['top', 'left', 'max-height', 'transform-origin']) menu.style.removeProperty(prop)
  }
  menu.addEventListener('close', () => {
    if (!menu.open) clearMenu()
  }, { signal })
}
