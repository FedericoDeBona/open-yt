export const categories = ['AI News', 'Politica', 'Israele/Palestina', 'Russia/Ucraina', 'Iran', 'ONU', 'Stati Uniti',
  'Unione europea', 'Economia', 'Tecnologia', 'Scienza', 'Cultura', 'Società', 'Sport',
  'Afghanistan/Pakistan', 'Medio Oriente', 'Europa', 'Africa', 'Asia', 'Americhe', 'Oceania', 'Mondo']

// A playlist can include other publishers. Attribute the recording to
// its uploader even when the whole channel is not followed.
export function videoChannel(video, channels) {
  const match = channels.find(c => c.id === video.channelId)
  if (match) return match
  const owner = channels.find(c => c.channelId === video.channelId)
  return { id: video.channelId, name: video.channelName || owner?.channelName || 'YouTube' }
}

// Keep the references needed by the reader with each story, including when
// the reader stays open across a refresh or a bookmark leaves the live feed.
export function edition({ stories, videos, channels }) {
  const series = new Map(channels.filter(c => c.kind === 'playlist').map(c => [c.id, c.name]))
  const shorts = new Set(channels.filter(c => c.shorts).map(c => c.id))
  const recordings = new Map(videos.map(video => {
    const { id, title, duration, count, sourceIds = [] } = video
    const { id: channelId, name, handle, avatar } = videoChannel(video, channels)
    return [id, { id, title, duration, count, channel: { id: channelId, name, handle, avatar },
      short: sourceIds.some(key => shorts.has(key)),
      series: sourceIds.map(key => series.get(key)).filter(Boolean) }]
  }))
  const owners = new Map()
  const uses = new Map()
  for (const story of stories) {
    for (const part of story.parts) {
      for (const key of part.keys) owners.set(key, { part, story })
      // Quoting a feature elsewhere must not change its own cover.
      if (part.excerpt) continue
      if (!uses.has(part.videoId)) uses.set(part.videoId, { story, starts: new Set(), shared: false })
      const use = uses.get(part.videoId)
      use.starts.add(part.start)
      if (story !== use.story) use.shared = true
    }
  }
  function reference(part) {
    const video = recordings.get(part.videoId)
    // Several passages can all belong to one story. Unaccounted passages
    // (e.g. filtered topics) still rule out a whole-video thumbnail.
    const use = uses.get(part.videoId)
    return { ...part, video, shared: !!part.excerpt || use.shared || video.count > use.starts.size }
  }
  return stories.map(story => {
    const keys = story.parts.flatMap(p => p.keys)
    function resolve(step) {
      const owner = owners.get(step.key)
      return { ...step, title: owner?.story.title, part: owner && reference(owner.part) }
    }
    const timeline = (story.timeline || []).map(resolve)
    const comparisons = (story.comparisons || []).flatMap(({ kind, sides }) => {
      if (!sides.every(side => owners.has(side.key))) return []
      const id = [kind, ...sides.map(side => side.key).sort()].join('/')
      return [{ id, kind, sides: sides.map(resolve) }]
    })
    return { ...story, id: story.eventId || keys.at(-1), keys, parts: story.parts.map(reference), timeline, comparisons }
  })
}

// Filtering keeps the server's chronology and priority for developments.
export function sectionsFor(stories) {
  const available = new Set(stories.map(s => s.section))
  const ordered = categories.filter(section => section !== 'Mondo' && available.has(section))
  const extra = [...available].filter(s => s && !categories.includes(s)).sort((a, b) => a.localeCompare(b, 'it'))
  return ordered.concat(extra, available.has('Mondo') ? ['Mondo'] : [])
}

// Playlist membership, channel names and evidence URLs can all change
// without a new publisher contributing to the event.
export function contributors(story) {
  const channels = new Map()
  for (const { video } of story.parts) {
    const channel = video?.channel
    if (channel?.id) channels.set(channel.id, channel)
  }
  return channels
}

