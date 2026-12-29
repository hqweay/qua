/**
 * **让 AI 写代码块**的来回：写 → 检查 → 出错带着原因退回去改，最多三次。
 *
 * 由应用驱动，不指望模型会用工具，能聊天的模型都行。没过检查的代码不写进笔记。
 */
import { t, type MsgId } from '../infra/msg.ts'

export interface WriteRequest {
  /** 用户说的话；空＝「把现在这段修好」 */
  need: string
  /** 块里现有的代码 */
  code: string
  /** 现有代码跑出来的错 */
  error: string
}

export type WriteResult =
  | { status: 'ok'; code: string }
  | { status: 'cancelled' }
  /** 模型没给代码，而是在问或在解释 */
  | { status: 'reply'; text: string }
  | { status: 'ai-failed'; reason: string }
  | { status: 'gave-up'; detail: string }

export function writeFailureText(result: Exclude<WriteResult, { status: 'ok' }>): string {
  switch (result.status) {
    case 'cancelled': return ''
    case 'reply': return result.text
    case 'ai-failed': return result.reason
    case 'gave-up': return t('ui.ask.gaveUp', { detail: result.detail })
  }
}

export interface WriteControl {
  signal?: AbortSignal
  /** Full text accumulated in the current model turn. */
  preview?: (text: string) => void
}

export interface WriterAccess {
  label(): string
  configure?(): void
  focusEditor?(): void
}

export type AskModel = (system: string, user: string, control?: WriteControl) => Promise<{ ok: boolean; text: string; reason: string }>

/** 校验问题：code/params 固定给模型与测试；message 是给人看的本地化文案 */
export interface WriteProblem {
  code: string
  params?: Readonly<Record<string, string>>
  message: string
}

export function writeProblem(code: string, id: MsgId, params: Record<string, string> = {}): WriteProblem {
  return { code, ...(Object.keys(params).length > 0 ? { params } : {}), message: t(id, params) }
}

/** 给模型看的稳定文本：界面语言变化不影响模型输入 */
export function writeProblemForModel(problem: WriteProblem): string {
  const params = problem.params && Object.keys(problem.params).length > 0 ? ` ${JSON.stringify(problem.params)}` : ''
  return `${problem.code}${params}`
}

const MAX_ROUNDS = 3

/** Model streams may stop before a code fence closes; expose only its body. */
export function projectCodeDraft(answer: string, lang: string, codeOf: (answer: string) => string): string {
  const complete = codeOf(answer)
  if (complete !== '') return complete
  const wanted = lang.toLowerCase()
  const opening = /(^|\n)[ \t]*```([^\r\n]*)\r?\n/g
  let start = -1
  let match: RegExpExecArray | null
  while ((match = opening.exec(answer)) !== null) {
    const label = match[2]!.trim().toLowerCase()
    const accepted = wanted === 'sql'
      ? label === '' || label === 'sql'
      : wanted === 'qua-html'
        ? label === '' || label === 'html' || label === 'qua-html'
        : label === wanted
    if (accepted) start = opening.lastIndex
  }
  if (start < 0) return ''
  let body = answer.slice(start)
  const close = /(?:^|\n)[ \t]*```(?:[ \t]*\r?\n|[ \t]*$)/.exec(body)
  if (close) body = body.slice(0, close.index)
  else body = body.replace(/\r?\n[ \t]*`{1,2}[ \t]*$/, '')
  return body.trim()
}

export async function writeCode(
  req: WriteRequest,
  o: {
    ask: AskModel
    system: string
    lang: string
    codeOf: (answer: string) => string
    problems: (code: string) => Promise<WriteProblem[]>
    /** 第几轮开始了（从 1 数） */
    onRound?: (round: number) => void
    control?: WriteControl
    previewOf?: (answer: string) => string
  },
): Promise<WriteResult> {
  let draft = req.code.trim()
  let wrong = req.error
  let last: WriteProblem[] = []
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (o.control?.signal?.aborted) return { status: 'cancelled' }
    o.control?.preview?.('')
    o.onRound?.(round)
    const user = [
      req.need.trim() === '' ? 'Fix the code below. Keep what it is meant to show.' : `Request: ${req.need.trim()}`,
      draft === '' ? '' : `Current code:\n\`\`\`${o.lang}\n${draft}\n\`\`\``,
      wrong === '' ? '' : `It failed: ${wrong}`,
    ].filter(Boolean).join('\n\n')
    const preview = o.control?.preview
    const control = preview
      ? { ...o.control, preview: (text: string) => {
        if (!o.control?.signal?.aborted) preview(o.previewOf ? o.previewOf(text) : text)
      } }
      : o.control
    let answer: Awaited<ReturnType<AskModel>>
    try {
      answer = await o.ask(o.system, user, control)
    } catch (error) {
      if (!o.control?.signal?.aborted) o.control?.preview?.('')
      throw error
    }
    if (o.control?.signal?.aborted) return { status: 'cancelled' }
    if (!answer.ok) {
      o.control?.preview?.('')
      return { status: 'ai-failed', reason: answer.reason }
    }
    const code = o.codeOf(answer.text)
    o.control?.preview?.(code)
    if (code === '') return { status: 'reply', text: answer.text.trim() }
    if (o.control?.signal?.aborted) return { status: 'cancelled' }
    const problems = await o.problems(code)
    if (o.control?.signal?.aborted) return { status: 'cancelled' }
    if (problems.length === 0) return { status: 'ok', code }
    draft = code
    last = problems
    wrong = problems.map(writeProblemForModel).join('; ')
  }
  return { status: 'gave-up', detail: last.map((problem) => problem.message).join('; ') }
}
