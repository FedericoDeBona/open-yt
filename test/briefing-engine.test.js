import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { createBriefing, stories } from '../src/briefing.js'
import { lifetime, newsMemory } from '../src/briefing-memory.js'
import { analyzeVideo, groupStories } from '../src/briefing-analysis.js'
import { compareDevelopments } from '../src/briefing-followups.js'
import { reportingOrigin } from '../src/briefing-origins.js'

const a = 'UC' + 'a'.repeat(22)
const b = 'UC' + 'b'.repeat(22)
const start = Date.UTC(2026, 11, 23)
const minute = 60_000
const video = (id, published = start) => ({ id: String(id), title: 'Rassegna', duration: 30, published })
const part = { title: 'Il porto', start: 5, summary: 'Riapre il porto.' }
const analyzed = { parts: [part], source: 'YouTube AI' }

function fixture(options, state) {
  let time = start
  const open = () => createBriefing({
    now: () => time, random: () => 0, account: () => ({}), resolve: async id => ({ id, name: id }),
    load: () => structuredClone(state), persist: (_, value) => { state = structuredClone(value) },
    group: async () => [], analyze: async () => analyzed, ...options
  })
  return { open, advance: ms => { time += ms } }
}

test('migrates skipped IDs, drains every batch beyond 60 and reuses analysis after restart', async () => {
  const list = Array.from({ length: 183 }, (_, i) => video(i))
  const analyzedIds = []
  const store = fixture({
    uploads: async () => [...list, ...list, video('stale', start - lifetime - 1)],
    analyze: async (_, row) => { analyzedIds.push(row.id); return analyzed }
  }, {
    revision: 1, groups: [], channels: [{ id: a, checked: start, attempt: start, seen: list.map(v => v.id) }],
    videos: [{ ...list[0], ...analyzed, channelId: a }]
  })
  const feed = store.open()
  await feed.refresh()
  assert.equal(analyzedIds.length, 182)
  assert.equal(new Set(analyzedIds).size, 182)
  assert.ok(!analyzedIds.includes('0'))
  assert.equal(feed.view().stories.length, 183)
  await store.open().refresh(true)
  assert.equal(analyzedIds.length, 182)
})

test('channel checks remain staggered and can enqueue work while a provider is blocked', async () => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const seen = []
  let scans = 0
  const store = fixture({
    uploads: async id => {
      scans++
      return [video(id), ...(scans > 2 ? [video('new')] : [])]
    },
    analyze: async (_, item) => {
      seen.push(item.id)
      started.resolve()
      await gate.promise
      return analyzed
    }
  })
  const feed = store.open()
  await feed.add(a)
  await feed.add(b)
  const job = feed.refresh()
  await started.promise
  const dates = feed.view().channels.map(c => (c.nextCheck - c.attempt) / minute)
  assert.deepEqual(dates, [45, 46])
  store.advance(44 * minute)
  assert.equal(feed.refresh(), job)
  assert.equal(scans, 2)
  store.advance(minute)
  assert.equal(feed.refresh(), job)
  assert.equal(scans, 3)
  gate.resolve()
  await job
  assert.deepEqual(seen.sort(), [a, b, 'new'].sort())
})

test('a failed scan retains the original watermark across an outage and restart', async () => {
  const windows = []
  const store = fixture({ uploads: async (_, since) => {
    windows.push(since)
    if (windows.length === 1) throw Error('broken page')
    return [video('recovered', start - minute)]
  } })
  let feed = store.open()
  await feed.add(a)
  await feed.refresh()
  assert.ok(feed.view().channels[0].error)
  store.advance(lifetime + minute)
  feed = store.open()
  await feed.refresh()
  assert.deepEqual(windows, [start - lifetime, start - lifetime])
  assert.equal(feed.view().channels[0].error, undefined)
  assert.equal(feed.view().stories.length, 1)
  store.advance(lifetime)
  assert.equal(feed.view().stories.length, 0)
})

