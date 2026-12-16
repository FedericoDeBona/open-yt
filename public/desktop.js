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

export function setupDesktop(ui, state, { jumpTo, durationText, previous, desktopShell, expandPlayer, closeSuggestions, pagination }) {
  const { app, player, audio, query } = ui
  const queue = $('#queue-dialog')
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
    window.scrollTo(0, 0)
  }

  const queueTab = $('#queue-tab')
  function syncPanel() {
    const open = queue.open && queue.classList.contains('docked')
    queueTab.setAttribute('aria-pressed', String(open))
    $('#suggested-tab').setAttribute('aria-pressed', String(!open))
    $('#related').inert = open || !!$('.watch-sheet[open].docked')
  }
  const panels = new MutationObserver(syncPanel)
  for (const panel of $$('#queue-dialog, .watch-sheet')) panels.observe(panel, { attributes: true, attributeFilter: ['open'] })
  $('#suggested-tab').onclick = () => queue.close()
  new MutationObserver(() => {
    if (player.classList.contains('theater')) {
      $('dialog.docked[open]')?.close()
      closeSuggestions()
    }
    desktopShell()
  }).observe(player, { attributes: true, attributeFilter: ['class'] })

  $('#mini-prev').onclick = previous
  $('#mini-open').onclick = () => expandPlayer(true)
  const mini = $('#mini-seek')
  mini.oninput = () => {
    mini.style.setProperty('--played', mini.value / mini.max * 100 + '%')
    mini.previousElementSibling.textContent = durationText(+mini.value)
  }
  mini.onchange = () => jumpTo(+mini.value)
  const seek = $('#seek'), hint = $('#seek-hint')
  function preview(fraction) {
    hint.hidden = false
    hint.textContent = durationText(fraction * seek.max)
    hint.style.left = 'clamp(34px,' + fraction * 100 + '%,100% - 34px)'
  }
  seek.addEventListener('pointermove', e => {
    if (seek.disabled || e.pointerType !== 'mouse') return
    const box = seek.getBoundingClientRect()
    preview(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)))
  })
  seek.addEventListener('input', () => preview(seek.value / seek.max))
  for (const name of ['pointerleave', 'pointercancel', 'pointerup', 'change', 'blur']) {
    seek.addEventListener(name, () => { hint.hidden = true })
  }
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
    if (!desktop.matches || !state.now || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey ||
        e.target.closest('input:not([type=range]),textarea,select,dialog') || $('dialog:modal')) return
    const key = e.key.toLowerCase()
    if (key === 'j' || key === 'l') jumpTo(audio.currentTime + (key === 'j' ? -10 : 10))
    else if (key === 'k' || (key === ' ' && !e.target.closest('button'))) {
      if (!e.repeat) $('.transport [data-toggle]').click()
    } else if (key === 'f' && state.now.visual && state.expanded) $('#fullscreen').click()
    else if (key === 'i') expandPlayer(!state.expanded)
    else return
    e.preventDefault()
  })
}
