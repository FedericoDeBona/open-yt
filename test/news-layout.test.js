import test from 'node:test'
import assert from 'node:assert/strict'
import { clipVideo, newsFilter, newsSections } from '../public/news.js'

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
