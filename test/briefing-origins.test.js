import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeVideo, notesFor } from '../src/briefing-analysis.js'
import { compareDevelopments, followUpCache } from '../src/briefing-followups.js'
import { reviewOrigins } from '../src/briefing-origins.js'
import { stories } from '../src/briefing.js'

const name = 'Porto Verde'
const proof = 'Porto Verde comunica che sono ripartiti i traghetti.'
const summary = proof + ' Il sindaco chiede una nuova linea.'
const part = { title: 'Ripartono i traghetti', start: 5, summary }
const parts = () => [{ ...part }]
const video = (id, parts) => ({ id, channelId: id, published: 10, parts })
const source = { kind: 'cited', name, proof }
const review = async (_, { input }) => {
  assert.deepEqual(Object.keys(input[0]), ['id', 'passaggio', 'sintesi'])
  return { items: [{ id: 0, ...source, frasi: [0] }] }
}
const group = keys => ({ ...part, section: 'Trasporti', eventId: 'porto', keys })
const lines = [[5, summary]]

test('an attributed statement belongs to one sentence only and a named organisation is not a wire', async () => {
  const a = video('a', parts())
  await reviewOrigins([{ part: a.parts[0], name, kind: 'agency' }], lines, false, review)
  const b = video('b', structuredClone(a.parts))
  const notes = notesFor([a, b])
  assert.deepEqual(notes.map(n => n.origin), [name, undefined, name, undefined])
  const [story] = stories([a, b], [group(notes.map(n => n.key))])
  assert.ok(story.parts.every(p => p.provenance === 'Fonte citata in comune · Porto Verde'))
  assert.deepEqual(story.parts.map(p => p.originKeys), [['a.0.0'], ['b.0.0']])
  const [first, second] = stories([a], [group(['a.0.0']), group(['a.0.1'])])
  assert.equal(first.parts[0].provenance, 'Fonte citata · Porto Verde')
  assert.equal(second.parts[0].provenance, undefined)
  a.parts[0].summary = 'Un nuovo episodio.'
  assert.equal(notesFor([a])[0].origin, undefined)
})

test('the extraction requires a literal independent review and can defer attribution without losing a story', async () => {
  const account = { async askGuide() {}, async transcript() { return { cues: [{ start: 5, text: summary }] } } }
  const run = async generate => {
    const data = await analyzeVideo(account, video('a'), {}, () => {},
      (task, data) => data.input ? generate(task, data) : { parts: [{ ...part, origin: source }] })
    return data.parts[0]
  }
  assert.equal((await run(review)).attribution.name, name)
  const deferred = await run(async () => { throw Error('busy') })
  assert.equal(deferred.summary, summary)
  assert.equal(deferred.attribution, undefined)
  assert.equal(deferred.unreviewedOrigin.name, name)
  for (const overrides of [{ proof: 'Porto Verde dichiara dati inventati.' }, { name: 'Verde' },
    { frasi: [] }, { kind: 'agency' }, { kind: 'unknown' }]) {
    const result = await run(async () => ({ items: [{ id: 0, ...source, frasi: [0], ...overrides }] }))
    assert.equal(result.attribution, undefined)
  }
})

test('firsthand reporting cannot be inferred from a guide or treated as established independence', async () => {
  const proof = 'Il nostro inviato ha osservato la partenza dal molo.'
  const candidate = { name: 'direct', kind: 'direct', part: { ...part, summary: proof } }
  await reviewOrigins([candidate], [[5, proof]], true, assert.fail)
  assert.equal(candidate.part.attribution, undefined)
  await reviewOrigins([candidate], [[5, proof]], false, async () => ({ items: [{ id: 0, kind: 'direct', proof, frasi: [0] }] }))
  const videos = ['a', 'b'].map(id => video(id, [candidate.part]))
  const [story] = stories(videos, [group(['a.0.0', 'b.0.0'])])
  assert.ok(story.parts.every(p => p.provenance === 'Raccolta diretta dichiarata'))
})

test('shared statements exclude comparisons but a later announcement can advance an event', async () => {
  const videos = ['a', 'b'].map((id, i) => {
    const text = i ? proof : 'Porto Verde sospende i traghetti.'
    return { ...video(id, [{ ...part, summary: text, attribution: { name, kind: 'cited', texts: [text] } }]), published: 10 + i }
  })
  let rows
  const cache = followUpCache(() => 20, async input => {
    rows = input
    return [{ before: 'a.0.0', after: 'b.0.0', kind: 'conflicts' }]
  })
  await cache.update(videos, [group(['a.0.0', 'b.0.0'])], () => true)
  assert.deepEqual(cache.links(), [])
  const run = tipo => compareDevelopments(rows, async () => ({ pairs: [
    { id: 0, tipo, provaPrima: rows[0].text, provaDopo: proof, cambiamento: 'sono ripartiti i traghetti' }
  ] }))
  assert.deepEqual(await run('discordanza'), [])
  assert.deepEqual(await run('sviluppo'), [{ before: 'a.0.0', after: 'b.0.0' }])
})

test('both reviews need distinct verbatim evidence from each side of a disagreement', async () => {
  const rows = ['Il porto è aperto.', 'Il porto è chiuso.'].map((text, i) => ({
    eventId: 'porto', article: 'porto', text, fresh: true, key: String(i), channelId: String(i), published: 10
  }))
  const decision = { id: 0, tipo: 'discordanza', provaPrima: rows[0].text, provaDopo: rows[1].text }
  for (const change of [{ provaPrima: '' }, { provaDopo: 'chiude' }, { provaPrima: 'porto', provaDopo: 'porto' }]) {
    let calls = 0
    const links = await compareDevelopments(rows, async () => ({ pairs: [calls++ ? { ...decision, ...change } : decision] }))
    assert.deepEqual(links, [])
    assert.equal(calls, 2)
  }
})
