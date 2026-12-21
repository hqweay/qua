/**
 * **mdast 节点 → 源文区间**。
 *
 * 位置追踪只在 `decodeMarkdownWithSource` 里开启，普通解析（块粘贴/导出/契约）
 * 不付这份成本。这里做两件事：
 * 1. 行内 token 的区间（`token-spans.ts`）先对到行内文本，再对到源文；
 * 2. 行内容/表头单元格与源文行逐行对齐，保留转义与实体造成的源字符跨度。
 *
 * 所有偏移都回到**输入源文**（`toRaw` 已吸收 CRLF 归一与全角列表标记插入）；
 * 不在这一层做 DOM 或渲染判断。
 */
import type { Token } from 'markdown-it'
import { normalizeSegments, sliceSegments, sourceBoundsOfSegments, type SourceSegment } from './source-map.ts'
import { tokenSpan } from './token-spans.ts'

type GuardedPiece = { at: number; len: number; src: number; srcEnd?: number }

interface LineMatch {
  pieces: GuardedPiece[]
  /** 匹配结束在 rawLine 内的下标（单元格游标用） */
  end: number
}

function leadingSpaces(s: string): number {
  let i = 0
  while (i < s.length && s[i] === ' ') i++
  return i
}

/** 在一行 raw 内按字符顺序对齐 content；`\X` 转义折成一个源区间。 */
function alignContentToRaw(content: string, raw: string, startAt: number): LineMatch | null {
  if (content === '') return { pieces: [], end: startAt }
  const exact = raw.indexOf(content, startAt)
  if (exact >= 0) return { pieces: [{ at: 0, len: content.length, src: exact }], end: exact + content.length }
  let ci = 0
  let ri = startAt
  let runAt = 0
  let runSrc = 0
  let runLen = 0
  const pieces: GuardedPiece[] = []
  const flush = (): void => {
    if (runLen > 0) pieces.push({ at: runAt, len: runLen, src: runSrc })
    runLen = 0
  }
  while (ci < content.length && ri < raw.length) {
    if (raw[ri] === '\\' && ri + 1 < raw.length && (raw[ri + 1] === content[ci] || content[ci] === '\\')) {
      const escaped = raw[ri + 1]!
      if (escaped === content[ci]) {
        flush()
        pieces.push({ at: ci, len: 1, src: ri, srcEnd: ri + 2 })
        ci++
        ri += 2
        continue
      }
    }
    if (raw[ri] === content[ci]) {
      if (runLen === 0) {
        runAt = ci
        runSrc = ri
      }
      runLen++
      ci++
      ri++
      continue
    }
    // 只有当 raw 当前字符不是内容字符时才跳过（前面已有匹配时跳空白/前缀）
    ri++
  }
  if (ci < content.length) return null
  flush()
  return { pieces, end: ri }
}

function linePaddingPieces(rawLine: string, contentLine: string): LineMatch | null {
  if (contentLine === '') return { pieces: [], end: 0 }
  if (rawLine.endsWith(contentLine)) {
    const src = rawLine.length - contentLine.length
    return { pieces: [{ at: 0, len: contentLine.length, src }], end: rawLine.length }
  }
  const direct = rawLine.indexOf(contentLine)
  if (direct >= 0) {
    return { pieces: [{ at: 0, len: contentLine.length, src: direct }], end: direct + contentLine.length }
  }
  const trimmed = contentLine.trim()
  if (trimmed !== '') {
    const at = rawLine.indexOf(trimmed)
    if (at >= 0) {
      return {
        pieces: [{ at: 0, len: contentLine.length, src: at }],
        end: at + trimmed.length,
      }
    }
  }
  return alignContentToRaw(contentLine, rawLine, 0)
}

export class SourcePositions {
  private readonly lines: string[]
  private readonly lineStarts: number[]
  private readonly toRaw: (guardedOffset: number) => number
  private readonly store = new WeakMap<object, readonly SourceSegment[]>()

  constructor(guarded: string, toRaw: (guardedOffset: number) => number) {
    this.lines = guarded.split('\n')
    this.lineStarts = []
    let pos = 0
    for (const line of this.lines) {
      this.lineStarts.push(pos)
      pos += line.length + 1
    }
    this.toRaw = toRaw
  }

  set(node: object, segments: readonly SourceSegment[]): void {
    const normalized = normalizeSegments(segments)
    if (normalized.length > 0) this.store.set(node, normalized)
  }

  get(node: object): readonly SourceSegment[] | undefined {
    return this.store.get(node)
  }

  lineText(index: number): string {
    return this.lines[index] ?? ''
  }

  private rawPiece(lineIndex: number, piece: GuardedPiece, contentAt: number): SourceSegment | null {
    if (piece.len <= 0) return null
    const base = this.lineStarts[lineIndex] ?? 0
    if (piece.srcEnd !== undefined) {
      return {
        at: contentAt + piece.at,
        len: piece.len,
        src: this.toRaw(base + piece.src),
        srcEnd: this.toRaw(base + piece.srcEnd),
      }
    }
    return {
      at: contentAt + piece.at,
      len: piece.len,
      src: this.toRaw(base + piece.src),
    }
  }

