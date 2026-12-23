import { parseDocument, DomUtils } from 'htmlparser2'
import { AppError } from './state.js'
import { readTable } from './istat.js'
import { siteDownload, siteFeed, siteUrl } from './news-sites.js'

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
  'www.governo.it www.elysee.fr documenti.camera.it temi.camera.it www.senato.it www.camera.it www.mef.gov.it www.quirinale.it www.gazzettaufficiale.it ' +
  'www.agenziaentrateriscossione.gov.it www.inps.it www.isprambiente.gov.it www.cnr.it www.ingv.it www.enea.it www.infn.it www.treccani.it ' +
  'www.un.org www.oecd.org www.imf.org www.worldbank.org www.wto.org www.ipcc.ch www.iea.org ' +
  'ec.europa.eu euraxess.ec.europa.eu commission.europa.eu www.europarl.europa.eu www.consilium.europa.eu www.ecb.europa.eu ' +
  'www.nature.com www.science.org www.theguardian.com www.reuters.com apnews.com www.bbc.com www.bbc.co.uk ' +
  'www.ansa.it www.rainews.it tg24.sky.it www.tgcom24.mediaset.it www.ilpost.it www.ilsole24ore.com pagellapolitica.it facta.news ' +
  'www.nato.int www.armscontrol.org nucleartransparency.org www.osw.waw.pl mitsloan.mit.edu ukraine.un.org ' +
  'www.bellunopress.it www.amicodelpopolo.it www.friulioggi.it multiplayer.it blog.playstation.com news.xbox.com ' +
  'deepmind.google magenta.withgoogle.com claude.com dev.meta.ai www.minimax.io ideogram.ai ' +
  'www.wired.it openai.com www.anthropic.com blog.google www.apple.com blogs.nvidia.com www.nvidia.com blogs.microsoft.com ' +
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

async function download(url, max = 1500000) {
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
  return Buffer.concat(chunks)
}

async function request(url, site) {
  const bytes = site ? (await siteDownload(site, url)).bytes : await download(url)
  const legacy = /charset=["']?(?:windows-1252|iso-8859-1)/i.test(bytes.toString('ascii', 0, 2048))
  return legacy ? new TextDecoder('windows-1252').decode(bytes) : bytes.toString('utf8')
}

// Follow only the publisher's own image metadata. Never pass an arbitrary
// image URL, a redirect or an active document through the authenticated site.
const imageHosts = new Map([
  ['openai.com', 'images.ctfassets.net'],
  ['www.anthropic.com', 'assets.claude.com'],
  ['www.theguardian.com', 'i.guim.co.uk'],
  ['www.bbc.com', 'ichef.bbci.co.uk'],
  ['www.bbc.co.uk', 'ichef.bbci.co.uk']
])

export function articlePhotoUrl(article, html, site) {
  const page = URL.parse(site ? siteUrl(site, article) : publisherUrl(article))
  if (!page) return
  return imageFromDocument(page, parseDocument(html))
}

function imageFromDocument(page, doc) {
  for (const { attribs } of byTag(doc, 'meta')) {
    if (!['og:image', 'twitter:image', 'twitter:image:src'].includes(attribs.property || attribs.name)) continue
    const url = attribs.content && URL.parse(attribs.content, page)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
        (url.hostname !== page.hostname && url.hostname !== imageHosts.get(page.hostname)) ||
        /(?:logo|favicon|placeholder|default[-_]image|\.svg\b)/i.test(url.pathname)) continue
    return url.href
  }
}

// News already parsed some of these pages for evidence. Remember only the
// validated image URL, never the HTML or image bytes in this index.
const pageImages = new Map()
function rememberImage(article, doc, site) {
  const page = URL.parse(site ? siteUrl(site, article) : publisherUrl(article))
  if (!page || page.href.length > 1500) return
  const url = imageFromDocument(page, doc)
  if (!url || url.length > 1500) return
  if (pageImages.size >= 96) pageImages.delete(pageImages.keys().next().value)
  pageImages.set(page.href, { url, expires: Date.now() + 30 * 60_000 })
}

