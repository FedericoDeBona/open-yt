import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getCaptions, parseCaptions } from '../src/transcript.js'
import { createReader, makeSummary, verificationContext } from '../src/reading.js'
import { createAI } from '../src/ai.js'
import { groundedCheck, verify } from '../src/verification.js'
import { parseResults, publisherUrl, search } from '../src/sources.js'

const id = 'aircAruvnKk'
const events = [
  { tStartMs: 0 },
  { tStartMs: 4000, segs: [{ utf8: '\n' }] },
  { tStartMs: 4200, dDurationMs: 2400, segs: [{ utf8: 'In' }, { utf8: ' breve\n' }] },
  { tStartMs: 4600, dDurationMs: 3000, segs: [{ utf8: 'test' }] }
]
const cues = [4, 30, 60, 75, 120, 150, 210].map(start => ({ start, end: start + 5, text: 'Riga ' + start }))
const video = { title: 'Il confronto', cues, duration: 240, language: 'it' }
const overview = 'Le coalizioni divergono sulle proposte fiscali.'
const clickbait = { level: 'basso', reason: 'Il dibattito riguarda soprattutto il programma delle due coalizioni.' }
const topic = (title, ...times) => ({
  title, summary: 'Si confrontano le posizioni.', moments: times.map(start => ({ start, label: 'Passaggio' })), claims: []
})
const candidate = (start, claim, kind = 'fact') => ({ start, claim, kind, query: 'parole per ricerca', topic: 'search terms', area: 'other' })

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

test('a YouTube rate limit stops further language requests and preserves usable captions', async () => {
  const track = { language_code: 'it', base_url: 'https://www.youtube.com/api/timedtext?v=' + id }
  const info = { basic_info: { duration: 300 }, captions: { caption_tracks: [track, track, track] } }
  let calls = 0
  const limited = () => {
    calls++
    return new Response(null, { status: 429 })
  }
  await assert.rejects(getCaptions(id, info, limited), { code: 'caption_limit' })
  assert.equal(calls, 1)
  let first = true
  const partial = await getCaptions(id, info, () => {
    if (!first) return limited()
    first = false
    return Response.json({ events })
  })
  assert.equal(calls, 2)
  assert.equal(partial.captionsUntil, 8)
})

test('one guide per account groups distant cues and derives playback ranges across topics', async () => {
  let calls = 0
  const account = { version: 'a', transcript: async () => ({ ...video, author: 'Archivio TV' }) }
  const read = createReader(assert.fail, assert.fail, async data => {
    calls++
    assert.equal(data.title, video.title)
    assert.equal(data.channel, 'Archivio TV')
    assert.equal(data.author, undefined)
    assert.equal(data.description, undefined)
    assert.deepEqual(data.lines, cues.map(({ start, text }) => [start, text]))
    return { clickbait, overview, topics: [topic('Fisco', 210, 75), topic('Esteri', 4, 150)] }
  })
  const request = { action: 'summary', title: 'Titolo dal browser', channel: 'Altro', description: 'Ospite precedente' }
  const [a, b] = await Promise.all([read(account, id, request), read(account, id, request)])
  assert.equal(a, b)
  assert.equal(calls, 1)
  assert.deepEqual(a.clickbait, clickbait)
  assert.equal(a.overview, overview)
  assert.equal(a.cues, undefined)
  assert.deepEqual(a.topics.map(t => t.title), ['Fisco', 'Esteri'])
  assert.deepEqual(a.topics.map(t => t.moments.map(m => [m.start, m.end])), [[[75, 150], [210, 240]], [[4, 75], [150, 210]]])
  await read({ ...account, version: 'b' }, id, request)
  assert.equal(calls, 2)
})

test('legacy automatic requests skip metadata, captions and AI without preventing a later manual summary', async () => {
  let calls = 0
  const read = createReader(assert.fail, assert.fail, async () => {
    calls++
    return { clickbait, overview, topics: [topic('Tema', 4)] }
  })
  const account = { version: 'a', transcript: assert.fail, summaryMetadata: assert.fail }
  assert.deepEqual(await read(account, id, { action: 'summary', automatic: true }, assert.fail),
    { skipped: true, reason: 'disabled' })
  assert.equal(calls, 0)
  assert.equal((await read({ version: 'a', transcript: async () => video }, id, { action: 'summary' })).overview, overview)
  assert.equal(calls, 1)
})

