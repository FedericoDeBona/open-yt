import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBriefing } from '../src/briefing.js'
import { followUpCache } from '../src/briefing-followups.js'
import { reviewTimelines, timelineInput } from '../src/briefing-timeline.js'
import { lifetime } from '../src/briefing-memory.js'

const now = Date.UTC(2026, 11, 24)
const hour = 3600000
const text = [
  'In precedenza gli agenti avevano svolto un test su Hugging Face.',
  'Gli agenti hanno completato un test su Hugging Face.',
  'OpenAI interrompe un esperimento sui chip dopo il matrimonio virtuale degli agenti.',
  'Un altro resoconto del test su Hugging Face spiega i rischi per la sicurezza.',
  'Durante la ricerca sui chip gli agenti hanno celebrato un matrimonio virtuale.'
]
const rows = text.map((text, i) => ({ key: i + '.0.0', text, videoId: String(i),
  eventId: 'event', published: now - (5 - i) * hour, channelId: 'channel' + i }))
const group = { title: 'OpenAI interrompe un esperimento sui chip', summary: text[2] + ' ' + text[1],
  keys: rows.map(n => n.key), eventId: 'event', tags: [], section: 'AI News', published: now - 5 * hour }
const links = [[0, 1], [0, 2], [1, 3], [2, 4]].map(([i, j]) => ({ before: rows[i].key, after: rows[j].key }))
const supplied = (passi, contesto = [], antefatti = []) => async () => ({ notizie: [{ id: 0, antefatti, contesto, passi }] })
const transition = (prima, dopo, da, a) => ({ prima, dopo, da, a, tipo: 'esito' })

test('the whole story is reviewed without publication timestamps, including reports not in a proposed pair', async () => {
  const result = await reviewTimelines([timelineInput(group, rows)], async (_, { notizie }) => {
    assert.deepEqual(notizie[0].resoconti.map(([, t]) => t), text)
    assert.ok(!JSON.stringify(notizie).includes('channel'))
    assert.ok(!JSON.stringify(notizie).includes(String(rows[0].published)))
    return supplied([
      transition(0, 2, 'avevano svolto', 'interrompe un esperimento'),
      transition(1, 3, 'hanno completato un test', 'spiega i rischi'),
      transition(2, 4, 'interrompe', 'matrimonio virtuale')
    ], [0, 1, 3], [1])()
  })
  assert.deepEqual(result, [{ links: [], context: [text[1]] }])
})

test('old suggestions are never displayed or counted until adjudicated, even on provider failure and restart', async () => {
  const disagreement = { before: rows[2].key, after: rows[4].key, kind: 'opinions' }
  let saved = { revision: 1, edited: true, groups: [group], exclusions: [],
    channels: rows.map(n => ({ id: n.channelId, attempt: now })),
    videos: rows.map(n => ({ id: n.videoId, channelId: n.channelId, published: n.published,
      parts: [{ start: 0, title: group.title, summary: n.text }] })),
    followups: { notes: rows, links: [...links, disagreement], eventScoped: true } }
  let calls = 0, time = now
  const open = () => createBriefing({ load: () => structuredClone(saved), persist: (_, s) => { saved = structuredClone(s) },
    now: () => time, account: () => ({}), compare: () => assert.fail(), uploads: async () => [],
    timelineReview: async events => {
      if (!calls++) throw Object.assign(Error('busy'), { status: 429 })
      return reviewTimelines(events, supplied([], [0, 1, 3], [1]))
    } })
  let feed = open()
  assert.equal(feed.view().stories[0].timeline, undefined)
  await feed.refresh()
  assert.equal(saved.followups.links.filter(l => l.pending).length, 4)
  assert.equal(feed.view().stories[0].comparisons.length, 1)
  assert.equal(feed.view().stories[0].background, undefined)
  assert.equal(feed.view().stories[0].summary, group.summary)
  feed = open()
  assert.equal(feed.view().stories[0].timeline, undefined)
  time = saved.compareRetry
  await feed.refresh()
  assert.equal(saved.compareRetry, undefined)
  const [article] = feed.view().stories
  assert.equal(article.summary, text[2])
  assert.equal(article.background, text[1])
  assert.equal(article.parts.length, 5)
  assert.equal(article.timeline, undefined)
  assert.deepEqual(saved.followups.links, [disagreement])
})

