import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askYouTube, parseYouTubeGuide } from '../src/youtube-guide.js'
import { createReader } from '../src/reading.js'
import { verify } from '../src/verification.js'
import { AppError } from '../src/state.js'

const id = 'video000001'
const summary = { action: 'summary' }
const metadata = { title: 'Il dibattito', duration: 450, published: '2026-01-01' }
const video = { ...metadata, cues: [10, 70, 150, 300].map(start => ({ start, text: 'Originale ' + start })) }
const text = [
  'CLICKBAIT|assente|Il dibattito tratta i temi annunciati.',
  'BREVE|Gli ospiti discutono costi e prospettive.',
  'TEMA|Le cifre|Gli ospiti confrontano due stime.|5:00 Seconda stima|00:09 Prima stima',
  'FATTO|5:00|Originale 300',
  'FATTO|00:09 Originale 10',
  'TEMA|Opinioni|Il conduttore chiede un giudizio.|1:10 I pareri',
  'FATTO|-'
].join('\n')
const account = { version: 'a', summaryMetadata: async () => metadata, askGuide: async () => text, transcript: assert.fail }

test('Ask uses the video-specific TV composer and reads only answer text and video moments', async () => {
  const calls = []
  const composer = { continuation: 'for-this-video', inputFormField: { textFieldViewModel: { contentProperties: { maxCharacterCount: 500 } } } }
  const panel = { panelIdentifier: 'PAyouchat', footer: { chatInputViewModel: { inputComposerViewModel: { inputComposerViewModel: composer } } } }
  const client = { actions: { async execute(path, body) {
    calls.push(path)
    if (path === '/next') {
      assert.deepEqual(body, { videoId: id })
      return { data: { engagementPanels: [{}, { engagementPanelSectionListRenderer: panel }] } }
    }
    assert.equal(body.continuation, composer.continuation)
    const input = body.formData.inputComposerFormData
    assert.ok(input.userInputText.length <= 500)
    if (input.userInputText.includes('NEWS|mm:ss|')) {
      assert.match(input.userInputText, /prodotto e la nuova capacità/)
      return { data: {} }
    }
    assert.match(input.userInputText, /CLICKBAIT/)
    assert.match(input.userInputText, /fonti pubbliche indipendenti/)
    assert.match(input.userInputText, /vita privata/)
    assert.ok(input.userInputText.includes('FATTO|-'))
    assert.match(input.userInputText, /FATTO\|mm:ss\|/)
    assert.equal(input.playerOffsetMs, '0')
    const contents = [
      { youChatItemViewModel: { text: { content: 'Prima parte' } } },
      { youChatItemViewModel: { videoMomentsData: { videoMoments: [
        { transcriptSegmentViewModel: { attributedText: { content: 'Seconda parte' } } }
      ] } } },
      { chatItemViewModel: { text: { content: 'Disclaimer' } } }
    ]
    const operations = [{ insertItemSectionContent: { contents } }]
    return { data: { onResponseReceivedCommand: { listMutationCommand: { operations: { operations } } } } }
  } } }
  assert.equal(await askYouTube(client, id), 'Prima parte\nSeconda parte')
  await askYouTube(client, id, 'news')
  const unavailable = []
  const ask = () => askYouTube(client, id, 'summary', reason => unavailable.push(reason))
  composer.inputFormField.textFieldViewModel.contentProperties.maxCharacterCount = 100
  assert.equal(await ask(), undefined)
  delete composer.continuation
  assert.equal(await ask(), undefined)
  panel.panelIdentifier = 'other'
  assert.equal(await ask(), undefined)
  assert.deepEqual(unavailable, ['prompt_too_long', 'composer_missing', 'panel_missing'])
  assert.deepEqual(calls, ['/next', '/get_panel', '/next', '/get_panel', '/next', '/next', '/next'])
})

