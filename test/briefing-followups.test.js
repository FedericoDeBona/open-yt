import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareDevelopments } from '../src/briefing-followups.js'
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
    analyze: assert.fail, group: async () => [] })
  return { open, saved: () => saved, advance: hours => { time += hours * hour } }
}

test('a follow-up moves above newer headlines and disappears on expiry even with conditional polling', async () => {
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
  assert.ok(!JSON.stringify(store.saved()).match(/timeline|links|before|after/))
  await feed.refresh(true)
  assert.equal(calls, 1)
  store.advance(5)
  assert.ok(feed.view().stories[0].timeline)
  store.advance(1)
  const expired = feed.view(String(revision))
  assert.ok(expired.revision > revision)
  assert.equal(expired.stories[0].title, unrelated.parts[0].title)
  assert.ok(!expired.stories.some(s => s.timeline))
})

test('compressed cache is rebuilt from recent notes on restart and respects exclusions and removals', async () => {
  const store = fixture(async () => [link(a, b)])
  const first = store.open()
  await first.refresh()
  const feed = store.open()
  assert.ok(!feed.view().stories.some(s => s.timeline))
  await feed.refresh()
  assert.ok(feed.view().stories[0].timeline)
  feed.setExcluded('Chiuso', true)
  assert.ok(!feed.view().stories.some(s => s.timeline))
  feed.setExcluded('Chiuso', false)
  assert.ok(feed.view().stories[0].timeline)
  feed.remove(other)
  assert.ok(!feed.view().stories.some(s => s.timeline))
})

test('a merged story keeps the chronological chain, pruning only expired steps', async () => {
  const store = fixture(async () => [link(a, b), link(a, c), link(b, c)], [article(c, b, a)], [a, b, c])
  const feed = store.open()
  await feed.refresh()
  assert.deepEqual(feed.view().stories[0].timeline.map(t => t.published), [c.published, b.published, a.published])
  store.advance(6)
  assert.deepEqual(feed.view().stories[0].timeline.map(t => t.published), [c.published, b.published])
  store.advance(40)
  assert.equal(feed.view().stories[0].timeline, undefined)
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
  const compare = approved => compareDevelopments(rows, async (_, { pairs }) => {
    assert.equal(pairs.length, 1)
    assert.deepEqual(pairs[0], { id: 0, prima: rows[0].text, dopo: rows[1].text })
    return { selected: [0, 0, 99], approved }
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
