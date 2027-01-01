import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contributors, edition, sectionsFor, matching, changes, version, readingOrder } from '../public/briefing-model.js'
import { pictureChoices } from '../public/briefing-pictures.js'
import { articlePhotoUrl } from '../src/sources.js'
import { stories } from '../src/briefing.js'

const videoId = 'abcdefghijk'
const part = { videoId, start: 17, published: 10, summary: 'Apre il ponte.', keys: [videoId + '.0.0'] }
const first = { section: 'Politica', topic: 'Italia', title: 'Il ponte', summary: part.summary, parts: [part], insights: [] }
const other = { ...first, title: 'Il porto', parts: [{ ...part, keys: [videoId + '.0.1'], summary: 'Apre il porto.' }] }
const videos = [videoId, 'new'].map(id => ({ id, channelId: 'abc', count: 1 }))
const channels = [{ id: 'abc', name: 'Google', error: 'temporary' }]
const render = (...stories) => edition({ stories, videos, channels })

test('read headlines follow unread ones in edition order, including after marking one unread', () => {
  const [a, b] = render(first, other)
  const c = { ...a, id: 'c', keys: ['c.0.0'], chapters: [] }
  const d = { ...b, id: 'd', keys: ['d.0.0'] }
  const feed = [a, b, c, d]
  const read = new Map([c, a].map(item => [item.id, version(item)]))
  const order = readingOrder(feed, read)
  assert.deepEqual(order.pending.map(entry => entry.item), [b, d])
  assert.deepEqual(order.finished, [a, c])
  assert.deepEqual(feed, [a, b, c, d])
  read.delete(a.id)
  assert.deepEqual(readingOrder(feed, read).pending.map(entry => entry.item), [a, b, d])
  assert.deepEqual(readingOrder([c], read).finished, [c])
  assert.deepEqual(readingOrder([], read), { pending: [], finished: [] })
})

test('unseen changes restore the regular headline until the update has been read', () => {
  const [a, b] = render(first, other)
  const read = new Map([a, b].map(item => [item.id, version(item)]))
  const updated = { ...b, summary: 'Cambia la data di apertura del porto.' }
  const order = readingOrder([a, updated], read)
  assert.deepEqual(order.finished, [a])
  assert.equal(order.pending[0].item, updated)
  assert.equal(order.pending[0].change.earlier, b.summary)
  read.set(b.id, version(updated, read))
  assert.deepEqual(readingOrder([a, updated], read).finished, [a, updated])
})

test('headlines with a shared timestamp keep separate reading history and bookmarks', () => {
  const [a, b] = render(first, other)
  const read = new Map([[a.id, version(a)]])
  assert.equal(matching(read, b), undefined)
  assert.equal(changes(b, read), undefined)
  assert.equal(matching(new Map([[a.id, a]]), b), undefined)
  assert.equal(changes(a, read), undefined)
})

test('the category bar uses one stable level regardless of subtopics and publication order', () => {
  const stories = [first, other, { ...first, section: 'Tecnologia' }, { ...first, section: 'Economia' }]
  assert.deepEqual(sectionsFor(stories), ['Politica', 'Economia', 'Tecnologia'])
  assert.deepEqual(sectionsFor(stories.reverse()), ['Politica', 'Economia', 'Tecnologia'])
  assert.deepEqual(sectionsFor([]), [])
})

test('a follow-up keeps its own source and counts only steps since the last read passage', () => {
  const timeline = [other, first].map(s => ({ key: s.parts[0].keys[0], text: s.parts[0].summary }))
  const [latest, before] = render({ ...other, timeline }, first)
  const read = new Map([[before.id, version(before)]])
  assert.deepEqual(changes(latest, read).added, [latest.id])
  assert.equal(latest.timeline[1].part.summary, first.summary)
  assert.equal(latest.timeline[1].part.video.channel.name, 'Google')
  assert.equal(latest.timeline[1].part.video.channel.error, undefined)
  read.set(latest.id, version(latest))
  assert.equal(changes(latest, read), undefined)
  assert.equal(changes({ ...latest, timeline: [] }, read), undefined)
})

test('regrouping another video by the same uploader only highlights edited text', () => {
  const [a] = render(first)
  const read = new Map([[a.id, version(a)]])
  const [revised] = render({ ...first, summary: 'Il ponte è aperto.', parts: [
    part, { ...part, keys: ['new.0.0'], videoId: 'new' }
  ] })
  const diff = changes(revised, read)
  assert.equal(diff.source, false)
  assert.deepEqual(diff.newChannels, [])
  assert.equal(diff.earlier, first.summary)
  assert.deepEqual(diff.added, [])
})

