import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBriefing } from '../src/briefing.js'
import { notesFor, reconcileHeadlines, reviewVersion } from '../src/briefing-analysis.js'
import { coherentFeature, isBulletin, reviewFormat } from '../src/briefing-format.js'
import { lifetime } from '../src/briefing-memory.js'
import { edition } from '../public/briefing-model.js'

const now = Date.UTC(2026, 11, 24)
const channel = { id: 'UC' + 'a'.repeat(22), name: 'Redazione', attempt: now, checked: now }
const video = { id: 'documentary', channelId: channel.id, published: now - 100, title: 'La storia del Natale', parts: [
  { title: 'Regali', summary: 'Cresce la spesa per i regali. Si acquistano decorazioni.', start: 5,
    check: { claim: 'Cresce la spesa', verdict: 'unknown', evidence: [] } },
  { title: 'Il 25 dicembre', summary: 'Le origini della data sono incerte.', start: 100 },
  { title: 'Le tradizioni', summary: 'Cambiano i festeggiamenti.', start: 200 }
] }
const outline = { formato: 'approfondimento', scarti: [], titolo: 'Come cambia il Natale', sintesi: 'Le origini e il mercato dei regali.',
  categoria: 'Cultura', soggetto: 'Natale', capitoli: [{ titolo: 'Origini', ids: [1, '2'] }, { titolo: 'Economia', ids: [0] }] }
const groups = v => v.parts.map(({ title, summary }, i) => {
  const keys = notesFor([v]).filter(n => n.source === v.id + '.' + i).map(n => n.key)
  return { title, summary, keys, eventId: keys[0], published: v.published, section: 'Società', tags: [], reconciled: reviewVersion }
})

function fixture(v, options, articles = groups(v)) {
  let time = now
  let saved = { edited: true, revision: 1, groups: articles, videos: [v], channels: [channel] }
  const open = () => createBriefing({ load: () => structuredClone(saved), persist: (_, s) => { saved = structuredClone(s) },
    now: () => time, account: () => ({}), uploads: async () => [], ...options })
  return { open, advance: ms => { time += ms } }
}

test('replaces cached fragments with one feature, preserves passage checks, playback and expiry across restart', async () => {
  let calls = 0
  const store = fixture(video, { format: v => reviewFormat(v, async (_, input) => {
    calls++
    assert.equal(input.appunti.length, 3)
    return outline
  }) })
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().editing, false)
  const reopened = store.open()
  await reopened.refresh()
  const items = edition(reopened.view())
  assert.equal(calls, 1)
  assert.equal(items.length, 1)
  const [story] = items
  assert.equal(story.section, 'Cultura')
  assert.equal(story.title, outline.titolo)
  assert.equal(story.keys.length, 4)
  assert.deepEqual(story.timeline, [])
  assert.deepEqual(story.chapters.map(c => c.keys.map(k => story.parts.find(p => p.keys.includes(k)).start)), [[100, 200], [5]])
  assert.equal(story.parts[0].check.verdict, 'unknown')
  store.advance(lifetime - 100)
  assert.deepEqual(reopened.view().stories, [])
})

test('reviews cached studio chatter and signoff in context, keeping public commentary at its own timestamp', async () => {
  const live = { ...video, title: 'Diretta', parts: [
    { title: 'Conduttore in diretta con febbre e disturbi alimentari', summary: 'I due scherzano sui farmaci prima di passare ai temi politici.', start: 0 },
    { title: 'Il conduttore commenta in diretta la crisi sanitaria', summary: 'Il ministero diffonde dati sui casi di febbre.', start: 778 },
    { title: 'Chiusura della trasmissione', summary: 'I conduttori salutano il pubblico e rimandano agli abbonati.', start: 800 }
  ] }
  const feed = fixture(live, { format: v => reviewFormat(v, async (_, { titolo, appunti }) => {
    assert.deepEqual(appunti.map(a => a.id), [0, 1, 2])
    if (titolo) return { formato: 'notizie', scarti: appunti.map(({ id, titolo }) => ({ id, titolo })) }
    return { esclusi: [0, 2].map(id => ({ id, prova: appunti[id].testo })) }
  }) }).open()
  assert.equal(feed.view().stories.length, 3)
  await feed.refresh()
  assert.equal(feed.view().editing, false)
  assert.equal(feed.view().videos[0].count, 1)
  assert.deepEqual(feed.view().stories[0].parts[0].keys, ['documentary.1.0'])
})

