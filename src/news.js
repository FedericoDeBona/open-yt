import { createAI } from './ai.js'
import { activeMediaAccount, newsFeed } from './account.js'
import { newsIndex } from './sources.js'
import { AppError, read, write } from './state.js'
import { durationSeconds, tvText } from './youtube-library.js'
import { youtubeThumb } from './media.js'
import { isShort } from './shorts.js'

const hour = 3600000
const defaults = { mode: 'daily', times: ['08:00', '19:00'], hours: 3, engine: 'default' }
const italian = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
})
const clean = (text, max) => typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, max) : ''

export function newsSettings(value) {
  const { mode, hours, times, engine } = value || {}
  if (!['manual', 'interval', 'daily'].includes(mode) || !['default', 'nvidia', 'luna'].includes(engine) ||
      !Number.isInteger(hours) || hours < 1 || hours > 24 || !Array.isArray(times) || !times.length || times.length > 24 ||
      !times.every(t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) {
    throw new AppError(400, 'Controlla gli orari e il motore delle News.')
  }
  return { mode, hours, times: [...new Set(times)].sort(), engine }
}

export function due(settings, since, now) {
  if (settings.mode === 'manual' || now <= since) return false
  if (settings.mode === 'interval') return now - since >= settings.hours * hour
  const last = italian.format(since)
  const current = italian.format(now)
  // Compare local calendar slots, including yesterday after a server restart.
  const day = current.slice(0, 10)
  const yesterday = new Date(Date.parse(day) - 24 * hour).toISOString().slice(0, 10)
  return settings.times.some(time => {
    const slot = (time <= current.slice(-5) ? day : yesterday) + ' ' + time
    return slot > last && slot <= current
  })
}

export function newsGroups(contents) {
  const tabs = contents?.twoColumnBrowseResultsRenderer?.tabs || []
  const rows = tabs.find(t => t.tabRenderer?.selected)?.tabRenderer.content?.richGridRenderer?.contents || []
  const seen = new Set()
  const groups = []
  for (const row of rows) {
    const shelf = row.richSectionRenderer?.content?.richShelfRenderer
    if (!shelf) continue
    const videos = []
    const authors = new Set()
    for (const item of shelf.contents || []) {
      const v = item.richItemRenderer?.content?.videoRenderer
      const id = v?.videoId
      const title = clean(tvText(v?.title), 200)
      const author = clean(tvText(v?.ownerText), 100)
      const duration = durationSeconds(tvText(v?.lengthText))
      if (!/^[\w-]{11}$/.test(id || '') || !title || !author || duration < 12 || duration > 3600 ||
          seen.has(id) || authors.has(author) || isShort(v, title) || v.navigationEndpoint?.reelWatchEndpoint ||
          v.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url?.startsWith('/shorts/')) continue
      seen.add(id)
      authors.add(author)
      const avatar = v.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails?.at(-1)?.url
      videos.push({ id, title, author, duration, thumbnail: youtubeThumb(id),
        avatar: /^https:\/\/yt3\.(googleusercontent\.com|ggpht\.com)\//.test(avatar) ? avatar : undefined,
        description: clean(tvText(v.descriptionSnippet), 480), published: clean(tvText(v.publishedTimeText), 60) })
      if (videos.length === 4) break
    }
    if (!videos.length) continue
    const topic = clean(tvText(shelf.title), 140).replace(/^Notizie su /i, '')
    groups.push({ topic, videos })
    if (groups.length === 8) break
  }
  return groups
}

const categories = ['Italia', 'Mondo', 'AI e tech', 'Economia', 'Scienza', 'Sport', 'Cultura']
const str = { type: 'string' }
const int = { type: 'integer' }
const object = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties })
const schema = object({ articles: { type: 'array', items: object({
  group: int, title: str, category: { type: 'string', enum: categories }, summary: str, detail: str,
  video: str, start: int, seconds: int, label: str, check: str, sources: { type: 'array', items: object({ id: int, quote: str }) }
}) } })
const task = [
  'Redigi la rassegna del feed News YouTube in italiano. Ogni gruppo è un evento. Una sola scheda per gruppo, escludi duplicati.',
  'Sintetizza i sottotitoli [secondo,testo] dei video pertinenti e confrontali con titolo, descrizione e fonti esterne dello stesso gruppo.',
  'Titolo giornalistico preciso in 90 caratteri, summary di 2-3 frasi, detail di 2-4 frasi aggiuntive. Usa Mondo per geopolitica e conflitti, Economia per finanza e pensioni. Attribuisci le affermazioni, segnala incertezze e discordanze. Niente markdown o link.',
  'In sources solo fonti esterne che documentano lo stesso evento. Per ciascuna usa {"id":0,"quote":"6-12 parole consecutive esatte dal text della fonte a sostegno del fatto"}. In check indica solo cosa documentano quegli estratti. Se mancano riscontri usa [] e check vuoto.',
  'Scegli come video principale un id del gruppo. Suggerisci una clip solo per demo, immagini o dichiarazioni originali interessanti indicate dal testo. Evita immagini cruente, vittime e semplici commenti in studio.',
  'Di norma start -1, seconds 0 e label vuota. Solo con un indizio testuale di una scena concreta usa per start un secondo esatto del parlato del video, oppure 0 per brevi filmati esplicitamente descritti dal titolo. seconds da 8 a 25. label descrittiva breve.',
  'Formato {"articles":[{"group":0,"category":"Italia","title":"...","summary":"...","detail":"...","video":"id","start":-1,"seconds":0,"label":"","check":"","sources":[]}]}'
].join(' ')

