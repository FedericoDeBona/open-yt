import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { transcriptCache } from '../src/transcript-cache.js'
import { newsTranscriptFallback } from '../src/news-transcripts.js'
import { publicTranscript } from '../src/transcript.js'
import { createReader } from '../src/reading.js'

const id = 'public_ID-1'
const cues = Array.from({ length: 600 }, (_, start) => ({ start, end: start + 1, text: 'Notizie dal laboratorio ' + start }))
const record = { cues, duration: 600, provider: 'Apify', title: 'Private metadata', url: 'signed-url' }

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'openyt-captions-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('complete public transcripts survive restarts, omit metadata and expire seven days after writing', async t => {
  const dir = await directory(t)
  const file = join(dir, id + '.br')
  const cache = transcriptCache({ dir })
  await cache.put(id, 600, record)
  const packed = await readFile(file)
  assert.ok(packed.length < JSON.stringify(cues).length / 2)
  assert.doesNotMatch(brotliDecompressSync(packed).toString(), /Private metadata|signed-url/)
  const info = await stat(file)
  assert.equal(info.mode & 0o777, 0o600)
  let time = info.mtimeMs + 7 * 86400000 - 1
  const reopened = transcriptCache({ dir, now: () => time })
  assert.deepEqual((await reopened.get(id, 601)).cues, cues)
  time += 2
  await reopened.prune()
  assert.equal(await reopened.get(id, 600), undefined)
  assert.deepEqual(await readdir(dir), [])
})

test('oldest files give way to new captions and disk pressure skips writes', async t => {
  const dir = await directory(t)
  const { bsize } = await statfs(dir)
  const cache = transcriptCache({ dir, limit: 2 * bsize })
  const keys = [id, 'public_ID-2', 'public_ID-3']
  await Promise.all(keys.map(key => cache.put(key, 600, { cues: cues.slice(0, 1) })))
  assert.deepEqual((await readdir(dir)).sort(), keys.slice(1).map(key => key + '.br'))
  assert.equal(await cache.get(id, 600), undefined)
  const full = transcriptCache({ dir, reserve: Number.MAX_SAFE_INTEGER })
  await full.put(id, 600, record)
  assert.equal(await full.get(id, 600), undefined)
  assert.ok(await full.get(keys[2], 600))
})

test('invalid IDs, short fragments, edited videos and damaged files are never served', async t => {
  const dir = await directory(t)
  const cache = transcriptCache({ dir })
  await cache.put('../file', 600, record)
  await cache.put(id, 600, { ...record, captionsUntil: 80 })
  assert.deepEqual(await readdir(dir), [])
  await cache.put(id, 600, record)
  assert.equal(await cache.get(id, 900), undefined)
  await cache.put(id, 600, record)
  await writeFile(join(dir, id + '.br'), 'corrupt')
  assert.equal(await cache.get(id, 600), undefined)
  assert.deepEqual(await readdir(dir), [])
})

test('News and manual summaries reuse each other’s public captions before YouTube or any fallback', async t => {
  const dir = await directory(t)
  const cache = transcriptCache({ dir })
  let native = 0, external = 0
  const account = {
    version: 'a',
    summaryMetadata: async () => ({ duration: 600, title: 'Il laboratorio' }),
    transcript: async key => {
      native++
      if (key === id) throw Error('limited')
      return { duration: 600, cues }
    }
  }
  const fallback = async () => { external++; return record }
  await publicTranscript(account, id, 600, { news: true, cache, fallback })
  const read = createReader(assert.fail, assert.fail, async data => {
    assert.equal(data.lines.length, 600)
    assert.equal(data.title, 'Il laboratorio')
    return { clickbait: { level: 'basso', reason: 'Una ragione.' }, overview: 'Notizie.',
      topics: [{ title: 'Tema', summary: 'Testo.', moments: [{ start: 0, label: 'Inizio' }], claims: [] }] }
  }, assert.fail, { cache, fallback })
  await read(account, id, { action: 'summary' })
  await read(account, 'public_ID-2', { action: 'summary' })
  const second = await publicTranscript(account, 'public_ID-2', 600, { news: true, cache, fallback })
  assert.deepEqual(second.cues, cues)
  assert.equal(native, 2)
  assert.equal(external, 1)
})

test('A missing outro preserves the cutoff across restarts without a second paid request or incomplete News', async t => {
  const dir = await directory(t)
  const account = { transcript: async () => { throw Object.assign(Error(), { code: 'caption_limit' }) } }
  const segments = [{ start: 0, duration: 5, text: 'Intro' }, { start: 976.56, duration: 6.939, text: 'Finale' }]
  const fallback = newsTranscriptFallback({ apifyToken: 'test', request: async url => {
    if (url.endsWith('users/me')) return Response.json({ data: { plan: { id: 'FREE', monthlyBasePriceUsd: 0 } } })
    if (!url.includes('/acts/')) return new Response(null, { status: 404 })
    return Response.json([{ status: 'ok', videoId: id, segments, segmentCount: segments.length }])
  } })
  let paid = 0
  const result = await publicTranscript(account, id, 1061, {
    cache: transcriptCache({ dir }), fallback, onApify: () => paid++
  })
  assert.equal(paid, 1)
  assert.equal(result.captionsUntil, 984)
  const options = { cache: transcriptCache({ dir }), fallback: assert.fail }
  assert.deepEqual(await publicTranscript(account, id, 1061, options), result)
  assert.equal(await publicTranscript(account, id, 1061, { ...options, news: true }), null)
  const full = { duration: 1061, cues: [...result.cues, { start: 1059, end: 1061, text: 'Fine' }] }
  await publicTranscript({ transcript: async () => full }, id, 1061, options)
  const updated = await publicTranscript({ transcript: assert.fail }, id, 1061, { ...options, news: true })
  assert.equal(updated.captionsUntil, undefined)
  assert.deepEqual(updated.cues, full.cues)
})

test('Manual summaries prefer complete free captions and avoid paying for a short gap', async () => {
  const account = { transcript: async () => null }
  for (const complete of [true, false]) {
    let apify = 0
    const fallback = newsTranscriptFallback({ apifyToken: 'test', request: async url => {
      if (url.includes('apify.com')) apify++
      if (url.includes('freetranscriptapi.com') || (complete && url.includes('transcribeyoutube.com'))) {
        const end = url.includes('freetranscriptapi.com') ? 930 : 1000
        return Response.json({ transcript: [{ start: 0, duration: 5, text: 'Intro' }, { start: end - 4, duration: 4, text: 'Fine' }] })
      }
      return new Response(null, { status: 404 })
    } })
    const record = await publicTranscript(account, id, 1000, { fallback })
    assert.equal(record.captionsUntil, complete ? undefined : 930)
    assert.equal(apify, 0)
  }
})

test('An exhausted fallback chain does not blame a paused YouTube endpoint', async () => {
  const account = { transcript: async () => { throw Object.assign(Error('YouTube'), { code: 'caption_limit' }) } }
  await assert.rejects(publicTranscript(account, id, 600, { fallback: async () => null }), error => {
    assert.equal(error.code, 'transcript_unavailable')
    assert.doesNotMatch(error.message, /YouTube/)
    return true
  })
})
