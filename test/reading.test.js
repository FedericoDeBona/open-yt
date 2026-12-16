import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getCaptions, parseCaptions } from '../src/transcript.js'
import { createReader, makeSummary, verificationContext } from '../src/reading.js'
import { generate } from '../src/nvidia.js'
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
const video = { cues, duration: 240, language: 'it' }
const chapter = ({ id, text }) => ({ id, title: 'Tema', summary: text })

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
  const read = createReader(async (_, data) => {
    calls++
    return { chapters: data.blocchi.map(chapter).reverse() }
  })
  const request = { action: 'summary' }
  const [a, b] = await Promise.all([read(account, id, request), read(account, id, request)])
  assert.equal(a, b)
  assert.equal(calls, 1)
  assert.deepEqual(a.chapters.map(c => [c.start, c.end]), [[0, 75], [75, 150], [150, 240]])
  assert.equal(a.chapters.at(-1).summary, 'Riga 150 Riga 210')
  await read({ ...account, version: 'b' }, id, request)
  assert.equal(calls, 2)
})

test('long transcripts use multiple complete sections without losing the last one', async () => {
  const long = { ...video, cues: cues.map(cue => ({ ...cue, text: 'a'.repeat(14000) })) }
  const result = await makeSummary(long, async (_, data) => ({ chapters: data.blocchi.map(chapter) }))
  assert.deepEqual(result.chapters.map(c => c.start), [0, 60, 120, 210])
})

test('failed model requests can be retried and chat drops invented references', async () => {
  const account = { version: 'v1', transcript: async () => video }
  let calls = 0
  const read = createReader(async (_, data) => {
    calls++
    if (calls <= 2) return { chapters: [] }
    if (!data.question) return { chapters: data.blocchi.map(chapter) }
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

test('Qwen disables thinking for summaries and chat and uses the requested output budget', async t => {
  mockKey(t)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] })
  })
  await generate('Riassumi', { blocchi: [] }, 3200)
  await generate('Rispondi', { question: 'Perché?' })
  assert.deepEqual(requests.map(r => r.max_tokens), [3200, 1300])
  for (const body of requests) assert.equal(body.chat_template_kwargs.enable_thinking, false)
})

test('Qwen calls the web tool before checking claims and only sees retrieved passages', async t => {
  mockKey(t)
  const source = { title: 'Prova', text: 'Una fonte di prova.', url: 'https://example.org/' }
  let steps = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer test-secret')
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'qwen/qwen4-35b-a3b')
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
      return Response.json({ choices: [{ message: { content: '{"valid":[0]}' } }] })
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
    if (!search) return { valid: [] }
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

test('ten minutes get summaries through the last cue, repairing only missed blocks', async () => {
  const cues = Array.from({ length: 120 }, (_, n) => ({ start: n * 5, end: n * 5 + 5, text: 't' + n }))
  const calls = []
  const result = await makeSummary({ cues, duration: 600 }, async (_, { blocchi }) => {
    calls.push(blocchi)
    const chapters = blocchi.map(b => ({ ...chapter(b), start: 17 }))
    return { chapters: calls.length === 1 ? chapters.slice(0, 4) : chapters }
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].map(b => b.text), calls[0].slice(4).map(b => b.text))
  assert.equal(result.chapters.map(c => c.summary).join(' '), cues.map(c => c.text).join(' '))
  assert.ok(result.chapters.at(-1).start >= 500)
  assert.equal(result.chapters.at(-1).end, 600)
  for (const part of result.chapters) assert.ok(cues.some(c => c.start === part.start))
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

test('short debates split at the transition to commentary and keep every cue in order', async () => {
  const cues = Array.from({ length: 130 }, (_, i) => ({
    start: 2 * i, text: (i >= 9 && i < 17 ? '>> ' : '') + (i === 17 ? 'Allora, ' : '') + 'testo' + i
  }))
  const result = await makeSummary({ cues, duration: 264 }, async (_, data) => {
    assert.ok(data.blocchi.length <= 2)
    return { chapters: data.blocchi.map(chapter) }
  })
  assert.equal(result.chapters.length, 7)
  assert.equal(result.chapters[1].start, 34)
  assert.equal(result.chapters.at(-1).end, 264)
  assert.equal(result.chapters.map(c => c.summary).join(' '), cues.map(c => c.text).join(' '))
})

test('numbers that leak from another block trigger a targeted summary retry', async () => {
  const cues = Array.from({ length: 40 }, (_, i) => ({ start: i * 2, text: i < 20 ? '500 euro' : '750 euro' }))
  let calls = 0
  const result = await makeSummary({ cues, duration: 80 }, async (_, data) => {
    calls++
    if (calls === 2) {
      assert.equal(data.blocchi.length, 1)
      assert.ok(!data.blocchi[0].text.includes('750'))
    }
    return { chapters: data.blocchi.map(b => ({ id: b.id, title: 'Importo', summary: calls === 1 ? '750 euro' : '500 euro' })) }
  })
  assert.equal(calls, 2)
  assert.deepEqual(result.chapters.map(c => c.summary), ['500 euro', '750 euro'])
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
      return { valid: [0] }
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

test('a surname in Italian captions does not authorize inventing a first name and title', async () => {
  let calls = 0
  const result = await makeSummary({ language: 'it', duration: 10, cues: [{ start: 0, text: 'Rossi contesta la tesi.' }] },
    async () => ({ chapters: [{ id: 1, title: 'Il dibattito',
      summary: ++calls === 1 ? 'Il premio Nobel Mario Rossi contesta la tesi.' : 'Rossi contesta la tesi.' }] }))
  assert.equal(result.chapters[0].summary, 'Rossi contesta la tesi.')
  assert.equal(calls, 2)
})
