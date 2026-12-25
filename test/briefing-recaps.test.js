import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextDraft, notesFor, reconcileHeadlines, reviewVersion } from '../src/briefing-analysis.js'
import { reviewRecaps } from '../src/briefing-recaps.js'
import { createBriefing } from '../src/briefing.js'

const now = Date.UTC(2026, 11, 24)
const channel = { id: 'UC' + 'a'.repeat(22), name: 'Redazione', attempt: now, checked: now }
const video = { id: 'digest', channelId: channel.id, published: now - 100, parts: [
  { title: 'Sommario', summary: 'Apre il ponte. Si vota.', start: 5 },
  { title: 'Viabilità', summary: 'Concluso il collaudo del ponte.', start: 200, chapter: { title: 'Ponte' } },
  { title: 'Elezioni', summary: 'Sono aperti i seggi.', start: 500 }
] }
const links = { 'digest.0.0': 'digest.1.0', 'digest.0.1': 'digest.2.0' }
const linked = { ...video, recaps: links }
const groups = video.parts.map(({ title, summary }, i) => {
  const keys = notesFor([video]).filter(n => n.source === 'digest.' + i).map(n => n.key)
  return { title, summary, keys, eventId: keys[0], published: video.published, cachedAt: video.published,
    section: 'Società', tags: [], reconciled: reviewVersion }
})

test('routes separate sentences of an introduction without trusting the proposed targets', async () => {
  const result = await reviewRecaps(notesFor([video]), async (_, { scaletta, frasi, servizi }) => {
    if (scaletta) return { richiami: [{ id: '0', dettagli: [2] }, { id: 1, dettagli: [1, 200] }] }
    assert.equal(servizi[0].capitolo, 'Ponte')
    assert.deepEqual(frasi.map(f => f.id), ['0.0', '0.1'])
    return { legami: [{ frase: '0.0', servizio: '1' }, { frase: '0.1', servizio: 2 }] }
  })
  assert.deepEqual(result, links)
  const ambiguous = await reviewRecaps(notesFor([video]), async (_, { scaletta }) =>
    scaletta ? { richiami: [{ id: 0, dettagli: [1] }] } :
      { legami: [{ frase: '0.0', servizio: 1 }, { frase: '0.0', servizio: 2 }, { frase: '0.1', servizio: 0 }] })
  assert.deepEqual(ambiguous, {})
})

test('drafts only full reports, retaining all references even across successive batches', async () => {
  const draft = await nextDraft([linked], [], async (_, { passages }) => {
    assert.deepEqual(passages.map(p => p.appunto), video.parts.slice(1).map(p => p.summary))
    return { groups: [{ ids: [0], title: 'Viabilità', summary: 'Collaudo finito.' }] }
  })
  const first = await reconcileHeadlines([linked], draft)
  assert.deepEqual(first[0].keys, ['digest.1.0', 'digest.0.0'])
  const all = await reconcileHeadlines([linked], first.concat(groups[2]))
  assert.deepEqual(all[1].keys, ['digest.2.0', 'digest.0.1'])
  assert.deepEqual(await nextDraft([linked], all, assert.fail), [])
  assert.equal(notesFor([{ ...linked, retired: ['digest.1.0'] }])[0].recapOf, undefined)
})

test('cached introductions are repaired once, preserving identities, timestamps and expiration on restart', async () => {
  let calls = 0
  let state = { edited: true, revision: 1, groups, videos: [video], channels: [channel] }
  const open = () => createBriefing({ load: () => structuredClone(state), persist: (_, s) => { state = structuredClone(s) },
    now: () => now, account: () => ({}), uploads: async () => [], recaps: async () => { calls++; return links } })
  await open().refresh()
  const feed = open()
  await feed.refresh()
  assert.equal(calls, 1)
  assert.equal(feed.view().editing, false)
  assert.deepEqual(state.groups.map(a => a.eventId), groups.slice(1).map(a => a.eventId))
  assert.ok(state.groups.every(a => a.cachedAt === video.published))
  assert.deepEqual(feed.view().stories.map(s => s.parts.map(p => p.start)), [[200, 5], [500, 5]])
  assert.equal(feed.view().videos[0].recaps, undefined)
})

test('a mixed article loses only the unrelated teaser, with a rewrite based on its own full report', async () => {
  const mixed = { ...groups[1], keys: groups[0].keys.concat(groups[1].keys) }
  const result = await reconcileHeadlines([linked], [mixed, groups[2]], async (_, { articles }) => {
    assert.deepEqual(articles[0].notes.map(n => n.text), [video.parts[1].summary])
    return { articles: [{ id: 0, title: 'Ponte', summary: 'La strada riapre.' }] }
  })
  assert.deepEqual(result.find(a => a.eventId === mixed.eventId).keys, ['digest.1.0', 'digest.0.0'])
  assert.equal(new Set(result.flatMap(a => a.keys)).size, 4)
})

test('a bridge between events cannot override a direct negative comparison', async () => {
  const reports = groups.map(g => ({ ...g, title: 'Consiglio comunale', reconciled: undefined }))
  const result = await reconcileHeadlines([video], reports, async (_, { confronti }) => confronti
    ? { checks: confronti.map(({ id }) => ({ id, stesso: id !== 1 })) }
    : { articles: [{ id: 0, title: 'Viabilità', summary: 'Strada aperta.' }] })
  assert.equal(result.length, 2)
  assert.ok(!result.some(a => a.keys.includes('digest.0.0') && a.keys.includes('digest.2.0')))
})