  private convertLinePieces(lineIndex: number, pieces: readonly GuardedPiece[], contentAt: number): SourceSegment[] {
    const out: SourceSegment[] = []
    for (const piece of pieces) {
      const converted = this.rawPiece(lineIndex, piece, contentAt)
      if (converted) out.push(converted)
    }
    return normalizeSegments(out)
  }

  private newlineSegment(lineIndex: number, at: number): SourceSegment {
    const base = this.lineStarts[lineIndex] ?? 0
    const guardNewline = base + (this.lines[lineIndex]?.length ?? 0)
    return {
      at,
      len: 1,
      src: this.toRaw(guardNewline),
      srcEnd: this.toRaw(guardNewline + 1),
    }
  }

  private contentMapForLines(content: string, startLine: number, endLine: number): SourceSegment[] {
    const contentLines = content.split('\n')
    const out: SourceSegment[] = []
    let contentAt = 0
    let rawLine = startLine
    for (let i = 0; i < contentLines.length; i++) {
      const contentLine = contentLines[i]!
      let matchedLine = -1
      let matched: LineMatch | null = null
      for (let r = rawLine; r < endLine; r++) {
        const raw = this.lines[r] ?? ''
        const match = linePaddingPieces(raw, contentLine)
        if (match) {
          matchedLine = r
          matched = match
          break
        }
      }
      if (matchedLine < 0) {
        matchedLine = Math.min(Math.max(rawLine, 0), Math.max(0, this.lines.length - 1))
        const raw = this.lines[matchedLine] ?? ''
        const fallback = alignContentToRaw(contentLine, raw, 0) ?? { pieces: [], end: 0 }
        matched = fallback
      }
      if (matched) out.push(...this.convertLinePieces(matchedLine, matched.pieces, contentAt))
      contentAt += contentLine.length
      if (i < contentLines.length - 1) {
        out.push(this.newlineSegment(matchedLine, contentAt))
        contentAt += 1
      }
      rawLine = Math.max(rawLine, matchedLine + 1)
    }
    return normalizeSegments(out)
  }

  /** inline token 的 content → content 内偏移 → 源文；再给每个子 token 算区间。 */
  inlineSources(inline: Token): Map<Token, readonly SourceSegment[]> {
    const content = inline.content ?? ''
    const map = inline.map
    const contentMap =
      map && map.length === 2 ? this.contentMapForLines(content, map[0]!, map[1]!) : []
    return this.tokenSources(content, contentMap, inline.children ?? [])
  }

  /** 表格单元格：inline token 没有 map，按行内游标从 raw 行里对齐（支持 `\|`）。 */
  cellSources(inline: Token, lineIndex: number, rowCursor: { pos: number }): Map<Token, readonly SourceSegment[]> {
    const content = inline.content ?? ''
    const rawLine = this.lines[lineIndex] ?? ''
    const match = alignContentToRaw(content, rawLine, rowCursor.pos)
    if (!match) return new Map()
    rowCursor.pos = match.end
    const contentMap = this.convertLinePieces(lineIndex, match.pieces, 0)
    return this.tokenSources(content, contentMap, inline.children ?? [])
  }

