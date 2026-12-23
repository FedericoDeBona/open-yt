import test from 'node:test'
import assert from 'node:assert/strict'
import { discover } from '../src/news-search.js'
import { makeTagRecap, normalizeTags } from '../src/news.js'
import { recentRepositories, redditTopics } from '../src/sources.js'
import { deskItems, rankNews } from '../public/news-model.js'

const now = Date.UTC(2026, 11, 22)
const prompt = 'AI news, nuovi modelli rilasciati, nuove repo SOTA'
const [tag] = normalizeTags([{ prompt }])
const prefs = { interests: prompt, international: true, exclude: '', location: '' }
const video = { id: '0123456789A', title: 'Rassegna della settimana', duration: 300, views: 18000 }

test('A free-form topic preserves detail beyond the first clause and accepts an optional tab name', () => {
  assert.deepEqual(tag, { name: 'AI news', prompt, theme: 'IA', videoFirst: false })
  const detailed = prompt + '\nDai priorità alle fonti ufficiali. ' + 'Altri dettagli. '.repeat(85)
  const [custom] = normalizeTags([{ name: 'Progetti', prompt: detailed }])
  assert.equal(custom.prompt, detailed.trim())
  assert.equal(custom.name, 'Progetti')
  assert.deepEqual(normalizeTags([custom]), [custom])
  assert.equal(normalizeTags([{ prompt: 'Cinema, solo nuove uscite' }])[0].videoFirst, true)
  for (const prompt of ['', '   ', 'www.example.org', 'https://example.org', 'user@domain.org', 'a'.repeat(2001)]) {
    assert.throws(() => normalizeTags([{ prompt }]), { status: 400 })
  }
})

test('Discovery uses chapter names, enforces language and ignores invented versions, URLs and duplicate searches', async () => {
  const calls = [], expansions = [], received = []
  let options, descriptions = 0
  const find = async () => []
  find.expand = async batch => expansions.push(batch)
  const result = await discover({ tag, prefs, rules: [], now,
    index: async input => { options = input; return find },
    planner: { generate: async (_, data) => {
      received.push(data)
      if (data.selected) return { ratings: [{ id: 0, importance: 8 }, { id: 0, importance: 12 }], missing: [{ term: 'Opus 9.0', source: 0 }] }
      if (data.sources) return { events: [{ source: 0, term: 'Claude Opus 5.6' }, { source: 0, term: 'Opus 9.0' },
        { source: 42, term: 'AI news' }] }
      return { italian: ['modelli IA', 'Modelli IA', 'https://example.org'], english: ['AI releases'], repositories: ['LLM'] }
    } },
    search: async (...args) => { calls.push(args); return [video, { ...video, id: 'small', views: 90 }] },
    describe: async () => { descriptions++; return { text: '00:00 Intro\n01:15 Claude Opus 5.6' } }
  })
  assert.deepEqual(options.queries, ['modelli IA', 'AI releases'])
  assert.deepEqual(options.repositories, ['LLM'])
  assert.deepEqual(calls, [['modelli IA', false, true], ['AI releases', true, true], ['Claude Opus 5.6', false, true]])
  assert.deepEqual(expansions, [['Claude Opus 5.6']])
  assert.deepEqual([...result.hits.values()], [video])
  await result.description(video.id)
  assert.equal(descriptions, 1)
  const clips = [{ model: 'Claude Opus 5.6', label: 'Prova' }]
  assert.equal(await result.review(clips, []), undefined)
  assert.equal(clips[0].importance, 8)
  assert.equal(received[0].interests, prompt)
  assert.match(received[1].sources[0].text, /Claude Opus 5.6/)
})

test('Offline planning falls back to public topic terms and respects international and repository opt-outs', async () => {
  for (const settings of [{ ...prefs, international: false }, { ...prefs, interests: 'AI news, escludi repo' }]) {
    let options
    const plan = await discover({ tag, prefs: settings, rules: [], now,
      index: async input => { options = input; return async () => [] },
      planner: { generate: async () => { throw Error('offline') } }, search: async () => [] })
    assert.deepEqual(options.repositories, [])
    assert.equal(plan.queries[0], 'AI news')
    assert.ok(!plan.queries.some(q => q.includes('escludi')))
  }
})

