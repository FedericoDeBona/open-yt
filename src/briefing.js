import { AppError } from './state.js'
import { activeMediaAccount, resolveSource, sourceUploads, validChannel } from './account.js'
import { articlePhoto, publisherUrl } from './sources.js'
import { findChannels } from './channel-finder.js'
import { publicTranscript } from './transcript.js'
import { categoryFor, changeExclusions, classifyTopics, exclusionFilter, sectionFor, topicFor } from './briefing-topics.js'
import { compareDevelopments, followUpCache } from './briefing-followups.js'
import { insightWriter } from './briefing-insights.js'
import { analyzeVideo, groupStories, joinEvents, notesFor, reconcileHeadlines } from './briefing-analysis.js'
import { coverReference, findCovers } from './briefing-covers.js'
import { describeOrigins } from './briefing-origins.js'
import { due, scanChannel } from './briefing-scan.js'
import { lifetime, newsMemory } from './briefing-memory.js'

const file = 'briefing.deflate'
const retryDelay = 30 * 60_000
const latest = (a, b) => b.published - a.published

// Keep sentences from the same timestamp together in the source drawer.
// A check follows its own claim, never the entire article or recording.
function references(notes) {
  const sources = new Map()
  for (const { key, source, video, part, text, check } of notes) {
    if (!sources.has(source)) {
      sources.set(source, { videoId: video.id, published: video.published, title: part.title, start: part.start, origin: part.origin, summary: '', keys: [] })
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
    const saved = source.fallback?.signature === signature ? source.fallback : {}
    const article = { title: part.title, summary: part.summary, section: 'Altre notizie', tags: [],
      index: saved.index, cover: saved.cover, coverChecked: saved.coverChecked }
    return { article, part, source, signature }
  })
}

