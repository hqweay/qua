/** HTTP wire shapes for the supported model APIs. This module is pure: no fetch or key lookup. */
import { isAiHttpProtocol as isProtocol, type AiHttpProtocol } from './config.ts'
import { buildChatBody, chatCompletionsUrl, modelsUrl, readChatText, readModelIds, type AiChatRequest, type ReadChatTextOptions } from './provider.ts'
import { aiUsageFromExtra, normalizeHttpUsage, type AiUsageTokens } from './token-usage.ts'
import { resolveReasoningSelection } from './reasoning.ts'
import { formatPromptContext } from './prompt-context.ts'

const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/
const cleanBase = (baseUrl: string): string => baseUrl.replace(/\/+$/, '')

function endpointBase(baseUrl: string, version: 'v1' | 'v1beta'): string {
  const clean = cleanBase(baseUrl)
  return /\/v\d+(?:(?:alpha|beta)\d*)?$/.test(clean) ? clean : `${clean}/${version}`
}

export function httpModelsUrl(baseUrl: string, protocol: AiHttpProtocol = 'chat-completions'): string {
  if (!isProtocol(protocol)) throw new Error('invalid HTTP protocol')
  if (protocol === 'chat-completions') return modelsUrl(baseUrl)
  return `${endpointBase(baseUrl, protocol === 'gemini' ? 'v1beta' : 'v1')}/models`
}