test('a digest keeps separate launches, removing only explicitly identified non-editorial parts', async () => {
  const digest = { ...video, title: 'Novità IA', parts: ['Esce il modello A', 'Invito a iscriversi', 'Esce il modello B']
    .map((title, start) => ({ title, summary: title + '.', start })) }
  const feed = fixture(digest, { format: v => reviewFormat(v, async (_, { titolo }) => titolo ? {
    formato: 'notizie', scarti: [{ id: '1', titolo: 'Invito a iscriversi' }, { id: 2 }, { id: 8 }]
  } : { esclusi: [{ id: 1, prova: 'Invito a iscriversi.' }] }) }).open()
  await feed.refresh()
  assert.deepEqual(feed.view().stories.map(s => s.title), ['Esce il modello A', 'Esce il modello B'])
  assert.equal(feed.view().editing, false)
})

test('incomplete or overlapping chapters and disproved material do not become features', async () => {
  for (const ids of [[], [2], [0, 1], [1, 2, 4]]) {
    const result = await reviewFormat(video, async () => ({ ...outline, capitoli: [{ titolo: 'Prima', ids }, outline.capitoli[1]] }))
    assert.equal(result.feature, undefined)
  }
  const copy = structuredClone(video)
  copy.parts[0].check.verdict = 'false'
  assert.equal((await reviewFormat(copy, async () => outline)).feature, undefined)
})

test('a new feature is reviewed before sentence batching and never reconciled with an adjacent event', async () => {
  const long = { ...video, parts: Array.from({ length: 60 }, (_, i) => ({ title: 'Parte ' + i, summary: 'Passaggio ' + i + '.', start: i })) }
  const feed = fixture(long, {
    format: v => reviewFormat(v, async (_, { appunti }) => ({ ...outline, capitoli: appunti.map(p => ({ titolo: p.titolo, ids: [p.id] })) }))
  }, []).open()
  await feed.refresh()
  const [feature] = feed.view().stories
  assert.equal(feature.chapters.length, 60)
  assert.equal(feature.parts.length, 60)
  const list = [{ ...feature, keys: feature.parts.flatMap(p => p.keys) }, { title: feature.title, keys: ['other.0.0'] }]
  const result = await reconcileHeadlines([long], list, assert.fail)
  assert.equal(result.length, 2)
})

test('an interrupted review resumes without redrafting a completed feature or exposing unedited fragments', async () => {
  const other = { ...video, id: 'later', parts: [{ title: 'Saluto', summary: 'Grazie a tutti.', start: 5 }] }
  let saved = { edited: true, revision: 1, groups: [], videos: [video, other], channels: [channel] }
  const calls = []
  const open = () => createBriefing({
    now: () => now, account: () => ({}), load: () => structuredClone(saved), persist: (_, s) => { saved = structuredClone(s) },
    uploads: async () => [], format: v => reviewFormat(v, async (_, { titolo }) => {
      if (!titolo) return { esclusi: [{ id: 0, prova: 'Grazie a tutti.' }] }
      calls.push(v.id)
      if (calls.length === 2) throw Object.assign(new Error(), { status: 429 })
      if (v.id === other.id) return { formato: 'notizie', scarti: [{ id: 0, titolo: 'Saluto', motivo: 'saluti' }] }
      return outline
    })
  })
  const feed = open()
  await feed.refresh()
  assert.equal(feed.view().editing, true)
  assert.deepEqual(feed.view().stories.map(s => s.title), [outline.titolo])
  const reopened = open()
  await reopened.refresh(true)
  assert.deepEqual(calls, ['documentary', 'later', 'later'])
  assert.equal(reopened.view().editing, false)
  assert.deepEqual(reopened.view().stories.map(s => s.title), [outline.titolo])
})