test('manual summaries recover missing or partial public captions and keep trusted metadata', async () => {
  const request = { action: 'summary', title: 'Untrusted', duration: 9999 }
  let calls = 0
  const read = createReader(assert.fail, assert.fail, async data => {
    assert.equal(data.title, video.title)
    assert.equal(data.channel, 'Canale')
    assert.deepEqual(data.lines, cues.map(({ start, text }) => [start, text]))
    return { clickbait, overview, topics: [topic('Tema', 4)] }
  }, assert.fail, { fallback: async (target, seconds) => {
    calls++
    assert.equal(target, id)
    assert.equal(seconds, video.duration)
    return { duration: seconds, cues }
  } })
  const unavailable = async () => { throw Object.assign(new Error('limited'), { code: 'caption_limit' }) }
  const summaryMetadata = async () => ({ duration: video.duration, title: video.title, author: 'Canale' })
  for (const [version, transcript] of [unavailable, async () => ({ ...video, cues: cues.slice(0, 1), captionsUntil: 9 })].entries()) {
    assert.equal((await read({ version, summaryMetadata, transcript }, id, request)).overview, overview)
  }
  for (const metadata of [async () => undefined, async () => { throw Error('offline') }]) {
    await assert.rejects(read({ version: 'private', summaryMetadata: metadata, transcript: unavailable }, id, request))
  }
  await assert.rejects(read({ version: 'expired', summaryMetadata, transcript: async () => {
    throw Object.assign(new Error(), { status: 401 })
  } }, id, request))
  assert.equal(calls, 2)
})

test('Apify is announced while waiting for captions, including a reopened stream but never a cached summary', async () => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const account = { version: 'a', transcript: async () => null, summaryMetadata: async () => ({ duration: video.duration }) }
  const read = createReader(assert.fail, assert.fail, async () => ({ clickbait, overview, topics: [topic('Tema', 4)] }),
    assert.fail, { fallback: async (target, seconds, report, onApify) => {
      onApify()
      started.resolve()
      await finish.promise
      return { ...video, provider: 'Apify' }
    } })
  const updates = []
  const open = () => read(account, id, { action: 'summary' }, event => updates.push(event))
  const first = open()
  await started.promise
  assert.deepEqual(updates, [{ type: 'apify' }])
  const second = open()
  assert.deepEqual(updates, [{ type: 'apify' }, { type: 'apify' }])
  finish.resolve()
  const [result] = await Promise.all([first, second])
  assert.equal(result.provider, undefined)
  updates.length = 0
  assert.deepEqual(await open(), result)
  assert.deepEqual(updates, [])
})

test('long transcripts reach the last cue in a single request', async () => {
  const long = { ...video, cues: cues.map(cue => ({ ...cue, text: 'a'.repeat(14000) })) }
  let calls = 0
  const result = await makeSummary(long, async data => {
    calls++
    assert.deepEqual(data.lines, long.cues.map(({ start, text }) => [start, text]))
    return { clickbait, overview, topics: [topic('Tema', 4, 210)] }
  })
  assert.equal(calls, 1)
  assert.equal(result.topics[0].moments.at(-1).end, video.duration)
})

