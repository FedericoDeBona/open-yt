import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareDevelopments, followUpCache } from '../src/briefing-followups.js'
import { joinEvents } from '../src/briefing-analysis.js'
import { createBriefing } from '../src/briefing.js'

const hour = 3600_000
const channel = 'UC' + 'a'.repeat(22)
const other = 'UC' + 'b'.repeat(22)
const origin = Date.UTC(2026, 8, 10)
const video = (id, age, summary, channelId = channel) => ({
  id, channelId, published: origin - age * hour,
  parts: [{ title: summary, summary, start: 5 }]
})
const a = video('first', 42, 'Chiuso il viadotto di Genova.', other)
const b = video('second', 12, 'Riapre il viadotto di Genova.')
const c = video('third', 7, 'Il viadotto di Genova riapre anche ai camion.')
const unrelated = video('unrelated', 1, 'Comincia il festival.')
const key = v => v.id + '.0.0'
const article = (...videos) => ({
  title: videos[0].parts[0].title, summary: videos[0].parts[0].summary,
  section: 'Cronaca', tags: [], keys: videos.map(key)
})
const link = (before, after) => ({ before: key(before), after: key(after) })

function fixture(compare, groups = [article(a), article(b), article(unrelated)], videos = [a, b, unrelated]) {
  let time = origin
  let saved = { edited: true, revision: 1, channels: [channel, other].map(id => ({ id, attempt: time })),
    videos, groups, exclusions: [] }
  const open = () => createBriefing({ load: () => structuredClone(saved), persist: (_, data) => { saved = structuredClone(data) },
    now: () => time, account: () => ({}), compare, uploads: async id => videos.filter(v => v.channelId === id),
    analyze: assert.fail, group: async () => [],
    join: (videos, groups, links) => joinEvents(videos, groups, links, async (_, { articles }) => ({
      articles: articles.map(({ id, notes }) => ({
        id, title: notes.at(-1).text, summary: notes.map(n => n.text).join(' ')
      }))
    })) })
  return { open, saved: () => saved, advance: hours => { time += hours * hour } }
}

test('a development moves above newer headlines and renews its predecessor for 48 hours after publication', async () => {
  let calls = 0
  const store = fixture(async rows => {
    calls++
    assert.ok(rows.every(n => n.fresh))
    return [link(a, b)]
  })
  const feed = store.open()
  assert.equal(feed.view().stories[0].title, unrelated.parts[0].title)
  await feed.refresh()
  const { stories, revision } = feed.view()
  assert.equal(stories[0].title, b.parts[0].title)
  assert.deepEqual(stories[0].timeline, [b, a].map(v => ({ key: key(v), text: v.parts[0].summary, published: v.published })))
  assert.equal(stories.length, 2)
  assert.equal(stories[0].parts.length, 2)
  assert.equal(stories[0].eventId, key(a))
  assert.deepEqual(store.saved().followups.links, [link(a, b)])
  await feed.refresh(true)
  assert.equal(calls, 1)
  store.advance(35)
  assert.ok(feed.view().stories[0].timeline)
  store.advance(1)
  const expired = feed.view(String(revision))
  assert.ok(expired.revision > revision)
  assert.equal(expired.stories[0].title, unrelated.parts[0].title)
  assert.ok(!expired.stories.some(s => s.timeline))
})

test('a saved event resumes with its timeline on restart and respects exclusions and removals', async () => {
  const store = fixture(async () => [link(a, b)])
  const first = store.open()
  await first.refresh()
  const feed = store.open()
  assert.ok(feed.view().stories[0].timeline)
  await feed.refresh()
  assert.ok(feed.view().stories[0].timeline)
  feed.setExcluded('Chiuso', true)
  assert.ok(!feed.view().stories.some(s => s.timeline))
  feed.setExcluded('Chiuso', false)
  assert.ok(feed.view().stories[0].timeline)
  feed.remove(other)
  assert.ok(!feed.view().stories.some(s => s.timeline))
})

test('each new step renews the whole active chain without changing the publication dates', async () => {
  const store = fixture(async () => [link(a, b), link(a, c), link(b, c)], [article(c, b, a)], [a, b, c])
  const feed = store.open()
  await feed.refresh()
  assert.deepEqual(feed.view().stories[0].timeline.map(t => t.published), [c.published, b.published, a.published])
  store.advance(6)
  assert.deepEqual(feed.view().stories[0].timeline.map(t => t.published), [c.published, b.published, a.published])
  store.advance(35)
  assert.deepEqual(feed.view().stories, [])
})

