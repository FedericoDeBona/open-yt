import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReader } from '../src/reading.js'
import { createAI } from '../src/ai.js'
import { readUpdates } from '../public/stream.js'

const ai = createAI({ OPEN_YT_AI: 'nvidia:test/model', NVIDIA_API_KEY: 'test-secret' })
const account = { version: 'v', transcript: async () => ({
  title: 'Un video', duration: 40, cues: [0, 10, 25].map(start => ({ start, text: 'Una frase' }))
}) }
const clickbait = { level: 'assente', reason: 'Una frase con } e "]".' }
const first = { title: 'Uno', summary: 'Il fiume divide la città.', detail: 'Un ponte collega le sponde.',
  moments: [{ start: 10, label: 'Partenza' }, { start: 5, label: 'Errore' }],
  claims: [{ start: 10, claim: 'Il fiume divide la città', kind: 'fact', query: 'riservato', topic: 'hidden', area: 'other' }] }
const last = { title: 'Due', summary: 'Altre città', moments: [{ start: 25, label: 'Arrivo' }], claims: [] }
const overview = 'La città, detta "la perla", si trova tra due fiumi.'
const guide = { clickbait, overview, topics: [first, last] }
const frame = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n'
function bytes(text) {
  return new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    }
  })
}

test('streamed topics are usable before validated facts, replay to new listeners and finalize ranges once', async () => {
  const wait = Promise.withResolvers()
  const ready = Promise.withResolvers()
  let calls = 0
  const read = createReader(async () => ({ F1: 'dato' }), assert.fail, async (_, emit) => {
    calls++
    const raw = JSON.stringify(guide)
    const cut = raw.indexOf(',"claims"')
    for (let i = 1; i <= cut; i++) emit(raw.slice(0, i))
    ready.resolve()
    await wait.promise
    emit(raw)
    return guide
  })
  const updates = [], joined = []
  const controller = new AbortController()
  const one = read(account, 'v', { action: 'summary' }, e => updates.push(e), controller.signal)
  await ready.promise
  assert.deepEqual(updates.map(e => e.type), ['clickbait', 'overview', 'topic'])
  assert.deepEqual(updates[0].clickbait, clickbait)
  assert.deepEqual(updates[1], { type: 'overview', overview })
  assert.equal(updates[2].topic.summary, first.summary + ' ' + first.detail)
  assert.deepEqual(updates[2].topic.moments, [{ start: 10, label: 'Partenza' }])
  assert.equal(updates[2].topic.canVerify, undefined)
  controller.abort()
  const two = read(account, 'v', { action: 'summary' }, e => joined.push(e))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(joined, updates)
  wait.resolve()
  const results = await Promise.all([one, two])
  assert.equal(calls, 1)
  assert.equal(updates.length, 3)
  assert.equal(joined.length, 4)
  assert.equal(results[1].overview, overview)
  assert.equal(results[1].topics[0].summary, updates[2].topic.summary)
  assert.equal(results[1].topics[0].moments[0].end, 25)
  assert.deepEqual(results[1].topics.map(t => t.canVerify), [true, false])
  assert.equal(results[1].topics[0].facts[0].claim, first.claims[0].claim)
  assert.doesNotMatch(JSON.stringify({ results, joined }), /claims|riservato|hidden/)
  assert.equal(await read(account, 'v', { action: 'summary' }, assert.fail), results[0])
})

test('chat streams only decoded answer text, even with split UTF-8 bytes, escapes and CRLF', async t => {
  const deltas = []
  const answer = 'È una "città"\ncon un fiume 🛶.'
  const raw = JSON.stringify({ mode: 'video', answer, starts: [10, 38], query: '', topic: '', area: 'other' }).replace('fiume', 'fiu\\u006de')
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const payload = JSON.parse(options.body)
    assert.equal(payload.stream, true)
    assert.equal(payload.response_format.type, 'json_schema')
    const stream = ': keepalive\r\n\r\n' + Array.from(raw).map(frame).join('') + 'data: [DONE]\r\n\r\n'
    return new Response(bytes(stream), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
  })
  const result = await createReader(ai.generate)(account, 'v', {
    action: 'chat', question: 'Cosa?', time: 0, history: []
  }, event => deltas.push(event.delta))
  assert.ok(deltas.length > 2)
  assert.equal(deltas.join(''), answer)
  assert.deepEqual(result, { answer, starts: [10] })
})