test('compressed storage accounts for both versions, retains the last valid file under pressure and expires captions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'news-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let time = start
  const ram = newsMemory({ dir, now: () => time, disk: 16384 })
  const state = { channels: [a], videos: [video('one')], groups: [], followups: { links: [] } }
  ram.persist('', state)
  const path = join(dir, 'briefing.deflate')
  assert.deepEqual(JSON.parse(inflateRawSync(readFileSync(path))), state)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const track = { cues: [{ start: 1, text: 'Una trascrizione.' }] }
  ram.cache.put('one', 30, track)
  assert.deepEqual(ram.cache.get('one', 30), track)
  time += lifetime
  assert.equal(ram.cache.get('one', 30), undefined)
  const large = { ...state, text: randomBytes(16000).toString('hex') }
  ram.persist('', large)
  assert.ok(ram.unsaved())
  assert.deepEqual(ram.load(), large)
  assert.deepEqual(newsMemory({ dir }).load(), state)
  assert.deepEqual(readdirSync(dir), ['briefing.deflate'])
  ram.persist('', { ...state, revision: 1 })
  assert.ok(!ram.unsaved())
})

test('all extracted events are retained, including later transcript batches', async () => {
  const cues = Array.from({ length: 10 }, (_, start) => ({ start, text: 'testo '.repeat(7000) }))
  const account = { askGuide: async () => '', transcript: async () => ({ cues }) }
  const result = await analyzeVideo(account, video('one'), {}, () => {}, async (_, { lines }) => ({
    parts: Array.from({ length: 8 }, (_, i) => ({ ...part, start: lines[0][0], summary: 'Evento ' + i }))
  }))
  assert.equal(result.parts.length, 80)
})

test('a wire requires a matching attribution and two outlets using it do not claim independent reporting', () => {
  const proof = 'According to Reuters the port is open'
  const attribution = { kind: 'agency', name: 'Reuters', proof }
  const origin = reportingOrigin({ start: 5, origin: attribution }, [[5, proof]])
  assert.equal(origin, 'Reuters')
  assert.equal(reportingOrigin({ start: 5, origin: attribution }, [[5, 'The port is open']]), undefined)
  assert.equal(reportingOrigin({ start: 5, origin: { ...attribution, proof: 'Reuters' } }, [[5, proof]]), undefined)
  const own = 'Our correspondent witnessed the reopening'
  assert.equal(reportingOrigin({ start: 5, origin: { kind: 'direct', proof: own } }, [[5, own]]), 'direct')
  const videos = [a, b].map((channelId, i) => ({ ...video(i), channelId, parts: [{ ...part, origin }] }))
  const [story] = stories(videos, [{ ...part, keys: ['0.0.0', '1.0.0'], tags: [], section: 'Cronaca' }])
  assert.ok(story.parts.every(p => p.provenance === 'Agenzia in comune · Reuters'))
})

test('all candidate pairs are examined across multiple comparison calls', async () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    key: String(i), text: 'Il viadotto cambia ' + i, published: start + i, article: a, fresh: true
  }))
  let total = 0
  await compareDevelopments(rows, async (_, { pairs }) => {
    total += pairs.length
    return { pairs: pairs.map(p => ({ id: p.id, tipo: 'scarta' })) }
  })
  assert.equal(total, 91)
})

test('migration verifies the compressed edition before retiring the legacy file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'news-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'briefing.json')
  const state = { channels: [{ id: a, checked: start, attempt: start }], videos: [video('one')], groups: [], revision: 1 }
  writeFileSync(file, JSON.stringify(state))
  const full = newsMemory({ dir, disk: 1 })
  full.migrate(start)
  assert.ok(existsSync(file))
  const ram = newsMemory({ dir })
  ram.migrate(start)
  assert.ok(!existsSync(file))
  const reopened = newsMemory({ dir }).load()
  assert.deepEqual(reopened.videos, state.videos)
  assert.equal(reopened.channels[0].attempt, undefined)
  assert.equal(reopened.channels[0].since, start - lifetime)
})

