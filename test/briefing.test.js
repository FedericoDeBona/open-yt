import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '../src/state.js'
import { publicUploads } from '../src/account.js'
import { findChannels } from '../src/channel-finder.js'
import { analyzeVideo, groupStories } from '../src/briefing-analysis.js'
import { createBriefing, stories } from '../src/briefing.js'
import { reportDate, reportLookup } from '../src/sources.js'

const a = 'UC' + 'a'.repeat(22)
const b = 'UC' + 'b'.repeat(22)
const published = Date.UTC(2025, 5, 8)
const video = { id: 'a1234567890', duration: 150, published, title: 'Il porto' }
const first = { start: 10, title: 'Il nuovo porto', summary: 'Il porto è aperto.' }
const value = { source: 'YouTube AI', parts: [first] }

test('a topic suggests actual video authors and shows examples, while names search channels', async () => {
  const author = (id, title) => ({ channel: { id }, author: id[2], title })
  const search = async (q, session, cursor, mode) => {
    assert.equal(q, 'porto')
    assert.equal(session, 'owner')
    return { items: mode === 'video' ? [author(a, 'A'), author('bad', 'X'), author(b, 'B'), author(b, 'C'), author(b, 'D')]
      : [{ id: a, name: 'Porto' }] }
  }
  const topics = await findChannels({ q: ' porto ', mode: 'topic' }, 'owner', search)
  assert.deepEqual(topics.map(c => [c.id, c.examples]), [[b, ['B', 'C']], [a, ['A']]])
  assert.equal((await findChannels({ q: 'porto', mode: 'channel' }, 'owner', search))[0].name, 'Porto')
})

test('handle, canonical link and channel ID resolve directly, arbitrary URLs never do', async () => {
  const find = q => findChannels({ q, mode: 'channel' }, 'owner', assert.fail, async ref => ref)
  for (const q of [a, 'youtube.com/channel/' + a + '?x']) assert.deepEqual(await find(q), [a])
  for (const q of ['@test', 'https://www.youtube.com/@test/videos?x']) assert.deepEqual(await find(q), ['@test'])
  for (const q of ['https://youtube.com.evil/@test', 'https://youtube.com/@test%2Fetc', 'https://youtube.com/watch?v=foo', '']) {
    await assert.rejects(find(q), { status: 400 })
  }
})

test('only public completed uploads on the selected channel are sent for analysis', () => {
  const snippet = { channelId: a, title: video.title, publishedAt: new Date(published).toISOString(), liveBroadcastContent: 'none' }
  const row = { id: video.id, snippet, status: { privacyStatus: 'public' }, contentDetails: { duration: 'PT2M30S' } }
  const rows = [row, { ...row, id: 'unlisted' }, { ...row, status: { privacyStatus: 'unlisted' } }, { ...row, status: null },
    { ...row, snippet: { ...snippet, channelId: b } }, { ...row, snippet: { ...snippet, liveBroadcastContent: 'live' } },
    { ...row, contentDetails: { duration: 'PT0S' } }]
  assert.deepEqual(publicUploads(rows, [video.id], a), [video])
})

test('publication dates must be close to the recording, including dates embedded in URLs', () => {
  const url = 'https://www.ansa.it/2025/06/08/article'
  assert.equal(reportDate(url, NaN, published), '2025-06-08')
  assert.equal(reportDate(url.replace('2025', '2021'), published, published), undefined)
  assert.equal(reportDate('https://www.ansa.it/article', NaN, published), undefined)
})

test('only validated YouTube moments and independent checks can reach a story', async () => {
  const claim = 'Il porto di Genova ha riaperto ieri'
  const askGuide = async () => 'CLICKBAIT|assente|Preciso BREVE|Porto TEMA|Porto|Riapertura|0:10 I lavori FATTO|0:10|' + claim
  const generate = async (_, { lines }) => {
    assert.deepEqual(lines[1], [10, claim])
    return { parts: [{ ...first, check: { verdict: 'confirmed' }, claim, query: 'Genova porto', topic: 'Genoa port' },
      { ...first, title: 'Altro', start: 11 }, { ...first, title: 'https://fake' }] }
  }
  const check = async (_, { candidates, notes }) => {
    assert.equal(notes, true)
    assert.equal(candidates[0].claim, claim)
    return [{ claim, start: 10, verdict: 'unknown', evidence: [] }]
  }
  const result = await analyzeVideo({ askGuide }, video, {}, () => {}, generate, check)
  assert.equal(result.source, 'YouTube AI')
  assert.equal(result.parts.length, 1)
  assert.equal(result.parts[0].check.verdict, 'unknown')
  const offline = await analyzeVideo({ askGuide }, video, {}, () => {}, generate, async () => { throw new AppError(503) })
  assert.equal(offline.pending, true)
  assert.equal(offline.parts[0].check.verdict, 'unknown')
  assert.deepEqual(offline.parts[0].check.evidence, [])
})

test('an unusable guide falls back to timed captions and partial tracks are rejected', async () => {
  const account = { askGuide: async () => 'invalid', transcript: async () => null }
  let paid = 0
  const cues = [{ start: 10, text: first.summary }]
  const fallback = async (id, duration, report, onApify) => {
    onApify()
    return { cues, provider: 'Apify' }
  }
  const result = await analyzeVideo(account, video, { fallback, onApify: () => paid++ }, () => {}, async () => value)
  assert.deepEqual(result, { source: 'Apify', parts: [first], pending: false })
  assert.equal(paid, 1)
  await assert.rejects(analyzeVideo(account, video, { fallback: async () => ({ cues, captionsUntil: 30 }) },
    assert.fail, assert.fail), { code: 'transcript_unavailable' })
  await assert.rejects(analyzeVideo({ askGuide: async () => { throw Object.assign(new Error(), { status: 401 }) } },
    video, { fallback: assert.fail }, assert.fail, assert.fail), { status: 401 })
})

