import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from './state.js'

const execute = promisify(execFile)

export async function runCodex({ bin, model, effort }, prompt, schema) {
  const home = homedir()
  const auth = join(process.env.CODEX_HOME || join(home, '.codex'), 'auth.json')
  // Keep the CLI's transient state separate from both the app and the user's Codex sessions.
  const dir = await mkdtemp(join(tmpdir(), 'open-yt-ai-'))
  try {
    const cwd = join(dir, 'empty')
    await mkdir(cwd)
    await symlink(auth, join(dir, 'auth.json'))
    const schemaPath = join(dir, 'output-schema.json')
    if (schema) await writeFile(schemaPath, JSON.stringify(schema))
    const run = execute(bin || join(home, '.local/bin/codex'), [
      'exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only',
      '--model', model, '-c', 'model_reasoning_effort=' + JSON.stringify(effort), '-c', 'approval_policy="never"',
      '-c', 'web_search="disabled"', '--disable', 'shell_tool', '--disable', 'unified_exec',
      '--disable', 'shell_snapshot', '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks',
      '--disable', 'multi_agent', ...(schema ? ['--output-schema', schemaPath] : []), '-'
    ], {
      cwd, env: { HOME: dir, CODEX_HOME: dir, PATH: '/usr/local/bin:/usr/bin:/bin' },
      timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024
    })
    // An early CLI exit can close the pipe before a long transcript finishes writing.
    run.child.stdin.on('error', () => run.child.kill())
    run.child.stdin.end(prompt)
    const { stdout } = await run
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