test('a failed guide can be retried manually and chat keeps its references', async () => {
  const account = { version: 'v1', transcript: async () => ({ ...video, author: 'Archivio TV' }) }
  let calls = 0
  const read = createReader(async (_, data) => {
    assert.equal(data.question, 'Perché?')
    assert.equal(data.title, video.title)
    assert.equal(data.channel, 'Archivio TV')
    assert.equal(data.history.length, 1)
    assert.deepEqual(data.sottotitoli[0], [4, 'Riga 4'])
    return { answer: 'Risposta', starts: [60, 4000, -1, 4, 60] }
  }, assert.fail, async () => ({ clickbait, overview, topics: ++calls === 1 ? [] : [topic('Tema', 4)] }))
  await assert.rejects(read(account, id, { action: 'summary' }), { status: 502 })
  assert.equal(calls, 1)
  await read(account, id, { action: 'summary' })
  const result = await read(account, id, {
    action: 'chat', question: 'Perché?', history: [{ question: 'Come?', answer: 'Così.' }], time: 12
  })
  assert.deepEqual(result, { answer: 'Risposta', starts: [4, 60] })
  assert.equal(calls, 2)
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

test('one topic check takes only original cues across gaps and keeps every other line as context', async () => {
  const account = { version: 'a', transcript: async () => ({ ...video, published: '2026-12-15' }) }
  const ranges = [[4, 30], [60, 75], [75, 120], [150, 240]]
  const claims = [candidate(210, 'Seconda affermazione'), candidate(4, 'Prima affermazione')]
  const updates = []
  let calls = 0
  const read = createReader(assert.fail, async (lines, context) => {
    calls++
    assert.deepEqual(updates, [{ type: 'claims', claims: [
      { start: 4, claim: 'Prima affermazione' }, { start: 210, claim: 'Seconda affermazione' }
    ] }])
    assert.deepEqual(lines, [[4, 'Riga 4'], [60, 'Riga 60'], [75, 'Riga 75'], [150, 'Riga 150'], [210, 'Riga 210']])
    assert.deepEqual(context, {
      intervalli: ranges, contesto: [[30, 'Riga 30'], [120, 'Riga 120']], video: { published: '2026-12-15' },
      candidates: claims.map(({ start, claim, kind, ...search }) => ({ start, claim, search }))
    })
    return [{ start: 210 }, { start: 4 }]
  }, async () => ({ clickbait, overview, topics: [{ ...topic('Tema', 4, 60, 75, 150), claims }, topic('Altro', 30, 120)] }))
  const guide = await read(account, id, { action: 'summary' })
  assert.equal(calls, 0)
  assert.deepEqual(guide.topics.map(t => t.canVerify), [true, false])
  assert.doesNotMatch(JSON.stringify(guide), /claims|candidates|Prima affermazione|parole per ricerca|search terms/)
  const request = { action: 'topic', ranges, claims: [candidate(4, 'Inventato')], text: 'Da ignorare' }
  const result = await read(account, id, request, event => updates.push(event))
  assert.equal(updates.length, 1)
  assert.deepEqual(result.checks, [{ start: 4 }, { start: 210 }])
  assert.equal(calls, 1)
})

test('a policy recommendation stays in the guide without being announced or searched as a fact', async () => {
  const claim = "La sfida dell'IA non può essere lasciata al mercato."
  const account = { version: 'a', transcript: async () => ({
    ...video, cues: [{ start: 132, end: 138, text: claim }]
  }) }
  // Exercise the guard even if the guide incorrectly classifies the recommendation.
  const read = createReader(assert.fail, assert.fail, async () => ({
    clickbait, overview, topics: [{
      ...topic('Rischi dell’IA', 132), summary: claim, claims: [candidate(132, claim)]
    }]
  }))
  const guide = await read(account, id, { action: 'summary' })
  assert.equal(guide.topics[0].summary, claim)
  assert.equal(guide.topics[0].canVerify, false)
  const request = { action: 'topic', ranges: [[132, 240]] }
  assert.deepEqual(await read(account, id, request, assert.fail), { checks: [] })
})

test('topic ranges reject overlaps, invalid endpoints and non-caption times', async () => {
  const account = { version: 'a', transcript: async () => video }
  const read = createReader(assert.fail, assert.fail, async () => ({ clickbait, overview, topics: [topic('Tema', 4)] }))
  await read(account, id, { action: 'summary' })
  for (const ranges of [undefined, [], [null], [[30, 60, 'text']], [[30, '60']], [[30, 30]], [[4, 75], [60, 120]],
    [[60, 75], [4, 30]]]) {
    await assert.rejects(read(account, id, { action: 'topic', ranges }), { status: 400 })
  }
  for (const ranges of [[[24, 60]], [[4, 61]], [[4, 241]], [[4, 30]]]) {
    await assert.rejects(read(account, id, { action: 'topic', ranges }), { code: 'guide_expired' })
  }
})

test('a topic check keeps the complete original context even for long videos', async () => {
  const cues = Array.from({ length: 3000 }, (_, start) => ({ start, text: 'a'.repeat(60) }))
  const account = { version: 'a', transcript: async () => ({ cues, duration: 3000 }) }
  let checked = false
  const read = createReader(assert.fail, async (lines, { contesto }) => {
    checked = true
    assert.equal(lines.length, 2000)
    assert.equal(contesto.length, 1000)
    assert.deepEqual([...lines, ...contesto].sort((a, b) => a[0] - b[0]), cues.map(c => [c.start, c.text]))
    return []
  }, async () => ({ clickbait, overview, topics: [
    { ...topic('Tema', 0, 2000), claims: [candidate(0, 'Prima affermazione')] }, topic('Altro', 1000)
  ] }))
  await read(account, id, { action: 'summary' })
  await read(account, id, { action: 'topic', ranges: [[0, 1000], [2000, 3000]] })
  assert.equal(checked, true)
})

test('empty plans stay empty, and stale or foreign guides never trigger extraction or search', async t => {
  const account = { version: 'a', transcript: async () => video }
  const read = createReader(assert.fail, assert.fail, async () => ({ clickbait, overview, topics: [
    { ...topic('Tema', 4, 60), claims: [candidate(30, 'Fuori tema'), candidate(4, 'Riga 60')] },
    topic('Altro', 30)
  ] }))
  const request = { action: 'topic', ranges: [[4, 30], [60, 240]], claims: [candidate(4, 'Inventato')] }
  const guide = await read(account, id, { action: 'summary' })
  assert.deepEqual(guide.topics.map(t => t.canVerify), [false, false])
  assert.deepEqual(await read(account, id, request, assert.fail), { checks: [] })
  assert.deepEqual(await read(account, id, { action: 'topic', ranges: [[30, 60]] }), { checks: [] })
  await assert.rejects(read({ ...account, version: 'b' }, id, request), { code: 'guide_expired' })
  await assert.rejects(read(account, 'another', request), { code: 'guide_expired' })
  const later = Date.now() + 3600001
  t.mock.method(Date, 'now', () => later)
  await assert.rejects(read(account, id, request), { code: 'guide_expired' })
})

test('a topic click checks only the prepared IDs with live sources and keeps the original text and times', async () => {
  const account = { version: 'a', transcript: async () => video }
  let lookups = 0, calls = 0, guides = 0
  const lookup = async args => {
    lookups++
    assert.equal(args.query, 'parole per ricerca')
    return [{ title: 'Documento', url: 'https://example.org/', text: 'Una prova diretta del fatto.' }]
  }
  const complete = async (prompt, data, tokens, options) => {
    calls++
    assert.equal(data.contesto[0][0], 120)
    if (data.claims) return { reviews: [{ id: 0, verdict: 'confirmed' }] }
    assert.equal(options.tool, undefined)
    assert.equal(data.search_web[0].text, 'Una prova diretta del fatto.')
    assert.deepEqual(data.daVerificare, [
      { id: 0, start: 4, claim: 'Primo fatto' }, { id: 1, start: 60, claim: 'Altro fatto' }
    ])
    return { checks: [
      { id: 0, start: 120, claim: 'Sostituzione', verdict: 'confirmed', reason: 'Prova', evidence: ['F0'] },
      { id: 8, start: 30, claim: 'Nuova tesi', verdict: 'confirmed', reason: 'Prova', evidence: ['F0'] }
    ] }
  }
  const read = createReader(assert.fail, (lines, context) => verify(lines, context, complete, lookup), async () => {
    guides++
    return { clickbait, overview, topics: [
      { ...topic('Tema', 4), claims: [candidate(4, 'Primo fatto'), candidate(4, 'Primo fatto.'), candidate(60, 'Altro fatto')] },
      topic('Altro', 120)
    ] }
  })
  await read(account, id, { action: 'summary' })
  assert.deepEqual([guides, calls, lookups], [1, 0, 0])
  const request = { action: 'topic', ranges: [[4, 120]] }
  const { checks } = await read(account, id, request)
  assert.deepEqual(checks.map(c => [c.claim, c.start, c.verdict]), [
    ['Primo fatto', 4, 'confirmed'], ['Altro fatto', 60, 'unknown']
  ])
  assert.deepEqual([guides, calls, lookups], [1, 2, 1])
  await read(account, id, request)
  assert.deepEqual([guides, calls, lookups], [1, 4, 2])
})

test('topic checks reject statements in the gap and numbers transplanted from another moment', async () => {
  const context = { intervalli: [[4, 30], [60, 120]], contesto: [[30, 'Intermezzo']] }
  const result = await verify([[4, 'Prima voce'], [60, 'Seconda voce'], [75, '50 euro']], context, async () => ({
    checks: [
      { start: 30, claim: 'Intermezzo' },
      { start: 4, claim: 'Prima voce 50 euro' },
      { start: 60, claim: 'Seconda voce 50 euro' }
    ]
  }))
  assert.deepEqual(result.map(c => c.start), [60])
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

const { generate } = createAI({ NVIDIA_API_KEY: 'test-secret' })

test('Nemotron disables thinking for chat and uses the requested output budget', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] })
  })
  await generate('Seleziona', { sottotitoli: [] }, 3200)
  await generate('Rispondi', { question: 'Perché?' })
  assert.deepEqual(requests.map(r => r.max_tokens), [3200, 1300])
  for (const body of requests) assert.equal(body.chat_template_kwargs.enable_thinking, false)
})

