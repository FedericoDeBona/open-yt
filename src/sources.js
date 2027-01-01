import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { parseDocument, DomUtils } from 'htmlparser2'
import { AppError } from './state.js'
import { readTable } from './istat.js'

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

async function request(url) {
  const bytes = await download(url)
  const legacy = /charset=["']?(?:windows-1252|iso-8859-1)/i.test(bytes.toString('ascii', 0, 2048))
  return legacy ? new TextDecoder('windows-1252').decode(bytes) : bytes.toString('utf8')
}

const imageHosts = new Map([
  ['openai.com', 'images.ctfassets.net'],
  ['www.anthropic.com', 'assets.claude.com'],
  ['www.tgcom24.mediaset.it', 'img-prod.tgcom24.mediaset.it'],
  ['www.theguardian.com', 'i.guim.co.uk'],
  ['www.bbc.com', 'ichef.bbci.co.uk'],
  ['www.bbc.co.uk', 'ichef.bbci.co.uk']
])

function publisherImage(page, value) {
  const url = value && URL.parse(value, page)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      (url.hostname !== page.hostname && url.hostname !== imageHosts.get(page.hostname)) ||
      /(?:logo|favicon|placeholder|default[-_]image|\.svg\b)/i.test(url.pathname)) return
  return url.href
}

function articlePicture(article, html) {
  const page = URL.parse(publisherUrl(article))
  if (!page) return
  const document = parseDocument(html)
  const tags = byTag(document, 'meta').map(m => m.attribs)
  const meta = name => tags.find(t => (t.property || t.name) === name)?.content
  for (const name of ['og:image', 'twitter:image', 'twitter:image:src']) {
    const image = publisherImage(page, meta(name))
    if (!image) continue
    const caption = meta(name.startsWith('og') ? 'og:image:alt' : 'twitter:image:alt') ||
      text(DomUtils.getElementById('article-main-image-caption', document))
    return { image, caption: clean(caption).slice(0, 240) }
  }
}

export function articlePhotoUrl(article, html) {
  return articlePicture(article, html)?.image
}

export function commonsThumbnail(value) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(url.hostname) ||
      !/^\/wikipedia\/commons\/thumb\/[a-f0-9]\/[a-f0-9]{2}\/[^/]+\/[^/]+\.(?:png|jpe?g|webp)$/i.test(url.pathname)) return
  return url.href
}

export async function pageImages(titles, english = false) {
  const endpoint = english ? 'https://en.wikipedia.org/w/api.php' : 'https://it.wikipedia.org/w/api.php'
  return json(endpoint, {
    action: 'query', titles: titles.join('|'), redirects: 1,
    ...(english ? { prop: 'pageimages' } : { prop: 'pageimages|langlinks', lllang: 'en', lllimit: 'max' }),
    piprop: 'thumbnail|name', pilicense: 'free', pithumbsize: 1280, format: 'json', formatversion: 2
  })
}