test('An omitted launch triggers another extraction from the same transcript without a second read. A chapter alone is insufficient', async () => {
  const name = 'Claude Opus 5.6'
  const evidence = 'Anthropic ha appena pubblicato Claude Opus 5.6 per gli sviluppatori'
  for (const supported of [true, false]) {
    let reads = 0
    const calls = []
    const job = makeTagRecap({ tag, settings: {}, rules: [], previous: [], now,
      planner: { generate: async (_, data) => data.selected ? { missing: [{ source: 0, term: name }] }
        : data.sources ? { events: [] } : { italian: ['modelli IA'] } },
      index: async () => async () => [], documents: async () => [],
      search: async q => { calls.push(q); return [video] },
      describe: async () => ({ text: '00:00 Intro\n00:30 ' + name }),
      account: { transcript: async () => {
        reads++
        return { cues: [{ start: 30, text: supported ? evidence : 'Un altro modello ancora in fase di sviluppo' }] }
      } },
      ai: { generate: async (_, data) => {
        if (data.findings) return { stories: [{ best: 0 }] }
        return { clips: data.interests.includes(name) ? [{ video: 0, start: 30, model: name, focus: 'lancio',
          feature: 'Anthropic pubblica ' + name, novelty: 'La versione è disponibile.', evidence }] : [] }
      } }
    })
    if (supported) {
      const story = await job
      assert.equal(story.clips.length, 1)
      assert.equal(story.clips[0].launch, true)
      assert.deepEqual(story.clips[0].videoIds, [video.id])
    } else await assert.rejects(job, { status: 502 })
    assert.equal(reads, 1)
    assert.deepEqual(calls, ['modelli IA', name])
  }
})

