import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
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

export const sessionLifetime = 90 * 86_400_000

export function createSession(sub) {
  if (!sub) throw new Error('Identificativo Google mancante.')
  const token = secret()
  write('session-' + sha(token) + '.json', { sub, expires: Date.now() + sessionLifetime })
  return token
}

export function getSession(token, sub) {
  if (!sub || !validToken.test(token || '')) return null
  const id = sha(token)
  const name = 'session-' + id + '.json'
  const session = read(name)
  if (!session) return null
  if (session.sub === sub && session.expires > Date.now()) return id
  remove(name)
  return null
}

export function signOut(sessionId) {
  remove('session-' + sessionId + '.json')
}