test('retries failed comparisons and does not compare expired, future or disproved notes', async () => {
  let calls = 0
  const falsehood = video('false', 3, 'Una smentita.')
  falsehood.parts[0].check = { verdict: 'false', claim: 'Una smentita', evidence: [] }
  const videos = [a, b, falsehood, video('stale', 48, 'Vecchia.'), video('future', -1, 'Futura.')]
  const feed = fixture(async rows => {
    calls++
    if (calls === 1) throw Error('Unavailable')
    assert.deepEqual(rows.map(n => n.key), [key(a), key(b)])
    return [link(a, b)]
  }, videos.map(v => article(v)), videos).open()
  await feed.refresh()
  assert.ok(!feed.view().stories.some(s => s.timeline))
  await feed.refresh(true)
  assert.ok(feed.view().stories.some(s => s.timeline))
})

test('only new distinct accounts at later times can be selected and both passes must agree', async () => {
  const rows = [a, b, video('repeat', 11, 'RIAPRE il viadotto di Genova!')].map((v, i) => ({
    key: key(v), article: i, published: v.published, fresh: i !== 0, text: v.parts[0].summary
  }))
  let pass = 0
  const compare = approved => compareDevelopments(rows, async (_, { pairs }) => {
    assert.equal(pairs.length, 1)
    assert.deepEqual(pairs[0], { id: 0, prima: rows[0].text, dopo: rows[1].text,
      pubblicazioni: rows.slice(0, 2).map(n => new Date(n.published).toISOString()) })
    return { pairs: (pass++ % 2 ? approved : [0, 99]).map(id => ({ id, tipo: 'sviluppo' })) }
  })
  assert.deepEqual(await compare([0, 55]), [link(a, b)])
  assert.deepEqual(await compare([55]), [])
  assert.deepEqual(await compareDevelopments(rows.map(n => ({ ...n, fresh: false })), assert.fail), [])
  assert.deepEqual(await compareDevelopments(rows.map(n => ({ ...n, published: origin })), assert.fail), [])
})

test('a later scan compares only new passages against the cached edition after the headline changes', async () => {
  let calls = 0
  const feed = createBriefing({
    now: () => origin, account: () => ({}), persist: () => {},
    load: () => ({ revision: 1, edited: true, channels: [{ id: channel, attempt: origin, since: origin - 48 * hour, seen: [b.id] },
      { id: other, attempt: origin, since: origin - 48 * hour, seen: [a.id] }], groups: [article(b, a)], videos: [b, a] }),
    uploads: async id => id === channel ? [b, { ...c, parts: undefined }] : [a],
    analyze: async () => ({ parts: c.parts }),
    group: async () => [article(c, b, a)],
    compare: async rows => {
      calls++
      if (calls === 1) return [link(a, b)]
      assert.deepEqual(rows.map(n => [n.key, n.fresh]), [[key(a), false], [key(b), false], [key(c), true]])
      return [link(b, c)]
    }
  })
  await feed.refresh()
  await feed.refresh(true)
  const [story] = feed.view().stories
  assert.equal(calls, 2)
  assert.equal(story.title, c.parts[0].title)
  assert.equal(story.timeline.length, 3)
})

test('removing a channel while a comparison is running discards the result', async () => {
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const feed = fixture(async () => {
    started.resolve()
    return gate.promise
  }).open()
  const job = feed.refresh()
  await started.promise
  feed.remove(other)
  gate.resolve([link(a, b)])
  await job
  assert.ok(!feed.view().stories.some(s => s.timeline))
  assert.ok(!JSON.stringify(feed.view()).includes(a.parts[0].summary))
})

test('only different outlets can disagree, including at the same time, with blind review of the precise category', async () => {
  const rows = [a, b].map(v => ({
    key: key(v), channelId: v.channelId, published: origin, fresh: true, text: v.parts[0].summary, article: 1
  }))
  const classify = (first, second = first, input = rows) => {
    let calls = 0
    return compareDevelopments(input, async (_, { pairs }) => {
      assert.equal(pairs.length, 1)
      assert.ok(!JSON.stringify(pairs).includes(channel))
      assert.equal(pairs[0].motivo, undefined)
      return { pairs: (calls++ ? second : first).map(tipo => ({ id: 0, tipo, provaPrima: pairs[0].prima, provaDopo: pairs[0].dopo, motivo: 'Private draft' })) }
    })
  }
  assert.deepEqual(await classify(['discordanza']), [{ ...link(a, b), kind: 'conflicts' }])
  assert.deepEqual(await classify(['interpretazioni']), [{ ...link(a, b), kind: 'opinions' }])
  assert.deepEqual(await classify(['discordanza'], ['interpretazioni']), [])
  assert.deepEqual(await classify(['discordanza', 'interpretazioni']), [])
  assert.deepEqual(await classify(['sviluppo']), [])
  assert.deepEqual(await classify(['scarta']), [])
  const same = rows.map((row, i) => ({ ...row, channelId: channel, published: origin + i }))
  assert.deepEqual(await classify(['discordanza'], undefined, same), [])
  assert.deepEqual(await classify(['interpretazioni'], undefined, same), [])
  const repeated = [rows[0], { ...rows[1], published: origin + 1 }, { ...rows[1], published: origin + 2, key: key(c) }]
  repeated[0].fresh = repeated[1].fresh = false
  assert.deepEqual(await classify(['sviluppo'], undefined, repeated), [])
})

