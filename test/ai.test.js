import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAI } from '../src/ai.js'
import { createReader } from '../src/reading.js'
import { verify } from '../src/verification.js'

test('Luna uses an isolated one-shot process with no shell, web search or app secrets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-test-'))
  const bin = join(dir, 'codex')
  t.after(async () => {
    delete process.env.TEST_PRIVATE_SETTING
    await rm(dir, { recursive: true, force: true })
  })
  const { guide: generateGuide } = createAI({ OPEN_YT_AI: 'cli:gpt-6-luna', OPEN_YT_CODEX: bin })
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
  assert.deepEqual(input.split('\nFine dei dati.')[0].split('\n').slice(-3).map(line => JSON.parse(line)), [{ title: data.title }, ...data.lines])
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

test('one AI engine ignores legacy per-task overrides and never switches provider implicitly', () => {
  const env = {
    OPEN_YT_AI_SUMMARY: 'cli:gpt-6-luna', OPEN_YT_AI_CHAT: 'nvidia:org/old', OPEN_YT_AI_VERIFY: 'cli:old'
  }
  assert.throws(() => createAI(env), { code: 'no_model' })
  assert.equal(createAI({ ...env, NVIDIA_API_KEY: 'test-secret' }).id, 'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b')
  assert.equal(createAI({ ...env, OPEN_YT_AI: 'cli:gpt-6-luna', OPEN_YT_CODEX_EFFORT: 'medium' }).id, 'cli:gpt-6-luna:medium')
  assert.equal(createAI({ OPEN_YT_AI: 'cli:gpt-6-luna' }).summarySource, 'Luna')
  assert.equal(createAI({ OPEN_YT_AI: 'cli:another-model' }).summarySource, 'Codex')
  for (const selector of ['', 'nvidia:', 'unknown:model', 'cli:--help', 'cli:test --help']) {
    assert.throws(() => createAI({ OPEN_YT_AI: selector }), { code: 'invalid_model' })
  }
})

