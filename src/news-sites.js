import { lookup } from 'node:dns'
import { get } from 'node:https'
import { BlockList, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { parseDocument, DomUtils } from 'htmlparser2'

// User-selected sites are scoped to this tag. Never extend the global list
// of destinations accepted from search engines or video descriptions.
function validSite(host) {
  return typeof host === 'string' && host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) &&
    !/\.(?:localhost|local|internal|home|lan|arpa|invalid|onion|test)$/.test(host)
}

export function siteAddress(value) {
  if (typeof value !== 'string' || !value.trim() || /[\s\\@?#]|\d{6}/.test(value.trim())) return
  const url = URL.parse('https://' + value.trim().replace(/^https?:\/\//i, ''))
  if (!url || url.port || !validSite(url.hostname) || url.href.length > 400) return
  return url.href
}

const bare = host => host.replace(/^www\./, '')
export function siteUrl(host, value, base) {
  if (!validSite(host) || !value || value.length > 2048) return
  const url = URL.parse(value, base)
  if (url?.protocol !== 'https:' || url.username || url.password || url.port ||
      bare(url.hostname) !== bare(host) || !validSite(url.hostname)) return
  url.hash = ''
  return url.href
}

const blocked = new BlockList()
for (const subnet of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3']) {
  const [address, bits] = subnet.split('/')
  blocked.addSubnet(address, Number(bits))
}
for (const item of Object.values(networkInterfaces()).flat()) {
  if (item.family === 'IPv4') blocked.addAddress(item.address)
}

export const publicAddress = ip => isIPv4(ip) && !blocked.check(ip)

// Validate the address inside the socket lookup, so the connection cannot
// resolve a different address later. Keep TLS hostname verification on.
function publicLookup(name, options, done) {
  lookup(name, { family: 4, all: true }, (error, records) => {
    if (error || !records.length || !records.every(r => publicAddress(r.address))) {
      return done(new Error('Unavailable public address'))
    }
    done(null, records[0].address, 4)
  })
}

export async function siteDownload(host, value, max = 1500000, signal = AbortSignal.timeout(6500)) {
  let url = siteUrl(host, value)
  for (let i = 0; url && i < 3; i++) {
    const res = await new Promise((resolve, reject) => {
      get(url, { agent: false, family: 4, lookup: publicLookup, signal,
        headers: { 'User-Agent': 'NanniTube/0.1 (https://github.com/FedericoDeBona/open-yt)' }
      }, resolve).on('error', reject)
    })
    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      res.destroy()
      url = siteUrl(host, res.headers.location, url)
      continue
    }
    if (res.statusCode !== 200 || Number(res.headers['content-length']) > max) {
      res.destroy()
      break
    }
    const chunks = []
    let size = 0
    for await (const chunk of res) {
      size += chunk.length
      if (size > max) throw new Error('Source too large')
      chunks.push(chunk)
    }
    return { url, bytes: Buffer.concat(chunks) }
  }
  throw new Error('Source unavailable')
}

export async function siteFeed(address, download = siteDownload) {
  const root = siteAddress(address)
  if (!root) throw new Error('Invalid publisher')
  const host = new URL(root).hostname
  const signal = AbortSignal.timeout(10000)
  const load = url => download(host, url, 1500000, signal).catch(() => null)
  const home = await load(root)
  const base = home?.url || root
  const html = home?.bytes.toString('utf8') || ''
  const feed = /<(?:rss|feed|rdf:RDF)(?=\s|>)/i
  if (feed.test(html)) return { xml: html, base }
  const doc = parseDocument(html)
  const links = DomUtils.getElementsByTagName('link', doc)
  const advertised = links.map(link => link.attribs).filter(a =>
    /\balternate\b/i.test(a.rel) && /(?:rss|atom)\+xml/i.test(a.type) &&
    !/comment/i.test(a.href + ' ' + a.title)).map(a => a.href)
  const urls = new Set([...advertised, '/feed/', '/rss.xml'].map(link => siteUrl(host, link, base)).filter(Boolean))
  for (const url of [...urls].slice(0, 3)) {
    if (signal.aborted) break
    const response = await load(url)
    const xml = response?.bytes.toString('utf8')
    if (xml && feed.test(xml)) return { xml, base: response.url }
  }
  const cards = DomUtils.getElementsByTagName('article', doc)
  if (cards.length) return { cards, base }
  throw new Error('Feed unavailable')
}
