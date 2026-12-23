import test from 'node:test'
import assert from 'node:assert/strict'
import { chapters, buildHighlights, selectClips, groupHighlights } from '../src/news-highlights.js'
import { makeEdition } from '../src/news.js'
import { sameEvent } from '../src/news-feed.js'
import { clipReferences } from '../public/news.js'
import { deskItems, newsLead } from '../public/news-model.js'

const text = 'Thanks to our sponsor AdBot.\n00:00 Intro\n1:05 Aurora 3\n02:00 AdBot\n02:50 Nebula\n02:50 duplicate\n01:30 old\n12:00 end'
const video = { id: 'm0delDEMO12', title: 'AI news', duration: 600, author: 'A' }
const prefs = { international: true, interests: 'ia', exclude: 'Sport, gossip' }
const quote = 'Aurora can now turn text into music'
const sources = [{ url: 'https://blog.google/news/aurora', title: 'Aurora 3', text: quote }]
const demo = 'Aurora publishes its first track recorded in Rome'
const cues = [[0, 'Intro'], [65, quote], [75, demo], [100, demo], [130, 'Look at this new sponsor'], [185, 'Nebula can generate this avatar from a sketch']]
const data = { text, chapters: chapters(text, video.duration), duration: video.duration, sources, cues }
const row = { model: 'Aurora 3', novelty: 'Crea brani da un testo.', start: 75, source: 0, quote, evidence: demo }
const chapter = { ...row, start: 65, evidence: quote }
const other = { model: 'Nebula', start: 185, evidence: cues.at(-1)[1], novelty: 'Genera un avatar.' }
const clips = (...rows) => selectClips(rows, data, prefs, [])

test('One recap retains distinct models with evidence grounded in the right chapter', () => {
  assert.deepEqual(data.chapters.map(c => c[0]), [0, 65, 120, 170])
  const list = clips({ ...row, start: 100, end: 150 }, row, other)
  assert.deepEqual(list.map(c => [c.model, c.start]), [['Aurora 3', 100], ['Nebula', 185]])
  assert.equal(list[0].source.quote, quote)
  assert.equal(list[1].source, undefined)
  assert.equal(clips(row, row).length, 1)
  const wrong = { ...sources[0], title: 'Aurora 2' }
  assert.equal(selectClips([row], { ...data, sources: [wrong] }, prefs, [])[0].source, undefined)
  assert.deepEqual(clips(chapter, other).map(c => c.start), [65, 185])
})

test('Rejects guessed times, wrong models, ungrounded chapters, promotions and excluded topics', () => {
  for (const change of [{ start: 0 }, { start: 73 }, { start: 130 }, { start: 120 }, { start: 595 },
    { evidence: 'not said in the video' }, { model: 'Unrelated' }, { novelty: 'Calcio' }, { detail: 'Calcio' }]) {
    assert.deepEqual(clips({ ...row, ...change }), [])
  }
  assert.deepEqual(selectClips([chapter], { ...data, cues: [] }, prefs, []), [])
  assert.deepEqual(clips({ ...chapter, evidence: '', source: -1 }), [])
  assert.deepEqual(selectClips([{ ...row, evidence: 'Aurora presenta una nuova offerta dello sponsor' }], { ...data, cues: [[75, 'Aurora presenta una nuova offerta dello sponsor']] }, prefs, []), [])
  assert.deepEqual(selectClips([row], data, prefs, [{ action: 'hide', topic: 'Aurora' }]), [])
})

test('Grounded demo actions alone are not news, while launches and distinct capabilities survive', () => {
  const result = selectClips([
    { ...row, focus: 'esempio', feature: 'Aurora registra un brano a Roma' },
    { ...chapter, focus: 'lancio', feature: 'Arriva Aurora 3 per creare musica da un testo' },
    { ...other, focus: 'funzione', feature: 'Nebula crea avatar a partire da un disegno' }
  ], { ...data, tagged: true }, prefs, [])
  assert.equal(result.length, 2)
  assert.equal(result[0].launch, true)
  assert.equal(result[1].launch, undefined)
  assert.equal(result[1].headline, 'Nebula crea avatar a partire da un disegno')
})

const roundup = { topic: 'Novità', category: 'AI e tech', english: ['Recent releases'], italian: ['Rassegne'] }
const second = { id: 'm0delDEMO13', title: 'Two new releases', duration: 720, author: 'B' }
const third = { id: 'm0delDEMO14', title: 'Other video', duration: 800, author: 'C' }

