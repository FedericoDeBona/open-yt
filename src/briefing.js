import { createHash } from 'node:crypto'
import { AppError } from './state.js'
import { activeMediaAccount, confirmUpload, resolveSource, sourceUploads, validChannel, videoDetails } from './account.js'
import { pipeline } from 'node:stream/promises'
import { newsPreviews } from './briefing-previews.js'
import { articlePhoto } from './sources.js'
import { applySpellings, chapterFor, chapterSpellings, chapterVersion, newsChapters } from './briefing-chapters.js'
import { findChannels } from './channel-finder.js'
import { publicTranscript } from './transcript.js'
import { categoryFor, changeExclusions, classifyTopics, exclusionFilter, topicFor } from './briefing-topics.js'
import { compareDevelopments, followUpCache } from './briefing-followups.js'
import { featureMatches } from './briefing-feature-updates.js'
import { reviewTimelines } from './briefing-timeline.js'
import { checkDisclosures, consistencyTask } from './briefing-consistency.js'
import { needsOrganization, proofread, proofVersion } from './briefing-proofread.js'
import { draftId } from '../public/briefing-model.js'
import { insightWriter, leadOf, readingStamp } from './briefing-insights.js'
import { coherentFeature, formatVersion, isBulletin, reviewFormat } from './briefing-format.js'
import { reviewRecaps } from './briefing-recaps.js'
import { analyzeVideo, groupStories, joinEvents, nextDraft, notesFor, queueEvidence, reconcileHeadlines, reviewVersion } from './briefing-analysis.js'
import { citedPictures, coverReference, findCovers, pictureKey, selectPictures } from './briefing-covers.js'
import { describeOrigins, reviewOrigins } from './briefing-origins.js'
import { acceptScan, due, scanChannel, sourcesOf } from './briefing-scan.js'
import { playlistId, playlists, playlistUploads } from './briefing-playlists.js'
import { lifetime, newsMemory } from './briefing-memory.js'
import { awaitingChange, eventStart, pinWindows, restoreUntracked } from './briefing-freshness.js'

const file = 'briefing.deflate'
const coverVersion = 6
const retryDelay = 30 * 60_000
const latest = (a, b) => b.published - a.published

// Build the boundaries once per recording, including discarded passages
// so a preview cannot drift into an unrelated segment of a long roundup.
const boundaries = new WeakMap()
function nextPassage(video, start) {
  if (!boundaries.has(video.parts)) {
    const times = [...new Set(video.parts.map(p => p.start))].sort((a, b) => a - b)
    boundaries.set(video.parts, new Map(times.map((time, i) => [time, times[i + 1]])))
  }
  return boundaries.get(video.parts).get(start) ?? video.duration
}

// Keep sentences from the same timestamp together in the source drawer.
// A check follows its own claim, never the entire article or recording.
function references(notes) {
  const sources = new Map()
  for (const { key, source, video, part, text, check, origin, originKind } of notes) {
    if (!sources.has(source)) {
      const end = nextPassage(video, part.start)
      sources.set(source, { videoId: video.id, published: video.published, title: part.title, start: part.start,
        ...(Number.isFinite(end) && { end }), summary: '', keys: [] })
    }
    const row = sources.get(source)
    row.keys.push(key)
    if (origin) {
      row.origin = origin
      row.originKind = originKind
      row.originKeys ??= []
      row.originKeys.push(key)
    }
    row.summary += (row.summary ? ' ' : '') + text
    if (check) {
      row.checkKey = key
      row.check = check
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
      index: saved.index, cover: saved.cover, coverChecked: saved.coverChecked, coverVersion: saved.coverVersion, coverKey: saved.coverKey }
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
    const { tags, background = [] } = article
    const reading = article.reading && article.reading.stamp === readingStamp(article, notes) ? article.reading : undefined
    const title = reading?.title ?? article.title
    const summary = reading?.summary ?? leadOf(article)
    const insights = reading?.insights ?? article.insights ?? []
    describeOrigins(parts, recordings)
    const cover = article.coverVersion === coverVersion ? coverReference(article.cover) : undefined
    const story = { eventId: article.eventId, cover, title, summary, section: categoryFor(article), topic: topicFor(article),
      tags, insights, parts, published: article.published ?? parts[0].published }
    if (reading) story.draftId = draftId(article.title, leadOf(article))
    if (background.length) story.background = background.join(' ')
    if (article.chapters) {
      story.chapters = article.chapters
      if (reading?.passages) for (const part of parts) {
        const text = reading.passages[part.keys[0]]
        if (text) part.reading = text
      }
    }
    const start = article.cachedAt ?? recordings.get(parts[0].videoId)?.recoveredAt
    if (start >= story.published + lifetime) story.recoveredAt = start
    stories.push(story)
    for (const key of article.keys || []) owners.set(key, { story, text: notes.get(key).text })
  }
  for (const article of groups) {
    const { section, keys } = article
    // Drop the whole article if any reference expires.
    if (!section || !keys.length || !keys.every(key => notes.has(key))) continue
    // Consume the references even when hidden, or they reappear as unedited stories.
    if (!article.awaitingExpiryReview) publish(article, references(keys.map(key => notes.get(key))))
    keys.forEach(key => notes.delete(key))
  }
  // Do not fill the front page with temporary chapter headings mid-update.
  if (!editing) {
    for (const { article, part } of remainingArticles(notes)) publish(article, [part])
  }
  const cited = updates?.citations()
  if (cited?.size) {
    // A chapter remains readable in its own feature. Expose just the
    // reviewed sentence to the event, never the surrounding passages.
    const targets = new Map(stories.map(s => [s.eventId, s]))
    const hiddenFeatures = new Set(groups.filter(g => g.chapters && hidden(g)).map(g => g.eventId))
    const direct = new Map(notesFor(videos, cited).map(n => [n.key, n]))
    for (const [key, saved] of cited) {
      owners.delete(key)
      const story = targets.get(saved.eventId), note = direct.get(key)
      if (!story || story.chapters || !note || note.check?.verdict === 'false' || hiddenFeatures.has(saved.feature)) continue
      owners.set(key, { story, text: note.text })
    }
    updates.apply(owners)
    for (const story of stories) {
      const extra = []
      for (const step of story.timeline || []) {
        if (!cited.has(step.key)) continue
        const note = direct.get(step.key)
        // Distinct reader keys keep bookmarks and read state separate.
        step.key += '~' + story.eventId
        extra.push({ ...note, key: step.key })
      }
      if (!extra.length) continue
      const [latestStep] = story.timeline
      const newest = extra.find(n => n.key === latestStep.key)
      if (newest) {
        if (story.summary !== newest.text) story.background = [story.summary, story.background].filter(Boolean).join(' ')
        delete story.cover
        delete story.draftId
        story.title = newest.part.title
        story.summary = newest.text
        story.insights = []
      }
      const excerpts = references(extra).map(part => ({ ...part, excerpt: true }))
      story.parts = excerpts.concat(story.parts).sort(latest)
      describeOrigins(story.parts, recordings)
    }
  } else updates?.apply(owners)
  stories.sort((a, b) => (b.timeline?.[0].published || 0) - (a.timeline?.[0].published || 0) || latest(a, b))
  return { stories, hiddenCount }
}

