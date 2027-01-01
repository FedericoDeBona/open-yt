import { test } from 'node:test'
import assert from 'node:assert/strict'
import { citedPictures, coverReference, findCovers, selectPictures } from '../src/briefing-covers.js'
import { createBriefing } from '../src/briefing.js'
import { articlePhoto, commonsThumbnail } from '../src/sources.js'
import { frameTime, hasDetail, largeEnough, pictureChoices } from '../public/briefing-pictures.js'
import { sectionsFor } from '../public/briefing-model.js'

const lookup = (articles, search) => findCovers(articles, search, [], async () => [])
const image = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a8/Palazzo.jpg/1280px-Palazzo.jpg'
const row = { title: 'Nazioni Unite', pageimage: 'Palazzo.jpg', thumbnail: { source: image, width: 1280, height: 768 } }
const story = { title: 'Stallo all’ONU', section: 'Esteri', tags: ['ONU'], summary: 'Le trattative proseguono.' }
const cover = { image, page: 'https://commons.wikimedia.org/wiki/File:Palazzo.jpg', subject: 'Nazioni Unite' }

test('external photo discovery uses actual search URLs and resolves aliases in every batch', async () => {
  const articles = [story, ...Array.from({ length: 60 }, (_, i) => ({ ...story, tags: ['Tema ' + i] }))]
  let calls = 0
  const covers = await lookup(articles, async titles => {
    calls++
    assert.ok(titles.length <= 50)
    return { query: { redirects: [{ from: 'ONU', to: 'Nazioni Unite' }], pages: [row] } }
  })
  assert.equal(calls, 2)
  assert.deepEqual(covers[0], cover)
  const ref = coverReference(cover)
  assert.equal(pictureChoices({ cover: ref, parts: [{ videoId: '01234567890', start: 4 }] })[0].url, ref.url)
  assert.deepEqual(await lookup([story], async () => { throw Error('offline') }), [undefined])
  assert.deepEqual(await lookup([story], async () => ({ query: { pages: [] } })), [null])
})

test('the photo proxy checks the source again and never requests arbitrary URLs', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls++
    assert.equal(url, image)
    assert.equal(opts.redirect, 'error')
    return new Response(Uint8Array.from([255, 216, 255, 1]))
  })
  for (const url of [image.replace('https:', 'http:'), image.replace('.org/', '.org.example/'),
    image.replace('thumb.', 'user@thumb.'), image.replace('commons', 'it'), image + '.svg']) {
    assert.equal(commonsThumbnail(url), undefined)
    assert.equal(await articlePhoto(cover.page, url), undefined)
  }
  assert.equal((await articlePhoto(cover.page, image)).type, 'image/jpeg')
  assert.equal(calls, 1)
})

test('a saved event acquires an illustration during refresh, never as evidence or a new story', async () => {
  const id = 'UC' + 'x'.repeat(22)
  const saved = { revision: 1, edited: true, channels: [{ id, attempt: 1 }], exclusions: [],
    videos: [{ id: '01234567890', channelId: id, published: 1, parts: [{ ...story, start: 1 }] }],
    groups: [{ ...story, keys: ['01234567890.0.0'] }] }
  let calls = 0
  const feed = createBriefing({ load: () => saved, persist: () => {}, account: () => ({}), now: () => 10,
    covers: async items => { calls++; assert.equal(items.length, 1); return [cover] } })
  await feed.refresh()
  const { stories } = feed.view()
  assert.equal(stories.length, 1)
  assert.equal(stories[0].parts[0].check, undefined)
  assert.equal(stories[0].cover.page, cover.page)
  assert.ok(!JSON.stringify(stories).includes(image))
  const key = stories[0].cover.url.split('/').pop()
  assert.deepEqual(feed.getCover(key), cover)
  feed.setExcluded('ONU', true)
  assert.equal(feed.getCover(key), undefined)
  feed.setExcluded('ONU', false)
  feed.remove(id)
  assert.equal(feed.getCover(key), undefined)
  assert.equal(calls, 1)
})

