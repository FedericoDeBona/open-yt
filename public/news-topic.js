export const promptLimit = 2000

// Derive a short tab label without asking a model to rename the user's tags.
export function topicName(text) {
  const first = text.trim().split(/[,;\n]|[.!?](?=\s|$)/, 1)[0].replace(/\s+/g, ' ')
  return first.length <= 40 ? first : first.slice(0, 40).replace(/\s+\S*$/, '')
}

export function topicTheme(text) {
  if (/\b(?:ia|llms?|intelligenza artificiale|artificial intelligence|ai news)\b/i.test(text) || /\bAI\b/.test(text)) return 'IA'
  if (/\b(?:videogiochi|videogames?|video games|gaming|games|giochi)\b/i.test(text)) return 'Videogiochi'
  if (/\b(?:cinema|film|movies|serie tv|tv shows|cortometraggi)\b/i.test(text)) return 'Cinema e TV'
  return /\bai\b/i.test(text) ? 'IA' : ''
}
