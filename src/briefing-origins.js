// An attribution concerns one report, not a publisher's general reputation.
// Keep only the canonical agency or the evidence type, never raw subtitles.
const agencies = [
  ['Reuters', /\breuters\b/i],
  ['Associated Press', /\bassociated press\b/i],
  ['Associated Press', /\bAP\b/],
  ['AFP', /\bagence france[- ]presse\b|\bAFP\b/i],
  ['ANSA', /\bansa\b/i],
  ['EFE', /\bEFE\b/],
  ['DPA', /\bDPA\b/],
  ['TASS', /\btass\b/i],
  ['Xinhua', /\bxinhua\b/i],
  ['Anadolu', /\banadolu\b/i]
]
const attributed = /\b(secondo|riporta|riferisce|riferito|scrive|citando|agenzia|dispaccio|reported|reports|reporting by|according to|citing|via|told|news agency|witnesses? (?:told|said))\b/i
const firsthand = /\b(nostr[aoie] (?:inviat|corrispondent|reporter|redazione|troupe)|abbiamo (?:verificato|assistito|visto|intervistato)|our (?:correspondent|reporter|crew|team)|we (?:witnessed|verified|saw|interviewed))/
const normalize = text => text.replace(/\s+/gu, ' ').trim()

export function reportingOrigin(row, lines) {
  if (typeof row.origin !== 'string' || !row.origin.trim()) return
  const proof = normalize(row.origin)
  const near = lines.filter(([time]) => time >= row.start - 30 && time <= row.start + 45)
  if (!normalize(near.map(([, text]) => text).join(' ')).includes(proof)) return
  const matches = new Set(agencies.filter(([, pattern]) => pattern.test(proof)).map(([name]) => name))
  if (matches.size === 1 && attributed.test(proof)) return [...matches][0]
  if (!matches.size && firsthand.test(proof.toLowerCase())) return 'direct'
}

export function agencyOf(part, channel) {
  if (part.origin && part.origin !== 'direct') return part.origin
  if (channel === 'UChqUTb7kYRX8-EiaN3XFrSQ') return 'Reuters'
}

export function describeOrigins(parts, videos) {
  const sources = new Map()
  const outlets = new Set()
  for (const part of parts) {
    const channel = videos.get(part.videoId)?.channelId
    if (!channel) continue
    outlets.add(channel)
    // A Reuters publication and a syndication of that same wire are one origin.
    part.origin = agencyOf(part, channel) || part.origin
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