function edition(videos, groups, editing, exclusions, updates) {
  const owners = new Map()
  const recordings = new Map(videos.map(v => [v.id, v]))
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
    describeOrigins(parts, recordings)
    const story = { eventId: article.eventId, cover: coverReference(article.cover), title, summary, section: categoryFor(article), topic: topicFor(article),
      tags, insights, parts, published: article.published ?? parts[0].published }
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
  analyze = analyzeVideo, group = groupStories, join = joinEvents, writer, classify, compare, covers,
  load, persist, now = Date.now, random = Math.random } = {}) {
  const memory = load ? undefined : newsMemory({ now })
  if (memory) {
    load = memory.load
    persist = memory.persist
    transcripts = { ...transcripts, cache: memory.cache }
  }
  let state = load(file) || memory?.migrate(now()) || { channels: [], videos: [], groups: [], revision: 0 }
  if (!state.edited && state.videos.some(v => v.parts?.length)) state.regroup = true
  state.exclusions ??= ['Sport', 'Clima', 'Sponsor', 'Pubblicità']
  // Store the timeline with the same compressed snapshot as its evidence.
  const updates = compare && followUpCache(now, compare, {
    get: () => state.followups,
    set: (_, data) => { state.followups = data },
    delete: () => { delete state.followups }
  })
  // On restart revalidate public visibility before resuming the saved queue.
  for (const channel of state.channels) {
    if ((channel.seen && channel.checked) || state.videos.some(v => v.channelId === channel.id && (!v.parts || v.pending) && !v.retry)) {
      delete channel.attempt
    }
  }
  // Earlier snapshots may contain unreviewed merges. Rebuild only the
  // editorial layer once, keeping the video analyses and completed checks.
  const needsReview = () => memory && !state.reviewedEvents && state.groups.length
  const needsReconciliation = () => memory && state.groups.some(article => !article.reconciled)
  if (needsReconciliation()) state.regroup = true
  const needsIndex = article => !article.index?.category || article.index.section !== sectionFor(article.section)
  function articles(notes = notesFor(state.videos)) {
    const remaining = new Map(notes.map(note => [note.key, note]))
    for (const article of state.groups) for (const key of article.keys) remaining.delete(key)
    return state.groups.map(article => ({ article })).concat(remainingArticles(remaining))
  }
  let backfill = (!!updates && state.groups.length > 0) || (!!writer && state.groups.some(article => !article.insights)) ||
    ((!!covers || !!classify) && articles().some(({ article }) => (covers && !article.cover) || (classify && needsIndex(article))))
  let running, checking, progress, again = false
  const queue = new Map()
  const processing = new Set()
  let apify = 0

  function save() {
    state.revision++
    persist(file, state)
  }

  // Keep the working copy only for the duration of a job or a request.
  function wake() {
    state ??= load(file)
  }
  function idle() {
    if (memory && !running && !checking && !queue.size && state && memory.size()) state = undefined
  }

  function expire() {
    memory?.prune()
    let changed = updates?.prune()
    const active = new Set(updates?.links().flatMap(l => l.kind ? [] : [l.before, l.after]))
    const time = now()
    const cutoff = time - lifetime
    const records = new Map(state.videos.map(v => [v.id, v]))
    const keep = new Set()
    const groups = []
    for (const group of state.groups) {
      const ids = group.keys.map(k => k.split('.')[0])
      const start = group.cachedAt ?? group.published ?? Math.min(...ids.map(id => records.get(id)?.recoveredAt ?? records.get(id)?.published ?? 0))
      if (start > cutoff || group.keys.some(k => active.has(k))) {
        groups.push(group)
        ids.forEach(id => keep.add(id))
      } else if (group.eventId) {
        // Retiring a mixed-age event must not surface a repeat as a new
        // standalone story. Legacy articles are regrouped from live notes.
        for (const key of group.keys) {
          const video = records.get(key.split('.')[0])
          if (video) (video.retired ??= []).push(key)
        }
      }
    }
    if (groups.length !== state.groups.length) {
      state.groups = groups
      changed = true
    }
    state.videos = state.videos.filter(v => {
      if ((v.recoveredAt ?? v.published) > cutoff || !v.parts || v.pending || keep.has(v.id) || processing.has(v.id)) return true
      // The inclusive 48-hour boundary can still be returned by a scan
      // already in progress. Keep only the ID until its watermark passes.
      const channel = state.channels.find(c => c.id === v.channelId)
      if (channel) (channel.completed ??= {})[v.id] = v.published
      memory?.cache.delete(v.id, v.duration)
      changed = true
      return false
    })
    if (changed) save()
  }

  function view(after) {
    wake()
    if (!running) expire()
    const { revision, channels, videos, groups, groupingError } = state
    const status = { revision, progress, apify, unsaved: memory?.unsaved() }
    if (progress && queue.size) status.progress += ' · ' + queue.size + ' in coda'
    const result = after === String(revision) ? status : {
      ...status, groupingError: !!groupingError,
      channels: channels.map(({ seen, completed, ...channel }) => channel),
      videos: videos.map(({ parts, retired, ...video }) => ({ ...video, count: parts?.length })),
      exclusions: state.exclusions,
      ...edition(videos, groups, state.regroup && !groupingError, state.exclusions, updates)
    }
    idle()
    return result
  }

  function setExcluded(topic, excluded) {
    wake()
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
    wake()
    if (state.channels.some(c => c.id === id)) return
    const source = await resolve(id)
    wake()
    if (state.channels.some(c => c.id === id)) return
    state.channels.push({ ...source, since: now() - lifetime })
    save()
    if (running) again = true
  }

  function remove(id) {
    if (!validChannel(id)) throw new AppError(400, 'Identificativo del canale non valido.')
    wake()
    for (const v of state.videos) {
      if (v.channelId !== id) continue
      queue.delete(v.id)
      memory?.cache.delete(v.id, v.duration)
    }
    state.channels = state.channels.filter(c => c.id !== id)
    state.videos = state.videos.filter(v => v.channelId !== id)
    updates?.prune(state.videos)
    const remaining = new Set(state.videos.map(v => v.id))
    state.groups = state.groups.filter(g => g.keys.every(k => remaining.has(k.split('.')[0])))
    state.regroup = !!state.videos.length
    delete state.groupingError
    save()
    if (running) again = true
  }

  // Discovery runs independently from the model workers. A timer tick can
  // enqueue more uploads even while an earlier batch is still being analysed.
  function discover(manual) {
    if (checking) return
    const channels = state.channels.filter(c => manual || due(c, now()))
    if (!channels.length) return
    checking = (async () => {
      for (const channel of channels) {
        if (!state.channels.includes(channel)) continue
        progress = 'Controllo ' + channel.name
        const work = await scanChannel({ state, channel, manual, uploads, now, random, save })
        for (const v of work) if (!processing.has(v.id)) queue.set(v.id, v)
      }
    })().finally(() => { checking = undefined })
  }

  function getCover(id) {
    wake()
    const hidden = exclusionFilter(state.exclusions)
    const matches = g => g.cover && coverReference(g.cover)?.url === '/api/briefing/cover/' + id && !hidden(g)
    const group = state.groups.find(matches) || ((!state.regroup || state.groupingError)
      && articles().find(({ article }) => matches(article))?.article)
    idle()
    return group?.cover
  }

  async function illustrate() {
    if (!covers) return
    const rows = notesFor(state.videos)
    const notes = new Map(rows.map(note => [note.key, note]))
    const groups = state.groups
    const pending = []
    let changed = false
    function assign({ article, source, signature }, cover) {
      const target = source ? (source.fallback = { signature, index: article.index }) : article
      target.cover = cover
      target.coverChecked = now()
      changed = true
    }
    for (const entry of articles(rows)) {
      const { article, part } = entry
      if (part && state.regroup && !state.groupingError) continue
      const cited = (part || article).keys.map(k => notes.get(k)).find(n => n?.part.cover &&
        n.check?.evidence?.some(e => e.url === n.part.cover.page))
      if (cited) {
        if (article.cover?.image === cited.part.cover.image && article.cover.page === cited.part.cover.page) continue
        assign(entry, cited.part.cover)
      } else {
        if (article.cover && !article.cover.subject) assign(entry, undefined)
        else if (article.cover || article.coverChecked + lifetime > now()) continue
        pending.push(entry)
      }
    }
    if (pending.length) {
      progress = 'Cerco le copertine'
      try {
        const results = await covers(pending.map(entry => entry.article))
        if (state.groups !== groups) return
        for (const [i, entry] of pending.entries()) {
          if (results[i] !== undefined) assign(entry, results[i])
        }
      } catch {
        // A missing image must never prevent publication or block the queue.
      }
    }
    if (changed) save()
  }

  async function indexTopics() {
    if (!classify) return
    const queue = articles().filter(({ article }) => needsIndex(article))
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
          if (source) source.fallback = { signature, index, cover: article.cover }
          else {
            article.index = index
            if (!article.cover) delete article.coverChecked
          }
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
    const articles = state.groups.filter(article => !article.insights)
    if (!writer || !articles.length) return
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
      while (articles.length && !again && !queue.size && !checking) {
        const article = articles.shift()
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

  async function run() {
    const fresh = new Set()
    apify = 0
    do {
      again = false
      if (backfill) await illustrate()
      backfill = false
      if (checking) await checking
      if (!state.channels.length) return
      const user = account()
      if (!user) return
      if (needsReconciliation() && state.regroup && !state.groupingError) await groupEdition()
      // Publish incrementally and alternate sources even if a single channel
      // fills many pages. No work is discarded between batches.
      const batch = []
      while (queue.size && batch.length < 8) {
        const picked = new Set()
        for (const video of queue.values()) {
          if (picked.has(video.channelId)) continue
          picked.add(video.channelId)
          batch.push(video)
          queue.delete(video.id)
          if (batch.length === 8) break
        }
      }
      for (const video of batch) processing.add(video.id)
      async function worker() {
        while (batch.length) {
          const video = batch.shift()
          try { await processVideo(user, video, fresh) }
          finally { processing.delete(video.id) }
        }
      }
      await Promise.all([worker(), worker()])
      await edit(user, fresh)
      expire()
      if (again) discover(false)
    } while (checking || queue.size || again)
  }

  async function processVideo(user, video, fresh) {
    if (!state.videos.includes(video) || video.unavailable) return
    const channel = state.channels.find(c => c.id === video.channelId)
    const phase = label => { if (state.videos.includes(video)) progress = label + ' · ' + channel.name }
    phase('Leggo il video')
    try {
      const value = await analyze(user, video, { ...transcripts, onApify: () => { apify++ } }, phase)
      if (!state.videos.includes(video) || video.unavailable) return
      // A retry can replace a passage without changing its array index.
      if (video.parts?.some((p, i) => value.parts[i]?.summary !== p.summary)) {
        state.groups = state.groups.filter(g => !g.keys.some(k => k.startsWith(video.id + '.')))
        delete video.retired
      }
      // A lengthy outage or provider backlog must not expire an analysis the
      // instant it first succeeds. Keep the actual publication date for order.
      if (!video.parts && video.published <= now() - lifetime) video.recoveredAt = now()
      Object.assign(video, value)
      if (value.source === 'YouTube AI') fresh.add(video.id)
      state.regroup = true
      if (value.pending) throw new AppError(503, 'Sintesi disponibile. Verifica incompleta.')
      delete video.error
      delete video.retry
      delete video.failures
    } catch (error) {
      if (!state.videos.includes(video) || video.unavailable) return
      video.failures = (video.failures || 0) + 1
      video.retry = now() + retryDelay * Math.min(24, 2 ** (video.failures - 1))
      video.error = error instanceof AppError ? error.message : 'Analisi non riuscita.'
    }
    save()
  }

  async function groupEdition() {
    progress = 'Preparo titoli e sezioni'
    const previous = state.groups
    try {
      const videos = state.videos.filter(v => v.parts?.length)
      let groups = await group(videos, needsReview() ? [] : previous)
      if (state.groups !== previous) return
      if (group === groupStories) groups = await reconcileHeadlines(videos, groups)
      if (state.groups !== previous) return
      state.edited = true
      state.reviewedEvents = true
      state.groups = groups
      state.regroup = false
      delete state.groupingError
    } catch {
      if (state.groups !== previous) return
      state.groupingError = true
    }
    save()
  }

  async function edit(user, fresh) {
    if (state.regroup) await groupEdition()
    await indexTopics()
    await illustrate()
    if (updates && !again && !state.regroup) {
      progress = 'Confronto le fonti e controllo gli sviluppi'
      const groups = state.groups
      try {
        const changed = await updates.update(state.videos, groups, () => groups === state.groups)
        if (groups !== state.groups) return
        if (changed) save()
        const merged = await join(state.videos, groups, updates.links())
        if (groups !== state.groups) return
        if (merged !== groups) {
          state.groups = merged
          updates.regroup(merged)
          save()
          await indexTopics()
          await illustrate()
        }
      } catch {
        // Keep the last good timeline and retry the new passages next scan.
      }
    }
    if (!queue.size && !checking) await enrich(user, fresh)
  }

  function refresh(manual = false) {
    wake()
    if (!running) expire()
    if (!account() || !state.channels.length) {
      idle()
      return running || Promise.resolve()
    }
    discover(manual && !running)
    if (running) return running
    if (!checking && !queue.size && !backfill && (!state.regroup || state.groupingError)) {
      idle()
      return Promise.resolve()
    }
    running = run().finally(() => {
      running = progress = undefined
      expire()
      idle()
    })
    return running
  }
  return { view, add, remove, refresh, setExcluded, getCover }
}

export function briefingRoutes(app, allow, transcripts) {
  const briefing = createBriefing({ transcripts, writer: insightWriter, classify: classifyTopics, compare: compareDevelopments, covers: findCovers })
  const refresh = manual => briefing.refresh(manual).catch(() => console.error('Rassegna: aggiornamento non riuscito'))
  app.get('/api/briefing', (req, res) => res.json(briefing.view(req.query.after)))
  // The client supplies an opaque key, never a remote URL.
  app.get('/api/briefing/cover/:id', async (req, res) => {
    allow('briefing-cover', req.sessionId, 120, 60000)
    const cover = briefing.getCover(req.params.id)
    const photo = cover && await articlePhoto(cover.page, cover.image).catch(() => null)
    if (!photo) return res.status(404).end()
    res.set('Cache-Control', 'private, max-age=86400').type(photo.type).send(photo.bytes)
  })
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
