import { discussion } from './discussion.js'
import { createReplayCurve } from './replay.js'
import { viewCount, publication } from './progress.js'
import { pullToClose } from './gestures.js'
import { readPage, watchEnd } from './pagination.js'
import { glyph } from './icons.js'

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

function commentRow(comment, seek, visitChannel, likeComment, thread, translate) {
  const row = element('article', 'comment')
  const body = element('div', 'comment-body')
  const byline = element('div', 'byline')
  const author = element(comment.channelId ? 'button' : 'span', 'comment-author')
  author.append(commentAvatar(comment), element('strong', '', comment.author))
  if (comment.channelId) {
    author.setAttribute('aria-label', 'Apri canale ' + comment.author)
    author.onclick = () => visitChannel({ id: comment.channelId, name: comment.author, avatar: comment.avatar })
  }
  byline.append(author, element('span', 'comment-time', comment.published))
  body.append(byline)
  if (comment.text) {
    const original = expandableText(comment.text.trim(), seek)
    body.append(original)
    translate(original, comment, text => {
      const translated = expandableText(text, seek)
      const toggle = element('button', 'text-button', 'Mostra originale')
      original.replaceWith(translated, toggle)
      toggle.onclick = () => {
        if (translated.isConnected) {
          translated.replaceWith(original)
          toggle.textContent = 'Mostra traduzione'
        } else {
          original.replaceWith(translated)
          toggle.textContent = 'Mostra originale'
        }
      }
    })
  }
  if (comment.image) {
    const image = element('img', 'comment-image')
    image.alt = comment.image.label + ' di ' + comment.author
    image.loading = 'lazy'
    if (comment.image.width && comment.image.height) {
      image.width = comment.image.width
      image.height = comment.image.height
    }
    image.onerror = () => image.replaceWith(element('span', 'comment-time', 'Allegato non disponibile.'))
    image.src = comment.image.url
    body.append(image)
  }
  if (comment.likeKey) {
    const button = element('button', 'comment-like')
    const error = element('span', 'comment-error')
    error.setAttribute('role', 'status')
    function render({ liked, likes }) {
      const count = likes && likes !== '0' ? likes + ' ' : ''
      button.replaceChildren(glyph('like'), count + 'Mi piace')
      button.setAttribute('aria-label', count + 'Mi piace al commento di ' + comment.author)
      button.setAttribute('aria-pressed', String(liked))
      button.disabled = false
    }
    render(comment)
    button.onclick = async () => {
      button.disabled = true
      error.textContent = ''
      try {
        render(await likeComment(comment.likeKey, button.getAttribute('aria-pressed') === 'true'))
      } catch (reason) {
        button.disabled = false
        error.textContent = reason.status ? reason.message : 'Mi piace non salvato. Riprova.'
      }
    }
    body.append(button, error)
    thread(body, comment.likeKey)
  } else if (comment.likes && comment.likes !== '0') {
    body.append(element('span', 'like-count', comment.likes + ' Mi piace'))
  }
  row.append(body)
  return row
}

