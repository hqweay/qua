/**
 * AI 向用户提问（qua_ask_user）的纯契约：schema 归一/校验、回答校验与会话持久化清洗（零 DOM）。
 *
 * 形状参考思源 question 工具：顶层 `{ questions: [{ header?, question, options?, multiple?, custom? }] }`，
 * 并接受顶层便捷参数 `question/options/...` 归一为一项。所有文本仅作纯文本保存/渲染，绝不承载 HTML。
 */

export const AI_QUESTION_MAX = 4
export const AI_QUESTION_OPTIONS_MIN = 2
export const AI_QUESTION_OPTIONS_MAX = 8
export const AI_QUESTION_TEXT_MAX = 400
export const AI_QUESTION_HEADER_MAX = 60
export const AI_QUESTION_OPTION_LABEL_MAX = 80
export const AI_QUESTION_OPTION_DESC_MAX = 200
export const AI_QUESTION_CUSTOM_MAX = 300
export const AI_QUESTION_CARDS_MAX = 8

export interface AiQuestionOption {
  label: string
  description?: string
}

export interface AiQuestionItem {
  header?: string
  question: string
  options: AiQuestionOption[]
  multiple: boolean
  custom: boolean
}

export interface AiQuestionRequest {
  questions: AiQuestionItem[]
}

export interface AiQuestionAnswer {
  index: number
  selected: string[]
  custom: string
}

export type AiQuestionReason = 'cancelled' | 'timeout' | 'session-changed' | 'stopped'

export type AiQuestionStatus = 'pending' | 'answered' | 'cancelled' | 'expired'

/** 会话记录里的提问卡片（历史重开后只读展示；pending 落盘读取时归一为 expired） */
export interface AiQuestionCard {
  id: string
  questions: AiQuestionItem[]
  status: AiQuestionStatus
  answers?: AiQuestionAnswer[]
  reason?: AiQuestionReason
  askedAt?: number
}

/** 主进程挂起提问的最终结果（同时用作 MCP 工具结果来源） */
export type AiQuestionOutcome =
  | { status: 'answered'; answers: AiQuestionAnswer[] }
  | { status: 'cancelled'; reason: AiQuestionReason }
  | { status: 'unavailable'; message: string }

/** 渲染层通过 IPC 回给主进程的响应（主进程还会按问题表再校验一次） */
export type AiQuestionClientResponse =
  | { status: 'answered'; answers: AiQuestionAnswer[] }
  | { status: 'cancelled'; reason?: AiQuestionReason }

export type AiQuestionParse<T> = { ok: true; value: T } | { ok: false; message: string }

const REASONS: readonly AiQuestionReason[] = ['cancelled', 'timeout', 'session-changed', 'stopped']

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function plainText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
}

function isReason(raw: unknown): raw is AiQuestionReason {
  return typeof raw === 'string' && (REASONS as readonly string[]).includes(raw)
}

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message }
}

function normalizeItem(raw: unknown, index: number): AiQuestionParse<AiQuestionItem> {
  const at = `questions[${index}]`
  if (!isRecord(raw)) return fail(`${at} must be an object`)
  const question = plainText(raw.question)
  if (question === null || question === '') return fail(`${at}.question is required`)
  if (question.length > AI_QUESTION_TEXT_MAX) {
    return fail(`${at}.question is too long (max ${AI_QUESTION_TEXT_MAX} characters)`)
  }
  let header: string | undefined
  if (raw.header !== undefined) {
    const h = plainText(raw.header)
    if (h === null) return fail(`${at}.header must be a string`)
    if (h.length > AI_QUESTION_HEADER_MAX) {
      return fail(`${at}.header is too long (max ${AI_QUESTION_HEADER_MAX} characters)`)
    }
    if (h !== '') header = h
  }
  if (raw.multiple !== undefined && typeof raw.multiple !== 'boolean') {
    return fail(`${at}.multiple must be a boolean`)
  }
  if (raw.custom !== undefined && typeof raw.custom !== 'boolean') {
    return fail(`${at}.custom must be a boolean`)
  }
  const multiple = raw.multiple === true
  const custom = raw.custom !== false
  const options: AiQuestionOption[] = []
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options)) return fail(`${at}.options must be an array`)
    if (raw.options.length > AI_QUESTION_OPTIONS_MAX) {
      return fail(`${at}.options supports at most ${AI_QUESTION_OPTIONS_MAX} items`)
    }
    if (raw.options.length === 1) {
      return fail(`${at}.options needs ${AI_QUESTION_OPTIONS_MIN}-${AI_QUESTION_OPTIONS_MAX} items (or provide custom input only)`)
    }
    if (raw.options.length === 0 && !custom) {
      return fail(`${at} needs ${AI_QUESTION_OPTIONS_MIN}-${AI_QUESTION_OPTIONS_MAX} options or custom:true`)
    }
    const seen = new Set<string>()
    for (let oi = 0; oi < raw.options.length; oi++) {
      const option = raw.options[oi]
      if (!isRecord(option)) return fail(`${at}.options[${oi}] must be an object`)
      const label = plainText(option.label)
      if (label === null || label === '') return fail(`${at}.options[${oi}].label is required`)
      if (label.length > AI_QUESTION_OPTION_LABEL_MAX) {
        return fail(`${at}.options[${oi}].label is too long (max ${AI_QUESTION_OPTION_LABEL_MAX} characters)`)
      }
      if (seen.has(label)) return fail(`${at}.options[${oi}].label duplicates "${label}"`)
      seen.add(label)
      let description: string | undefined
      if (option.description !== undefined) {
        const d = plainText(option.description)
        if (d === null) return fail(`${at}.options[${oi}].description must be a string`)
        if (d.length > AI_QUESTION_OPTION_DESC_MAX) {
          return fail(`${at}.options[${oi}].description is too long (max ${AI_QUESTION_OPTION_DESC_MAX} characters)`)
        }
        if (d !== '') description = d
      }
      options.push({ label, ...(description !== undefined ? { description } : {}) })
    }
  }
  if (options.length === 0 && !custom) {
    return fail(`${at} needs ${AI_QUESTION_OPTIONS_MIN}-${AI_QUESTION_OPTIONS_MAX} options or custom:true`)
  }
  return {
    ok: true,
    value: {
      ...(header !== undefined ? { header } : {}),
      question,
      options,
      multiple,
      custom,
    },
  }
}