export function httpAuthHeaders(key: string | null, protocol: AiHttpProtocol = 'chat-completions'): Record<string, string> {
  if (!isProtocol(protocol)) return {}
  if (protocol === 'anthropic') return { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
  if (protocol === 'gemini') return key ? { 'x-goog-api-key': key } : {}
  return key ? { Authorization: `Bearer ${key}` } : {}
}

function userParts(req: AiChatRequest, protocol: 'anthropic' | 'gemini' | 'responses'): unknown {
  const images: Record<string, unknown>[] = []
  for (const image of req.images ?? []) {
    const match = IMAGE_DATA_URL.exec(image.dataUrl)
    if (!match) continue
    if (protocol === 'anthropic') images.push({ type: 'image', source: { type: 'base64', media_type: image.mime, data: match[1] } })
    else if (protocol === 'gemini') images.push({ inlineData: { mimeType: image.mime, data: match[1] } })
    else images.push({ type: 'input_image', image_url: image.dataUrl })
  }
  if (protocol === 'gemini') return [{ text: req.user }, ...images]
  if (protocol === 'responses') return [{ type: 'input_text', text: req.user }, ...images]
  return images.length ? [{ type: 'text', text: req.user }, ...images] : req.user
}

function contextualUser(req: AiChatRequest, protocol: 'anthropic' | 'gemini' | 'responses'): unknown[] {
  const messages: unknown[] = []
  if (req.context) {
    const text = formatPromptContext(req.context)
    messages.push(protocol === 'gemini'
      ? { role: 'user', parts: [{ text }] }
      : { role: 'user', content: protocol === 'responses' ? [{ type: 'input_text', text }] : text })
  }
  messages.push(protocol === 'gemini'
    ? { role: 'user', parts: userParts(req, protocol) }
    : { role: 'user', content: userParts(req, protocol) })
  return messages
}

export function httpChatRequest(req: AiChatRequest): { url: string; body: Record<string, unknown> } {
  const protocol = req.protocol ?? 'chat-completions'
  if (!isProtocol(protocol)) throw new Error('invalid HTTP protocol')
  if (protocol === 'chat-completions') return { url: chatCompletionsUrl(req.baseUrl), body: buildChatBody(req) }
  if (protocol === 'responses') {
    const input = contextualUser(req, 'responses')
    if (req.system) input.unshift({ role: 'system', content: [{ type: 'input_text', text: req.system }] })
    const selected = resolveReasoningSelection(req.baseUrl, req.model, req.reasoning, protocol)
    const effort = selected.ok && typeof selected.fields?.reasoning_effort === 'string'
      ? selected.fields.reasoning_effort
      : undefined
    return {
      url: `${endpointBase(req.baseUrl, 'v1')}/responses`,
      body: {
        model: req.model,
        input,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.json ? { text: { format: { type: 'json_object' } } } : {}),
        ...(req.stream ? { stream: true } : {}),
        ...(effort ? { reasoning: { effort } } : {}),
      },
    }
  }
  if (protocol === 'anthropic') {
    return {
      url: `${endpointBase(req.baseUrl, 'v1')}/messages`,
      body: {
        model: req.model,
        max_tokens: 4096,
        ...(req.system ? { system: req.system } : {}),
        messages: contextualUser(req, 'anthropic'),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.stream ? { stream: true } : {}),
      },
    }
  }
  const contents = contextualUser(req, 'gemini')
  const body: Record<string, unknown> = {
    contents,
    ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
    ...(req.temperature !== undefined || req.json ? { generationConfig: {
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.json ? { responseMimeType: 'application/json' } : {}),
    } } : {}),
  }
  const model = req.model.replace(/^models\//, '')
  return { url: `${endpointBase(req.baseUrl, 'v1beta')}/models/${encodeURIComponent(model)}:${req.stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, body }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function textParts(value: unknown): string | null {
  if (!Array.isArray(value)) return null
  let found = false
  let text = ''
  for (const item of value) {
    const part = record(item)
    if (!part || part.thought === true || typeof part.text !== 'string' || /^(?:thinking|reasoning|analysis|redacted_reasoning)$/i.test(String(part.type ?? ''))) continue
    text += part.text
    found = true
  }
  return found ? text : null
}

/** 只有输出长度受限才允许保留部分普通回答。拒绝、暂停和调用工具不能视作已返回答案。 */
export function nativeHttpStop(
  protocol: Exclude<AiHttpProtocol, 'chat-completions'>,
  reason: unknown,
  incompleteReason?: unknown,
): 'complete' | 'truncated' | 'failed' {
  if (protocol === 'responses') {
    if (reason !== undefined && reason !== null && reason !== 'completed' && reason !== 'incomplete') return 'failed'
    if (incompleteReason !== undefined && incompleteReason !== null && incompleteReason !== 'max_output_tokens') return 'failed'
    return reason === 'incomplete' || incompleteReason === 'max_output_tokens' ? 'truncated' : 'complete'
  }
  if (reason === undefined || reason === null || reason === '') return 'complete'
  if (protocol === 'anthropic') {
    if (reason === 'end_turn' || reason === 'stop_sequence') return 'complete'
    if (reason === 'max_tokens') return 'truncated'
  } else {
    if (reason === 'STOP') return 'complete'
    if (reason === 'MAX_TOKENS') return 'truncated'
  }
  return 'failed'
}

function responseText(raw: unknown, protocol: AiHttpProtocol, options?: ReadChatTextOptions): string | null {
  if (protocol === 'chat-completions') return readChatText(raw, options)
  const body = record(raw)
  if (!body) return typeof raw === 'string' ? readChatText(raw, options) : null
  if (body.error !== undefined && body.error !== null) return null
  const first = Array.isArray(body.candidates) ? record(body.candidates[0]) : null
  const incomplete = record(body.incomplete_details)
  const reason = protocol === 'responses' ? (body.status ?? (incomplete ? 'incomplete' : undefined))
    : protocol === 'anthropic' ? body.stop_reason : first?.finishReason
  const stop = nativeHttpStop(protocol, reason, incomplete?.reason)
  if (stop === 'failed' || (stop === 'truncated' && options?.allowTruncated !== true)) return null
  if (protocol === 'responses') {
    if (typeof body.output_text === 'string') return body.output_text
    const out = Array.isArray(body.output) ? body.output : []
    const texts = out.flatMap(item => {
      const message = record(item)
      return message?.type === 'message' ? [textParts(message.content)].filter((x): x is string => x !== null) : []
    })
    return texts.length ? texts.join('') : null
  }
  if (protocol === 'anthropic') return textParts(body.content)
  if (!first || record(body.promptFeedback)?.blockReason) return null
  return textParts(record(first.content)?.parts)
}

export function httpModelIds(body: unknown, protocol: AiHttpProtocol = 'chat-completions'): string[] {
  if (!isProtocol(protocol)) return []
  if (protocol === 'chat-completions' || protocol === 'responses') return [...new Set(readModelIds(body))]
  const raw = record(body)
  const items = protocol === 'gemini' ? raw?.models : raw?.data
  if (!Array.isArray(items)) return []
  const ids = items.flatMap(item => {
    const model = record(item)
    if (!model) return typeof item === 'string' ? [item] : []
    if (protocol === 'gemini') {
      const methods = model.supportedGenerationMethods
      if (Array.isArray(methods) && !methods.includes('generateContent')) return []
      return typeof model.name === 'string' ? [model.name.replace(/^models\//, '')] : []
    }
    return typeof model.id === 'string' ? [model.id] : []
  }).filter(Boolean)
  return [...new Set(ids)]
}

export function httpUsageOf(
  raw: unknown,
  protocol: AiHttpProtocol = 'chat-completions',
  source = `http.${protocol}.usage`,
): AiUsageTokens | undefined {
  if (!isProtocol(protocol)) return undefined
  const native = record(raw)
  const usageRaw = protocol === 'gemini' && native ? {
    input_tokens: native.promptTokenCount,
    output_tokens: native.candidatesTokenCount,
    total_tokens: native.totalTokenCount,
    cached_tokens: native.cachedContentTokenCount,
    thought_tokens: native.thoughtsTokenCount,
  } : raw
  return aiUsageFromExtra(normalizeHttpUsage(usageRaw, source))
}

export function httpChatResult(
  raw: unknown,
  protocol: AiHttpProtocol = 'chat-completions',
  options?: ReadChatTextOptions,
): { text: string | null; usage?: AiUsageTokens } {
  const body = record(raw)
  if (!isProtocol(protocol)) return { text: null }
  const usage = httpUsageOf(body?.usage ?? body?.usageMetadata, protocol)
  return { text: responseText(raw, protocol, options), ...(usage ? { usage } : {}) }
}