test('Ask parses flattened rows and long times, rejects missing fields, invalid jumps and opening fragments', () => {
  assert.deepEqual(parseYouTubeGuide(text.replaceAll('\n', ' '), 450), parseYouTubeGuide(text, 450))
  assert.deepEqual(parseYouTubeGuide(text, 450).topics.map(t => t.facts), [
    [{ start: 9, claim: 'Originale 10' }, { start: 300, claim: 'Originale 300' }], []
  ])
  const long = parseYouTubeGuide(text.replace('5:00', '1:05:00'), 4000)
  assert.equal(long.topics[0].moments[1].start, 3900)
  for (const bad of [null, {}, '', 'Riassunto libero', text.replace('assente', 'medio'), text.replace('BREVE', 'SOMMARIO'),
    text.replace('5:00', '7:30'), text.replace('5:00', '1:10'), text.replace('5:00', '5:61'),
    text.replace('5:00', '1:45'), text.replace('Prima stima', ''), text + '\nTEMA|...', text.replace('00:09 Originale', '7:30 Originale'),
    text.replace('Originale 10', 'https://example.org/'), text.split('\n').filter(row => !row.startsWith('FATTO')).join('\n')]) {
    assert.equal(parseYouTubeGuide(bad, 450), undefined)
  }
})

test('manual requests share one selection per native guide without captions, searches or Apify', async () => {
  const calls = []
  const read = createReader(async (_, input) => {
    calls.push(input)
    return { F1: 'dato', F2: 'evento' }
  }, assert.fail, assert.fail, assert.fail, { cache: { get: assert.fail }, fallback: assert.fail })
  let asks = 0, captions = 0
  const user = { ...account, askGuide: async target => { asks++; assert.equal(target, id); return text },
    transcript: async () => { captions++; return video } }
  const open = () => read(user, id, summary, assert.fail)
  await read(user, id, { ...summary, automatic: true })
  assert.equal(asks, 0)
  const [a, b] = await Promise.all([open(), open()])
  assert.equal(a, b)
  assert.equal(a, await open())
  assert.deepEqual(calls, [{ capitoli: [{
    titolo: 'Le cifre', contesto: 'Gli ospiti confrontano due stime.',
    frasi: [{ id: 'F1', frase: 'Originale 10' }, { id: 'F2', frase: 'Originale 300' }]
  }] }])
  assert.equal(asks, 1)
  assert.equal(captions, 0)
  assert.deepEqual(a.topics.map(t => t.facts.length), [2, 0])
  assert.equal(new Set(a.topics[0].facts.map(f => f.id)).size, 2)
  assert.deepEqual(a.topics.map(t => t.moments.map(m => [m.start, m.end])), [[[9, 70], [300, 450]], [[70, 300]]])
  const { summarySource, ...guide } = a
  assert.equal(summarySource, 'YouTube')
  assert.doesNotMatch(JSON.stringify(guide), /youtube|provider|continuation|FATTO/i)
  await read({ ...user, version: 'b' }, id, summary)
  assert.equal(asks, 2)
  assert.equal(calls.length, 2)
})

test('a native fact ID selects only that statement, anchored to speech before searching', async () => {
  let calls = 0
  const events = []
  const generate = async (_, data, tokens, options) => {
    if (data.capitoli) return { F1: 'dato', F2: 'evento' }
    assert.equal(options.schema.properties.claims, undefined)
    assert.deepEqual(data.fatto, { start: 9, claim: 'Originale 10' })
    assert.doesNotMatch(JSON.stringify(data), /Il conduttore|Prima stima|Inventato/)
    assert.deepEqual(data.parlato, [[10, 'Originale 10']])
    return { start: 10, query: 'tema principale', topic: 'main subject', area: 'other', claim: 'Inventato' }
  }
  const read = createReader(generate, async (lines, context, complete) => {
    assert.deepEqual(lines, [[10, 'Originale 10'], [300, 'Originale 300']])
    assert.deepEqual(context.contesto, [[70, 'Originale 70'], [150, 'Originale 150']])
    assert.equal(complete, generate)
    assert.deepEqual(context.candidates, [{ start: 10, claim: 'Originale 10',
      search: { query: 'tema principale', topic: 'main subject', area: 'other' } }])
    return [{ start: 10 }]
  }, assert.fail, assert.fail, { fallback: async (target, seconds, report, onApify) => {
    calls++
    onApify()
    return video
  } })
  const user = { ...account, transcript: async () => null }
  const check = factId => read(user, id, { action: 'fact', factId, claim: 'Inventato' }, event => events.push(event))
  const guide = await read(user, id, summary)
  const factId = guide.topics[0].facts[0].id
  await assert.rejects(check(undefined), { status: 400 })
  await assert.rejects(check('0'.repeat(36)), { code: 'guide_expired' })
  await assert.rejects(read(user, id, { action: 'topic', ranges: [[9, 70], [300, 450]] }), { code: 'guide_expired' })
  const other = await read({ ...user, version: 'b' }, id, summary)
  await assert.rejects(check(other.topics[0].facts[0].id), { code: 'guide_expired' })
  assert.equal(calls, 0)
  assert.deepEqual(await check(factId), { checks: [{ start: 10 }] })
  assert.deepEqual(await check(factId), { checks: [{ start: 10 }] })
  assert.equal(calls, 1)
  assert.deepEqual(events, [{ type: 'apify' }])
})

