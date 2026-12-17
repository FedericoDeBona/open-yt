import { createReplayCurve } from './replay.js'
import { viewCount, publication } from './progress.js'
import { pullToClose } from './gestures.js'

const $ = selector => document.querySelector(selector)
const number = new Intl.NumberFormat('it-IT')

function element(tag, className, text) {
  const el = document.createElement(tag)
  el.className = className
  if (text) el.textContent = text
  return el
}

function loadingLines(target) {
  const lines = element('span', 'placeholder-lines')
  lines.setAttribute('role', 'status')
  lines.setAttribute('aria-label', 'Caricamento')
  target.replaceChildren(lines)
}

function webLink(label, href) {
  let url
  try { url = new URL(href) } catch { return label }
  if (!['https:', 'http:'].includes(url.protocol)) return label
  const link = element('a', '', label)
  link.href = link.title = url.href
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

// Match plain URLs before timestamps so a time in a query stays in the link.
function richText(text, seek, links) {
  const paragraph = element('p', 'video-text')
  let offset = 0
  function appendText(part) {
    const tokens = /\b(?:https?:\/\/|www\.)[^\s<>"“”]+|\b(?:\d{1,2}:)?\d{1,2}:[0-5]\d\b/gi
    let cursor = 0
    for (const match of part.matchAll(tokens)) {
      const value = match[0]
      paragraph.append(part.slice(cursor, match.index))
      cursor = match.index + value.length
      if (/^\d/.test(value)) {
        const seconds = value.split(':').reduce((total, field) => total * 60 + Number(field), 0)
        const button = element('button', 'timestamp', value)
        button.setAttribute('aria-label', 'Vai a ' + value)
        button.addEventListener('click', () => seek(seconds))
        paragraph.append(button)
      } else if (links) {
        let label = value.replace(/[.,!?;:»\]]+$/, '')
        if (label.endsWith(')') && !label.includes('(')) label = label.slice(0, -1)
        const href = /^www\./i.test(label) ? 'https://' + label : label
        paragraph.append(webLink(label, href), value.slice(label.length))
      } else paragraph.append(value)
    }
    paragraph.append(part.slice(cursor))
  }
  for (const { start, end, href } of links || []) {
    appendText(text.slice(offset, start))
    paragraph.append(webLink(text.slice(start, end), href))
    offset = end
  }
  appendText(text.slice(offset))
  return paragraph
}

function expandableText(text, seek) {
  const block = element('div', 'copy-block')
  const excerpt = text.split('\n', 3).join('\n').slice(0, 155).trimEnd()
  if (excerpt === text) {
    block.append(richText(text, seek))
    return block
  }
  const toggle = element('button', 'text-button')
  const render = expanded => {
    toggle.textContent = expanded ? 'Mostra meno' : 'Mostra altro'
    toggle.setAttribute('aria-expanded', String(expanded))
    block.replaceChildren(richText(expanded ? text : excerpt + '…', seek), toggle)
  }
  toggle.addEventListener('click', () => {
    const collapse = toggle.getAttribute('aria-expanded') === 'true'
    render(!collapse)
    if (collapse && block.getBoundingClientRect().top < 80) block.scrollIntoView({ block: 'start' })
    toggle.focus({ preventScroll: true })
  })
  render(false)
  return block
}

function commentAvatar(comment) {
  const initial = Array.from(comment.author.replace(/^@/, ''))[0] || '•'
  const avatar = element('span', 'initial', initial.toLocaleUpperCase())
  avatar.setAttribute('aria-hidden', 'true')
  if (comment.avatar) {
    const image = document.createElement('img')
    image.alt = ''
    image.loading = 'lazy'
    image.onerror = () => image.remove()
    image.src = comment.avatar
    avatar.append(image)
  }
  return avatar
}

function commentRow(comment, seek) {
  const row = element('article', 'comment')
  const body = element('div', 'comment-body')
  const byline = element('div', 'byline')
  byline.append(element('strong', '', comment.author), element('span', '', comment.published))
  body.append(byline, expandableText(comment.text.trim(), seek))
  if (comment.likes && comment.likes !== '0') body.append(element('span', 'like-count', comment.likes + ' Mi piace'))
  row.append(commentAvatar(comment), body)
  return row
}

export function createDetails(api, seek, notify, desktop) {
  const video = $('#video')
  const like = $('#video-like')
  const preview = $('#preview-body')
  const setReplay = createReplayCurve($('#seek'), $('#audio'))
  const description = $('#description')
  const toggle = $('#more-details')
  let details
  function renderStats() {
    const { views, published, likes } = details || {}
    const exact = toggle.hidden || toggle.getAttribute('aria-expanded') === 'true'
    const formatCount = value => exact && Number.isFinite(value) ? number.format(value) : viewCount(value)
    const total = formatCount(views)
    const label = total && total + (total === '1' ? ' visualizzazione' : ' visualizzazioni')
    $('#watch-stats').textContent = [label, publication(published)].filter(Boolean).join(' · ')
    $('#like-total').textContent = formatCount(likes)
  }

  function measureDescription() {
    if (!description.clientHeight) return
    const expanded = toggle.getAttribute('aria-expanded') === 'true'
    toggle.hidden = !expanded && description.scrollHeight <= description.clientHeight
    // Keep links and timestamps below the preview out of the tab order.
    const bottom = description.getBoundingClientRect().bottom
    for (const control of description.querySelectorAll('a, button')) {
      control.inert = !expanded && control.getBoundingClientRect().top >= bottom
    }
    renderStats()
  }
  const resize = new ResizeObserver(measureDescription)

  function showDescription(expanded) {
    toggle.setAttribute('aria-expanded', String(expanded))
    toggle.firstElementChild.textContent = expanded ? 'Mostra meno' : 'Mostra altro'
  }
  toggle.onclick = () => {
    const collapse = toggle.getAttribute('aria-expanded') === 'true'
    showDescription(!collapse)
    measureDescription()
    if (collapse) $('#description-panel').scrollIntoView({ block: 'nearest' })
  }

  const commentsSheet = $('#comments-sheet')
  const comments = $('#comments')
  pullToClose(commentsSheet, comments.querySelector('.dialog-heading'))
  const commentPreview = $('#comment-preview')
  function placeComments() {
    commentsSheet.close()
    if (desktop.matches) commentPreview.after(comments)
    else commentsSheet.prepend(comments)
  }
  desktop.addEventListener('change', placeComments)
  placeComments()
  // On phones leave the pinned video and its transport controls interactive.
  const docked = matchMedia('(max-width: 640px) and (orientation: portrait) and (min-height: 540px)')
  const closeComments = () => commentsSheet.close()
  docked.addEventListener('change', closeComments)
  $('#fullscreen').addEventListener('click', closeComments)
  commentPreview.onclick = () => {
    const pin = docked.matches && !video.hidden
    commentsSheet.classList.toggle('docked', pin)
    if (pin) commentsSheet.show()
    else commentsSheet.showModal()
    commentsSheet.scrollTop = 0
    if (!list.childElementCount && !more.hidden) loadComments()
  }
  function jump(seconds) {
    closeComments()
    seek(seconds)
  }

  const retry = $('#description-retry')
  const list = $('#comment-list')
  const count = $('#comment-count')
  const status = $('#comment-status')
  const sort = $('#comment-sort')
  const more = $('#comment-more')
  let current = null
  let detailsRequest, commentsRequest, cursor
  let ratingRequest

  // A tap supersedes any pending read. A write belongs to the video that
  // received the tap even when the queue advances before YouTube replies.
  async function rating(add = false) {
    const request = api('/videos/' + current + '/like', { method: add ? 'POST' : 'GET' })
    ratingRequest = request
    like.disabled = add
    try {
      const { liked } = await request
      if (request !== ratingRequest) return
      like.setAttribute('aria-pressed', String(liked))
      like.disabled = liked
      if (add && liked) notify('Mi piace salvato su YouTube')
    } catch (error) {
      if (request !== ratingRequest) return
      like.disabled = false
      if (add) notify(error.status ? error.message : 'Impossibile salvare il Mi piace.')
    }
  }
  like.addEventListener('click', () => rating(true))

  async function loadDescription() {
    detailsRequest?.abort()
    detailsRequest = new AbortController()
    const { signal } = detailsRequest
    retry.hidden = true
    loadingLines(description)
    try {
      const data = await api('/videos/' + current, { signal })
      if (signal.aborted) return
      details = data
      setReplay(data.replay)
      renderStats()
      if (!data.description?.trim()) {
        description.replaceChildren()
        return
      }
      const text = richText(data.description, seek, data.descriptionLinks || [])
      // Trim after rendering so link offsets still refer to the original text.
      text.firstChild.textContent = text.firstChild.textContent.trimStart()
      text.lastChild.textContent = text.lastChild.textContent.trimEnd()
      description.replaceChildren(text)
      resize.observe(text)
    } catch {
      if (signal.aborted) return
      description.textContent = 'Descrizione non disponibile.'
      retry.hidden = false
    }
  }

  async function loadComments(next) {
    commentsRequest?.abort()
    commentsRequest = new AbortController()
    const { signal } = commentsRequest
    const params = new URLSearchParams({ sort: sort.value })
    if (next) params.set('cursor', next)
    else {
      list.replaceChildren()
      loadingLines(preview)
    }
    more.hidden = true
    loadingLines(status)
    try {
      const data = await api('/videos/' + current + '/comments?' + params, { signal })
      if (signal.aborted) return
      if (data.count) count.textContent = $('#preview-count').textContent = data.count
      if (!next) {
        const first = data.items[0]
        if (first) preview.replaceChildren(commentAvatar(first), element('span', 'preview-text', first.text))
        else preview.textContent = 'Nessun commento disponibile.'
      }
      list.append(...data.items.map(item => commentRow(item, jump)))
      status.textContent = list.childElementCount ? '' : 'Nessun commento disponibile.'
      cursor = data.next
      more.hidden = !cursor
      more.textContent = 'Altri commenti'
    } catch (error) {
      if (signal.aborted) return
      if (!next) preview.textContent = 'Commenti non disponibili. Tocca per riprovare.'
      const expired = error.status === 410
      cursor = expired ? null : next
      status.textContent = expired ? 'Elenco scaduto.' : 'Commenti non disponibili.'
      more.textContent = expired ? 'Ricarica commenti' : 'Riprova'
      more.hidden = false
    }
  }

  retry.addEventListener('click', loadDescription)
  sort.addEventListener('change', () => loadComments())
  more.addEventListener('click', () => loadComments(cursor))
  return id => {
    if (current === id) return
    current = id
    setReplay(null)
    detailsRequest?.abort()
    commentsRequest?.abort()
    list.replaceChildren()
    resize.disconnect()
    description.replaceChildren()
    toggle.hidden = retry.hidden = true
    ratingRequest = null
    details = null
    showDescription(false)
    renderStats()
    closeComments()
    count.textContent = $('#preview-count').textContent = ''
    like.setAttribute('aria-pressed', 'false')
    if (!id) return
    rating()
    loadDescription()
    loadComments()
  }
}
