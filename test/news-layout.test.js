import test from 'node:test'
import assert from 'node:assert/strict'
import { channelsFor, coverage, deskItems, rankNews, clipGroups, clipTitle, clipVideo, newsFilter, newsSections, newsStatus, newsTheme } from '../public/news.js'

test('News keeps update messages with the selected tag and out of saved stories', () => {
  const settings = { tags: [{ name: 'Arte' }, { name: 'Cultura' }, { name: 'Viaggi' }] }
  const edition = { settings, warning: 'Arte · Video mancante. Viaggi · Analisi parziale. Riprova.' }
  assert.equal(newsStatus(edition, 'Arte'), 'Video mancante.')
  assert.equal(newsStatus(edition, 'Viaggi'), 'Analisi parziale. Riprova.')
  assert.equal(newsStatus(edition, 'Cultura'), '')
  assert.equal(newsStatus(edition, 'Salvate'), '')
  assert.equal(newsStatus({ ...edition, error: 'Errore' }, 'Arte'), 'Errore')
  assert.equal(newsStatus({ ...edition, updating: true, activeTag: 'Arte' }, 'Arte'), '')
  assert.equal(newsStatus({ settings: {}, warning: 'Riprova.' }, 'Arte'), 'Riprova.')
})

test('News separates the opening, topics, new releases and local reports in edition order', () => {
  const games = { id: 'games', listing: true, clips: [{}] }
  const screen = { id: 'screen', listing: true, clips: [{}] }
  const roundup = { id: 'digest', topic: 'Scienza', clips: [{}] }
  const nearby = { id: 'nearby', local: true }
  const articles = [games, nearby, roundup, screen, ...[1, 2, 3, 4, 5].map(id => ({ id }))]
  const edition = { articles, forYou: ['digest', 2, 'screen', 'nearby', 5, 1, 'games', 3] }
  assert.deepEqual(newsSections(newsFilter(edition, 'Per te')), {
    opening: [{ id: 2 }, { id: 5 }, { id: 1 }],
    roundups: [roundup], releases: [screen, games], local: [nearby], more: [{ id: 3 }]
  })
  assert.deepEqual(newsSections(newsFilter(edition, '#Scienza')), {
    opening: [], roundups: [roundup], releases: [], local: [], more: []
  })
  assert.deepEqual(newsSections(newsFilter(edition, 'Locali')).local, [nearby])
})

test('News previews never borrow another release’s trailer for a text-only item', () => {
  const first = { id: 'first' }, second = { id: 'second' }
  const collection = { videos: [first, second] }
  assert.equal(clipVideo(collection, { videoId: second.id }), second)
  assert.equal(clipVideo(collection, { videoId: 'missing', start: 5 }), undefined)
  assert.equal(clipVideo(collection, { videoIds: [] }), undefined)
  assert.equal(clipVideo(collection, { start: 5 }), undefined)
  const legacy = { videos: [first] }
  assert.equal(clipVideo(legacy, { start: 0 }), first)
  assert.equal(clipVideo(legacy, { videoIds: [], start: 0 }), undefined)
  assert.equal(clipVideo(legacy, {}), undefined)
})

test('Theme tabs separate local, international, technology and release stories even outside Per te', () => {
  const articles = [
    { category: 'Mondo', topic: 'Negoziati per una tregua' },
    { category: 'Mondo', topic: 'Incidente', local: true },
    { category: 'AI e tech', topic: 'Intelligenza artificiale' },
    { category: 'AI e tech', topic: 'Chip' },
    { category: 'Scienza', title: 'Ritorno sulla Luna' },
    { category: 'Cultura', listing: true, topic: 'Film, serie TV e corti' },
    { category: 'Cultura', listing: true, topic: 'Videogiochi' },
    { category: 'Geopolitica' }, { category: 'IA' }, { category: 'Mondo', title: 'Corteo ai cancelli' }
  ]
  assert.deepEqual(articles.map(newsTheme), [
    'Geopolitica', 'Locali', 'IA', 'Tech', 'Scienza', 'Cinema e TV', 'Videogiochi', 'Geopolitica', 'IA', 'Mondo'
  ])
  const edition = { articles, forYou: [] }
  assert.deepEqual(newsFilter(edition, 'IA'), [articles[2], articles[8]])
  assert.deepEqual(newsFilter(edition, 'Geopolitica'), [articles[0], articles[7]])
  assert.deepEqual(newsFilter(edition, 'Scienza'), [articles[4]])
  assert.deepEqual(newsFilter(edition, 'Locali'), [articles[1]])
})

