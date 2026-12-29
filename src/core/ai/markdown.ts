/**
 * 助手回答的 Markdown 渲染（纯字符串 → 安全 HTML）。
 *
 * 复用已装的 markdown-it 做 CommonMark/GFM 表格解析；禁用原始 HTML、只放行
 * http/https/mailto 链接，图片语法降级为 alt 文本，避免助手输出注入标签或外链追踪。
 * 输出只含本文件规则生成的标签，调用方可用 innerHTML 挂载。
 */
import MarkdownIt from 'markdown-it'

const LINK_PROTOCOL = /^[A-Za-z][A-Za-z0-9+.-]*:/

export function safeMarkdownLink(raw: string): boolean {
  const url = raw.trim()
  if (url === '' || /[\u0000-\u001F\u007F]/.test(url)) return false
  const match = LINK_PROTOCOL.exec(url)
  if (!match) return false
  const protocol = match[0].slice(0, -1).toLowerCase()
  return protocol === 'http' || protocol === 'https' || protocol === 'mailto'
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
  typographer: false,
})

md.validateLink = (url: string) => safeMarkdownLink(url)

md.core.ruler.after('inline', 'assistant_task_list', (state) => {
  for (const token of state.tokens) {
    if (token.type !== 'inline' || !token.children?.length) continue
    const first = token.children[0]
    if (!first || first.type !== 'text') continue
    const match = /^\[([ xX])\]\s+/.exec(first.content)
    if (!match) continue
    const prefix = `${match[1] === ' ' ? '\u2610' : '\u2611'} `
    Reflect.set(first, 'content', prefix + first.content.slice(match[0].length))
    if (token.content.startsWith(match[0])) Reflect.set(token, 'content', first.content)
  }
})

md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx]!
  const href = String(token.attrGet('href') ?? '')
  if (!safeMarkdownLink(href)) return ''
  token.attrSet('target', '_blank')
  token.attrSet('rel', 'noopener noreferrer nofollow')
  token.attrSet('referrerpolicy', 'no-referrer')
  return self.renderToken(tokens, idx, options)
}

md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx]!
  return escapeHtml(token.content || '')
}

export const ASSISTANT_PREVIEW_MAX_CHARS = 400