export function stories(videos, groups, editing = false) {
  return edition(videos, groups, editing, []).stories
}

// Keep passage indices stable across retries and cached editions. Invalidate
// the whole text of a mixed article so its surviving facts can be redrafted.
function applyFormat(state, video, { discarded, feature }, now) {
  // Older booleans came from keyword filters. Only retain exclusions
  // confirmed by the current review, without changing passage IDs.
  for (const part of video.parts) delete part.aside
  if (!discarded.length && !feature) return
  const removed = new Set(discarded.map(i => video.id + '.' + i))
  for (const i of discarded) video.parts[i].aside = 'reviewed'
  const prefix = video.id + '.'
  const related = state.groups.filter(g => g.keys.some(k => k.startsWith(prefix)))
  const obsolete = new Set(related.filter(g => g.keys.some(k => removed.has(k.slice(0, k.lastIndexOf('.'))))))
  // Never pull an existing multi-source event apart to make a feature.
  if (feature && related.every(g => g.keys.every(k => k.startsWith(prefix)))) {
    const keys = notesFor([video]).map(n => n.key)
    const first = related.find(g => keys.includes(g.eventId))
    const chapters = feature.chapters.map(({ title, ids }) => ({
      title, keys: ids.map(id => video.id + '.' + id + '.0')
    }))
    // Keep the original editorial window. Only previously unpublished
    // material delayed by an outage can start its first window now.
    const start = video.recoveredAt ?? video.published
    const cachedAt = related.length ? Math.min(...related.map(g => g.cachedAt ?? start)) :
      (start <= now - lifetime ? now : start)
    state.groups.push({ ...feature, chapters, keys, insights: [], eventId: first?.eventId || keys.at(-1),
      published: video.published, cachedAt, reconciled: reviewVersion })
    for (const group of related) obsolete.add(group)
  }
  state.groups = state.groups.filter(g => !obsolete.has(g))
  delete state.drafts
  delete state.checkedPairs
  delete state.checkedChanges
  state.regroup = true
}

