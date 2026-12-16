// Both NVIDIA and the reading endpoint use UTF-8 server-sent events over POST.
export async function* eventData(body) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let fields = []
  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = lines.pop()
      if (done) lines.push(buffer, '')
      for (let line of lines) {
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.startsWith('data:')) fields.push(line.slice(5).replace(/^ /, ''))
        if (!line && fields.length) {
          yield fields.join('\n')
          fields = []
        }
      }
      if (done) break
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function readUpdates(response, update) {
  for await (const data of eventData(response.body)) {
    const event = JSON.parse(data)
    if (event.type === 'done') return event.result
    if (event.type === 'error') throw Object.assign(new Error(event.message), { code: event.code, status: event.status })
    update(event)
  }
  throw new Error('Risposta interrotta.')
}