test('Nemotron calls the web tool before checking claims and only sees retrieved passages', async t => {
  const source = { title: 'Prova', text: 'Una fonte di prova.', url: 'https://example.org/' }
  let steps = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer test-secret')
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'nvidia/nemotron-3.5-super-vl-120b-a12b')
    assert.equal(body.chat_template_kwargs.enable_thinking, false)
    if (steps++ === 0) {
      assert.equal(body.tool_choice, 'required')
      return Response.json({ choices: [{ message: { tool_calls: [
        { id: 'tool-id', type: 'function', function: { name: 'search_web', arguments: '{"query":"test","topic":"Test"}' } }
      ] } }] })
    }
    if (steps === 3) {
      const { claims } = JSON.parse(body.messages[1].content)
      assert.equal(claims[0].evidence[0].context, source.text)
      assert.equal(claims[0].explanation, 'Test')
      return Response.json({ choices: [{ message: { content: '{"reviews":[{"id":0,"verdict":"confirmed"}]}' } }] })
    }
    assert.deepEqual(JSON.parse(body.messages.at(-1).content).daVerificare, [[3, 'Una prova']])
    const result = body.messages.at(-2)
    assert.equal(result.role, 'tool')
    assert.equal(result.tool_call_id, 'tool-id')
    assert.deepEqual(JSON.parse(result.content), [{ id: 0, title: source.title, text: source.text }])
    const checks = [{ start: 3, claim: 'Prova', verdict: 'confirmed', reason: 'Test',
      evidence: [{ id: 0, quote: source.text, url: 'https://untrusted.example/' }] }]
    return Response.json({ choices: [{ message: { content: JSON.stringify({ checks }) } }] })
  })
  const checks = await verify([[3, 'Una prova']], {}, generate, async args => {
    assert.equal(args.query, 'test')
    return [source]
  })
  assert.equal(steps, 3)
  assert.equal(checks[0].verdict, 'confirmed')
  assert.equal(checks[0].evidence[0].url, source.url)
})