  private tokenSources(
    content: string,
    contentMap: readonly SourceSegment[],
    children: readonly Token[],
  ): Map<Token, readonly SourceSegment[]> {
    const sources = new Map<Token, readonly SourceSegment[]>()
    const slice = (from: number, to: number): SourceSegment[] => {
      const a = Math.max(0, Math.min(content.length, from))
      const b = Math.max(a, Math.min(content.length, to))
      return sliceSegments(contentMap, a, b)
    }
    const boundsOf = (from: number, to: number): { start: number; end: number } | null =>
      sourceBoundsOfSegments(slice(from, to) as SourceSegment[])
    const set = (token: Token, segments: SourceSegment[]): void => {
      if (segments.length > 0) sources.set(token, segments)
    }
    let cursor = 0
    type Frame = { kind: 'token'; token: Token } | { kind: 'markEnd'; end: number }
    const stack: Frame[] = [...children].reverse().map((token) => ({ kind: 'token', token }))

    while (stack.length > 0) {
      const frame = stack.pop()!
      if (frame.kind === 'markEnd') {
        cursor = Math.max(cursor, frame.end)
        continue
      }
      const token = frame.token
      {
        const span = tokenSpan(token)
        switch (token.type) {
          case 'text': {
            if (token.content === '') break
            const found = content.indexOf(token.content, cursor)
            const at = found >= 0 ? found : cursor
            set(token, slice(at, at + token.content.length))
            cursor = Math.min(content.length, at + token.content.length)
            break
          }
          case 'text_literal': {
            const start = span?.start ?? cursor
            const end = span?.end ?? start + token.content.length
            const raw = content.slice(start, end)
            if (raw === token.content) {
              set(token, slice(start, end))
            } else if (raw.startsWith('\\') && raw.slice(1) === token.content) {
              set(token, slice(start + 1, end))
            } else {
              const bounds = boundsOf(start, end)
              if (bounds) {
                const segments: SourceSegment[] = []
                for (let i = 0; i < token.content.length; i++) {
                  segments.push({ at: i, len: 1, src: bounds.start, srcEnd: bounds.end })
                }
                set(token, segments)
              }
            }
            cursor = Math.max(cursor, end)
            break
          }
          case 'softbreak': {
            let idx = -1
            if (span) {
              const at = content.indexOf('\n', Math.max(cursor, span.start))
              if (at >= 0 && at < span.end) idx = at
              else idx = content.indexOf('\n', span.start)
            } else idx = content.indexOf('\n', cursor)
            if (idx >= 0) set(token, slice(idx, idx + 1))
            cursor = span ? Math.max(cursor, span.end) : idx >= 0 ? idx + 1 : cursor
            break
          }
          case 'hardbreak': {
            cursor = span ? Math.max(cursor, span.end) : cursor + 1
            break
          }
          case 'code_inline': {
            const start = span?.start ?? content.indexOf('`', cursor)
            const end = span?.end ?? (start >= 0 ? content.indexOf('`', start + 1) + 1 : -1)
            if (start >= 0 && end > start) {
              const markup = token.markup || '`'
              const innerStart = start + markup.length
              const innerEnd = Math.max(innerStart, end - markup.length)
              const inner = content.slice(innerStart, innerEnd).replace(/\n/g, ' ')
              const trim = inner.startsWith(' ') && inner.endsWith(' ') && /[^ ]/.test(inner) ? 1 : 0
              const expectedLen = inner.length - trim * 2
              if (token.content.length === expectedLen) {
                set(token, slice(innerStart + trim, innerStart + trim + token.content.length))
              } else {
                const at = content.indexOf(token.content, innerStart)
                if (at >= 0) set(token, slice(at, at + token.content.length))
              }
              cursor = Math.max(cursor, end)
            }
            break
          }
          case 'html_inline': {
            const start = span?.start ?? cursor
            const end = span?.end ?? start + token.content.length
            const raw = content.slice(start, end)
            if (raw === token.content) set(token, slice(start, end))
            else if (raw.includes(token.content)) {
              const at = raw.indexOf(token.content)
              set(token, slice(start + at, start + at + token.content.length))
            }
            cursor = Math.max(cursor, end)
            break
          }
          case 'mark': {
            if (span) stack.push({ kind: 'markEnd', end: span.end })
            const kids = token.children ?? []
            for (let i = kids.length - 1; i >= 0; i--) stack.push({ kind: 'token', token: kids[i]! })
            break
          }
          case 'link_open':
            break
          case 'link_close':
          case 'image':
          case 'math_inline':
          case 'em_open':
          case 'strong_open':
          case 's_open':
          case 'em_close':
          case 'strong_close':
          case 's_close': {
            if (span) cursor = Math.max(cursor, span.end)
            break
          }
          default: {
            if (span) stack.push({ kind: 'markEnd', end: span.end })
            const kids = token.children ?? []
            for (let i = kids.length - 1; i >= 0; i--) stack.push({ kind: 'token', token: kids[i]! })
            break
          }
        }
      }
    }
    return sources
  }

  /** 代码块 / HTML 块：按行把渲染文本对回源文行。 */
  blockTextSegments(token: Token, value: string): SourceSegment[] {
    if (value === '') return []
    const map = token.map
    if (!map || map.length !== 2) return []
    const contentLines = value.split('\n')
    const out: SourceSegment[] = []
    let contentAt = 0
    let rawLine = token.type === 'fence' ? map[0]! + 1 : map[0]!
    const endLine = map[1]!
    for (let i = 0; i < contentLines.length; i++) {
      const line = contentLines[i]!
      let matchedLine = -1
      let matched: LineMatch | null = null
      for (let r = rawLine; r < endLine; r++) {
        const raw = this.lines[r] ?? ''
        const candidate =
          raw.endsWith(line) || raw.includes(line)
            ? linePaddingPieces(raw, line)
            : alignContentToRaw(line, raw, 0)
        if (candidate) {
          matchedLine = r
          matched = candidate
          break
        }
      }
      if (matchedLine < 0) {
        matchedLine = Math.min(Math.max(rawLine, 0), Math.max(0, this.lines.length - 1))
        const raw = this.lines[matchedLine] ?? ''
        matched = { pieces: line === '' ? [] : [{ at: 0, len: line.length, src: Math.min(leadingSpaces(raw), Math.max(0, raw.length - line.length)) }], end: raw.length }
      }
      if (matched) out.push(...this.convertLinePieces(matchedLine, matched.pieces, contentAt))
      contentAt += line.length
      if (i < contentLines.length - 1) {
        out.push(this.newlineSegment(matchedLine, contentAt))
        contentAt += 1
      }
      rawLine = Math.max(rawLine, matchedLine + 1)
    }
    return normalizeSegments(out)
  }
}