test('GitHub results are limited to new public non-forks and use canonical links', async () => {
  const repo = { full_name: 'example/model', description: 'Un progetto aperto', created_at: new Date(now - 1000).toISOString(),
    html_url: 'https://other.invalid' }
  const projects = await recentRepositories('LLM', now, async (url, params) => {
    assert.match(url, /^https:\/\/api\.github\.com\//)
    assert.equal(params.q, 'LLM created:>=2026-12-15 fork:false')
    return { items: [repo, { ...repo, fork: true }, { ...repo, created_at: '2021-01-01' }, { ...repo, private: true },
      { ...repo, full_name: 'other/..' }] }
  })
  assert.deepEqual(projects.map(p => p.url), ['https://github.com/example/model'])
})

test('Official launches, coverage and importance cannot reorder equal publication dates', () => {
  const article = (id, count, launch, domain = 'example.com') => ({ id, published: now,
    parts: [{ videos: [], clip: { model: 'Claude Opus 5.6', importance: 9, launch },
      sources: Array.from({ length: count }, (_, i) => ({ url: 'https://' + (i ? i + '.example.com' : domain), quote: 'Nome e data nel testo della fonte' })) }] })
  const stories = Array.from({ length: 10 }, (_, i) => article(i, 8, false))
  const launch = article('release', 1, true, 'www.anthropic.com')
  const other = article('other', 1, true, 'anthropic.com.fake.com')
  const results = rankNews([...stories, other, launch], now)
  assert.deepEqual(results, [...stories, other, launch])
})

test('Reddit titles only trigger fresh searches and cannot supply a citation or enter the audit', async () => {
  const calls = [], expansions = [], received = []
  const find = async () => []
  find.expand = async batch => expansions.push(batch)
  const result = await discover({ tag, prefs: { ...prefs, international: false, exclude: 'Sport' }, rules: [], now,
    index: async () => find,
    reddit: async (queries, international) => {
      received.push({ queries, international })
      return ['Confronto fra Aurora 4 e i rivali', 'Finale di calcio']
    },
    planner: { generate: async (_, data) => {
      if (!data.sources) return { italian: ['modelli IA', 'www.example.org'], english: ['AI news'],
        reddit: ['Aurora', 'www.example.org', 'calcio', 'una lunga frase', 'Aurora'] }
      if (data.selected) {
        received.push(data.sources)
        return {}
      }
      received.push(data.discussions)
      return { events: [{ source: 0, term: 'Aurora 5' }, { source: 1, term: 'calcio' }, { source: 0, term: 'Aurora 4' }] }
    } },
    search: async q => { calls.push(q); return q === 'Aurora 4' ? [video] : [] }
  })
  await result.review([], [])
  assert.deepEqual(calls, ['modelli IA', 'Aurora 4'])
  assert.deepEqual(expansions, [['Aurora 4']])
  assert.deepEqual(received, [
    { queries: ['Aurora'], international: false },
    [{ id: 0, text: 'Confronto fra Aurora 4 e i rivali' }],
    [{ id: 0, text: video.title }]
  ])
  assert.deepEqual(await result.find(), [])
})

test('Discovery tolerates a failed Reddit search and skips excluded or unplanned searches', async () => {
  let calls = 0
  for (const [exclude, plan] of [['', {}], ['Reddit', { italian: ['Aurora'] }], ['', { italian: ['Aurora'] }]]) {
    const result = await discover({ tag, prefs: { ...prefs, exclude }, rules: [], now,
      index: async () => async () => [], search: async () => [video],
      planner: { generate: async () => plan },
      reddit: async () => { calls++; throw Error('unavailable') }
    })
    assert.deepEqual([...result.hits.values()], [video])
  }
  assert.equal(calls, 1)
})

test('Only recent shares of Reddit post previews survive, without links, profiles or duplicates', async () => {
  const url = 'https://www.reddit.com/r/science/comments/abc123/news/'
  const post = (uri, title, createdAt = '2026-12-20', lang = 'it') => ({
    record: { createdAt, langs: [lang], text: 'Commento privato' }, embed: { external: { uri, title } }
  })
  const requests = []
  const result = await redditTopics(['Luna', 'Spazio', 'Sole'], false, now, async (endpoint, params) => {
    requests.push({ endpoint, params })
    if (params.q === 'Spazio') throw Error('unavailable')
    return { posts: [null, post(url, 'Prima', '2026-12-10'), post(url, 'Domani', '2026-12-24'),
      post(url, 'English', '2026-12-21', 'en'), post(url, 'Visita https://example.com'),
      post(url.replace('reddit.com', 'reddit.com.other.test'), 'Altro sito'),
      post('https://reddit.com/user/example', 'Profilo'), post('http://reddit.com/r/abc/s/link', 'HTTP'),
      post(url, 'From the science community on Reddit: Un nuovo telescopio'),
      post(url + '?tracking=1', 'Stesso post'), post('https://reddit.com/r/space/s/Abc', 'La Luna', '2026-12-21')] }
  })
  assert.deepEqual(result, ['La Luna', 'Un nuovo telescopio'])
  assert.deepEqual(requests.map(r => r.params.q), ['Luna', 'Spazio'])
  assert.equal(requests[0].endpoint, 'https://api.bsky.app/xrpc/app.bsky.feed.searchPosts')
  assert.deepEqual(requests[0].params, { q: 'Luna', domain: 'reddit.com', sort: 'latest',
    since: '2026-12-15T00:00:00.000Z', limit: '20', lang: 'it' })
})

test('Precise video timestamps distinguish two stories published in the same hour', async () => {
  const other = { ...video, id: 'public_ID-2' }
  const result = await discover({ tag, prefs, rules: [], now, planner: { generate: async () => ({}) },
    index: async () => async () => [], search: async () => [video, other].map(v => ({ ...v, published: '1 ora fa' })),
    describe: async id => ({ published: new Date(now - (id === video.id ? 7200000 : 5500000)).toISOString() })
  })
  const items = [...result.hits.values()].flatMap(v => deskItems({ title: v.title, videos: [v], fetched: now }, tag))
  assert.deepEqual(rankNews(items).map(i => i.id), [other.id, video.id])
})
