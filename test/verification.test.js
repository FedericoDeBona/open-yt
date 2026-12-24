import assert from 'node:assert/strict'
import { test } from 'node:test'
import { utils, write } from '@e965/xlsx'
import { readTable } from '../src/istat.js'
import { search } from '../src/sources.js'
import { prepareClaims, verify } from '../src/verification.js'

function workbook(rows, name, bookType) {
  const book = utils.book_new()
  utils.book_append_sheet(book, utils.aoa_to_sheet(rows), name)
  return write(book, { type: 'buffer', bookType })
}

test('national accounts use the release and its own attachment, even with no other search provider', async t => {
  const url = 'https://www.istat.it/comunicato-stampa/conti-economici-nazionali-anni-2023-2024/'
  const attachment = 'https://www.istat.it/wp-content/uploads/2025/09/TavoleSettembre.xls'
  const requested = []
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    requested.push(String(value))
    const link = new URL(value)
    assert.equal(options.redirect, 'error')
    if (link.searchParams.get('search') === 'conti economici nazionali') return Response.json([{ url }])
    if (value === url) return new Response('<title>Conti</title><a href="https://www.ansa.it/Tavole.xls"></a><a href="' + attachment + '"></a>')
    if (value === attachment) return new Response(workbook([
      ['', 2023, '2024 (a)'], ['Indebitamento netto / Pil'], ['Saldo primario / Pil'], ['Pressione fiscale', 41.227, 42.212]
    ], 'Tavv. 18-19', 'xls'))
    return new Response('', { status: 503 })
  })
  const results = await search({ query: 'pressione fiscale Italia', topic: 'economy', area: 'economy' })
  assert.equal(results.length, 1)
  assert.equal(results[0].url, url)
  assert.match(results[0].text, /2024 42,2%.*2023 41,2%/)
  assert.ok(!requested.includes('https://www.ansa.it/Tavole.xls'))
  assert.ok(!requested.some(link => link.includes('openalex')))
})

test('employment changes compare the same month in thousands, rejecting gaps and changed units', async () => {
  const months = 'Gennaio Febbraio Marzo Aprile Maggio Giugno Luglio Agosto Settembre Ottobre Novembre Dicembre'.split(' ')
  const rows = [
    ['', 'dati destagionalizzati'], ['', 'migliaia di unità'], [], ['', '', '', '', 'Occupati'],
    ['', '', '', '', 'Valori assoluti'], ['Maschi e Femmine'],
    ...months.map((month, i) => [i ? null : 2023, month, null, null, 22000 + i * 100]),
    [2024, 'Gennaio', null, null, 23090]
  ]
  const extract = () => readTable('employment', workbook(rows, 'Tab2', 'xlsx'))
  assert.match(await extract(), /gennaio.*2023–2024 \+1,1 milioni/)
  rows[1][1] = 'unità'
  assert.equal(await extract(), undefined)
  rows[1][1] = 'migliaia di unità'
  rows.splice(9, 1)
  assert.equal(await extract(), undefined)
})

const lines = [[185, 'La pressione fiscale è aumentata dal 41 al 43,2%.'], [334, 'Aumento di 1.100.000 occupati.']]
const source = { title: 'Dati', url: 'https://www.istat.it/', text: 'Pressione fiscale 2022 41,6%, 2025 42,9%.' }
const plan = { query: 'pressione fiscale', topic: 'tax burden', area: 'economy' }
const candidates = [{ start: 185, claim: lines[0][1], search: plan }]

test('a disputed decimal can be explained from the same source, subject to strict final review', async () => {
  let searches = 0
  const complete = async (_, data, tokens, options) => {
    if (data.cases) {
      assert.deepEqual(data.cases[0].sources, [source.text])
      assert.doesNotMatch(data.cases[0].claim, /43,2/)
      return { checks: [{ id: 0, verdict: 'partial', reason: 'In crescita dal 41,6% al 42,9%.' }] }
    }
    if (data.claims) {
      assert.equal(data.claims[0].explanation, 'In crescita dal 41,6% al 42,9%.')
      return { reviews: [{ id: 0, presente: true, riscontro: 'Dato esterno', verdict: 'partial' }] }
    }
    assert.deepEqual(options.schema.properties.checks.items.properties.evidence.items.enum, ['F0'])
    return { checks: [{ id: 0, verdict: 'partial', reason: 'Il dato è 42,9%, non 43,2%.', evidence: ['F0'] }] }
  }
  const [check] = await verify(lines, { candidates }, complete, async () => { searches++; return [source] })
  assert.equal(searches, 1)
  assert.equal(check.verdict, 'partial')
  assert.equal(check.claim, lines[0][1])
  assert.equal(check.evidence[0].quote, source.text)
})

