import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const dir = await mkdtemp(join(tmpdir(), 'openyt-google-'))
process.env.OPEN_YT_DATA_DIR = dir
process.env.OPEN_YT_ORIGIN = 'https://app.example.org'
process.env.OPEN_YT_OWNER_EMAIL = 'owner@gmail.com'
const { read, write } = await import('../src/state.js')
const { accountFile, currentAccount, renewTokens } = await import('../src/google.js')
const { app } = await import('../src/server.js')
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
after(async () => {
  await new Promise(resolve => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

const web = { client_id: 'test.apps.googleusercontent.com', client_secret: 'private-test-secret' }
const scope = 'https://www.googleapis.com/auth/youtube'
const get = (path, Cookie = '') => request(origin + path, { redirect: 'manual', headers: { Cookie } })
const request = globalThis.fetch
const session = response => response.headers.getSetCookie().find(c => c.startsWith('__Host-oyt-session='))?.split(';')[0]

test('a TV client or old account alone never enables login', async () => {
  write('google-device.json', { id: 'legacy', secret: 'legacy' })
  write('youtube.json', { type: 'google' })
  assert.equal((await get('/auth/google')).headers.get('location'), '/?login=configuration')
  assert.deepEqual(await (await get('/api/session')).json(), { authenticated: false })
  assert.equal(currentAccount(), null)
})

test('verified Google identity, browser binding, consent, subject pinning and refresh', async t => {
  write('google-web.json', { web })
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const other = await generateKeyPair('RS256')
  const jwk = { ...await exportJWK(publicKey), kid: 'test', alg: 'RS256' }
  let params, claims, signingKey, grant, returnedScope, tokenCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] })
    assert.equal(String(url), 'https://oauth2.googleapis.com/token')
    assert.equal(body.get('client_secret'), web.client_secret)
    assert.equal(body.get('client_id'), web.client_id)
    if (body.get('grant_type') === 'refresh_token') {
      assert.equal(body.get('refresh_token'), 'saved')
      return Response.json({ access_token: 'renewed', expires_in: 3600 })
    }
    tokenCalls++
    assert.equal(body.get('grant_type'), 'authorization_code')
    assert.equal(body.get('redirect_uri'), params.get('redirect_uri'))
    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), params.get('code_challenge'))
    const id_token = await new SignJWT({
      iss: 'https://accounts.google.com', aud: web.client_id, sub: '123',
      email: 'owner@gmail.com', email_verified: true, nonce: params.get('nonce'), ...claims
    }).setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuedAt().setExpirationTime('5m').sign(signingKey)
    return Response.json({ id_token, access_token: 'token', refresh_token: grant, scope: returnedScope, expires_in: 3600 })
  })

  async function begin(overrides = {}, { key = privateKey, refresh = 'saved', permissions = scope } = {}) {
    claims = overrides
    signingKey = key
    grant = refresh
    returnedScope = permissions
    const response = await get('/auth/google')
    assert.equal(response.status, 303)
    const url = new URL(response.headers.get('location'))
    assert.equal(url.origin, 'https://accounts.google.com')
    assert.ok(!url.href.includes('owner') && !url.href.includes(web.client_secret))
    params = url.searchParams
    assert.equal(params.get('redirect_uri'), 'https://app.example.org/auth/google/callback')
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.equal(params.get('access_type'), 'offline')
    assert.equal(params.get('scope'), 'openid email ' + scope)
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie, /^__Host-oyt-login=.*HttpOnly; Secure; SameSite=Lax/)
    const path = '/auth/google/callback?code=test&state=' + params.get('state')
    return { path, cookie: cookie.split(';')[0] }
  }

  const first = await begin()
  assert.equal((await get(first.path)).headers.get('location'), '/?login=expired')
  assert.equal((await get(first.path + 'x', first.cookie)).headers.get('location'), '/?login=expired')
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 601_000)
  assert.equal((await get(first.path, first.cookie)).headers.get('location'), '/?login=expired')
  clock.mock.restore()
  assert.equal(tokenCalls, 0)
  for (const [invalid, options, reason] of [
    [{ email: 'someone@gmail.com' }, {}, 'denied'],
    [{ email_verified: false }, {}, 'denied'],
    [{ nonce: 'another' }, {}, 'denied'],
    [{ aud: 'wrong' }, {}, 'failed'],
    [{ iss: 'https://other.example.org' }, {}, 'failed'],
    [{}, { key: other.privateKey }, 'failed'],
    [{}, { permissions: 'openid email' }, 'consent']
  ]) {
    const { path, cookie } = await begin(invalid, options)
    const response = await get(path, cookie)
    assert.equal(response.headers.get('location'), '/?login=' + reason)
    assert.equal(session(response), undefined)
    assert.equal(read('owner.json'), null)
    assert.equal(currentAccount(), null)
  }

  const { path, cookie } = await begin()
  const response = await get(path, cookie)
  assert.equal(response.headers.get('location'), '/')
  assert.match(response.headers.get('set-cookie'), /__Host-oyt-session=.*HttpOnly; Secure; SameSite=Strict/)
  assert.equal((await get(path, cookie)).headers.get('location'), '/?login=expired')
  assert.equal(read('owner.json').sub, '123')
  const connected = await (await get('/api/session?account=1', session(response))).json()
  assert.deepEqual(connected, { authenticated: true, account: { connected: true, name: 'owner@gmail.com', progressKey: currentAccount().progressKey } })
  const old = 'a'.repeat(64)
  write('session-' + createHash('sha256').update(old).digest('hex') + '.json', { expires: now + 900_000 })
  assert.equal((await get('/api/account', '__Host-oyt-session=' + old)).status, 401)

  const before = read(accountFile)
  const wrong = await begin({ sub: 'other' })
  assert.equal((await get(wrong.path, wrong.cookie)).headers.get('location'), '/?login=denied')
  assert.deepEqual(currentAccount(), before)
  const repeat = await begin({}, { refresh: null })
  assert.equal(params.get('prompt'), 'select_account')
  assert.equal((await get(repeat.path, repeat.cookie)).headers.get('location'), '/')
  assert.equal(currentAccount().progressKey, before.progressKey)
  assert.equal(currentAccount().tokens.refresh_token, 'saved')
  assert.equal((await renewTokens(currentAccount())).access_token, 'renewed')
})