export function createBriefing({ transcripts, account = activeMediaAccount, uploads = sourceUploads, resolve = resolveSource,
  consistency, disclosures, spelling = chapterSpellings, confirm = confirmUpload, catalog = playlists, episodes = playlistUploads,
  analyze = analyzeVideo, group = groupStories, join = joinEvents, writer, classify, compare, covers, format, recaps,
  polish = writer === insightWriter ? proofread : undefined,
  coherence = format === reviewFormat ? coherentFeature : undefined,
  bulletin = format === reviewFormat ? isBulletin : undefined,
  timelineReview = compare === compareDevelopments ? reviewTimelines : undefined,
  matchFeatures = compare === compareDevelopments ? featureMatches : undefined,
  draft = group === groupStories ? nextDraft : undefined, reconcile = reconcileHeadlines,
  load, persist, now = Date.now, random = Math.random } = {}) {
  const memory = load ? undefined : newsMemory({ now })
  if (memory) {
    load = memory.load
    persist = memory.persist
    transcripts = { ...transcripts, cache: memory.cache }
  }
  let state = load(file) || memory?.migrate(now()) || { channels: [], videos: [], groups: [], revision: 0 }
  if (!state.edited && state.videos.some(v => v.parts?.length)) state.regroup = true
  state.exclusions ??= []
  // Store the timeline with the same compressed snapshot as its evidence.
  // Earlier comparisons could join episodes by theme alone. Retain the
  // underlying notes for a fresh review under the event-scoped criteria.
  if (compare === compareDevelopments && state.followups && !state.followups.eventScoped) {
    state.followups.links = []
    for (const note of state.followups.notes) note.review = true
    state.followups.eventScoped = true
  }
  const migrateComparisons = compare === compareDevelopments && state.followups && !state.followups.comparisonProofs
  if (migrateComparisons) {
    const { notes, links } = state.followups
    const affected = new Set(links.filter(l => l.kind).flatMap(l => [l.before, l.after]))
    for (const note of notes) if (affected.has(note.key)) note.review = true
    state.followups.links = links.filter(l => !l.kind)
    state.followups.comparisonProofs = true
  }
  const migrateTimelines = timelineReview && state.followups && !state.followups.timelineReviewed
  if (migrateTimelines) {
    for (const link of state.followups.links) if (!link.kind) link.pending = true
    state.followups.timelineReviewed = true
  }
  const updates = compare && followUpCache(now, compare, {
    get: () => state.followups,
    set: (_, data) => { state.followups = { ...data, comparisonProofs: compare === compareDevelopments, eventScoped: compare === compareDevelopments, timelineReviewed: !!timelineReview } },
    delete: () => { delete state.followups }
  }, timelineReview, matchFeatures)
  let migrated = pinWindows(state.videos, state.groups)
  const needsFormat = v => draft && format && v.parts?.length && v.formatReviewed !== formatVersion && !v.retired?.length && !v.unavailable
  const needsRecaps = v => draft && recaps && v.parts?.length && !v.recaps && !v.retired?.length && !v.unavailable
  for (const video of state.videos) {
    video.channelName ??= state.channels.find(c => c.id === video.channelId)?.name
    // A standalone name from the old extractor has no sentence evidence.
    // Hide it immediately, then recheck just those passages against captions.
    if (memory) for (const part of video.parts || []) {
      if (!part.origin) continue
      part.unreviewedOrigin = { name: part.origin }
      delete part.origin
      migrated = true
    }
    if (draft && restoreUntracked(video, now())) {
      state.regroup = true
      migrated = true
    }
    if (memory && analyze === analyzeVideo && queueEvidence(video)) {
      // Reuse the restart queue and its public visibility check without
      // changing the scheduled channel scan or the article's expiry.
      video.retry = now()
      video.rateLimited = true
      delete video.failures
      migrated = true
    }
    const legacy = video.parts?.some(p => p.aside === true)
    if (legacy) delete video.formatReviewed
    if (!needsFormat(video)) continue
    // Revisit fragments, leaving intact articles and multi-source events alone.
    const belongs = key => key.startsWith(video.id + '.')
    const articles = state.groups.filter(a => a.keys.some(belongs))
    const used = new Set(articles.flatMap(a => a.keys))
    // The previous migration skipped intact but flat analyses. Offer a
    // chapter outline only for those, leaving existing digests untouched.
    if (video.formatReviewed === 2) {
      if (articles.length === 1 && !articles[0].chapters && articles[0].keys.every(belongs) &&
          video.parts.filter(p => !p.aside).length > 1) state.regroup = true
      else {
        video.formatReviewed = formatVersion
        migrated = true
      }
      continue
    }
    if (!legacy && notesFor([video]).every(n => used.has(n.key)) &&
        (articles.length === 1 || articles.some(a => !a.keys.every(belongs)))) {
      video.formatReviewed = formatVersion
      migrated = true
    } else state.regroup = true
  }
  // On restart revalidate public visibility before resuming the saved queue.
  for (const channel of state.channels) {
    // Existing empty channels may have never had an upload in the rolling
    // window. Migrate once without restarting active channels' schedules.
    if (!channel.initialScanDone && channel.checked) {
      if (state.videos.some(v => sourcesOf(v).includes(channel.id)) || Object.keys(channel.completed || {}).length) {
        channel.initialScanDone = true
        migrated = true
      } else if (!channel.error) delete channel.attempt
    }
    if ((channel.seen && channel.checked) || state.videos.some(v => sourcesOf(v).includes(channel.id) && (!v.parts || v.pending) && !v.retry)) {
      delete channel.attempt
    }
  }
  // Earlier snapshots may contain unreviewed merges. Rebuild only the
  // editorial layer once, keeping the video analyses and completed checks.
  const needsReview = () => memory && !state.reviewedEvents && state.groups.length
  const needsReconciliation = () => memory && state.groups.some(article => article.reconciled !== reviewVersion)
  const needsBulletin = g => bulletin && g.chapters && !g.formatChecked && g.coherent !== false
  if (needsReconciliation() || state.videos.some(needsRecaps) || state.groups.some(needsBulletin) ||
      (coherence && state.groups.some(g => g.chapters && !g.coherent))) state.regroup = true
  // Resume from the last published events, including editions left with
  // unassigned chapters by the earlier all-or-nothing grouping job.
  function pendingNotes() {
    const taken = new Set(state.groups.flatMap(g => g.keys))
    return notesFor(state.videos).filter(n => !taken.has(n.key))
  }
  if (draft && (state.drafts?.length || (memory && pendingNotes().length))) state.regroup = true
  const editing = () => !!state.regroup
  const ready = () => state.regroup && (!state.groupRetry || state.groupRetry <= now())
  const needsIndex = article => !article.index?.category || article.index.section !== article.section ||
    (classify === classifyTopics && article.index.version !== 1)
  function articles(notes = notesFor(state.videos)) {
    const remaining = new Map(notes.map(note => [note.key, note]))
    for (const article of state.groups) for (const key of article.keys) remaining.delete(key)
    return state.groups.map(article => ({ article })).concat(editing() ? [] : remainingArticles(remaining))
  }
  let backfill = (!!updates && state.groups.length > 0) || (!!writer && state.groups.some(article => !article.reading)) ||
    ((!!covers || !!classify) && articles().some(({ article }) => (covers && (!article.cover || article.coverVersion !== coverVersion)) || (classify && needsIndex(article))))
  let running, checking, progress, again = false
  const queue = new Map()
  const processing = new Set()
  let apify = 0

  function save() {
    state.revision++
    persist(file, state)
  }

  if (migrateTimelines || migrateComparisons || migrated) save()
  for (const v of state.videos) {
    // Older checkpoints saved the message but no code for a busy model.
    if (!v.parts && v.retry && v.error === 'Il modello NVIDIA è occupato. Riprova tra poco.') v.rateLimited = true
    if (v.rateLimited && !v.unavailable) queue.set(v.id, v)
  }

  // Keep the working copy only for the duration of a job or a request.
  function wake() {
    state ??= load(file)
  }
  function idle() {
    if (memory && !running && !checking && !queue.size && state && memory.size()) state = undefined
  }

  function expire(visibilityOnly = false) {
    if (!visibilityOnly) memory?.prune()
    let changed = !visibilityOnly && updates?.prune()
    const time = now()
    const active = updates?.renewedKeys(state.videos, time)
    const cutoff = time - lifetime
    const records = new Map(state.videos.map(v => [v.id, v]))
    const keep = new Set()
    const groups = []
    for (const group of state.groups) {
      const ids = group.keys.map(k => k.split('.')[0])
      const live = eventStart(group, records) > cutoff || group.keys.some(k => active?.has(k))
      // A stalled comparison is private work. Hide the expired article,
      // but retain its context until the recent report has been reviewed.
      const comparing = updates && (state.compareRetry || group.needsComparison || group.pendingFeatureKeys)
      const waiting = !live && (visibilityOnly || (comparing && awaitingChange(group, records, time)))
      if (live || waiting) {
        if (!!waiting !== !!group.awaitingExpiryReview) {
          if (waiting) group.awaitingExpiryReview = true
          else delete group.awaitingExpiryReview
          changed = true
        }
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
    // A long-running request may still hold references to this edition.
    // Change visibility immediately, defer destructive cleanup to the worker.
    if (visibilityOnly) {
      if (changed) save()
      return
    }
    if (groups.length !== state.groups.length) {
      state.groups = groups
      changed = true
    }
    // The feature itself expires on schedule. Keep the referenced source
    // available only while its independently renewed event is active.
    const events = new Set(groups.map(g => g.eventId))
    if (updates) for (const n of updates.citations(true).values()) {
      if (events.has(n.eventId)) keep.add(n.videoId)
    }
    // Already analysed material waiting for the editor must survive long
    // provider outages just like videos awaiting transcription.
    if (draft && state.regroup) for (const n of pendingNotes()) keep.add(n.video.id)
    state.videos = state.videos.filter(v => {
      if ((v.recoveredAt ?? v.published) > cutoff || !v.parts || v.pending || keep.has(v.id) || processing.has(v.id)) return true
      // The inclusive 48-hour boundary can still be returned by a scan
      // already in progress. Keep only the ID until its watermark passes.
      for (const source of state.channels) {
        if (sourcesOf(v).includes(source.id)) (source.completed ??= {})[v.id] = v.published
      }
      memory?.cache.delete(v.id, v.duration)
      changed = true
      return false
    })
    if (changed) save()
  }

  function view(after) {
    wake()
    expire(!!running)
    const { revision, channels, videos, groups, groupingError } = state
    const status = { revision, progress, apify, unsaved: memory?.unsaved() }
    if (progress && queue.size) status.progress += ' · ' + queue.size + ' in coda'
    const result = after === String(revision) ? status : {
      ...status, groupingError: !!groupingError, groupRetry: state.groupRetry,
      editing: editing(),
      channels: channels.map(({ seen, completed, initialScanDone, ...channel }) => channel),
      videos: videos.map(({ parts, retired, windows, extraction, chapterReviewed, chapterRetry, formatReviewed, formatDraft, featureDraft, recaps, ...video }) => ({ ...video, count: parts?.filter(p => !p.aside).length })),
      exclusions: state.exclusions,
      ...edition(videos, groups, editing(), state.exclusions, updates)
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
    if (!excluded && writer) {
      backfill = true
      if (running) again = true
    }
  }

  async function add(id, kind = 'channel') {
    const series = kind === 'playlist'
    if (series ? !playlistId(id) : !validChannel(id)) throw new AppError(400, 'Identificativo della fonte non valido.')
    wake()
    if (state.channels.some(c => c.id === id)) return
    const source = series ? (await catalog({ ids: [id] }))[0] : await resolve(id)
    if (!source || source.id !== id) throw new AppError(404, 'Fonte pubblica non trovata.')
    wake()
    if (state.channels.some(c => c.id === id)) return
    state.channels.push({ ...source, since: now() - lifetime })
    save()
    if (running) again = true
  }

  function detach(id, videos) {
    let removed = false
    state.videos = state.videos.filter(v => {
      if ((videos && !videos.has(v.id)) || !sourcesOf(v).includes(id)) return true
      v.sourceIds = sourcesOf(v).filter(key => key !== id)
      if (v.sourceIds.length) return true
      removed = true
      queue.delete(v.id)
      memory?.cache.delete(v.id, v.duration)
      return false
    })
    if (!removed) return
    updates?.prune(state.videos)
    const remaining = new Set(state.videos.map(v => v.id))
    state.groups = state.groups.filter(g => g.keys.every(k => remaining.has(k.split('.')[0])))
    state.regroup = !!state.videos.length
    delete state.groupingError
    delete state.drafts
    delete state.checkedPairs
    delete state.checkedChanges
    delete state.groupRetry
    if (running) again = true
  }

  function remove(id) {
    if (!validChannel(id) && !playlistId(id)) throw new AppError(400, 'Identificativo della fonte non valido.')
    wake()
    state.channels = state.channels.filter(c => c.id !== id)
    detach(id)
    save()
  }

  // Resolve and read every new series before narrowing a whole channel.
  // Never drop existing coverage on a failed page or stale selection.
  async function selectSeries(channelId, ids) {
    if (!validChannel(channelId) || !Array.isArray(ids) || !ids.length || !ids.every(playlistId)) {
      throw new AppError(400, 'Scegli gli Shorts, una playlist o un podcast.')
    }
    const selected = new Set(ids)
    const owned = c => c.id === channelId || c.channelId === channelId
    wake()
    const before = state.channels.filter(owned).map(c => c.id)
    const sources = await catalog({ ids: [...selected] })
    if (sources.length !== selected.size || sources.some(c => c.channelId !== channelId || !selected.has(c.id))) {
      throw new AppError(400, 'Verifica che tutte le serie siano pubbliche e appartengano al canale.')
    }
    const additions = []
    for (const channel of sources) {
      if (before.includes(channel.id)) continue
      const start = now(), since = start - lifetime
      const list = await episodes(channel.id, since, new Set(), true)
      additions.push({ channel, list, start, since })
    }
    wake()
    const current = state.channels.filter(owned)
    if (current.length !== before.length || current.some(c => !before.includes(c.id))) {
      throw new AppError(409, 'Le fonti sono cambiate. Riapri la selezione.')
    }
    for (const entry of additions) {
      state.channels.push(entry.channel)
      const work = acceptScan({ state, ...entry, now, random, initial: true })
      for (const v of work) if (!processing.has(v.id)) queue.set(v.id, v)
    }
    for (const c of current) if (!selected.has(c.id)) detach(c.id)
    state.channels = state.channels.filter(c => !owned(c) || selected.has(c.id))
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
        progress = 'Controllo ' + (channel.shorts ? 'gli Shorts di ' + channel.channelName : channel.name)
        const work = await scanChannel({ state, channel, manual, now, random, save, detach,
          uploads: channel.kind === 'playlist' ? episodes : uploads })
        for (const v of work) if (!processing.has(v.id)) queue.set(v.id, v)
      }
    })().finally(() => { checking = undefined })
  }

  function getCover(id) {
    wake()
    const hidden = exclusionFilter(state.exclusions)
    const matches = g => !g.awaitingExpiryReview && g.coverVersion === coverVersion && g.cover && coverReference(g.cover)?.url === '/api/briefing/cover/' + id && !hidden(g)
    const group = state.groups.find(matches) || (!editing()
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
    const used = new Set()
    const taken = new Set()
    let changed = false
    function assign({ article, source, signature, coverKey }, cover) {
      const target = source ? (source.fallback = { signature, index: article.index }) : article
      target.cover = cover
      target.coverChecked = now()
      target.coverVersion = coverVersion
      target.coverKey = coverKey
      changed = true
    }
    for (const entry of articles(rows)) {
      const { article, part } = entry
      if (part && editing()) continue
      const citations = citedPictures((part || article).keys.map(k => notes.get(k)).filter(Boolean))
      const coverKey = createHash('sha256').update(JSON.stringify([article.title, article.summary, citations])).digest('hex')
      if (article.coverVersion === coverVersion && article.coverKey === coverKey) {
        if (article.cover && !taken.has(pictureKey(article.cover.image))) {
          used.add(article.cover.image)
          taken.add(pictureKey(article.cover.image))
          continue
        }
        if (!article.cover && article.coverChecked + lifetime > now()) continue
      }
      pending.push({ ...entry, citations, coverKey })
    }
    if (pending.length) {
      progress = 'Cerco le copertine'
      try {
        const proposals = pending.map(({ article, citations }) => ({ ...article, citations }))
        const results = await covers(proposals, undefined, used, undefined, selectPictures)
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
    if (!classify || state.indexRetry > now()) return
    if (state.indexRetry) {
      delete state.indexRetry
      save()
    }
    const queue = articles().filter(({ article }) => needsIndex(article))
    const retried = new Set()
    let batchSize = 24
    while (queue.length && !again) {
      progress = 'Organizzo le categorie'
      const batch = queue.splice(0, batchSize)
      const known = [...new Set(state.groups.map(g => g.index?.topic).filter(Boolean))]
      let results
      try {
        results = await classify(batch.map(entry => entry.article), known)
      } catch (error) {
        // Smaller requests can recover truncated output without dropping
        // articles. An outage must leave the last good edition readable.
        if (error.code === 'model_error' && batch.length > 1) {
          batchSize = Math.ceil(batch.length / 2)
          queue.unshift(...batch)
          continue
        }
        state.indexRetry = now() + 60_000
        if (error.status === 429) state.modelRetry = state.indexRetry
        save()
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
            delete article.coverVersion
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
    if (!writer || state.readingRetry > now()) return
    const notes = new Map(notesFor(state.videos).map(n => [n.key, n]))
    const hidden = exclusionFilter(state.exclusions)
    const articles = state.groups.filter(g => !g.awaitingExpiryReview && !hidden(g) &&
      g.reading?.stamp !== readingStamp(g, notes))
    if (state.readingRetry) {
      delete state.readingRetry
      save()
    }
    const pending = () => state.groups.filter(g => !g.awaitingExpiryReview && !hidden(g) && g.reading &&
      (g.reading.proofread !== proofVersion || needsOrganization(g)) && g.reading.stamp === readingStamp(g, notes))
    if (!articles.length && (!polish || !pending().length)) return
    const articlesWithLegacyCopy = new Set(articles.filter(g => !g.reading && g.insights)
      .flatMap(g => g.keys.map(k => notes.get(k)?.video.id)))
    progress = 'Preparo gli approfondimenti'
    const writeArticle = writer(state.videos, {
      async get(id, duration) {
        const cached = await transcripts?.cache?.get(id, duration)
        if (cached) return cached
        // Previously accepted questions do not retain their source quotes.
        // Recheck the public captions once, without paid fallback providers.
        const video = state.videos.find(v => v.id === id)
        if (!video || video.unavailable) return
        if (!fresh.has(id)) {
          if (!articlesWithLegacyCopy.has(id) || !await confirm(video.channelId, id).catch(() => false)) return
          if (!state.videos.includes(video)) return
        }
        return publicTranscript(user, id, duration, { cache: transcripts?.cache }).catch(() => undefined)
      }
    })
    function retry(error) {
      state.readingRetry = now() + 60_000
      if (error.status === 429 || error.code === 'model_busy') state.modelRetry = state.readingRetry
      save()
    }
    async function worker() {
      while (articles.length && !again && !queue.size && !checking && !(state.modelRetry > now())) {
        const article = articles.shift()
        if (!state.groups.includes(article) || exclusionFilter(state.exclusions)(article)) continue
        const stamp = readingStamp(article, notes)
        let result
        try {
          result = await writeArticle(article)
        } catch (error) {
          retry(error)
          continue
        }
        if (!state.groups.includes(article) || stamp !== readingStamp(article, notes)) continue
        article.reading = { stamp, ...(Array.isArray(result) ? { insights: result } : result) }
        delete article.insights
        save()
      }
    }
    await Promise.all([worker(), worker()])
    if (!polish || again || checking || queue.size || state.modelRetry > now()) return
    const groups = state.groups
    progress = 'Rileggo le notizie'
    try {
      for await (const apply of polish(pending(), notes)) {
        if (groups !== state.groups) return
        apply()
        save()
        if (again || checking || queue.size) return
      }
    } catch (error) {
      retry(error)
    }
  }

  // Backfill only existing notes. A correction is not a new publication
  // or development and must not extend an event's lifetime.
  const needsChapters = v => transcripts?.details && v.parts?.length && !v.pending && !v.unavailable &&
    v.chapterReviewed !== chapterVersion && !(v.chapterRetry > now()) && !v.retired?.length

  const needsOrigins = v => !v.pending && !v.unavailable && !(v.originRetry > now()) &&
    v.parts?.some(p => p.unreviewedOrigin)

  async function restoreOrigins(user) {
    for (const video of state.videos.filter(needsOrigins)) {
      if (again || checking || queue.size) return
      progress = 'Controllo le attribuzioni delle fonti'
      try {
        const visible = await confirm(video.channelId, video.id)
        if (!state.videos.includes(video) || !needsOrigins(video)) continue
        if (!visible) {
          video.unavailable = true
          save()
          continue
        }
        const track = await publicTranscript(user, video.id, video.duration, {
          cache: transcripts?.cache, published: new Date(video.published).toISOString()
        })
        if (!state.videos.includes(video) || !needsOrigins(video)) continue
        const batch = video.parts.filter(p => p.unreviewedOrigin)
        const candidates = batch.map(part => ({ part: { ...part }, ...part.unreviewedOrigin }))
        await reviewOrigins(candidates, track.cues.map(c => [c.start, c.text]), false)
        if (!state.videos.includes(video)) continue
        for (const [i, part] of batch.entries()) {
          part.attribution = candidates[i].part.attribution
          delete part.unreviewedOrigin
        }
        delete video.originRetry
      } catch (error) {
        if (!state.videos.includes(video)) continue
        video.originRetry = now() + retryDelay
        if (error.status === 429 || error.code === 'model_busy') {
          video.originRetry = state.modelRetry = now() + 60_000
          save()
          return
        }
      }
      save()
    }
  }

  async function restoreChapters() {
    for (const video of state.videos.filter(needsChapters)) {
      if (again || checking || queue.size) return
      progress = 'Controllo i capitoli YouTube'
      try {
        const visible = await confirm(video.channelId, video.id)
        if (!state.videos.includes(video) || !needsChapters(video)) continue
        if (!visible) {
          video.unavailable = true
          save()
          continue
        }
        const details = await transcripts.details(video.id)
        const chapters = newsChapters(details, video.duration)
        if (!state.videos.includes(video) || !needsChapters(video)) continue
        const changes = chapters.length ? await spelling(video, chapters, details) : []
        if (!state.videos.includes(video) || !needsChapters(video)) continue
        applySpellings(video, state.groups, changes)
        for (const part of video.parts) part.chapter = chapterFor(chapters, part)
        if (changes.length && queueEvidence(video)) {
          video.retry = now()
          video.rateLimited = true
          queue.set(video.id, video)
        }
        video.chapterReviewed = chapterVersion
        delete video.chapterRetry
      } catch (error) {
        if (!state.videos.includes(video)) continue
        video.chapterRetry = now() + retryDelay
        if (error.status === 429 || error.code === 'model_busy') {
          video.chapterRetry = state.modelRetry = now() + 60_000
          save()
          return
        }
      }
      save()
    }
  }

  async function run() {
    const fresh = new Set()
    apify = 0
    do {
      again = false
      if (updates?.awaitingReview() && !(state.modelRetry > now()) && !(state.compareRetry > now())) {
        const groups = state.groups
        progress = 'Ricontrollo le cronologie'
        try {
          await updates.review(groups, () => groups === state.groups, save)
        } catch (error) {
          retryComparison(error)
        }
      }
      if (backfill) await illustrate()
      backfill = false
      if (checking) await checking
      if (!state.channels.length || state.modelRetry > now()) return
      const user = account()
      if (!user) return
      if (ready() && (draft || needsReconciliation())) {
        await groupEdition()
        await illustrate()
      }
      if (state.modelRetry > now()) return
      if (!queue.size) await restoreChapters()
      if (!queue.size && !(state.modelRetry > now())) await restoreOrigins(user)
      if (state.modelRetry > now()) return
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
          if (state.modelRetry > now()) {
            processing.delete(video.id)
            if (state.videos.includes(video)) queue.set(video.id, video)
            continue
          }
          try { await processVideo(user, video, fresh) }
          finally { processing.delete(video.id) }
        }
      }
      // Alternate completed batches with new uploads even during a backlog.
      // Keep only one model request for editing in flight at a time.
      await Promise.all([worker(), worker()])
      await edit(user, fresh)
      expire()
      if (again) discover(false)
    } while (checking || queue.size || again || (draft && ready()))
  }

  async function processVideo(user, video, fresh) {
    if (!state.videos.includes(video) || video.unavailable) return
    const channel = state.channels.find(c => sourcesOf(video).includes(c.id))
    const phase = label => { if (state.videos.includes(video)) progress = label + ' · ' + channel.name }
    phase('Leggo il video')
    try {
      if (video.rateLimited) {
        const visible = await confirm(video.channelId, video.id)
        if (!state.videos.includes(video)) return
        if (!visible || video.unavailable) {
          video.unavailable = true
          save()
          return
        }
      }
      // A refutation can prevent a feature from being published. If it is
      // withdrawn, let the editor reassess fragmented articles after review.
      const disputed = video.parts?.flatMap((p, i) =>
        p.retryCheck?.pendingReview?.some(r => r.verdict === 'false') ? [i] : []) || []
      const value = await analyze(user, video, {
        ...transcripts, onApify: () => { apify++ },
        saveChecks(parts) {
          if (!state.videos.includes(video) || video.unavailable) return
          // Evidence updates keep their sentence IDs. Publish the warning
          // immediately while the editor prepares any necessary correction.
          video.parts = structuredClone(parts)
          save()
        },
        saveExtraction(partial) {
          if (!state.videos.includes(video) || video.unavailable) return
          video.extraction = partial
          save()
        }
      }, phase)
      if (!state.videos.includes(video) || video.unavailable) return
      delete video.extraction
      // A retry can replace a passage without changing its array index.
      const changed = !video.parts || value.parts.length !== video.parts.length ||
          video.parts.some((p, i) => value.parts[i].summary !== p.summary)
      if (video.parts && changed) {
        state.groups = state.groups.filter(g => !g.keys.some(k => k.startsWith(video.id + '.')))
        delete state.drafts
        delete state.checkedPairs
        delete video.retired
        delete video.recaps
        delete video.formatReviewed
        delete video.formatDraft
        delete video.featureDraft
      } else if (video.parts) {
        for (const [i, p] of video.parts.entries()) if (p.aside) value.parts[i].aside = p.aside
        if (disputed.some(i => !value.parts[i].retryCheck && value.parts[i].check?.verdict === 'unknown')) {
          const belongs = key => key.startsWith(video.id + '.')
          const articles = state.groups.filter(g => g.keys.some(belongs))
          if (articles.length > 1 && articles.every(g => g.keys.every(belongs))) {
            delete video.formatReviewed
            delete video.formatDraft
            state.regroup = true
          }
        }
      }
      // A lengthy outage or provider backlog must not expire an analysis the
      // instant it first succeeds. Keep the actual publication date for order.
      if (!video.parts && video.published <= now() - lifetime) video.recoveredAt = now()
      delete video.rateLimited
      Object.assign(video, value)
      if (value.source === 'YouTube AI') fresh.add(video.id)
      if (changed) state.regroup = true
      if (value.rateLimited) throw new AppError(429, 'Verifica in attesa di NVIDIA.')
      if (value.pending) throw new AppError(503, 'Sintesi disponibile. Verifica incompleta.')
      delete video.error
      delete video.retry
      delete video.failures
    } catch (error) {
      if (!state.videos.includes(video) || video.unavailable) return
      if (error.status === 429 || error.code === 'model_busy' || error.code === 'model_error') {
        // A temporary model outage is independent of the upload schedule.
        // On the next attempt only the affected video needs revalidation.
        video.rateLimited = true
        video.retry = state.modelRetry = now() + 60_000
        queue.set(video.id, video)
      } else {
        delete video.rateLimited
        video.failures = (video.failures || 0) + 1
        video.retry = now() + retryDelay * Math.min(24, 2 ** (video.failures - 1))
      }
      video.error = error instanceof AppError ? error.message : 'Analisi non riuscita.'
    }
    save()
  }

  async function groupEdition() {
    progress = 'Preparo gli eventi'
    let previous = state.groups
    try {
      const videos = state.videos.filter(v => v.parts?.length)
      let groups
      if (draft) {
        for (const video of videos.filter(needsFormat)) {
          progress = 'Distinguo notizie e approfondimenti'
          const decision = video.featureDraft ?? await format(video, undefined, proposal => {
            if (state.videos.includes(video)) video.formatDraft = proposal
          })
          if (state.groups !== previous || !state.videos.includes(video)) return false
          if (coherence && decision.feature) {
            video.featureDraft = decision
            const accepted = await coherence(video, decision.discarded)
            if (state.groups !== previous || !state.videos.includes(video)) return false
            if (accepted) decision.feature.coherent = true
            else delete decision.feature
          }
          applyFormat(state, video, decision, now())
          delete video.recaps
          delete video.featureDraft
          delete video.formatDraft
          video.formatReviewed = formatVersion
          previous = state.groups
          save()
        }
        // Older features were selected with the recording title in view.
        // Keep them readable until replacement articles have been drafted.
        if (coherence) for (const article of previous) {
          if (!article.chapters || article.coherent !== undefined) continue
          const video = videos.find(v => article.keys.every(k => k.startsWith(v.id + '.')))
          if (!video || video.unavailable) continue
          const included = new Set(article.keys.map(k => Number(k.split('.')[1])))
          const discarded = video.parts.flatMap((_, i) => included.has(i) ? [] : [i])
          const accepted = await coherence(video, discarded)
          if (state.groups !== previous || !state.videos.includes(video)) return false
          article.coherent = accepted
          save()
        }
        for (const article of previous.filter(needsBulletin)) {
          const video = videos.find(v => article.keys.every(k => k.startsWith(v.id + '.')))
          if (!video || video.unavailable) continue
          const brief = await bulletin(article, video)
          if (state.groups !== previous || !state.videos.includes(video)) return false
          if (brief) {
            // Return the intact article to ordinary event matching, with
            // its original references, identity and expiry.
            delete article.chapters
            delete article.coherent
            delete article.reconciled
            if (!article.insights?.length) delete article.insights
          } else article.formatChecked = true
          save()
        }
        const review = needsReview()
        const base = previous.filter(a => a.coherent !== false && (!review || a.chapters))
        for (const video of videos.filter(needsRecaps)) {
          const notes = notesFor([video])
          const intact = base.some(a => notes.every(n => a.keys.includes(n.key)))
          progress = 'Collego le anticipazioni alle notizie'
          const links = intact || notes.length < 2 ? {} : await recaps(notes)
          if (state.groups !== previous || !state.videos.includes(video)) return false
          video.recaps = links
          save()
        }
        const keys = new Set(notesFor(videos).map(n => n.key))
        let pending = state.drafts
        if (!pending?.length || !pending.every(a => a.keys.every(k => keys.has(k)))) {
          pending = await draft(videos, base)
          if (state.groups !== previous) return false
          if (pending.length) {
            state.drafts = pending
            save()
          }
        }
        progress = 'Verifico gli eventi già pubblicati'
        const checked = state.checkedPairs ??= {}
        groups = await reconcile(videos, base.concat(pending), undefined, {
          checked, save: () => { if (state.groups === previous) save() }
        })
        if (state.groups !== previous) return false
        const covered = new Set(groups.flatMap(g => g.keys))
        if ([...base, ...pending].some(a => a.keys.some(k => !covered.has(k))) ||
            (!pending.length && covered.size < keys.size)) throw new Error('Incomplete edition')
        delete state.drafts
        delete state.checkedPairs
      } else {
        groups = await group(videos, needsReview() ? [] : previous)
        if (state.groups !== previous) return false
      }
      pinWindows(videos, groups, now())
      if (updates) {
        const records = new Map(videos.map(v => [v.id, v]))
        const assigned = new Map(previous.flatMap(g => g.keys.map(k => [k, g.eventId])))
        for (const g of groups) {
          if (g.keys.some(k => !assigned.has(k) || assigned.get(k) !== g.eventId) &&
              awaitingChange(g, records, now())) g.needsComparison = true
        }
      }
      state.edited = true
      state.reviewedEvents = true
      state.groups = groups
      state.regroup = !!draft && pendingNotes().length > 0
      delete state.groupingError
      delete state.groupRetry
    } catch (error) {
      if (state.groups !== previous) return false
      state.groupingError = true
      // The channel timer also retries editorial work, including when
      // there have been no uploads since the failed request.
      state.groupRetry = now() + 60_000
      if (error.status === 429) state.modelRetry = state.groupRetry
      console.warn('News: elaborazione eventi sospesa', state.drafts?.length ? 'verifica' : 'stesura', error.status || error.name)
    }
    save()
    return !state.groupingError
  }

  function retryComparison(error) {
    state.compareRetry = now() + 60_000
    if (error.status === 429) state.modelRetry = state.compareRetry
    save()
  }

  function retryCopy(error, article, signature) {
    const busy = error.status === 429 || error.code === 'model_busy'
    const when = now() + (busy ? 60_000 : retryDelay)
    state.copyRetry = Math.min(state.copyRetry || Infinity, when)
    if (busy) state.modelRetry = when
    else if (article) {
      article.copyRetry = when
      article.copyAttempt = signature
    }
    save()
    return busy
  }

  async function alignCopy() {
    if (!consistency) return
    const notes = new Map(notesFor(state.videos).map(note => [note.key, note]))
    const retry = state.copyRetry
    delete state.copyRetry
    for (const article of state.groups) {
      const revise = consistency(article, notes)
      // Only delay the same failed review. New evidence or an old retry
      // without a scoped input signature should be checked immediately.
      if (revise && article.copyRetry > now() && article.copyAttempt === revise.signature) {
        state.copyRetry = Math.min(state.copyRetry || Infinity, article.copyRetry)
        continue
      }
      delete article.copyRetry
      delete article.copyAttempt
      if (!revise) continue
      progress = 'Controllo le sintesi con le fonti'
      try {
        const apply = await revise()
        if (!state.groups.includes(article)) return
        apply()
        save()
      } catch (error) {
        if (retryCopy(error, article, revise.signature)) return
      }
    }
    if (retry && !state.copyRetry) save()
    if (!disclosures) return
    const groups = state.groups
    try {
      for await (const apply of disclosures(groups)) {
        if (state.groups !== groups) return
        apply()
        save()
      }
    } catch (error) {
      retryCopy(error)
    }
  }

  async function edit(user, fresh) {
    if (state.modelRetry > now()) return
    if (ready()) await groupEdition()
    if (state.modelRetry > now()) return
    await alignCopy()
    if (state.modelRetry > now()) return
    await indexTopics()
    await illustrate()
    if (state.modelRetry > now()) return
    if (updates && !again && (!state.compareRetry || state.compareRetry <= now()) && (!state.regroup || draft)) {
      progress = 'Confronto le fonti e controllo gli sviluppi'
      const groups = state.groups
      const indexed = new Map(groups.map(g => [g.eventId, g]))
      try {
        const changed = await updates.update(state.videos, groups, () => groups === state.groups, {
          checked: state.checkedChanges ??= {},
          pendingFeature(feature, key, event) {
            if (groups !== state.groups) return
            // Only keep the pair in the retry queue. Do not mix the
            // articles or grant either one a public extension.
            const from = indexed.get(feature), to = indexed.get(event)
            if (!from || !to) return
            from.pendingFeatureKeys = [...new Set([...(from.pendingFeatureKeys || []), ...to.keys])]
            to.pendingFeatureKeys = [...new Set([...(to.pendingFeatureKeys || []), key])]
          },
          save: () => { if (state.groups === groups) save() }
        })
        if (groups !== state.groups) return
        delete state.checkedChanges
        if (changed) save()
        await updates.review(groups, () => groups === state.groups, save)
        if (groups !== state.groups) return
        // Production comparisons run inside an already reconciled event.
        const merged = compare === compareDevelopments || matchFeatures ? groups : await join(state.videos, groups, updates.links())
        if (groups !== state.groups) return
        if (state.compareRetry || groups.some(g => g.needsComparison || g.pendingFeatureKeys)) {
          delete state.compareRetry
          for (const g of merged) {
            delete g.needsComparison
            delete g.pendingFeatureKeys
          }
          if (merged === groups) save()
        }
        if (merged !== groups) {
          state.groups = merged
          pinWindows(state.videos, merged)
          updates.regroup(merged)
          save()
          await alignCopy()
          if (state.modelRetry > now()) return
          await indexTopics()
          await illustrate()
        }
      } catch (error) {
        // Keep the last good timeline and retry without requiring new uploads.
        retryComparison(error)
      }
    }
    if (!queue.size && !checking && !state.regroup && !state.compareRetry) await enrich(user, fresh)
  }

  function refresh(manual = false) {
    wake()
    if (!running) expire()
    if (!account() || !state.channels.length) {
      idle()
      return running || Promise.resolve()
    }
    if (manual && !running) {
      delete state.groupRetry
      delete state.compareRetry
      delete state.indexRetry
      delete state.readingRetry
      delete state.modelRetry
    }
    discover(manual && !running)
    if (running) return running
    const compareDue = state.compareRetry ? state.compareRetry <= now() :
      updates && (updates.awaitingReview() || state.groups.some(g => g.needsComparison || g.pendingFeatureKeys))
    const copyDue = (consistency && state.copyRetry <= now()) || (writer && state.readingRetry <= now())
    const indexDue = classify && state.indexRetry <= now()
    if (!checking && !queue.size && !backfill && !ready() && !compareDue && !indexDue && !copyDue && !state.videos.some(needsChapters) && !state.videos.some(needsOrigins)) {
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
  return { view, add, remove, selectSeries, refresh, setExcluded, getCover }
}

export function briefingRoutes(app, allow, transcripts) {
  const briefing = createBriefing({ transcripts: { ...transcripts, details: videoDetails }, consistency: consistencyTask, disclosures: checkDisclosures,
    writer: insightWriter, classify: classifyTopics, compare: compareDevelopments, covers: findCovers, format: reviewFormat, recaps: reviewRecaps })
  const refresh = () => briefing.refresh().catch(() => console.error('Rassegna: aggiornamento non riuscito'))
  app.get('/api/briefing', (req, res) => res.json(briefing.view(req.query.after)))
  // The client supplies an opaque key, never a remote URL.
  app.get('/api/briefing/cover/:id', async (req, res) => {
    allow('briefing-cover', req.sessionId, 120, 60000)
    const cover = briefing.getCover(req.params.id)
    const photo = cover && await articlePhoto(cover.page, cover.image).catch(() => null)
    if (!photo) return res.status(404).end()
    res.set('Cache-Control', 'private, max-age=86400').type(photo.type).send(photo.bytes)
  })
  const previews = newsPreviews(id => briefing.view().stories.some(s => s.parts.some(p => p.videoId === id)), activeMediaAccount)
  app.get('/api/briefing/preview/:id', async (req, res) => {
    allow('briefing-preview', req.sessionId, 120, 60000)
    const grid = await previews.metadata(req.params.id).catch(() => null)
    if (!grid) return res.status(404).end()
    res.set('Cache-Control', 'private, max-age=600').json(grid)
  })
  app.get('/api/briefing/sheet/:id/:page', async (req, res) => {
    allow('briefing-sheet', req.sessionId, 120, 60000)
    const stream = await previews.sheet(req.params.id, req.params.page).catch(() => null)
    if (!stream) return res.status(404).end()
    res.set('Cache-Control', 'private, max-age=86400').type('image/jpeg')
    await pipeline(stream, res)
  })
  app.get('/api/briefing/find', async (req, res) => {
    allow('briefing-find', req.sessionId, 20, 60000)
    res.json({ channels: await findChannels(req.query, req.sessionId) })
  })
  app.post('/api/briefing/series', async (req, res) => {
    allow('briefing-add', req.sessionId, 20, 60000)
    await briefing.selectSeries(req.body?.channelId, req.body?.ids)
    void refresh()
    res.json(briefing.view())
  })
  app.post('/api/briefing/exclusions', (req, res) => {
    allow('briefing-exclusions', req.sessionId, 60, 60000)
    briefing.setExcluded(req.body?.topic, req.body?.excluded)
    void refresh()
    res.json(briefing.view())
  })
  app.post('/api/briefing/channels', async (req, res) => {
    allow('briefing-add', req.sessionId, 20, 60000)
    await briefing.add(req.body?.id, req.body?.kind)
    void refresh()
    res.json(briefing.view())
  })
  app.delete('/api/briefing/channels/:id', (req, res) => {
    allow('briefing-remove', req.sessionId, 30, 60000)
    briefing.remove(req.params.id)
    void refresh()
    res.json(briefing.view())
  })
  return refresh
}
