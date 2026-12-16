import { parseDocument, DomUtils } from 'htmlparser2'
import { AppError } from './state.js'

const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const terms = value => clean(value).replace(/[^\p{L}\p{N} .’'-]/gu, ' ').split(/\s+/).slice(0, 10).join(' ').slice(0, 110)
const byTag = (node, tag) => DomUtils.getElementsByTagName(tag, node)
const text = node => node ? clean(DomUtils.textContent(node)) : ''
const plain = html => text(parseDocument(html || ''))
const href = (base, params) => base + '?' + new URLSearchParams(params)

// Only these publishers may be opened from search results. The model never
// supplies a URL. Never follow redirects, forward credentials, or execute page JS.
const publishers = new Set((
  'science.nasa.gov www.nasa.gov earthobservatory.nasa.gov www.esa.int www.noaa.gov www.usgs.gov ' +
  'www.who.int www.cdc.gov www.fda.gov www.nih.gov www.cancer.gov www.ema.europa.eu www.ecdc.europa.eu ' +
  'www.iss.it www.epicentro.iss.it www.salute.gov.it www.aifa.gov.it www.istat.it www.bancaditalia.it ' +
  'www.governo.it www.senato.it www.camera.it www.mef.gov.it www.quirinale.it www.gazzettaufficiale.it ' +
  'www.inps.it www.isprambiente.gov.it www.cnr.it www.ingv.it www.enea.it www.infn.it www.treccani.it ' +
  'www.un.org www.oecd.org www.imf.org www.worldbank.org www.wto.org www.ipcc.ch www.iea.org ' +
  'ec.europa.eu commission.europa.eu www.europarl.europa.eu www.consilium.europa.eu www.ecb.europa.eu ' +
  'www.nature.com www.science.org www.theguardian.com www.reuters.com apnews.com www.bbc.com www.bbc.co.uk ' +
  'www.ansa.it www.rainews.it www.ilpost.it www.ilsole24ore.com pagellapolitica.it facta.news ' +
  'www.nist.gov www.w3.org developer.mozilla.org developer.nvidia.com research.google www.ibm.com ' +
  'news.mit.edu news.stanford.edu www.britannica.com www.energy.gov www.bls.gov www.gov.uk ' +
  'www.tensorflow.org keras.io pytorch.org docs.python.org www.rfc-editor.org www.cern.ch home.cern ' +
  'www.eurofound.europa.eu www.eea.europa.eu www.fao.org www.unicef.org www.ohchr.org www.ilo.org ' +
  'www.smithsonianmag.com www.scientificamerican.com www.newscientist.com www.pnas.org www.bmj.com'
).split(' '))

export function publisherUrl(value) {
  const url = URL.parse(value)
  if (url?.protocol !== 'https:' || !publishers.has(url.hostname) || url.port || url.username || url.password ||
      /\.(pdf|jpe?g|png|mp4|zip)$/i.test(url.pathname)) return
  url.hash = ''
  return url.href
}

async function request(url, max = 1500000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'NanniTube/0.1 (https://github.com/FedericoDeBona/open-yt)' },
    redirect: 'error', signal: AbortSignal.timeout(6500)
  })
  if (res.status !== 200 || Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel()
    throw new Error('Source unavailable')
  }
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > max) throw new Error('Source too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function json(url, params) {
  return JSON.parse(await request(href(url, params)))
}

export function parseResults(html) {
  const results = []
  const anchors = byTag(parseDocument(html), 'a')
  let link
  for (const a of anchors) {
    if (a.attribs.class === 'result__a') {
      const url = URL.parse(a.attribs.href, 'https://duckduckgo.com')
      link = url?.hostname === 'duckduckgo.com' ? URL.parse(url.searchParams.get('uddg')) : url
    }
    if (a.attribs.class !== 'result__snippet' || link?.protocol !== 'https:' || link.username || link.password) continue
    const excerpt = text(a)
    if (excerpt) results.push({ title: link.hostname, url: link.href, text: excerpt.slice(0, 700) })
    link = null
  }
  return results
}

async function web(query) {
  const html = await request(href('https://html.duckduckgo.com/html/', { q: query }))
  return parseResults(html).flatMap(item => publisherUrl(item.url) || [])
}

