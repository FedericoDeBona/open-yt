import { timecode } from './news-player.js'

// Freeze the running order until the viewer returns to the edition.
export function newsBulletin({ lineup, startIndex, node, button, preview, player, played, details, close }) {
  const box = node('section', 'bulletin')
  const header = node('div', 'bulletin-header')
  header.append(button('return', 'Prima pagina', 'back', close),
    node('span', '', lineup.length + (lineup.length === 1 ? ' notizia' : ' notizie') +
      ' · ' + timecode(lineup.reduce((total, entry) => total + entry.seconds, 0))))
  const layout = node('div', 'broadcast')
  const stage = node('div', 'stage')
  const queue = node('div', 'running-order')
  queue.append(node('h3', '', 'In scaletta'))
  const buttons = lineup.map(({ part, item, seconds }, i) => {
    const row = button('programme', part.title, null, () => select(i, true))
    row.prepend(node('span', '', item.tag + ' · ' + timecode(seconds)))
    return row
  })
  queue.append(...buttons)
  layout.append(stage, queue)
  box.append(header, layout)
  function select(index, play) {
    player.close()
    const { item, part, video } = lineup[index]
    const next = index + 1
    const cover = preview(video, { ...part.clip, exact: true }, true, true, () => {
      if (next < lineup.length && box.isConnected) select(next, true)
    })
    const info = node('div', 'broadcast-info')
    info.append(node('span', '', video.author || item.tag), node('span', '', (index + 1) + ' / ' + lineup.length))
    if (part.clip.approximate) info.firstChild.append(' · Tempo indicativo')
    const actions = node('div', 'front-actions')
    const start = () => cover.querySelector('.news-open').click()
    cover.addEventListener('click', event => {
      if (event.target.closest('.news-open')) played(item)
    }, true)
    actions.append(button('watch start', index ? 'Guarda' : 'Avvia il TG', 'play', start))
    if (next < lineup.length) actions.append(button('skip', 'Successiva', 'next', () => select(next, true)))
    actions.append(button('', 'Fonti e dettagli', 'news', () => details(index)))
    stage.replaceChildren(cover, info, node('h2', '', part.title), node('p', '', part.clip.label), actions)
    buttons.forEach((row, i) => row.setAttribute('aria-pressed', String(i === index)))
    if (play) start()
  }
  select(startIndex, false)
  return box
}
