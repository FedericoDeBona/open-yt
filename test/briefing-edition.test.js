import { test } from 'node:test'
import assert from 'node:assert/strict'
import { edition, groupsFor, matching, changes, version } from '../public/briefing-model.js'
import { pictureChoices } from '../public/briefing-pictures.js'
import { newsBrands } from '../public/briefing-brands.js'
import { articlePhotoUrl } from '../src/sources.js'
import { stories } from '../src/briefing.js'

const videoId = 'abcdefghijk'
const part = { videoId, start: 17, published: 10, summary: 'Apre il ponte.', keys: [videoId + '.0.0'] }
const first = { section: 'Politica', topic: 'Italia', title: 'Il ponte', summary: part.summary, parts: [part], insights: [] }
const other = { ...first, title: 'Il porto', parts: [{ ...part, keys: [videoId + '.0.1'], summary: 'Apre il porto.' }] }
const videos = [videoId, 'new'].map(id => ({ id, channelId: 'abc', count: 1 }))
const channels = [{ id: 'abc', name: 'Google', error: 'temporary' }]
const render = (...stories) => edition({ stories, videos, channels })

test('headlines with a shared timestamp keep separate reading history and bookmarks', () => {
  const [a, b] = render(first, other)
  const read = new Map([[a.id, version(a)]])
  assert.equal(matching(read, b), undefined)
  assert.equal(changes(b, read), undefined)
  assert.equal(matching(new Map([[a.id, a]]), b), undefined)
  assert.equal(changes(a, read), undefined)
  assert.deepEqual(newsBrands(a), [])
  assert.equal(newsBrands({ ...b, title: 'Novità per ChatGPT' })[0].name, 'OpenAI')
})

test('the first item in each subtopic keeps its rank, with separate sections and no catch-all grouping', () => {
  const [a, b] = render(first, other)
  const c = { ...a, id: 'c', section: 'Economia' }
  const d = { ...a, id: 'd', topic: 'Altri temi' }
  const e = { ...d, id: 'e' }
  const groups = groupsFor([b, c, a, d, e])
  assert.deepEqual(groups.map(g => g.stories), [[b, a], [c], [d], [e]])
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

test('a new source or edited text is recognised even after regrouping', () => {
  const [a] = render(first)
  const read = new Map([[a.id, version(a)]])
  const [revised] = render({ ...first, summary: 'Il ponte è aperto.', parts: [
    part, { ...part, keys: ['new.0.0'], videoId: 'new' }
  ] })
  const diff = changes(revised, read)
  assert.equal(diff.source, true)
  assert.equal(diff.earlier, first.summary)
  assert.deepEqual(diff.added, [])
})

test('multi-topic covers use the timestamp and only the checked sentence can provide an article photo', () => {
  const [single] = render(first)
  assert.ok(pictureChoices(single).some(choice => choice.url?.includes('ytimg.com')))
  const [shared] = render(first, other)
  assert.deepEqual(pictureChoices(shared), [{ id: videoId, time: 17 }])
  const check = { claim: 'Apre il ponte.', evidence: [{ url: 'https://www.ansa.it/news' }] }
  const groups = [first, other].map(s => ({ ...s, tags: [], keys: s.parts[0].keys }))
  const items = stories([{ ...videos[0], published: 10, parts: [{ start: 17, summary: 'Apre il ponte. Apre il porto.', check }] }], groups)
  const [bridge, port] = render(...items)
  assert.equal(pictureChoices(bridge)[0].url, '/api/briefing/photo/' + videoId + '.0.0')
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
