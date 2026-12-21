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
  'FATTO|Le cifre|Gli ospiti confrontano due stime.|5:00 Seconda stima|00:09 Prima stima',
  'TEMA|Opinioni|Il conduttore chiede un giudizio.|1:10 I pareri'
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
    assert.match(input.userInputText, /CLICKBAIT/)
    assert.doesNotMatch(input.userInputText, /FATTO/)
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
  panel.panelIdentifier = 'other'
  assert.equal(await askYouTube(client, id), undefined)
  assert.deepEqual(calls, ['/next', '/get_panel', '/next'])
})

test('Ask parses flattened rows and long times, rejects missing fields, invalid jumps and opening fragments', () => {
  assert.deepEqual(parseYouTubeGuide(text.replaceAll('\n', ' '), 450), parseYouTubeGuide(text, 450))
  const long = parseYouTubeGuide(text.replace('5:00', '1:05:00'), 4000)
  assert.equal(long.topics[0].moments[1].start, 3900)
  for (const bad of [null, {}, '', 'Riassunto libero', text.replace('assente', 'medio'), text.replace('BREVE', 'SOMMARIO'),
    text.replace('5:00', '7:30'), text.replace('5:00', '1:10'), text.replace('5:00', '5:61'),
    text.replace('5:00', '1:45'), text.replace('Prima stima', ''), text + '\nTEMA|...']) {
    assert.equal(parseYouTubeGuide(bad, 450), undefined)
  }
})

test('manual requests share one native guide per account without captions, model calls or Apify', async () => {
  const read = createReader(assert.fail, assert.fail, assert.fail, assert.fail, { cache: { get: assert.fail }, fallback: assert.fail })
  let asks = 0, captions = 0
  const user = { ...account, askGuide: async target => { asks++; assert.equal(target, id); return text },
    transcript: async () => { captions++; return video } }
  const open = () => read(user, id, summary, assert.fail)
  await read(user, id, { ...summary, automatic: true })
  assert.equal(asks, 0)
  const [a, b] = await Promise.all([open(), open()])
  assert.equal(a, b)
  assert.equal(a, await open())
  assert.equal(asks, 1)
  assert.equal(captions, 0)
  assert.deepEqual(a.topics.map(t => t.canVerify), [true, true])
  assert.deepEqual(a.topics.map(t => t.moments.map(m => [m.start, m.end])), [[[9, 70], [300, 450]], [[70, 300]]])
  assert.doesNotMatch(JSON.stringify(a), /youtube|provider|continuation|FATTO/i)
  await read({ ...user, version: 'b' }, id, summary)
  assert.equal(asks, 2)
})

test('only exact native ranges request captions and the model plans searches from original speech', async () => {
  let calls = 0
  const events = []
  const candidate = { start: 10, claim: 'Originale 10', query: 'tema principale', topic: 'main subject', area: 'other', kind: 'fact' }
  const generate = async (_, data, tokens, options) => {
    assert.ok(options.schema.properties.claims)
    assert.doesNotMatch(JSON.stringify(data), /Il conduttore|Prima stima/)
    if (data.parlato[0][0] === 70) return { claims: [] }
    assert.deepEqual(data.parlato, [[10, 'Originale 10'], [300, 'Originale 300']])
    return { claims: [candidate, { ...candidate, start: 70 }, { ...candidate, claim: 'Originale 300' }] }
  }
  const read = createReader(generate, async (lines, context, complete) => {
    assert.deepEqual(lines, [[10, 'Originale 10'], [300, 'Originale 300']])
    assert.deepEqual(context.contesto, [[70, 'Originale 70'], [150, 'Originale 150']])
    assert.equal(complete, generate)
    assert.deepEqual(context.candidates, [{ start: 10, claim: 'Originale 10',
      search: { query: 'tema principale', topic: 'main subject', area: 'other' } }])
    return [{ start: 300 }, { start: 10 }]
  }, assert.fail, assert.fail, { fallback: async (target, seconds, report, onApify) => {
    calls++
    onApify()
    return video
  } })
  const user = { ...account, transcript: async () => null }
  const check = ranges => read(user, id, { action: 'topic', ranges }, event => events.push(event))
  await read(user, id, summary)
  await assert.rejects(check([[9, 450]]), { code: 'guide_expired' })
  assert.equal(calls, 0)
  assert.deepEqual(await check([[70, 300]]), { checks: [] })
  assert.equal(calls, 1)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await check([[9, 70], [300, 450]]), { checks: [{ start: 10 }, { start: 300 }] })
  }
  assert.equal(calls, 1)
  const preview = { type: 'claims', claims: [{ start: 10, claim: 'Originale 10' }] }
  assert.deepEqual(events, [{ type: 'apify' }, preview, preview])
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

test('all-TEMA guides allow per-fact searches on demand, even in a discussion of opinions', async () => {
  const calls = []
  const user = { ...account, askGuide: async () => text.replace('FATTO', 'TEMA'), transcript: async () => video }
  const generate = async (_, data) => {
    calls.push('extract')
    assert.deepEqual(data.parlato, [[70, 'Originale 70'], [150, 'Originale 150']])
    return { claims: data.parlato.map(([start, claim]) => ({
      start, claim, kind: 'fact', area: 'other', query: 'tema ' + start, topic: 'topic ' + start
    })) }
  }
  const lookup = async ({ query }) => { calls.push(query); return [] }
  const read = createReader(generate, (lines, context, complete) => verify(lines, context, complete, lookup))
  const guide = await read(user, id, summary)
  assert.deepEqual(guide.topics.map(t => t.canVerify), [true, true])
  assert.deepEqual(calls, [])
  const result = await read(user, id, { action: 'topic', ranges: [[70, 300]] })
  assert.deepEqual(calls, ['extract', 'tema 70', 'tema 150'])
  assert.deepEqual(result.checks.map(c => c.verdict), ['unknown', 'unknown'])
})
