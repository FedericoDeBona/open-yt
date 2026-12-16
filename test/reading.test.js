import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getCaptions, parseCaptions } from '../src/transcript.js'
import { createReader, makeSummary } from '../src/reading.js'
import { generate } from '../src/nvidia.js'
import { groundedCheck, parseResults, verify } from '../src/verification.js'

const id = 'aircAruvnKk'
const events = [
  { tStartMs: 0 },
  { tStartMs: 4000, segs: [{ utf8: '\n' }] },
  { tStartMs: 4200, dDurationMs: 2400, segs: [{ utf8: 'In' }, { utf8: ' breve\n' }] },
  { tStartMs: 4600, dDurationMs: 3000, segs: [{ utf8: 'test' }] }
]
const cues = [4, 30, 60, 75, 120, 150, 210].map(start => ({ start, end: start + 5, text: 'Riga ' + start }))
const video = { cues, duration: 240, language: 'it' }
const chapter = start => ({ start, title: 'Tema', summary: 'Sintesi ' + start })

test('json3 ignores window updates and groups timed caption fragments', () => {
  assert.deepEqual(parseCaptions(events), [{ start: 4, end: 8, text: 'In breve test' }])
})

test('caption retrieval prefers Italian, rejects other destinations and never passes credentials', async () => {
  const track = (language_code, host = 'www.youtube.com') => ({ language_code, base_url: 'https://' + host + '/api/timedtext?v=' + id })
  const info = { captions: { caption_tracks: [track('en'), track('it', 'www.youtube.com.example.org'), track('it')] } }
  let calls = 0
  const result = await getCaptions(id, info, async (url, options) => {
    calls++
    assert.equal(url.origin, 'https://www.youtube.com')
    assert.equal(url.searchParams.get('fmt'), 'json3')
    assert.equal(options.headers, undefined)
    assert.equal(options.redirect, 'error')
    return Response.json({ events })
  })
  assert.equal(calls, 1)
  assert.equal(result.language, 'it')
  assert.equal(result.duration, 8)
  await assert.rejects(getCaptions(id, {}), { code: 'no_transcript' })
  await assert.rejects(getCaptions('differentid', info, () => { calls++ }), { code: 'caption_fetch' })
  assert.equal(calls, 1)
})

test('chapters use real timestamps, preserve the ending and share cached requests only for the same account', async () => {
  let calls = 0
  const account = { version: 'a', transcript: async () => video }
  const read = createReader(async () => {
    calls++
    return { chapters: [4, 60, 69, 60, 150, 210].map(chapter) }
  })
  const request = { action: 'summary' }
  const [a, b] = await Promise.all([read(account, id, request), read(account, id, request)])
  assert.equal(a, b)
  assert.equal(calls, 1)
  assert.deepEqual(a.chapters.map(c => [c.start, c.end]), [[0, 60], [60, 150], [150, 210], [210, 240]])
  await read({ ...account, version: 'b' }, id, request)
  assert.equal(calls, 2)
})

test('long transcripts use multiple complete sections without losing the last one', async () => {
  const long = { ...video, cues: cues.map(cue => ({ ...cue, text: 'a'.repeat(14000) })) }
  const result = await makeSummary(long, async (_, data) => ({ chapters: [chapter(data.sottotitoli[0][0])] }))
  assert.deepEqual(result.chapters.map(c => c.start), [0, 60, 120, 210])
})

test('failed model requests can be retried and chat drops invented references', async () => {
  const account = { version: 'v1', transcript: async () => video }
  let calls = 0
  const read = createReader(async (_, data) => {
    calls++
    if (calls === 1) return { chapters: [] }
    if (!data.question) return { chapters: [chapter(4)] }
    assert.equal(data.question, 'Perché?')
    assert.equal(data.history.length, 1)
    assert.deepEqual(data.sottotitoli[0], [4, 'Riga 4'])
    return { answer: 'Risposta', starts: [60, 4000, -1, 4, 60] }
  })
  await assert.rejects(read(account, id, { action: 'summary' }), { status: 502 })
  await read(account, id, { action: 'summary' })
  const result = await read(account, id, {
    action: 'chat', question: 'Perché?', history: [{ question: 'Come?', answer: 'Così.' }], time: 12
  })
  assert.deepEqual(result, { answer: 'Risposta', starts: [4, 60] })
})

