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
  claims: [{ start: 10, claim: 'Privato', query: 'riservato', topic: 'hidden', area: 'other' }] }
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

test('streamed topics are usable before private claims, replay to new listeners and finalize ranges once', async () => {
  const wait = Promise.withResolvers()
  const ready = Promise.withResolvers()
  let calls = 0
  const read = createReader(assert.fail, assert.fail, async (_, emit) => {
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
  assert.doesNotMatch(JSON.stringify({ results, joined }), /claims|Privato|riservato|hidden/)
  assert.equal(await read(account, 'v', { action: 'summary' }, assert.fail), results[0])
})

test('chat streams only decoded answer text, even with split UTF-8 bytes, escapes and CRLF', async t => {
  const deltas = []
  const answer = 'È una "città"\ncon un fiume 🛶.'
  const raw = JSON.stringify({ answer, starts: [10, 38] }).replace('fiume', 'fiu\\u006de')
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

test('an interrupted guide is never cached, and an endpoint without streaming still returns JSON', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return new Response(frame(JSON.stringify(guide)), { headers: { 'content-type': 'text/event-stream' } })
    return Response.json({ choices: [{ message: { content: JSON.stringify(guide) } }] })
  })
  const read = createReader(assert.fail, assert.fail, ai.guide)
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