test('chat searches only when requested by the model and links only the cited results', async () => {
  const updates = []
  const keywords = { query: 'portata fiume', topic: 'river flow', area: 'other' }
  const body = { action: 'chat', question: 'È vero?', time: 10,
    history: [{ question: 'Che dice?', answer: 'Parla di un fiume.' }],
    sources: [{ url: 'https://ignored.example' }] }
  const items = ['Uno', 'Due'].map(title => ({
    title, url: 'https://www.istat.it/' + title, kind: 'pagina', text: 'Estratto ' + title
  }))
  const complete = async (_, data, limit, { schema, onText }) => {
    assert.deepEqual(data.history, body.history)
    assert.equal(data.question, body.question)
    assert.ok(!data.sources)
    if (!data.search_web) {
      const plan = { mode: 'web', answer: 'Bozza privata', starts: [], ...keywords }
      onText(JSON.stringify(plan))
      return plan
    }
    assert.deepEqual(schema.properties.sources.items.enum, ['F1', 'F2'])
    assert.deepEqual(data.search_web[1], { id: 'F2', title: 'Due', text: 'Estratto Due', kind: 'pagina' })
    const result = { sources: ['F2', 'F2', 'F8', 'https://fake.example'], answer: 'I dati.', starts: [10, 87] }
    onText('{"sources":["F2"],"answer":"I da')
    onText(JSON.stringify(result))
    return result
  }
  const read = createReader(complete, assert.fail, assert.fail, async args => {
    assert.deepEqual(args, keywords)
    assert.deepEqual(updates, [{ type: 'searching' }])
    return items
  })
  const reply = await read(account, 'v', body, event => updates.push(event))
  assert.deepEqual(updates.slice(1), [{ type: 'answer', delta: 'I da' }, { type: 'answer', delta: 'ti.' }])
  assert.deepEqual(reply, { answer: 'I dati.', starts: [10], sources: [{ title: 'Due', url: items[1].url }] })
})

test('chat never streams or links unsupported web answers and stops after cancellation', async () => {
  const body = { action: 'chat', question: 'Controlla', time: 10, history: [] }
  const plan = { mode: 'web', query: 'portata fiume', topic: 'river flow', area: 'other' }
  const items = [{ title: 'Fonte', url: 'https://www.istat.it/', text: 'Estratto' }]
  for (const hits of [[], items]) {
    const updates = []
    const read = createReader(async (_, data, limit, { onText }) => {
      if (!data.search_web) return plan
      assert.ok(hits.length)
      const unsupported = { sources: ['F8'], answer: 'Inventata', starts: [] }
      onText(JSON.stringify(unsupported))
      return unsupported
    }, assert.fail, assert.fail, async () => hits)
    const reply = await read(account, 'v', body, event => updates.push(event))
    assert.deepEqual(updates, [{ type: 'searching' }])
    assert.match(reply.answer, /Non ho trovato fonti/)
    assert.equal(reply.sources, undefined)
  }
  const controller = new AbortController()
  const read = createReader(async (_, data) => {
    assert.ok(!data.search_web)
    return plan
  }, assert.fail, assert.fail, async () => {
    controller.abort()
    return items
  })
  await assert.rejects(read(account, 'v', body, undefined, controller.signal), { name: 'AbortError' })
})

test('client instructions cannot force a lookup or supply URLs to chat', async () => {
  const body = { action: 'chat', question: 'Cosa?', time: 0, history: [], mode: 'web', query: 'test' }
  const direct = { mode: 'video', answer: 'Dal video', starts: [], query: 'ignored' }
  for (const plan of [direct, { mode: 'web', query: 'https://private.example/' }, { mode: 'web', query: 'x@y.it' }]) {
    const read = createReader(async () => plan, assert.fail, assert.fail, assert.fail)
    const result = await read(account, 'v', body, assert.fail)
    if (plan === direct) assert.deepEqual(result, { answer: 'Dal video', starts: [] })
    else assert.match(result.answer, /senza link/)
  }
})

test('an interrupted guide is never cached, and an endpoint without streaming still returns JSON', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return new Response(frame(JSON.stringify(guide)), { headers: { 'content-type': 'text/event-stream' } })
    return Response.json({ choices: [{ message: { content: JSON.stringify(guide) } }] })
  })
  const read = createReader(async () => ({ F1: 'dato' }), assert.fail, ai.guide)
  await assert.rejects(read(account, 'v', { action: 'summary' }, () => {}), { code: 'model_error' })
  assert.equal((await read(account, 'v', { action: 'summary' }, assert.fail)).topics.length, 2)
  assert.equal(calls, 2)
})

test('the browser requires a final event, surfaces inline errors and never treats deltas as finished', async () => {
  const update = 'data: {"type":"answer","delta":"Città"}\n\n'
  const done = 'data: {"type":"done","result":{"answer":"Città","starts":[]}}\n\n'
  const failure = 'data: {"type":"error","message":"Riprova","status":502,"code":"model_error"}\n\n'
  const received = []
  const result = await readUpdates(new Response(bytes(update + done)), e => received.push(e.delta))
  assert.deepEqual(received, ['Città'])
  assert.equal(result.answer, 'Città')
  await assert.rejects(readUpdates(new Response(update), () => {}), /interrotta/)
  await assert.rejects(readUpdates(new Response(failure), assert.fail), { status: 502, code: 'model_error' })
})