test('one identity evolves with a development, a syndicated repeat adds a source without renewing the deadline', async () => {
  const rows = [video('first')]
  const details = {
    first: 'Il porto chiude.',
    next: 'Il porto riapre.',
    copy: 'Secondo Reuters il porto riapre.'
  }
  const store = fixture({
    uploads: async () => rows,
    analyze: async (_, row) => ({ parts: [{ ...part, summary: details[row.id] }] }),
    group: (videos, previous) => groupStories(videos, previous, async (_, data) => {
      if (data.passages) return { groups: [{ section: 'Cronaca', ids: [0] }] }
      if (data.nuovi) return { matches: [{ id: 'N0', events: ['A0'] }] }
      if (data.confronti) return { checks: [{ id: 0, stesso: true }] }
      const { notes } = data.articles[0]
      return { articles: [{ id: 0, title: notes.at(-1).text, summary: notes.map(n => n.text).join(' ') }] }
    }),
    compare: async notes => notes.some(n => n.fresh && n.videoId === 'next')
      ? [{ before: 'first.0.0', after: 'next.0.0' }] : []
  })
  const feed = store.open()
  await feed.add(a)
  await feed.refresh()
  const original = feed.view().stories[0]
  store.advance(24 * 3600000)
  rows.push(video('next', start + 24 * 3600000))
  await feed.refresh()
  const [updated] = feed.view().stories
  assert.equal(updated.eventId, original.eventId)
  assert.equal(updated.title, details.next)
  assert.equal(updated.parts.length, 2)
  assert.equal(updated.timeline.length, 2)
  store.advance(30 * 3600000)
  rows.push(video('copy', start + 54 * 3600000))
  await feed.refresh()
  const renewed = feed.view().stories
  assert.equal(renewed.length, 1)
  assert.equal(renewed[0].eventId, original.eventId)
  assert.equal(renewed[0].parts.length, 3)
  assert.deepEqual(renewed[0].timeline, updated.timeline)
  store.advance(18 * 3600000)
  assert.deepEqual(feed.view().stories, [])
  await feed.refresh(true)
  assert.deepEqual(feed.view().stories, [])
})

test('quoted model timestamps and IDs must match their inputs exactly', async () => {
  const account = { askGuide: async () => '', transcript: async () => ({ cues: [{ start: 1, text: 'Il porto riapre' }] }) }
  const result = await analyzeVideo(account, video('one'), {}, () => {}, async () => ({
    parts: ['1', '1secondo', '8', true, null, ''].map((start, i) => ({ ...part, start, summary: 'Passaggio ' + i }))
  }))
  assert.deepEqual(result.parts.map(p => [p.start, p.summary]), [[1, 'Passaggio 0']])
  const groups = await groupStories([{ ...video('one'), ...result }], [], async (_, data) => data.passages
    ? { groups: [{ ids: ['0'], section: 'Cronaca' }] }
    : { articles: [{ id: '0', title: 'Riapertura', summary: 'Riapre il porto' }] })
  assert.deepEqual(groups[0].keys, ['one.0.0'])
})

test('reviewing a mixed cluster preserves every member while splitting unrelated events', async () => {
  const parts = ['Un reportage da Gaza.', 'La testimonianza del reporter.', 'Un furto di criptovalute.', 'Le indagini sul furto.']
    .map(summary => ({ ...part, summary }))
  const groups = await groupStories([{ ...video('one'), parts }], [], async (_, data) => {
    if (data.passages) return { groups: [{ ids: [0, 1, 2, 3], section: 'Mondo' }] }
    if (data.index) return { checks: [{ id: 0, legame: 'Due vicende distinte', dividi: [[0, 1], [2, 3]] }] }
    return { articles: data.articles.map(({ id, notes }) => ({ id, title: notes[0].text, summary: notes[1].text })) }
  })
  assert.deepEqual(groups.map(g => g.keys), [['one.0.0', 'one.1.0'], ['one.2.0', 'one.3.0']])
})

test('finished titles identify duplicate events while a shared person alone cannot merge unrelated stories', async () => {
  const { reconcileHeadlines } = await import('../src/briefing-analysis.js')
  const videos = ['Primo resoconto.', 'Seconda notizia.', 'Altro tema.'].map((summary, i) => ({
    ...video(i), parts: [{ ...part, summary }]
  }))
  const groups = ['Rossi apre un porto', 'Inaugurazione del porto di Rossi', 'Rossi si candida alle elezioni'].map((title, i) => ({
    title, summary: videos[i].parts[0].summary, keys: [i + '.0.0'], eventId: 'event' + i,
    section: 'Cronaca', tags: [], published: start + i
  }))
  const result = await reconcileHeadlines(videos, groups, async (_, data) => {
    if (data.confronti) return { checks: data.confronti.map(({ id, prima, seconda }) =>
      ({ id, stesso: prima.includes('porto') && seconda.includes('porto') })) }
    assert.equal(data.articles.length, 1)
    return { articles: [{ id: 0, title: 'Rossi inaugura il porto', summary: 'Apertura del porto.' }] }
  })
  assert.equal(result.length, 2)
  assert.equal(result.find(a => a.eventId === 'event0').keys.length, 2)
  assert.equal(result.find(a => a.eventId === 'event2').title, groups[2].title)
  assert.deepEqual(await reconcileHeadlines(videos, result, assert.fail), result)
})

