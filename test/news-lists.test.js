import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectLists, reconcileLists } from '../src/news-lists.js'
import { searchPlan } from '../src/news-feed.js'
import { chooseTrailer, trailerFinder } from '../src/news-trailers.js'

const prefs = { interests: 'Film, serie TV, corti, giochi e geopolitica', international: false, exclude: 'Sport', rules: [] }

test('Separate releases into collections with their own links, preserving ordinary geopolitics', async () => {
  const film = { title: 'Aurora', collection: 'Film, serie e corti', release: 'Aurora',
    summary: 'Trailer di Aurora', category: 'Cultura', videos: [],
    sources: [{ title: 'Aurora', url: 'https://www.ansa.it/aurora', quote: 'È in arrivo il film Aurora' }] }
  const world = { category: 'Mondo', title: 'Vertice', summary: 'Accordo', sources: [], videos: [] }
  const videos = [{ id: 'a', title: 'Nebula reveal' }, { id: 'b', title: 'Aurora trailer' },
    { id: 'c', title: 'Meteora trailer', snippet: 'La nuova serie' }, { id: 'd', title: 'Eclisse, cortometraggio' }]
  const ai = { generate: async (_, data) => data.candidates ? { entries: [
    { list: 0, name: 'Nebula', label: 'In uscita', items: [1, 2, 99] },
    { list: 1, name: 'Aurora', label: 'Riassunto episodio', items: [2] },
    { list: 1, name: 'Aurora', label: 'Nuovo film', items: [0, 2] },
    { list: 0, name: 'Meteora', label: 'Nuova serie TV', items: [3] },
    { list: 1, name: 'Eclisse', label: 'Cortometraggio', items: [4] },
    { list: 1, name: 'Vertice', label: 'Non è un film', items: [0] }
  ] } : { lists: [{ title: 'Videogiochi', query: 'gioco', english: 'game' }, { title: 'Film, serie e corti', query: 'cinema', extra: 'nuovi cortometraggi' }],
    roundup: { topic: 'Geopolitica', category: 'Mondo', italian: ['geopolitica'] } } }
  const { lists, roundup } = await searchPlan(ai, prefs, [])
  assert.equal(roundup, null)
  assert.deepEqual(lists[0].queries, [['gioco', false]])
  assert.deepEqual(lists[1].queries, [['cinema', false], ['nuovi cortometraggi', false]])
  const cards = await collectLists({ lists, articles: [world, film], prefs, ai, rules: [], search: async () => videos, now: 1 })
  // The model placed the TV series among the games. Its trailer should follow it.
  const [games, screen, remaining] = reconcileLists(cards)
  assert.deepEqual(games.videos.map(v => v.id), ['a'])
  assert.deepEqual(screen.clips.map(c => c.videoId).sort(), ['b', 'c', 'd'])
  assert.equal(screen.clips.find(c => c.videoId === 'b').source.url, film.sources[0].url)
  assert.equal(remaining, world)
})

const video = title => ({ title, author: 'Studio', published: '2 giorni fa', views: 10000, duration: 123 })

test('Game trailers prefer Italian, then subtitles, without matching a TV series or the wrong sequel', () => {
  const candidates = [
    { ...video('The Witcher 4 Trailer ITA'), views: 16 }, video('The Witcher 4 Trailer ITA reaction'), video('The Witcher 3 Trailer ITA'),
    video('The Witcher Stagione 4 Trailer italiano'), video('The Witcher IV | Official Trailer'),
    video('The Witcher 4 trailer sub ITA'), video('The Witcher 4 trailer doppiato in italiano')
  ]
  const pick = () => chooseTrailer(candidates, 'The Witcher 4', 'game')
  assert.equal(pick().language, 'Italiano')
  candidates.pop()
  assert.equal(pick().language, 'Sub ITA')
  candidates.pop()
  assert.equal(pick().video, candidates.pop())
  assert.equal(pick(), null)
})

test('Trailer search shares in-flight requests and caches by title and type, without sending arbitrary URLs', async () => {
  const requests = []
  const find = trailerFinder(async q => {
    requests.push(q)
    return q.includes('italiano') ? [] : [video('Ocean - Official Trailer')]
  })
  const film = { title: 'Ocean', kind: 'film' }
  const [a, b] = await Promise.all([find(film), find(film)])
  assert.equal(a.video.title, 'Ocean - Official Trailer')
  assert.equal(a, b)
  assert.equal(await find(film), a)
  assert.equal(requests.length, 2)
  await find({ ...film, kind: 'game' })
  assert.equal(await find({ ...film, title: 'https://example.org' }), null)
  assert.equal(await find({ ...film, kind: 'other' }), null)
  assert.equal(requests.length, 4)
  const offline = trailerFinder(async () => { throw Error('offline') })
  assert.equal(await offline(film), null)
})
