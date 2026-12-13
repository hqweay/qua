/**
 * Markdown → 解析描述树的**入口**（兼容面）。
 *
 * 手写行扫描已经退场：真正的解析前端在 `decode.ts`（markdown-it → mdast），
 * 形状判断在 `map.ts`（mdast → `ParsedBlock`）。这里只把两段接起来，保留
 * `parseMarkdown` 这个调用点（粘贴、机器接口、测试都从它进）。
 *
 * 不在这里做第二份判断：任何「这个构造落成什么」的规则都只准住在 `map.ts`。
 */
import { decodeMarkdown, type DecodeMarkdownOptions } from './decode.ts'
import { blocksOfMdast } from './map.ts'
import type { MarkdownParse } from './parsed.ts'

export type { MarkdownParse, ParsedBlock, ParsedInline } from './parsed.ts'

export function parseMarkdown(source: string, opts?: DecodeMarkdownOptions): MarkdownParse {
  return blocksOfMdast(decodeMarkdown(source, opts))
}