test('a mismatched discard or an unusable outline never silently drops a report', async () => {
  const decision = await reviewFormat(video, async () => ({ formato: 'notizie',
    scarti: [{ id: 2, titolo: video.parts[1].title, motivo: 'privato' }] }))
  assert.deepEqual(decision.discarded, [])
  const attempts = []
  const fallback = await reviewFormat(video, async (_, { appunti }) => {
    attempts.push(appunti.map(p => p.id))
    throw Object.assign(new Error(), { code: 'model_error' })
  })
  assert.deepEqual(attempts, [[0, 1, 2], [0, 1, 2]])
  assert.deepEqual(fallback, { discarded: [] })
})

test('rejects an unsupported discard even with the exact ID and title and restores cached false positives', async () => {
  const part = { title: 'Problemi del centrosinistra', start: 2650,
    summary: 'Eugenio analizza le difficoltà del centrosinistra a trovare un accordo sul sostegno all’Ucraina.' }
  const live = { ...video, formatReviewed: true, parts: [part] }
  const proposal = { formato: 'notizie', scarti: [{ id: 0, titolo: part.title }] }
  for (const esclusi of [[], [{ id: 0, prova: 'Inventato' }], [{ id: 1, prova: part.summary }]]) {
    const result = await reviewFormat(live, async (_, { titolo }) => titolo ? proposal : { esclusi })
    assert.deepEqual(result.discarded, [])
  }
  const feed = fixture({ ...live, parts: [{ ...part, aside: true }] }, {
    format: v => reviewFormat(v, async () => ({ formato: 'notizie', scarti: [] })),
    draft: async ([v]) => groups(v)
  }, []).open()
  await feed.refresh()
  assert.deepEqual(feed.view().stories.map(s => s.title), [part.title])
  assert.equal(feed.view().editing, false)
})

test('no words or named speakers can veto a positive editorial decision', async () => {
  const part = { title: 'Conduttore con febbre in diretta', start: 5,
    summary: 'I due scherzano, poi discutono il rapporto del ministero sulla febbre.' }
  const live = { ...video, parts: [part] }
  const feed = fixture(live, {
    format: v => reviewFormat(v, async () => ({ formato: 'notizie', scarti: [] })),
    draft: async ([v]) => groups(v)
  }, []).open()
  await feed.refresh()
  assert.equal(feed.view().stories[0].title, part.title)
})

test('a cooldown between editorial reviews resumes only the confirmation without exposing the proposal', async () => {
  const calls = []
  const store = fixture(video, {
    format: (v, _, checkpoint) => reviewFormat(v, async (_, { titolo, appunti }) => {
      calls.push(titolo ? 'format' : 'confirm')
      if (titolo) return { formato: 'notizie', scarti: [{ id: 1, titolo: appunti[1].titolo }] }
      if (calls.length === 2) throw Object.assign(new Error('busy'), { status: 429 })
      return { esclusi: [] }
    }, checkpoint)
  })
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().stories.length, 3)
  assert.ok(!('formatDraft' in feed.view().videos[0]))
  store.advance(60_000)
  const reopened = store.open()
  await reopened.refresh()
  assert.deepEqual(calls, ['format', 'confirm', 'confirm'])
  assert.equal(reopened.view().editing, false)
  assert.equal(reopened.view().stories.length, 3)
})

