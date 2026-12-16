import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { aiFor } from '../src/ai.js'
import { createReader } from '../src/reading.js'
import { verify } from '../src/verification.js'

test('Luna uses an isolated one-shot process with no shell, web search or app secrets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-test-'))
  const bin = join(dir, 'codex')
  t.after(async () => {
    delete process.env.TEST_PRIVATE_SETTING
    await rm(dir, { recursive: true, force: true })
  })
  const { guide: generateGuide } = aiFor('summary', { OPEN_YT_CODEX: bin })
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
    error.code === 'model_error' && !error.message.includes('error-case'))
  await assert.rejects(stat((await probe()).config), { code: 'ENOENT' })
})

test('the server selects each task independently, rejects invalid settings and never silently switches providers', () => {
  const env = {
    OPEN_YT_AI: 'cli:gpt-6-luna', OPEN_YT_CODEX_EFFORT: 'medium',
    OPEN_YT_AI_SUMMARY: 'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b',
    OPEN_YT_AI_VERIFY: 'nvidia:qwen/qwen4-35b-a3b', NVIDIA_API_KEY: 'test-secret'
  }
  assert.equal(aiFor('summary', env).id, env.OPEN_YT_AI_SUMMARY)
  assert.equal(aiFor('verify', env).id, env.OPEN_YT_AI_VERIFY)
  assert.equal(aiFor('chat', env).id, 'cli:gpt-6-luna:medium')
  delete env.NVIDIA_API_KEY
  assert.throws(() => aiFor('summary', env), { code: 'no_model' })
  assert.equal(aiFor('chat', env).id, 'cli:gpt-6-luna:medium')
  for (const selector of ['', 'nvidia:', 'unknown:model', 'cli:--help', 'cli:test --help']) {
    assert.throws(() => aiFor('chat', { OPEN_YT_AI: selector }), { code: 'invalid_model' })
  }
})

test('changing models replaces only the guide and a late failure cannot evict its replacement', async t => {
  const old = { ...process.env }
  t.after(() => {
    for (const name of ['OPEN_YT_AI_SUMMARY', 'NVIDIA_API_KEY']) {
      if (old[name] == null) delete process.env[name]
      else process.env[name] = old[name]
    }
  })
  process.env.OPEN_YT_AI_SUMMARY = 'nvidia:org/first'
  process.env.NVIDIA_API_KEY = 'test-secret'
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    requests.push(body)
    if (body.model === 'org/first') {
      started.resolve()
      return pending.promise
    }
    const guide = {
      clickbait: { level: 'assente', reason: 'Una ragione.' },
      topics: [{ title: 'Un tema', summary: 'Testo.', moments: [{ start: 5, label: 'Inizio' }] }]
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(guide) } }] })
  })
  let transcripts = 0
  const account = { version: 'v', transcript: async () => {
    transcripts++
    return { title: 'Prova', duration: 12, cues: [{ start: 5, text: 'Prima' }, { start: 10, text: 'Ultima' }] }
  } }
  const read = createReader()
  const summary = () => read(account, 'v1', { action: 'summary', model: 'not-allowed', provider: 'cli' })
  const first = summary()
  await started.promise
  process.env.OPEN_YT_AI_SUMMARY = 'nvidia:org/second'
  const second = await summary()
  pending.resolve(new Response(null, { status: 503 }))
  await assert.rejects(first, { code: 'model_busy' })
  assert.equal(await summary(), second)
  assert.equal(transcripts, 1)
  assert.deepEqual(requests.map(r => r.model), ['org/first', 'org/second'])
  const body = requests[1]
  assert.equal(body.response_format.type, 'json_schema')
  assert.equal(body.chat_template_kwargs.enable_thinking, false)
  assert.deepEqual(body.messages[1].content.split('\n').slice(-2).map(line => JSON.parse(line)), [[5, 'Prima'], [10, 'Ultima']])
  assert.equal(second.topics[0].moments[0].end, 12)
})

test('a Build model without JSON schema support receives the guide format on the same endpoint', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body))
    if (requests.length === 1) return new Response(null, { status: 422 })
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
  })
  const ai = aiFor('summary', { OPEN_YT_AI: 'nvidia:org/other', NVIDIA_API_KEY: 'test-secret' })
  assert.deepEqual(await ai.guide({ lines: [[1, 'Un esempio']] }), { ok: true })
  assert.equal(requests.length, 2)
  assert.equal(requests[1].model, 'org/other')
  assert.equal(requests[1].response_format, undefined)
  assert.match(requests[1].messages[0].content, /"moments"/)
})

test('CLI handles chat, plans a server-side lookup and reviews only the retrieved evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-cli-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bin = join(dir, 'codex')
  await writeFile(bin, `#!${process.execPath}
    const input = require('node:fs').readFileSync(0, 'utf8')
    const data = JSON.parse(input.split('\\n')[1])
    if (!process.argv.includes('another-model') || !process.argv.includes('model_reasoning_effort="medium"')) process.exit(1)
    if (data.question) console.log('{"answer":"Prova","starts":[3]}')
    else if (data.claims) console.log(JSON.stringify({ valid: data.claims[0].evidence[0].context === 'Prova recuperata.' ? [0] : [] }))
    else if (data.search_web?.[0]?.text === 'Prova recuperata.') {
      console.log('{"checks":[{"claim":"Prova","start":3,"verdict":"confirmed","reason":"Test","evidence":[{"id":0}]}]}')
    } else console.log('{"query":"Prova","topic":"Test","area":"other"}')
  `, { mode: 0o700 })
  const env = { OPEN_YT_CODEX: bin, OPEN_YT_AI: 'cli:another-model', OPEN_YT_CODEX_EFFORT: 'medium' }
  const { generate } = aiFor('verify', env)
  assert.deepEqual(await aiFor('chat', env).generate('Rispondi', { question: 'Cosa?' }), { answer: 'Prova', starts: [3] })
  let calls = 0
  const result = await verify([[3, 'Una prova']], { intervalli: [[3, 10]] }, generate, async args => {
    calls++
    assert.equal(args.query, 'Prova')
    return [{ title: 'Esempio', text: 'Prova recuperata.', url: 'https://example.org/' }]
  })
  assert.equal(calls, 1)
  assert.equal(result[0].verdict, 'confirmed')
  assert.equal(result[0].evidence[0].url, 'https://example.org/')
})
