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

/**
 * 流式 Markdown 分块：已闭合块可以缓存 DOM/解析结果，每次增量只重渲染未闭合的 tail；
 * 与 T3 Code 的 splitMarkdownStreamBlocks 同一思路（不跨代码围栏切块）。
 */
export function splitMarkdownStreamBlocks(source: string): MarkdownStreamBlocks {
  const text = source.replace(/\r\n?/g, '\n')
  if (text.trim() === '') return { finished: [], tail: '' }
  const blocks: string[] = []
  let current: string[] = []
  let fence: { marker: string; len: number } | null = null
  const flush = (): void => {
    if (current.length === 0) return
    const block = current.join('\n').replace(/^\n+|\n+$/g, '')
    current = []
    if (block.trim() !== '') blocks.push(block)
  }
  for (const line of text.split('\n')) {
    if (fence) {
      current.push(line)
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (close && close[1]![0] === fence.marker && close[1]!.length >= fence.len) fence = null
      continue
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open) {
      fence = { marker: open[1]![0]!, len: open[1]!.length }
      current.push(line)
      continue
    }
    if (line.trim() === '') {
      flush()
      continue
    }
    current.push(line)
  }
  const tail = current.join('\n').replace(/^\n+|\n+$/g, '')
  return { finished: blocks, tail }
}
