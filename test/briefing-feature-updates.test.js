import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBriefing } from '../src/briefing.js'
import { featureMatches } from '../src/briefing-feature-updates.js'
import { compareDevelopments } from '../src/briefing-followups.js'
import { reviewTimelines } from '../src/briefing-timeline.js'
import { edition, matching, version } from '../public/briefing-model.js'

const now = Date.UTC(2026, 11, 25), hour = 3600_000
const channel = i => ({ id: 'UC' + String(i).repeat(22), name: 'Fonte ' + i, initialScanDone: true, checked: now, attempt: now })
const key = (v, i = 0) => v.id + '.' + i + '.0'
const video = (id, age, outlet, parts) => ({ id, channelId: channel(outlet).id, published: now - age * hour,
  parts: parts.map(([title, summary], i) => ({ start: i * 120, title, summary })) })
const story = (v, feature = false) => ({ eventId: key(v), title: feature ? 'La rete dei trasporti' : v.parts[0].title,
  published: v.published, cachedAt: v.published, summary: feature ? 'I trasporti in città.' : v.parts[0].summary,
  section: 'Società', tags: [], keys: v.parts.map((_, i) => key(v, i)), insights: [],
  ...(feature && { chapters: v.parts.map((p, i) => ({ title: p.title, keys: [key(v, i)] })) }) })
const port = video('port', 47, 1, [['Il porto di Genova chiude', 'Il porto di Genova chiude dopo la mareggiata.']])
const rail = video('rail', 35, 1, [['Bloccati i treni a Parma', 'I treni a Parma si fermano per il maltempo.']])
const feature = video('feature', 2, 2, [
  ['Il porto di Genova riapre', 'Il porto di Genova riapre dopo la fine della mareggiata.'],
  ['Ripartono i treni a Parma', 'A Parma i treni ripartono dopo la sospensione per maltempo.'],
  ['Storia della ferrovia', 'La prima linea fu inaugurata nel secolo scorso.']
])
const videos = [port, rail, feature]
const groups = [story(port), story(rail), story(feature, true)]

const matches = new Map([[key(feature), new Set([key(port)])], [key(feature, 1), new Set([key(rail)])]])
function fixture(initial = { groups, videos }, options = {}) {
  let time = now, state = structuredClone({ revision: 1, channels: [channel(1), channel(2)], edited: true, ...initial })
  const calls = { route: 0, compare: 0, review: 0 }
  const open = () => createBriefing({
    now: () => time, load: () => structuredClone(state), persist: (_, s) => { state = structuredClone(s) },
    uploads: async () => [], account: () => ({}), analyze: assert.fail,
    matchFeatures: async () => { calls.route++; return matches },
    compare: (rows, _, checkpoint) => compareDevelopments(rows, async (_, { pairs }) => {
      calls.compare++
      return { pairs: pairs.map(p => ({ id: p.id, tipo: 'sviluppo', cambiamento: p.dopo })) }
    }, checkpoint),
    timelineReview: events => reviewTimelines(events, async (_, { notizie }) => {
      calls.review++
      return { notizie: notizie.map(({ id, resoconti }) => {
        assert.equal(resoconti.length, 2)
        return { id, passi: [{ prima: 0, dopo: 1, tipo: 'esito', da: resoconti[0][1], a: resoconti[1][1] }] }
      }) }
    }), ...options
  })
  return { open, calls, state: () => state, advance: delta => { time += delta } }
}

test('two chapters can advance two separate events with exact source links and independent reader state', async () => {
  const store = fixture()
  const feed = store.open()
  const original = edition(feed.view())
  await feed.refresh()
  const items = edition(feed.view())
  assert.equal(items.length, 3)
  const analysis = items.find(g => g.chapters)
  assert.deepEqual(analysis, original.find(g => g.chapters))
  const bookmarks = new Map([[analysis.id, version(analysis)]])
  for (const [i, v] of [port, rail].entries()) {
    const changed = items.find(g => g.id === key(v))
    assert.equal(changed.title, feature.parts[i].title)
    assert.equal(changed.summary, feature.parts[i].summary)
    assert.equal(changed.background, v.parts[0].summary)
    assert.equal(changed.published, v.published)
    assert.equal(changed.parts.length, 2)
    assert.equal(changed.timeline.length, 2)
    assert.equal(changed.timeline[0].part.video.id, feature.id)
    assert.equal(changed.timeline[0].part.shared, true)
    assert.equal(changed.timeline[0].part.start, feature.parts[i].start)
    assert.equal(changed.timeline[0].text, feature.parts[i].summary)
    assert.equal(matching(bookmarks, changed), undefined)
    assert.ok(!JSON.stringify(changed).includes('secolo scorso'))
  }
  assert.equal(store.calls.compare, 2)
  assert.equal(store.calls.review, 1)
  const restored = store.open()
  await restored.refresh()
  assert.deepEqual(edition(restored.view()), items)
  assert.deepEqual(store.calls, { route: 1, compare: 2, review: 1 })
  assert.deepEqual(store.state().groups.map(g => g.keys), groups.map(g => g.keys))
  store.advance(2 * hour)
  assert.equal(restored.view().stories.length, 3)
  store.advance(44 * hour)
  assert.equal(restored.view().stories.length, 0)
})