/** 按 code point 边界截断纯文本，结果含省略号不超过 maxChars，且不切开代理对。 */
export function truncateAssistantPlainText(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  let cut = maxChars - 1
  if (cut <= 0) return '…'
  const last = text.charCodeAt(cut - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1
  if (cut <= 0) return '…'
  return text.slice(0, cut).replace(/\s+$/, '') + '…'
}

/**
 * 助手/用户 Markdown 的纯文本预览（用于快速跳转卡片，只以 textContent 挂载）。
 * 复用同一套 markdown-it 规则解析后只取文本节点，去掉标记、链接目标与原始 HTML 标签，
 * 空白压成单行并按 code point 限长。
 */
export function assistantMarkdownPlainText(source: string, maxChars = ASSISTANT_PREVIEW_MAX_CHARS): string {
  if (typeof source !== 'string' || source.trim() === '') return ''
  const parts: string[] = []
  const push = (text: string) => {
    if (text) parts.push(text)
  }
  try {
    for (const token of md.parse(source.replace(/\r\n?/g, '\n'), {})) {
      if (token.type === 'inline' && token.children) {
        let inline = ''
        for (const child of token.children) {
          if (child.type === 'text' || child.type === 'code_inline') inline += child.content
          else if (child.type === 'image') inline += child.content || String(child.attrGet('alt') ?? '')
          else if (child.type === 'softbreak' || child.type === 'hardbreak') inline += ' '
        }
        push(inline)
      } else if (token.type === 'fence' || token.type === 'code_block') {
        push(token.content)
      }
    }
  } catch {
    parts.push(source)
  }
  const compact = parts.join(' ')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateAssistantPlainText(compact, maxChars)
}

export function renderAssistantMarkdown(source: string): string {
  if (typeof source !== 'string' || source.trim() === '') return ''
  try {
    return md.render(source.replace(/\r\n?/g, '\n')).replace(/\n+$/, '')
  } catch {
    return `<p>${escapeHtml(source)}</p>`
  }
}

export interface MarkdownStreamBlocks {
  /** 已闭合的顶层块（空行分隔；代码围栏内部空行不切） */
  finished: string[]
  /** 仍可能继续增长的最后一个开放块 */
  tail: string
}

export function markdownStreamHasBlankSeparator(previous: string, appended: string): boolean {
  const lastLine = previous.slice(previous.lastIndexOf('\n') + 1)
  return /(?:^|\n)[ \t]*\n/.test(lastLine + appended)
}

export interface MarkdownStreamTable {
  header: string
  divider: string
}

export function markdownStreamTableOf(source: string): MarkdownStreamTable | null {
  const tokens: import('markdown-it').Token[] = []
  try {
    md.block.parse(source, md, {}, tokens)
  } catch {
    return null
  }
  const last = tokens.at(-1)
  if (last?.type !== 'table_close' || last.level !== 0) return null
  const span = tokens.reverse().find(token => token.type === 'table_open' && token.level === 0)?.map
  if (!span) return null
  const [start] = span
  let lineStart = 0
  for (let line = 0; line < start; line += 1) {
    const newline = source.indexOf('\n', lineStart)
    if (newline < 0) return null
    lineStart = newline + 1
  }
  const headerEnd = source.indexOf('\n', lineStart)
  if (headerEnd < 0) return null
  const dividerEnd = source.indexOf('\n', headerEnd + 1)
  return {
    header: source.slice(lineStart, headerEnd),
    divider: source.slice(headerEnd + 1, dividerEnd < 0 ? source.length : dividerEnd),
  }
}

export function markdownStreamTableChange(previous: string, next: string, head: string):
  | { kind: 'append' | 'replace-tail'; markdown: string }
  | { kind: 'reset' } {
  // 行首空格还没生成 tr；把它当成已渲染的尾行会删掉前一行。
  const last = previous.lastIndexOf('\n')
  if (last >= 0 && /^[ \t]*$/.test(previous.slice(last + 1))) previous = previous.slice(0, last)
  if (!next.startsWith(previous)) return { kind: 'reset' }
  const more = next.slice(previous.length)
  if (!more || more.startsWith('\n')) return { kind: 'append', markdown: head + more }
  // 分隔行还在变，列对齐或列数都可能改变。
  if (previous.endsWith(head)) return { kind: 'reset' }
  return { kind: 'replace-tail', markdown: head + next.slice(previous.lastIndexOf('\n')) }
}

/**
 * 流式 Markdown 分块：已闭合块可以缓存 DOM/解析结果，每次增量只重渲染未闭合的 tail；
 * 与 T3 Code 的 splitMarkdownStreamBlocks 同一思路（不跨代码围栏切块）。
 */
export function splitMarkdownStreamBlocks(source: string): MarkdownStreamBlocks {
  const text = source.replace(/\r\n?/g, '\n')
  if (text.trim() === '' && (text === '' || text.endsWith('\n'))) return { finished: [], tail: '' }
  const blocks: string[] = []
  let current: string[] = []
  let fence: { marker: string; len: number } | null = null
  const flush = (): void => {
    if (current.length === 0) return
    const block = current.join('\n').replace(/^\n+|\n+$/g, '')
    current = []
    if (block.trim() !== '') blocks.push(block)
  }
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    // 单个末尾换行产生的空串不代表段落已闭合。
    if (index === lines.length - 1 && line === '' && text.endsWith('\n')) continue
    if (fence) {
      current.push(line)
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close && close[1]![0] === fence.marker && close[1]!.length >= fence.len) fence = null
      continue
    }
    const candidate = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    const open = candidate && !(candidate[1]![0] === '`' && candidate[2]!.includes('`')) ? candidate : null
    if (open) {
      fence = { marker: open[1]![0]!, len: open[1]!.length }
      current.push(line)
      continue
    }
    if (line.trim() === '') {
      if (index === lines.length - 1 && !text.endsWith('\n')) {
        current.push(line)
        continue
      }
      flush()
      continue
    }
    current.push(line)
  }
  const tail = current.join('\n').replace(/^\n+|\n+$/g, '')
  return { finished: blocks, tail }
}