test('a provider outage preserves the last edition and resumes the saved draft without rescanning', async () => {
  let time = start, requests = 0, merges = 0
  let snapshot = { edited: true, regroup: true, revision: 1, groups: [], channels: [{id: a, attempt: time}],
    videos: ['one', 'two'].map(id => ({ ...video(id), channelId: a, ...analyzed })) }
  const open = () => createBriefing({
    load: () => structuredClone(snapshot), persist: (_, s) => { snapshot = structuredClone(s) },
    account: () => ({}), now: () => time, uploads: assert.fail,
    draft: async (videos, groups) => {
      requests++
      const v = videos[groups.length]
      return [{ ...part, title: 'Evento ' + v.id, eventId: v.id, section: 'Cronaca', tags: [],
        published: time, cachedAt: time, keys: [v.id + '.0.0'] }]
    },
    reconcile: async (_, groups) => {
      if (++merges === 2) throw Object.assign(new Error(), { status: 429 })
      return groups.map(g => ({ ...g, reconciled: true }))
    }
  })
  const feed = open()
  await feed.refresh()
  assert.equal(feed.view().groupingError, true)
  assert.deepEqual(feed.view().stories.map(g => g.title), ['Evento one'])
  assert.equal(snapshot.drafts.length, 1)
  const restarted = open()
  await restarted.refresh()
  assert.equal(merges, 2)
  time += minute
  await restarted.refresh()
  assert.equal(requests, 2)
  assert.deepEqual(restarted.view().stories.map(s => s.title).sort(), ['Evento one', 'Evento two'])
  assert.equal(snapshot.drafts, undefined)
  assert.equal(restarted.view().groupingError, false)
})

test('all recordings stay eligible across editorial batches and incomplete responses', async () => {
  const { nextDraft } = await import('../src/briefing-analysis.js')
  const videos = Array.from({ length: 111 }, (_, i) => ({ ...video(i), ...analyzed }))
  const groups = []
  const counts = []
  const generate = async (_, { passages }) => {
    counts.push(passages.length)
    const ids = passages.map(p => p.id)
    if (counts.length === 1) ids.pop()
    return { groups: [{ ids, section: 'Società', topic: 'Infrastrutture', title: 'Riapertura del porto', summary: 'Riapre il porto.' }] }
  }
  while (true) {
    const next = await nextDraft(videos, groups, generate)
    if (!next.length) break
    groups.push(...next)
  }
  assert.deepEqual(counts, [48, 48, 16])
  assert.equal(new Set(groups.flatMap(g => g.keys)).size, videos.length)
})

test('a candidate from the editorial catalogue still requires review, keeping the published identity', async () => {
  const { reconcileHeadlines } = await import('../src/briefing-analysis.js')
  const videos = [video('first'), video('second', start - minute)].map(v => ({ ...v, ...analyzed }))
  const groups = videos.map((v, i) => ({ ...part, title: i ? 'Lo scalo è operativo' : 'Genova riapre il porto',
    section: 'Cronaca', keys: [v.id + '.0.0'], eventId: v.id, published: v.published, tags: [],
    reconciled: !i, related: i ? ['first'] : [] }))
  const merged = await reconcileHeadlines(videos, groups, async (_, data) => data.confronti
    ? { checks: [{ id: 0, stesso: true }] }
    : { articles: [{ id: 0, ...part }] })
  assert.equal(merged.length, 1)
  assert.equal(merged[0].eventId, 'first')
  assert.equal(merged[0].keys.length, 2)
})

