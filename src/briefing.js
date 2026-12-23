import { AppError, read, write } from './state.js'
import { activeMediaAccount, resolveSource, sourceUploads, validChannel } from './account.js'
import { articlePhoto, publisherUrl } from './sources.js'
import { findChannels } from './channel-finder.js'
import { publicTranscript } from './transcript.js'
import { categoryFor, changeExclusions, classifyTopics, exclusionFilter, sectionFor, topicFor } from './briefing-topics.js'
import { compareDevelopments, followUpCache } from './briefing-followups.js'
import { insightWriter } from './briefing-insights.js'
import { analyzeVideo, groupStories, notesFor } from './briefing-analysis.js'

const file = 'briefing.json'
const interval = 30 * 60_000
const week = 7 * 86400_000
const latest = (a, b) => b.published - a.published

// Keep sentences from the same timestamp together in the source drawer.
// A check follows its own claim, never the entire article or recording.
function references(notes) {
  const sources = new Map()
  for (const { key, source, video, part, text, check } of notes) {
    if (!sources.has(source)) {
      sources.set(source, { videoId: video.id, published: video.published, title: part.title, start: part.start, summary: '', keys: [] })
    }
    const row = sources.get(source)
    row.keys.push(key)
    row.summary += (row.summary ? ' ' : '') + text
    if (check) {
      row.checkKey = key
      row.check = check
      if (check.evidence?.some(e => publisherUrl(e.url))) row.photo = '/api/briefing/photo/' + key
    }
  }
  return [...sources.values()].sort(latest)
}

// A timestamp may be partly covered by a written article. Only reuse the
// fallback index if the same sentences are still outside the article.
function remainingArticles(notes) {
  return references(notes.values()).map(part => {
    const source = notes.get(part.keys[0]).part
    const signature = part.keys.join(',')
    const index = source.fallback?.signature === signature ? source.fallback.index : undefined
    const article = { title: part.title, summary: part.summary, section: 'Altre notizie', tags: [], index }
    return { article, part, source, signature }
  })
}

function edition(videos, groups, editing, exclusions, updates) {
  const owners = new Map()
  const hidden = exclusionFilter(exclusions)
  let hiddenCount = 0
  const notes = new Map(notesFor(videos).map(note => [note.key, note]))
  const stories = []
  function publish(article, parts) {
    if (hidden(article)) {
      hiddenCount++
      return
    }
    const { title, summary, tags, insights = [] } = article
    const story = { title, summary, section: categoryFor(article), topic: topicFor(article),
      tags, insights, parts, published: parts[0].published }
    stories.push(story)
    for (const key of article.keys || []) owners.set(key, { story, text: notes.get(key).text })
  }
  for (const article of groups) {
    const { section, keys } = article
    // Drop the whole article if any reference expires.
    if (!section || !keys.length || !keys.every(key => notes.has(key))) continue
    // Consume the references even when hidden, or they reappear as unedited stories.
    publish(article, references(keys.map(key => notes.get(key))))
    keys.forEach(key => notes.delete(key))
  }
  // Do not fill the front page with temporary chapter headings mid-update.
  if (!editing) {
    for (const { article, part } of remainingArticles(notes)) publish(article, [part])
  }
  updates?.apply(owners)
  stories.sort((a, b) => (b.timeline?.[0].published || 0) - (a.timeline?.[0].published || 0) || latest(a, b))
  return { stories, hiddenCount }
}

export function stories(videos, groups, editing = false) {
  return edition(videos, groups, editing, []).stories
}

