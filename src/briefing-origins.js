// Attribution is specific to the report. Require literal source evidence
// next to the timestamp, regardless of language, outlet or channel ID.
const normalize = text => text.replace(/\s+/gu, ' ').trim()
const key = name => normalize(name).toLowerCase()

export function reportingOrigin(row, lines) {
  const { kind, name, proof } = row.origin || {}
  if (typeof proof !== 'string' || !proof.trim() || /https?:|www\./i.test(proof)) return
  const near = lines.filter(([time]) => time >= row.start - 30 && time <= row.start + 45)
  const quote = normalize(proof)
  if (!normalize(near.map(([, text]) => text).join(' ')).includes(quote)) return
  if (kind === 'direct' && quote.includes(' ') && !name) return 'direct'
  if (kind !== 'agency' || typeof name !== 'string' || !name.trim()) return
  const agency = normalize(name)
  const pos = quote.indexOf(agency)
  if (pos < 0 || !/\p{L}/u.test(quote.replace(agency, '')) || key(agency) === 'direct') return
  if (/\p{L}$/u.test(quote.slice(0, pos)) || /^\p{L}/u.test(quote.slice(pos + agency.length))) return
  return agency
}

// Match a wire's own publication to a syndication only when its name
// has actually been attributed in this event.
export function agencyLookup(parts) {
  const sources = new Map()
  for (const { origin } of parts) {
    if (origin && origin !== 'direct') sources.set(key(origin), origin)
  }
  return (part, video) => sources.get(key(part.origin && part.origin !== 'direct' ? part.origin : video?.channelName || ''))
}

export function describeOrigins(parts, videos) {
  const sources = new Map()
  const outlets = new Set()
  const agencyOf = agencyLookup(parts)
  for (const part of parts) {
    const channel = videos.get(part.videoId)?.channelId
    if (!channel) continue
    outlets.add(channel)
    part.origin = agencyOf(part, videos.get(part.videoId)) || part.origin
    if (!part.origin) continue
    if (!sources.has(part.origin)) sources.set(part.origin, new Set())
    sources.get(part.origin).add(channel)
  }
  for (const part of parts) {
    if (!part.origin) {
      if (outlets.size > 1) part.provenance = 'Indipendenza della fonte non verificata'
      continue
    }
    const multiple = sources.get(part.origin)?.size > 1
    if (part.origin === 'direct') {
      part.provenance = multiple ? 'Raccolta indipendente dichiarata da più redazioni' : 'Raccolta diretta dichiarata'
    } else {
      part.provenance = (multiple ? 'Agenzia in comune · ' : 'Agenzia · ') + part.origin
    }
  }
}
