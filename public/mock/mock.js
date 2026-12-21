import { glyph } from '../icons.js'
import { videos, byId } from './catalog.js'

const $ = selector => document.querySelector(selector)
const main = $('main')
const dialog = $('dialog')
const search = $('input')
const icon = name => glyph(name).outerHTML
const dice = '<svg class="glyph dice" viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(-16 12 12)"><rect x="3" y="3" width="18" height="18" rx="4"/><path stroke-width="3" d="M8 8h.1M16 8h.1M12 12h.1M8 16h.1M16 16h.1"/></g></svg>'
const art = id => `<img src="art/${id}.webp" alt="">`
const time = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
const action = (key, symbol, label, id = '', extra = '') =>
  `<button data-action="${key}" data-id="${id}" aria-label="${label}" title="${label}" class="round ${extra}">${icon(symbol)}</button>`
const mark = (id, label) => `<button data-play="${id}" class="primary">${icon('play')}${label}</button>`
const more = id => action('menu', 'more', 'Altre azioni', id)
const saved = new Set(['wave', 'podcast'])
const liked = new Set(['jazz', 'rain'])
const queue = new Set(['live', 'vinyl', 'podcast'])
const quick = new Set(['podcast', 'vinyl', 'rain', 'peaks'])
const recent = new Set(['tokyo', 'peaks', 'live'])
const hidden = new Set()
const following = ['live', 'space', 'wave']
const positions = { tokyo: 504, peaks: 423, live: 514 }
const slides = ['tokyo', 'peaks', 'live']
const titles = {
  home: ['home', 'Home'], subs: ['subscriptions', 'Iscrizioni'], music: ['music', 'Musica'],
  podcasts: ['audio', 'Podcast'], history: ['history', 'Cronologia'], later: ['clock', 'Guarda più tardi'],
  likes: ['like', 'Preferiti'], queue: ['queue', 'Coda']
}
let design, section = 'home', slide = 0, minutes = 0, list = false
let current, timer, toastTimer

$('.search-box').prepend(glyph('search'))
$('.open-search').append(glyph('search'))
const variants = [...document.querySelectorAll('#variants a')]
variants.forEach((link, index) => link.prepend(glyph(['clapper', 'news', 'music'][index])))

function message(text) {
  clearTimeout(toastTimer)
  $('output').textContent = text
  toastTimer = setTimeout(() => { $('output').textContent = '' }, 2400)
}

function chooseDesign() {
  const active = variants.find(link => link.hash === location.hash) || variants[0]
  design = active.hash.slice(1)
  document.body.dataset.design = design
  document.title = 'NanniTube · ' + active.textContent
  for (const link of variants) link.setAttribute('aria-current', link === active ? 'page' : 'false')
  slide = design === 'carta' ? 1 : 0
  list = design === 'stereo'
  navigate('home')
}

function navigate(key) {
  dialog.close()
  section = key
  minutes = 0
  search.value = ''
  document.body.classList.remove('searching')
  render()
  window.scrollTo(0, 0)
}

function navItem(key) {
  const [symbol, label] = titles[key]
  return `<button data-nav="${key}" aria-label="${label}" title="${label}" aria-pressed="${section === key}">
    ${icon(symbol)}<span>${label}</span>${key === 'queue' ? `<small>${queue.size}</small>` : ''}</button>`
}
const surprise = `<button class="surprise" data-action="random" title="Sorprendimi" aria-label="Sorprendimi">${dice}<span>Sorprendimi</span></button>`
function navigation() {
  const keys = Object.keys(titles)
  $('aside').innerHTML = `
    <nav>${keys.slice(0, 4).map(navItem).join('')}</nav>
    <nav><h3>Raccolta</h3>${keys.slice(4).map(navItem).join('')}</nav>
    <nav class="channels"><h3>Seguiti</h3>${following.map(id =>
      `<button data-nav="${id}" aria-pressed="${section === id}">${art(id)}${byId[id].author}</button>`).join('')}</nav>
    ${surprise}`
  $('.bottom').innerHTML = navItem('home') + navItem('music') + surprise + navItem('queue') +
    '<button data-action="library">' + icon('menu') + '<span>Altro</span></button>'
}