export async function articlePhoto(article, sites = []) {
  const known = publisherUrl(article)
  const site = known ? undefined : sites.map(address => URL.parse(address)?.hostname).find(host => siteUrl(host, article))
  const page = known || siteUrl(site, article)
  if (!page) return
  const cached = pageImages.get(page)
  const url = cached?.expires > Date.now() ? cached.url : articlePhotoUrl(page, await request(page, site), site)
  if (!url) return
  const max = 4 * 1024 * 1024
  const bytes = site ? (await siteDownload(site, url, max)).bytes : await download(url, max)
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { bytes, type: 'image/jpeg' }
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { bytes, type: 'image/png' }
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return { bytes, type: 'image/webp' }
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

// Discover the current release by series name. Only read an attachment from
// the same institutional host, never a workbook supplied by a search engine.
const releases = [
  { match: /pressione fiscale|tax burden|tax[ -]to[ -]gdp/i, name: 'conti economici nazionali',
    path: '/comunicato-stampa/conti-economici-nazionali-ann', file: /^Tavole.*\.xlsx?$/i, table: 'accounts', indicator: 'pressione fiscale' },
  { match: /\b(occupati|occupazione|employment)\b/i, name: 'occupati e disoccupati',
    path: '/comunicato-stampa/occupati-e-disoccupati-dati-provvisori-', file: /^\d{6}_serie-storiche\.xlsx$/i, table: 'employment', indicator: 'occupati' }
]

async function istatSeries({ name, path, file, table, indicator }) {
  const links = await agency('www.istat.it', name)
  const url = links.find(link => link.startsWith('https://www.istat.it' + path))
  if (!url) return []
  const doc = parseDocument(await request(url))
  const attachment = byTag(doc, 'a').map(a => publisherUrl(a.attribs.href)).find(link =>
    link?.startsWith('https://www.istat.it/wp-content/uploads/') && file.test(link.split('/').at(-1)))
  if (!attachment) return [url]
  const data = await download(attachment).then(bytes => readTable(table, bytes)).catch(() => null)
  if (!data) return [url]
  return [{ title: 'ISTAT · ' + text(byTag(doc, 'title')[0]).slice(0, 154) + ' · Elaborazione NanniTube',
    url, indicator, kind: 'tabella ISTAT', text: data }]
}

function keywords(query) {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))].filter(w =>
    !['del', 'della', 'con', 'che', 'per', 'the', 'for', 'and', 'delle', 'dei'].includes(w))
}

const newsWords = value => keywords(value).filter(word => word.length >= 4 &&
  !/^(?:sono|anche|dopo|solo|contro|oggi|alla|alle|dalla|nella|nello|nelle|degli|dello|sulla|sulle|anni|come|prima|dell|nell|video|notizie|diretta|news|quanto|dove|senza|dalle|sotto|tutto|ancora|questo|202\d)$/.test(word))

export function newsMatch(titles, source) {
  const words = newsWords(titles)
  const headline = new Set(newsWords(source.title.split(' · ').slice(-1)[0]))
  const body = new Set(newsWords(source.text))
  return words.some(w => headline.has(w)) && words.filter(w => body.has(w)).length >= 2
}

