import { AppError, read, write } from './state.js'
import { activeMediaAccount, resolveSource, sourceUploads, validChannel } from './account.js'
import { findChannels } from './channel-finder.js'
import { publicTranscript } from './transcript.js'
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
  for (const { source, video, part, text, check } of notes) {
    if (!sources.has(source)) {
      sources.set(source, { videoId: video.id, published: video.published, title: part.title, start: part.start, summary: '' })
    }
    const row = sources.get(source)
    row.summary += (row.summary ? ' ' : '') + text
    if (check) row.check = check
  }
  return [...sources.values()].sort(latest)
}

export function stories(videos, groups, editing = false) {
  const notes = new Map(notesFor(videos).map(note => [note.key, note]))
  const stories = []
  for (const { title, summary, section, tags, keys, insights = [] } of groups) {
    // Drop the whole article if any reference expires.
    if (!section || !keys.length || !keys.every(key => notes.has(key))) continue
    const parts = references(keys.map(key => notes.get(key)))
    stories.push({ title, summary, section, tags, insights, parts, published: parts[0].published })
    keys.forEach(key => notes.delete(key))
  }
  // Do not fill the front page with temporary chapter headings mid-update.
  if (!editing) {
    for (const part of references(notes.values())) {
      stories.push({ title: part.title, summary: part.summary, section: 'Altre notizie', tags: [], insights: [], parts: [part], published: part.published })
    }
  }
  return stories.sort(latest)
}

export function createBriefing({ transcripts, account = activeMediaAccount, uploads = sourceUploads, resolve = resolveSource,
  analyze = analyzeVideo, group = groupStories, writer, load = read, persist = write, now = Date.now } = {}) {
  const state = load(file) || { channels: [], videos: [], groups: [], revision: 0 }
  if (!state.edited && state.videos.some(v => v.parts?.length)) state.regroup = true
  let backfill = !!writer && state.groups.some(article => !article.insights)
  let running, progress, again = false
  let apify = 0

  function save() {
    state.revision++
    persist(file, state)
  }

  function view(after) {
    const { revision, channels, videos, groups, groupingError } = state
    const status = { revision, progress, apify }
    if (after === String(revision)) return status
    return {
      ...status, groupingError: !!groupingError,
      channels: channels.map(({ seen, ...channel }) => channel),
      videos: videos.map(({ parts, ...video }) => ({ ...video, count: parts?.length })),
      stories: stories(videos, groups, state.regroup && !groupingError)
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
    let complete = 0
    state.videos = state.videos.filter(v => !v.parts || ++complete <= 60)
    if (state.regroup) {
      progress = 'Preparo titoli e sezioni'
      const revision = state.revision
      try {
        const groups = await group(state.videos.filter(v => v.parts?.length), state.groups)
        if (state.revision !== revision) return
        state.edited = true
        state.groups = groups
        state.regroup = false
        delete state.groupingError
      } catch {
        state.groupingError = true
      }
      save()
    }
    await enrich(user, fresh)
  }

  function refresh(manual = false) {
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
  return { view, add, remove, refresh }
}

export function briefingRoutes(app, allow, transcripts) {
  const briefing = createBriefing({ transcripts, writer: insightWriter })
  const refresh = manual => briefing.refresh(manual).catch(() => console.error('Rassegna: aggiornamento non riuscito'))
  app.get('/api/briefing', (req, res) => res.json(briefing.view(req.query.after)))
  app.get('/api/briefing/find', async (req, res) => {
    allow('briefing-find', req.sessionId, 20, 60000)
    res.json({ channels: await findChannels(req.query, req.sessionId) })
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
