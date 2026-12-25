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
      return { reviews: [{ id: '0', presente: true, verdict: 'confirmed', riscontro: page.text,
        ambito: 'identico', limite: '', incompatibili: false, punti: [{ testo: claim, prova: 'E0.0' }] }] }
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
    assert.equal(data.claims[0].explanation, undefined)
    assert.deepEqual(data.claims[0].evidence, [{ codice: 'E0.0', publisher: 'www.ansa.it', context: page.text }])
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

test('News follows only canonical arXiv abstracts from the relevant project and never trusts a headline', async t => {
  const calls = []
  const project = 'https://project.github.io/velokit/'
  const paper = 'https://arxiv.org/abs/2502.12345'
  const abstract = 'VeloKit measures port traffic in Genoa by detecting individual vessels in panoramic images.'
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    if (url === project) return new Response('<title>VeloKit</title>' +
      '<a href="https://arxiv.org/pdf/2502.12345.pdf">paper</a><a href="https://arxiv.org/abs/2502.12345">duplicate</a>' +
      '<a href="https://arxiv.org.fake/abs/2502.12345">fake</a><a href="https://arxiv.org/abs/2502.12345/extra">extra</a>')
    if (url === paper) return new Response('<blockquote class="abstract mathjax">' + abstract +
      '</blockquote><a href="https://arxiv.org/abs/2501.12345">not recursive</a>')
    return new Response('')
  })
  const lookup = reportLookup(published, null, async () => ({ description: 'VeloKit ' + project }))
  const results = await lookup({ ...search, chapter: 'VeloKit' }, [], 'VeloKit rileva le navi in porto')
  assert.equal(results.length, 1)
  assert.equal(results[0].url, paper)
  assert.equal(results[0].text, abstract)
  assert.deepEqual(calls.filter(u => u.includes('arxiv.org')), [paper])
})

test('News requires complete, scoped evidence across all actions, with no first-pass explanation to copy', async () => {
  const first = 'Il porto riapre'
  const second = 'e raddoppia i traffici'
  const fact = first + ' ' + second
  const proof = { title: fact, url: page.url, quote: page.text }
  const check = { start: 0, claim: fact, reason: 'Una spiegazione precedente', verdict: 'confirmed', evidence: [proof] }
  const run = async overrides => {
    const [result] = await verify([[0, fact]], { news: true, candidates: [{ claim: fact, start: 0, pendingReview: [check] }] },
      async (_, data) => {
        assert.equal(data.claims[0].explanation, undefined)
        assert.equal(data.claims[0].evidence[0].title, undefined)
        return { reviews: [{ id: 0, presente: true, verdict: 'confirmed', riscontro: 'Il porto ha riaperto.',
          ambito: 'identico', incompatibili: false, limite: '',
          punti: [{ testo: first, prova: 'E0.0' }, { testo: second, prova: '' }], ...overrides }] }
      }, assert.fail)
    return result
  }
  for (const overrides of [{}, { punti: [{ testo: first, prova: 'E0.0' }] },
    { punti: [{ testo: fact, prova: 'E1.0' }] },
    { punti: [{ testo: fact, prova: 'E0.0' }], ambito: 'sottoinsieme' },
    { punti: [{ testo: fact, prova: 'E0.0' }], riscontro: 'I traffici salgono del 100%.' },
    { punti: [{ testo: fact, prova: 'E0.0' }], limite: 'Mancano i dati.' }]) {
    assert.equal((await run(overrides)).verdict, 'unknown')
  }
  const limited = await run({ verdict: 'partial', ambito: 'sottoinsieme', limite: 'I traffici non sono documentati.' })
  assert.equal(limited.verdict, 'partial')
  assert.match(limited.reason, /traffici non sono documentati/)
  assert.deepEqual(limited.evidence, [proof])
  assert.equal((await run({ verdict: 'partial', limite: 'Dati incerti.', punti: [] })).verdict, 'unknown')
})