const newsFeeds = [
  'https://www.rainews.it/rss/tutti', 'https://www.ansa.it/sito/ansait_rss.xml',
  ...['cronaca', 'mondo', 'politica', 'economia', 'tecnologia', 'scienza', 'cultura'].map(section =>
    'https://www.ansa.it/sito/notizie/' + section + '/' + section + '_rss.xml'),
  'https://www.ansa.it/sito/notizie/cultura/cinema/cinema_rss.xml', 'https://multiplayer.it/feed/atom/news/',
  'https://www.tgcom24.mediaset.it/rss/cronaca.xml', 'https://www.wired.it/feed/rss'
]
const internationalFeeds = [
  'https://blog.playstation.com/feed/', 'https://news.xbox.com/en-us/feed/', 'https://www.theguardian.com/uk/film/rss',
  'https://feeds.bbci.co.uk/news/world/rss.xml', 'https://feeds.bbci.co.uk/news/technology/rss.xml',
  'https://www.theguardian.com/world/rss', 'https://openai.com/news/rss.xml', 'https://blogs.nvidia.com/feed/',
  'https://blog.google/rss/', 'https://www.apple.com/newsroom/rss-feed.rss', 'https://www.nasa.gov/feed/'
]
const regions = [
  'abruzzo', 'basilicata', 'calabria', 'campania', 'emiliaromagna', 'friuliveneziagiulia', 'lazio', 'liguria',
  'lombardia', 'marche', 'molise', 'piemonte', 'puglia', 'sardegna', 'sicilia', 'toscana', 'trentinoaltoadige',
  'umbria', 'valledaosta', 'veneto'
]
const regionFeed = region => 'https://www.ansa.it/' + region + '/notizie/' + region + '_rss.xml'
const recent = (date, now) => date <= now + 15 * 60000 && date >= now - 72 * 3600000

// Built-in feeds use the publisher list. A custom feed can link only to
// articles on its own site, even when it mentions a trusted publisher.
export function newsEntries(xml, now = Date.now(), base) {
  const doc = parseDocument(xml, { xmlMode: true })
  const site = base && new URL(base).hostname
  return [...byTag(doc, 'item'), ...byTag(doc, 'entry')].slice(0, 250).flatMap(row => {
    const field = tag => text(byTag(row, tag)[0])
    const time = Date.parse(field('pubDate') || field('published') || field('updated') || field('dc:date'))
    if (!recent(time, now)) return []
    const link = byTag(row, 'link').find(el => !el.attribs.rel || el.attribs.rel === 'alternate')
    const value = text(link) || link?.attribs.href || field('guid')
    const url = site ? siteUrl(site, value, base) : publisherUrl(value)
    const title = plain(field('title')).slice(0, 200)
    if (!url || !title) return []
    if (site) {
      const categories = byTag(row, 'category').slice(0, 10).map(c => text(c) || c.attribs.term).filter(Boolean).join(', ').slice(0, 180)
      const content = field('content:encoded') || field('content') || field('description') || field('summary')
      return [{ url, title, time, site, categories, text: plain(content).slice(0, 1400) }]
    }
    return [{ url, title, time, text: plain(field('description') || field('content')).slice(0, 950) }]
  }).slice(0, 70)
}

// Some sites only expose dated previews on their home page.
export function siteEntries({ xml, cards, base }, now) {
  if (xml) return newsEntries(xml, now, base)
  const site = new URL(base).hostname
  const entries = cards.slice(0, 70).flatMap(card => {
    const time = Date.parse(byTag(card, 'time')[0]?.attribs.datetime)
    const heading = byTag(card, 'h2')[0] || byTag(card, 'h3')[0] || byTag(card, 'h1')[0]
    if (!heading || !time) return []
    const link = byTag(heading, 'a')[0] || byTag(card, 'a')[0]
    const url = siteUrl(site, link?.attribs.href, base)
    const title = text(heading).slice(0, 200)
    if (!url || !title) return []
    return [{ site, time, url, title, text: byTag(card, 'p').map(text).join(' ').slice(0, 1400) }]
  })
  if (!entries.length) throw new Error('No dated articles')
  return entries.filter(item => recent(item.time, now))
}

async function recentPages(query, international, now) {
  const html = await request(href('https://html.duckduckgo.com/html/', { q: terms(query), df: 'd' }))
  const links = parseResults(html).map(r => publisherUrl(r.url))
    .filter(url => url && (international || new URL(url).hostname.endsWith('.it'))).slice(0, 3)
  const pages = await Promise.all(links.map(url => readPage(url, keywords(query)).catch(() => [])))
  return pages.flat().filter(page => recent(page.time, now))
}