export function normalizeAiQuestionRequest(raw: unknown): AiQuestionParse<AiQuestionRequest> {
  if (!isRecord(raw)) return fail('arguments must be an object')
  let itemsRaw: unknown
  if (raw.questions !== undefined) {
    itemsRaw = raw.questions
  } else {
    itemsRaw = [{
      ...(raw.header !== undefined ? { header: raw.header } : {}),
      question: raw.question,
      ...(raw.options !== undefined ? { options: raw.options } : {}),
      ...(raw.multiple !== undefined ? { multiple: raw.multiple } : {}),
      ...(raw.custom !== undefined ? { custom: raw.custom } : {}),
    }]
  }
  if (!Array.isArray(itemsRaw)) return fail('questions must be an array of 1-4 items')
  if (itemsRaw.length < 1 || itemsRaw.length > AI_QUESTION_MAX) {
    return fail(`questions must contain 1-${AI_QUESTION_MAX} items`)
  }
  const questions: AiQuestionItem[] = []
  for (let i = 0; i < itemsRaw.length; i++) {
    const parsed = normalizeItem(itemsRaw[i], i)
    if (!parsed.ok) return parsed
    questions.push(parsed.value)
  }
  return { ok: true, value: { questions } }
}

export function normalizeAiQuestionAnswers(
  raw: unknown,
  questions: readonly AiQuestionItem[],
): AiQuestionParse<AiQuestionAnswer[]> {
  if (!Array.isArray(raw)) return fail('answers must be an array')
  const byIndex = new Map<number, AiQuestionAnswer>()
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i]
    if (!isRecord(entry)) return fail(`answers[${i}] must be an object`)
    const index = entry.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= questions.length) {
      return fail(`answers[${i}].index is out of range`)
    }
    if (byIndex.has(index)) return fail(`answers[${i}].index duplicates question ${index}`)
    const question = questions[index]!
    if (entry.selected !== undefined && !Array.isArray(entry.selected)) {
      return fail(`answers[${i}].selected must be an array`)
    }
    const selectedRaw = Array.isArray(entry.selected) ? entry.selected : []
    const allowed = new Set(question.options.map(option => option.label))
    const selected: string[] = []
    for (const value of selectedRaw) {
      if (typeof value !== 'string' || !allowed.has(value)) {
        return fail(`answers[${i}].selected contains an unknown option for question ${index}`)
      }
      if (selected.includes(value)) continue
      selected.push(value)
    }
    if (!question.multiple && selected.length > 1) {
      return fail(`answers[${i}] selects multiple options for a single-choice question`)
    }
    let custom = ''
    if (entry.custom !== undefined) {
      const text = plainText(entry.custom)
      if (text === null) return fail(`answers[${i}].custom must be a string`)
      if (text.length > AI_QUESTION_CUSTOM_MAX) {
        return fail(`answers[${i}].custom is too long (max ${AI_QUESTION_CUSTOM_MAX} characters)`)
      }
      if (text !== '' && !question.custom) {
        return fail(`answers[${i}].custom is not allowed for question ${index}`)
      }
      custom = text
    }
    if (selected.length === 0 && custom === '') {
      return fail(`answers[${i}] must select an option or provide custom text`)
    }
    byIndex.set(index, { index, selected, custom })
  }
  if (byIndex.size !== questions.length) {
    return fail(`answers must cover all ${questions.length} questions`)
  }
  const answers: AiQuestionAnswer[] = []
  for (let i = 0; i < questions.length; i++) answers.push(byIndex.get(i)!)
  return { ok: true, value: answers }
}

