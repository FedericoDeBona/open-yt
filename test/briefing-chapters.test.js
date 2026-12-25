import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeVideo } from '../src/briefing-analysis.js'
import { chapterContext, chapterFor, chapterVersion, newsChapters, chapterSpellings, applySpellings } from '../src/briefing-chapters.js'
import { createBriefing } from '../src/briefing.js'

const published = Date.UTC(2026, 11, 5)
const video = { id: 'a1234567890', duration: 150, published, title: 'Rassegna', channelId: 'UC' + 'a'.repeat(22) }
const details = { chapters: [{ start: 0, title: 'Apertura' }, { start: 10, title: 'VeloKit' }, { start: 90, title: 'Domande' }] }
const chapters = newsChapters(details, video.duration)
const note = { start: 11, title: 'Vello Kit apre il codice', summary: 'Vello Kit pubblica il codice del progetto.' }
const askGuide = async () => 'CLICKBAIT|assente|Preciso BREVE|Software TEMA|Software|Nuova licenza|0:11 Codice FATTO|0:11|' + note.summary

test('prefer native chapters, accept ordered description timestamps and reject broken ranges', () => {
  const description = 'Introduzione\n0:00 Inizio\n01:23 - Discussione\n1:00:29 — Domande'
  assert.deepEqual(newsChapters({ ...details, description }, 150), chapters)
  assert.deepEqual(newsChapters({ description }, 4000), [
    { start: 0, end: 83, title: 'Inizio' }, { start: 83, end: 3629, title: 'Discussione' },
    { start: 3629, end: 4000, title: 'Domande' }
  ])
  for (const bad of [[], [null], [details.chapters[0], null], details.chapters.slice(1),
    details.chapters.toReversed(), [...details.chapters, { start: 90, title: 'Ripetuto' }]]) {
    assert.deepEqual(newsChapters({ chapters: bad }, 150), [])
  }
  assert.deepEqual(newsChapters(details, 90), [])
  assert.deepEqual(newsChapters({ description: '0:00 Via\n0:11 https://example.com' }, 150), [])
  assert.deepEqual(chapterContext(chapters, [[9, 'prima']]), chapters.slice(0, 2))
  assert.deepEqual(chapterContext(chapters, [[90, 'poi']]), [chapters[2]])
})

test('guide and captions receive chapter context, but no chapter-only timestamp or check', async () => {
  for (const guide of [true, false]) {
    const account = { askGuide: guide ? askGuide : async () => '', transcript: async () => null }
    let reads = 0
    const result = await analyzeVideo(account, video, {
      details: () => { reads++; return details },
      fallback: async () => ({ cues: [{ start: 11, text: note.summary }], provider: 'Apify' })
    }, () => {}, async (_, { capitoli, lines }) => {
      assert.deepEqual(capitoli, chapters.slice(1))
      assert.ok(lines.every(([time, text]) => time === 11 && !text.includes('VeloKit')))
      return { parts: [{ ...note, start: 10 }, { ...note, check: { verdict: 'confirmed' } }] }
    }, assert.fail)
    assert.equal(reads, 1)
    assert.equal(result.chapterReviewed, chapterVersion)
    assert.deepEqual(result.parts, [{ ...note, chapter: chapters[1] }])
  }
})

test('resume the same YouTube guide with its chapter snapshot, tolerate unavailable metadata', async () => {
  let extraction
  await assert.rejects(analyzeVideo({ askGuide }, video, {
    details: () => details, saveExtraction: partial => { extraction = partial }
  }, () => {}, async () => { throw Error('busy') }), /busy/)
  assert.deepEqual(extraction.chapters, chapters)
  const result = await analyzeVideo({ askGuide: assert.fail }, { ...video, extraction }, { details: assert.fail },
    () => {}, async (_, data) => {
      assert.deepEqual(data.capitoli, chapters.slice(1))
      return { parts: [note] }
    })
  assert.equal(result.parts[0].chapter.title, 'VeloKit')
  const offline = await analyzeVideo({ askGuide }, video, { details: async () => { throw Error() } },
    () => {}, async (_, data) => {
      assert.equal(data.capitoli, undefined)
      return { parts: [note] }
    })
  assert.deepEqual(offline.parts, [note])
  assert.equal(offline.chapterReviewed, undefined)
})