export function createBriefing({ transcripts, account = activeMediaAccount, uploads = sourceUploads, resolve = resolveSource,
  analyze = analyzeVideo, group = groupStories, writer, classify, compare, load = read, persist = write, now = Date.now } = {}) {
  const state = load(file) || { channels: [], videos: [], groups: [], revision: 0 }
  if (!state.edited && state.videos.some(v => v.parts?.length)) state.regroup = true
  state.exclusions ??= ['Sport', 'Clima', 'Sponsor', 'Pubblicità']
  const updates = compare && followUpCache(now, compare)
  const needsIndex = article => !article.index?.category || article.index.section !== sectionFor(article.section)
  function pendingIndexes() {
    const notes = new Map(notesFor(state.videos).map(note => [note.key, note]))
    for (const article of state.groups) for (const key of article.keys) notes.delete(key)
    const queue = state.groups.filter(needsIndex).map(article => ({ article }))
    return queue.concat(remainingArticles(notes).filter(({ article }) => needsIndex(article)))
  }
  let backfill = (!!updates && state.groups.length > 0) ||
    (!!classify && pendingIndexes().length > 0) || (!!writer && state.groups.some(article => !article.insights))
  let running, progress, again = false
  let apify = 0

  function save() {
    state.revision++
    persist(file, state)
  }

  function view(after) {
    if (updates?.prune()) save()
    const { revision, channels, videos, groups, groupingError } = state
    const status = { revision, progress, apify }
    if (after === String(revision)) return status
    return {
      ...status, groupingError: !!groupingError,
      channels: channels.map(({ seen, ...channel }) => channel),
      videos: videos.map(({ parts, ...video }) => ({ ...video, count: parts?.length })),
      exclusions: state.exclusions,
      ...edition(videos, groups, state.regroup && !groupingError, state.exclusions, updates)
    }
  }

  function setExcluded(topic, excluded) {
    const next = changeExclusions(state.exclusions, topic, excluded)
    if (next.length === state.exclusions.length) return
    state.exclusions = next
    save()
    if (!excluded && writer && state.groups.some(article => !article.insights)) {
      backfill = true
      if (running) again = true
    }
  }

  async function add(id) {
    if (!validChannel(id)) throw new AppError(400, 'Identificativo del canale non valido.')
    if (state.channels.some(c => c.id === id)) return
    const source = await resolve(id)
    if (state.channels.some(c => c.id === id)) return
    if (state.channels.length >= 30) throw new AppError(400, 'Puoi seguire fino a 30 canali nella rassegna.')
    state.channels.push(source)
    save()
    if (running) again = true
  }

  function remove(id) {
    if (!validChannel(id)) throw new AppError(400, 'Identificativo del canale non valido.')
    state.channels = state.channels.filter(c => c.id !== id)
    state.videos = state.videos.filter(v => v.channelId !== id)
    updates?.prune(state.videos)
    const remaining = new Set(state.videos.map(v => v.id))
    state.groups = state.groups.filter(g => g.keys.every(k => remaining.has(k.split('.')[0])))
    state.regroup = true
    delete state.groupingError
    save()
    if (running) again = true
  }

  async function scan(channel, manual) {
    progress = 'Controllo ' + channel.name
    let list
    try {
      list = await uploads(channel.id)
    } catch {
      if (!state.channels.includes(channel)) return []
      channel.error = 'Canale non raggiungibile. Riprovo al prossimo controllo.'
      channel.attempt = now()
      save()
      return []
    }
    if (!state.channels.includes(channel)) return []
    delete channel.error
    const seen = new Set(channel.seen)
    const fresh = channel.seen ? list.filter(v => !seen.has(v.id) && v.published >= channel.since)
      : list.filter(v => v.published >= now() - week).slice(0, 3)
    channel.since ??= now() - week
    channel.seen = [...new Set([...list.map(v => v.id), ...seen])].slice(0, 250)
    channel.checked = channel.attempt = now()
    for (const video of fresh) {
      if (!state.videos.some(v => v.id === video.id)) state.videos.push({ ...video, channelId: channel.id })
    }
    // A retry also needs a fresh public listing. Do not send a stale ID to an external provider.
    const listed = new Set(list.map(video => video.id))
    state.videos = state.videos.filter(v => v.channelId !== channel.id || v.parts || listed.has(v.id))
    state.videos.sort(latest)
    save()
    return state.videos.filter(v => v.channelId === channel.id && listed.has(v.id) &&
      (!v.parts || v.pending) && (manual || !v.retry || v.retry <= now()))
  }

  async function indexTopics() {
    if (!classify) return
    const queue = pendingIndexes()
    const retried = new Set()
    while (queue.length && !again) {
      progress = 'Organizzo le categorie'
      const batch = queue.splice(0, 24)
      const known = [...new Set(state.groups.map(g => g.index?.topic).filter(Boolean))]
      let results
      try {
        results = await classify(batch.map(entry => entry.article), known)
      } catch {
        // Keep the previous labels and retry on the next scan.
        break
      }
      let changed = false
      for (const [i, entry] of batch.entries()) {
        const { article, source, signature } = entry
        if (source ? !state.videos.some(v => v.parts?.includes(source)) : !state.groups.includes(article)) continue
        if (results[i]) {
          const index = results[i]
          if (source) source.fallback = { signature, index }
          else article.index = index
          changed = true
        } else if (!retried.has(entry)) {
          retried.add(entry)
          queue.push(entry)
        }
      }
      if (changed) save()
    }
  }

  async function enrich(user, fresh) {
    const queue = state.groups.filter(article => !article.insights)
    if (!writer || !queue.length) return
    progress = 'Preparo gli approfondimenti'
    const writeArticle = writer(state.videos, {
      async get(id, duration) {
        // Only newly scanned public recordings can trigger a caption request.
        // For archived articles reuse local material without any new downloads.
        if (!fresh.has(id)) return transcripts?.cache?.get(id, duration)
        return publicTranscript(user, id, duration, { cache: transcripts?.cache }).catch(() => undefined)
      }
    })
    async function worker() {
      while (queue.length && !again) {
        const article = queue.shift()
        if (exclusionFilter(state.exclusions)(article)) continue
        let insights
        try {
          insights = await writeArticle(article)
        } catch {
          // The headline and sources are already readable. Retry next scan.
          continue
        }
        if (!state.groups.includes(article)) continue
        article.insights = insights
        save()
      }
    }
    await Promise.all([worker(), worker()])
  }

  async function run(manual) {
    const user = account()
    if (!user) return
    backfill = false
    apify = 0
    const fresh = new Set()
    const work = []
    for (const channel of [...state.channels]) {
      if (!state.channels.includes(channel) || (!manual && channel.attempt && now() - channel.attempt < interval)) continue
      work.push(...await scan(channel, manual))
    }
    async function processVideo(video) {
      if (!state.videos.includes(video)) return
      const channel = state.channels.find(c => c.id === video.channelId)
      const phase = label => { if (state.videos.includes(video)) progress = label + ' · ' + channel.name }
      phase('Leggo il video')
      try {
        const value = await analyze(user, video, { ...transcripts, onApify: () => { apify++ } }, phase)
        if (!state.videos.includes(video)) return
        // A retry can replace a passage without changing its array index.
        if (video.parts) state.groups = state.groups.filter(g => !g.keys.some(k => k.startsWith(video.id + '.')))
        Object.assign(video, value)
        if (value.source === 'YouTube AI') fresh.add(video.id)
        state.regroup = true
        if (value.pending) throw new AppError(503, 'Sintesi disponibile. Verifica incompleta.')
        delete video.error
        delete video.retry
        delete video.failures
      } catch (error) {
        if (!state.videos.includes(video)) return
        video.failures = (video.failures || 0) + 1
        video.retry = now() + interval * Math.min(24, 2 ** (video.failures - 1))
        video.error = error instanceof AppError ? error.message : 'Analisi non riuscita.'
      }
      save()
    }
    work.sort(latest)
    async function worker() {
      while (work.length) await processVideo(work.shift())
    }
    await Promise.all([worker(), worker()])
    // Bound the archive independently from the per-channel deduplication history.
    const active = updates?.activeSources()
    const reserved = state.videos.filter(v => v.parts && active?.videos.has(v.id)).length
    let complete = 0
    state.videos = state.videos.filter(v => !v.parts || active?.videos.has(v.id) || ++complete <= 60 - reserved)
    if (state.regroup) {
      progress = 'Preparo titoli e sezioni'
      // Removing a source replaces the groups. Changing a filter only changes the view.
      const previous = state.groups
      try {
        const groups = await group(state.videos.filter(v => v.parts?.length), previous, undefined, active?.keys)
        if (state.groups !== previous) return
        state.edited = true
        state.groups = groups
        state.regroup = false
        delete state.groupingError
      } catch {
        state.groupingError = true
      }
      save()
    }
    if (updates && !again && !state.regroup) {
      progress = 'Confronto le fonti e controllo gli sviluppi'
      const groups = state.groups
      try {
        if (await updates.update(state.videos, groups, () => groups === state.groups)) save()
      } catch {
        // Keep the last good timeline and retry the new passages next scan.
      }
    }
    await indexTopics()
    await enrich(user, fresh)
  }

  function refresh(manual = false) {
    if (updates?.prune()) save()
    if (running) return running
    const edit = state.regroup && !state.groupingError
    const recent = state.channels.every(c => c.attempt && now() - c.attempt < interval)
    if (!state.channels.length || (!manual && !backfill && !edit && recent)) return Promise.resolve()
    running = run(manual).finally(() => {
      running = progress = undefined
      if (again) {
        again = false
        return refresh()
      }
    })
    return running
  }
  return { view, add, remove, refresh, setExcluded }
}