test('a genuine quote that does not support the claim cannot pass final review', async () => {
  const quote = 'Il dataset contiene molte immagini.'
  const complete = async (_, data, tokens, search) => {
    if (!search) return { reviews: [] }
    await search.run({ query: 'dataset' })
    return { checks: [{ start: 5, claim: 'Il cervello riconosce le cifre', verdict: 'confirmed',
      reason: 'Una ragione', evidence: [{ id: 0, quote }] }] }
  }
  const result = await verify([[5, 'Il cervello riconosce le cifre']], {}, complete, async () => [
    { title: 'Studio', text: quote, url: 'https://example.org/' }
  ])
  assert.equal(result[0].verdict, 'unknown')
  assert.deepEqual(result[0].evidence, [])
})

test('a model that answers instead of requesting the tool must still search before a verdict', async t => {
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
      content = JSON.stringify({ checks: [{ start: 5, claim: 'Prova', verdict: 'confirmed', reason: 'Esempio' }] })
    }
    return Response.json({ choices: [{ message: { content } }] })
  })
  const checks = await verify([[5, 'Una frase']], {}, generate, async args => {
    assert.equal(args.topic, 'Moon')
    searched = true
    return []
  })
  assert.equal(calls, 3)
  assert.equal(checks[0].verdict, 'unknown')
})