test('only replace intact, scoped names, keeping timestamps, claims under review and event IDs', async () => {
  const record = { ...video, parts: [{ ...note, evidenceVersion: 2, check: { verdict: 'unknown', claim: note.summary } },
    { ...note, check: { verdict: 'confirmed', claim: note.summary } }, { ...note, aside: true }] }
  const link = { start: 8, href: 'https://example.com/velokit/' }
  const changes = await chapterSpellings(record, chapters, { description: 'VeloKit https://example.com/velokit/', descriptionLinks: [link] }, async (_, data) => {
    assert.equal(data.proposte.length, 1)
    assert.ok(data.proposte[0].nomeAncheNelLinkDelProgetto)
    assert.ok(!JSON.stringify(data).includes('example.com'))
    return { decisioni: [{ id: 0, stessoSoggetto: true, to: 'Injected' }, { id: 8, stessoSoggetto: true }] }
  })
  const groups = [0, 1].map(i => ({ ...note, keys: [video.id + '.' + i + '.0'], eventId: 'e' + i,
    tags: ['Vello Kit'], cover: {}, index: {}, insights: [{ title: 'Cosa fa Vello Kit?', text: note.summary }] }))
  applySpellings(record, groups, changes)
  assert.equal(groups[0].title, 'VeloKit apre il codice')
  assert.equal(groups[0].insights[0].title, 'Cosa fa VeloKit?')
  assert.equal(groups[0].eventId, 'e0')
  assert.equal(groups[0].cover, undefined)
  assert.equal(groups[1].title, note.title)
  assert.equal(record.parts[0].start, 11)
  assert.equal(record.parts[0].check.claim, 'VeloKit pubblica il codice del progetto.')
  assert.equal(record.parts[0].evidenceVersion, undefined)
  assert.equal(record.parts[1].check.claim, note.summary)
  assert.equal(record.parts[2].title, note.title)
  const reject = async () => ({ decisioni: [{ id: 0, stessoSoggetto: 'true' }] })
  assert.deepEqual(await chapterSpellings({ parts: [note] }, chapters, {}, reject), [])
  assert.deepEqual(await chapterSpellings({ parts: [note] }, [{ ...chapters[1], title: 'VeloKit 2' }], {}, assert.fail), [])
})

test('idle recovery retries busy models and persists corrections once without changing freshness', async () => {
  let time = published + 1000, attempts = 0
  const channel = { id: video.channelId, name: 'Channel', attempt: published, initialScanDone: true }
  const state = { revision: 1, edited: true, channels: [channel], videos: [{ ...video, parts: [{ ...note }] }],
    groups: [{ ...note, keys: [video.id + '.0.0'], cachedAt: published, tags: [], section: 'Tecnologia' }] }
  const engine = createBriefing({
    now: () => time, load: () => state, persist: () => {}, account: () => ({}), confirm: async () => true,
    transcripts: { details: () => details }, uploads: assert.fail, analyze: assert.fail, group: assert.fail,
    spelling: async () => {
      if (!attempts++) throw Object.assign(Error(), { status: 429 })
      return [{ part: 0, from: 'Vello Kit', to: 'VeloKit' }]
    }
  })
  await engine.refresh()
  await engine.refresh()
  assert.equal(attempts, 1)
  time += 60_001
  await engine.refresh()
  await engine.refresh()
  assert.equal(attempts, 2)
  assert.equal(state.groups[0].cachedAt, published)
  assert.equal(state.videos[0].chapterReviewed, chapterVersion)
  assert.equal(engine.view().videos[0].chapterReviewed, undefined)
  assert.equal(engine.view().stories[0].title, 'VeloKit apre il codice')
})

test('resolve a leading cue by literal heading without moving it or matching substrings', () => {
  const cue = { ...note, start: 9, title: 'VeloKit apre il codice' }
  assert.equal(chapterFor(chapters, cue), chapters[1])
  assert.equal(cue.start, 9)
  assert.equal(chapterFor(chapters, { ...cue, title: 'VeloKitPro apre il codice' }), chapters[0])
  assert.equal(chapterFor(chapters, { ...cue, title: 'Apertura di VeloKit' }), chapters[0])
})

test('vowel corrections need an active chapter and matching resource label and path', async () => {
  const href = 'https://example.org/velokit'
  const info = { description: 'VeloKit ' + href, descriptionLinks: [{ start: 8, href }] }
  const cue = { start: 11, title: 'VilaKit annuncia', summary: 'VilaKit annuncia il rilascio.' }
  const model = async () => ({ decisioni: [] })
  const record = { parts: [cue] }
  const changes = await chapterSpellings(record, chapters, info, assert.fail)
  assert.equal(changes[0].to, 'VeloKit')
  assert.deepEqual(await chapterSpellings(record, chapters, { ...info, description: 'Risorsa ' + href }, model), [])
  assert.deepEqual(await chapterSpellings(record, chapters, { ...info, descriptionLinks: [] }, model), [])
  assert.deepEqual(await chapterSpellings({ parts: [{ ...cue, start: 9 }] }, chapters, info, model), [])
})
