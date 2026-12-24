import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeVideo, queueEvidence } from '../src/briefing-analysis.js'
import { reportLookup } from '../src/sources.js'
import { verify } from '../src/verification.js'
import { AppError } from '../src/state.js'

const published = Date.UTC(2025, 6, 12)
const claim = 'Il porto di Genova ha riaperto'
const search = { query: 'Genova porto', topic: 'Genoa port reopening' }
const page = { url: 'https://www.ansa.it/porto-genova', title: 'Porto', kind: 'pagina',
  text: 'Il porto di Genova ha riaperto al traffico dopo la conclusione dei lavori.' }

test('News reads the cited document once, never a description, untrusted host, search preview or future page', async t => {
  const calls = []
  const link = 'https://www.theguardian.com/2020/02/01/porto-genova'
  const other = 'https://www.reuters.com/porto-genova'
  const future = 'https://www.bbc.com/porto-genova'
  const blocked = 'https://www.ansa.it.fake.example/porto-genova'
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(url)
    assert.equal(opts.redirect, 'error')
    if (url.startsWith('https://www.bing.com/news/search?')) {
      const row = href => '<item><title>Porto Genova anteprima</title><link>https://www.bing.com/news?url=' +
        encodeURIComponent(href) + '</link></item>'
      return new Response('<rss>' + [page.url, link, blocked, other, future].map(row).join('') + '</rss>')
    }
    if (url === other) return new Response('<p>Abbonati.</p>')
    if (url === link || url === page.url || url === future) {
      const meta = url === future ? '<meta property="article:published_time" content="2099-01-01">' : ''
      return new Response(meta + '<article><p>' + page.text + '</p></article>')
    }
    return new Response('')
  })
  let descriptions = 0
  const lookup = reportLookup(published, null, async () => {
    descriptions++
    return { description: 'Porto di Genova ', descriptionLinks: [link + '?tracking=1', blocked].map(href => ({ href, start: 16 })) }
  })
  const results = await Promise.all([lookup(search, [], claim), lookup(search, [], claim)])
  assert.equal(descriptions, 1)
  assert.equal(calls.filter(u => u === link).length, 1)
  assert.equal(calls.some(u => u.includes('fake.example') || u.includes('tracking=')), false)
  assert.ok(calls.some(u => u.includes('setlang=en')))
  for (const documents of results) {
    assert.equal(documents.length, 2)
    assert.ok(documents.every(d => d.text === page.text))
    assert.match(documents.find(d => d.url === link).title, /Fonte indicata dal canale · 2020-02-01/)
    assert.match(documents.find(d => d.url === page.url).title, /^Data non indicata/)
  }
})

test('News cannot borrow a citation from another search in the same request', async () => {
  const candidates = ['Genova', 'Savona', 'Ancona'].map((city, start) => ({
    claim: claim.replace('Genova', city), start, search: { ...search, query: city }
  }))
  const other = { ...page, url: 'https://www.ansa.it/savona', text: page.text.replace('Genova', 'Savona') }
  const lookup = async ({ query }) => query === 'Genova' ? [page] : query === 'Savona' ? [other] : []
  const complete = async (_, data) => {
    if (data.claims) {
      assert.deepEqual(data.claims.map(c => c.id), [0])
      return { reviews: [{ id: '0', presente: true, verdict: 'confirmed', riscontro: page.text }] }
    }
    assert.deepEqual(data.daVerificare.map(c => c.fonti), [['F0'], ['F1']])
    return { checks: ['0', '1', '2'].map(id => ({ id, verdict: 'confirmed', reason: page.text, evidence: ['F0'] })) }
  }
  const checks = await verify([[0, claim]], { news: true, candidates }, complete, lookup)
  assert.deepEqual(checks.map(c => c.verdict), ['confirmed', 'unknown', 'unknown'])
  assert.deepEqual(checks.map(c => c.evidence.length), [1, 0, 0])
  assert.equal(checks[2].status, 'not_found')
})

test('NVIDIA cooldown saves only grounded citations and still requires the second check on resume', async () => {
  const context = { news: true, candidates: [{ claim, search, start: 0 }] }
  const lines = [[0, claim]]
  const complete = async (_, data) => {
    if (data.claims) throw new AppError(429)
    return { checks: [{ id: 0, verdict: 'confirmed', reason: page.text, evidence: ['F0', 'F9'] }] }
  }
  await assert.rejects(verify(lines, context, complete, async () => [page]), { status: 429 })
  const [result] = await verify(lines, structuredClone(context), async (_, data) => {
    assert.deepEqual(data.parlato, lines)
    assert.equal(data.claims[0].verdict, undefined)
    assert.deepEqual(data.claims[0].evidence, [{ title: page.title, context: page.text }])
    return { reviews: [{ id: 0, presente: true, riscontro: 'Data incerta', verdict: 'unknown' }] }
  }, assert.fail)
  assert.equal(result.verdict, 'unknown')
  assert.match(result.reason, /non concordano/)
})