test('only unique original timestamps with a label are usable for seeking', async () => {
  const result = await makeSummary(video, async () => ({
    clickbait, overview, topics: [null, topic('Tema', 60, 42, -1, 60, '30', 240, 1.5),
      topic('Duplicato', 60), topic('Altro', 210), { ...topic('Senza etichetta'), moments: [{ start: 75 }] }]
  }))
  assert.deepEqual(result.topics.map(t => t.moments.map(m => m.start)), [[60], [210]])
  assert.equal(result.topics[0].moments[0].end, 210)
})

test('incomplete captions trigger another language and flag an uncovered ending when unavoidable', async () => {
  const track = language_code => ({ language_code, base_url: 'https://www.youtube.com/api/timedtext?v=' + id + '&lang=' + language_code })
  const info = { basic_info: { duration: 600, title: 'Video' }, captions: { caption_tracks: [track('it'), track('en')] } }
  const get = async url => Response.json({ events: url.searchParams.get('lang') === 'it' ? events :
    [...events, { tStartMs: 590000, dDurationMs: 10000, segs: [{ utf8: 'Conclusion' }] }] })
  const complete = await getCaptions(id, info, get)
  assert.equal(complete.language, 'en')
  assert.equal(complete.title, 'Video')
  assert.equal(complete.captionsUntil, undefined)
  info.captions.caption_tracks.pop()
  const partial = await getCaptions(id, info, get)
  assert.equal(partial.captionsUntil, 8)
})

test('verification separates the requested claim from the complete context, including subsequent corrections', async () => {
  const account = { version: 'v1', transcript: async () => ({ ...video, title: 'Titolo', author: 'Autore' }) }
  const read = createReader(null, async (lines, context) => {
    assert.equal(context.video.title, 'Titolo')
    assert.deepEqual(context.intervallo, [60, 120])
    assert.deepEqual(context.contesto.map(([s]) => s), [4, 30, 120, 150, 210])
    assert.equal(context.contestoParziale, false)
    assert.deepEqual(lines.map(([s]) => s), [60, 75])
    return []
  })
  await read(account, id, { action: 'recent', time: 120 })
  await read(account, id, { action: 'chapter', start: 60, end: 120 })
})

test('large context preserves both ends and nearby speech within budget', () => {
  const cues = Array.from({ length: 5000 }, (_, start) => ({ start, text: 'à'.repeat(60) }))
  const result = verificationContext({ cues }, 2345, 2405, [[2345, 'target']])
  assert.equal(result.contestoParziale, true)
  assert.ok(Buffer.byteLength(JSON.stringify(result.contesto)) <= 165000)
  const positions = result.contesto.map(([s]) => s)
  for (const s of [0, 2344, 2405, 4999]) assert.ok(positions.includes(s))
  assert.ok(positions.every(s => s < 2345 || s >= 2405))
})

test('publisher selection rejects lookalikes, credentials, nonstandard ports and insecure links', () => {
  for (const link of ['http://www.istat.it/news', 'https://www.nasa.gov.evil.test/', 'https://user@www.ansa.it/',
    'https://www.ansa.it:8080/a', 'https://127.0.0.1/', 'https://www.istat.it/news.pdf']) assert.equal(publisherUrl(link), undefined)
  assert.equal(publisherUrl('https://www.istat.it/news#info'), 'https://www.istat.it/news')
})

