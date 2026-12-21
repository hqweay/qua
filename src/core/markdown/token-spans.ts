/**
 * **markdown-it 行内 token 的源区间**。
 *
 * 解析器只给块级 token 行号，行内节点没有位置。这里包一层每一条行内规则，
 * 记下规则消费的 `[beforePos, afterPos)`；不修改 token 的公开形状，映射住
 * WeakMap。`link` 只给开闭壳（标签内的文字由子规则逐个记）；`mark` 的子树在
 * 自己解析完后平移进来。核心 `text_join` 会合并相邻 text token，所以定位模式
 * 另加一条规则把 text_special 留成独立 token（否则转义/实体的源区间会被并掉）。
 */
import type { MarkdownIt, Token } from 'markdown-it'

export interface InlineTokenSpan {
  start: number
  end: number
}

interface InlineStateLike {
  pos: number
  tokens: Token[]
}

interface RuleEntry {
  name: string
  fn: (state: InlineStateLike, silent: boolean) => boolean
}

interface InlineRulerLike {
  __rules__: RuleEntry[]
  __cache__: unknown
}

const spans = new WeakMap<Token, InlineTokenSpan>()

export function tokenSpan(token: Token): InlineTokenSpan | undefined {
  return spans.get(token)
}

export function setTokenSpan(token: Token, span: InlineTokenSpan): void {
  spans.set(token, { start: span.start, end: span.end })
}

export function shiftTokenSpans(tokens: readonly Token[], delta: number): void {
  if (delta === 0) return
  const stack: Token[] = [...tokens]
  while (stack.length > 0) {
    const token = stack.pop()!
    const span = spans.get(token)
    if (span) spans.set(token, { start: span.start + delta, end: span.end + delta })
    if (token.children && token.children.length > 0) stack.push(...token.children)
  }
}

function wrapRule(name: string, fn: RuleEntry['fn']): RuleEntry['fn'] {
  return (state, silent) => {
    const beforePos = state.pos
    const beforeTokens = state.tokens.length
    const ok = fn(state, silent)
    if (!ok || silent) return ok
    const span = { start: beforePos, end: state.pos }
    const pushed = state.tokens.slice(beforeTokens)
    if (name === 'link') {
      for (const token of pushed) {
        if (token.type === 'link_open' || token.type === 'link_close') setTokenSpan(token, span)
      }
      return true
    }
    if (name === 'mark') {
      for (const token of pushed) if (token.type === 'mark') setTokenSpan(token, span)
      return true
    }
    for (const token of pushed) if (!spans.has(token)) setTokenSpan(token, span)
    return true
  }
}

function preserveTextSpecial(tokens: readonly Token[]): void {
  const stack: Token[] = [...tokens]
  while (stack.length > 0) {
    const token = stack.pop()!
    if (token.type === 'text_special') token.type = 'text_literal'
    if (token.children && token.children.length > 0) stack.push(...token.children)
  }
}

interface CoreStateLike {
  env?: { mdPositions?: boolean }
  tokens: Token[]
}

interface CoreRulerLike {
  before: (beforeName: string, ruleName: string, fn: (state: CoreStateLike) => void) => void
}

export function installPositionedParsing(md: MarkdownIt): void {
  const ruler = md.inline.ruler as unknown as InlineRulerLike
  for (const entry of ruler.__rules__) {
    entry.fn = wrapRule(entry.name, entry.fn)
  }
  ruler.__cache__ = null

  const core = md.core.ruler as unknown as CoreRulerLike
  core.before('text_join', 'md_positions_keep_special', (state) => {
    if (state.env?.mdPositions !== true) return
    preserveTextSpecial(state.tokens)
  })
}
