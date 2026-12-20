import { createHash } from 'node:crypto'
import { ownerEmail } from './config.js'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { AppError, read, secret, write } from './state.js'

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const scope = 'https://www.googleapis.com/auth/youtube'
const pending = new Map()
export const loginLifetime = 10 * 60_000
export const accountFile = 'google-account.json'
const denied = () => new AppError(403, 'Accesso non autorizzato.', 'denied')

export function webClient() {
  const web = read('google-web.json')?.web
  if (!ownerEmail || !web?.client_id?.endsWith('.apps.googleusercontent.com') || !web.client_secret) {
    throw new AppError(503, 'Accesso Google non configurato sul server.', 'configuration')
  }
  return { client_id: web.client_id, client_secret: web.client_secret }
}

export function currentAccount() {
  const account = read(accountFile)
  if (!account?.sub || account.email !== ownerEmail || account.sub !== read('owner.json')?.sub ||
      account.clientId !== webClient().client_id) return null
  return account
}

export function beginLogin(redirectUri, renew, comments = false) {
  const { client_id } = webClient()
  const now = Date.now()
  for (const [id, request] of pending) if (request.expires <= now) pending.delete(id)
  if (pending.size >= 128) throw new AppError(429, 'Riprova tra qualche minuto.')
  const browser = secret()
  const state = secret()
  const nonce = secret()
  const verifier = secret()
  pending.set(browser, { state, nonce, verifier, redirectUri, client_id, expires: now + loginLifetime })
  const params = new URLSearchParams({
    client_id, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email ' + scope + (comments ? ' ' + scope + '.force-ssl' : ''),
    access_type: 'offline', prompt: renew || !currentAccount() ? 'select_account consent' : 'select_account',
    state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url')
  })
  return { browser, url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params }
}

async function tokenRequest(params) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ ...webClient(), ...params }),
    signal: AbortSignal.timeout(10_000), redirect: 'error'
  })
  if (!response.ok) throw new AppError(401, 'Accedi di nuovo con Google.', 'youtube_login')
  return response.json()
}

function tokens(result, previous) {
  const refreshToken = result.refresh_token || previous?.refresh_token
  if (!result.access_token || !refreshToken || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
    throw new AppError(401, 'Autorizza di nuovo YouTube.', 'consent')
  }
  return {
    access_token: result.access_token, refresh_token: refreshToken,
    expiry_date: new Date(Date.now() + result.expires_in * 1000).toISOString()
  }
}

export async function renewTokens(account) {
  if (account.clientId !== webClient().client_id) throw denied()
  const result = await tokenRequest({ refresh_token: account.tokens.refresh_token, grant_type: 'refresh_token' })
  return tokens(result, account.tokens)
}

export async function completeLogin(browser, query) {
  const request = pending.get(browser)
  if (!request || request.expires <= Date.now() || request.state !== query.state) {
    throw new AppError(400, 'Richiesta di accesso scaduta.', 'expired')
  }
  pending.delete(browser)
  if (query.error || !query.code || typeof query.code !== 'string') throw denied()
  if (request.client_id !== webClient().client_id) throw denied()
  const result = await tokenRequest({
    code: query.code, code_verifier: request.verifier,
    redirect_uri: request.redirectUri, grant_type: 'authorization_code'
  })
  const { payload } = await jwtVerify(result.id_token, keys, {
    algorithms: ['RS256'], issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: request.client_id, requiredClaims: ['sub', 'iat', 'exp', 'nonce'], maxTokenAge: '10m'
  })
  if (payload.nonce !== request.nonce || typeof payload.sub !== 'string' || !payload.sub ||
      (payload.azp && payload.azp !== request.client_id) || payload.email_verified !== true ||
      typeof payload.email !== 'string' || payload.email.toLowerCase() !== ownerEmail) throw denied()
  if (!result.scope?.split(' ').includes(scope)) throw new AppError(403, 'Autorizza YouTube.', 'consent')

  // Keep the first verified subject pinned across logouts and client rotations.
  const owner = read('owner.json')
  if (owner && owner.sub !== payload.sub) throw denied()
  const previous = currentAccount()
  if (previous && previous.sub !== payload.sub) throw denied()
  const account = {
    email: ownerEmail, sub: payload.sub, clientId: request.client_id,
    tokens: tokens(result, previous?.tokens), version: secret(),
    progressKey: previous?.progressKey || secret().slice(0, 16)
  }
  if (!owner) write('owner.json', { sub: account.sub })
  write(accountFile, account)
  return account
}
