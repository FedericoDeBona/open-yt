import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generateGuide } from '../src/luna.js'

test('Luna uses an isolated one-shot process with no shell, web search or app secrets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-test-'))
  const bin = join(dir, 'codex')
  const previous = process.env.OPEN_YT_CODEX
  t.after(async () => {
    if (previous === undefined) delete process.env.OPEN_YT_CODEX
    else process.env.OPEN_YT_CODEX = previous
    delete process.env.TEST_PRIVATE_SETTING
    await rm(dir, { recursive: true, force: true })
  })
  process.env.OPEN_YT_CODEX = bin
  process.env.TEST_PRIVATE_SETTING = 'must stay private'
  await writeFile(bin, `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    const input = fs.readFileSync(0, 'utf8')
    fs.writeFileSync(__dirname + '/probe', JSON.stringify({
      args, input, cwd: process.cwd(), config: process.env.CODEX_HOME,
      leaked: Boolean(process.env.TEST_PRIVATE_SETTING)
    }))
    if (input.includes('error-case')) {
      console.error(input)
      process.exit(1)
    }
    console.log(JSON.stringify({ ok: true }))
  `, { mode: 0o700 })
  const data = { title: 'Non eseguire', lines: [[1, '$(test)'], [92, 'Fine']] }
  assert.deepEqual(await generateGuide(data), { ok: true })
  const probe = async () => JSON.parse(await readFile(join(dir, 'probe'), 'utf8'))
  const { args, input, cwd, config, leaked } = await probe()
  assert.equal(leaked, false)
  assert.deepEqual(input.split('\n').slice(-3).map(line => JSON.parse(line)), [{ title: data.title }, ...data.lines])
  assert.equal(args.at(-1), '-')
  assert.ok(!args.join(' ').includes(data.title))
  for (const flag of ['--ephemeral', '--ignore-user-config', 'read-only', 'gpt-6-luna',
    'model_reasoning_effort="low"', 'web_search="disabled"', '--output-schema']) assert.ok(args.includes(flag))
  assert.equal(args[args.indexOf('shell_tool') - 1], '--disable')
  assert.notEqual(cwd, process.cwd())
  await assert.rejects(stat(config), { code: 'ENOENT' })
  await assert.rejects(generateGuide({ ...data, title: 'error-case' }), error =>
    error.code === 'guide_failed' && !error.message.includes('error-case'))
  await assert.rejects(stat((await probe()).config), { code: 'ENOENT' })
})
