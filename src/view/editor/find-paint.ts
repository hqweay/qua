/**
 * 页内查找的**显示文本** → DOM Range 映射：与 `hit-paint.ts` 的 plain 坐标不同，
 * 这里的偏移是「屏幕上读出来的字」——文本 run、引用 `[[名]]`、`#标签`、外链文字、
 * 文件 chip 名字与公式源都按渲染顺序拼在一起；块标签 chip 与块下属性读投影的值
 * 各自是独立的文字段（不跨段拼词）。
 *
 * 绘制仍只走 `CSS.highlights`（不往 DOM 插标记）：行被重画后由调用方重算 Range。
 */
import type { PlainSpan } from './hit-paint.ts'
import { clearHits, setHighlight, type HighlightPaintOpts } from './hit-paint.ts'

export type FindSlot = 'body' | 'tag' | 'prop'

interface Piece {
  start: number
  len: number
  /** 普通文本节点片段（光标锚的零宽空格不占格） */
  node?: Text
  map?: readonly number[]
  /** 数学原子：渲染后的文字不逐字对应 TeX，命中落在整枚公式上 */
  atom?: HTMLElement
}

function piecesOf(host: HTMLElement, slot: FindSlot): Piece[] {
  const out: Piece[] = []
  let off = 0
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      const node = n as Text
      const anchor = node.parentElement?.dataset?.caretAnchor === '1'
      const raw = node.data
      const rawPos: number[] = []
      for (let i = 0; i < raw.length; i++) {
        if (anchor && raw[i] === '\u200B') continue
        rawPos.push(i)
      }
      if (rawPos.length === 0) return
      out.push({ start: off, len: rawPos.length, node, map: [...rawPos, raw.length] })
      off += rawPos.length
      return
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return
    const el = n as HTMLElement
    if (slot === 'body') {
      if (el.dataset.tagId !== undefined) return
      if (el.dataset.atomKind === 'math') {
        const tex = el.dataset.refLabel ?? ''
        if (tex !== '') {
          out.push({ start: off, len: tex.length, atom: el })
          off += tex.length
        }
        return
      }
    }
    for (const child of Array.from(el.childNodes)) walk(child)
  }
  for (const child of Array.from(host.childNodes)) walk(child)
  return out
}

function atomPoint(atom: HTMLElement, side: 'before' | 'after'): { container: Node; offset: number } | null {
  const parent = atom.parentNode
  if (!parent) return null
  const index = Array.from(parent.childNodes).indexOf(atom)
  if (index < 0) return null
  return { container: parent, offset: side === 'before' ? index : index + 1 }
}

function pointAt(
  pieces: readonly Piece[],
  off: number,
  side: 'start' | 'end',
): { container: Node; offset: number } | null {
  for (const p of pieces) {
    if (p.atom) {
      if (off < p.start || off > p.start + p.len) continue
      const before = side === 'start' ? off !== p.start + p.len : off === p.start
      return atomPoint(p.atom, before ? 'before' : 'after')
    }
    if (off >= p.start && off <= p.start + p.len) {
      return { container: p.node!, offset: p.map![off - p.start]! }
    }
  }
  const last = pieces[pieces.length - 1]
  if (!last) return null
  if (last.atom) return atomPoint(last.atom, 'after')
  return { container: last.node!, offset: last.map![last.map!.length - 1]! }
}

/**
 * 在给定宿主内把显示文本偏移映射成 Range。
 * `slot` 决定子树的读数规则（正文跳过标签槽、数学公式整枚作一段；标签/属性读纯文本）。
 */
export function rangeAtDisplaySpan(host: HTMLElement, span: PlainSpan, slot: FindSlot = 'body'): Range | null {
  const pieces = piecesOf(host, slot)
  const a = pointAt(pieces, span.start, 'start')
  const b = pointAt(pieces, span.end, 'end')
  if (!a || !b) return null
  const range = document.createRange()
  try {
    range.setStart(a.container, a.offset)
    range.setEnd(b.container, b.offset)
  } catch {
    return null
  }
  return range
}

export interface FindPaintTarget {
  el: HTMLElement
  slot: FindSlot
  spans: readonly PlainSpan[]
}

export function paintFindSpans(
  targets: readonly FindPaintTarget[],
  key: string,
  opts: HighlightPaintOpts = {},
): Range[] {
  if (targets.length === 0) {
    clearHits(key)
    return []
  }
  const ranges: Range[] = []
  for (const target of targets) {
    for (const span of target.spans) {
      const r = rangeAtDisplaySpan(target.el, span, target.slot)
      if (r) ranges.push(r)
    }
  }
  setHighlight(key, ranges, opts)
  return ranges
}