function hero() {
  const id = slides[slide]
  const item = byId[id]
  const pos = positions[id] || 0
  return `<section class="hero">
    <div class="scene">${art(id)}</div>
    <div class="intro">
      <div class="eyebrow">${icon(slide ? 'history' : 'devices')}${slide ? 'Continua a guardare' : 'Riprendi da iPhone'}</div>
      <h1>${item.title}</h1>
      <div class="byline">${item.author}<b>·</b>${item.type}<b>·</b>${item.duration}</div>
      <div class="progress"><progress value="${pos}" max="${item.length}"></progress>${Math.ceil((item.length - pos) / 60)} min rimasti</div>
      <div class="actions">${mark(id, pos ? 'Riprendi' : 'Guarda')}
        ${action('later', 'save', saved.has(id) ? 'Rimuovi da Guarda più tardi' : 'Guarda più tardi', id, saved.has(id) ? 'on' : '')}
        ${more(id)}</div>
    </div>
    <div class="pages">${slides.map((key, index) =>
      `<button data-action="slide" data-id="${index}" aria-label="${byId[key].title}" aria-pressed="${slide === index}"></button>`).join('')}</div>
  </section>`
}

function stereo() {
  return `<section class="stereo">
    <div class="turntable">
      <button class="sleeve" data-play="jazz" aria-label="Ascolta Jazz Club"><span class="disc"></span>${art('jazz')}</button>
      <div><div class="eyebrow">${icon('speaking')}Sessione del giorno</div>
      <h1>Jazz Club</h1><p>Blue Room · 28 min</p>
      <div class="actions">${mark('jazz', 'Ascolta')}${more('jazz')}</div></div>
    </div>
    <div class="upnext"><div class="heading"><h2>In coda</h2><button data-nav="queue">Vedi tutto ${icon('right')}</button></div>
    ${[...queue].slice(0, 3).map(track).join('') || '<p>Aggiungi un brano dal menu •••</p>'}</div>
  </section>`
}

function rapidi() {
  const labels = { podcast: 'A microfoni accesi', rain: 'Tokyo di notte', vinyl: 'Anima analogica', peaks: 'Patagonia' }
  return `<section class="quick">
    <div class="heading"><h2>${icon('bolt')}Rapidi</h2><button data-action="edit">${icon('sliders')}Gestisci</button></div>
    <div class="shortcuts">${[...quick].map(id => `<button data-play="${id}" data-art="${id}">
      ${art(id)}<span><strong>${labels[id] || byId[id].title}</strong><small>${byId[id].type}</small></span>${icon('play')}</button>`).join('') ||
      '<button data-action="edit">Aggiungi ai Rapidi</button>'}</div></section>`
}

function results() {
  const term = search.value.trim().toLowerCase()
  const filters = {
    home: () => true, music: item => item.type === 'Musica', podcasts: item => item.type === 'Podcast',
    subs: item => following.some(id => byId[id].author === item.author),
    history: item => recent.has(item.id), queue: item => queue.has(item.id),
    later: item => saved.has(item.id), likes: item => liked.has(item.id)
  }
  const dataset = !term && ['queue', 'history'].includes(section)
    ? [...(section === 'queue' ? queue : recent)].map(id => byId[id]) : videos
  return dataset.filter(item => {
    if (hidden.has(item.id) && section === 'home' && !term) return false
    if (minutes && item.length - (positions[item.id] || 0) > minutes * 60) return false
    if (term) return [item.title, item.type, item.author].join(' ').toLowerCase().includes(term)
    if (filters[section]) return filters[section](item)
    return item.author === byId[section].author
  })
}

function card({ id, title, author, duration, views, age }) {
  return `<article data-art="${id}">
    <button class="thumb" data-play="${id}" aria-label="Apri ${title}">${art(id)}
      <span>${duration}</span>${icon('play')}</button>
    <div class="meta"><span class="channel">${icon(({ live: 'speaking', wave: 'shuffle', space: 'spark', podcast: 'audio' })[id] || 'play')}</span>
      <button data-play="${id}"><strong>${title}</strong><small>${author}</small><small>${views} visualizzazioni · ${age} fa</small></button>
      ${more(id)}</div></article>`
}