test('a withdrawn refutation reopens fragmented articles for editorial review without losing their checks', async () => {
  const copy = structuredClone(video)
  const part = copy.parts[0]
  Object.assign(copy, { formatReviewed: true, rateLimited: true, retry: now, pending: true })
  part.retryCheck = { pendingReview: [{ verdict: 'false' }] }
  const store = fixture(copy, {
    confirm: async () => true,
    analyze: async () => ({ parts: structuredClone(video.parts), pending: false }),
    format: v => reviewFormat(v, async () => outline)
  })
  const feed = store.open()
  await feed.refresh()
  const items = edition(feed.view())
  assert.equal(items.length, 1)
  assert.equal(items[0].title, outline.titolo)
  assert.equal(items[0].parts[0].check.verdict, 'unknown')
})

test('reinstated passages return to the same feature after a cooldown without repeating the exclusion review', async () => {
  const calls = []
  const store = fixture(video, {
    format: (v, _, checkpoint) => reviewFormat(v, async (_, { appunti }) => {
      calls.push(appunti.map(p => p.id))
      if (calls.length === 1) return {
        ...outline, scarti: [{ id: 0, titolo: video.parts[0].title }],
        capitoli: [{ titolo: 'Prima', ids: [1] }, { titolo: 'Seconda', ids: [2] }]
      }
      if (calls.length === 2) return { esclusi: [] }
      if (calls.length === 3) throw Object.assign(new Error('busy'), { status: 429 })
      return outline
    }, checkpoint)
  }, [])
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().stories.length, 0)
  store.advance(60_000)
  const resumed = store.open()
  await resumed.refresh()
  assert.deepEqual(calls, [[0, 1, 2], [0], [0, 1, 2], [0, 1, 2]])
  const stories = edition(resumed.view())
  assert.equal(stories.length, 1)
  assert.equal(stories[0].parts[0].check.claim, video.parts[0].check.claim)
  assert.deepEqual(stories[0].chapters.flatMap(c => c.keys).sort(), ['documentary.0.0', 'documentary.1.0', 'documentary.2.0'])
})

test('old completed split reviews are reconsidered once with confirmed exclusions preserved', async () => {
  const copy = structuredClone(video)
  copy.formatReviewed = true
  copy.parts.splice(1, 0, { start: 50, title: 'Pausa', summary: 'Messaggio promozionale.', aside: 'reviewed' })
  const articles = groups(copy).filter(g => g.keys.length)
  for (const digest of [false, true]) {
    let calls = 0
    const store = fixture(copy, { format: v => reviewFormat(v, async (_, { appunti }) => {
      calls++
      assert.deepEqual(appunti.map(p => p.id), [0, 2, 3])
      return digest ? { formato: 'notizie' } :
        { ...outline, capitoli: [{ titolo: 'Prima', ids: [0] }, { titolo: 'Seconda', ids: [2, 3] }] }
    }) }, articles)
    await store.open().refresh()
    const reopened = store.open()
    await reopened.refresh()
    assert.equal(calls, 1)
    const stories = edition(reopened.view())
    assert.equal(stories.length, digest ? 3 : 1)
    assert.deepEqual(stories.flatMap(a => a.parts.map(p => p.start)), [5, 100, 200])
    assert.equal(stories[0].parts[0].check.verdict, 'unknown')
  }
})

test('coherence is assessed without the video title or excluded material and requires a real outlying passage', async () => {
  const copy = { ...video, title: 'Ironia del conduttore' }
  assert.equal(await coherentFeature(copy, [0], async (_, data) => {
    assert.deepEqual(Object.keys(data), ['appunti'])
    assert.deepEqual(data.appunti.map(p => p.id), [1, 2])
    return { soggetto: 'Tradizioni', estranei: [] }
  }), true)
  const outlier = { id: 2, titolo: copy.parts[2].title, motivo: 'Vicenda indipendente' }
  assert.equal(await coherentFeature(copy, [], async () => ({ soggetto: 'Altro', estranei: [outlier] })), false)
  await assert.rejects(coherentFeature(copy, [], async () => ({
    soggetto: 'Altro', estranei: [{ ...outlier, titolo: 'Inventato' }]
  })), /Invalid feature references/)
})