test('legacy headlines get a fresh review and a failed rewrite reuses only the same checked pairs', async () => {
  const { reconcileHeadlines, reviewVersion } = await import('../src/briefing-analysis.js')
  const videos = [video('one'), video('two')].map(v => ({ ...v, ...analyzed }))
  const groups = videos.map(v => ({ ...part, section: 'Cronaca', keys: [v.id + '.0.0'], eventId: v.id,
    published: start, tags: [], reconciled: true }))
  const checkpoint = { checked: {}, save: () => {} }
  let checks = 0, rewrites = 0
  const run = () => reconcileHeadlines(videos, groups, async (_, data) => {
    if (data.confronti) {
      checks++
      return { checks: [{ id: 0, stesso: true }] }
    }
    if (!rewrites++) throw Error('offline')
    return { articles: [{ id: 0, ...part }] }
  }, checkpoint)
  await assert.rejects(run(), /offline/)
  const [article] = await run()
  assert.equal(article.reconciled, reviewVersion)
  assert.equal(checks, 1)
  groups[0].summary += ' Aggiornamento.'
  await run()
  assert.equal(checks, 2)
})

test('two titles backed by the same chapter receive its complete context before deciding whether to merge', async () => {
  const { reconcileHeadlines } = await import('../src/briefing-analysis.js')
  const summary = 'Il coro apre la cerimonia. Parte la slitta.'
  const videos = [{ ...video('one'), parts: [{ ...part, summary }] }]
  const groups = ['Cerimonia con i canti', 'Decolla la slitta'].map((title, i) => ({
    ...part, title, section: 'Cultura', keys: ['one.0.' + i], tags: [], reconciled: 2
  }))
  const kept = await reconcileHeadlines(videos, groups, async (_, { confronti }) => {
    assert.deepEqual(confronti[0].contesto, { stessaRegistrazione: true, passaggiComuni: [summary] })
    return { checks: [{ id: 0, stesso: false }] }
  })
  assert.equal(kept.length, 2)
})

test('an existing empty channel recovers its latest issue once, keeping the real date and the 48 hour expiry', async () => {
  const release = video('weekly', start - 109 * 60 * minute)
  const scans = [], analyses = []
  const store = fixture({
    uploads: async (_, since, pending, initial) => {
      scans.push(initial)
      return [video('older', release.published - minute), release, release]
    },
    analyze: async (_, v) => { analyses.push(v.id); return analyzed }
  }, { revision: 1, groups: [], videos: [], channels: [{ id: a, checked: start, attempt: start, nextCheck: start + 60 * minute }] })
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().stories[0].published, release.published)
  assert.equal(feed.view().videos[0].recoveredAt, start)
  await feed.refresh(true)
  store.advance(lifetime)
  const reopened = store.open()
  assert.equal(reopened.view().stories.length, 0)
  await reopened.refresh()
  await store.open().refresh(true)
  assert.deepEqual(scans, [true, false, false, false])
  assert.deepEqual(analyses, ['weekly'])
})

test('an older release is still eligible after a failed first scan and a provider retry', async () => {
  const release = video('weekly', start - lifetime - minute)
  let scans = 0, calls = 0
  const store = fixture({
    uploads: async (_, since, pending, initial) => {
      if (!scans++) throw Error('unavailable')
      return initial || pending.has(release.id) ? [release] : []
    },
    analyze: async () => {
      if (!calls++) throw Error('retry')
      return analyzed
    }
  })
  const feed = store.open()
  await feed.add(a)
  await feed.refresh()
  await feed.refresh(true)
  assert.ok(feed.view().videos[0].retry)
  const reopened = store.open()
  await reopened.refresh(true)
  assert.equal(reopened.view().stories.length, 1)
  assert.equal(calls, 2)
})

test('a provider cooldown resumes a recovered issue without rescanning or sending a withdrawn video', async () => {
  for (const visible of [true, false]) {
    const row = video('weekly', start - lifetime - minute)
    let scans = 0, calls = 0, checks = 0
    const store = fixture({
      uploads: async () => { scans++; return [row] },
      confirm: async (channel, id) => {
        assert.equal(channel, a)
        assert.equal(id, row.id)
        checks++
        return visible
      },
      analyze: async () => {
        if (!calls++) throw Object.assign(Error('quota'), { status: 429 })
        return analyzed
      }
    })
    const feed = store.open()
    await feed.add(a)
    await feed.refresh()
    const reopened = store.open()
    await reopened.refresh()
    assert.equal(checks, 0)
    store.advance(minute)
    await reopened.refresh()
    assert.equal(scans, 1)
    assert.equal(checks, 1)
    assert.equal(calls, visible ? 2 : 1)
    assert.equal(reopened.view().stories.length, visible ? 1 : 0)
  }
})