// Use encyclopedias as indexes to original material, never as the only evidence.
async function references(language, topic) {
  const data = await json('https://' + language + '.wikipedia.org/w/api.php', {
    action: 'query', generator: 'search', gsrsearch: topic, gsrlimit: '2', format: 'json',
    formatversion: '2', prop: 'extlinks', ellimit: '500', elprotocol: 'https'
  })
  return (data.query?.pages || []).flatMap(page => (page.extlinks || []).flatMap(link => publisherUrl(link.url) || []))
}

function paper(doi, title, journal, year, abstract, citations) {
  if (!/^10\.\d{4,9}\/\S+$/i.test(doi) || !title || /^(retract|withdraw|erratum|correction:)/i.test(title) ||
      abstract.length < 100) return []
  return [{
    title: [plain(journal) || 'Articolo', year, plain(title)].filter(Boolean).join(' · ').slice(0, 210),
    text: abstract.slice(0, 3000), url: 'https://doi.org/' + doi, kind: 'abstract', citations
  }]
}

async function openAlex(topic) {
  const data = await json('https://api.openalex.org/works', {
    search: topic, per_page: '12', filter: 'type:article,is_retracted:false,has_abstract:true',
    select: 'title,doi,publication_year,abstract_inverted_index,primary_location,cited_by_count'
  })
  return data.results.flatMap(item => {
    const words = []
    for (const [word, positions] of Object.entries(item.abstract_inverted_index || {})) {
      for (const index of positions) if (Number.isInteger(index) && index >= 0 && index < 3000) words[index] = word
    }
    return paper(item.doi?.replace(/^https:\/\/doi.org\//i, ''), item.title, item.primary_location?.source?.display_name,
      item.publication_year, clean(words.join(' ')), item.cited_by_count)
  })
}

async function crossref(topic) {
  const data = await json('https://api.crossref.org/works', {
    query: topic, rows: '6', filter: 'has-abstract:true,type:journal-article',
    select: 'title,abstract,DOI,issued,container-title,is-referenced-by-count'
  })
  return data.message.items.flatMap(item => paper(item.DOI, item.title?.[0], item['container-title']?.[0],
    item.issued?.['date-parts']?.[0]?.[0], plain(item.abstract), item['is-referenced-by-count']))
}

async function pubmed(topic) {
  const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/'
  const data = await json(base + 'esearch.fcgi', {
    db: 'pubmed', term: topic + ' AND hasabstract NOT retracted publication[pt]', sort: 'relevance', retmode: 'json', retmax: '5'
  })
  const ids = data.esearchresult.idlist.filter(id => /^\d+$/.test(id))
  if (!ids.length) return []
  const xml = await request(href(base + 'efetch.fcgi', { db: 'pubmed', id: ids.join(','), retmode: 'xml' }))
  return byTag(parseDocument(xml, { xmlMode: true }), 'PubmedArticle').flatMap(row => {
    const id = text(byTag(row, 'PMID')[0])
    const abstract = byTag(row, 'AbstractText').map(text).join(' ')
    if (!ids.includes(id) || !abstract) return []
    return [{
      title: ['PubMed', text(byTag(row, 'Year')[0]), text(byTag(row, 'ArticleTitle')[0])].filter(Boolean).join(' · ').slice(0, 210),
      text: abstract.slice(0, 3000), url: 'https://pubmed.ncbi.nlm.nih.gov/' + id + '/', kind: 'abstract'
    }]
  })
}

async function worldBank(topic) {
  const data = await json('https://search.worldbank.org/api/v2/wds', { format: 'json', qterm: topic, rows: '5' })
  return Object.values(data.documents || {}).flatMap(item => {
    const url = URL.parse(item.url)
    const abstract = clean(item.abstracts?.['cdata!'])
    if (url?.hostname !== 'documents.worldbank.org' || !abstract) return []
    return [{ title: 'World Bank · ' + item.display_title, text: abstract.slice(0, 2800),
      url: 'https://documents.worldbank.org' + url.pathname, kind: 'abstract' }]
  })
}

async function euData(topic) {
  const data = await json('https://data.europa.eu/api/hub/search/search', { q: topic, limit: '4', filter: 'dataset' })
  return data.result.results.flatMap(item => {
    const description = plain(item.description?.it || item.description?.en)
    if (!description || !item.id) return []
    return [{ title: [item.publisher?.name || 'data.europa.eu', item.title?.it || item.title?.en].join(' · '),
      url: 'https://data.europa.eu/data/datasets/' + encodeURIComponent(item.id),
      text: description.slice(0, 2400), kind: 'descrizione dataset' }]
  })
}

async function agency(host, query) {
  const entries = await json('https://' + host + '/wp-json/wp/v2/search', { search: query, per_page: '5' })
  return entries.flatMap(item => publisherUrl(item.url) || [])
}

function keywords(query) {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))].filter(w =>
    !['del', 'della', 'con', 'che', 'per', 'the', 'for', 'and', 'delle', 'dei'].includes(w))
}

