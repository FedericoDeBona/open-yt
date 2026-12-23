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

test('the editor sees no source identifiers and can merge passages within and across recordings', async () => {
  const videos = [{ ...video, parts: [first, { ...first, title: 'Secondo' }] }, { ...video, ...value, id: 'b1234567890' }]
  const generate = async (_, data) => {
    assert.ok(!JSON.stringify(data).includes(video.id))
    assert.ok(!JSON.stringify(data).includes('YouTube'))
    if (data.passages) return { groups: [
      { section: 'Economia', ids: [0, 1, 1, 2, 11] }, { section: 'Repeat', ids: [0, 1] }
    ] }
    if (data.index) return { checks: [] }
    assert.equal(data.articles[0].notes.length, 3)
    return { articles: [{ id: 0, title: 'Genova apre il porto', summary: 'La città inaugura il porto.',
      tags: ['Genova', 'Genova', 'Economia', 'https://fake'] }] }
  }
  const groups = await groupStories(videos, [], generate)
  assert.equal(groups.length, 1)
  const [story] = stories(videos, groups)
  assert.equal(story.title, 'Genova apre il porto')
  assert.equal(story.summary, 'La città inaugura il porto.')
  assert.deepEqual(story.tags, ['Genova'])
  assert.equal(story.section, 'Economia')
  assert.equal(story.parts.length, 3)
  assert.equal(stories(videos.slice(0, 1), groups).length, 2)
  assert.equal(stories(videos.slice(0, 1), groups, true).length, 0)
  assert.deepEqual(await groupStories([], [], assert.fail), [])
  assert.deepEqual(await groupStories(videos, groups, async (_, data) => {
    assert.ok(data.passages || data.index)
    return generate(_, data)
  }), groups)
})

test('one timestamp can cover unrelated headlines, with the claim only under the matching story', async () => {
  const check = { claim: 'La squadra vince il torneo', verdict: 'unknown', evidence: [] }
  const part = { ...first, summary: 'A Genova apre il porto. I lavori sono finiti. La squadra vince il torneo.', check }
  const videos = [{ ...video, parts: [part] }]
  const groups = await groupStories(videos, [], async (_, data) => {
    if (data.passages) return { groups: [
      { section: 'Economia', ids: [0, 1] }, { section: 'Sport', ids: [2] }
    ] }
    return { articles: [
      { id: 1, title: 'Vittoria', tags: ['Torneo'], summary: 'La squadra ha vinto.' },
      { id: 0, title: 'Apertura', tags: ['Genova'], summary: 'Sono finiti i lavori al porto.' }
    ] }
  })
  const [economy, sport] = stories(videos, groups)
  assert.equal(economy.parts.length, 1)
  assert.equal(economy.parts[0].summary, 'A Genova apre il porto. I lavori sono finiti.')
  assert.equal(economy.parts[0].check, undefined)
  assert.equal(sport.title, 'Vittoria')
  assert.deepEqual(sport.parts[0].check, check)
  assert.equal(sport.parts[0].start, economy.parts[0].start)
  assert.equal(sport.parts[0].videoId, video.id)
})

test('an unrelated pair is split before writing, with only the missing article retried', async () => {
  const part = { ...first, summary: 'A Genova apre il porto, mentre Milano inaugura una biblioteca.' }
  const videos = [{ ...video, parts: [part] }]
  let calls = 0
  const groups = await groupStories(videos, [], async (_, data) => {
    if (data.passages) return { groups: [{ section: 'Italia', ids: [0, 1] }] }
    if (data.index) return { checks: [{ id: 0, separa: true, legame: 'Due fatti in città diverse' }] }
    assert.equal(data.articles.length, calls ? 1 : 2)
    const id = calls++
    const { notes } = data.articles.find(a => a.id === id)
    return { articles: [{ id, title: notes[0].text, summary: notes[0].text }] }
  })
  assert.equal(calls, 2)
  assert.equal(groups.length, 2)
  assert.match(groups[1].title, /Milano/)
})

test('a saved edition is prepared from existing notes without downloading the videos again', async () => {
  const saved = { channels: [{ id: a, attempt: published }], videos: [{ ...video, ...value }], revision: 1, groups: [] }
  const feed = createBriefing({ load: () => saved, persist: () => {}, account: () => ({}), now: () => published,
    uploads: assert.fail, analyze: assert.fail, group: async () => [{
      section: 'Economia', title: 'Genova apre il porto', summary: 'Il porto riapre.', tags: ['Genova'], keys: [video.id + '.0.0']
    }] })
  await feed.refresh()
  assert.equal(feed.view().stories[0].section, 'Economia')
  assert.equal(saved.edited, true)
})