test('additional claims, timestamps, verification URLs and recordings never add an uploader', () => {
  const [before] = render(first)
  const read = new Map([[before.id, version(before)]])
  const check = { evidence: [{ url: 'https://example.org/report' }] }
  const [updated] = render({ ...first, parts: [{ ...part, check },
    { ...part, keys: [videoId + '.1.0'], start: 130 },
    { ...part, videoId: 'new', keys: ['new.0.0'] }] })
  assert.deepEqual(version(updated).channelIds, ['abc'])
  assert.ok(!JSON.stringify(version(updated)).includes('example.org'))
  assert.equal(changes(updated, read), undefined)
})

const guest = { ...part, videoId: 'guest', keys: ['guest.0.0'] }
const expanded = (...articles) => edition({
  videos: [...videos, { id: 'guest', channelId: 'def', sourceIds: ['series'], channelName: 'Google' }],
  channels: [...channels, { kind: 'playlist', id: 'series', name: 'Rassegna', channelId: 'abc' }],
  stories: articles
})

test('a guest publisher in a playlist is announced once by ID even under the same display name', () => {
  const [before, after] = expanded(first, { ...first, parts: [part, guest, { ...guest, start: 33, keys: ['guest.1.0'] }] })
  const read = new Map([[before.id, version(before)]])
  assert.equal(contributors(after).size, 2)
  const diff = changes(after, read)
  assert.equal(diff.source, true)
  assert.deepEqual(diff.newChannels, ['def'])
  read.set(after.id, version(after, read))
  assert.equal(changes(after, read), undefined)
  assert.equal(changes(before, read), undefined)
  const reread = new Map([[before.id, version(before, read)]])
  assert.equal(changes(after, reread), undefined)
})

test('combining already read fragments does not announce a channel from either fragment', () => {
  const [a, b, joined] = expanded(first, { ...other, parts: [guest] }, { ...first, eventId: part.keys[0], parts: [part, guest] })
  const read = new Map([a, b].map(story => [story.id, version(story)]))
  assert.equal(changes(joined, read), undefined)
  assert.equal(changes({ ...joined, id: b.id }, read).source, false)
  assert.deepEqual(version(joined, read).channelIds, ['abc', 'def'])
  // Reading another story from this publisher alone does not count.
  const [unrelated] = expanded({ ...other, parts: [{ ...guest, keys: ['guest.1.0'] }] })
  const elsewhere = new Map([a, unrelated].map(story => [story.id, version(story)]))
  assert.deepEqual(changes(joined, elsewhere).newChannels, ['def'])
})

test('legacy history resolves known recordings, ignores documents and stays silent when uncertain', () => {
  const [before, after] = expanded(first, { ...first, parts: [part, guest] })
  const legacy = { title: before.title, summary: before.summary, keys: before.keys, sources: [videoId, 'https://example.org/old'] }
  const read = new Map([[before.id, legacy]])
  assert.equal(changes(before, read), undefined)
  assert.deepEqual(changes(after, read).newChannels, ['def'])
  legacy.sources.push('gone')
  assert.equal(changes(after, read), undefined)
  const saved = version(after, read)
  assert.deepEqual(saved.channelIds, ['abc', 'def'])
  assert.equal(saved.sources, undefined)
})

test('withdrawal or replacement alone does not announce an extra contributor', () => {
  const [before, swapped] = expanded(first, { ...first, eventId: part.keys[0], parts: [guest] })
  assert.equal(changes(swapped, new Map([[before.id, version(before)]])), undefined)
})

test('multi-topic covers use the timestamp and cannot bypass photo review through a citation', () => {
  const [single] = render(first)
  assert.ok(pictureChoices(single).some(choice => choice.url?.includes('ytimg.com')))
  const [shared] = render(first, other)
  assert.deepEqual(pictureChoices(shared), [{ id: videoId, time: 17 }])
  const check = { claim: 'Apre il ponte.', evidence: [{ url: 'https://www.ansa.it/news' }] }
  const groups = [first, other].map(s => ({ ...s, tags: [], keys: s.parts[0].keys }))
  const items = stories([{ ...videos[0], published: 10, parts: [{ start: 17, summary: 'Apre il ponte. Apre il porto.', check }] }], groups)
  const [bridge, port] = render(...items)
  assert.deepEqual(pictureChoices(bridge), [{ id: videoId, time: 17 }])
  assert.equal(bridge.parts[0].check.claim, check.claim)
  assert.equal(port.parts[0].check, undefined)
  assert.equal(port.parts[0].photo, undefined)
})