test('grouping keeps every passage exactly once and never retains a deleted source', async () => {
  const videos = [{ ...video, parts: [first, { ...first, title: 'Secondo' }] }, { ...video, ...value, id: 'b1234567890' }]
  const groups = await groupStories(videos, async () => ({ groups: [
    { title: 'Same video', ids: [0, 1] }, { title: 'Porto', ids: [0, 2, 2, 11] }, { title: 'Repeat', ids: [0, 1] }
  ] }))
  assert.equal(groups.length, 1)
  assert.deepEqual(stories(videos, groups).map(s => [s.title, s.parts.length]), [['Porto', 2], ['Secondo', 1]])
  assert.equal(stories(videos.slice(0, 1), groups).length, 2)
  assert.deepEqual(await groupStories(videos.slice(1)), [])
})

function fixture(overrides = {}) {
  let saved
  const settings = { account: () => ({}), now: () => published, resolve: async id => ({ id, name: id }),
    load: () => structuredClone(saved), persist: (_, data) => { saved = structuredClone(data) },
    uploads: async () => [video], analyze: async () => value, group: async () => [], ...overrides }
  return () => createBriefing(settings)
}

test('first scan is bounded, scheduled scans deduplicate across restarts and pick up new IDs', async () => {
  let time = published, calls = 0
  const list = [0, 1, 2, 3, 10].map(i => ({ ...video, id: String(i), published: published - i * 86400000 }))
  const open = fixture({ now: () => time, uploads: async () => list, analyze: async () => { calls++; return value } })
  let feed = open()
  await Promise.all([feed.add(a), feed.add(a)])
  await feed.refresh()
  assert.equal(calls, 3)
  assert.equal(feed.view().channels.length, 1)
  assert.equal(feed.view().channels[0].seen, undefined)
  assert.equal(feed.view(String(feed.view().revision)).stories, undefined)
  feed = open()
  list.unshift({ ...video, id: 'new' })
  await feed.refresh()
  assert.equal(calls, 3)
  time += 1800000
  await feed.refresh()
  await feed.refresh(true)
  assert.equal(calls, 4)
  assert.equal(feed.view().stories.length, 4)
  feed.remove(a)
  assert.deepEqual(open().view().stories, [])
  assert.deepEqual(open().view().videos, [])
})

test('provider failures are retried and simultaneous updates share the job', async () => {
  let calls = 0
  const feed = fixture({ analyze: async () => {
    if (!calls++) throw new Error('private')
    return value
  } })()
  await feed.add(a)
  const update = feed.refresh()
  assert.equal(feed.refresh(true), update)
  await update
  assert.equal(feed.view().videos[0].retry, published + 1800000)
  assert.ok(!JSON.stringify(feed.view()).includes('private'))
  await feed.refresh(true)
  assert.equal(feed.view().videos[0].error, undefined)
  assert.equal(feed.view().stories.length, 1)
})

test('removing a source during analysis discards late results and scans a newly added source', async () => {
  const start = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const feed = fixture({ uploads: async id => [{ ...video, id }], analyze: async () => {
    start.resolve()
    await gate.promise
    return value
  } })()
  await feed.add(a)
  const update = feed.refresh()
  await start.promise
  feed.remove(a)
  await feed.add(b)
  gate.resolve()
  await update
  assert.deepEqual(feed.view().videos.map(v => v.channelId), [b])
  assert.equal(feed.view().stories.length, 1)
})

test('headlines only locate articles, unrelated previews and stale reports stay out of the evidence', async t => {
  const page = 'https://www.ansa.it/2025/06/08/porto-genova.html'
  const body = 'È stato riaperto il porto di Genova dopo la conclusione dei lavori.'
  let reads = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('italia_rss.xml')) {
      const row = link => '<item><title>Porto di Genova</title><link>' + link + '</link></item>'
      return new Response('<rss>' + row(page) + row(page.replace('2025', '2020')) + row(page.replace('.html', '-2.html')) + '</rss>')
    }
    if (url.includes('.html')) reads++
    if (url === page) return new Response('<article><p>Anteprima</p></article><article class="detail-article"><p>' + body + '</p></article>')
    return new Response('')
  })
  const lookup = reportLookup(published)
  const [article, extra] = await lookup({ query: 'porto Genova', topic: 'Genoa port' }, [], body)
  assert.equal(article.url, page)
  assert.equal(article.text, body)
  assert.equal(extra, undefined)
  assert.equal(reads, 2)
})

test('temporary verification and grouping errors leave readable stories, then recover on refresh', async () => {
  let tries = 0
  const feed = fixture({
    analyze: async () => ({ ...value, pending: !tries++ }),
    group: async () => {
      if (tries === 1) throw new Error('model busy')
      return []
    }
  })()
  await feed.add(a)
  await feed.refresh()
  assert.equal(feed.view().stories.length, 1)
  assert.ok(feed.view().videos[0].retry)
  assert.ok(feed.view().groupingError)
  await feed.refresh(true)
  assert.equal(feed.view().videos[0].retry, undefined)
  assert.equal(feed.view().groupingError, false)
  assert.equal(tries, 2)
})