test('missing, malformed and failed Ask results keep the public transcript pipeline and cached guide', async () => {
  for (const answer of [undefined, 'not a guide', new Error('timeout')]) {
    const calls = []
    const user = { ...account, async askGuide() {
      calls.push('ask')
      if (answer instanceof Error) throw answer
      return answer
    }, async transcript() { calls.push('captions'); return null } }
    const read = createReader(assert.fail, assert.fail, async data => {
      calls.push('model')
      assert.equal(data.title, metadata.title)
      return { clickbait: { level: 'basso', reason: 'Motivo' }, overview: 'Sunto',
        topics: [{ title: 'Tema', summary: 'Contenuto', moments: [{ start: 10, label: 'Inizio' }] }] }
    }, assert.fail, { fallback: async (target, seconds, report, onApify) => {
      calls.push('fallback')
      onApify()
      return video
    } })
    const open = () => read(user, id, summary, event => calls.push(event.type))
    assert.equal((await open()).overview, 'Sunto')
    await open()
    assert.deepEqual(calls, ['ask', 'captions', 'fallback', 'apify', 'model'])
  }
})

test('unconfirmed visibility never starts Ask or public fallbacks, and authentication errors propagate', async () => {
  let asks = 0
  const read = createReader(assert.fail, assert.fail, assert.fail, assert.fail, { fallback: assert.fail })
  const user = { ...account, summaryMetadata: async () => undefined, askGuide: async () => { asks++; return text },
    transcript: async () => { throw new AppError(422, 'Missing captions') } }
  await assert.rejects(read(user, id, summary), { status: 422 })
  assert.equal(asks, 0)
  await assert.rejects(read({ ...account, askGuide: async () => { throw new AppError(401, 'Login') } }, id, summary), { status: 401 })
})

test('a chosen native statement gets one search and a mismatch never searches', async () => {
  const calls = []
  const user = { ...account, transcript: async () => video }
  const generate = async (_, { fatto, capitoli }) => {
    if (capitoli) return { F1: 'dato', F2: 'evento' }
    calls.push(fatto.claim)
    return { start: 300, query: 'secondo tema', topic: 'second topic', area: 'other' }
  }
  const lookup = async ({ query }) => { calls.push(query); return [] }
  const read = createReader(generate, (lines, context, complete) => verify(lines, context, complete, lookup))
  const guide = await read(user, id, summary)
  const [first, second] = guide.topics[0].facts
  assert.deepEqual(calls, [])
  const result = await read(user, id, { action: 'fact', factId: second.id })
  assert.deepEqual(calls, ['Originale 300', 'secondo tema'])
  assert.deepEqual(result.checks.map(c => c.verdict), ['unknown'])
  assert.deepEqual(await read(user, id, { action: 'fact', factId: first.id }), { checks: [] })
  assert.deepEqual(calls, ['Originale 300', 'secondo tema', 'Originale 10'])
})

test('one fact can span consecutive caption lines without borrowing a date from a distant passage', async () => {
  const spoken = [[9, 'Nel 6 agosto'], [12, '2024 il gruppo è arrivato'], [15, 'a Milano.'], [300, 'Nel 2025']]
  const claim = 'Il gruppo è arrivato a Milano il 6 agosto 2024.'
  const user = { ...account, askGuide: async () => text.replace('Originale 10', claim),
    transcript: async () => ({ ...metadata, cues: spoken.map(([start, text]) => ({ start, text })) }) }
  const read = createReader(async (_, data) => {
    if (data.capitoli) return { F1: 'evento' }
    assert.deepEqual(data.parlato, spoken.slice(0, 3))
    assert.equal(data.fatto.claim, claim)
    return { start: 9, query: 'arrivo Milano', topic: 'Milan group arrival', area: 'other' }
  }, async (_, { candidates }) => {
    assert.deepEqual(candidates.map(c => c.claim), [claim])
    return [{ start: 9, claim }]
  })
  const guide = await read(user, id, summary)
  const factId = guide.topics[0].facts[0].id
  assert.deepEqual(await read(user, id, { action: 'fact', factId }), { checks: [{ start: 9, claim }] })
})