test('changing the shared engine refreshes guides and a late failure cannot evict the replacement', async t => {
  const old = { ...process.env }
  t.after(() => {
    for (const name of ['OPEN_YT_AI', 'NVIDIA_API_KEY']) {
      if (old[name] == null) delete process.env[name]
      else process.env[name] = old[name]
    }
  })
  process.env.OPEN_YT_AI = 'nvidia:org/first'
  process.env.NVIDIA_API_KEY = 'test-secret'
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/chat/completions')
    const body = JSON.parse(options.body)
    requests.push(body)
    if (body.model === 'org/first') {
      started.resolve()
      return pending.promise
    }
    if (body.tools) {
      const call = { id: 'tool', type: 'function', function: { name: 'search_web', arguments: '{"query":"test","topic":"test"}' } }
      return Response.json({ choices: [{ message: { tool_calls: [call] } }] })
    }
    if (body.messages.some(row => row.role === 'tool')) {
      return Response.json({ choices: [{ message: { content: '{"checks":[]}' } }] })
    }
    if (body.response_format.json_schema?.schema.properties.answer) {
      return Response.json({ choices: [{ message: { content: '{"mode":"video","answer":"Prima","starts":[5],"query":"","topic":"","area":"other"}' } }] })
    }
    const guide = {
      clickbait: { level: 'assente', reason: 'Una ragione.' },
      overview: 'Un riassunto.',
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
  process.env.OPEN_YT_AI = 'nvidia:org/second'
  const second = await summary()
  assert.equal(second.summarySource, 'NVIDIA')
  assert.doesNotMatch(JSON.stringify(second), /org\/second|test-secret/)
  pending.resolve(new Response(null, { status: 503 }))
  await assert.rejects(first, { code: 'model_busy' })
  assert.equal(await summary(), second)
  const reply = await read(account, 'v1', { action: 'chat', question: 'Quando?', time: 0, history: [] })
  assert.equal(reply.answer, 'Prima')
  assert.deepEqual(await verify([[5, 'Prima']], {}, undefined, async () => []), [])
  assert.equal(transcripts, 1)
  assert.deepEqual(requests.map(r => r.model), ['org/first', 'org/second', 'org/second', 'org/second', 'org/second'])
  const body = requests[1]
  assert.equal(body.response_format.type, 'json_schema')
  assert.deepEqual(body.response_format.json_schema.schema.required, ['clickbait', 'overview', 'topics'])
  const chat = requests[2].response_format.json_schema.schema
  assert.deepEqual(chat.required, ['mode', 'answer', 'starts', 'query', 'topic', 'area'])
  assert.equal(chat.properties.starts.maxItems, 4)
  assert.equal(body.chat_template_kwargs.enable_thinking, false)
  const [, ...rows] = body.messages[1].content.split('\nFine dei dati.')[0].split('\n')
  assert.deepEqual(rows.map(line => JSON.parse(line)), [[5, 'Prima'], [10, 'Ultima']])
  assert.equal(second.topics[0].moments[0].end, 12)
})

test('a Build model without JSON schema support receives the guide format on the same endpoint', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body))
    if (requests.length === 1) return new Response(null, { status: 422 })
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
  })
  const ai = createAI({ OPEN_YT_AI: 'nvidia:org/other', NVIDIA_API_KEY: 'test-secret' })
  assert.deepEqual(await ai.guide({ lines: [[1, 'Un esempio']] }), { ok: true })
  assert.equal(requests.length, 2)
  assert.equal(requests[1].model, 'org/other')
  assert.equal(requests[1].response_format, undefined)
  assert.match(requests[1].messages[0].content, /"overview".*"moments"/)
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
    else if (data.claims) console.log(JSON.stringify({ reviews: data.claims[0].evidence[0].context === 'Prova recuperata.' ? [{ id: 0, presente: true, riscontro: 'Dato esterno', verdict: 'confirmed' }] : [] }))
    else if (data.search_web?.[0]?.text === 'Prova recuperata.') {
      console.log('{"checks":[{"claim":"Prova","start":3,"verdict":"confirmed","reason":"Test","evidence":[{"id":0}]}]}')
    } else console.log('{"query":"Prova","topic":"Test","area":"other"}')
  `, { mode: 0o700 })
  const env = { OPEN_YT_CODEX: bin, OPEN_YT_AI: 'cli:another-model', OPEN_YT_CODEX_EFFORT: 'medium' }
  const { generate } = createAI(env)
  assert.deepEqual(await generate('Rispondi', { question: 'Cosa?' }), { answer: 'Prova', starts: [3] })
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

test('Codex App Server streams only assistant output from its ephemeral thread', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-stream-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bin = join(dir, 'codex')
  await writeFile(bin, `#!${process.execPath}
    const assert = require('node:assert/strict')
    assert.equal(process.argv[2], 'app-server')
    assert.ok(process.argv.includes('--stdio'))
    assert.equal(process.env.NVIDIA_API_KEY, undefined)
    const send = obj => console.log(JSON.stringify(obj))
    const threadId = 'isolated'
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { method, params, id } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: {} })
      if (method === 'thread/start') {
        assert.equal(params.ephemeral, true)
        assert.equal(params.sandbox, 'read-only')
        assert.equal(params.approvalPolicy, 'never')
        assert.equal(params.model, 'test-model')
        send({ id, result: { thread: { id: threadId } } })
      }
      if (method !== 'turn/start') return
      assert.equal(params.threadId, threadId)
      assert.equal(params.effort, 'low')
      assert.ok(params.outputSchema.properties.clickbait)
      assert.ok(params.outputSchema.properties.overview)
      send({ method: 'item/reasoning/textDelta', params: { threadId, delta: 'private' } })
      send({ method: 'item/agentMessage/delta', params: { threadId: 'other', delta: 'other' } })
      for (const delta of ['{"ok":', 'true}']) send({ method: 'item/agentMessage/delta', params: { threadId, itemId: 'a', delta } })
      send({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', text: '{"ok":true}' } } })
      send({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
    })
  `, { mode: 0o700 })
  const updates = []
  const ai = createAI({ OPEN_YT_AI: 'cli:test-model', OPEN_YT_CODEX: bin })
  const result = await ai.guide({ lines: [[1, 'Prova']] }, text => updates.push(text))
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(updates, ['{"ok":', '{"ok":true}'])
})
