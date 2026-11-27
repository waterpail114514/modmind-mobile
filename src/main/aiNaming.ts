import { requestAiTextResponse } from './aiTextRequest'

export async function requestAiName(input: {
  prompt: string
  config: { baseUrl?: string; apiKey?: string; model?: string } | null
  model?: string
  runLocal?: () => Promise<string>
  signal?: AbortSignal
  maxTokens?: number
}): Promise<string> {
  const { config } = input
  if (config?.baseUrl && config.apiKey && config.model) {
    const timeout = AbortSignal.timeout(20_000)
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
    const response = await requestAiTextResponse({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: input.model || config.model }, [{ role: 'user', content: input.prompt }], { signal, maxTokens: input.maxTokens })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('AI naming request failed')
    }
    const body = await response.json() as { choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }> }
    const choice = body.choices?.[0]
    const content = choice?.message?.content
    if (input.maxTokens && choice?.finish_reason && choice.finish_reason !== 'stop') throw new Error('AI naming response was incomplete')
    if (typeof content !== 'string' || !content.trim()) throw new Error('AI returned no name')
    return content
  }
  if (input.runLocal) {
    const content = await input.runLocal()
    if (!content.trim()) throw new Error('AI returned no name')
    return content
  }
  throw new Error('AI naming is unavailable')
}