// An event can absorb several previously read headlines. Keep all known
// uploaders even when a temporary split or withdrawal hides one of them.
function knownChannels(story, read) {
  const keys = new Set([...story.keys, ...story.timeline.map(step => step.key)])
  const ids = new Set()
  let complete = true, uploads
  for (const [id, saved] of read) {
    if (id !== story.id && !saved.keys.some(key => keys.has(key))) continue
    if (Array.isArray(saved.channelIds)) {
      for (const channel of saved.channelIds) ids.add(channel)
      continue
    }
    // Older reading records mixed video IDs and verification links. Only
    // infer an uploader from a recording that can still be resolved.
    uploads ??= new Map(story.parts.map(p => [p.videoId, p.video?.channel?.id]))
    const videos = new Set(saved.keys.map(k => k.split('.')[0]))
    for (const source of saved.sources || []) {
      if (typeof source === 'string' && !source.includes('/')) videos.add(source)
    }
    for (const video of videos) {
      const channel = uploads.get(video)
      if (channel) ids.add(channel)
      else complete = false
    }
  }
  return { ids, complete }
}

// Cosmetic editing must not look like a new development, including for
// reading records saved before the editor was added.
export function draftId(title, summary) {
  let hash = 0
  for (const c of title + '\n' + summary) hash = Math.imul(hash, 31) + c.codePointAt(0) | 0
  return hash.toString(36)
}

export function version(story, read) {
  const ids = read ? knownChannels(story, read).ids : new Set()
  for (const id of contributors(story).keys()) ids.add(id)
  return {
    keys: story.keys, title: story.title, summary: story.summary, draftId: story.draftId,
    channelIds: [...ids],
    steps: story.timeline.map(step => step.key), comparisons: (story.comparisons || []).map(pair => pair.id)
  }
}

// Headings can be rewritten or stories regrouped. Use the individual
// sentences (even within one timestamp) to recognise a previous edition.
export function matching(map, story) {
  if (map.has(story.id)) return story.id
  for (const [id, saved] of map) {
    if (story.keys.some(key => saved.keys.includes(key))) return id
  }
}

export function changes(story, read) {
  const current = version(story)
  let previous = read.get(matching(read, story))
  if (!previous && story.timeline.length) {
    for (const step of story.timeline.slice(1)) {
      previous = [...read.values()].find(record => record.keys.includes(step.key))
      if (previous) break
    }
  }
  if (!previous) return
  const seen = new Set([...(previous.steps || []), ...previous.keys])
  const latest = current.steps.findIndex(key => seen.has(key))
  const added = current.steps.slice(0, Math.max(0, latest))
  const known = knownChannels(story, read)
  const newChannels = known.complete && current.channelIds.some(id => known.ids.has(id))
    ? current.channelIds.filter(id => !known.ids.has(id)) : []
  const source = newChannels.length > 0
  // Moving an existing sentence to Antefatti is not a new edition.
  const prior = story.background ? previous.summary.split(/(?<=[.!?])\s+/u)
    .filter(sentence => !story.background.includes(sentence)).join(' ') : previous.summary
  const sameDraft = (current.draftId ?? draftId(current.title, current.summary)) ===
    (previous.draftId ?? draftId(previous.title, prior))
  const earlier = !sameDraft && current.summary !== prior ? previous.summary : ''
  const compared = current.comparisons.filter(id => !previous.comparisons?.includes(id))
  if (added.length || source || earlier || compared.length || (!sameDraft && current.title !== previous.title)) {
    return { added, source, newChannels, earlier, compared }
  }
}

// Keep the edition's order within both groups. An update stays prominent
// until the reader opens that version, even if its event ID hasn't changed.
export function readingOrder(stories, read) {
  const pending = [], finished = []
  for (const item of stories) {
    const change = item.chapters ? undefined : changes(item, read)
    if (!change && matching(read, item)) finished.push(item)
    else pending.push({ item, change })
  }
  return { pending, finished }
}
