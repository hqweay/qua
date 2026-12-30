/**
 * 鼠标划选的**模型切片**：把当前选区读成「纯文本投影 + 原 run 行切片」。
 *
 * 纯函数、不碰 DOM：`selToTextRanges` 与 `sliceRuns` 是选区/切分的唯一判据；
 * 这里只决定每一行带出来的是哪些 run（含原子与 marks），复制端把它编码成
 * `kind:'inline'` 载荷，纯文本投影仍走 `copyTextOf`。
 */
import { selToTextRanges, type Sel } from '../../core/model/selection.ts'
import { sliceRuns, type Run } from '../../core/model/runs.ts'
import type { Block, Doc } from '../../core/model/model.ts'
import { copyTextOf } from '../../core/relations/ref.ts'

export interface InlineSelectionSnapshot {
  ids: string[]
  text: string
  lines: Run[][]
  hasAtom: boolean
}

export function sameSelection(a: Sel | null, b: Sel | null): boolean {
  return a === null || b === null
    ? a === b
    : a.aBlock === b.aBlock && a.aOff === b.aOff && a.hBlock === b.hBlock && a.hOff === b.hOff
}

export function inlineSelectionSnapshot(
  doc: Doc,
  sel: Sel,
  find: (id: string) => Block | undefined,
): InlineSelectionSnapshot | null {
  const ranges = selToTextRanges(doc, sel)
  if (ranges.length === 0) return null
  const ids: string[] = []
  const lines: Run[][] = []
  const texts: string[] = []
  let hasAtom = false
  for (const range of ranges) {
    const block = find(range.blockId)
    if (!block) continue
    ids.push(range.blockId)
    const slice = sliceRuns(block.content, range.start, range.end)
    if (slice.some((run) => run.t !== 'text')) hasAtom = true
    lines.push(slice)
    texts.push(copyTextOf(slice, find))
  }
  if (ids.length === 0) return null
  return { ids, text: texts.join('\n'), lines, hasAtom }
}