function render() {
  navigation()
  const term = search.value.trim()
  const home = section === 'home' && !term
  const heading = term ? 'Risultati' : home ? (design === 'carta' ? 'Da scoprire' : 'Per te') :
    titles[section]?.[1] || byId[section].author
  main.innerHTML = `
    ${home ? `<div class="showcase">${design === 'stereo' ? stereo() : hero()}${rapidi()}</div>` : ''}
    <section class="feed">
      <div class="heading"><h2>${heading}</h2>
        <div class="controls">
          <button data-action="time" aria-pressed="${!!minutes}">${icon('clock')}${minutes ? 'Ho ' + minutes + ' min' : 'Ho tempo per…'}${icon('down')}</button>
          <div class="layouts">${action('grid', 'grid', 'Griglia', '', list ? '' : 'on')}${action('list', 'list', 'Elenco', '', list ? 'on' : '')}</div>
        </div></div>
      <div class="cards ${list ? 'rows' : ''}">${results().map(card).join('') ||
        '<div class="empty">Nessun contenuto qui.<button data-nav="home">Torna alla home</button></div>'}</div>
    </section>`
}

function track(id) {
  return `<div class="track"><button data-play="${id}">${art(id)}<span><strong>${byId[id].title}</strong><small>${byId[id].author}</small></span></button>
    <small>${byId[id].duration}</small>${more(id)}</div>`
}

function show(title, content, bounds, type = '') {
  stop()
  dialog.close()
  dialog.className = type
  dialog.setAttribute('aria-label', title)
  dialog.innerHTML = `<div class="panel">${content}</div>`
  dialog.showModal()
  if (bounds) {
    dialog.classList.add('anchored')
    const { width, height } = dialog.getBoundingClientRect()
    const x = Math.min(innerWidth - width - 18, Math.max(12, bounds.right - width))
    const y = Math.max(12, Math.min(innerHeight - height - 14, bounds.bottom + 5))
    dialog.style.setProperty('--x', x + 'px')
    dialog.style.setProperty('--y', y + 'px')
  }
}
function dialogHeading(title) {
  return `<div class="heading"><h2>${title}</h2>${action('close', 'close', 'Chiudi')}</div>`
}
function itemHeading(id) {
  return `<div class="selected">${art(id)}<div><strong>${byId[id].title}</strong><small>${byId[id].author}</small></div>${action('close', 'close', 'Chiudi')}</div>`
}
const collections = {
  quick: [quick, 'bolt', 'Rapidi'], later: [saved, 'clock', 'Più tardi'], likes: [liked, 'like', 'Preferiti']
}
function menu(id, anchor) {
  const tiles = Object.entries(collections).map(([key, [items, symbol, label]]) =>
    `<button data-action="${key}" data-id="${id}" aria-pressed="${items.has(id)}">${icon(symbol)}${label}</button>`)
  const row = (key, symbol, label) => `<button data-action="${key}" data-id="${id}">${icon(symbol)}${label}</button>`
  show('Azioni video', itemHeading(id) + `<div class="tiles">${tiles.join('')}</div>
    <div class="options">
    ${row('next', 'first', 'Riproduci subito dopo')}
    ${queue.has(id) ? row('remove', 'clear', 'Rimuovi dalla coda') : row('enqueue', 'queue', 'Aggiungi alla coda')}
    ${row('summary', 'sparkle', 'In breve')}
    <hr>${row('hide', 'dismiss', hidden.has(id) ? 'Mostra di nuovo in Per te' : 'Nascondi in Per te')}
    ${row('copy', 'link', 'Copia link alla demo')}</div>`, anchor)
}

function edit() {
  show('Gestisci Rapidi', dialogHeading('Gestisci Rapidi') + `<div class="options">${videos.map(({ id, title }) =>
    `<button data-action="toggle" data-id="${id}" aria-pressed="${quick.has(id)}">${art(id)}<strong>${title}</strong>${icon(quick.has(id) ? 'watched' : 'plus')}</button>`).join('')}</div>`)
}

