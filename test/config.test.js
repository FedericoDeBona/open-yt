import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

test('local settings work from a checkout with spaces without exporting file secrets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'open yt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'src'))
  const module = join(dir, 'src/config.mjs')
  await copyFile(new URL('../src/config.js', import.meta.url), module)
  const original = process.env
  process.env = {}
  t.after(() => { process.env = original })

  const url = pathToFileURL(module)
  const defaults = await import(url)
  assert.equal(defaults.origin, 'http://127.0.0.1:8186')
  assert.equal(defaults.dataDir, join(dir, '.data/'))
  assert.equal(defaults.extractor, join(dir, '.runtime/yt-dlp'))

  const file = join(dir, '.env')
  await writeFile(file, [
    'PORT=9191', 'OPEN_YT_OWNER_EMAIL=Owner@example.com', 'OPEN_YT_DATA_DIR=/tmp/example',
    'OPEN_YT_YTDLP=/opt/bin/yt-dlp', 'NVIDIA_API_KEY=example'
  ].join('\n'))
  process.env.OPEN_YT_DATA_DIR = dir
  const local = await import(url + '?local')
  assert.equal(local.port, 9191)
  assert.equal(local.origin, 'http://127.0.0.1:9191')
  assert.equal(local.ownerEmail, 'owner@example.com')
  assert.equal(local.dataDir, dir)
  assert.equal(local.extractor, '/opt/bin/yt-dlp')
  assert.equal(local.settings().NVIDIA_API_KEY, 'example')
  assert.equal(process.env.NVIDIA_API_KEY, undefined)

  await writeFile(file, 'OPEN_YT_AI=cli:example\nOPEN_YT_ORIGIN=https://video.example.com')
  assert.equal(local.settings().OPEN_YT_AI, 'cli:example')
  assert.equal(local.origin, 'http://127.0.0.1:9191')
  assert.equal((await import(url + '?restart')).origin, 'https://video.example.com')
})
