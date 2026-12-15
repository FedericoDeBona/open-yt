import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten'

export async function evaluatePlayerScript({ output }, args) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > 2 * 1024 * 1024) {
    throw new Error('Script del player non valido')
  }
  const engine = await getQuickJS()
  // The downloaded player runs in an isolated WebAssembly VM with no host APIs.
  const result = engine.evalCode('(function(){\n' + output + '\n})()', {
    memoryLimitBytes: 16 * 1024 * 1024,
    maxStackSizeBytes: 512 * 1024,
    shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 800)
  })
  const values = {}
  for (const key of ['sig', 'n']) {
    if (typeof args[key] !== 'string') continue
    const value = result?.[key]
    if (typeof value !== 'string' || !value.length || value.length > 1024 || value.startsWith('enhanced_except_')) {
      throw new Error('Firma dello stream non valida')
    }
    values[key] = value
  }
  return values
}
