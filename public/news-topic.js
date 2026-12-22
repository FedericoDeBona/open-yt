export const promptLimit = 2000
export const siteLimit = 5

// Only the user's own text can opt a tag into extra publishers. Keep their
// addresses out of the search terms and the automatic tab name.
const domain = /(?<![\p{L}\d_.@/-])(?:https?:\/\/)?((?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63})\/?(?=[.,;!)]?(?:\s|$)|[,;])/giu

export function topicSites(prompt) {
  const sites = new Map(), excluded = new Set()
  const text = prompt.replace(domain, (match, raw, offset) => {
    const host = raw.toLowerCase()
    const key = host.replace(/^www\./, '')
    const clause = prompt.slice(0, offset).split(/[,;\n]/).at(-1)
    // Dotted names such as Node.js can also be the topic itself.
    const requested = /\b(?:cerca|qui|su|sul|sito|da|fonti|fonte|includi|consulta)\b/i.test(clause)
    if (!/^(?:www\.|https?:)/i.test(match) && (host.endsWith('.js') || (!requested && (clause.trim() || !offset)))) return match
    if (/\b(?:escludi|evita|senza|ignora|non cercare|exclude)\b/i.test(clause)) {
      excluded.add(key)
      return key
    }
    sites.set(key, host)
    return '\0'
  })
  for (const key of excluded) sites.delete(key)
  const interests = sites.size || excluded.size ? text.replace(/(?:\b(?:cerca|cercare|anche|qui|su|sul|sito|da|fonte|fonti|includi|consulta):?\s+)*\0[.!]?/gi, '')
    .replace(/([,;])\s*[,;]+/g, '$1').replace(/^[,;\s]+|[,;\s]+$/g, '').trim() : prompt
  return { sites: [...sites.values()], interests }
}

// Derive a short tab label without asking a model to rename the user's tags.
export function topicName(text) {
  const first = topicSites(text).interests.trim().split(/[,;\n]|[.!?](?=\s|$)/, 1)[0].replace(/\s+/g, ' ')
  return first.length <= 40 ? first : first.slice(0, 40).replace(/\s+\S*$/, '')
}

export function topicTheme(text) {
  if (/\b(?:ia|llms?|intelligenza artificiale|artificial intelligence|ai news)\b/i.test(text) || /\bAI\b/.test(text)) return 'IA'
  if (/\b(?:videogiochi|videogames?|video games|gaming|games|giochi)\b/i.test(text)) return 'Videogiochi'
  if (/\b(?:cinema|film|movies|serie tv|tv shows|cortometraggi)\b/i.test(text)) return 'Cinema e TV'
  return /\bai\b/i.test(text) ? 'IA' : ''
}
