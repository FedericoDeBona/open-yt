function artist(name) {
  return (name || '').toLowerCase().replace(/(?:\s*-\s*topic|vevo)$/i, '').trim()
}

// Music videos can be uploaded by a label while the audio track is on Topic.
export function musicIdentity(track) {
  const title = (track.title || '').toLowerCase().trim()
  const parts = title.split(/\s+[-–—]\s+/)
  const name = artist(parts.length > 1 ? parts.shift() : track.author)
  const song = parts.join(' - ').replace(/\s*[(\[](?:(?:official|ufficiale)\s+)?(?:music video|video|audio|lyrics?|lyric video|visualizer)(?: ufficiale)?[)\]]/g, '').trim()
  return { name, key: name + '\n' + (song || title) }
}

// The server already ranks these tracks. Preserve that order for new picks,
// then reuse older suggestions only when there are too few fresh artists.
export function musicPicks(items, played, shown, positions) {
  const recent = new Map(shown.map((id, index) => [id, index]))
  const eligible = items.filter(({ id }) =>
    !played.has(id) && !positions.local.has(id) && !positions.remote.has(id))
  const fresh = eligible.filter(item => !recent.has(item.id))
  const previous = eligible.filter(item => recent.has(item.id))
    .sort((a, b) => recent.get(b.id) - recent.get(a.id))
  // A station can supply alternate tracks by the same artist. Choose after
  // applying device history so an already played track doesn't hide a new one.
  const artists = new Set()
  const picks = []
  for (const track of [...fresh, ...previous]) {
    if (recent.has(track.id) && picks.length >= 5) break
    const name = musicIdentity(track).name
    if (name && artists.has(name)) continue
    artists.add(name)
    picks.push(track)
    if (picks.length === 13) break
  }
  return picks
}
