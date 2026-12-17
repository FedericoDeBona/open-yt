import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

// Start once per test file. Set the private directory before importing the app.
export async function startServer(origin) {
  const dir = await mkdtemp(join(tmpdir(), 'openyt-test-'))
  process.env.OPEN_YT_DATA_DIR = dir
  process.env.OPEN_YT_ORIGIN = origin
  process.env.OPEN_YT_OWNER_EMAIL = 'owner@example.com'
  const { app } = await import('../../src/server.js')
  const server = app.listen(0, '127.0.0.1')
  after(async () => {
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
