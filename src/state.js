import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const dataDir = process.env.OPEN_YT_DATA_DIR || new URL('../.data/', import.meta.url).pathname
mkdirSync(dataDir, { recursive: true, mode: 0o700 })

const sha = (token) => createHash('sha256').update(token).digest('hex')
const validToken = /^[a-f0-9]{64}$/
export const secret = () => randomBytes(32).toString('hex')

export class AppError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function read(name) {
  try {
    return JSON.parse(readFileSync(join(dataDir, name), 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

export function write(name, value) {
  const temp = join(dataDir, '.tmp-' + secret())
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    renameSync(temp, join(dataDir, name))
  } finally {
    removeFile(temp)
  }
}

function removeFile(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export function remove(name) {
  removeFile(join(dataDir, name))
}

function pendingName(token) {
  return 'pair-' + sha(token) + '.json'
}

function pendingPairs() {
  const now = Date.now()
  return readdirSync(dataDir).filter(name => /^pair-[a-f0-9]{64}\.json$/.test(name)).flatMap(name => {
    const row = read(name)
    if (!row) return []
    if (row.expires <= now) {
      remove(name)
      return []
    }
    return [{ name, ...row }]
  })
}

export function requestPair() {
  const active = pendingPairs()
  if (active.length >= 30) throw new AppError(429, 'Ci sono troppe richieste di accesso. Riprova tra qualche minuto.')
  const token = secret()
  let code
  do {
    code = randomBytes(3).toString('hex').toUpperCase()
  } while (active.some(row => row.code === code))
  write(pendingName(token), { code, expires: Date.now() + 10 * 60_000 })
  return { token, code }
}

export function approvePair(code) {
  const row = pendingPairs().find(pair => pair.code === code.toUpperCase())
  if (!row) throw new Error('Richiesta di accesso inesistente o scaduta.')
  write(row.name, { code: row.code, expires: row.expires, approved: true })
}

export function pairStatus(token) {
  if (!validToken.test(token || '')) return null
  const name = pendingName(token)
  const pair = read(name)
  if (!pair || pair.expires <= Date.now()) return null
  if (!pair.approved) return { code: pair.code }
  remove(name)
  const session = secret()
  write('session-' + sha(session) + '.json', { expires: Date.now() + 90 * 86_400_000 })
  return { session }
}

export function getSession(token) {
  if (!validToken.test(token || '')) return null
  const name = 'session-' + sha(token) + '.json'
  const session = read(name)
  if (!session) return null
  if (session.expires > Date.now()) return sha(token)
  remove(name)
  return null
}

export function signOut(sessionId) {
  remove('session-' + sessionId + '.json')
}