test('source search reads an original page, deduplicates scholarly articles and excludes Wikipedia extracts', async t => {
  const requests = []
  const paragraph = 'Il primo dato pubblicato nella ricerca sulla rotazione della Luna è stato aggiornato.'
  const doi = '10.1234/5678'
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value)
    requests.push(url.hostname)
    assert.equal(options.headers.Authorization, undefined)
    assert.equal(options.redirect, 'error')
    if (url.hostname.endsWith('.wikipedia.org')) return Response.json({ query: { pages: [{
      extract: 'Luna: not evidence', extlinks: [{ url: 'https://science.nasa.gov/moon/' }, { url: 'https://evil.test/' }]
    }] } })
    if (url.hostname === 'science.nasa.gov') return new Response('<title>La Luna</title><article><p>' + paragraph + '</p></article>')
    if (url.hostname === 'api.crossref.org') return Response.json({ message: { items: [
      { title: ['Moon rotation'], DOI: doi, abstract: 'Moon rotation. '.repeat(15) }
    ] } })
    if (url.hostname === 'api.openalex.org') return Response.json({ results: [
      { title: 'Moon rotation', doi: 'https://doi.org/' + doi, abstract_inverted_index: {
        Moon: Array.from({ length: 30 }, (_, i) => i)
      } }
    ] })
    return new Response('', { status: 503 })
  })
  const result = await search({ query: 'rotazione Luna', topic: 'Moon rotation' })
  assert.ok(!requests.includes('evil.test'))
  assert.equal(result.length, 2)
  assert.equal(result.filter(s => s.url.includes(doi)).length, 1)
  assert.ok(result.some(s => s.text === paragraph))
  assert.ok(result.every(s => !s.url.includes('wikipedia.org')))
})

test('missing title or partial captions cannot yield a misleading clickbait rating', async () => {
  const generate = async () => ({ clickbait, overview, topics: [topic('Tema', 4)] })
  const partial = await makeSummary({ ...video, captionsUntil: 215, duration: 450 }, generate)
  assert.equal(partial.captionsUntil, 215)
  assert.equal(partial.clickbait.level, 'non valutabile')
  assert.equal(partial.topics[0].moments[0].end, 215)
  const untitled = await makeSummary({ ...video, title: undefined }, generate)
  assert.equal(untitled.clickbait.level, 'non valutabile')
})

test('invalid guides never result in an empty topic list or arbitrary rating', async () => {
  for (const result of [null, { clickbait, overview, topics: [topic('Tema', 47)] },
    { clickbait, overview: '  ', topics: [topic('Tema', 4)] },
    { clickbait, overview: { claim: 'Privato' }, topics: [topic('Tema', 4)] },
    { clickbait: { ...clickbait, level: 'strano' }, overview, topics: [topic('Tema', 4)] },
    { clickbait: { ...clickbait, reason: '  ' }, overview, topics: [topic('Tema', 4)] }]) {
    await assert.rejects(makeSummary(video, async () => result), { code: 'invalid_guide' })
  }
})

test('verification drops out-of-range claims and amounts found only in context', async () => {
  const complete = async () => ({ checks: [
    { start: 0, claim: 'Si parla del piano.' },
    { start: 150, claim: 'Il fondo vale 210 miliardi.' },
    { start: 150, claim: 'La proposta è discutibile.', verdict: 'opinion' }
  ] })
  const results = await verify([[150, 'La proposta è discutibile.']], { contesto: [[0, '210 miliardi']] }, complete)
  assert.deepEqual(results.map(r => [r.start, r.verdict]), [[150, 'opinion']])
})

test('a passage ID quotes exactly the selected part of the original document', async () => {
  const quote = 'La proposta riguarda un fondo di 500 miliardi.'
  const complete = async (_, data, tokens, tool) => {
    if (!tool) {
      assert.equal(data.claims[0].evidence[0].context, quote)
      return { reviews: [{ id: 0, verdict: 'confirmed' }] }
    }
    const passages = await tool.run({ query: 'fondo' })
    assert.equal(passages[1].text, quote)
    return { checks: [{ start: 18, claim: 'Fondo da 500 miliardi', verdict: 'confirmed',
      reason: 'La cifra corrisponde alla proposta.', evidence: [{ id: 1 }] }] }
  }
  const results = await verify([[18, '500 miliardi']], {}, complete, async () => [
    { title: 'Documento', url: 'https://www.camera.it/', text: 'Una diversa proposta. […] ' + quote }
  ])
  assert.equal(results[0].evidence[0].quote, quote)
})

test('official documents are read from the publisher, including list items and legacy text encodings', async t => {
  const phrase = 'Il fondo per la ripresa è stato oggetto di una proposta di 500 milliards.'
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).hostname !== 'www.elysee.fr') return new Response('', { status: 503 })
    return new Response(Buffer.from('<meta charset="windows-1252"><article><ul><li>' + phrase + '</li></ul></article>', 'latin1'))
  })
  const results = await search({ query: 'fondo ripresa', topic: 'European recovery' }, [[4, 'Macron e Merkel']])
  assert.equal(results.length, 1)
  assert.equal(results[0].text, phrase)
})

