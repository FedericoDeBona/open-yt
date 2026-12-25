import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBriefing } from '../src/briefing.js'
import { checkDisclosures, consistencyTask } from '../src/briefing-consistency.js'
import { nextDraft } from '../src/briefing-analysis.js'

const check = { verdict: 'partial', claim: 'Il ponte apre al traffico.', reason: 'L’apertura è prevista dopo il collaudo.',
  evidence: [{ quote: 'Il ponte sarà aperto solo dopo il collaudo.' }] }
const notes = new Map([['v.0.0', { check }]])
const article = () => ({ eventId: 'v.0.0', keys: ['v.0.0'], cachedAt: 123, published: 120, title: 'Il ponte apre',
  summary: 'Il ponte apre al traffico. I lavori sono conclusi.', background: ['I lavori sono conclusi.'],
  insights: [{ title: 'Come cambia il traffico?', text: 'Il ponte apre al traffico.' }] })

test('pass limitations to the editor on first publication', async () => {
  const record = { id: 'v', published: 123, parts: [{ title: 'Ponte', summary: check.claim, start: 10, check }] }
  await nextDraft([record], [], async (_, { passages }) => {
    assert.equal(passages[0].verifica.riscontro, check.reason)
    assert.match(passages[0].verifica.indicazione, /Limita/)
    assert.equal(passages[0].verifica.esito, undefined)
    return { groups: [{ ids: [0], title: 'Il ponte attende il collaudo', summary: check.reason, section: 'Italia' }] }
  })
})

test('only reviewed sentences change, including in questions, without renewing the story or rewriting source notes', async () => {
  const item = article()
  const run = consistencyTask(item, notes)
  const apply = await run(async (_, data) => {
    if (data.modifiche) {
      assert.equal(data.modifiche.length, 3)
      return { esiti: [{ id: 0, valida: false }, { id: 1, valida: true }, { id: 2, valida: true }] }
    }
    assert.equal(data.verifiche[0].riscontro, check.reason)
    return { modifiche: [{ id: 0, testo: 'Un cambio di titolo fuori tema' },
      { id: 1, testo: check.reason }, { id: 4, testo: check.reason }] }
  })
  assert.deepEqual(item, article())
  apply()
  assert.equal(item.summary, check.reason + ' I lavori sono conclusi.')
  assert.equal(item.insights[0].text, check.reason)
  assert.equal(item.title, article().title)
  assert.equal(item.cachedAt, 123)
  assert.equal(item.eventId, 'v.0.0')
  assert.equal(item.published, 120)
  assert.equal(check.claim, 'Il ponte apre al traffico.')
  assert.equal(consistencyTask(item, notes), undefined)
  assert.ok(consistencyTask({ ...item, title: 'Nuovo titolo' }, notes))
  assert.equal(consistencyTask(article(), new Map()), undefined)
})

test('unverified edits cannot add figures, URLs or make changes to unrelated IDs', async () => {
  for (const edit of [{ id: 1, testo: 'Apre fra 75 giorni' }, { id: 0, testo: 'https://example.org' },
    { id: 10, testo: 'Altro' }, { id: 1, testo: 'Testo respinto' }]) {
    const item = article()
    await assert.rejects(consistencyTask(item, notes)(async () => ({ modifiche: [edit], esiti: [] })))
    assert.deepEqual(item, article())
  }
})

