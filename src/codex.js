import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { AppError } from './state.js'

const execute = promisify(execFile)

const restrictions = [
  '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'shell_snapshot',
  '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks', '--disable', 'multi_agent'
]

// codex exec only exposes the completed message. App Server also emits
// structured answer deltas over a private stdio pipe.
async function streamCodex(bin, options, model, effort, prompt, schema, onText) {
  const child = spawn(bin, ['app-server', '--stdio', ...restrictions], { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const stopped = new Promise(resolve => {
    child.once('error', error => { lines.close(); resolve(error) })
    child.once('close', () => resolve())
  })
  child.stdin.on('error', () => child.kill())
  const send = (method, params, id) => child.stdin.write(JSON.stringify({ method, params, id }) + '\n')
  let threadId, messageId, text = '', final
  try {
    send('initialize', { clientInfo: { name: 'nannitube', title: 'NanniTube', version: '1' } }, 1)
    for await (const line of lines) {
      const { id, method, params, result, error } = JSON.parse(line)
      if (error || (method && id != null)) throw new Error()
      if (id === 1) {
        send('initialized', {})
        send('thread/start', { model, cwd: options.cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' }, 2)
      } else if (id === 2) {
        threadId = result.thread.id
        send('turn/start', { threadId, model, effort, outputSchema: schema, input: [{ type: 'text', text: prompt }] }, 3)
      } else if (threadId && params?.threadId === threadId) {
        if (method === 'item/agentMessage/delta') {
          if (messageId !== params.itemId) text = ''
          messageId = params.itemId
          text += params.delta
          if (text.length > 200000) throw new Error()
          onText(text)
        } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
          final = params.item.text
        } else if (method === 'turn/completed') {
          if (params.turn.status !== 'completed') throw new Error()
          return final ?? text
        }
      }
    }
    throw (await stopped) ?? new Error()
  } finally {
    lines.close()
    child.kill('SIGKILL')
    await stopped
  }
}

export async function runCodex({ bin, model, effort }, prompt, schema, onText, signal) {
  const home = homedir()
  const auth = join(process.env.CODEX_HOME || join(home, '.codex'), 'auth.json')
  // Keep the CLI's transient state separate from both the app and the user's Codex sessions.
  const dir = await mkdtemp(join(tmpdir(), 'open-yt-ai-'))
  try {
    const cwd = join(dir, 'empty')
    await mkdir(cwd)
    await symlink(auth, join(dir, 'auth.json'))
    const binary = bin || join(home, '.local/bin/codex')
    const options = {
      cwd, env: { HOME: dir, CODEX_HOME: dir, PATH: '/usr/local/bin:/usr/bin:/bin' },
      timeout: 120_000, killSignal: 'SIGKILL', signal
    }
    let stdout
    if (onText) {
      stdout = await streamCodex(binary, options, model, effort, prompt, schema, onText)
    } else {
      const schemaPath = join(dir, 'output-schema.json')
      if (schema) await writeFile(schemaPath, JSON.stringify(schema))
      const run = execute(binary, [
        'exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only',
        '--model', model, '-c', 'model_reasoning_effort=' + JSON.stringify(effort), ...restrictions,
        ...(schema ? ['--output-schema', schemaPath] : []), '-'
      ], { ...options, maxBuffer: 2 * 1024 * 1024 })
      // An early CLI exit can close the pipe before a long transcript finishes writing.
      run.child.stdin.on('error', () => run.child.kill())
      run.child.stdin.end(prompt)
      stdout = (await run).stdout
    }
    const result = JSON.parse(stdout.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error()
    return result
  } catch (error) {
    // CLI diagnostics may contain the transcript. Never forward them to the client or logs.
    if (error.code === 'ENOENT') throw new AppError(503, 'Codex CLI non è configurato sul server.', 'no_model')
    if (error.killed) throw new AppError(504, 'Tempo di attesa per Codex scaduto. Riprova.')
    throw new AppError(502, 'Codex non ha completato la risposta. Riprova tra poco.', 'model_error')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