// Only read articles on known publishers. Discard tracking
// parameters and never open YouTube redirects or arbitrary description links.
export async function roundupSources(links, international, pages = new Map()) {
  const docs = new Set()
  for (const link of links) {
    const url = URL.parse(publisherUrl(link))
    if (!url || url.pathname === '/' || (!international && !url.hostname.endsWith('.it'))) continue
    const key = url.origin + url.pathname
    if (!pages.has(key) && pages.size < 12) {
      pages.set(key, readPage(key, newsWords(url.pathname), undefined, true).catch(() => []))
    }
    if (pages.has(key)) docs.add(pages.get(key))
  }
  return (await Promise.all(docs)).flat()
}

export function localFeeds(location, region) {
  if (!location) return []
  const area = (location + ' ' + region).toLowerCase().replace(/[^a-z]/g, '')
  const selected = new Set(regions.filter(r => area.includes(r)))
  if (/udine|trieste|pordenone|gorizia|fvg/.test(area)) selected.add('friuliveneziagiulia')
  if (/belluno|padova|treviso|venezia|rovigo|verona|vicenza/.test(area.replaceAll('friuliveneziagiulia', ''))) selected.add('veneto')
  const urls = [...selected].slice(0, 5).map(regionFeed)
  if (selected.has('friuliveneziagiulia')) urls.push('https://www.friulioggi.it/feed/')
  if (/belluno/.test(area)) urls.push('https://www.bellunopress.it/feed/', 'https://www.amicodelpopolo.it/feed/')
  return urls
}

// Search the public link index for recently shared Reddit discussions.
// The date belongs to the share. Keep only the Reddit preview title, never
// the account, commentary or URL. No result enters the publisher index.
export async function redditTopics(queries, international, now, get = json) {
  const since = new Date(now - 7 * 86400000)
  const jobs = queries.slice(0, 2).map(q => get('https://api.bsky.app/xrpc/app.bsky.feed.searchPosts', {
    q, domain: 'reddit.com', sort: 'latest', since: since.toISOString(), limit: '20',
    ...(!international && { lang: 'it' })
  }))
  const rows = []
  for (const result of await Promise.allSettled(jobs)) {
    if (result.status !== 'fulfilled' || !Array.isArray(result.value?.posts)) continue
    for (const post of result.value.posts) {
      const time = Date.parse(post?.record?.createdAt)
      if (!time || time < since.getTime() || time > now || post.labels?.length ||
          (!international && !post.record.langs?.includes('it'))) continue
      const external = post.embed?.external
      const url = typeof external?.uri === 'string' && URL.parse(external.uri)
      if (!url || !['https://reddit.com', 'https://www.reddit.com'].includes(url.origin) || url.username || url.password) continue
      const id = url.pathname.match(/^\/r\/\w+\/(comments\/[a-z0-9]+|s\/[a-z0-9]+)(?:\/|$)/i)?.[1]
      const title = clean(external.title).replace(/^From the \w+ community on Reddit(?::\s*|$)/i, '')
      if (!id || !title || title.length > 300 || /https?:|www\.|@|\b[ur]\/|\bNSFW\b|\d{6}/i.test(title)) continue
      rows.push({ id, title, time })
    }
  }
  const titles = new Map()
  for (const { id, title } of rows.sort((a, b) => b.time - a.time)) {
    if (!titles.has(id)) titles.set(id, title)
  }
  return [...new Set(titles.values())].slice(0, 10)
}

// Use repository metadata only. Never fetch user-provided links or execute project code.
export async function recentRepositories(term, now, get = json) {
  const since = now - 7 * 86400000
  const result = await get('https://api.github.com/search/repositories', {
    q: terms(term) + ' created:>=' + new Date(since).toISOString().slice(0, 10) + ' fork:false',
    sort: 'stars', order: 'desc', per_page: '8'
  })
  return result.items.flatMap(repo => {
    const time = Date.parse(repo.created_at)
    const name = repo.full_name
    const description = clean(repo.description).slice(0, 600)
    if (!/^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(name) || !description || repo.fork || repo.private ||
        !Number.isFinite(time) || time < since || time > now) return []
    return [{ title: name + ' · GitHub', url: 'https://github.com/' + name, time, repository: true,
      text: 'Repository ' + name + ' creato su GitHub il ' + new Date(time).toISOString().slice(0, 10) + '. Descrizione degli autori: ' + description }]
  })
}