export function createDetails(api, seek, notify, desktop, openChannel, ratingChanged, setChapters, setTitle) {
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
  let stopWatching, emptyPages = 0
  const seenComments = new Set()
  function watchMore() {
    stopWatching?.()
    const root = desktop.matches ? $('#player') : commentsSheet
    stopWatching = watchEnd(status, () => loadComments(cursor), {
      root, margin: 650, delay: emptyPages >= 2 ? 1500 : 0
    })
  }
  function placeComments() {
    commentsSheet.close()
    if (desktop.matches) commentPreview.after(comments)
    else commentsSheet.prepend(comments)
    if (stopWatching) watchMore()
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
  function visitChannel(channel) {
    closeComments()
    openChannel(channel)
  }

  const retry = $('#description-retry')
  const list = $('#comment-list')
  const count = $('#comment-count')
  const status = $('#comment-status')
  const sort = $('#comment-sort')
  const more = $('#comment-more')
  let current = null, language
  let detailsRequest, commentsRequest, cursor
  let ratingRequest

  // A tap supersedes any pending read. A write belongs to the video that
  // received the tap even when the queue advances before YouTube replies.
  const dislike = $('#video-dislike')
  async function rating(value) {
    const request = api('/videos/' + current + '/like', value ? { method: 'POST', body: { rating: value } } : {})
    ratingRequest = request
    like.disabled = dislike.disabled = !!value
    try {
      const { liked, disliked } = await request
      if (value) ratingChanged()
      if (request !== ratingRequest) return
      like.setAttribute('aria-pressed', String(liked))
      dislike.setAttribute('aria-pressed', String(!!disliked))
      like.title = liked ? 'Togli Mi piace' : 'Mi piace'
      dislike.title = disliked ? 'Togli Non mi piace' : 'Non mi piace'
      if (value) notify(value === 'none' ? 'Voto rimosso' : 'Voto salvato su YouTube')
    } catch (error) {
      if (request === ratingRequest && value) notify(error.message)
    } finally {
      if (request === ratingRequest) like.disabled = dislike.disabled = false
    }
  }
  for (const [button, value] of [[like, 'like'], [dislike, 'dislike']]) {
    button.onclick = () => rating(button.getAttribute('aria-pressed') === 'true' ? 'none' : value)
  }

  async function loadDescription() {
    detailsRequest?.abort()
    detailsRequest = new AbortController()
    const { signal } = detailsRequest
    retry.hidden = true
    loadingLines(description)
    try {
      const data = await api('/videos/' + current + '?lang=' + language, { signal })
      if (signal.aborted) return
      details = data
      setTitle(current, language, data.title)
      setReplay(data.replay)
      setChapters(data.chapters)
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

  // The phone preview and the full thread share one translation request.
  // Leave the original visible on errors and until the translation arrives.
  const visible = new WeakMap()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue
      observer.unobserve(target)
      visible.get(target)?.()
    }
  })
  let translations = new AbortController()
  function translate(target, item, show) {
    if (!item.translationKey) return
    const { signal } = translations
    visible.set(target, async () => {
      if (signal.aborted || !target.isConnected) return
      item.translation ??= api('/comment-translation', {
        method: 'POST', body: { key: item.translationKey }, signal
      }).catch(() => null)
      const result = await item.translation
      if (result?.text && !signal.aborted && target.isConnected) show(result.text)
    })
    observer.observe(target)
  }

  function renderComment(item) {
    const path = '/videos/' + current + '/comments'
    const likeComment = (key, remove) => api(path + '/like', { method: 'POST', body: { key, remove } })
    const { thread } = discussion({ api, node: element, render: renderComment, path, language })
    return commentRow(item, jump, visitChannel, likeComment, thread, translate)
  }

  async function loadComments(next) {
    stopWatching?.()
    stopWatching = null
    commentsRequest?.abort()
    commentsRequest = new AbortController()
    const { signal } = commentsRequest
    const params = new URLSearchParams({ lang: language, sort: sort.querySelector(':checked').value })
    if (!next) {
      observer.disconnect()
      translations.abort()
      translations = new AbortController()
      cursor = null
      seenComments.clear()
      emptyPages = 0
      list.replaceChildren()
      loadingLines(preview)
    }
    more.hidden = true
    loadingLines(status)
    try {
      const path = '/videos/' + current + '/comments'
      const data = await readPage(next, token => {
        if (token) params.set('cursor', token)
        else params.delete('cursor')
        return api(path + '?' + params, { signal })
      })
      if (signal.aborted) return
      const items = data.items.filter(item => {
        const key = item.id || JSON.stringify([item.author, item.text, item.image?.url])
        if (seenComments.has(key)) return false
        seenComments.add(key)
        return true
      })
      if (data.count) count.textContent = $('#preview-count').textContent = data.count
      if (!list.childElementCount) {
        const first = items[0]
        if (first) {
          const snippet = element('span', 'preview-text', first.text || first.image?.label)
          preview.replaceChildren(commentAvatar(first), snippet)
          translate(snippet, first, text => { snippet.textContent = text })
        } else preview.textContent = 'Nessun commento disponibile.'
      }
      list.append(...items.map(renderComment))
      cursor = data.next
      status.textContent = list.childElementCount || cursor ? '' : 'Nessun commento disponibile.'
      emptyPages = items.length ? 0 : emptyPages + 1
      if (cursor) watchMore()
    } catch (error) {
      if (signal.aborted) return
      if (!next) preview.textContent = 'Commenti non disponibili. Tocca per riprovare.'
      cursor = next
      status.textContent = 'Commenti non disponibili.'
      more.hidden = false
    }
  }

  retry.addEventListener('click', loadDescription)
  sort.addEventListener('change', () => loadComments())
  more.addEventListener('click', () => loadComments(cursor))
  return (id, lang) => {
    if (current === id && (!id || language === lang)) return
    language = lang
    if (current === id) {
      // Keep the draft, sort order and vote while replacing localized data.
      resize.disconnect()
      loadDescription()
      loadComments()
      return
    }
    observer.disconnect()
    translations.abort()
    current = id
    const compose = $('#comment-compose')
    compose.replaceChildren()
    if (id) {
      const { composer } = discussion({ api, node: element, render: renderComment, path: '/videos/' + id + '/comments' })
      compose.append(composer(undefined, item => {
        if (id === current) {
          seenComments.add(item.id)
          list.prepend(renderComment(item))
          status.textContent = ''
        }
      }))
    }
    setReplay(null)
    setChapters()
    detailsRequest?.abort()
    commentsRequest?.abort()
    stopWatching?.()
    stopWatching = null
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
    dislike.setAttribute('aria-pressed', 'false')
    if (!id) return
    rating()
    loadDescription()
    loadComments()
  }
}