test('backfill keeps articles and results, resumes incomplete checks, never re-extracts captions or queues twice', async () => {
  const part = start => ({ title: 'Porto', summary: claim, start, check: { claim, verdict: 'unknown', evidence: [] } })
  const video = { id: 'test', published, source: 'Sottotitoli YouTube', duration: 150,
    parts: Array.from({ length: 7 }, (_, i) => part(i)), retired: ['test.5.0'] }
  video.parts[4].aside = true
  video.parts[6].check.verdict = 'confirmed'
  assert.equal(queueEvidence(video), true)
  assert.equal(queueEvidence(video), false)
  assert.deepEqual(video.parts.map(p => !!p.retryCheck), [true, true, true, true, false, false, false])
  const account = { askGuide: assert.fail, transcript: async () => ({ cues: [{ start: 0, text: claim }] }) }
  const plan = async (_, { fatti }) => ({ items: fatti.map(({ id }) => ({ id, ...search })) })
  let attempts = 0
  const pause = async () => { attempts++; throw new AppError(429) }
  const first = await analyzeVideo(account, video, {}, () => {}, plan, pause)
  assert.equal(first.rateLimited, true)
  assert.equal(attempts, 1)
  assert.ok(first.parts[3].retryCheck.search)
  let saved
  const done = await analyzeVideo(account, { ...video, ...first }, { saveChecks: p => { saved = structuredClone(p) } },
    () => {}, assert.fail, async (_, { candidates }) => candidates.map(({ claim, start }) => ({ claim, start, verdict: 'unknown', evidence: [] })))
  assert.ok(saved[3].retryCheck)
  assert.equal(saved[0].retryCheck, undefined)
  assert.equal(done.pending, false)
  assert.equal(done.parts[6].check.verdict, 'confirmed')
  assert.equal(queueEvidence({ ...video, ...done }), false)
  assert.deepEqual(done.parts.map(p => p.summary), video.parts.map(p => p.summary))
})

test('a different figure cannot refute a claim unless both the scope and the contradiction are verified', async () => {
  const fact = 'Il porto ha movimentato 12 milioni di tonnellate.'
  const citation = { title: page.title, url: page.url, quote: 'Il porto ha movimentato 8 milioni di tonnellate di merci sfuse.' }
  for (const [ambito, incompatibili, expected] of [
    ['sottoinsieme', true, 'unknown'], ['identico', false, 'unknown'], [undefined, undefined, 'unknown'], ['identico', true, 'false']
  ]) {
    const quote = expected === 'false' ? citation.quote.replace('di merci sfuse', 'in totale') : citation.quote
    const check = { claim: fact, verdict: 'false', reason: quote, evidence: [{ ...citation, quote }] }
    const video = { id: 'test', published, source: 'Sottotitoli YouTube', formatReviewed: true,
      parts: [{ title: 'Porto', summary: fact, start: 0, evidenceVersion: 1, check }] }
    assert.ok(queueEvidence(video))
    assert.equal(video.parts[0].check.status, 'pending')
    assert.equal(video.parts[0].check.verdict, 'unknown')
    const result = await analyzeVideo({ transcript: async () => ({ cues: [{ start: 0, text: fact }] }) },
      video, {}, () => {}, async (_, data) => {
        assert.equal(data.claims[0].evidence[0].context, quote)
        return { reviews: [{ id: 0, presente: true, verdict: 'false', riscontro: quote, ambito, incompatibili }] }
      })
    assert.equal(result.parts[0].check.verdict, expected)
    assert.equal(result.parts[0].check.evidence[0].quote, quote)
    assert.equal(queueEvidence({ ...video, ...result }), false)
  }
})

test('long backfills keep completed searches if the next planning request hits the provider limit', async () => {
  const parts = Array.from({ length: 60 }, (_, start) => ({
    start, title: 'Porto', summary: claim, check: { claim, verdict: 'unknown', evidence: [] }
  }))
  const video = { id: 'test', published, source: 'Sottotitoli YouTube', duration: 150, parts }
  queueEvidence(video)
  let saved
  const account = { transcript: async () => ({ cues: [{ start: 0, text: claim }] }) }
  const plan = async (_, { fatti }) => {
    if (saved) throw new AppError(429)
    return { items: fatti.map(({ id }) => ({ id, ...search })) }
  }
  await assert.rejects(analyzeVideo(account, video, { saveChecks: p => { saved = structuredClone(p) } },
    () => {}, plan, assert.fail), { status: 429 })
  assert.ok(saved.some(p => p.retryCheck.search))
  assert.ok(saved.some(p => !p.retryCheck.search))
})