test('only a connected, sourced progression survives, not repeated actions or invented changes', async () => {
  const reports = ['La strada è chiusa.', 'La strada riapre.', 'Riapre la strada al traffico.',
    'Un ponte è chiuso.', 'La strada viene chiusa di nuovo.'].map((text, i) => ({...rows[i], text}))
  const result = await reviewTimelines([timelineInput(group, reports)], supplied([
    transition(0, 1, 'è chiusa', 'riapre'),
    transition(1, 2, 'riapre', 'Riapre'),
    transition(2, 3, 'traffico', 'è chiuso'),
    transition(1, 3, 'riapre', 'testo inventato'),
    transition(1, 4, 'riapre', 'viene chiusa di nuovo')
  ]))
  assert.deepEqual(result[0].links, [{ before: '0.0.0', after: '1.0.0' }, { before: '1.0.0', after: '4.0.0' }])
  const same = ['I governi estendono la tregua di sei mesi.', 'I governi estendono la tregua fino a luglio.']
    .map((text, i) => ({...rows[i], text}))
  const [retold] = await reviewTimelines([timelineInput(group, same)], supplied([
    transition(0, 1, 'estendono la tregua', 'estendono la tregua')
  ]))
  assert.deepEqual(retold.links, [])
})

test('pending reports do not renew the 48 hour window, reviewed state changes do', async () => {
  const videos = rows.slice(0, 2).map((n, i) => ({ id: n.videoId, published: n.published, channelId: n.channelId,
    parts: [{ start: 0, title: 'Porto', summary: i ? 'Il porto riapre.' : 'Il porto chiude.' }] }))
  for (const accept of [false, true]) {
    let time = now
    const review = events => reviewTimelines(events, supplied([transition(0, 1, 'chiude', 'riapre')]))
    const cache = followUpCache(() => time, async () => [links[0]], undefined, review)
    await cache.update(videos, [group], () => true)
    assert.deepEqual(cache.links(), [])
    if (accept) await cache.review([group], () => true, () => {})
    time = videos[0].published + lifetime
    cache.prune()
    assert.deepEqual(cache.links(), accept ? [links[0]] : [])
    time += hour
    cache.prune()
    assert.deepEqual(cache.links(), [])
  }
})

test('updated counts require advancing observation times, not newer publication timestamps', async () => {
  for (const [first, last, expected] of [['', '', 0], ['alle 13:15', 'alle 13:15', 0],
    ['alle 13:15', 'alle 11:00', 0], ['alle 12:30', 'alle 13:00', 1], ['il 31 marzo', 'il 1 aprile', 1]]) {
    const reports = [first, last].map((time, i) => ({ ...rows[i], text: 'Risultano ' + (10 + i) + ' feriti ' + time }))
    const [result] = await reviewTimelines([timelineInput(group, reports)], supplied([
      { ...transition(0, 1, 'Risultano 10 feriti', 'Risultano 11 feriti'), tipo: 'bilancio' }
    ]))
    assert.equal(result.links.length, expected)
  }
})

test('a retrospective phrase alone cannot veto a grounded change or rewrite the summary', async () => {
  const reports = ['Il porto chiude.', 'Il porto riapre, come annunciato mesi fa.'].map((text, i) => ({ ...rows[i], text }))
  const [result] = await reviewTimelines([timelineInput(group, reports)], supplied([transition(0, 1, 'chiude', 'riapre')]))
  assert.deepEqual(result, { links: [links[0]], context: [] })
})