function relevance(str, words) {
  const lower = str.toLowerCase()
  return words.reduce((score, word) => score + Number(lower.includes(word)), 0)
}

async function headlines(words, section = 'topnews') {
  const xml = await request('https://www.ansa.it/sito/notizie/' + section + '/' + section + '_rss.xml')
  const rows = byTag(parseDocument(xml, { xmlMode: true }), 'item')
  return rows.flatMap(row => relevance(text(row), words) ? publisherUrl(text(byTag(row, 'link')[0])) || [] : [])
}

async function readPage(url, words) {
  const doc = parseDocument(await request(url))
  const title = text(byTag(doc, 'title')[0])
  const main = byTag(doc, 'article')[0] || byTag(doc, 'main')[0] || doc
  const paragraphs = byTag(main, 'p').map(text).filter(p => p.length >= 50 && !/cookie|newsletter|javascript/i.test(p))
  const best = paragraphs.map((p, index) => ({ index, score: relevance(p, words) }))
    .sort((a, b) => b.score - a.score).slice(0, 4)
  if (!best[0]?.score) return []
  const indices = new Set(best.filter(p => p.score).flatMap(({ index }) => [index, index + 1]))
  return [{ title: (new URL(url).hostname + ' · ' + title).slice(0, 180), url,
    text: paragraphs.filter((_, i) => indices.has(i)).join(' ').slice(0, 3600), kind: 'pagina' }]
}

function selectSources(items, words) {
  const seen = new Set()
  const sources = []
  let characters = 0
  // Preserve direct documents in a large pool of abstracts. Citation counts
  // only break ties among similarly relevant studies.
  const ranked = items.map(s => ({ ...s, score: relevance(s.title, words) * 2 + relevance(s.text, words) }))
    .filter(s => s.score > 0).sort((a, b) => b.score - a.score || (b.citations || 0) - (a.citations || 0))
  ranked.sort((a, b) => Number(a.url.startsWith('https://doi.org/')) - Number(b.url.startsWith('https://doi.org/')))
  const counts = new Map()
  for (const source of ranked) {
    const key = source.url.toLowerCase()
    const signature = source.text.slice(0, 120).toLowerCase()
    const publisher = key.startsWith('https://doi.org/') ? key.split('/')[3] : new URL(key).hostname
    const count = counts.get(publisher) || 0
    if (count >= 2 || seen.has(key) || seen.has(signature) || characters + source.text.length > 30000) continue
    counts.set(publisher, count + 1)
    sources.push(source)
    seen.add(key)
    seen.add(signature)
    characters += source.text.length
    if (sources.length === 14) break
  }
  return sources
}

export async function search(args) {
  const query = terms(args?.query)
  const topic = terms(args?.topic)
  if (!query || !topic) throw new AppError(502, 'Ricerca non riuscita. Riprova.')
  const words = keywords(query + ' ' + topic)
  const jobs = [web(query), references('it', query), references('en', topic), headlines(words), openAlex(topic), crossref(topic)]
  if (args.area === 'health') jobs.push(pubmed(topic))
  if (args.area === 'economy' || args.area === 'policy') {
    jobs.push(worldBank(topic), euData(topic), agency('www.istat.it', query),
      headlines(words, args.area === 'economy' ? 'economia' : 'politica'))
  }
  if (args.area === 'space') jobs.push(agency('science.nasa.gov', topic))
  const results = await Promise.allSettled(jobs)
  const hits = results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
  if (results.every(r => r.status === 'rejected')) throw new AppError(502, 'Ricerca web non disponibile. Riprova tra poco.')
  const links = [...new Set(hits.filter(h => typeof h === 'string'))]
    .sort((a, b) => relevance(b, words) - relevance(a, words))
  const hosts = new Map()
  const pages = links.filter(link => {
    const host = new URL(link).hostname
    hosts.set(host, (hosts.get(host) || 0) + 1)
    return hosts.get(host) <= 2
  }).slice(0, 6)
  const passages = await Promise.allSettled(pages.map(link => readPage(link, words)))
  const items = hits.filter(h => typeof h === 'object')
  return selectSources(items.concat(passages.flatMap(r => r.status === 'fulfilled' ? r.value : [])), words)
}