test('if the first check wandered off topic, retry on the passage without another web request', async () => {
  let calls = 0
  const lines = [[120, 'Preferisco il secondo progetto.']]
  const complete = async (_, data, tokens, tool) => {
    if (++calls === 1) {
      await tool.run({ query: 'tema' })
      return { checks: [{ start: 5, claim: 'Prima proposta' }] }
    }
    assert.equal(tool, undefined)
    assert.deepEqual(data.parlato, lines)
    assert.equal(data.contesto, undefined)
    assert.equal(data.search_web.length, 1)
    return { checks: [{ start: 120, claim: 'Il secondo progetto è migliore.', verdict: 'opinion' }] }
  }
  const results = await verify(lines, { contesto: [[5, 'Prima proposta']] }, complete,
    async () => [{ text: 'Una fonte di prova.' }])
  assert.equal(results[0].verdict, 'opinion')
  assert.equal(calls, 2)
})

test('an allocation record alone cannot prove credit for an individual absent from the source', async () => {
  const complete = async (_, data, tokens, tool) => {
    await tool.run({ query: 'progetto' })
    return { checks: [{ start: 1, claim: 'Rossi ha ottenuto i fondi.', verdict: 'confirmed',
      reason: 'Il piano è stato approvato.', evidence: [{ id: 0 }] }] }
  }
  const result = await verify([[1, 'Secondo Rossi il piano è suo. Per me Rossi ha ottenuto i fondi.']], {}, complete,
    async () => [{ title: 'Rapporto', url: 'https://www.camera.it/', text: 'La città ha ottenuto i fondi per questo piano.' }])
  assert.equal(result[0].verdict, 'unknown')
})

test('a confirmation cannot add an unsupported date to the claim or the explanation', async () => {
  const complete = async (_, data, tokens, tool) => {
    await tool.run({ query: 'proposta' })
    return { checks: ['Proposta del 27 e 28 maggio.', 'Proposta del 27 maggio.'].map((claim, i) => ({
      start: 5, claim, verdict: 'confirmed', reason: i ? 'Presentata nel 2020.' : 'La proposta è documentata.',
      evidence: [{ id: 0 }]
    })) }
  }
  const checks = await verify([[5, 'Proposta del 27 e 28 maggio.']], {}, complete, async () => [
    { title: 'Documento', url: 'https://www.camera.it/', text: 'Il 27 maggio è stata presentata la proposta.' }
  ])
  assert.deepEqual(checks.map(c => c.verdict), ['unknown', 'unknown'])
})

test('inconclusive claims can show a relevant passage for inspection without confirming the whole claim', async () => {
  const quote = 'La Commissione ha proposto il fondo di ripresa da 750 miliardi.'
  const complete = async (_, data, tokens, tool) => {
    await tool.run({ query: 'ripresa' })
    return { checks: ['Rossi ha proposto il fondo di ripresa da 750 miliardi.',
      'Rossi ha proposto il fondo di ripresa da 800 miliardi.', 'Rossi ha ricevuto 750 voti.']
      .map(claim => ({ start: 5, claim, verdict: 'unknown' })) }
  }
  const checks = await verify([[5, '750 e 800 miliardi']], {}, complete, async () => [
    { title: 'Documento', url: 'https://www.camera.it/', kind: 'pagina', text: quote }
  ])
  assert.equal(checks[0].verdict, 'unknown')
  assert.equal(checks[0].evidence[0].quote, quote)
  assert.equal(checks[1].evidence.length, 0)
  assert.equal(checks[2].evidence.length, 0)
})

test('evidence of a proposal alone cannot establish that it caused an agreement', async () => {
  const complete = async (_, data, tokens, tool) => {
    await tool.run({ query: 'accordo' })
    return { checks: [{ start: 5, claim: 'La proposta sblocca il negoziato.', verdict: 'confirmed',
      reason: 'Ci fu una proposta.', evidence: [{ id: 0 }] }] }
  }
  const checks = await verify([[5, 'La proposta sblocca il negoziato.']], {}, complete, async () => [
    { title: 'Documento', url: 'https://www.camera.it/', text: 'Il ministro ha presentato una proposta.' }
  ])
  assert.equal(checks[0].verdict, 'unknown')
})