function player(id, playing = true) {
  current = id
  const item = byId[id]
  const pos = positions[id] || 0
  show('Anteprima', `<div class="screen">${art(id)}
    <div class="eyebrow">${icon('speaking')}Demo senza audio</div>
    ${action('close', 'close', 'Chiudi')}</div>
    <div class="transport"><div class="heading"><h2>${item.title}</h2>${more(id)}</div>
    <small>${item.author} · ${item.type}</small>
    <div class="seek"><span>${time(pos)}</span><input type="range" min="0" max="${item.length}" value="${pos}" aria-label="Posizione"><span>${item.duration}</span></div>
    <div class="actions">${action('restart', 'previous', 'Dall’inizio')}${action('pause', 'play', 'Riproduci')}${action('skip', 'next', 'Successivo')}</div>
    <div class="heading"><button data-nav="queue">${icon('queue')}Coda · ${queue.size}</button>${surprise}</div></div>`, null, 'player')
  $('dialog input').oninput = e => seek(Number(e.target.value))
  if (playing) togglePlay()
}
function seek(value) {
  positions[current] = value
  $('.seek span').textContent = time(value)
  $('.seek input').value = value
}
function stop() {
  clearInterval(timer)
  timer = null
}
function togglePlay() {
  const pause = timer != null
  const button = $('dialog [data-action="pause"]')
  button.title = pause ? 'Riproduci' : 'Pausa'
  button.setAttribute('aria-label', button.title)
  button.innerHTML = icon(pause ? 'play' : 'pause')
  dialog.classList.toggle('playing', !pause)
  if (pause) return stop()
  prepend(recent, current)
  timer = setInterval(() => {
    const pos = (positions[current] || 0) + 1
    if (pos >= byId[current].length) {
      seek(0)
      togglePlay()
    } else seek(pos)
  }, 1000)
}
function randomVideo() {
  const pool = results()
  const other = pool.filter(item => item.id !== current)
  if (!pool.length) return message('Nessun video con questi filtri')
  const choices = other.length ? other : pool
  player(choices[Math.floor(Math.random() * choices.length)].id)
}
function toggle(set, id) {
  if (set.has(id)) set.delete(id)
  else set.add(id)
}
function prepend(set, id) {
  const previous = [...set]
  set.clear()
  set.add(id)
  previous.forEach(key => set.add(key))
}

function changeSlide(index) {
  slide = (index + slides.length) % slides.length
  $('.hero').outerHTML = hero()
}

