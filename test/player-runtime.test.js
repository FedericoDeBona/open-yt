import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluatePlayerScript } from '../src/player-runtime.js'

test('evaluates a player signature without exposing Node APIs', async () => {
  const output = 'return { sig: typeof process, n: "result" }'
  assert.deepEqual(await evaluatePlayerScript({ output }, { sig: 'input', n: 'input' }), {
    sig: 'undefined', n: 'result'
  })
  await assert.rejects(evaluatePlayerScript({ output: 'while (true) {}' }, { n: 'input' }), { message: 'interrupted' })
})