test('the tab bar keeps AI News first and makes additional international labels selectable', () => {
  const labels = ['Mondo', 'Serbia', 'Iran', 'ONU', 'AI News', 'Iran', 'Armenia']
  assert.deepEqual(sectionsFor(labels.map(section => ({ section }))), ['AI News', 'Iran', 'ONU', 'Armenia', 'Serbia', 'Mondo'])
})

test('translated pages supply alternative photos without guessing URLs or changing the topic', async () => {
  const alternate = image.replaceAll('Palazzo', 'Assembly')
  const result = await lookup([story, story], async (titles, english) => {
    if (english) {
      assert.deepEqual(titles, ['United Nations'])
      return { query: { pages: [{ ...row, title: 'United Nations', pageimage: 'Assembly.jpg',
        thumbnail: { ...row.thumbnail, source: alternate } }] } }
    }
    return { query: { pages: [{ ...row, title: 'ONU', langlinks: [{ lang: 'en', title: 'United Nations' }] }] } }
  })
  assert.deepEqual(result.map(c => c.image), [image, alternate])
  assert.equal(result[1].subject, 'ONU')
})

test('covers for ungrouped passages stay tied to the exact remaining sentences across restart', async () => {
  const id = 'UC' + 'x'.repeat(22)
  const saved = { revision: 1, edited: true, channels: [{ id, attempt: 1 }], exclusions: [],
    videos: [{ id: '01234567890', channelId: id, published: 1, parts: [
      { ...story, start: 1, summary: 'Le trattative proseguono. Nuovo vertice.' }
    ] }], groups: [] }
  const open = () => createBriefing({ load: () => saved, persist: () => {}, account: () => ({}), now: () => 10,
    covers: async items => items.map(() => cover) })
  const feed = open()
  await feed.refresh()
  const restarted = open()
  const key = restarted.view().stories[0].cover.url.split('/').pop()
  assert.deepEqual(restarted.getCover(key), cover)
  saved.groups.push({ ...story, keys: ['01234567890.0.0'] })
  assert.equal(restarted.getCover(key), undefined)
  assert.equal(restarted.view().stories.at(-1).cover, undefined)
})

test('journalistic photos take priority, flags and previously used illustrations are skipped', async () => {
  const { photoScore } = await import('../src/sources.js')
  assert.equal(photoScore('Nuovi raid a Gaza', 'Una festa di Natale a Gaza'), 0)
  assert.ok(photoScore('Catherine Pollard alla guida ONU', 'ONU, Catherine Pollard presta giuramento') > 0)
  const press = async () => [[{ page: 'https://www.ansa.it/articolo', image: 'https://www.ansa.it/foto.jpg', context: true }]]
  const [picture] = await findCovers([story], assert.fail, [], press)
  assert.equal(picture.page, 'https://www.ansa.it/articolo')
  const search = async () => ({query:{pages:[{...row,title:'ONU'}]}})
  assert.deepEqual(await findCovers([story], search, [image], async () => []), [null])
  assert.deepEqual(await lookup([story], async () => ({query:{pages:[{...row,title:'ONU',pageimage:'Flag_of_the_UN.svg'}]}})), [null])
})

test('cover queries use the article and its visual subjects with no brand or category substitutions', async () => {
  const subjects = []
  const article = { title: 'OpenAI incontra il governo', section: 'Politica', tags: [], index: { photos: ['Sala del consiglio'] } }
  await lookup([article], async titles => {
    subjects.push(...titles)
    return { query: { pages: [] } }
  })
  assert.deepEqual(subjects, ['Sala del consiglio'])
})

