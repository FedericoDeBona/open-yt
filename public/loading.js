// Use the same grid, rail and poster classes as the loaded items. Appending
// directly to the list also fills the free columns of a partially loaded row.
export function loadingLayout({ section, listId, channelTab }) {
  if (section === 'music') return 'music'
  if (section === 'history' || listId) return 'rows'
  if (section === 'library') return 'playlists'
  if (section === 'channel') {
    if (channelTab === 'community') return 'posts'
    if (['playlists', 'podcasts', 'releases'].includes(channelTab)) return 'collections'
    return 'rows'
  }
  return 'feed'
}

function span(classes, ...children) {
  const el = document.createElement('span')
  el.className = classes
  el.append(...children)
  return el
}

const lines = () => span('placeholder-lines')
const art = () => span('poster placeholder-art')
const tile = () => span('tile placeholder-card', art(), lines())

function card(layout) {
  switch (layout) {
    case 'rows': return span('result placeholder-card', span('item-main', art(), lines()))
    case 'playlists': return span('playlist item-main placeholder-card', span('playlist-icon placeholder-art'), lines())
    case 'posts': return span('channel-post placeholder-card', span('placeholder-heading'), lines())
    case 'collections': return span('tile collection placeholder-card', art(), lines())
    case 'related': return span('result tile placeholder-card', span('item-main', art()), span('tile-meta', lines()))
    default: return tile()
  }
}

function musicGroups(more) {
  const stations = Array.from({ length: 6 }, () => span('station', span('station-open', art(), lines())))
  const mixes = span('music-stations placeholder-card', span('placeholder-heading'), span('rail station-grid', ...stations))
  if (more) return [mixes]
  const songs = Array.from({ length: 12 }, () => span('song', span('item-main', art(), lines())))
  return [span('music-row placeholder-card', span('placeholder-heading'), span('song-list', ...songs)), mixes]
}

export function loadingCards(layout, more = false) {
  const cards = layout === 'music' ? musicGroups(more) : Array.from({ length: more ? 4 : 6 }, () => card(layout))
  cards[0].setAttribute('role', 'status')
  cards[0].setAttribute('aria-label', 'Caricamento')
  return cards
}