export function normalizeAiQuestionResponse(
  raw: unknown,
  questions: readonly AiQuestionItem[],
): AiQuestionParse<{ status: 'answered'; answers: AiQuestionAnswer[] } | { status: 'cancelled'; reason: AiQuestionReason }> {
  if (!isRecord(raw)) return fail('response must be an object')
  if (raw.status === 'cancelled') {
    const reason = isReason(raw.reason) && raw.reason !== 'timeout' ? raw.reason : 'cancelled'
    return { ok: true, value: { status: 'cancelled', reason } }
  }
  if (raw.status === 'answered') {
    const parsed = normalizeAiQuestionAnswers(raw.answers, questions)
    if (!parsed.ok) return parsed
    return { ok: true, value: { status: 'answered', answers: parsed.value } }
  }
  return fail('response.status must be answered or cancelled')
}

/** 卡片清洗：会话读路径（persisted=true）把 pending 归一为 expired，保证历史卡片永远只读。 */
export function normalizeAiQuestionCard(
  raw: unknown,
  options: { persisted?: boolean } = {},
): AiQuestionCard | null {
  if (!isRecord(raw)) return null
  const id = plainText(raw.id)
  if (id === null || id === '' || id.length > 120) return null
  const request = normalizeAiQuestionRequest({ questions: raw.questions })
  if (!request.ok) return null
  const persisted = options.persisted === true
  let status: AiQuestionStatus
  if (raw.status === 'answered') status = 'answered'
  else if (raw.status === 'cancelled') status = 'cancelled'
  else if (raw.status === 'expired') status = 'expired'
  else if (raw.status === 'pending' && !persisted) status = 'pending'
  else if (persisted) status = 'expired'
  else return null
  let answers: AiQuestionAnswer[] | undefined
  if (status === 'answered') {
    const parsed = normalizeAiQuestionAnswers(raw.answers, request.value.questions)
    if (parsed.ok) answers = parsed.value
    else if (persisted) status = 'expired'
    else return null
  }
  const reason = isReason(raw.reason) ? raw.reason : undefined
  const askedAt = typeof raw.askedAt === 'number' && Number.isFinite(raw.askedAt) && raw.askedAt >= 0
    ? Math.floor(raw.askedAt) : undefined
  return {
    id,
    questions: request.value.questions,
    status,
    ...(answers ? { answers } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(askedAt !== undefined ? { askedAt } : {}),
  }
}

export function normalizePersistedAiQuestionCards(raw: unknown): AiQuestionCard[] {
  if (!Array.isArray(raw)) return []
  const out: AiQuestionCard[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const card = normalizeAiQuestionCard(item, { persisted: true })
    if (!card || seen.has(card.id)) continue
    seen.add(card.id)
    out.push(card)
    if (out.length >= AI_QUESTION_CARDS_MAX) break
  }
  return out
}

export function cloneAiQuestionCard(card: AiQuestionCard): AiQuestionCard {
  return {
    id: card.id,
    questions: card.questions.map(item => ({
      ...(item.header !== undefined ? { header: item.header } : {}),
      question: item.question,
      options: item.options.map(option => ({
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
      })),
      multiple: item.multiple,
      custom: item.custom,
    })),
    status: card.status,
    ...(card.answers
      ? { answers: card.answers.map(answer => ({ index: answer.index, selected: [...answer.selected], custom: answer.custom })) }
      : {}),
    ...(card.reason !== undefined ? { reason: card.reason } : {}),
    ...(card.askedAt !== undefined ? { askedAt: card.askedAt } : {}),
  }
}

/** 单题回答的纯文本：已选选项在前，自填文本在后；只用于展示/留存，不回写协议。 */
export function formatAiQuestionAnswerText(answer: AiQuestionAnswer): string {
  const parts = [...answer.selected]
  const custom = answer.custom.trim()
  if (custom !== '') parts.push(custom)
  return parts.join(' · ')
}

/** 已回答提问的纯文本问答：每题「问题\n回答」，多题以空行分隔。 */
export function formatAiQuestionAnsweredText(
  questions: readonly AiQuestionItem[],
  answers: readonly AiQuestionAnswer[],
): string {
  const byIndex = new Map(answers.map(answer => [answer.index, answer]))
  const blocks: string[] = []
  for (let i = 0; i < questions.length; i++) {
    const answer = byIndex.get(i)
    if (!answer) continue
    const text = formatAiQuestionAnswerText(answer)
    if (text === '') continue
    blocks.push(`${questions[i]!.question}\n${text}`)
  }
  return blocks.join('\n\n')
}