function fixture(overrides = {}) {
  let saved
  const settings = { account: () => ({}), now: () => published, resolve: async id => ({ id, name: id }),
    load: () => structuredClone(saved), persist: (_, data) => { saved = structuredClone(data) },
    uploads: async () => [video], analyze: async () => value, group: async () => [], ...overrides }
  return () => createBriefing(settings)
}

test('first scan covers 48 hours, scheduled scans deduplicate across restarts and pick up new IDs', async () => {
  let time = published, calls = 0
  const list = [0, 0.1, 0.5, 1, 1.8, 3, 10].map(i => ({ ...video, id: String(i), published: published - i * 86400000 }))
  const open = fixture({ now: () => time, uploads: async () => list, analyze: async () => { calls++; return value } })
  let feed = open()
  await Promise.all([feed.add(a), feed.add(a)])
  await feed.refresh()
  assert.equal(calls, 5)
  assert.equal(feed.view().channels.length, 1)
  assert.equal(feed.view().channels[0].seen, undefined)
  assert.equal(feed.view(String(feed.view().revision)).stories, undefined)
  feed = open()
  list.unshift({ ...video, id: 'new' })
  await feed.refresh()
  assert.equal(calls, 5)
  time += 75 * 60000
  await feed.refresh()
  await feed.refresh(true)
  assert.equal(calls, 6)
  assert.equal(feed.view().stories.length, 6)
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

test('headlines can share a clickable label across sections without sharing their sources', async () => {
  const parts = Array.from({ length: 6 }, (_, id) => ({ ...first, summary: 'Testo ' + id }))
  const groups = await groupStories([{ ...video, parts }], [], async (_, data) => {
    if (data.passages) return { groups: data.passages.map(({ id }) => ({ section: 'Cronaca', ids: [id] })) }
    if (data.articles) return { articles: data.articles.map(({ id }) => ({ id, title: 'Titolo ' + id, tags: ['Porto'], summary: 'Sintesi' })) }
    assert.deepEqual(data.titles[0], { id: 0, title: 'Titolo 0' })
    return { sections: [{ name: 'Economia', ids: [1] }], labels: [
      { name: 'Genova', ids: [0, 1] }, { name: 'Scarto', ids: [1, 1, 99] }, { name: 'Coppa 2006', ids: [0, 1] }
    ] }
  })
  assert.equal(groups[0].section, 'Cronaca')
  assert.equal(groups[1].section, 'Economia')
  assert.deepEqual(groups[0].tags, ['Genova', 'Porto'])
  assert.deepEqual(groups[1].tags, groups[0].tags)
  assert.notDeepEqual(groups[1].keys, groups[0].keys)
})

test('all batches of passages meet the existing events and reuse untouched articles', async () => {
  const videos = Array.from({ length: 222 }, (_, i) => ({
    ...video, id: 'clip' + i, parts: [{ ...first, summary: 'Passaggio ' + i }]
  }))
  const archived = [220, 221].map(i => ({ title: 'Articolo ' + i, section: 'Cronaca', summary: 'Testo',
    keys: ['clip' + i + '.0.0'], eventId: 'storia' + i, published }))
  const seen = new Set()
  const result = await groupStories(videos, archived, async (_, data) => {
    if (data.passages) {
      for (const p of data.passages) seen.add(p.appunto)
      return { groups: [{ section: 'Cronaca', ids: data.passages.map(p => p.id) }] }
    }
    if (data.index) return { checks: [] }
    if (data.nuovi) return { matches: [{ id: 'N0', events: ['A1', 'A0'] }] }
    if (data.confronti) {
      assert.equal(data.confronti.length, 2)
      assert.ok(!JSON.stringify(data.confronti).includes('A0'))
      return { checks: [{ id: 0, stesso: true }, { id: 1, stesso: false }] }
    }
    assert.equal(data.articles.length, 1)
    assert.equal(data.articles[0].notes.length, 221)
    return { articles: [{ id: 0, title: 'Cronaca', summary: 'Aggiornamenti', tags: [] }] }
  })
  assert.equal(seen.size, 220)
  assert.equal(result.length, 2)
  assert.equal(result[1].eventId, 'storia221')
  assert.equal(new Set(result.flatMap(r => r.keys)).size, 222)
  assert.deepEqual(result[0], archived[0])
  assert.deepEqual(await groupStories(videos, result, assert.fail), result)
})
