// Keep the references needed by the reader with each story, including when
// the reader stays open across a refresh or a bookmark leaves the live feed.
export function edition({ stories, videos, channels }) {
  const sources = new Map(channels.map(({ id, name, handle, avatar }) => [id, { id, name, handle, avatar }]))
  const recordings = new Map(videos.map(({ id, title, duration, count, channelId }) =>
    [id, { id, title, duration, count, channel: sources.get(channelId) }]))
  const owners = new Map()
  const uses = new Map()
  for (const story of stories) {
    for (const part of story.parts) {
      for (const key of part.keys) owners.set(key, { part, story })
      uses.set(part.videoId, (uses.get(part.videoId) || 0) + 1)
    }
  }
  function reference(part) {
    const video = recordings.get(part.videoId)
    return { ...part, video, shared: video.count > 1 || uses.get(part.videoId) > 1 }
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
    return { ...story, id: keys.at(-1), keys, parts: story.parts.map(reference), timeline, comparisons }
  })
}

// Keep the server's ordering (developments first). Never put all the
// unclassified stories or all the stories from one channel in a drawer.
export function groupsFor(items) {
  const groups = new Map()
  for (const story of items) {
    const { section, topic } = story
    const key = topic && topic !== 'Altri temi' ? JSON.stringify([section, topic]) : story.id
    if (!groups.has(key)) groups.set(key, { key, topic, stories: [] })
    groups.get(key).stories.push(story)
  }
  return [...groups.values()]
}

export function version(story) {
  return {
    keys: story.keys, title: story.title, summary: story.summary,
    sources: [...new Set(story.parts.flatMap(p => [p.videoId, ...(p.check?.evidence || []).map(e => e.url)]))],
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
  const seen = new Set([...previous.steps, ...previous.keys])
  const latest = current.steps.findIndex(key => seen.has(key))
  const added = current.steps.slice(0, Math.max(0, latest))
  const source = current.sources.some(key => !previous.sources.includes(key))
  const earlier = current.summary !== previous.summary ? previous.summary : ''
  const compared = current.comparisons.filter(id => !previous.comparisons?.includes(id))
  if (added.length || source || earlier || compared.length || current.title !== previous.title) {
    return { added, source, earlier, compared }
  }
}