export function briefingRoutes(app, allow, transcripts) {
  const briefing = createBriefing({ transcripts, writer: insightWriter, classify: classifyTopics, compare: compareDevelopments })
  const refresh = manual => briefing.refresh(manual).catch(() => console.error('Rassegna: aggiornamento non riuscito'))
  app.get('/api/briefing', (req, res) => res.json(briefing.view(req.query.after)))
  // Only serve photos from citations on currently visible stories.
  app.get('/api/briefing/photo/:key', async (req, res) => {
    allow('briefing-photo', req.sessionId, 40, 60000)
    const parts = briefing.view().stories.flatMap(story => story.parts)
    const part = parts.find(p => p.photo === '/api/briefing/photo/' + req.params.key)
    const article = part?.check.evidence.find(e => publisherUrl(e.url))
    const photo = article && await articlePhoto(article.url).catch(() => null)
    if (!photo) return res.status(404).end()
    res.set('Cache-Control', 'private, max-age=900').type(photo.type).send(photo.bytes)
  })
  app.get('/api/briefing/find', async (req, res) => {
    allow('briefing-find', req.sessionId, 20, 60000)
    res.json({ channels: await findChannels(req.query, req.sessionId) })
  })
  app.post('/api/briefing/exclusions', (req, res) => {
    allow('briefing-exclusions', req.sessionId, 60, 60000)
    briefing.setExcluded(req.body?.topic, req.body?.excluded)
    void refresh(false)
    res.json(briefing.view())
  })
  app.post('/api/briefing/channels', async (req, res) => {
    allow('briefing-add', req.sessionId, 20, 60000)
    await briefing.add(req.body?.id)
    void refresh(false)
    res.json(briefing.view())
  })
  app.delete('/api/briefing/channels/:id', (req, res) => {
    allow('briefing-remove', req.sessionId, 30, 60000)
    briefing.remove(req.params.id)
    void refresh(false)
    res.json(briefing.view())
  })
  app.post('/api/briefing/refresh', (req, res) => {
    allow('briefing-refresh', req.sessionId, 6, 10 * 60000)
    void refresh(true)
    res.status(202).json(briefing.view())
  })
  return () => refresh(false)
}
