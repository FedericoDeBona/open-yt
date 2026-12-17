import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

// Keep file secrets out of process.env and the environment inherited by yt-dlp.
export function settings() {
  try {
    return { ...parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')), ...process.env }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return process.env
  }
}

// The server reads these once. AI requests read settings again when they start.
const env = settings()
export const port = Number(env.PORT || 8186)
export const origin = env.OPEN_YT_ORIGIN || 'http://127.0.0.1:' + port
export const ownerEmail = env.OPEN_YT_OWNER_EMAIL?.trim().toLowerCase()
export const dataDir = env.OPEN_YT_DATA_DIR || fileURLToPath(new URL('../.data/', import.meta.url))
export const extractor = env.OPEN_YT_YTDLP || fileURLToPath(new URL('../.runtime/yt-dlp', import.meta.url))