test('personal anecdotes stay in the summary even if Ask labels all three as facts', async () => {
  const personal = [
    'CLICKBAIT|assente|Il titolo descrive la conversazione.',
    'BREVE|Chiacchiere di vita quotidiana e cinema.',
    'TEMA|Vita quotidiana|Lo streamer racconta la serata con il cane.|00:00 Salute|05:24 Passeggiata',
    "FATTO|00:00|Lo streamer spiega che il dolore al ginocchio deriva da un'ernia al disco.",
    'FATTO|02:14|Lo streamer dice di essere malato da due giorni assumendo farmaci vari.',
    'FATTO|05:24|Lo streamer racconta di essere uscito alle 20:30 e di essersi rimesso a letto alle 22:30.'
  ].join('\n')
  let selections = 0
  const read = createReader(async () => { selections++ }, assert.fail, assert.fail, assert.fail)
  const guide = await read({ ...account, askGuide: async () => personal }, id, summary)
  assert.equal(selections, 0)
  assert.equal(guide.topics[0].summary, 'Lo streamer racconta la serata con il cane.')
  assert.deepEqual(guide.topics[0].moments.map(m => m.start), [0, 324])
  assert.deepEqual(guide.topics[0].facts, [])
})

test('commentary and viewing habits do not displace public claims in a mixed chapter', () => {
  const mixed = text.replace('FATTO|5:00|Originale 300', [
    'FATTO|00:09|Valutazione negativa della serie animata.',
    'FATTO|00:10|Ieri ho visto il film alle 21:00.',
    'FATTO|00:11|L’ultimo film visto dal narratore è uscito nel 2024.',
    'FATTO|05:00|Il film ha incassato 3 milioni di euro in Italia.'
  ].join('\n')).replace('FATTO|00:09 Originale 10', 'FATTO|00:09|La prima stagione ha vinto due premi.')
  assert.deepEqual(parseYouTubeGuide(mixed, 450).topics[0].facts, [
    { start: 9, claim: 'La prima stagione ha vinto due premi.' },
    { start: 300, claim: 'Il film ha incassato 3 milioni di euro in Italia.' }
  ])
})

test('impersonal anecdotes and calendar references are excluded while public claims keep their text and time', async () => {
  const answer = [
    'CLICKBAIT|assente|Il titolo rispecchia la conversazione.',
    'BREVE|Chiacchiere di vita quotidiana e trasporti.',
    'TEMA|Salute e cane|Racconta i malanni e le passeggiate del cane.|00:00 Salute|05:24 Passeggiata',
    'FATTO|00:30|Ernia del disco citata come causa del dolore al ginocchio durante la diretta.',
    'FATTO|01:59|Riferimento a Natale imminente tra quattro giorni e al ventiquattro dicembre.',
    'FATTO|05:24|Uscita serale descritta tra le venti e le ventidue e trenta.',
    'TEMA|Mobilità|Un bilancio dei trasporti cittadini.|06:00 Passeggeri',
    'FATTO|06:05|Il sindaco dice che i passeggeri sono aumentati del 20% nel 2024.',
    'FATTO|06:10|Il tragitto verso casa è durato due ore.'
  ].join('\n')
  const calls = []
  const read = createReader(async (_, input) => {
    calls.push(input)
    return { F1: 'privato', F2: 'menzione', F3: 'privato', F4: 'dato', F5: 'altro', F6: 'evento' }
  }, assert.fail, assert.fail, assert.fail)
  const guide = await read({ ...account, askGuide: async () => answer }, id, summary)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].capitoli.map(c => c.frasi.length), [3, 2])
  assert.equal(calls[0].capitoli[0].contesto, 'Racconta i malanni e le passeggiate del cane.')
  assert.deepEqual(guide.topics[0].facts, [])
  assert.equal(guide.topics[0].moments.length, 2)
  assert.deepEqual(guide.topics[1].facts.map(f => [f.start, f.claim]),
    [[365, 'Il sindaco dice che i passeggeri sono aumentati del 20% nel 2024.']])
})

test('unavailable or malformed selection keeps the native guide but never publishes unclassified statements', async () => {
  for (const generate of [async () => { throw new Error('timeout') }, async () => null,
    async () => ({ F1: true, F2: { claim: 'Aggiunta' }, F3: 'dato' })]) {
    const read = createReader(generate, assert.fail, assert.fail, assert.fail)
    const result = await read(account, id, summary)
    assert.equal(result.topics[0].title, 'Le cifre')
    assert.deepEqual(result.topics[0].facts, [])
  }
})