test('long news digests resume after the last complete block and keep unfinished analysis private', async () => {
  const row = video('weekly', start - lifetime - minute)
  const cues = [1, 2, 3].map(start => ({ start, text: String(start).repeat(15000) }))
  const account = { askGuide: async () => '', transcript: async () => ({ cues }) }
  const starts = []
  const store = fixture({
    uploads: async () => [row], confirm: async () => true,
    analyze: (_, v, options, phase) => analyzeVideo(account, v, options, phase, async (_, { lines }) => {
      const start = lines[0][0]
      starts.push(start)
      if (starts.length === 2) throw Object.assign(Error('quota'), { status: 429 })
      return { parts: [{ start, title: 'Evento', summary: 'Passaggio ' + start }] }
    })
  })
  const feed = store.open()
  await feed.add(a)
  await feed.refresh()
  assert.equal(feed.view().stories.length, 0)
  assert.equal(feed.view().videos[0].extraction, undefined)
  store.advance(minute)
  const resumed = store.open()
  await resumed.refresh()
  assert.deepEqual(starts, [1, 2, 2, 3])
  assert.equal(resumed.view().stories.length, 3)
})

test('a resumed YouTube guide keeps all original topics without asking again', async () => {
  let requests = 0, calls = 0
  const account = { askGuide: async () => {
    requests++
    return 'CLICKBAIT|assente|Preciso BREVE|Novità ' + [1, 2, 3].map(i =>
      'TEMA|Strumento ' + i + '|' + 'Ricerca '.repeat(120) + '|00:0' + i + ' Esempio FATTO|-').join(' ')
  } }
  const row = video('item')
  const options = { saveExtraction: value => { row.extraction = structuredClone(value) } }
  const generate = async (_, { lines }) => {
    if (++calls === 2) throw Object.assign(Error('quota'), { status: 429 })
    return { parts: lines.map(([start]) => ({ ...part, start })) }
  }
  await assert.rejects(analyzeVideo(account, row, options, () => {}, generate), { status: 429 })
  const result = await analyzeVideo(account, row, options, () => {}, generate)
  assert.equal(requests, 1)
  assert.deepEqual(result.parts.map(p => p.start), [1, 2, 3])
})

test('temporary model unavailability resumes independently of channel scans, including saved busy responses', async () => {
  const row = { ...video('weekly', start - lifetime - minute), channelId: a,
    error: 'Il modello NVIDIA è occupato. Riprova tra poco.', retry: start + 30 * minute }
  let calls = 0
  const store = fixture({
    uploads: async () => { throw Error('unexpected scan') }, confirm: async () => true,
    analyze: async () => {
      if (!calls++) throw Object.assign(Error('busy'), { status: 503, code: 'model_busy' })
      return analyzed
    }
  }, { revision: 1, groups: [], videos: [row], channels: [{ id: a, checked: start, attempt: start }] })
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().videos[0].retry, start + minute)
  store.advance(minute)
  await feed.refresh()
  assert.equal(feed.view().stories.length, 1)
  assert.equal(calls, 2)
})

test('any explicitly credited wire can match its own publication without a channel override', () => {
  const proof = 'Lo riferisce Agenzia Porto, citando il bollettino.'
  const source = name => reportingOrigin({ start: 5, origin: { kind: 'agency', name, proof } }, [[5, proof]])
  assert.equal(source('Agenzia Porto'), 'Agenzia Porto')
  assert.equal(source('Fonte diversa'), undefined)
  const videos = [a, b].map((channelId, i) => ({ ...video(i), channelId, channelName: i ? 'Giornale' : 'Agenzia Porto',
    parts: [{ ...part, origin: i ? source('Agenzia Porto') : undefined }] }))
  const [story] = stories(videos, [{ ...part, keys: ['0.0.0', '1.0.0'], tags: [], section: 'Cronaca' }])
  assert.ok(story.parts.every(p => p.provenance === 'Agenzia in comune · Agenzia Porto'))
})
