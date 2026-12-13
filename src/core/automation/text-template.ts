/**
 * **文本动作的模板**：固定词汇的 `{{…}}` 占位符 + 字面文本。
 *
 * 它是一条「插入文本」步骤的参数格式，不是第二门表达式语言：
 *   · 词汇闭集（now／today／selection／clipboard），没有用户变量、没有控制流；
 *   · `now`／`today` 可以带一段写法（复用 `date-pattern` 的同一台 parser）；
 *   · 替换是**单遍**的——剪贴板里再出现 `{{now}}` 不会被展开。
 *
 * 三条边界：
 *   · **单行**：文本动作往一行正文里插字；换行属于「插块」，不在这里；
 *   · **纯文本**：不解析 Markdown、不建引用/块；
 *   · **输入包冻结**：now／selection／clipboard 在 run 开始那一刻定格，步骤只读不改。
 */
import { datePatternIssue, formatDatePattern, formatStampPattern, stampPatternIssue } from '../infra/date-pattern.ts'

/** 界面上可点的令牌（带写法的版本由用户自己补 `:…`） */
export const TEXT_TEMPLATE_TOKENS = ['{{now}}', '{{today}}', '{{selection}}', '{{clipboard}}'] as const

export const TEXT_TEMPLATE_NOW_PATTERN = 'HH:mm'
export const TEXT_TEMPLATE_TODAY_PATTERN = 'yyyy-MM-dd'

export type TextTemplateIssue =
  | { code: 'multiline' }
  | { code: 'unterminated' }
  | { code: 'empty-token' }
  | { code: 'unknown-token'; token: string }
  | { code: 'unexpected-pattern'; token: string }
  | { code: 'bad-pattern'; token: string }

/** 渲染期的失败：语法问题之外，还有「渲染出来是空的」这一种 */
export type TextTemplateFailure = TextTemplateIssue | { code: 'empty' }

export class TextTemplateError extends Error {
  readonly failure: TextTemplateFailure

  constructor(failure: TextTemplateFailure) {
    super(`text template: ${failure.code}${'token' in failure ? ` (${failure.token})` : ''}`)
    this.name = 'TextTemplateError'
    this.failure = failure
  }
}

export interface TextTemplateInputs {
  nowMs: number
  selectionText?: string
  clipboardText?: string
  locale: string
}

type TemplateName = 'now' | 'today' | 'selection' | 'clipboard'

type Node =
  | { kind: 'literal'; text: string }
  | { kind: 'token'; name: TemplateName; pattern?: string }

/**
 * 解析模板。`{{{{` 是字面 `{{` 的转义；`}}` 只在令牌里有意义。
 * 先拒换行：单行是这条步骤的契约，不是渲染后才发现的意外。
 */
function parseTemplate(template: string): { nodes: Node[] } | TextTemplateIssue {
  if (/[\r\n]/.test(template)) return { code: 'multiline' }
  const nodes: Node[] = []
  let literal = ''
  const flush = (): void => {
    if (literal === '') return
    nodes.push({ kind: 'literal', text: literal })
    literal = ''
  }
  let i = 0
  while (i < template.length) {
    if (template.startsWith('{{{{', i)) {
      literal += '{{'
      i += 4
      continue
    }
    if (template.startsWith('{{', i)) {
      const end = template.indexOf('}}', i + 2)
      if (end < 0) return { code: 'unterminated' }
      const raw = template.slice(i + 2, end).trim()
      if (raw === '') return { code: 'empty-token' }
      const colon = raw.indexOf(':')
      const name = (colon < 0 ? raw : raw.slice(0, colon)).trim().toLowerCase()
      const pattern = colon < 0 ? undefined : raw.slice(colon + 1).trim()
      if (name !== 'now' && name !== 'today' && name !== 'selection' && name !== 'clipboard') {
        return { code: 'unknown-token', token: name }
      }
      if (name === 'selection' || name === 'clipboard') {
        if (pattern !== undefined) return { code: 'unexpected-pattern', token: name }
      } else if (pattern !== undefined && pattern !== '') {
        const issue = name === 'now' ? stampPatternIssue(pattern) : datePatternIssue(pattern)
        if (issue) return { code: 'bad-pattern', token: `${name}:${pattern}` }
      }
      flush()
      nodes.push({ kind: 'token', name, ...(pattern ? { pattern } : {}) })
      i = end + 2
      continue
    }
    literal += template[i]!
    i++
  }
  flush()
  return { nodes }
}

/** 保存/编辑面用：模板有没有语法问题（不渲染，不依赖输入包） */
export function textTemplateIssue(template: string): TextTemplateIssue | null {
  const parsed = parseTemplate(template)
  return 'code' in parsed ? parsed : null
}

/** 这次 run 要不要读剪贴板：只看选中的分支里有没有 `{{clipboard}}` */
export function textTemplateNeedsClipboard(template: string): boolean {
  const parsed = parseTemplate(template)
  if ('code' in parsed) return false
  return parsed.nodes.some((node) => node.kind === 'token' && node.name === 'clipboard')
}

/** 剪贴板常常带一个尾换行（复制一整行）；只吃一个，剩下的仍算多行 */
function normalizeClipboard(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
}

/**
 * 渲染模板。失败抛 `TextTemplateError`——调用方（步骤预检/执行、app 收尾）
 * 按 `failure.code` 说人话，不在 core 里拼界面文案。
 */
export function renderTextTemplate(template: string, inputs: TextTemplateInputs): string {
  const parsed = parseTemplate(template)
  if ('code' in parsed) throw new TextTemplateError(parsed)
  const clipboardText = normalizeClipboard(inputs.clipboardText ?? '')
  const selectionText = inputs.selectionText ?? ''
  const at = new Date(inputs.nowMs)
  let out = ''
  for (const node of parsed.nodes) {
    if (node.kind === 'literal') {
      out += node.text
      continue
    }
    switch (node.name) {
      case 'now': {
        const pattern = node.pattern ?? TEXT_TEMPLATE_NOW_PATTERN
        const text = formatStampPattern(at, pattern, inputs.locale)
        if (text === null) throw new TextTemplateError({ code: 'bad-pattern', token: `now:${pattern}` })
        out += text
        break
      }
      case 'today': {
        const pattern = node.pattern ?? TEXT_TEMPLATE_TODAY_PATTERN
        const text = formatDatePattern(at, pattern, inputs.locale)
        if (text === null) throw new TextTemplateError({ code: 'bad-pattern', token: `today:${pattern}` })
        out += text
        break
      }
      case 'selection':
        out += selectionText
        break
      case 'clipboard':
        out += clipboardText
        break
    }
  }
  if (/[\r\n]/.test(out)) throw new TextTemplateError({ code: 'multiline' })
  if (out === '') throw new TextTemplateError({ code: 'empty' })
  return out
}