test('previous confirmations are independently reviewed once without fetching the same pages again', async () => {
  const check = { verdict: 'confirmed', reason: page.text, claim, evidence: [{ title: page.title, url: page.url, quote: page.text }] }
  const video = { id: 'id', title: 'Rassegna', source: 'Sottotitoli YouTube', published, duration: 150,
    parts: [{ start: 0, title: 'Porto', summary: claim, check, evidenceVersion: 2 }] }
  assert.equal(queueEvidence(video), true)
  assert.equal(video.parts[0].check.status, 'pending')
  const done = await analyzeVideo({ transcript: async () => ({ cues: [{ start: 0, text: claim }] }) },
    video, { details: assert.fail }, () => {}, async (_, { claims }) => {
      assert.equal(claims[0].claim, claim)
      return { reviews: [{ id: 0, presente: true, verdict: 'confirmed', ambito: 'identico', limite: '',
        incompatibili: false, riscontro: page.text, punti: [{ testo: claim, prova: 'E0.0' }] }] }
    })
  assert.equal(done.parts[0].check.verdict, 'confirmed')
  assert.equal(queueEvidence({ ...video, ...done }), false)
})

test('inconclusive sources, missing reviews and disputed attribution produce distinct explanations', async () => {
  const fact = { start: 0, claim, verdict: 'unknown', reason: 'Esito non conclusivo',
    evidence: [{ title: page.title, url: page.url, quote: page.text }] }
  for (const [result, reason] of [
    [{ presente: true, verdict: 'unknown', riscontro: 'Non è indicata la data.' }, /Non è indicata la data/],
    [null, /riscontro completo/],
    [{ presente: false, verdict: 'reject', riscontro: 'Assente' }, /attribuire/],
    [{ presente: true, verdict: 'confirmed', riscontro: 'Nel 2088' }, /dettagli/]
  ]) {
    const [review] = await verify([[0, claim]], { news: true, candidates: [{ claim, pendingReview: [fact] }] },
      async () => ({ reviews: result ? [{ id: 0, ...result }] : [] }), assert.fail)
    assert.equal(review.verdict, 'unknown')
    assert.match(review.reason, reason)
    assert.doesNotMatch(review.reason, /non concordano/)
  }
})

test('reassessing unresolved citations in cache reuses only the original documents and still requires two checks', async () => {
  const quote = { title: page.title, url: page.url, quote: page.text }
  const part = { title: 'Porto', summary: claim, start: 0, evidenceVersion: 3, check: { claim, verdict: 'unknown', evidence: [quote] } }
  const video = { id: 'id', title: 'Porto', source: 'Sottotitoli YouTube', published, duration: 150,
    parts: [part, { ...part, start: 1, check: { ...part.check, evidence: [] } }, { ...part, start: 2, check: { ...part.check, verdict: 'partial' } }] }
  assert.ok(queueEvidence(video))
  assert.deepEqual(video.parts.map(p => !!p.retryCheck), [true, false, false])
  let calls = 0
  const result = await analyzeVideo({ transcript: async () => ({ cues: [{ start: 0, text: claim }] }) }, video,
    { details: assert.fail }, () => {}, async (_, data) => {
      calls++
      if (data.search_web) {
        assert.deepEqual(data.search_web.map(e => e.text), [page.text])
        return { checks: [{ id: 0, verdict: 'confirmed', reason: page.text, evidence: ['F0'] }] }
      }
      assert.equal(data.claims[0].explanation, undefined)
      return { reviews: [{ id: 0, presente: true, verdict: 'unknown', riscontro: 'Data incerta' }] }
    })
  assert.equal(calls, 2)
  assert.equal(result.parts[0].check.verdict, 'unknown')
  assert.deepEqual(result.parts[0].check.evidence, [quote])
  assert.equal(queueEvidence({ ...video, ...result }), false)
})
