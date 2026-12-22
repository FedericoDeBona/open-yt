import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeTags, createNews, makeTagRecap } from '../src/news.js'
import { topicName } from '../public/news-topic.js'
import { siteAddress, publicAddress, siteFeed, siteUrl } from '../src/news-sites.js'
import { newsEntries, newsIndex, publisherUrl, siteEntries } from '../src/sources.js'

const host = 'www.studionord.news'
const root = 'https://' + host + '/'
const prompt = 'Carnia, cerca anche qui ' + host
const now = Date.UTC(2026, 11, 22)
const date = new Date(now).toISOString()
const quote = 'Iniziano domani i lavori di restauro della biblioteca comunale a Ovaro.'
const line = quote + ' La sala resterà chiusa per tutta la settimana.'
const rss = `<rss><channel><item><title>Biblioteca di Ovaro</title><link>${root}ovaro/</link>
  <pubDate>${date}</pubDate><category><![CDATA[Carnia]]></category><description>Breve</description>
  <content:encoded><![CDATA[<p>${line}</p>]]></content:encoded></item></channel></rss>`
const settings = { mode: 'manual', times: ['09:00'], hours: 2, engine: 'default' }

test('Inline domains and explicit feed addresses survive edits as separate tag settings', () => {
  for (const input of [prompt, 'Carnia, cerca anche qui ' + root, 'Carnia su ' + host]) {
    const [tag] = normalizeTags([{ prompt: input, sites: [root, root + 'feed/'] }])
    assert.equal(topicName(input), 'Carnia')
    assert.equal(tag.prompt, 'Carnia')
    assert.deepEqual(tag.sites, [root, root + 'feed/'])
    assert.deepEqual(normalizeTags([tag]), [tag])
  }
  assert.equal(normalizeTags([{ prompt: 'Carnia, escludi ' + host }])[0].sites, undefined)
  assert.equal(normalizeTags([{ prompt: 'Notizie su Node.js' }])[0].prompt, 'Notizie su Node.js')
  const [tag] = normalizeTags([{ prompt: 'Carnia, ' + host + ', escludi sport' }])
  assert.equal(tag.prompt, 'Carnia, escludi sport')
  let state = { settings: { ...settings, tags: [tag] }, articles: [{ tag: 'Carnia', title: 'Evento', clips: [], videos: [] }] }
  const reload = () => createNews({ engine: () => ({}), load: () => structuredClone(state), persist: (_, data) => { state = data } })
  assert.deepEqual(reload().view().settings.tags[0].sites, [root])
  reload().configure({ ...settings, tags: [{ ...tag, sites: [] }] })
  assert.equal(state.articles[0].topicChanged, true)
  assert.equal(reload().view().settings.tags[0].sites, undefined)
})

test('Only public domains with ordinary HTTPS paths are accepted, with a bounded list per tag', () => {
  for (const site of ['localhost', '127.0.0.1', '[::1]', 'example.local', 'internal.lan', 'http://user:pass@example.org',
    root + '?token=private', root + '#private', host + ':8080', 'file:///path', 'bad name', 123]) {
    assert.equal(siteAddress(site), undefined)
    assert.throws(() => normalizeTags([{ prompt: 'Carnia', sites: [site] }]), { status: 400 })
  }
  assert.throws(() => normalizeTags([{ prompt: 'Carnia', sites: Array.from({ length: 6 }, (_, i) => i + '.news.it') }]), { status: 400 })
  for (const ip of ['127.0.0.1', '0.0.0.0', '10.0.0.1', '169.254.169.254', '172.31.0.1', '192.168.1.1',
    '100.64.1.1', '198.18.1.1', '224.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(publicAddress(ip), false)
  assert.equal(publicAddress('8.8.8.8'), true)
  for (const link of ['http://' + host, 'https://example.org/', '//evil.' + host, 'https://user@' + host]) {
    assert.equal(siteUrl(host, link, root), undefined)
  }
  assert.equal(siteUrl(host, 'https://studionord.news/test'), 'https://studionord.news/test')
  assert.equal(publisherUrl(root), undefined)
})

test('Discovery prefers the advertised feed, skips comments and foreign hosts, and accepts direct Atom feeds', async () => {
  const calls = []
  const download = async (site, url) => {
    calls.push(url)
    assert.equal(site, host)
    const html = ['https://elsewhere.org/rss', '/comments/feed/', '/custom.xml'].map(link =>
      '<link rel="alternate" type="application/rss+xml" href="' + link + '">').join('')
    return { url, bytes: Buffer.from(url === root ? html : rss) }
  }
  const result = await siteFeed(root, download)
  assert.deepEqual(calls, [root, root + 'custom.xml'])
  assert.deepEqual(siteEntries(result, now), [{ title: 'Biblioteca di Ovaro', url: root + 'ovaro/', categories: 'Carnia', text: line, time: now, site: host }])
  assert.deepEqual(siteEntries(result, now + 86400000 * 4), [])
  assert.deepEqual(newsEntries(rss, now), [])
  assert.deepEqual(newsEntries(rss.replace(root, 'https://www.ansa.it/'), now, root), [])
  const atom = `<feed><entry><title>Avviso</title><published>${date}</published><link rel="self" href="/atom"/>
    <link rel="alternate" href="/article"/><summary>${line}</summary></entry></feed>`
  const direct = await siteFeed(root + 'atom', async (_, url) => ({ url, bytes: Buffer.from(atom) }))
  assert.equal(siteEntries(direct, now)[0].url, root + 'article')
})

test('Without RSS, only dated articles from the same site are used', async () => {
  const html = ['/local', 'https://other.example.org/news'].map(url => `<article><h2><a href="${url}">Ovaro</a></h2>
    <time datetime="${date}"></time><p>${line}</p></article>`).join('')
  const result = await siteFeed(root, async (_, url) => ({ url, bytes: Buffer.from(html) }))
  assert.deepEqual(siteEntries(result, now).map(s => s.url), [root + 'local'])
  await assert.rejects(siteFeed(root, async () => { throw Error('offline') }))
})

test('A requested local feed can document news by category alone and stays scoped to the tag', async t => {
  const [tag] = normalizeTags([{ prompt }])
  const feedsByUrl = new Map([['site:' + root, Promise.resolve(newsEntries(rss, now, root))]])
  t.mock.method(globalThis, 'fetch', async () => new Response(''))
  const index = options => newsIndex({ ...options, feedsByUrl })
  const story = await makeTagRecap({ tag, settings: { ...settings, international: false }, account: {}, rules: [], previous: [], now,
    search: async q => { assert.equal(q, 'Carnia'); return [] }, index,
    ai: { generate: async (_, data) => {
      if (!data.web) return {}
      assert.equal(data.web[0].categories, 'Carnia')
      assert.equal(data.web[0].publisher, host)
      const article = { model: 'Biblioteca', headline: 'Lavori a Ovaro', summary: line, refs: [{ id: 0, quote }] }
      return { articles: [article, { ...article, summary: quote }] }
    } } })
  assert.equal(story.clips.length, 1)
  assert.equal(story.clips[0].source.url, root + 'ovaro/')
  assert.deepEqual((await index({})).headlines, [])
  feedsByUrl.set('site:' + root, Promise.reject(Error('offline')))
  assert.deepEqual((await index({ sites: [root] })).unavailable, [host])
})