test('only the checked sentence nominates a photo and a citation alone cannot bypass visual review', async () => {
  const part = { cover: { page: 'https://www.ansa.it/articolo', image: 'https://www.ansa.it/foto.jpg' } }
  const check = { evidence: [{ url: part.cover.page, title: 'Un altro fatto' }], verdict: 'unknown' }
  assert.deepEqual(citedPictures([{ part }]), [])
  assert.deepEqual(citedPictures([{ part, check: { ...check, verdict: 'false' } }]), [])
  const citations = citedPictures([{ part, check }])
  assert.deepEqual(citations, [{ ...part.cover, headline: 'Un altro fatto', context: true }])
  const run = vote => findCovers([{ ...story, citations }], async () => ({ query: { pages: [] } }), [], async () => [],
    (articles, choices) => selectPictures(articles, choices, async (_, { articoli }) => {
      assert.equal(articoli[0].opzioni[0].pagina, check.evidence[0].title)
      assert.ok(!JSON.stringify(articoli).includes('https:'))
      return { scelte: [{ id: 0, ...vote }] }
    }))
  assert.deepEqual(await run({ indice: null }), [null])
  assert.deepEqual(await run({ indice: 0, tipo: 'altro' }), [null])
  assert.deepEqual(await run({ indice: 0, tipo: 'evento', image: 'https://example.org' }), [{ ...part.cover, context: true }])
  assert.deepEqual(await run({ indice: 1, tipo: 'evento' }), [undefined])
})

test('the actual Commons file must depict the subject, and tracking parameters cannot create duplicate covers', async () => {
  const article = { ...story, title: 'Amalia Rossi presenta il software Orizzonte', tags: ['Amalia Rossi', 'Un altro soggetto'] }
  const person = { ...row, title: 'Amalia Rossi', pageimage: 'Amalia_Rossi.jpg' }
  const run = (raffigura, tipo, used = []) => findCovers([article], async () => ({ query: { pages: [
    person, { ...row, title: 'Un altro soggetto', thumbnail: { ...row.thumbnail, source: image.replaceAll('Palazzo', 'Altro') } }
  ] } }), used, async () => [], (a, c) => selectPictures(a, c, async (_, { articoli }) => {
    assert.equal(articoli[0].opzioni.length, 1)
    assert.equal(articoli[0].opzioni[0].file, 'File:Amalia_Rossi.jpg')
    return { scelte: [{ id: 0, indice: 0, tipo, raffigura }] }
  }))
  assert.equal((await run('Amàlia Rossi', 'persona'))[0].subject, 'Amalia Rossi')
  assert.deepEqual(await run('Palazzo delle imprese', 'luogo'), [null])
  assert.deepEqual(await run('Amalia Rossi', 'persona', [image + '?utm_source=other']), [null])
})

test('a passage boundary prevents a preview from drifting into the next story', () => {
  const video = { id: '01234567890', published: 10, duration: 60, parts: [{ start: 17, summary: 'Uno.' }, { start: 19, summary: 'Due.' }] }
  const [item] = (createBriefing({ load: () => ({ revision: 1, edited: true, videos: [video], channels: [],
    groups: [{ ...story, keys: [video.id + '.0.0'] }] }), now: () => 10, persist: () => {} })).view().stories
  assert.deepEqual(pictureChoices(item)[0], { id: video.id, time: 17, end: 19 })
})

test('full-size video frames stay inside narrow passages and the recording', () => {
  assert.equal(frameTime(39, 78, 100), 45)
  assert.equal(frameTime(39, 40, 100), 39.4)
  assert.equal(frameTime(39, 70, 40), 39.4)
  assert.equal(frameTime(39, undefined, 40), 39.4)
  assert.equal(frameTime(40, 70, 40), undefined)
  assert.equal(frameTime(40, 40, 60), undefined)
})

test('tiny storyboard frames and YouTube placeholders cannot become covers', () => {
  for (const [w, h] of [[50, 90], [160, 90], [480, 360], [320, 620], [1024, 250]]) {
    assert.equal(largeEnough(w, h), false)
  }
  assert.equal(largeEnough(1080, 1920), true)
  assert.equal(largeEnough(1280, 720), true)
  assert.equal(largeEnough(640, 360), true)
})

test('sparse picture choices use contiguous request ids and keep the original story and file', async () => {
  const cited = { image: 'https://www.ansa.it/file.jpg', page: 'https://www.ansa.it/articolo', headline: 'Un vertice alle Nazioni Unite' }
  const site = { ...cover, page: 'https://commons.wikimedia.org/wiki/File:Palazzo_delle_Nazioni_Unite.jpg', subject: 'Palazzo delle Nazioni Unite' }
  const stories = [story, story, story, { title: 'Nuovo vertice al Palazzo delle Nazioni Unite' }]
  const picks = await selectPictures(stories, [[], [cited], [], [site]], async (_, { articoli }) => {
    assert.deepEqual(articoli.map(r => r.id), [0, 1])
    return { scelte: [
      { id: 1, indice: 0, tipo: 'luogo', raffigura: 'Palazzo delle Nazioni Unite' },
      { id: 0, indice: 0, tipo: 'evento' }
    ] }
  })
  assert.equal(picks[0], undefined)
  assert.equal(picks[1], cited)
  assert.equal(picks[2], undefined)
  assert.equal(picks[3], site)
})

