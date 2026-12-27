/**
 * **让 AI 写代码块**的来回：写 → 检查 → 出错带着原因退回去改，最多三次。
 *
 * 由应用驱动，不指望模型会用工具，能聊天的模型都行。没过检查的代码不写进笔记。
 */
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
  /** 模型没给代码，而是在问或在解释 */
  | { status: 'reply'; text: string }
  | { status: 'ai-failed'; reason: string }
  | { status: 'gave-up'; detail: string }

export type AskModel = (system: string, user: string) => Promise<{ ok: boolean; text: string; reason: string }>

const MAX_ROUNDS = 3

export async function writeCode(
  req: WriteRequest,
  o: {
    ask: AskModel
    system: string
    lang: string
    codeOf: (answer: string) => string
    problems: (code: string) => Promise<string[]>
    /** 第几轮开始了（从 1 数） */
    onRound?: (round: number) => void
  },
): Promise<WriteResult> {
  let draft = req.code.trim()
  let wrong = req.error
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    o.onRound?.(round)
    const user = [
      req.need.trim() === '' ? 'Fix the code below. Keep what it is meant to show.' : `Request: ${req.need.trim()}`,
      draft === '' ? '' : `Current code:\n\`\`\`${o.lang}\n${draft}\n\`\`\``,
      wrong === '' ? '' : `It failed: ${wrong}`,
    ].filter(Boolean).join('\n\n')
    const answer = await o.ask(o.system, user)
    if (!answer.ok) return { status: 'ai-failed', reason: answer.reason }
    const code = o.codeOf(answer.text)
    if (code === '') return { status: 'reply', text: answer.text.trim() }
    const problems = await o.problems(code)
    if (problems.length === 0) return { status: 'ok', code }
    draft = code
    wrong = problems.join('; ')
  }
  return { status: 'gave-up', detail: wrong }
}
