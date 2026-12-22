import test from 'node:test'
import assert from 'node:assert/strict'
import { articlePhotoUrl, articlePhoto, roundupSources } from '../src/sources.js'
import { pictureChoices } from '../public/news-pictures.js'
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