test('One short interest drives planning, title selection, full transcripts and comparison across different channels', async () => {
  const calls = [], transcribed = []
  const edition = await makeEdition({
    settings: prefs, feed: async () => ({}), index: async () => async () => [],
    search: async (...args) => { calls.push(args); return args[2] ? [video, second, third] : [] },
    account: { transcript: async id => {
      transcribed.push(id)
      return { cues: Array.from({ length: 600 }, (_, start) => ({ start,
        text: start === 65 ? quote : start === 75 ? demo : start === 185 ? other.evidence : 'other' })) }
    } },
    describe: async () => ({ text, links: [] }), documents: async () => sources,
    ai: { generate: async (_, input) => {
      if (input.items) return { decisions: [{ id: 0, keep: true }] }
      if (input.titles) {
        assert.equal(input.titles.length, 3)
        assert.equal(input.titles[0].cues, undefined)
        assert.deepEqual(transcribed, [])
        return { selected: [video, second, video, { title: 'Never offered' }] }
      }
      if (input.videos) {
        assert.equal(input.videos.length, 2)
        assert.deepEqual(input.videos[1].cues[75], [75, demo])
        return { clips: [{ ...chapter, video: 0 }, { ...other, video: 0 }, { ...row, video: 1 }, { ...other, video: 9 }] }
      }
      if (input.findings) {
        assert.equal(input.findings.length, 3)
        const best = input.findings.find(f => f.model === row.model && f.video === second.id)
        const next = input.findings.find(f => f.model === other.model)
        return { stories: [{ best: best.id, related: [99] }, { best: next.id, related: [] }] }
      }
      assert.equal(input.interests, 'ia')
      return { roundup }
    } }
  })
  assert.deepEqual(calls, [['Recent releases', true, true], ['Rassegne', false, true]])
  assert.deepEqual(transcribed, [video.id, second.id])
  const article = edition.articles.find(a => a.category === 'AI e tech')
  assert.equal(article.compared, 2)
  assert.equal(article.transcribed, 2)
  assert.equal(article.clips.length, 2)
  assert.equal(article.clip, undefined)
  assert.equal(article.clips[0].start, undefined)
  assert.deepEqual(article.clips.map(c => c.videoId), [second.id, video.id])
  assert.equal(article.clips[0].videoIds.length, 2)
  assert.equal(article.videos[0].id, second.id)
  assert.equal(article.sources[0].url, sources[0].url)
  assert.equal(article.videos[0].cues, undefined)
  assert.equal(sameEvent(article, { title: 'Aurora', videos: [], sources }), false)
})

test('A long transcript spans smaller batches with overlap and a failed batch cannot hide later speech', async () => {
  const starts = []
  const spoken = 'Nebula can generate this avatar from a sketch'
  const long = { ...video, duration: 1200 }
  const result = await buildHighlights({
    roundup: { ...roundup, queries: [['q', true]] }, prefs, rules: [], previous: [], now: Date.now(),
    search: async () => [long],
    account: { transcript: async () => ({ cues: Array.from({ length: 1200 }, (_, start) => ({
      start, text: start === 1100 ? spoken : 'The speaker continues the presentation.'
    })) }) },
    describe: async () => ({ text: '', links: [] }), documents: async () => [], lookup: async () => [],
    ai: { generate: async (_, input) => {
      if (input.titles) return { selected: input.titles }
      if (input.findings) return { stories: [{ best: 0 }] }
      const { cues } = input.videos[0]
      starts.push(cues.map(([start]) => start))
      if (cues[0][0] === 0) throw Error('engine unavailable')
      return { clips: cues.some(([t]) => t === 1100)
        ? [{ ...other, video: 0, start: 1100, end: 1120, evidence: spoken, demo: '' }] : [] }
    } }
  })
  assert.ok(starts.length > 1)
  assert.equal(new Set(starts.flat()).size, 1200)
  assert.ok(starts[1][0] < starts[0].at(-1))
  assert.equal(result.clips.length, 1)
  assert.equal(result.incomplete, true)
  assert.equal(result.clips[0].model, 'Nebula')
  assert.equal(result.clips[0].start, undefined)
})