test('Topics group non-adjacent developments while preserving distinct headlines and playback targets', () => {
  const clips = [
    { model: 'Scambio · Nuovo scambio di prigionieri', section: 'Conflitto tra due Paesi', start: 17 },
    { model: 'Accordo commerciale', start: 32 },
    { model: 'Negoziati · La delegazione riparte', section: 'conflitto tra due paesi', start: 41 },
    { model: 'Scambio · Conferenza', section: 'Politica interna', start: 51 }
  ]
  const grouped = clipGroups(clips)
  assert.deepEqual(grouped.map(g => g.items), [[clips[0], clips[2]], [clips[1]], [clips[3]]])
  assert.equal(grouped[0].section, 'Conflitto tra due Paesi')
  assert.equal(grouped[0].items[1], clips[2])
  assert.deepEqual(clips.map(c => clipTitle({ clips, weekly: true }, c)),
    ['Nuovo scambio di prigionieri', 'Accordo commerciale', 'La delegazione riparte', 'Conferenza'])
  assert.equal(clipTitle({ clips }, { ...clips[1], headline: 'Un titolo autonomo' }), 'Un titolo autonomo')
})

test('Isolated legacy products keep their names and never form implicit groups', () => {
  const clips = [{ model: 'Prodotto 1 · Voce' }, { model: 'Prodotto 1 · Immagini' }]
  assert.equal(clipGroups(clips).length, 2)
  assert.equal(clipTitle({ clips }, clips[0]), 'Prodotto 1 · Voce')
  for (const clip of clips) clip.section = 'Prodotto 1'
  assert.equal(clipTitle({ clips }, clips[0]), 'Voce')
})

test('News desk groups related passages, keeps evidence scoped and detects a changed story', () => {
  const tag = { name: 'IA e modelli', theme: 'IA' }
  const videos = [{ id: 'a', author: 'Uno', published: '2 ore fa' }, { id: 'b', author: 'Due', published: '1 hour ago' }]
  const story = { videos, sources: [], fetched: 10000000, clips: [
    { model: 'Astra · Primo', headline: 'Primo', videoId: 'a', videoIds: ['a', 'b'], start: 5 },
    { model: 'Astra · Secondo', headline: 'Secondo', videoId: 'b', start: 10 }
  ] }
  const [item] = deskItems(story, tag)
  assert.equal(item.parts.length, 2)
  assert.equal(item.parts[0].title, 'Secondo')
  assert.deepEqual(item.parts[0].videos, [videos[1]])
  assert.equal(channelsFor(item).length, 2)
  assert.equal(item.published, 6400000)
  story.clips.pop()
  const [updated] = deskItems(story, tag)
  assert.equal(updated.id, item.id)
  assert.notEqual(updated.version, item.version)
})

test('Entertainment keeps titles separate even within one roundup, and Per te rotates recent topics', () => {
  const tag = { name: 'Gaming', theme: 'Videogiochi' }
  const story = { videos: [], sources: [], fetched: 1, clips: [
    { model: 'Gioco 1 · Annuncio', section: 'Giochi' }, { model: 'Gioco 2 · Uscita', section: 'Giochi' }
  ] }
  const games = deskItems(story, tag)
  assert.equal(games.length, 2)
  assert.equal(games[0].topic, 'Gioco 1')
  assert.equal(games[0].kind, 'game')
  const [film] = deskItems(story, { name: 'Film', theme: '' })
  assert.equal(film.kind, 'film')
  assert.deepEqual(rankNews([...games, film], true), [games[0], film, games[1]])
})

test('A section is not a single event and topic navigation starts with the latest headline', () => {
  const videos = [
    { id: 'a', author: 'Uno', published: '8 ore fa' },
    { id: 'b', author: 'Due', published: '7 ore fa' }
  ]
  const story = { videos, sources: [], fetched: 100000000, clips: [
    { section: 'Esteri', model: 'Trattato', headline: 'Firmato un accordo', videoId: 'a', videoIds: ['a','b'] },
    { section: 'Esteri', model: 'Negoziati', headline: 'Ripartono le trattative', videoId: 'b' }
  ] }
  const items = deskItems(story, { name: 'Esteri', theme: 'Geopolitica' })
  assert.equal(items.length, 2)
  assert.equal(rankNews(items, false)[0].title, 'Ripartono le trattative')
  assert.equal(rankNews(items, true)[0].title, 'Firmato un accordo')
})

test('Multi-channel navigation only counts sources for the same passage', () => {
  const a = { author: 'Uno' }, b = { author: 'Due' }
  const item = { parts: [{ videos: [a] }, { videos: [b, { author: 'DUE' }] }] }
  assert.equal(coverage(item).channels.length, 1)
  item.parts[1].videos = [a, b]
  assert.deepEqual(coverage(item), { channels: [a, b], index: 1 })
})