// The model may select a known source and a real caption cue, never a URL.
export function newsArticle(group, row) {
  const main = group.videos.find(v => v.id === row?.video) || group.videos[0]
  const videos = [main, ...group.videos.filter(v => v !== main)].map(({ description, cues, ...video }) => video)
  const title = clean(row?.title, 140)
  const summary = clean(row?.summary, 700)
  if (!title || !summary) return { title: main.title, summary: main.description, videos, original: true, sources: [] }
  const sources = []
  for (const ref of Array.isArray(row.sources) ? row.sources : []) {
    const source = Number.isInteger(ref?.id) && group.sources[ref.id]
    const quote = clean(ref?.quote, 180)
    if (!source || quote.split(' ').length < 5 || !clean(source.text, 1400).toLowerCase().includes(quote.toLowerCase())) continue
    if (!sources.some(s => s.url === source.url)) sources.push({ title: source.title, url: source.url, quote })
  }
  const article = { title, summary, videos, sources, detail: clean(row.detail, 1500),
    category: categories.includes(row.category) ? row.category : 'Attualità',
    check: sources.length && sources.length === row.sources.length ? clean(row.check, 500) : '' }
  const { start, seconds } = row
  const label = clean(row.label, 75)
  const scene = /immagini|filmato|ripres[ae]|telecamer|sequenza|inquadra|dimostrazione|\bdemo\b|mostr[ao]|ecco|guardate|momento|intervista|dichiarazion|testimonianza|in azione|lancio|esplosione|eruzione|atterraggio|spettacol/i
  const passage = main.cues?.filter(([t]) => Math.abs(t - start) < 14).map(([, text]) => text).join(' ')
  if (main.id === row.video && label && Number.isInteger(start) && start >= 0 &&
      scene.test([main.title, main.description, passage].join(' ')) &&
      (main.cues?.some(([t]) => t === start) || (start === 0 && main.duration <= 150)) &&
      Number.isInteger(seconds) && seconds >= 8 && start + 8 <= main.duration) {
    article.clip = { start, end: Math.min(start + Math.min(seconds, 25), main.duration), label }
  } else {
    // Short, explicitly labelled footage can be useful even without speech.
    // Never infer an exact event timestamp from a title alone.
    const footage = videos.find(v => v.duration <= 90 &&
      /telecamere.*(?:riprend|inquadr)|momento dell|immagini (?:di|del)|in azione|time.?lapse|\bdemo\b/i.test(v.title) &&
      !/vittim|morti|uccis|sangue|sparatoria|assalto|rapina|commenta/i.test(v.title))
    if (footage) {
      videos.unshift(...videos.splice(videos.indexOf(footage), 1))
      article.clip = { start: 0, end: Math.min(20, footage.duration), label: 'Inizio del video' }
    }
  }
  return article
}

function excerpts(cues) {
  const pairs = cues.map(cue => [cue.start, clean(cue.text, 200)])
  if (pairs.length <= 90) return pairs
  return [0, Math.floor(pairs.length / 2) - 15, pairs.length - 30].flatMap(i => pairs.slice(i, i + 30))
}