test('press review compares captions and files, keeps only the chosen URL and ignores dates alone', async t => {
  const { photoScore, publisherCovers } = await import('../src/sources.js')
  assert.equal(photoScore('Olimpiadi di matematica a gennaio 2026', 'Tour di gennaio 2026'), 0)
  const published = Date.now() - 86400000
  const article = { title: 'Crollo del controsoffitto a Pistoia', published }
  const feed = ['foto', 'scena'].map((name, i) => `<item>
    <link>https://www.ansa.it/${name}</link><pubDate>${new Date(published).toUTCString()}</pubDate>
    <title>Pistoia, crollo del controsoffitto</title>
    ${i ? '<media:content url="/piccola.jpg" width="100"/>' : '<enclosure url="/foto.jpg" type="image/jpeg"/><media:title>Ambulanza di repertorio</media:title>'}
  </item>`).join('')
  t.mock.method(globalThis, 'fetch', async url => new Response(url.endsWith('/cronaca_rss.xml') ? '<rss>' + feed + '</rss>'
    : url.endsWith('/scena') ? '<meta property="og:image" content="/soccorsi.jpg"><div id="article-main-image-caption">I soccorsi sul posto</div>' : ''))
  const covers = await findCovers([article], async () => ({ query: { pages: [] } }), [], publisherCovers,
    (a, c) => selectPictures(a, c, async (_, { articoli }) => {
      const options = articoli[0].opzioni
      assert.equal(options.length, 2)
      assert.ok(options.some(o => o.didascalia === 'Ambulanza di repertorio'))
      const scene = options.find(o => o.file === 'soccorsi.jpg')
      assert.equal(scene.didascalia, 'I soccorsi sul posto')
      return { scelte: [{ id: 0, indice: scene.indice, tipo: 'evento' }] }
    }))
  assert.deepEqual(covers, [{ page: 'https://www.ansa.it/scena', image: 'https://www.ansa.it/soccorsi.jpg', context: true }])
})

test('a city, a foreign court or a name in passing cannot justify an illustration', async () => {
  const run = async (title, raffigura, tipo, file) => {
    const article = { title, summary: 'Lo ha confermato Amalia Rossi.' }
    const candidate = { ...cover, page: 'https://commons.wikimedia.org/wiki/File:' + file, subject: raffigura }
    const [result] = await selectPictures([article], [[candidate]], async () => ({
      scelte: [{ id: 0, indice: 0, tipo, raffigura }]
    }))
    return result?.subject
  }
  assert.equal(await run('Crollo a Pistoia', 'Pistoia', 'luogo', 'Pistoia_Cathedral.jpg'), undefined)
  assert.equal(await run('Sentenza della Corte costituzionale', 'Corte costituzionale', 'luogo', 'Austrian_Court.jpg'), undefined)
  assert.equal(await run('Nuovo accordo sul clima', 'Amalia Rossi', 'persona', 'Rossi.jpg'), undefined)
  assert.equal(await run('Rossi firma un accordo sul clima', 'Amalia Rossi', 'persona', 'Rossi.jpg'), 'Amalia Rossi')
})

test('detail is measured on the visible crop, ignoring blank frames and smooth gradients', () => {
  const sample = light => {
    const data = new Uint8ClampedArray(240 * 112 * 4)
    for (let i = 0; i < data.length; i += 4) {
      data.fill(light((i / 4) % 240), i, i + 3)
      data[i + 3] = 255
    }
    return hasDetail(data, 240, 112)
  }
  assert.equal(sample(() => 130), false)
  assert.equal(sample(x => x), false)
  assert.equal(sample(x => x < 120 ? 16 : 225), true)
})