test('recent and chapter checks use only the requested caption range and never client-supplied text', async () => {
  const account = { version: 'v1', transcript: async () => video }
  const read = createReader(null, async lines => lines)
  const recent = await read(account, id, { action: 'recent', time: 120, text: 'ignored' })
  assert.deepEqual(recent, { start: 60, end: 120, checks: [[60, 'Riga 60'], [75, 'Riga 75']] })
  const first = await read(account, id, { action: 'recent', time: 8 })
  assert.equal(first.start, 0)
  const part = await read(account, id, { action: 'chapter', start: 120, end: 210 })
  assert.deepEqual(part.checks, [[120, 'Riga 120'], [150, 'Riga 150']])
  await assert.rejects(read(account, id, { action: 'recent', time: 3 }), { status: 422 })
  for (const body of [null, {}, { action: 'recent', time: -1 }, { action: 'chapter', start: 3, end: 2 },
    { action: 'chat', question: ' ', time: 10, history: [] }, { action: 'recent', time: 300 }]) {
    await assert.rejects(read(account, id, body), { status: 400 })
  }
})

test('web results provide HTTPS links and plain text, never arbitrary URLs supplied by a model', () => {
  const row = href => '<a class="result__a" href="' + href + '">Test</a><a class="result__snippet">Esempio <b>di testo</b> &amp; prova</a>'
  const html = row('javascript:alert(1)') + row('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fproof') + row('https://user@example.com/')
  assert.deepEqual(parseResults(html), [{ title: 'example.org', url: 'https://example.org/proof', text: 'Esempio di testo & prova' }])
})

test('unsupported conclusions and fabricated quotes become inconclusive', () => {
  const sources = [{ title: 'Prova', text: 'Una fonte di prova.', url: 'https://example.org/' }]
  const item = { claim: 'Prova', verdict: 'confirmed', reason: 'Ecco perché.' }
  for (const evidence of [[], [{ id: 8, quote: sources[0].text }], [{ id: 0, quote: 'Citazione inventata' }]]) {
    const result = groundedCheck({ ...item, evidence }, sources)
    assert.equal(result.verdict, 'unknown')
    assert.deepEqual(result.evidence, [])
  }
})

function mockKey(t) {
  const previous = process.env.NVIDIA_API_KEY
  process.env.NVIDIA_API_KEY = 'test-secret'
  t.after(() => {
    if (previous === undefined) delete process.env.NVIDIA_API_KEY
    else process.env.NVIDIA_API_KEY = previous
  })
}

test('Laguna calls the web tool before checking claims and only sees retrieved passages', async t => {
  mockKey(t)
  const source = { title: 'Prova', text: 'Una fonte di prova.', url: 'https://example.org/' }
  let steps = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer test-secret')
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'poolside/laguna-xs-2.1')
    if (steps++ === 0) {
      assert.equal(body.tool_choice, 'required')
      return Response.json({ choices: [{ message: { tool_calls: [
        { id: 'tool-id', type: 'function', function: { name: 'search_web', arguments: '{"query":"test","topic":"Test"}' } }
      ] } }] })
    }
    const result = body.messages.at(-1)
    assert.equal(result.role, 'tool')
    assert.equal(result.tool_call_id, 'tool-id')
    assert.deepEqual(JSON.parse(result.content), [{ id: 0, title: source.title, text: source.text }])
    const checks = [{ start: 3, claim: 'Prova', verdict: 'confirmed', reason: 'Test',
      evidence: [{ id: 0, quote: source.text, url: 'https://untrusted.example/' }] }]
    return Response.json({ choices: [{ message: { content: JSON.stringify({ checks }) } }] })
  })
  const checks = await verify([[3, 'Una prova']], generate, async args => {
    assert.equal(args.query, 'test')
    return [source]
  })
  assert.equal(steps, 2)
  assert.equal(checks[0].verdict, 'confirmed')
  assert.equal(checks[0].evidence[0].url, source.url)
})

test('a model that answers instead of requesting the tool must still search before a verdict', async t => {
  mockKey(t)
  let searched = false
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const body = JSON.parse(options.body)
    calls++
    let content = 'Non ho bisogno di una ricerca.'
    if (calls === 2) content = JSON.stringify({ query: 'rotazione Luna', topic: 'Moon' })
    if (calls === 3) {
      assert.equal(searched, true)
      assert.deepEqual(JSON.parse(body.messages[1].content).search_web, [])
      content = JSON.stringify({ checks: [{ claim: 'Prova', verdict: 'confirmed', reason: 'Esempio' }] })
    }
    return Response.json({ choices: [{ message: { content } }] })
  })
  const checks = await verify([[5, 'Una frase']], generate, async args => {
    assert.equal(args.topic, 'Moon')
    searched = true
    return []
  })
  assert.equal(calls, 3)
  assert.equal(checks[0].verdict, 'unknown')
})
