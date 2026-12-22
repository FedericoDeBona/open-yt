import test from 'node:test'
import assert from 'node:assert/strict'
import { articlePhotoUrl, articlePhoto, roundupSources } from '../src/sources.js'
import { pictureChoices, showPicture } from '../public/news-pictures.js'
import { deskItems } from '../public/news-model.js'

const page = 'https://www.ansa.it/news/article.html'
const meta = url => '<meta property="og:image" content="' + url + '">'

test('Article pictures are limited to publisher metadata and that publisher’s known CDN', () => {
  assert.equal(articlePhotoUrl(page, meta('../photo.jpg')), 'https://www.ansa.it/photo.jpg')
  const cdn = 'https://images.ctfassets.net/a/press.png'
  assert.equal(articlePhotoUrl('https://openai.com/index/release/', meta(cdn)), cdn)
  for (const url of [cdn, 'http://www.ansa.it/a', 'https://www.ansa.it:1234/a', '//other.test/a',
    'https://user@www.ansa.it/a', 'data:image/png;base64,abc', '/img/logo.jpg', '/vector.svg']) {
    assert.equal(articlePhotoUrl(page, meta(url)), undefined)
  }
  assert.equal(articlePhotoUrl('https://other.test/', meta('/a.jpg')), undefined)
})

test('Image fetches reject HTML, never follow redirects and bound the downloaded size', async t => {
  let payload = '<html>Not a picture</html>'
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.redirect, 'error')
    return new Response(url === page ? meta('/image') : payload)
  })
  assert.equal(await articlePhoto(page), undefined)
  payload = Buffer.from([255, 216, 255, 0])
  assert.equal((await articlePhoto(page)).type, 'image/jpeg')
  payload = Buffer.alloc(4 * 1024 * 1024 + 1)
  await assert.rejects(articlePhoto(page), /too large/)
})

test('Two facts in one video use different frames, never the general cover or another article’s photo', () => {
  const video = { id: 'public_ID-1', duration: 600, views: 10000 }
  const source = { url: page }
  const story = { id: 'news1', videos: [video], sources: [{ url: 'https://other.test/' }, source], clips: [
    { model: 'A', videoId: video.id, imageTime: 50, source },
    { model: 'B', videoId: video.id, imageTime: 280 }
  ] }
  const [a, b] = deskItems(story, { name: 'IA' }).map(i => i.parts[0])
  assert.deepEqual(pictureChoices(a), [{ url: '/api/news/photo/news1/1' }, { id: video.id, time: 50 }])
  assert.deepEqual(pictureChoices(b), [{ id: video.id, time: 280 }])
  assert.deepEqual(pictureChoices({ ...b, videos: [] }), [])
  b.clip.imageTime = 600
  assert.deepEqual(pictureChoices(b), [])
  assert.deepEqual(pictureChoices({ ...b, shared: false }), [{ url: 'https://i.ytimg.com/vi/public_ID-1/hqdefault.jpg' }])
})

test('A linked release retains the opening announcement ahead of repeated model comparisons', async t => {
  const url = 'https://www.anthropic.com/aurora-nebula'
  const image = 'https://assets.claude.com/cover.jpg'
  assert.equal(articlePhotoUrl(url, meta(image)), image)
  assert.equal(articlePhotoUrl(page, meta(image)), undefined)
  const lead = 'Introducing Aurora, our latest model for working with images and audio.'
  const body = '<p>Aurora and Nebula have different results on this particular benchmark.</p>'.repeat(6)
  t.mock.method(globalThis, 'fetch', async () => new Response('<article><p>' + lead + '</p>' + body + '</article>'))
  const [article] = await roundupSources([url], true)
  assert.ok(article.text.startsWith(lead))
})

test('An already read page needs only the approved image request for its cover', async t => {
  const article = 'https://www.ansa.it/news/copertina.html'
  const image = 'https://www.ansa.it/notizie/aurora.jpg'
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url)
    return new Response(url === article ? meta(image) + '<article><p>Aurora è la nuova missione per studiare gli oceani e le correnti marine.</p></article>'
      : Buffer.from([255, 216, 255, 0]))
  })
  await roundupSources([article], true)
  assert.equal((await articlePhoto(article)).type, 'image/jpeg')
  assert.deepEqual(requests, [article, image])
})

test('A thumbnail is visible before a slow publisher responds, then the publisher photo wins', async t => {
  const delayed = Promise.withResolvers()
  const painted = []
  class TestImage {
    naturalWidth = 600
    naturalHeight = 300
    decode() { return this.src.startsWith('/api/') ? delayed.promise : Promise.resolve() }
    cloneNode() { return { src: this.src } }
  }
  t.after(() => { delete globalThis.Image })
  globalThis.Image = TestImage
  const slot = { isConnected: true, replaceChildren(image) { painted.push(image.src) } }
  const part = { photo: '/api/news/photo/test/1', clip: {}, videos: [{ id: 'public_ID-3', duration: 600, views: 10000 }] }
  const job = showPicture(slot, part)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(painted, ['https://i.ytimg.com/vi/public_ID-3/hqdefault.jpg'])
  delayed.resolve()
  await job
  assert.equal(painted.at(-1), part.photo)
  await showPicture(slot, part)
  assert.equal(painted.at(-1), part.photo)
})
