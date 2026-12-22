import test from 'node:test'
import assert from 'node:assert/strict'
import { channelsFor, coverage, deskItems, newsPage, rankNews, clipVideo, newsFilter, newsSections, newsStatus } from '../public/news.js'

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
  const roundup = { id: 'digest', topic: 'Scienza', category: 'Scienza', clips: [{}] }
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
  assert.deepEqual(newsFilter(edition, 'Scienza'), [roundup])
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
  assert.equal(coverage(item).channels.length, 2)
  story.clips[0].videoIds = ['a']
  const [separate] = deskItems(story, tag)
  assert.equal(coverage(separate).channels.length, 1)
  assert.equal(channelsFor(separate).length, 2)
  const other = { ...story, clips: [{ model: 'Altro', headline: 'Altro', videoId: 'a' }] }
  const [older] = deskItems(other, tag)
  assert.equal(rankNews([older, item], false)[0], item)
  story.clips.pop()
  const [updated] = deskItems(story, tag)
  assert.equal(updated.id, item.id)
  assert.notEqual(updated.version, item.version)
})

test('Popularity counts distinct publishers for one fact before recency, then limits the visible edition', () => {
  const item = (id, published, hosts) => ({ id, published, tag: 'Scienza', parts: [
    { clip: {}, sources: hosts.map((host, i) => ({ url: 'https://' + host + '/' + i })), videos: [] }
  ] })
  const popular = item('first', 1, ['a.it', 'b.it', 'c.it'])
  const second = item('second', 2, ['a.it', 'b.it'])
  const recent = item('third', 9999999999, ['a.it', 'www.a.it', 'a.it'])
  recent.parts.push(item('other', 3, ['d.it']).parts[0])
  const others = Array.from({ length: 10 }, (_, i) => item('story' + i, 100 + i, ['a.it']))
  const ranked = rankNews([...others, recent, second, popular])
  assert.deepEqual(ranked.slice(0, 4), [popular, second, recent, others[9]])
  const labels = { first: 'Stesso tema', third: 'Stesso tema' }
  const page = (category, pages) => newsPage(ranked, labels, category, pages).flatMap(group => group.items)
  assert.equal(page().length, 8)
  assert.deepEqual(page().slice(0, 3), [popular, second, recent])
  assert.equal(page('Scienza').length, 6)
  assert.equal(page('Scienza', 2).length, 12)
  assert.deepEqual(page('Salvate'), ranked)
  assert.equal(new Set(page('Scienza', 3)).size, ranked.length)
})

test('Visible themes stay together across popularity tiers and never borrow a hidden story', () => {
  const ranked = [7, 6, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1].map((count, i) => ({
    id: 's' + i, tag: 'Tecnologia', parts: [{ clip: {}, sources: [],
      videos: Array.from({ length: count }, (_, n) => ({ author: 'Canale ' + n })) }]
  }))
  const hidden = { s5: 'Modelli', s11: 'Modelli' }
  assert.deepEqual(newsPage(ranked, hidden, 'Tecnologia'), [{ title: '', items: ranked.slice(0, 6) }])
  const labels = { s0: 'Sicurezza', s1: 'Strumenti', s2: 'Sicurezza', s3: 'Strumenti', s4: 'Strumenti', s5: 'Sicurezza' }
  const page = newsPage(ranked, labels, 'Tecnologia')
  assert.deepEqual(page, [
    { title: 'Sicurezza', items: [ranked[0], ranked[2], ranked[5]] },
    { title: 'Strumenti', items: [ranked[1], ranked[3], ranked[4]] }
  ])
  const generic = { ...labels, s0: 'Altre tecnologie', s2: 'Altre tecnologie', s5: 'Altre tecnologie' }
  assert.deepEqual(newsPage(ranked, generic, 'Tecnologia'), [{ title: '', items: ranked.slice(0, 6) }])
  const more = newsPage(ranked, labels, 'Tecnologia', 2)
  assert.deepEqual(more.slice(0, 2), page)
  assert.deepEqual(more[2].items, ranked.slice(6))
  const filtered = ranked.slice(1, 5)
  assert.deepEqual(newsPage(filtered, labels, 'Tecnologia'), [{ title: '', items: filtered }])
  assert.deepEqual(newsPage([], labels, 'Tecnologia'), [])
})
