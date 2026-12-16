import { AppError } from './state.js'
import { eventData } from '../public/stream.js'

async function streamedContent(response, onText) {
  let text = ''
  for await (const data of eventData(response.body)) {
    if (data === '[DONE]') return text
    const chunk = JSON.parse(data)
    const choice = chunk.choices?.[0]
    if (chunk.error || choice?.finish_reason === 'length') throw new Error()
    if (choice?.delta?.content) {
      text += choice.delta.content
      if (text.length > 200000) throw new Error()
      onText(text)
    }
    if (choice?.finish_reason === 'stop') return text
  }
  throw new Error('Incomplete stream')
}

export async function nvidiaCompletion({ key, model }, messages, maxTokens, { tool, schema, onText, signal: abort } = {}) {
  try {
    const timeout = AbortSignal.timeout(100_000)
    const signal = abort ? AbortSignal.any([abort, timeout]) : timeout
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
    const send = options => fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal, headers,
      body: JSON.stringify({ model, temperature: 0.15, max_tokens: maxTokens, messages, ...options })
    })
    const format = schema
      ? { type: 'json_schema', json_schema: { name: 'response', strict: true, schema } }
      : { type: 'json_object' }
    let response = await send({
      ...(onText ? { stream: true } : {}),
      chat_template_kwargs: { enable_thinking: false },
      ...(tool ? { tools: [tool], tool_choice: 'required' } : { response_format: format })
    })
    // Some Build endpoints reject tools or structured output. Stay on the same model.
    if ([400, 422].includes(response.status)) {
      await response.body?.cancel()
      if (tool) return null
      response = await send({})
    }
    if (response.status === 429) throw new AppError(429, 'Limite di NVIDIA raggiunto. Riprova tra poco.')
    if (response.status === 503) throw new AppError(503, 'Il modello NVIDIA è occupato. Riprova tra poco.', 'model_busy')
    if (!response.ok) throw new Error()
    const streaming = onText && response.headers.get('content-type')?.includes('text/event-stream')
    const choices = streaming ? null : (await response.json()).choices
    if (tool) {
      const call = choices[0].message.tool_calls?.[0]
      if (!call?.id || call.function?.name !== tool.function.name) return null
      try {
        return { call, args: JSON.parse(call.function.arguments) }
      } catch {
        return null
      }
    }
    const content = streaming ? await streamedContent(response, onText) : choices[0].message.content
    const result = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
    if (!result || typeof result !== 'object' || Array.isArray(result) || choices?.[0].finish_reason === 'length') throw new Error()
    return result
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(502, 'NVIDIA non ha completato la risposta. Riprova tra poco.', 'model_error')
  }
}