test('timestamps, unrelated decimals and unreviewed claims cannot yield a confirmation', async () => {
  const partial = { ...source, text: 'La pressione fiscale era 41 e poi 43, con 2 eccezioni.' }
  for (const evidence of [[185], [0], ['F99'], ['F0']]) {
    const complete = async (_, data) => {
      assert.ok(!data.claims)
      return { checks: [{ id: 0, verdict: 'confirmed', reason: 'Conferma.', evidence }] }
    }
    const [item] = await verify(lines, { candidates }, complete, async () => [partial])
    assert.equal(item.verdict, 'unknown')
  }
})

test('only classified factual claims and documented rules reach the search plan', () => {
  const statements = [
    ['opinion', 'Il mercato è la soluzione migliore.'],
    ['recommendation', 'Serve una politica comune.'],
    ['prediction', 'Entro il 2030 spariranno molti posti di lavoro.'],
    ['hypothesis', 'Il governo potrebbe approvare la riforma.'],
    [undefined, 'Candidato senza classificazione.'],
    ['fact', 'Non si può delegare la sicurezza ai privati.'],
    ['fact', 'Destinare il 3% del PIL alla ricerca.', 'Dovremmo destinare il 3% del PIL alla ricerca.'],
    ['rule', 'Il GDPR impone di informare l’interessato sulle finalità del trattamento.'],
    ['fact', 'Il Parlamento ha approvato la legge.'],
    ['fact', 'La pressione fiscale è aumentata dal 41 al 43,2%.']
  ]
  const transcript = statements.map(([, claim, text], start) => [start, text ?? claim])
  const claims = statements.map(([kind, claim], start) => ({ ...plan, start, kind, claim }))
  assert.deepEqual(prepareClaims(claims, transcript).map(c => c.start), [7, 8, 9])
})

test('grouped Italian integers can be expressed in millions in the same interval', () => {
  const claims = ['1,1 milioni di occupati', '1,2 milioni di occupati'].map(claim => ({ ...plan, start: 334, claim, kind: 'fact' }))
  assert.deepEqual(prepareClaims(claims, lines).map(c => c.claim), [claims[0].claim])
})

test('a numerical refutation requires an independent matching verdict on the original claim', async () => {
  const table = { ...source, indicator: 'pressione fiscale', kind: 'tabella ISTAT' }
  for (const verdict of ['false', 'confirmed', 'reject']) {
    const complete = async (_, data) => {
      if (data.claims) {
        assert.equal(data.claims[0].claim, lines[0][1])
        assert.equal(data.claims[0].verdict, undefined)
        assert.doesNotMatch(data.claims[0].explanation, /43,2/)
        return { reviews: [{ id: 0, presente: true, riscontro: 'Dato esterno', verdict }] }
      }
      return { checks: [{ id: 0, verdict: 'false', reason: 'Il dato è 42,9%, non 43,2%.', evidence: ['F0'] }] }
    }
    const [item] = await verify(lines, { candidates }, complete, async () => [table])
    assert.equal(item.verdict, verdict === 'false' ? 'false' : 'unknown')
    assert.equal(item.evidence[0].quote, table.text)
  }
})

test('an empty search cannot turn the transcript into a source', async () => {
  const [item] = await verify(lines, { candidates }, assert.fail, async () => [])
  assert.equal(item.verdict, 'unknown')
  assert.deepEqual(item.evidence, [])
  assert.match(item.reason, /fonti accessibili/)
})

test('a time series can confirm a figure without establishing a causal explanation', async () => {
  const table = { ...source, indicator: 'occupati', kind: 'tabella ISTAT', text: 'Occupati in aumento di 1,1 milioni.' }
  const statements = ['Gli occupati aumentano di 1,1 milioni.', 'La riforma causa un aumento di 1,1 milioni di occupati.']
  const context = { candidates: statements.map((claim, start) => ({ claim, start, search: plan })) }
  const complete = async (_, data) => {
    if (data.cases) {
      assert.deepEqual(data.cases.map(c => c.id), [1])
      return { checks: [{ id: 1, reason: 'La variazione è documentata, la causa resta incerta.' }] }
    }
    if (data.claims) return { reviews: [{ id: 0, presente: true, riscontro: 'Dato esterno', verdict: 'confirmed' }, { id: 1, verdict: 'reject' }] }
    return { checks: statements.map((_, id) => ({ id, verdict: 'confirmed', reason: table.text, evidence: ['F0'] })) }
  }
  const [figure, cause] = await verify([...statements.entries()], context, complete, async () => [table])
  assert.equal(figure.verdict, 'confirmed')
  assert.equal(cause.verdict, 'unknown')
  assert.match(cause.reason, /nesso di causa/)
  assert.equal(cause.evidence[0].quote, table.text)
})