export async function articlePhoto(article, image) {
  const page = publisherUrl(article)
  const url = page ? (image ? publisherImage(new URL(page), image) : articlePhotoUrl(page, await request(page)))
    : commonsThumbnail(image)
  if (!url) return
  const bytes = await download(url, 4 * 1024 * 1024)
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

async function web(query, accept = publisherUrl) {
  const html = await request(href('https://html.duckduckgo.com/html/', { q: query }))
  return parseResults(html).flatMap(item => accept(item.url) || [])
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

async function readPage(url, words, record, html) {
  const doc = parseDocument(html ?? await request(url))
  const title = text(byTag(doc, 'title')[0])
  const articles = byTag(doc, 'article')
  const main = articles.find(a => a.attribs.class === 'detail-article') || articles[0] || byTag(doc, 'main')[0] || doc
  const abstracts = new URL(url).hostname === 'arxiv.org'
    ? byTag(doc, 'blockquote').filter(el => el.attribs.class?.split(/\s+/).includes('abstract')) : []
  const paragraphs = [...abstracts, ...byTag(main, 'p'), ...byTag(main, 'li').filter(li => !byTag(li, 'p').length && !byTag(li, 'ul').length)]
    .map(text).filter(p => p.length >= 50 && !/cookie|newsletter|javascript/i.test(p))
  const phrases = record?.[2].toLowerCase().split('|') || []
  const best = paragraphs.map((p, index) => ({
    index, score: relevance(p, words) + 40 * relevance(p, phrases)
  })).sort((a, b) => b.score - a.score).slice(0, 4)
  if (!best[0]?.score) return []
  const indices = best.filter(p => p.score).map(p => p.index)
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
  const label = record?.[0] || title
  return [{ title: (new URL(url).hostname + ' · ' + label).slice(0, 180), url,
    text: passages.join(' […] ').slice(0, 2400), kind: 'pagina' }]
}

// These indexes are consulted only for a specific claim from a selected
// channel. A headline can locate a page but never serves as evidence.
let bulletin
async function reportingLinks(feeds = [
    'https://www.rainews.it/rss/tutti',
    ...['cronaca', 'politica', 'economia', 'mondo', 'sport', 'cultura', 'tecnologia'].map(s => 'https://www.ansa.it/sito/notizie/' + s + '/' + s + '_rss.xml'),
    ...['cronaca', 'politica', 'mondo', 'economia'].map(s => 'https://tg24.sky.it/rss/tg24_flipboard.' + s + '.xml')
  ]) {
  const results = await Promise.allSettled(feeds.map(async url => {
    const rows = byTag(parseDocument(await request(url), { xmlMode: true }), 'item')
    return rows.flatMap(row => {
      const url = publisherUrl(text(byTag(row, 'link')[0])) || publisherUrl(text(byTag(row, 'guid')[0]))
      if (!url || url.includes('/video/')) return []
      const media = [...byTag(row, 'media:content'), ...byTag(row, 'enclosure'), ...byTag(row, 'media:thumbnail')]
        .filter(m => (!m.attribs.type || m.attribs.type.startsWith('image/')) && (!m.attribs.medium || m.attribs.medium === 'image'))
        .filter(m => !m.attribs.width || Number(m.attribs.width) >= 640)
        .sort((a, b) => Number(b.attribs.width || 0) - Number(a.attribs.width || 0))
      const image = media.map(m => publisherImage(new URL(url), m.attribs.url)).find(Boolean)
      const caption = text(byTag(row, 'media:title')[0]).slice(0, 240)
      return [{ url, image, caption, title: text(byTag(row, 'title')[0]), date: Date.parse(text(byTag(row, 'pubDate')[0])) }]
    })
  }))
  return results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
}

export function reportDate(url, date, published) {
  const path = new URL(url).pathname.match(/\/(20\d\d)\/(\d\d)\/(\d\d)(?:\/|$)/)
  const time = path ? Date.parse(path.slice(1).join('-')) : date
  if (Number.isFinite(time) && Math.abs(time - published) <= 7 * 86400000 && time <= Date.now()) {
    return new Date(time).toISOString().slice(0, 10)
  }
}

function currentBulletin() {
  if (!bulletin || Date.now() >= bulletin.until) bulletin = { until: Date.now() + 600000, result: reportingLinks() }
  return bulletin
}

// Use publisher feeds for images independently of evidence. A geographic
// name alone cannot identify a photograph of the event.
export function photoScore(title, headline) {
  const tokens = value => new Set(keywords(value.replace(/\bstati uniti\b/gi, 'USA').normalize('NFD').replace(/\p{M}/gu, ''))
    .filter(w => !/^(?:con|per|tra|gli|alla|dalla|dai|dei|degli|del\w*|nell\w*|sul\w*|una|uno|dopo|prima|come|anche|che|sono|sara|contro|nuov\w*|dove|senza|anni|oggi|ultim\w*|notizi\w*|aggiornamenti|live|diretta)$/.test(w)))
  const terms = tokens(title), words = tokens(headline)
  const shared = [...terms].filter(w => words.has(w) &&
    !/^(?:\d+|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|anno|uomo|donna|morto|morta|trovato|trovata)$/.test(w))
  if (shared.length < 2 || !shared.some(w => w.length >= 5)) return 0
  return shared.length ** 2 / (terms.size * words.size)
}

export async function publisherCovers(articles, used) {
  const news = currentBulletin()
  news.world ??= reportingLinks(['https://www.rainews.it/rss/cronaca', 'https://www.rainews.it/rss/esteri',
    'https://www.tgcom24.mediaset.it/rss/cronaca.xml', 'https://www.tgcom24.mediaset.it/rss/mondo.xml',
    'https://feeds.bbci.co.uk/news/world/rss.xml',
    'https://www.theguardian.com/world/rss', 'https://www.theguardian.com/technology/rss'])
  const rows = [...new Map((await Promise.all([news.result, news.world])).flat().map(r => [r.url, r])).values()]
  const results = []
  const jobs = []
  for (const [i, article] of articles.entries()) {
    const matches = rows.map(row => ({ row, score: photoScore(article.title, row.title + ' ' + row.caption) }))
      .filter(({ row, score }) => score && reportDate(row.url, row.date, article.published))
      .sort((a, b) => b.score - a.score)
    if (matches.length) jobs.push({ i, matches })
  }
  const pages = new Map()
  async function worker() {
    while (jobs.length) {
      const { i, matches } = jobs.shift()
      const options = results[i] = []
      for (const { row: { url, image, title, caption } } of matches.slice(0, 5)) {
        if (!image && !pages.has(url)) pages.set(url, request(url).then(html => articlePicture(url, html)).catch(() => undefined))
        const picture = image ? { image, caption } : await pages.get(url)
        if (!picture || used.has(picture.image) || options.some(p => p.image === picture.image)) continue
        options.push({ page: url, ...picture, context: true, headline: title })
        if (options.length === 3) break
      }
    }
  }
  await Promise.all([worker(), worker()])
  return results
}

// Search results and links in a description are discovery hints only.
// They never become citations until we read a matching passage on the
// publisher's site. Keep project pages separate from the photo proxy.
const referencesOnly = new Set((
  'arxiv.org github.com huggingface.co research.meta.ai ai.meta.com mistral.ai seed.bytedance.com ' +
  'www.aljazeera.com www.economist.com www.lemonde.fr www.france24.com www.politico.eu time.com ' +
  'www.internazionale.it www.repubblica.it www.corriere.it it.euronews.com www.euronews.com ' +
  'www.ilfoglio.it www.lastampa.it www.ilfattoquotidiano.it www.ilmanifesto.it www.wired.com ' +
  'www.open.online www.ilmessaggero.it www.rsi.ch ilmanifesto.it www.avvenire.it www.agi.it ' +
  'www.theverge.com techcrunch.com arstechnica.com www.technologyreview.com'
).split(' '))

// Project sites often link a PDF. Fetch only arXiv's canonical HTML
// abstract, never a PDF, arbitrary outbound link or redirect.
function abstractUrl(value) {
  const url = URL.parse(value)
  if (url?.origin !== 'https://arxiv.org' || url.username || url.password) return
  const match = url.pathname.match(/^\/(?:pdf|abs|html)\/(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$/)
  if (match) return 'https://arxiv.org/abs/' + match[1]
}

function referenceUrl(value) {
  const abstract = abstractUrl(value)
  if (abstract) return abstract
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      /\.(pdf|jpe?g|png|mp4|zip)$/i.test(url.pathname)) return
  const project = /^[a-z0-9-]+\.github\.io$/.test(url.hostname)
  if (!publisherUrl(value) && !referencesOnly.has(url.hostname) && !project) return
  url.hash = ''
  return url.href
}

function declaredLinks({ description = '', descriptionLinks = [] }) {
  const rows = []
  const links = descriptionLinks.length ? descriptionLinks :
    [...description.matchAll(/https:\/\/[^\s<>"']+/g)].map(m => ({ href: m[0], start: m.index }))
  for (const { href, start } of links) {
    const link = referenceUrl(href)
    if (!link) continue
    const page = new URL(link)
    page.search = ''
    const label = description.slice(description.lastIndexOf('\n', start) + 1, start)
    rows.push({ url: page.href, title: label })
  }
  return rows
}

async function newsSearch(query, language) {
  const xml = await request(href('https://www.bing.com/news/search', {
    format: 'rss', q: query, setlang: language, cc: language === 'it' ? 'IT' : 'US'
  }))
  return byTag(parseDocument(xml, { xmlMode: true }), 'item').flatMap(row => {
    const link = URL.parse(text(byTag(row, 'link')[0]))
    if (!link) return []
    const target = link.hostname === 'www.bing.com' ? link.searchParams.get('url') : link.href
    const url = referenceUrl(target)
    return url ? [{ url, title: text(byTag(row, 'title')[0]), date: Date.parse(text(byTag(row, 'pubDate')[0])) }] : []
  })
}

function documentDate(html) {
  const meta = byTag(parseDocument(html), 'meta').find(({ attribs }) =>
    ['article:published_time', 'datePublished', 'date', 'citation_date'].includes(attribs.property || attribs.itemprop || attribs.name))
  return Date.parse(meta?.attribs.content)
}

export function reportLookup(published, onImage, description) {
  const pages = new Map()
  let declared
  return async ({ query, topic, chapter }, lines, claim) => {
    const bulletin = currentBulletin()
    const keys = keywords(terms(query))
    const english = keywords(terms(topic))
    const name = chapter && clean(claim).toLowerCase().includes(chapter.toLowerCase()) ? chapter : ''
    const words = [...new Set([...keys, ...keywords(claim), ...english, ...keywords(name)])]
    declared ??= description ? Promise.resolve().then(description).then(declaredLinks).catch(() => []) : []
    const results = await Promise.allSettled([
      bulletin.result, archive(keys.slice(0, 2)), web(terms(query), referenceUrl),
      newsSearch(terms(query), 'it'), newsSearch(terms(topic), 'en'), declared, web(terms(topic), referenceUrl)
    ])
    const [feed, articles, links, domestic, abroad, direct, international] = results.map(r => r.status === 'fulfilled' ? r.value : [])
    const ranked = new Map()
    function add(row, score, day) {
      const current = ranked.get(row.url)
      if (!current || current.score < score) ranked.set(row.url, { ...row, score, day })
    }
    const score = label => {
      const tokens = new Set(keywords(label))
      const hits = list => list.filter(word => tokens.has(word)).length
      return hits(keys) * 2 + hits(english) * 2 + hits(words)
    }
    // Restrict rolling headlines to the event window. Explicit references
    // and targeted searches may instead document research or older facts.
    for (const row of [...feed, ...articles.map(url => ({ url, title: '' }))]) {
      const day = reportDate(row.url, row.date, published)
      const weight = score(row.title + ' ' + new URL(row.url).pathname)
      if (day && weight >= 3) add(row, weight, day)
    }
    const named = row => !!name && clean(row.title).toLowerCase() === name.toLowerCase()
    const matches = links.concat(international).map(url => ({ url, title: '' }))
    for (const row of [...domestic, ...abroad, ...matches, ...direct]) {
      const weight = score(row.title + ' ' + new URL(row.url).pathname)
      if (row.date > Date.now() || (!named(row) && weight < 3)) continue
      add(row, weight, reportDate(row.url, row.date, published))
    }
    const declaredUrls = new Set(direct.map(row => row.url))
    const best = [...ranked.values()].sort((a, b) => Number(named(b)) - Number(named(a)) ||
      b.score - a.score || Number(declaredUrls.has(b.url)) - Number(declaredUrls.has(a.url)))
    const studies = new Set()
    const read = async ({ url, day, date }, follow) => {
      if (!pages.has(url)) pages.set(url, request(url).then(html => deflateRawSync(html, { level: 1 })).catch(() => null))
      const packed = await pages.get(url)
      if (!packed) return []
      const html = inflateRawSync(packed).toString()
      const path = new URL(url).pathname.match(/\/(20\d\d)\/(\d\d)\/(\d\d)(?:\/|$)/)
      const time = path ? Date.parse(path.slice(1).join('-')) : Number.isFinite(date) ? date : documentDate(html)
      if (time > Date.now()) return []
      if (follow && declaredUrls.has(url) && new URL(url).hostname !== 'arxiv.org') {
        for (const link of byTag(parseDocument(html), 'a')) {
          const article = abstractUrl(link.attribs.href)
          if (article) studies.add(article)
        }
      }
      const [source] = await readPage(url, words, undefined, html)
      if (!source || relevance(source.text, words) < 2) return []
      if (onImage && day && publisherUrl(url)) {
        const image = articlePhotoUrl(url, html)
        if (image) onImage(url, image)
      }
      const when = Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : 'Data non indicata'
      const origin = declaredUrls.has(url) ? 'Fonte indicata dal canale · ' : studies.has(url) ? 'Studio citato dal progetto · ' : ''
      return [{ ...source, title: origin + when + ' · ' + source.title }]
    }
    // A paywall or empty page should not consume a document slot.
    const documents = []
    while (best.length && documents.length < 5) {
      const found = await Promise.all(best.splice(0, 5 - documents.length).map(row => read(row, true)))
      documents.push(...found.flat())
    }
    const abstracts = [...studies].filter(url => !documents.some(doc => doc.url === url))
    while (abstracts.length) {
      const found = await Promise.all(abstracts.splice(0, 5).map(url => read({ url }, false)))
      documents.push(...found.flat())
    }
    return documents
  }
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