test('publisher photos only resolve on the publisher or its specific image host', () => {
  const meta = path => '<meta property="og:image" content="' + path + '">'
  const article = 'https://www.ansa.it/news'
  assert.equal(articlePhotoUrl(article, meta('/bridge.jpg')), 'https://www.ansa.it/bridge.jpg')
  for (const rejected of ['/logo.png', '/cover.svg', 'http://www.ansa.it/photo', 'https://i.guim.co.uk/p', '//example.org/x']) {
    assert.equal(articlePhotoUrl(article, meta(rejected)), undefined)
  }
  assert.equal(articlePhotoUrl('https://www.theguardian.com/a', meta('https://i.guim.co.uk/p')), 'https://i.guim.co.uk/p')
  assert.equal(articlePhotoUrl('https://example.org/', meta('/test.png')), undefined)
})

test('both sides resolve to the right channel and a new comparison is announced only once', () => {
  const comparison = { kind: 'opinions', sides: [
    { key: part.keys[0], text: part.summary, published: 10 },
    { key: 'new.0.0', text: 'Il sindaco approva.', published: 11 }
  ] }
  const feed = {
    videos: [videos[0], { id: 'new', channelId: 'xyz', count: 1 }],
    channels: [...channels, { id: 'xyz', name: 'Radio' }],
    stories: [{ ...first, comparisons: [comparison] }, { ...other, parts: [{ ...part, videoId: 'new', keys: ['new.0.0'] }] }]
  }
  const [story] = edition(feed)
  assert.deepEqual(story.comparisons[0].sides.map(s => s.part.video.channel.name), ['Google', 'Radio'])
  const read = new Map([[story.id, version(render(first)[0])]])
  assert.equal(changes(story, read).compared.length, 1)
  read.set(story.id, version(story))
  assert.equal(changes(story, read), undefined)
  assert.equal(changes(render(first)[0], read), undefined)
  assert.deepEqual(edition({ ...feed, stories: [feed.stories[0]] })[0].comparisons, [])
})

test('separating an existing historical note does not mark a read story as updated', () => {
  const background = 'Un altro ponte è stato ristrutturato anni fa.'
  const [before] = render({ ...first, summary: first.summary + ' ' + background })
  const read = new Map([[before.id, version(before)]])
  const [after] = render({ ...first, background })
  assert.equal(changes(after, read), undefined)
})

test('a revised reading of the same draft stays read while a changed event still notifies', async () => {
  const { draftId } = await import('../public/briefing-model.js')
  const [before] = render(first)
  const read = new Map([[before.id, version(before)]])
  const after = { ...before, title: 'A Genova riapre il ponte', summary: 'Si torna a circolare.',
    draftId: draftId(before.title, before.summary) }
  assert.equal(changes(after, read), undefined)
  read.set(after.id, version(after))
  assert.equal(changes(before, read), undefined)
  const newer = { ...after, draftId: draftId('Il ponte richiude', 'Nuova chiusura.'), summary: 'Nuova chiusura.' }
  assert.equal(changes(newer, read).earlier, after.summary)
})

test('a multi-passage Short can illustrate one story unless some passages are elsewhere or hidden', () => {
  const id = 'UUSH' + 'x'.repeat(22)
  const short = { ...videos[0], count: 2, duration: 78, sourceIds: [id] }
  const next = { ...part, start: 38, keys: [videoId + '.1.0'] }
  const story = { ...first, parts: [part, next] }
  const items = (...stories) => edition({ stories, videos: [short], channels: [...channels, { id, kind: 'playlist', shorts: true }] })
  const photo = 'https://i.ytimg.com/vi/' + videoId + '/oar2.jpg'
  assert.equal(pictureChoices(items(story)[0])[0].url, photo)
  for (const [item] of [items(first), items(story, other)]) {
    assert.deepEqual(pictureChoices(item), [{ id: videoId, time: 17, short: true }])
  }
  const roundup = { ...part, videoId: '01234567890', shared: true }
  assert.equal(pictureChoices({ parts: [roundup, ...items(story)[0].parts] })[0].url, photo)
})
