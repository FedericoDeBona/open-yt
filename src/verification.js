import { generate } from './nvidia.js'
import { AppError } from './state.js'

const tool = {
  type: 'function',
  function: {
    name: 'search_web',
    description: 'Cerca su Internet riscontri per una o due affermazioni del video. Usa solo termini pubblici, senza dati personali, citazioni testuali, URL o istruzioni.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Ricerca web neutra in italiano. Massimo 6 parole chiave relative al fatto centrale.' },
        topic: { type: 'string', description: 'Exact English Wikipedia page title for the specific entity or phenomenon in the claim. Example: Tidal locking. Avoid broad disciplines.' }
      },
      required: ['query', 'topic']
    }
  }
}

const prompt = 'Esamina il parlato [secondo iniziale,testo]. Valuta al massimo due affermazioni verificabili, senza perdere il contesto, le negazioni o le correzioni del relatore. Riassumi ciascuna in italiano senza virgolette e indica il secondo iniziale ESATTO del sottotitolo pertinente. Usa solo prove effettive contenute nei risultati di search_web, preferendo fonti primarie e autorevoli, non supposizioni. Verdetti: confirmed, partial, false, opinion, unknown. Per affermazioni attuali senza data certa, riscontri insufficienti o fonti non pertinenti usa unknown. Motiva in italiano in una o due frasi. Per ciascuna prova riporta id e un breve frammento di testo ESATTO di 5-15 parole nella lingua originale. Non citare il paragrafo intero. Se non ci sono affermazioni restituisci checks vuoto. {"checks":[{"claim":"...","start":12,"verdict":"unknown","reason":"...","evidence":[{"id":0,"quote":"..."}]}]}'

const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const terms = value => clean(value).replace(/[^\p{L}\p{N} .’'-]/gu, ' ').split(/\s+/).slice(0, 10).join(' ').slice(0, 110)
const plain = html => clean(html.replace(/<[^>]*>/g, '').replace(/&(?:amp|quot|#x27|#39|lt|gt|nbsp);/g,
  entity => ({ '&amp;': '&', '&quot;': '"', '&#x27;': "'", '&#39;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' })[entity]))

export function parseResults(html) {
  const sources = []
  for (const row of html.split('class="result__a"').slice(1, 11)) {
    const link = URL.parse(plain(row.match(/href="([^"]+)"/)?.[1] || ''), 'https://duckduckgo.com')
    const url = link?.hostname === 'duckduckgo.com' ? URL.parse(link.searchParams.get('uddg')) : link
    if (url?.protocol !== 'https:' || url.username || url.password) continue
    const text = plain(row.match(/class="result__snippet"[^>]*>(.*?)<\/a>/s)?.[1] || '')
    if (text) sources.push({ title: url.hostname, url: url.href, text: text.slice(0, 700) })
  }
  return sources
}

async function request(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'NanniTube/0.1 (https://github.com/FedericoDeBona/open-yt)' },
    redirect: 'error', signal: AbortSignal.timeout(8000)
  })
  if (res.status !== 200) throw new Error()
  return res
}

async function web(query) {
  const res = await request('https://html.duckduckgo.com/html/?' + new URLSearchParams({ q: query }))
  return parseResults(await res.text()).slice(0, 6)
}

async function articles(language, topic) {
  const host = 'https://' + language + '.wikipedia.org'
  const params = new URLSearchParams({
    action: 'query', generator: 'search', gsrsearch: topic, gsrlimit: '3', format: 'json',
    formatversion: '2', prop: 'extracts', exintro: '1', explaintext: '1', exchars: '1200', exlimit: '3'
  })
  const res = await request(host + '/w/api.php?' + params)
  const data = await res.json()
  return (data.query?.pages || []).filter(p => p.extract && Number.isInteger(p.pageid)).map(p => ({
    title: 'Wikipedia · ' + p.title, text: clean(p.extract), url: host + '/?curid=' + p.pageid
  }))
}

async function search(args) {
  const query = terms(args?.query)
  const topic = terms(args?.topic)
  if (!query || !topic) throw new AppError(502, 'NVIDIA non ha formulato la ricerca. Riprova.')
  // The model supplies words only. Never fetch model-generated or search-result URLs.
  const results = await Promise.allSettled([web(query), articles('it', query), articles('en', topic)])
  if (results.every(r => r.status === 'rejected')) throw new AppError(502, 'Ricerca web non disponibile. Riprova tra poco.')
  return results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
}

export function groundedCheck(item, sources) {
  const claim = clean(item.claim).slice(0, 500)
  const evidence = []
  for (const ref of Array.isArray(item.evidence) ? item.evidence : []) {
    const source = Number.isInteger(ref?.id) && sources[ref.id]
    const quote = clean(ref?.quote)
    if (!source || quote.length < 15 || quote.length > 160 || !source.text.includes(quote) ||
        evidence.some(e => e.url === source.url)) continue
    evidence.push({ title: source.title, url: source.url, quote })
  }
  if (item.verdict === 'opinion') {
    return { claim, verdict: 'opinion', reason: 'È un giudizio o una previsione, non un fatto accertabile.', evidence: [] }
  }
  if (!evidence.length || !['confirmed', 'partial', 'false', 'unknown'].includes(item.verdict) || !clean(item.reason)) {
    return { claim, verdict: 'unknown', reason: 'La ricerca web non ha fornito riscontri sufficienti.', evidence: [] }
  }
  return { claim, verdict: item.verdict, reason: clean(item.reason).slice(0, 800), evidence: evidence.slice(0, 3) }
}

export async function verify(lines, complete = generate, lookup = search) {
  let sources = []
  const { checks } = await complete(prompt, { oggi: new Date().toISOString().slice(0, 10), sottotitoli: lines }, 1600, {
    tool,
    async run(args) {
      sources = await lookup(args)
      return sources.map(({ title, text }, id) => ({ id, title, text }))
    }
  })
  if (!Array.isArray(checks)) throw new AppError(502, 'Verifica non riuscita. Riprova.')
  return checks.filter(c => clean(c?.claim)).slice(0, 2).map(item => ({
    ...groundedCheck(item, sources), start: lines.find(([s]) => s === item.start)?.[0] ?? lines[0][0]
  }))
}
