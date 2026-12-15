import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { after, test } from 'node:test'

const dir = await mkdtemp(join(tmpdir(), 'openyt-test-'))
process.env.OPEN_YT_DATA_DIR = dir
const { approvePair } = await import('../src/state.js')
const { parseYouTubeCookies } = await import('../src/account.js')
const { videoId } = await import('../src/media.js')
const { app } = await import('../src/server.js')
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
after(async () => {
  await new Promise(resolve => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

test('links resolve only to YouTube video identifiers', () => {
  assert.equal(videoId('https://youtu.be/dQw4w9WgXcQ?t=30'), 'dQw4w9WgXcQ')
  assert.equal(videoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(videoId('https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ'), null)
  assert.equal(videoId('file:///etc/passwd'), null)
})

test('an imported session only includes YouTube cookies', () => {
  const parsed = parseYouTubeCookies('# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\tsample_session\n.evil.example\tTRUE\t/\tTRUE\t0\tsecret\tdifferent_site\n')
  assert.equal(parsed.header, 'SAPISID=sample_session')
  assert.ok(!parsed.jar.includes('different_site'))
  assert.throws(() => parseYouTubeCookies('.google.com\tTRUE\t/\tTRUE\t0\tSAPISID\tnot_youtube'))
})

test('private app approval binds to the request browser and mutating routes check origin', async () => {
  assert.equal((await fetch(origin + '/api/account')).status, 401)
  assert.equal((await fetch(origin + '/api/pair', { method: 'POST', headers: { Origin: 'https://example.net' } })).status, 403)
  const pending = await fetch(origin + '/api/pair', { method: 'POST' })
  assert.equal(pending.status, 201)
  const pairingCookie = pending.headers.get('set-cookie').split(';')[0]
  const { code } = await pending.json()
  approvePair(code)

  const stranger = await fetch(origin + '/api/session')
  assert.deepEqual(await stranger.json(), { authenticated: false, code: null })
  const paired = await fetch(origin + '/api/session', { headers: { Cookie: pairingCookie } })
  assert.deepEqual(await paired.json(), { authenticated: true })
  const sessionCookie = paired.headers.getSetCookie().find(item => item.startsWith('oyt-session=')).split(';')[0]
  const consumed = await fetch(origin + '/api/session', { headers: { Cookie: pairingCookie } })
  assert.deepEqual(await consumed.json(), { authenticated: false, code: null })
  const account = await fetch(origin + '/api/account', { headers: { Cookie: sessionCookie } })
  assert.equal(account.status, 200)
  assert.equal((await account.json()).connected, false)
  const history = await fetch(origin + '/api/library/history', { headers: { Cookie: sessionCookie } })
  assert.equal(history.status, 401)
  const malformed = await fetch(origin + '/api/media/play/' + 'a'.repeat(64) + '/video/example', { headers: { Cookie: sessionCookie } })
  assert.equal(malformed.status, 400)
  const forged = await fetch(origin + '/api/media/metadata/' + 'b'.repeat(64), { headers: { Cookie: sessionCookie } })
  assert.equal(forged.status, 404)
  const warm = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'foreign-stream', mode: 'audio' }) }
  assert.equal((await fetch(origin + '/api/media/prepare', warm)).status, 401)
  assert.equal((await fetch(origin + '/api/media/prepare', { ...warm, headers: { ...warm.headers, Cookie: sessionCookie } })).status, 400)
  await fetch(origin + '/api/session/end', { method: 'POST', headers: { Cookie: sessionCookie } })
  assert.equal((await fetch(origin + '/api/account', { headers: { Cookie: sessionCookie } })).status, 401)
})