test('summary logs distinguish native guides, fact selection, concurrent reads and cache hits', async () => {
  const reports = []
  const read = createReader(async () => ({ F1: 'dato', F2: 'privato' }), assert.fail, assert.fail, assert.fail,
    undefined, event => reports.push(event))
  const user = { ...account, version: 'private-account' }
  const open = () => read(user, id, summary)
  await read(user, id, { ...summary, automatic: true })
  const [first, second] = await Promise.all([open(), open()])
  assert.equal(first, second)
  assert.equal(await open(), first)
  assert.deepEqual(reports.map(r => r.cache), ['miss', 'joined', 'hit'])
  const { video: key } = reports[0]
  assert.match(key, /^[0-9a-f]{12}$/)
  for (const { cache, ...report } of reports) {
    assert.deepEqual(report, {
      video: key, youtube: 'accepted', source: 'youtube', chapters: 2, candidates: 2, facts: 1,
      selector: 'custom', selection: 'ok', outcome: 'ok'
    })
  }
  assert.equal(first.summarySource, 'YouTube')
  assert.doesNotMatch(JSON.stringify(first), /youtube|selector|diagnostics|cache|private-account/)
})

test('fallback logs keep the first YouTube failure on replay and omit private text and raw errors', async () => {
  for (const [overrides, reason] of [
    [{ summaryMetadata: async () => undefined }, { youtube: 'metadata_unavailable' }],
    [{ summaryMetadata: async () => { throw new AppError(503, 'private') } }, { youtube: 'metadata_error', httpStatus: 503 }],
    [{ askGuide: async () => { throw new DOMException('private', 'TimeoutError') } }, { youtube: 'ask_timeout' }],
    [{ askGuide: async () => { throw new Error('private') } }, { youtube: 'ask_error' }],
    [{ askGuide: async (target, purpose, unavailable) => unavailable('panel_missing') }, { youtube: 'panel_missing' }],
    [{ askGuide: async () => '' }, { youtube: 'empty_response' }],
    [{ askGuide: async () => text.replace('5:00', '1:10') }, { youtube: 'rejected', reason: 'duplicate_timestamp' }],
    [{ askGuide: async () => text.replace('5:00', '1:45') }, { youtube: 'rejected', reason: 'partial_coverage' }],
    [{ askGuide: async () => text.replace('Originale 10', 'https://private') }, { youtube: 'rejected', reason: 'fact_link' }],
    [{ askGuide: async () => text.split('\n').filter(row => !row.startsWith('FATTO')).join('\n') },
      { youtube: 'rejected', reason: 'missing_facts' }]
  ]) {
    const reports = []
    const user = { ...account, transcript: async () => video, ...overrides }
    const read = createReader(assert.fail, assert.fail, async () => ({
      clickbait: { level: 'basso', reason: 'private' }, overview: 'private',
      topics: [{ title: 'private', summary: 'private', moments: [{ start: 10, label: 'private' }] }]
    }), assert.fail, undefined, report => reports.push(report))
    const result = await read(user, id, summary)
    assert.equal(await read(user, id, summary), result)
    assert.deepEqual(reports.map(r => r.cache), ['miss', 'hit'])
    for (const { video: key, cache, ...report } of reports) {
      assert.deepEqual(report, {
        ...reason, source: 'captions', model: 'custom', chapters: 1, candidates: 0, selection: 'skipped', facts: 0, outcome: 'ok'
      })
    }
    assert.doesNotMatch(JSON.stringify(reports), /private|Originale|video000001/)
  }
})

test('authentication errors stop the summary and selection errors keep a native guide', async () => {
  const reports = []
  const read = createReader(async () => { throw new Error('private') }, assert.fail, assert.fail, assert.fail,
    undefined, report => reports.push(report))
  await assert.rejects(read({ ...account, askGuide: async () => { throw new AppError(401, 'private') } },
    id, summary), { status: 401 })
  const result = await read(account, id, summary)
  assert.equal(result.topics.length, 2)
  assert.deepEqual(reports.map(r => [r.cache, r.youtube, r.httpStatus, r.source, r.selection, r.outcome]), [
    ['miss', 'ask_error', 401, undefined, undefined, 'error'],
    ['miss', 'accepted', undefined, 'youtube', 'error', 'ok']
  ])
  assert.doesNotMatch(JSON.stringify(reports), /private/)
})
