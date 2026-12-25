/**
 * **写卡记号**：行尾的 `>>`、`::`、`;;`、`#card`，和行内的 `{{ }}`（纯函数，编辑层只管什么时候问）。
 *
 * 记号只负责起头，认出来就换成箭头／挖空，正文里不留它。所以「是不是卡」没有第二个答案：
 * 看有没有箭头，不看有没有标签。中文输入法打出来的 `》》`、`｛｛｝｝` 是同一个记号。
 */
import {
  cardRunOf,
  clozeOf,
  clozePartsOf,
  isBlankContent,
  normalizeRuns,
  plainLen,
  runAtCell,
  setCloze,
  sliceRuns,
  spliceRuns,
  withCloze,
  type CardDir,
  type Content,
  type Run,
} from '../model/runs.ts'
import { uuidv7Hex } from '../model/ids.ts'
import { cardArrowOf } from './card.ts'

/** 一格一个字符：原子占位、行内代码占位（代码里的 `>>`、`{{` 就是代码） */
const HOLE = '\uFFFC'
function cellsOf(content: Content): string {
  let out = ''
  for (const r of content) out += r.t === 'text' ? (r.marks?.code ? HOLE.repeat(r.v.length) : r.v) : HOLE
  return out
}

/** 光标前刚好收成一个记号 ⇒ 换好的正文与新光标；不是 ⇒ `null` */
export function cardMarkerAt(content: Content, off: number): { content: Run[]; caret: number } | null {
  const text = cellsOf(content)
  return arrowMarker(content, text, off) ?? clozeMarker(content, text, off)
}

const ARROW = /[ \u3000]*(?:>>|》》|＞＞|(?<=[ \u3000])#(?:card|闪卡)[ \u3000])$/i
/** `::` 考两个方向，`;;` 只考一个。要等空格或回车才认：`std::` 后面接着写的是代码 */
const PAIR = /[ \u3000]*(?:(::|：：)|;;|；；)[ \u3000]$/

function arrowMarker(content: Content, text: string, off: number): { content: Run[]; caret: number } | null {
  if (off !== text.length) return null
  const plain = ARROW.exec(text)
  if (plain) return withArrow(content, plain.index, off)
  const pair = PAIR.exec(text)
  return pair ? withArrow(content, pair.index, off, pair[1] ? 'both' : 'forward') : null
}

/** 行尾停在一个等边界的记号上时按了回车：回车与空格是同一个边界 */
export function cardMarkerOnEnter(content: Content): { content: Run[]; caret: number } | null {
  const end = plainLen(content)
  return cardMarkerAt(spliceRuns(content, end, end, ' '), end + 1)
}

/** 把 `[from, to)` 换成箭头。已有箭头、或左边没有题目 ⇒ `null` */
export function withArrow(content: Content, from: number, to: number, dir: CardDir = 'forward'): { content: Run[]; caret: number } | null {
  if (cardArrowOf(content) || isBlankContent(sliceRuns(content, 0, from))) return null
  return { content: spliceRuns(content, from, to, [cardRunOf(dir)]), caret: from + 1 }
}

function clozeMarker(content: Content, text: string, off: number): { content: Run[]; caret: number } | null {
  if (!/(?:\}\}|｝｝)$/.test(text.slice(0, off))) return null
  const open = Math.max(text.lastIndexOf('{{', off - 3), text.lastIndexOf('｛｛', off - 3))
  if (open < 0) return null
  const inner = sliceRuns(content, open + 2, off - 2)
  if (isBlankContent(inner) || !canCloze(inner)) return null
  const next = [...sliceRuns(content, 0, open), ...inner, ...sliceRuns(content, off, plainLen(content))]
  return { content: setCloze(normalizeRuns(next), open, off - 4, uuidv7Hex()), caret: off - 4 }
}

/** 箭头不能是答案；已经是答案的字也不再套一层 */
function canCloze(runs: Content): boolean {
  return runs.every((r) => r.t !== 'card' && clozeOf(r) === undefined)
}

/** 这一行里的挖空 id，按出现先后；合并过的只算一个 */
export function clozeIdsOf(content: Content): string[] {
  return [...new Set(content.map(clozeOf).filter((x): x is string => x !== undefined))]
}

/** 几处挖空合成一张卡：一起盖住、一起答。沿用排在最前那处的 id，它的进度留着 */
export function mergeClozes(content: Content, ids: readonly string[]): Run[] | null {
  const mine = clozeIdsOf(content).filter((id) => ids.includes(id))
  if (mine.length < 2) return null
  const first = mine[0]!
  return normalizeRuns(content.map((r) => (mine.includes(clozeOf(r) ?? '') ? withCloze(r, first) : r)))
}

/** 拆回一处一张：第一处留着原来的 id 和进度，其余是新卡 */
export function splitCloze(content: Content, id: string): Run[] | null {
  if (clozePartsOf(content, id).length < 2) return null
  let own: string | null = null
  let part = -1
  return normalizeRuns(
    content.map((r) => {
      if (clozeOf(r) !== id) {
        own = null
        return r
      }
      if (own === null) own = ++part === 0 ? id : uuidv7Hex()
      return withCloze(r, own)
    }),
  )
}

/** 划选后挖空／取消：选区已经全是答案 ⇒ 取消，否则挖成一处 */
export function toggleCloze(content: Content, start: number, end: number): Run[] | null {
  const picked = sliceRuns(content, start, end)
  if (isBlankContent(picked) || picked.some((r) => r.t === 'card')) return null
  if (canCloze(picked)) return setCloze(content, start, end, uuidv7Hex())
  if (!picked.every((r) => clozeOf(r) !== undefined)) return null
  // 只选中答案的一部分也算「取消这一处」：留半个答案不是用户要的
  const ids = new Set(picked.map(clozeOf))
  let from = start
  let to = end
  const idAt = (cell: number): string | undefined => {
    const r = runAtCell(content, cell)
    return r ? clozeOf(r) : undefined
  }
  while (from > 0 && idAt(from - 1) !== undefined && ids.has(idAt(from - 1))) from--
  while (to < plainLen(content) && idAt(to) !== undefined && ids.has(idAt(to))) to++
  return setCloze(content, from, to, undefined)
}
