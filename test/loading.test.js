import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadingCards, loadingLayout } from '../public/loading.js'

test('library and channel placeholders match the content of each tab', () => {
  assert.equal(loadingLayout({ section: 'history' }), 'rows')
  assert.equal(loadingLayout({ section: 'library' }), 'playlists')
  assert.equal(loadingLayout({ section: 'library', listId: 'WL' }), 'rows')
  const channel = channelTab => loadingLayout({ section: 'channel', channelTab })
  for (const tab of ['home', 'videos', 'shorts', 'live_streams']) assert.equal(channel(tab), 'rows')
  for (const tab of ['playlists', 'releases', 'podcasts']) assert.equal(channel(tab), 'collections')
  assert.equal(channel('community'), 'posts')
})

test('feed continuations keep individual tiles in the same grid as the first page', t => {
  globalThis.document = {
    createElement() {
      return {
        append(...children) { this.children = children },
        setAttribute(name, value) { this[name] = value }
      }
    }
  }
  t.after(() => { delete globalThis.document })
  for (const section of ['home', 'search']) {
    for (const more of [false, true]) {
      const cards = loadingCards(loadingLayout({ section }), more)
      assert.equal(cards.filter(card => card.role === 'status').length, 1)
      for (const card of cards) {
        assert.match(card.className, /\btile\b/)
        assert.match(card.children[0].className, /\bposter\b/)
        assert.match(card.children[1].className, /\bplaceholder-lines\b/)
      }
    }
  }
  const music = loadingLayout({ section: 'music' })
  assert.match(loadingCards(music)[0].className, /\bmusic-stations\b/)
  assert.match(loadingCards(music, true)[0].className, /\bmusic-row\b/)
})
