import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consistencyTask } from '../src/briefing-consistency.js'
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
    assert.deepEqual(passages[0].verifica, { esito: 'partial', tesi: check.claim, riscontro: check.reason })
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