test('coherence cooldown keeps an unpublished outline private and resumes without rewriting it', async () => {
  let formats = 0, checks = 0
  const store = fixture(video, {
    format: v => reviewFormat(v, async () => { formats++; return outline }),
    coherence: async () => {
      if (!checks++) throw Object.assign(new Error('busy'), { status: 429 })
      return true
    }
  }, [])
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().stories.length, 0)
  assert.ok(!('featureDraft' in feed.view().videos[0]))
  store.advance(60_000)
  const resumed = store.open()
  await resumed.refresh()
  assert.equal(formats, 1)
  assert.equal(checks, 2)
  assert.equal(resumed.view().stories[0].chapters.length, 2)
})

test('an unrelated cached feature is replaced only once the independent articles are ready', async () => {
  const separate = groups(video)
  const feature = { ...separate[0], keys: separate.flatMap(g => g.keys), chapters: outline.capitoli }
  let checks = 0, drafts = 0
  const store = fixture(video, {
    coherence: async () => { checks++; return false },
    draft: async (_, base) => {
      assert.equal(base.length, 0)
      if (!drafts++) throw Object.assign(new Error('busy'), { status: 429 })
      return separate
    }
  }, [feature])
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().stories.length, 1)
  store.advance(60_000)
  const resumed = store.open()
  await resumed.refresh()
  assert.equal(checks, 1)
  assert.equal(resumed.view().stories.length, 3)
})

test('revisits a previously flat analysis without turning a short news report into a feature', async () => {
  const copy = { ...video, formatReviewed: 2 }
  const flat = [{ ...groups(copy)[0], keys: groups(copy).flatMap(g => g.keys) }]
  for (const cronaca of [true, false]) {
    let calls = 0
    const store = fixture(copy, {
      format: v => reviewFormat(v, async () => { calls++; return outline }),
      coherence: (v, discarded) => coherentFeature(v, discarded, async () => ({ soggetto: 'Tradizioni', cronaca, estranei: [] }))
    }, flat)
    await store.open().refresh()
    const reopened = store.open()
    await reopened.refresh()
    assert.equal(calls, 1)
    assert.equal(reopened.view().stories[0].chapters?.length, cronaca ? undefined : 2)
    assert.equal(reopened.view().stories[0].eventId, flat[0].eventId)
  }
})

test('only a single headline action accounting for every passage can return a feature to regular matching', async () => {
  const copy = { ...video, formatReviewed: 3 }
  const feature = { ...groups(copy)[0], title: 'Riapre la strada', keys: groups(copy).flatMap(g => g.keys),
    coherent: true, chapters: [{ title: 'Prima', keys: ['documentary.0.0'] }, { title: 'Ora', keys: ['documentary.1.0'] }] }
  const verdict = { breve: true, novita: 'Riapre la strada', cronaca: [0], contesto: [1, 2], altro: [] }
  for (const extra of [{ novita: 'Altra vicenda' }, { contesto: [1] }, { altro: [2] }, { contesto: [0, 1, 2] }]) {
    assert.equal(await isBulletin(feature, copy, async () => ({ ...verdict, ...extra })), false)
  }
  let calls = 0
  const store = fixture(copy, { bulletin: (article, v) => isBulletin(article, v, async () => { calls++; return verdict }) }, [feature])
  await store.open().refresh()
  const reopened = store.open()
  await reopened.refresh()
  assert.equal(calls, 1)
  const [story] = reopened.view().stories
  assert.equal(story.eventId, feature.eventId)
  assert.equal(story.chapters, undefined)
  assert.equal(story.published, feature.published)
  assert.deepEqual(story.parts.flatMap(p => p.keys), feature.keys)
})