test('one new refutation keeps the rest of the digest published, even during checkpoints', async () => {
  const now = Date.now()
  const parts = [0, 1, 2].map(start => ({ start, title: 'Evento ' + start, summary: 'Testo ' + start + '.' }))
  const video = { id: 'v', channelId: 'c', published: now, title: 'Rassegna', parts, rateLimited: true, retry: now, pending: true }
  const groups = parts.map(({ start, title, summary }) => ({
    eventId: 'event-' + start, keys: ['v.' + start + '.0'], title, summary, section: 'Italia',
    published: now, cachedAt: now - 100, tags: []
  }))
  const state = { revision: 1, edited: true, videos: [video], groups,
    channels: [{ id: 'c', name: 'Channel', initialScanDone: true, attempt: now }] }
  const feed = createBriefing({
    now: () => now, load: () => state, persist: () => {}, account: () => ({}), confirm: async () => true,
    uploads: assert.fail, group: assert.fail,
    analyze: async (_, v, { saveChecks }) => {
      const updated = structuredClone(v.parts)
      updated[1].check = { ...check, verdict: 'false' }
      saveChecks(updated)
      const current = feed.view().stories
      assert.equal(current.length, 3)
      assert.equal(current.find(g => g.eventId === 'event-1').parts[0].check.verdict, 'false')
      return { parts: updated, pending: false }
    },
    consistency: (article, notes) => {
      const run = consistencyTask(article, notes)
      if (!run) return
      assert.equal(article.eventId, 'event-1')
      return () => run(async (_, data) => data.modifiche ? { esiti: [{ id: 0, valida: true }] } :
        { modifiche: [{ id: 1, testo: 'Il ponte resta chiuso.' }] })
    }
  })
  await feed.refresh()
  assert.equal(state.videos[0].error, undefined)
  assert.equal(feed.view().stories.length, 3)
  assert.deepEqual(state.groups.map(g => g.summary), ['Testo 0.', 'Il ponte resta chiuso.', 'Testo 2.'])
  assert.deepEqual(state.groups.map(g => g.cachedAt), Array(3).fill(now - 100))
})

test('review internal verdict annotations separately from uncertainty about a fact and preserve figures', async () => {
  const groups = [
    { summary: 'Il ponte riapre. Il sistema ha confermato la tesi.' },
    { summary: 'Si attende il collaudo. Il gestore non ha confermato la data.' },
    { summary: 'Il progetto prevede 3 corsie.' },
    { summary: 'Il ponte riapre domani. La verifica risulta conclusa, il gestore ha previsto 3 corsie.' }
  ]
  const generate = async (_, data) => {
    if (data.testi) return { interventi: [
      { id: '0.1', testo: '' }, { id: '1.1', testo: '' }, { id: '2.0', testo: 'Un numero di corsie non noto.' },
      { id: '3.1', testo: 'Il gestore ha previsto 3 corsie.' }
    ] }
    if (data.frasi) return { estratti: [{ id: 0, testo: 'Numero non presente.' }] }
    assert.equal(data.proposte.length, 3)
    return { esiti: [{ id: 0, approva: true }, { id: 1, approva: false }, { id: 2, approva: true }] }
  }
  for await (const apply of checkDisclosures(groups, generate)) apply()
  assert.equal(groups[0].summary, 'Il ponte riapre.')
  assert.equal(groups[1].summary, 'Si attende il collaudo. Il gestore non ha confermato la data.')
  assert.equal(groups[2].summary, 'Il progetto prevede 3 corsie.')
  assert.equal(groups[3].summary, 'Il ponte riapre domani. Il gestore ha previsto 3 corsie.')
  for await (const apply of checkDisclosures(groups, assert.fail)) apply()
})

test('a mixed editorial note can only yield a literal, reviewed passage with every original figure', async () => {
  for (const [part, approved] of [['il ponte avrà 3 corsie', true], ['il ponte avrà 2 corsie', true],
    ['il ponte avrà 3 corsie', false], ['il nuovo ponte avrà 3 corsie', true]]) {
    const original = 'La verifica è incerta, ma il ponte avrà 3 corsie.'
    const item = { summary: original }
    for await (const apply of checkDisclosures([item], async (_, data) => {
      if (data.testi) return { interventi: [{ id: '0.0', testo: '' }] }
      if (data.frasi) return { estratti: [{ id: 0, testo: part }] }
      return { esiti: [{ id: 0, approva: approved }] }
    })) apply()
    assert.equal(item.summary, approved && part === 'il ponte avrà 3 corsie' ? 'Il ponte avrà 3 corsie.' : original)
  }
})
