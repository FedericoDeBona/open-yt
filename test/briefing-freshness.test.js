import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBriefing } from '../src/briefing.js'
import { followUpCache } from '../src/briefing-followups.js'
import { lifetime } from '../src/briefing-memory.js'
import { pinWindows } from '../src/briefing-freshness.js'

const now = Date.UTC(2026, 11, 25)
const channel = { id: 'UC' + 'a'.repeat(22), checked: now, attempt: now, initialScanDone: true }
const minute = 60_000
const video = (id, age, summary) => ({ id, channelId: channel.id, published: now - age,
  parts: [{ title: 'Porto', summary, start: 5 }] })
const first = video('first', lifetime - minute, 'Chiude il porto.')
const last = video('last', minute, 'Riapre il porto.')
const key = v => v.id + '.0.0'
const link = { before: key(first), after: key(last) }
const article = (...videos) => ({
  eventId: key(videos[0]), published: videos[0].published, cachedAt: videos[0].published,
  title: 'Il porto', summary: 'Cambio di orario.', section: 'Cronaca', tags: [], keys: videos.map(key)
})

function fixture(videos, groups, options = {}) {
  let saved = { videos, groups, channels: [channel], revision: 1, edited: true }
  let time = now
  const open = () => createBriefing({
    now: () => time, load: () => structuredClone(saved), persist: (_, state) => { saved = structuredClone(state) },
    account: () => ({}), analyze: assert.fail, uploads: assert.fail, ...options
  })
  return { open, saved: () => saved, advance: ms => { time += ms } }
}

test('recovery is visible at its original date, never renewed by a rewrite or a new ID', () => {
  const recovered = { ...first, published: now - lifetime * 3, recoveredAt: now - lifetime + minute }
  const story = { ...article(recovered), cachedAt: recovered.recoveredAt }
  const store = fixture([recovered], [story])
  const [shown] = store.open().view().stories
  assert.equal(shown.published, recovered.published)
  assert.equal(shown.recoveredAt, recovered.recoveredAt)
  const copy = { ...story, eventId: 'new', cachedAt: now }
  store.saved().groups = [copy]
  const feed = store.open()
  assert.equal(feed.view().videos[0].windows, undefined)
  assert.equal(store.saved().groups[0].cachedAt, recovered.recoveredAt)
  store.advance(minute)
  assert.deepEqual(feed.view().stories, [])
  assert.deepEqual(store.open().view().stories, [])
})

test('old unpublished queue material gets a first window exactly once, independent of other passages', () => {
  const delayed = video('delayed', lifetime * 2, 'Appunto.')
  const group = article(delayed)
  pinWindows([delayed], [group], now)
  assert.equal(group.cachedAt, now)
  const rewritten = { ...group, eventId: 'other', cachedAt: now + lifetime }
  pinWindows([delayed], [rewritten], now + lifetime)
  assert.equal(rewritten.cachedAt, now)
  const other = { ...group, keys: ['delayed.1.0'], eventId: 'second' }
  pinWindows([delayed], [other], now + lifetime)
  assert.equal(other.cachedAt, now + lifetime)
})

test('restore only untracked current passages from a legacy snapshot without reviving an expired repeat', async () => {
  const current = { ...last, retired: [key(last)] }
  const stale = { ...first, published: now - lifetime, retired: [key(first)] }
  let calls = 0
  const store = fixture([stale, current], [], { draft: async videos => {
    calls++
    assert.deepEqual(videos.map(v => v.id), [last.id])
    return [article(last)]
  } })
  const feed = store.open()
  await feed.refresh()
  assert.equal(feed.view().stories[0].published, last.published)
  await store.open().refresh()
  assert.equal(calls, 1)

  const repeat = fixture([first, last], [article(first, last)])
  const edition = repeat.open()
  repeat.advance(minute)
  assert.deepEqual(edition.view().stories, [])
  assert.deepEqual(repeat.saved().videos[0].retired, [key(last)])
  const reopened = repeat.open()
  assert.equal(reopened.view().editing, false)
  assert.deepEqual(reopened.view().stories, [])
})

test('a late backfill cannot count as a development for the date of recovery', async () => {
  const videos = [first, last].map(v => ({ ...v, published: v.published - lifetime, recoveredAt: now }))
  const cache = followUpCache(() => now, async () => [link])
  await cache.update(videos, [article(...videos)], () => true)
  assert.deepEqual(cache.links(), [])
})

test('a comparison interrupted at expiry stays private until a verified development, even after restart', async () => {
  for (const accept of [true, false]) {
    let calls = 0
    const store = fixture([first, last], [article(first, last)], {
      compare: async rows => {
        if (!calls++) throw Error('busy')
        assert.deepEqual(rows.map(n => n.key), [key(first), key(last)])
        return [link]
      },
      timelineReview: async () => [{ context: [], links: accept ? [link] : [] }]
    })
    const feed = store.open()
    await feed.refresh()
    assert.equal(feed.view().stories.length, 1)
    store.advance(minute)
    assert.deepEqual(feed.view().stories, [])
    assert.equal(store.saved().videos.length, 2)
    const retry = store.open()
    await retry.refresh()
    assert.equal(calls, 2)
    const result = retry.view().stories
    assert.equal(result.length, accept ? 1 : 0)
    if (accept) assert.deepEqual(result[0].timeline.map(n => n.key), [key(last), key(first)])
    store.advance(lifetime - 2 * minute)
    assert.deepEqual(retry.view().stories, [])
    assert.deepEqual(store.open().view().stories, [])
  }
})

test('a stalled request cannot keep expired headlines in a polling response', async () => {
  const wait = Promise.withResolvers()
  const started = Promise.withResolvers()
  const store = fixture([first], [article(first)], {
    uploads: async () => { started.resolve(); return wait.promise }
  })
  const feed = store.open()
  const job = feed.refresh(true)
  await started.promise
  const { revision } = feed.view()
  store.advance(minute)
  const hidden = feed.view(String(revision))
  assert.ok(hidden.revision > revision)
  assert.deepEqual(hidden.stories, [])
  assert.equal(feed.view(String(hidden.revision)).stories, undefined)
  wait.resolve([])
  await job
  assert.deepEqual(feed.view().stories, [])
  assert.deepEqual(store.saved().videos, [])
})

test('publication time and the exact approved evidence both govern renewal', async () => {
  const cache = followUpCache(() => now, async () => [link])
  const videos = [first, last]
  await cache.update(videos, [article(first, last)], () => true)
  assert.equal(cache.renewedKeys(videos, now).size, 2)
  assert.equal(cache.renewedKeys(videos, last.published + lifetime).size, 0)
  const changed = structuredClone(videos)
  changed[1].parts[0].summary = 'Un altro fatto.'
  assert.equal(cache.renewedKeys(changed, now).size, 0)
  const disproved = structuredClone(videos)
  disproved[1].parts[0].check = { verdict: 'false', claim: 'Riapre il porto.' }
  assert.equal(cache.renewedKeys(disproved, now).size, 0)
})