test('archive results prioritize the event date and supply only first-party article text', async t => {
  const links = ['2022/09/20', '2022/09/21', '2022/09/19'].map(date => '/sito/notizie/' + date + '/evento.html')
  const article = 'La conferenza di Torino è iniziata lunedì con la presentazione del progetto.'
  const opened = []
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value)
    if (url.hostname !== 'www.ansa.it' || url.pathname.endsWith('.xml')) return new Response('', { status: 503 })
    if (url.pathname === '/ricerca/ansait/search.shtml') {
      assert.equal(url.searchParams.get('any'), 'conferenza torino')
      const paths = [...links, 'https://www.ansa.it.evil.test/2022/09/19/evento.html', '/other']
      return new Response('<section class="search-results">' +
        paths.map(path => '<h2><a href="' + path + '">Testo del risultato</a></h2>').join('') + '</section>')
    }
    assert.equal(options.redirect, 'error')
    opened.push(url.pathname)
    return new Response('<article><p>' + article + '</p></article>')
  })
  const results = await search({ query: 'Conferenza Torino settembre 2022', topic: 'other' }, [], 'La conferenza del 19 settembre 2022')
  assert.deepEqual(opened, [links[2], links[0]])
  assert.equal(results.length, 1)
  assert.equal(results[0].text, article)
  assert.equal(results[0].url, 'https://www.ansa.it' + links[2])
})

test('the review can read two separate excerpts from one document and a translated country name', async () => {
  const claim = 'La Germania ha pubblicato il rapporto nel 2024.'
  const quotes = ['Germany published its report on public investment.', 'The report was published in 2024.']
  const complete = async (_, data) => {
    if (data.claims) {
      assert.deepEqual(data.claims[0].evidence.map(e => e.context).sort(), quotes)
      return { reviews: [{ id: 0, presente: true, verdict: 'confirmed', riscontro: 'Pubblicazione nel 2024.' }] }
    }
    return { checks: [{ id: 0, verdict: 'confirmed', reason: 'Il rapporto risale al 2024.', evidence: ['F0', 'F0', 'F1'] }] }
  }
  const [item] = await verify([[0, 'In Germania. ' + claim]], { candidates: [{ claim, start: 0, search: plan }] },
    complete, async () => [{ ...source, text: quotes.join(' […] ') }])
  assert.equal(item.verdict, 'confirmed')
  assert.deepEqual(item.evidence.map(e => e.quote).sort(), quotes)
})

test('a review relying only on the transcript cannot validate an attribution', async () => {
  const claim = 'Rossi afferma che la riunione è stata annullata.'
  const complete = async (_, data) => {
    if (data.claims) {
      assert.equal(data.claims[0].claim, claim)
      return { reviews: [{ id: 0, presente: true, verdict: 'confirmed', riscontro: 'Il parlato riporta la frase.' }] }
    }
    return { checks: [{ id: 0, verdict: 'confirmed', reason: 'Riunione annullata.', evidence: ['F0'] }] }
  }
  const [item] = await verify([[0, claim]], { candidates: [{ claim, start: 0, search: plan }] },
    complete, async () => [{ ...source, text: 'Bianchi annuncia che la riunione con Rossi è stata annullata.' }])
  assert.equal(item.verdict, 'unknown')
})

const datedClaim = 'La Russia ha approvato la nuova dottrina nucleare il 19 novembre 2024.'
const datedPlan = { start: 138, claim: datedClaim, search: {
  query: 'dottrina nucleare Russia', topic: 'Russia nuclear doctrine November 2024', area: 'policy'
} }
const shortDate = { ...source, title: 'Annuncio', text: 'Il 19 novembre la Russia ha approvato la nuova dottrina nucleare.' }
const fullDate = { title: 'Analisi', url: 'https://example.org/analysis', kind: 'abstract',
  text: 'Russia adopted the revised nuclear doctrine on November 19, 2024.' }