test('Section assignments cannot replace, omit, duplicate or move grounded clips', async () => {
  const original = Array.from({ length: 5 }, (_, id) => ({ model: 'Subject ' + id, label: 'News ' + id,
    videoId: 'public_ID-' + id, start: 10 * id, end: 10 * id + 8, section: 'In corso' }))
  const ai = { generate: async (_, data) => {
    assert.equal(data.headlines.length, 5)
    assert.equal(data.headlines[0].videoId, undefined)
    return { assignments: [
      { id: 2, section: 'Nuova missione' }, { id: 0, section: 'nuova missione', start: 99 },
      { id: 0, section: 'Secondo titolo' }, { id: 9, section: 'Altro' },
      { id: 1, section: 'https://example.com' }, { id: 3, section: 'Calcio' }, { id: 4, section: 'Ricerca' }
    ] }
  } }
  const grouped = await groupHighlights(ai, original, 'Ricerca', prefs, [])
  assert.deepEqual(grouped.map(c => c.section), ['Nuova missione', '', 'Nuova missione', '', ''])
  assert.deepEqual(grouped.map(c => ({ ...c, section: 'In corso' })), original)
  assert.equal(await groupHighlights({ generate: async () => { throw Error('offline') } }, original, 'Tag', prefs, []), original)
})

test('One event retains different headlines, per-video citations, secondary mentions and every verified URL', async () => {
  const fourth = { ...third, id: 'm0delDEMO15', author: 'A' }
  const sources = ['one', 'two'].map(host => ({ title: 'Aurora', url: 'https://' + host + '.it/',
    text: 'Aurora pubblica nuove immagini della Luna a colori' }))
  const notes = new Map([
    [video.id, [[14, 'Aurora pubblica nuove immagini della Luna a colori']]],
    [second.id, [[45, 'La sonda Aurora ha diffuso nuove fotografie della Luna']]],
    [third.id, [[33, 'Sono disponibili le prime foto della Luna scattate da Aurora']]],
    [fourth.id, [[87, 'Aurora avvia le prove per il rientro sulla Terra']]]
  ])
  const result = await buildHighlights({
    roundup: { ...roundup, candidates: [video, second, third, fourth] }, prefs, rules: [], previous: [], now: 1,
    search: async () => [], account: { transcript: async id => ({ notes: notes.get(id) }) },
    documents: async () => sources, lookup: async () => [], ai: { generate: async (_, data) => {
      if (data.findings) return { stories: [
        { best: 2, related: [] },
        { best: 0, related: [1, 1, data.mentions[0].id, 999] }
      ] }
      if (data.headlines) return { assignments: [] }
      const headlines = ['Aurora fotografa la Luna', 'Nuovi scatti lunari della sonda', '', 'Iniziano le prove di rientro']
      return { clips: data.videos.filter(v => v.video !== 2).map(({ video, notes: [[start, evidence]] }) => ({
        video, model: 'Aurora', feature: headlines[video], novelty: evidence, start, end: start + 12,
        evidence, demo: '', source: video, quote: sources[video]?.text
      })) }
    } }
  })
  assert.equal(result.clips.length, 2)
  const [reentry, images] = result.clips
  assert.deepEqual(images.videoIds, [video.id, second.id, third.id])
  assert.deepEqual(reentry.videoIds, [fourth.id])
  const refs = clipReferences(result, images)
  assert.equal(refs.channels, 3)
  assert.ok(images.passages.every(p => p.start === undefined))
  assert.deepEqual(refs.sources.map(s => s.url), sources.map(s => s.url))
  assert.equal(clipReferences(result, reentry).sources.length, 0)
  assert.equal(result.sources.length, 2)
  assert.ok(!JSON.stringify(result).includes('Sono disponibili le prime foto'))
})

test('Generic words shared by unrelated products cannot inflate the source count', async () => {
  const notes = new Map([
    [video.id, [[10, 'Aurora introduce una chat per coordinare i nuovi progetti in beta']]],
    [second.id, [[20, 'Nebula permette di creare nuovi progetti con una chat in beta']]],
    [third.id, [[30, 'Arrivano anche nuovi progetti con una chat in beta per Vega']]]
  ])
  const result = await buildHighlights({
    roundup: { ...roundup, candidates: [video, second, third] }, prefs, rules: [], previous: [], now: 1,
    search: async () => [], account: { transcript: async id => ({ notes: notes.get(id) }) },
    documents: async () => [], lookup: async () => [], ai: { generate: async (_, data) => {
      if (data.findings) return { stories: [{ best: 0, related: [1, data.mentions[0].id] }] }
      if (data.headlines) return { assignments: [] }
      return { clips: data.videos.filter(v => v.video !== 2).map(({ video, notes: [[start, evidence]] }) => ({
        video, model: video ? 'Nebula' : 'Aurora', feature: evidence, novelty: evidence, start, evidence
      })) }
    } }
  })
  assert.deepEqual(result.clips.map(c => c.videoIds), [[video.id], [second.id]])
})