export async function newsIndex({ international = true, location = '', region = '', queries = [], repositories = [], sites = [], sport = true,
  feedsByUrl = new Map() } = {}) {
  const feeds = international ? newsFeeds.concat(internationalFeeds) : [...newsFeeds]
  if (sport) feeds.push('https://www.ansa.it/sito/notizie/sport/sport_rss.xml')
  const locals = localFeeds(location, region)
  feeds.push(...locals)
  const now = Date.now()
  const indexed = new Map()
  const unavailable = []
  const jobs = feeds.map(async feed => {
    if (!feedsByUrl.has(feed)) {
      feedsByUrl.set(feed, request(feed).then(xml => newsEntries(xml, now)).catch(error => {
        feedsByUrl.delete(feed)
        throw error
      }))
    }
    const entries = await feedsByUrl.get(feed)
    return entries.map(item => ({ ...item, regional: locals.includes(feed) }))
  })
  for (const address of sites) {
    const key = 'site:' + address
    if (!feedsByUrl.has(key)) {
      feedsByUrl.set(key, siteFeed(address).then(result => siteEntries(result, now)))
    }
    jobs.push(feedsByUrl.get(key).catch(() => {
      unavailable.push(new URL(address).hostname)
      return []
    }))
  }
  if (international) for (const term of repositories.slice(0, 2)) jobs.push(recentRepositories(term, now))
  const searched = new Set()
  async function expand(batch, pending = []) {
    for (const q of batch.slice(0, 7)) {
      if (searched.has(q.toLowerCase())) continue
      searched.add(q.toLowerCase())
      pending.push(recentPages(q, international, now))
    }
    for (const result of await Promise.allSettled(pending)) {
      if (result.status !== 'fulfilled') continue
      for (const entry of result.value) {
        if (!indexed.has(entry.url) || entry.site) {
          indexed.set(entry.url, { ...entry, tags: new Set(keywords([entry.title, entry.text, entry.categories].join(' '))) })
        }
      }
    }
    lookup.headlines = [...indexed.values()]
  }

  async function lookup(topic, titles, seeds = []) {
    const focus = newsWords(topic)
    const words = newsWords(titles)
    const hits = [...indexed.values()].map(item => ({
      ...item, score: [...new Set([...focus, ...words])].filter(word => item.tags.has(word)).length
    })).filter(m => m.score >= 2).sort((a, b) => b.score - a.score)
    const hosts = new Set()
    const direct = new Set(seeds)
    const links = [...new Set([...seeds.map(url => indexed.get(url)).filter(Boolean), ...hits])].filter(({ url }) => {
      const host = new URL(url).hostname
      if (hosts.has(host) && !direct.has(url)) return false
      hosts.add(host)
      return true
    }).slice(0, 3)
    const pages = await Promise.all(links.map(async item => {
      if (item.repository) return [item]
      const [page] = await readPage(item.url, newsWords(item.title), undefined, false, item.site).catch(() => [])
      const source = page || { ...item, title: new URL(item.url).hostname + ' · ' + item.title }
      if (!source.text || (!direct.has(item.url) && !newsMatch(titles, source))) return []
      return [{ url: item.url, title: source.title, text: source.text, time: item.time,
        ...(item.categories && { categories: item.categories }) }]
    }))
    const relevant = pages.flat()
    if (relevant.length || !words.length) return relevant
    const query = [...new Set([...focus, ...words])].slice(0, 7).join(' ')
    return recentPages(query, international, now).then(items => items.filter(s => newsMatch(titles, s))).catch(() => [])
  }
  lookup.expand = expand
  lookup.unavailable = unavailable
  await expand(queries, jobs)
  return lookup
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

export const italianMonths = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' ')