test('an earlier chapter can anchor a later bulletin after the rest of the feature expires', async () => {
  const earlier = { ...feature, published: now - 47 * hour }
  const newest = { ...port, published: now - 2 * hour }
  const store = fixture({ videos: [earlier, newest], groups: [story(earlier, true), story(newest)] })
  const feed = store.open()
  await feed.refresh()
  store.advance(hour)
  const [storyAfter] = edition(feed.view())
  assert.equal(feed.view().stories.length, 1)
  assert.equal(storyAfter.title, newest.parts[0].title)
  assert.equal(storyAfter.timeline[1].part.start, 0)
  assert.equal(storyAfter.parts.length, 2)
  assert.ok(!JSON.stringify(storyAfter).includes('secolo scorso'))
  const next = store.open()
  await next.refresh()
  assert.deepEqual(edition(next.view()), [storyAfter])
  store.advance(45 * hour)
  assert.deepEqual(next.view().stories, [])
  assert.deepEqual(next.view().videos, [])
})

test('a topic match alone, a failed review or a shared wire never moves a headline', async () => {
  for (const options of [
    { matchFeatures: async () => new Map([[key(feature), new Set([key(port), key(rail)])]]), timelineReview: assert.fail },
    { timelineReview: async events => events.map(() => ({ links: [], context: [] })) },
    { compare: async () => [], timelineReview: assert.fail }
  ]) {
    const store = fixture(undefined, options)
    const feed = store.open()
    await feed.refresh()
    assert.ok(!feed.view().stories.some(a => a.timeline))
    assert.equal(store.state().compareRetry, undefined)
    store.advance(hour)
    assert.equal(feed.view().stories.length, 2)
  }
  const shared = structuredClone(videos)
  for (const v of shared) for (const part of v.parts) part.origin = 'Agenzia Locale'
  const store = fixture({ videos: shared, groups })
  const feed = store.open()
  await feed.refresh()
  assert.equal(store.calls.compare, 0)
  assert.ok(!feed.view().stories.some(a => a.timeline))
})

test('exclusion or removal of a donor cannot leave its claim in the updated copy', async () => {
  const store = fixture()
  const feed = store.open()
  await feed.refresh()
  feed.setExcluded('rete dei trasporti', true)
  assert.deepEqual(feed.view().stories.map(g => g.title), [rail, port].map(v => v.parts[0].title))
  feed.setExcluded('rete dei trasporti', false)
  assert.equal(feed.view().stories.filter(g => g.timeline).length, 2)
  feed.remove(channel(2).id)
  assert.deepEqual(feed.view().stories.map(g => g.title), [rail, port].map(v => v.parts[0].title))
  assert.ok(!JSON.stringify(feed.view()).includes('mareggiata. Il porto'))
})

test('a missing index entry is retried and fabricated targets never nominate a story', async () => {
  let calls = 0
  const rows = feature.parts.map(({ title, summary }, i) => ({ key: key(feature, i), title, text: summary }))
  const proposals = await featureMatches(rows, groups.slice(0, 2), async (_, { passaggi }) => {
    calls++
    if (passaggi.length > 1) return { legami: [
      { passaggio: 'P0', notizie: ['N0', 'N200'] }, { passaggio: 'P2', notizie: [] }
    ] }
    assert.equal(passaggi[0].id, 'P1')
    return { legami: [{ passaggio: 'P1', notizie: ['N1'] }] }
  })
  assert.deepEqual(proposals, matches)
  assert.equal(calls, 2)
})

test('if a chapter comparison fails at expiry, only approval restores the event', async () => {
  let checks = 0
  const store = fixture(undefined, {
    compare: async () => {
      if (!checks++) throw Error('busy')
      return [{ before: key(port), after: key(feature) }]
    }
  })
  const feed = store.open()
  await feed.refresh()
  store.advance(hour)
  assert.ok(!feed.view().stories.some(a => a.eventId === key(port)))
  const reopened = store.open()
  await reopened.refresh()
  const restored = reopened.view().stories.find(a => a.eventId === key(port))
  assert.equal(restored.timeline.length, 2)
  assert.equal(store.state().groups.some(g => g.pendingFeatureKeys), false)
  assert.equal(checks, 2)
})

test('new chapters are checked against saved events and subsequent news against the cached chapters', async () => {
  for (const prior of [[port], [feature]]) {
    const store = fixture({ videos: prior, groups: prior.map(v => story(v, v === feature)) })
    await store.open().refresh()
    assert.equal(store.calls.route, 0)
    const snapshot = store.state()
    const other = prior[0] === port ? feature : port
    snapshot.videos.push(other)
    snapshot.groups.push(story(other, other === feature))
    const next = store.open()
    await next.refresh()
    assert.equal(store.calls.route, 1)
    assert.equal(next.view().stories.filter(g => g.timeline).length, 1)
  }
})
