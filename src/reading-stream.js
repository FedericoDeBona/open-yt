// The model emits one JSON object. Only publish complete public fields, even
// when a chunk ends in the middle of a string, a pending search plan or a UTF escape.
function parse(text) {
  try { return JSON.parse(text) } catch { return null }
}

const withoutFence = text => text.replace(/^\s*```(?:json)?\s*/i, '')

export function guideUpdates(onRating, onOverview, onTopic) {
  let offset = 0, rated = false, summarized = false, count = 0
  return text => {
    const json = withoutFence(text)
    // Try closing only the surrounding containers, never a partial field.
    // The public part of a topic is ready as soon as its moments array closes.
    for (let i = offset; i < json.length; i++) {
      if (!summarized && json[i] === ',') {
        const overview = parse(json.slice(0, i) + '}')?.overview
        if (typeof overview === 'string') {
          summarized = true
          onOverview(overview)
        }
      }
      if (json[i] !== ']' && json[i] !== '}') continue
      const prefix = json.slice(0, i + 1)
      if (!rated && json[i] === '}') {
        const rating = parse(prefix + '}')?.clickbait
        if (rating) {
          rated = true
          onRating(rating)
          continue
        }
      }
      const topics = parse(prefix + (json[i] === ']' ? '}]}' : ']}'))?.topics
      if (!Array.isArray(topics) || topics.length <= count) continue
      const topic = topics.at(-1)
      if (!topic?.title || !topic.summary || !Array.isArray(topic.moments)) continue
      count = topics.length
      onTopic(topic)
    }
    offset = json.length
  }
}

export function answerUpdates(emit, sourceIds) {
  let sent = ''
  return text => {
    // Stream only after the model chose the video or cited a retrieved source.
    const json = withoutFence(text)
    const prefix = sourceIds
      ? json.match(/^\s*\{\s*"sources"\s*:\s*(\[[^\]]*\])\s*,/)
      : json.match(/^\s*\{\s*"mode"\s*:\s*"video"\s*,/)
    if (!prefix) return
    if (sourceIds && !parse(prefix[1])?.some(id => sourceIds.includes(id))) return
    const value = json.slice(prefix[0].length).match(/^\s*"answer"\s*:\s*"((?:[^"\\]|\\.)*)/s)?.[1]
    if (!value) return
    const answer = parse('"' + value + '"')?.trimStart().slice(0, 4000)
    if (!answer || answer.length <= sent.length || !answer.startsWith(sent) || /[\uD800-\uDBFF]$/.test(answer)) return
    emit({ type: 'answer', delta: answer.slice(sent.length) })
    sent = answer
  }
}