function act(key, id, button) {
  if (Object.hasOwn(collections, key)) {
    const [set, , label] = collections[key]
    toggle(set, id)
    message((set.has(id) ? 'Aggiunto a ' : 'Rimosso da ') + label)
    dialog.close()
    return render()
  }
  switch (key) {
    case 'menu': return menu(id, dialog.contains(button) ? null : button.getBoundingClientRect())
    case 'close': return dialog.close()
    case 'edit': return edit()
    case 'toggle':
      toggle(quick, id)
      button.setAttribute('aria-pressed', quick.has(id))
      button.lastElementChild.replaceWith(glyph(quick.has(id) ? 'watched' : 'plus'))
      $('.quick').outerHTML = rapidi()
      return
    case 'library': return show('Navigazione', dialogHeading('Esplora') +
      `<div class="options">${Object.keys(titles).map(navItem).join('')}</div>`)
    case 'about': return show('Anteprime', dialogHeading('NanniTube · Demo') +
      '<p>Scegli Cinema, Carta o Stereo nella barra in alto. Puoi provare i comandi, cercare tra i video e cambiare i Rapidi.</p><p>Il player simula la riproduzione. Tutte le modifiche spariscono quando ricarichi la pagina.</p><a href="/">Apri NanniTube</a>')
    case 'time': return show('Tempo disponibile', dialogHeading('Quanto tempo hai?') +
      '<p>Conta solo il tempo che ti resta da guardare.</p><div class="options">' +
      [5, 10, 15, 30, 0].map(n => `<button data-action="limit" data-id="${n}" aria-pressed="${n === minutes}">${icon(n === minutes ? 'watched' : 'clock')}${n ? n + ' minuti' : 'Nessun limite'}</button>`).join('') + '</div>', button.getBoundingClientRect())
    case 'limit': minutes = Number(id); break
    case 'slide': return changeSlide(Number(id))
    case 'list': case 'grid': list = key === 'list'; break
    case 'next':
      prepend(queue, id)
      message('Primo in coda')
      break
    case 'enqueue': queue.add(id); message('Aggiunto alla coda'); break
    case 'remove': queue.delete(id); message('Rimosso dalla coda'); break
    case 'summary': return show('In breve', itemHeading(id) + `<h2>In breve</h2><p>${byId[id].summary}</p>${mark(id, 'Guarda')}`)
    case 'hide': toggle(hidden, id); message(hidden.has(id) ? 'Nascosto in Per te' : 'Visibile in Per te'); break
    case 'copy':
      const link = new URL(location.href)
      link.searchParams.set('video', id)
      if (navigator.clipboard) navigator.clipboard.writeText(link.href).then(() => message('Link copiato'), () => message('Copia non disponibile'))
      else message('Copia non disponibile')
      break
    case 'random': return randomVideo()
    case 'pause': return togglePlay()
    case 'restart': return seek(0)
    case 'skip': {
      const next = [...queue].find(key => key !== current)
      if (!next) return randomVideo()
      queue.delete(next)
      return player(next)
    }
    case 'search':
      document.body.classList.toggle('searching')
      if (document.body.classList.contains('searching')) search.focus()
      else { search.value = ''; render() }
      return
  }
  dialog.close()
  render()
}

dialog.addEventListener('close', () => {
  if (dialog.open || !dialog.classList.contains('player')) return
  stop()
  render()
})
document.addEventListener('click', event => {
  if (event.target === dialog) return dialog.close()
  const button = event.target.closest('button')
  if (!button) return
  const { nav, play, action, id } = button.dataset
  if (nav) return navigate(nav)
  if (play) player(play)
  else act(action, id, button)
})
document.addEventListener('contextmenu', event => {
  const target = event.target.closest('[data-art]')
  if (!target || dialog.open) return
  event.preventDefault()
  menu(target.dataset.art, { right: event.clientX + 30, bottom: event.clientY })
})
let touch
main.addEventListener('touchstart', event => {
  touch = event.target.closest('.hero') && event.touches.length === 1 ? event.touches[0] : null
}, { passive: true })
main.addEventListener('touchend', event => {
  if (!touch || !$('.hero')) return
  const end = event.changedTouches[0]
  const dx = end.clientX - touch.clientX
  if (Math.abs(dx) > Math.max(50, Math.abs(end.clientY - touch.clientY) * 2)) changeSlide(slide - Math.sign(dx))
  touch = null
})
// Dismiss a mobile sheet from its handle without hijacking list scrolling.
let grab
dialog.addEventListener('touchstart', event => {
  const y = event.touches[0].clientY
  const onHandle = y - dialog.getBoundingClientRect().top < 44
  grab = onHandle && dialog.scrollTop === 0 && innerWidth <= 760 ? y : null
}, { passive: true })
dialog.addEventListener('touchend', event => {
  if (grab != null && event.changedTouches[0].clientY - grab > 58) dialog.close()
  grab = null
})
search.addEventListener('input', () => { minutes = 0; render(); window.scrollTo(0, 0) })
document.addEventListener('keydown', event => {
  if (dialog.open) return
  if (event.key === '/' && event.target !== search) {
    event.preventDefault()
    document.body.classList.add('searching')
    search.focus()
  }
  if (event.key === 'Escape') navigate(section)
})
window.addEventListener('hashchange', chooseDesign)
chooseDesign()
const shared = new URLSearchParams(location.search).get('video')
if (Object.hasOwn(byId, shared)) player(shared, false)