const aiTag = { name: 'Modelli', theme: 'IA' }
const day = 86400000
async function releaseRecap({ previous = [], now = day, compare = [], release = true, model = 'Aurora 3' } = {}) {
  const notes = new Map([
    [video.id, [[10, model + ' introduce nuovi limiti per i progetti di ricerca']]],
    [second.id, [[15, model + ' è disponibile da oggi per i progetti di ricerca']]]
  ])
  return buildHighlights({
    roundup: { topic: aiTag.name, category: aiTag.theme, candidates: [video, second] }, prefs, rules: [], previous, now,
    search: async () => [], account: { transcript: async id => ({ notes: notes.get(id) }) },
    documents: async () => [], lookup: async () => [], ai: { generate: async (_, data) => {
      if (data.findings) return { stories: [{ best: 0, related: compare }] }
      if (data.headlines) return { assignments: [] }
      return { clips: data.videos.filter(v => !v.video || release).map(({ video, notes: [[start, evidence]] }) => ({
        video, model, focus: video ? 'lancio' : 'altro', feature: evidence, novelty: evidence, start, evidence
      })) }
    } }
  })
}

test('A launch survives comparison even when omitted or wrongly merged into a follow-up', async () => {
  for (const compare of [[], [1]]) {
    const story = await releaseRecap({ compare })
    const items = deskItems(story, aiTag)
    assert.equal(items.length, 1)
    assert.equal(items[0].parts.length, 2)
    const part = items[0].parts.find(p => p.clip.launch)
    assert.deepEqual(part.videos, [second])
    assert.deepEqual(items[0].parts.find(p => p !== part).videos, [video])
  }
})

test('A refresh keeps the matching release for one week without renewing its age or mixing versions', async () => {
  const previous = [{ ...await releaseRecap(), fetched: day }]
  const next = await releaseRecap({ previous, now: 2 * day, release: false })
  const { part } = newsLead(deskItems(next, aiTag)[0])
  assert.equal(part.clip.launch, true)
  assert.equal(part.published, day)
  assert.deepEqual(part.videos, [second])
  assert.equal(part.clip.imageTime, 15)
  const newer = await releaseRecap({ previous, now: 2 * day, release: false, model: 'Aurora 4' })
  assert.equal(newer.clips.length, 1)
  const expired = await releaseRecap({ previous: [{ ...next, fetched: 2 * day }], now: 8 * day, release: false })
  assert.equal(expired.clips.length, 1)
  assert.equal(expired.clips[0].launch, undefined)
})

test('A more widely covered follow-up cannot push its release past the shortlist cutoff', async () => {
  const sources = ['one', 'two'].map(host => ({ url: 'https://' + host + '.it/news' }))
  const findings = Array.from({ length: 16 }, (_, i) => ({
    model: (i ? 'Altro ' + i : 'Aurora 3') + ' · Risultati', headline: 'Risultati ' + i, label: 'Risultati ' + i, sources
  }))
  const story = await buildHighlights({
    roundup: { topic: aiTag.name, category: aiTag.theme, candidates: [video] },
    prefs, rules: [], previous: [], now: day, search: async () => [], web: Promise.resolve(findings),
    account: { transcript: async () => ({ cues: [{ start: 65, text: quote }] }) },
    documents: async () => [], lookup: async () => [], ai: { generate: async (_, data) => {
      if (data.findings) return { stories: findings.map((_, i) => ({ best: i + 1 })) }
      if (data.headlines) return { assignments: [] }
      return { clips: [{ ...chapter, video: 0, focus: 'lancio', feature: 'Esce Aurora 3' }] }
    } }
  })
  const items = deskItems(story, aiTag)
  assert.equal(items.length, 16)
  assert.equal(newsLead(items[0]).part.title, 'Risultati 0')
  assert.equal(items[0].parts[1].title, 'Esce Aurora 3')
  assert.equal(items[0].parts.length, 2)
})

test('A recent official model release survives a complete change in search results without gaining a new date', async () => {
  const sources = [{ url: 'https://www.anthropic.com/news/model', quote: 'We are releasing a new version of Claude' }]
  const official = { model: 'Claude Opus 5.6', label: 'Nuova versione', launch: true, sources, videoIds: [], publishedAt: day }
  const previous = [{ topic: aiTag.name, clips: [official], fetched: 2 * day }]
  const fresh = await releaseRecap({ previous, now: 3 * day, release: false })
  const kept = fresh.clips.find(c => c.launch)
  assert.equal(kept.model, official.model)
  assert.deepEqual(kept.sources, sources)
  assert.equal(kept.publishedAt, day)
  const expired = await releaseRecap({ previous: [{ ...fresh, fetched: 3 * day }], now: 8 * day, release: false })
  assert.ok(!expired.clips.some(c => c.launch))
})
