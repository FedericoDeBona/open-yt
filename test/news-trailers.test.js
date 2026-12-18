import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseTrailer, trailerFinder } from '../src/news-trailers.js'

const video = (title, author = 'Studio', published = '2 giorni fa') => ({ title, author, published, views: 10000, duration: 123 })

test('Game trailers prefer Italian, then subtitles, without matching a TV series or the wrong sequel', () => {
  const candidates = [
    video('The Witcher 4 Trailer ITA reaction'), video('The Witcher 3 Trailer ITA'),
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

test('A translated film title can match a distinctive name without claiming Italian audio', () => {
  const local = video('Il Signore degli Anelli - La caccia a Gollum | Teaser Trailer Ufficiale', 'Warner Bros. Italia')
  const film = 'The Lord of the Rings: The Hunt for Gollum'
  const original = video(film + ' | Official Teaser Trailer')
  assert.deepEqual(chooseTrailer([local, original], film, 'film'), { video: local, language: 'Canale italiano' })
  assert.equal(chooseTrailer([video('Astra 2 Trailer ufficiale ITA'), video('Astra - Fan Made Trailer')], 'Astra', 'film'), null)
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
})

test('A current trailer outranks a decade-old teaser, and a search failure keeps the original story usable', async () => {
  const old = video('Squadron 42 teaser subITA', 'Test', '10 anni fa')
  const fresh = video('Squadron 42 - Official Trailer')
  assert.equal(chooseTrailer([old, fresh], 'Squadron 42', 'game').video, fresh)
  const find = trailerFinder(async () => { throw Error('offline') })
  assert.equal(await find({ kind: 'game', title: 'Squadron 42' }), null)
})