// Dates in publisher paths are hints for discovery only.
function datePaths(claim) {
  const paths = []
  for (const [, day, month, year] of claim.toLowerCase().matchAll(/\b(?:(\d{1,2}) )?([a-z]+) (\d{4})\b/g)) {
    const n = italianMonths.indexOf(month) + 1
    if (!n) continue
    const base = '/' + year + '/' + String(n).padStart(2, '0') + '/'
    paths.push(base)
    if (day) paths.push(base + day.padStart(2, '0') + '/')
  }
  return paths
}

// ANSA requires every search word. Keep the date for ranking the article
// URLs locally. Neither the result headline nor its snippet is evidence.
async function archive(keys) {
  const any = keys.slice(0, 3).join(' ')
  const html = await request(href('https://www.ansa.it/ricerca/ansait/search.shtml', { any, sort: 'score:desc' }))
  const results = byTag(parseDocument(html), 'section').find(s => s.attribs.class === 'search-results')
  if (!results) return []
  return byTag(results, 'h2').flatMap(heading => {
    const path = byTag(heading, 'a')[0]?.attribs.href
    if (!/^\/[\w/]+\/\d{4}\/\d{2}\/\d{2}\/[^/?#]+\.html$/.test(path)) return []
    return publisherUrl('https://www.ansa.it' + path) || []
  })
}

// Stable entries complement live discovery when official records have opaque
// URLs. Only passages read from the publisher at request time can be cited.
const documents = [
  ['Kursk, offensiva ucraina, incursione', 'https://www.osw.waw.pl/en/publikacje/osw-commentary/2025-02-24/year-three-war-russias-hopes-victory-and-a-crisis', 'advanced into kursk oblast', 'kursk'],
  ['Russia, dottrina nucleare, deterrenza', 'https://www.armscontrol.org/act/2024-12/news/russia-revises-nuclear-use-doctrine', 'signed a decree|sovereignty and territorial integrity', 'dottrina'],
  ['Russia, dottrina nucleare', 'https://nucleartransparency.org/country/russia/', 'the current nuclear doctrine', 'russia'],
  ['Lotta evasione fiscale, recupero e riscossione', 'https://temi.camera.it/leg19/temi/19_tl18_accertamento_e_riscossione.html', 'risultati raggiunti'],
  ['Recupero evasione fiscale, Agenzia delle entrate e riscossione', 'https://www.agenziaentrateriscossione.gov.it/it/il-gruppo/lagenzia-comunica/novita/I-risultati-di-Agenzia-delle-entrate-e-Agenzia-delle-entrate-Riscossione/', 'lotta all’evasione'],
  ['Pressione fiscale, imposte e contributi sociali', 'https://www.istat.it/comunicato-stampa/precisazione-sulla-pressione-fiscale/', 'calcolata come rapporto'],
  ['Debito comune, lettera dei nove Paesi europei, marzo 2020', 'https://www.camera.it/leg18/410?idSeduta=0325&tipo=stenografico', 'lettera inviata dai nove'],
  ['Fondo per la ripresa, Macron e Merkel, 18 maggio 2020', 'https://www.elysee.fr/emmanuel-macron/2020/05/18/initiative-franco-allemande-pour-la-relance-europeenne-face-a-la-crise-du-coronavirus', '500 milliards'],
  ['Next Generation EU, proposta della Commissione europea, maggio 2020', 'https://euraxess.ec.europa.eu/worldwide/south-korea/europes-moment-repair-and-prepare-next-generation', 'on 27 may|next generation eu of €750 billion|european commission president ursula von der leyen'],
  ['Next Generation EU, proposta della Commissione, 750 miliardi', 'https://www.camera.it/leg18/410?idSeduta=0358&tipo=stenografico', 'lo scorso 27 maggio'],
  ['Decisione UE sulle risorse proprie, dicembre 2020', 'https://documenti.camera.it/Leg18/Dossier/testi/D20183a_vol_II.htm', 'decisione (UE, Euratom) 2020/2053 del Consiglio del 14 dicembre'],
  ['Recovery Fund, Next Generation EU, accordo e quota italiana', 'https://documenti.camera.it/leg19/resoconti/assemblea/html/sed0110/allegato_b.htm', '209 miliardi'],
  ['PNRR, Parlamento, governo Conte e governo Draghi', 'https://temi.camera.it/leg19/pnrr/pnrrItalia/post/OCD58-14.html?pnrrItalia=pnrrItalia%2FOCD57-2', 'governo conte ii'],
  ['PNRR, criteri di riparto, PIL, disoccupazione, sovvenzioni e prestiti', 'https://documenti.camera.it/leg18/dossier/testi/DFP30.htm', '70% delle sovvenzioni|191,5 miliardi|13 luglio 2021 dal consiglio']
]

async function government(query) {
  const page = await request('https://www.governo.it/it/search/node/' + encodeURIComponent(query))
  return byTag(parseDocument(page), 'h3').flatMap(node => {
    const link = byTag(node, 'a')[0]?.attribs.href
    return link && publisherUrl(link) || []
  }).slice(0, 4)
}

async function readPage(url, words, record, includeLead = false, site) {
  const doc = parseDocument(await request(url, site))
  rememberImage(url, doc, site)
  const title = text(byTag(doc, 'title')[0])
  const main = byTag(doc, 'article')[0] || byTag(doc, 'main')[0] || doc
  const paragraphs = [...byTag(main, 'p'), ...byTag(main, 'li').filter(li => !byTag(li, 'p').length && !byTag(li, 'ul').length)]
    .map(text).filter(p => p.length >= 50 && !/cookie|newsletter|javascript/i.test(p))
  const phrases = record?.[2].toLowerCase().split('|') || []
  const best = paragraphs.map((p, index) => ({
    index, score: relevance(p, words) + 40 * relevance(p, phrases)
  })).sort((a, b) => b.score - a.score).slice(0, 4)
  if (!best[0]?.score) return []
  const indices = best.filter(p => p.score).map(p => p.index)
  // A launch announcement often names the product just once in the lead.
  // Later comparisons repeat its name and can crowd out the actual news.
  if (includeLead && relevance(paragraphs[0], words)) indices.unshift(0)
  const passages = [...new Set([...indices, ...indices.map(index => index + 1)])].flatMap(index => {
    const p = paragraphs[index]
    if (!p) return []
    const anchor = phrases.find(key => p.toLowerCase().includes(key))
    const position = anchor ? p.toLowerCase().indexOf(anchor) : 0
    const period = p.lastIndexOf('. ', position)
    const offset = p.length <= 510 ? 0 : Math.max(period < 0 ? 0 : period + 2, position < 130 ? 0 : p.lastIndexOf(' ', position - 130) + 1)
    const limit = offset + (anchor ? 510 : 900)
    const end = p.lastIndexOf('. ', limit)
    const cut = end > position + (anchor?.length || 0) ? end + 1 : p.lastIndexOf(' ', limit)
    return [p.slice(offset, p.length > limit && cut > position ? cut : limit)]
  })
  const timestamp = byTag(doc, 'meta').find(m => ['article:published_time', 'datePublished', 'pubdate'].includes(m.attribs.property || m.attribs.name))
  const time = Date.parse(timestamp?.attribs.content || byTag(main, 'time')[0]?.attribs.datetime)
  const label = record?.[0] || title
  return [{ title: (new URL(url).hostname + ' · ' + label).slice(0, 180), url, ...(time && { time }),
    text: passages.join(' […] ').slice(0, 2400), kind: 'pagina' }]
}

function selectSources(items, words, indexed) {
  const seen = new Set()
  const sources = []
  let characters = 0
  // Preserve direct documents in a large pool of abstracts. Citation counts
  // only break ties among similarly relevant studies.
  const ranked = items.map(s => {
    const priority = s.kind === 'tabella ISTAT' ? 40 : indexed.has(s.url) ? 15 : 0
    const matches = relevance(s.title + ' ' + s.text, words)
    return { ...s, matches, score: priority + relevance(s.title, words) * 2 + relevance(s.text, words) }
  }).filter(s => indexed.has(s.url) || s.kind === 'tabella ISTAT' || s.matches >= Math.min(2, words.length))
    .sort((a, b) => b.score - a.score || (b.citations || 0) - (a.citations || 0))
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

export async function search(args, lines = [], claim = '') {
  const query = terms(args?.query)
  const topic = terms(args?.topic)
  if (!query || !topic) throw new AppError(502, 'Ricerca non riuscita. Riprova.')
  const generic = ['economy', 'policy', 'space', 'health', 'other'].includes(topic.toLowerCase())
  const words = keywords(generic ? query : query + ' ' + topic)
  // The full statement is for local matching only. External services receive
  // the prepared search keywords or a fixed series name.
  const focus = claim ? keywords(claim) : keywords(lines.map(([, t]) => t).join(' '))
    .filter(w => w.length >= 5 || /^\d+$/.test(w)).slice(0, 100)
  const subjects = new Set([...words, ...focus])
  const records = documents.map(record => {
    const tags = keywords(record[0]).filter(w => !/^\d+$/.test(w))
    const acronym = record[0].match(/\b[A-Z]{4,}\b/)?.[0].toLowerCase()
    const score = tags.filter(w => subjects.has(w)).length + Number(subjects.has(acronym))
    return { record, score }
  }).filter(({ record, score }) => score >= 2 && (!record[3] || subjects.has(record[3])))
    .sort((a, b) => b.score - a.score).slice(0, 4)
  const jobs = [web(query), references('it', query), headlines(words)]
  const keys = keywords(query).filter(w => !italianMonths.includes(w) && !/^(?:\d+|nuov[oaie]|dichiarazion[ei])$/.test(w))
  if (keys.length >= 2) jobs.push(archive(keys))
  if (!generic) jobs.push(references('en', topic), openAlex(topic), crossref(topic))
  for (const release of releases) {
    if (release.match.test(query + ' ' + topic + ' ' + claim)) jobs.push(istatSeries(release))
  }
  if (args.area === 'health') jobs.push(pubmed(topic))
  if (args.area === 'economy' || args.area === 'policy') {
    if (!generic) jobs.push(worldBank(topic), euData(topic))
    jobs.push(government(query), agency('www.istat.it', query),
      headlines(words, args.area === 'economy' ? 'economia' : 'politica'))
  }
  if (args.area === 'space') jobs.push(agency('science.nasa.gov', topic))
  const results = await Promise.allSettled(jobs)
  const hits = results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
  const indexed = new Map()
  for (const { record } of records) {
    const url = publisherUrl(record[1])
    if (url) indexed.set(url, record)
  }
  const dates = datePaths(claim || query)
  const rank = url => relevance(url, words) + 3 * relevance(url, dates)
  const links = [...new Set(hits.filter(h => typeof h === 'string' && !indexed.has(h)))]
    .sort((a, b) => rank(b) - rank(a))
  const hosts = new Map()
  const pages = links.filter(link => {
    const host = new URL(link).hostname
    hosts.set(host, (hosts.get(host) || 0) + 1)
    return hosts.get(host) <= 2
  }).slice(0, 7 - indexed.size)
  const passages = await Promise.allSettled([...indexed.keys(), ...pages].map(link =>
    readPage(link, [...words, ...focus], indexed.get(link))))
  if ([...results, ...passages].every(r => r.status === 'rejected')) {
    throw new AppError(502, 'Ricerca web non disponibile. Riprova tra poco.')
  }
  const items = hits.filter(h => typeof h === 'object')
  return selectSources(items.concat(passages.flatMap(r => r.status === 'fulfilled' ? r.value : [])), words, indexed)
}
