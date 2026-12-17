import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectLists, reconcileLists } from '../src/news-lists.js'
import { searchPlan } from '../src/news-feed.js'
import { getCaptions, transcriptQueue } from '../src/transcript.js'

const prefs = { interests: 'Film, serie TV, corti, giochi e geopolitica', international: false, exclude: 'Sport', rules: [] }

test('Separate releases into collections with their own links, preserving ordinary geopolitics', async () => {
  const film = { title: 'Aurora', summary: 'Trailer di Aurora', category: 'Cultura', videos: [],
    sources: [{ title: 'Aurora', url: 'https://www.ansa.it/aurora', quote: 'È in arrivo il film Aurora' }] }
  const world = { category: 'Mondo', title: 'Vertice', summary: 'Accordo', sources: [], videos: [] }
  const videos = [{ id: 'a', title: 'Nebula reveal' }, { id: 'b', title: 'Aurora trailer' },
    { id: 'c', title: 'Meteora trailer', snippet: 'La nuova serie' }, { id: 'd', title: 'Eclisse, cortometraggio' }]
  const ai = { generate: async (_, data) => data.candidates ? { entries: [
    { list: 0, name: 'Nebula', label: 'In uscita', items: [1, 2, 99] },
    { list: 1, name: 'Aurora', label: 'Riassunto episodio', items: [2] },
    { list: 1, name: 'Aurora', label: 'Nuovo film', items: [0, 2] },
    { list: 1, name: 'Meteora', label: 'Nuova serie TV', items: [3] },
    { list: 1, name: 'Eclisse', label: 'Cortometraggio', items: [4] },
    { list: 1, name: 'Vertice', label: 'Non è un film', items: [0] }
  ] } : { lists: [{ title: 'Videogiochi', query: 'gioco', english: 'game' }, { title: 'Film, serie e corti', query: 'cinema', extra: 'nuovi cortometraggi' }],
    roundup: { topic: 'Geopolitica', category: 'Mondo', italian: ['geopolitica'] } } }
  const { lists, roundup } = await searchPlan(ai, prefs, [])
  assert.equal(roundup, null)
  assert.deepEqual(lists[0].queries, [['gioco', false]])
  assert.deepEqual(lists[1].queries, [['cinema', false], ['nuovi cortometraggi', false]])
  const cards = await collectLists({ lists, articles: [world, film], prefs, ai, rules: [], search: async () => videos, now: 1 })
  assert.equal(cards.length, 3)
  assert.deepEqual(cards[0].clips.map(c => c.videoId), ['a'])
  assert.deepEqual(cards[1].clips.map(c => c.videoId), ['b', 'c', 'd'])
  assert.equal(cards[1].clips[0].label, 'Nuovo film')
  assert.equal(cards[1].clips[0].source.url, film.sources[0].url)
  assert.equal(cards[2], world)
})

test('News shares successful captions with the reader and stops its queue on the first 429', async () => {
  let now = 1000000, stored, calls = 0
  const queue = transcriptQueue({ save: value => { stored = value }, now: () => now, sleep: async ms => { now += ms } })
  const id = 'video'
  const track = { base_url: 'https://www.youtube.com/api/timedtext?v=video', language_code: 'en' }
  const fetchLimit = onLimit => getCaptions(id, { captions: { caption_tracks: [track] } }, async () => {
    calls++
    return new Response(null, { status: 429, headers: { 'Retry-After': '300' } })
  }, { news: true, onLimit })
  const news = { news: true }
  const fetchVideo = async () => ({ cues: [1] })
  const cached = queue('account:video', news, fetchVideo)
  assert.equal(await queue('account:video', {}, assert.fail), await cached)
  const pending = [queue('account:a', news, fetchLimit), queue('account:b', news, fetchLimit)]
  await Promise.all(pending.map(task => assert.rejects(task, { code: 'caption_limit' })))
  assert.equal(calls, 1)
  assert.equal(await queue('account:video', news, assert.fail), await cached)
  assert.equal(stored.all, now + 300000)
  now += 299000
  await assert.rejects(queue('account:c', {}, fetchVideo), { code: 'caption_limit' })
  now += 2000
  assert.ok(await queue('account:c', {}, fetchVideo))
  await assert.rejects(queue('account:d', { automatic: true }, fetchLimit), { code: 'caption_limit' })
  const restarted = transcriptQueue({ load: () => stored, now: () => now })
  await assert.rejects(restarted('account:d', news, fetchLimit), { code: 'caption_limit' })
  assert.equal(calls, 1)
  now += 3600000
  assert.ok(await restarted('account:d', news, fetchVideo))
})

test('A release list does not suppress a separate video comparison for the remaining interests', async () => {
  const ai = { generate: async (_, data) => data.recent
    ? { lists: [{ title: 'Film', query: 'trailer' }], roundup: { topic: '' } }
    : { topic: 'Robot', category: 'Scienza', italian: ['robotica'] } }
  const { lists, roundup } = await searchPlan(ai, { ...prefs, interests: 'Film e robot' }, [])
  assert.equal(lists.length, 1)
  assert.deepEqual(roundup.queries, [['robotica', false]])
})

test('A release selected while writing an article stays in its collection and gains the matching trailer', async () => {
  const film = { title: 'Aurora arriva a maggio', collection: 'Cinema', release: 'Aurora', category: 'Cultura',
    videos: [], sources: [{ title: 'Aurora', url: 'https://www.ansa.it/aurora', quote: 'È in arrivo il film Aurora' }] }
  const trailer = { id: 'a', title: 'Aurora trailer' }
  const cards = await collectLists({ lists: [{ title: 'Cinema', queries: [['cinema', false]] }], articles: [film],
    prefs, rules: [], search: async () => [trailer], now: 1,
    ai: { generate: async () => ({ entries: [{ list: 0, name: 'Aurora', label: 'Film', items: [1] }] }) } })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].clips.length, 1)
  assert.equal(cards[0].clips[0].videoId, trailer.id)
  assert.equal(cards[0].clips[0].source.url, film.sources[0].url)
})

test('A series presented at a games event moves to the audiovisual list with its trailer', () => {
  const games = { listing: true, topic: 'Videogiochi', clips: [
    { model: 'Terra', label: 'Nuovo gioco', videoIds: ['a'] },
    { model: 'Luna', label: 'Nuova serie animata', videoIds: ['b'] }
  ], videos: [{ id: 'a', title: 'Terra Trailer' }, { id: 'b', title: 'Luna reveal' }], sources: [] }
  const cinema = { listing: true, topic: 'Film, serie TV e corti', clips: [
    { model: 'Aria', label: 'Cortometraggio', videoIds: ['c', 'd'] }
  ], videos: [{ id: 'c', title: 'My thoughts on the Aria trailer' }, { id: 'd', title: 'Aria trailer' }], sources: [] }
  const [first, second] = reconcileLists([games, cinema])
  assert.deepEqual(first.videos.map(v => v.id), ['a'])
  assert.deepEqual(second.clips.map(c => c.videoId), ['b', 'd'])
  assert.deepEqual(reconcileLists([first, second]), [first, second])
})