test('cross-story disagreements respect the 48 hour deadline, visibility and channel removal without bumping either story', async () => {
  const store = fixture(async () => [{ ...link(a, b), kind: 'conflicts' }])
  const feed = store.open()
  await feed.refresh()
  const data = feed.view()
  assert.equal(data.stories[0].title, unrelated.parts[0].title)
  assert.ok(!data.stories.some(s => s.timeline))
  assert.equal(data.stories.filter(s => s.comparisons).length, 1)
  assert.equal(data.stories[1].parts.length, 2)
  assert.deepEqual(data.stories[1].comparisons[0].sides.map(s => s.text), [a, b].map(v => v.parts[0].summary))
  assert.ok(!JSON.stringify(store.saved()).includes('comparisons'))
  feed.setExcluded('Chiuso', true)
  assert.ok(!feed.view().stories.some(s => s.comparisons))
  feed.setExcluded('Chiuso', false)
  const { revision } = feed.view()
  store.advance(6)
  assert.ok(!feed.view(String(revision)).stories.some(s => s.comparisons))
  const second = fixture(async () => [{ ...link(a, b), kind: 'opinions' }]).open()
  await second.refresh()
  second.remove(other)
  assert.ok(!second.view().stories.some(s => s.comparisons))
})

test('an active chain keeps old steps through repeat scans, even beyond seven days', async () => {
  let time = origin
  const reports = []
  const cache = followUpCache(() => time, async () => [link(reports.at(-2), reports.at(-1))])
  function timeline() {
    cache.prune()
    const story = {}
    cache.apply(new Map(reports.map(v => [key(v), { story, text: v.parts[0].summary }])))
    return story.timeline?.map(t => t.key)
  }
  for (let i = 0; i < 5; i++) {
    time = origin + i * 40 * hour
    reports.push(video('report' + i, -i * 40, 'Passaggio ' + i))
    cache.prune()
    await cache.update(reports, [article(...reports)], () => true)
    assert.equal(await cache.update(reports, [article(...reports)], () => true), false)
  }
  assert.deepEqual(timeline(), reports.map(key).reverse())
  assert.ok(cache.links().some(l => l.before === key(reports[0])))
  time = origin + 168 * hour
  assert.deepEqual(timeline(), reports.map(key).reverse())
  time = origin + 208 * hour
  assert.equal(timeline(), undefined)
})

test('a replaced report cannot inherit a cached disagreement or an extended deadline', async () => {
  const cache = followUpCache(() => origin, async () => [link(a, b), { ...link(a, c), kind: 'opinions' }])
  await cache.update([a, b, c], [article(a, b, c)], () => true)
  const story = {}
  const owners = new Map([a, b, c].map(v => [key(v), { story, text: v.parts[0].summary }]))
  owners.get(key(a)).text = 'Un altro fatto.'
  cache.apply(owners)
  assert.deepEqual(story, {})
})

test('editorial developments require a real new passage in the same event, excluding wire copies', async () => {
  const rows = [a, b].map(v => ({ eventId: 'porto', article: 'porto', channelId: v.channelId,
    videoId: v.id, key: key(v), fresh: true, text: v.parts[0].summary, published: v.published }))
  const check = cambiamento => async () => ({ pairs: [{ id: 0, tipo: 'sviluppo', cambiamento }] })
  assert.deepEqual(await compareDevelopments(rows, check('Riapre il viadotto')), [link(a,b)])
  assert.deepEqual(await compareDevelopments(rows, check('il viadotto')), [])
  assert.deepEqual(await compareDevelopments(rows, check('Firmato un ordine')), [])
  assert.deepEqual(await compareDevelopments([rows[0], { ...rows[1], eventId: 'altro' }], assert.fail), [])
  assert.deepEqual(await compareDevelopments(rows.map(n => ({ ...n, agency: 'Reuters' })), assert.fail), [])
})

test('a provider interruption resumes the independent comparison review with the original evidence', async () => {
  const rows = [a, b].map(v => ({ eventId: 'ponte', article: 'ponte', channelId: v.channelId,
    videoId: v.id, key: key(v), fresh: true, text: v.parts[0].summary, published: v.published }))
  const checkpoint = { checked: {}, save: () => {} }
  let calls = 0
  const run = () => compareDevelopments(rows, async () => {
    if (++calls === 2) throw Error('busy')
    return { pairs: [{ id: 0, tipo: 'sviluppo', cambiamento: 'Riapre il viadotto' }] }
  }, checkpoint)
  await assert.rejects(run(), /busy/)
  assert.deepEqual(await run(), [link(a,b)])
  assert.equal(calls, 3)
})