test('a complete date missing from the selected excerpt reaches final review with the original citation', async () => {
  for (const date of ['19 novembre 2024', '19 November 2024', 'November 19, 2024']) {
    const article = { ...fullDate, text: fullDate.text.replace('November 19, 2024', date) }
    const complete = async (_, data) => {
      if (data.claims) {
        assert.deepEqual(data.claims[0].evidence.map(e => e.context), [article.text, shortDate.text])
        return { reviews: [{ id: 0, presente: true, verdict: 'confirmed', riscontro: 'Approvazione il 19 novembre 2024.' }] }
      }
      const code = data.search_web.find(s => s.text === shortDate.text).id
      return { checks: [{ id: 0, verdict: 'confirmed', reason: datedClaim, evidence: [code] }] }
    }
    const [item] = await verify([[138, datedClaim]], { candidates: [datedPlan] }, complete, async () => [shortDate, article])
    assert.equal(item.verdict, 'confirmed')
    assert.deepEqual(item.evidence.map(e => e.quote), [article.text, shortDate.text])
  }
})

test('an exact date alone cannot promote unknowns, invalid citations or rejected reviews', async () => {
  for (const mode of ['unknown', 'invalid', 'reject']) {
    let reviews = 0
    const complete = async (_, data) => {
      if (data.claims) {
        reviews++
        return { reviews: [{ id: 0, presente: true, verdict: 'reject', riscontro: 'Evento diverso.' }] }
      }
      const evidence = mode === 'reject' ? [data.search_web.find(s => s.text === shortDate.text).id] : ['F99']
      return { checks: [{ id: 0, verdict: mode === 'unknown' ? 'unknown' : 'confirmed', reason: datedClaim, evidence }] }
    }
    const [item] = await verify([[138, datedClaim]], { candidates: [datedPlan] }, complete, async () => [shortDate, fullDate])
    assert.equal(reviews, mode === 'reject' ? 1 : 0)
    assert.equal(item.verdict, 'unknown')
    assert.equal(item.evidence[0].quote, fullDate.text)
  }
})

test('dates cannot be borrowed from another search, unrelated text, metadata or a different day', async () => {
  const other = { start: 158, claim: 'Altro tema.', search: plan }
  const lookup = async args => args === plan ? [fullDate] : [
    shortDate, { ...fullDate, text: 'The exhibition opened on 19 November 2024.' },
    { ...fullDate, text: fullDate.text.replace('19,', '18,') },
    { ...fullDate, title: fullDate.text, text: 'Russia adopted the new nuclear doctrine in November.' }
  ]
  const complete = async (_, data) => {
    assert.ok(!data.claims)
    const code = data.search_web.find(s => s.text === shortDate.text).id
    return { checks: [{ id: 0, verdict: 'confirmed', reason: datedClaim, evidence: [code] }] }
  }
  const [item] = await verify([[138, datedClaim], [158, other.claim]], { candidates: [datedPlan, other] }, complete, lookup)
  assert.equal(item.verdict, 'unknown')
  assert.deepEqual(item.evidence, [])
})

test('a transcript guide cannot turn narration into public search terms by labeling it factual', () => {
  const lines = [
    [0, 'Il creator racconta che ieri ha guardato una serie.'],
    [15, 'Lo streamer assume farmaci da due giorni.'],
    [25, 'Oggi mi sono alzato alle 08:00.'],
    [30, 'Lo streamer si è alzato alle 08:00.'],
    [50, 'La piattaforma ha introdotto nuove regole per gli streamer nel 2024.'],
    [70, 'La prima stagione della serie è uscita nel 2021.']
  ]
  const claims = lines.map(([start, claim]) => ({ ...plan, start, claim, kind: 'fact' }))
  assert.deepEqual(prepareClaims(claims, lines).map(item => item.start), [50, 70])
})

test('the evidence review accepts country translations outside the original examples', async () => {
  const claim = 'Il Portogallo ha pubblicato il rapporto nel 2024.'
  const complete = async (_, data) => data.claims ?
    { reviews: [{ id: 0, presente: true, verdict: 'confirmed', riscontro: 'Pubblicazione nel 2024.' }] } :
    { checks: [{ id: 0, verdict: 'confirmed', reason: 'Il rapporto risale al 2024.', evidence: ['F0'] }] }
  const [item] = await verify([[0, 'In Portogallo. ' + claim]], { candidates: [{ claim, start: 0, search: plan }] },
    complete, async () => [{ ...source, text: 'Portugal published its annual report in 2024.' }])
  assert.equal(item.verdict, 'confirmed')
})