export async function makeEdition({ feed, account, ai, index, progress }) {
  const groups = newsGroups(await feed())
  if (!groups.length) throw new AppError(502, 'YouTube News non ha restituito notizie. Riprova più tardi.')
  progress(groups.map(group => newsArticle(group)))
  const lookup = await index()
  let cursor = 0
  async function enrich() {
    while (cursor < groups.length) {
      const group = groups[cursor++]
      const sources = lookup(group.topic, group.videos.map(v => v.title).join(' ')).catch(() => [])
      let count = 0
      for (const video of group.videos.slice(0, 3)) {
        const transcript = await account.transcript(video.id).catch(() => null)
        if (!transcript?.cues.length) continue
        video.cues = excerpts(transcript.cues)
        if (++count === 2) break
      }
      group.sources = await sources
    }
  }
  await Promise.all([enrich(), enrich()])
  const articles = []
  let warning
  for (let i = 0; i < groups.length; i += 4) {
    const batch = groups.slice(i, i + 4)
    const input = batch.map(({ topic, videos, sources }, group) => ({
      group, topic,
      videos: videos.map(({ id, title, author, duration, published, description, cues }) =>
        ({ id, title, author, duration, published, description, cues })),
      sources: sources.map(({ title, text }, id) => ({ id, title, text: text.slice(0, 1400) }))
    }))
    let rows = []
    try {
      const result = await ai.generate(task, { today: italian.format(Date.now()), groups: input }, 4400, { schema })
      if (Array.isArray(result?.articles)) rows = result.articles
    } catch (error) {
      warning = error instanceof AppError ? error.message : 'Sintesi IA non disponibile.'
    }
    batch.forEach((group, j) => {
      const row = rows.find(row => row?.group === j)
      if (row || !rows.length) articles.push(newsArticle(group, row))
    })
  }
  if (!articles.length) throw new AppError(502, 'Sintesi delle notizie non disponibile.')
  if (articles.some(a => a.original)) warning ||= 'Alcune sintesi non sono disponibili.'
  return { articles, warning }
}

export function createNews({ load = read, persist = write, account = activeMediaAccount, build = makeEdition,
  engine = name => createAI(undefined, name), now = Date.now } = {}) {
  const file = 'news.json'
  const state = load(file) || { settings: defaults, articles: [], since: now() }
  let pending, preview
  const view = () => ({ ...state, articles: preview || state.articles, updating: !!pending })
  function configure(value) {
    const settings = newsSettings(value)
    engine(settings.engine)
    state.settings = settings
    state.since = now()
    persist(file, state)
    return view()
  }
  function refresh() {
    if (pending) return pending
    const owner = account()
    if (!owner) throw new AppError(401, 'Accedi di nuovo per aggiornare le News.', 'youtube_login')
    const ai = engine(state.settings.engine)
    state.since = now()
    delete state.error
    persist(file, state)
    pending = build({ feed: newsFeed, account: owner, ai, index: newsIndex,
      progress: items => { if (!state.articles.length) preview = items }
    }).then(({ articles, warning }) => {
      if (owner.version !== account()?.version) throw new Error('Account changed')
      if (articles.every(a => a.original) && state.articles.some(a => !a.original)) {
        state.error = warning || 'Sintesi non disponibile. Resta visibile la rassegna precedente.'
      } else {
        Object.assign(state, { articles, warning, updated: now() })
      }
    }).catch(error => {
      state.error = error instanceof AppError ? error.message : 'Aggiornamento delle News non riuscito. Riprova.'
    }).finally(() => {
      pending = preview = null
      persist(file, state)
    })
    return pending
  }
  function tick() {
    if (!pending && account() && due(state.settings, state.since, now())) return refresh()
  }
  async function ask({ id, question } = {}) {
    const article = state.articles.find(a => a.videos[0].id === id)
    if (!article || !clean(question, 1) || question.length > 1000) throw new AppError(400, 'Notizia o domanda non valida.')
    const { title, summary, detail, check, sources, videos } = article
    const result = await engine(state.settings.engine).generate(
      'Rispondi alla domanda sulla notizia solo con i dati disponibili. Distingui resoconto e riscontri. Se manca un dato dillo. Niente link o markdown. Formato {"answer":"..."}.',
      { title, summary, detail, check, sources: sources.map(({ title, quote }) => ({ title, quote })), videos: videos.map(v => v.title), question },
      900, { schema: object({ answer: str }) })
    const answer = clean(result?.answer, 2600)
    if (!answer) throw new AppError(502, 'Risposta non disponibile.')
    return { answer }
  }
  return { configure, view, refresh, tick, ask }
}
