/**
 * **指针 → 可见行** 的唯一映射。
 *
 * 指针只给一个 y；「这一 y 属于哪一行、这一行能落什么」不是每个事件面各算一遍。
 * 属性块的身体里会渲染查询结果等**不在 `rows()` 里的 `.blk`**，日记/定义标题又是
 * **只读投影**——这些都是行本身的能力，不是某个入口的私事。各入口只选意图：
 *
 * - `caret`：可写行直接落；只读身份行落第一条可写内容；没有内容才聚焦身份块。
 * - `selectable`：只认能整块操作的模型行；指针在行间缝隙或越界时取最近行。
 *
 * DOM 只提供几何；「是不是日记/定义、能不能整块选」读模型。
 */
import { isJournalBlock, isPropDefBlock, type Block } from '../../core/model/model.ts'
import type { VisibleRow } from '../../core/model/tree.ts'
import { rowTxEl } from './row-dom.ts'

export interface RowHit {
  id: string
  block: Block
  depth: number
  el: HTMLElement
}

export type RowHitMode = 'any' | 'selectable'

export interface RowHost {
  rows(): readonly VisibleRow[]
  rowOf(id: string): VisibleRow | undefined
  rowEl(id: string): HTMLElement | null
}

export type CaretTarget = { kind: 'caret'; id: string } | { kind: 'focus'; id: string }

/** 能整块操作的行；日记日期与字段定义名是只读投影，不进块选区。 */
export function rowSelectable(block: Block): boolean {
  return !isJournalBlock(block) && !isPropDefBlock(block)
}

function visibleRows(host: RowHost): RowHit[] {
  const out: RowHit[] = []
  for (const row of host.rows()) {
    if (row.hidden) continue
    const el = host.rowEl(row.block.id)
    if (el) out.push({ id: row.block.id, block: row.block, depth: row.depth, el })
  }
  return out
}

function rowHitOf(host: RowHost, row: VisibleRow, mode: RowHitMode): RowHit | undefined {
  if (row.hidden || (mode === 'selectable' && !rowSelectable(row.block))) return undefined
  const el = host.rowEl(row.block.id)
  return el ? { id: row.block.id, block: row.block, depth: row.depth, el } : undefined
}

export function rowHitById(host: RowHost, id: string, mode: RowHitMode = 'any'): RowHit | undefined {
  const row = host.rowOf(id)
  return row ? rowHitOf(host, row, mode) : undefined
}

/**
 * 指针纵向命中的行；命中不到时取**最近的一行**。行间缝隙、首行上方、末行下方
 * 都仍属于「拖到这里」——落空会让调用方回退到起点，选区瞬间缩成一块。
 */
export function rowHitByY(host: RowHost, y: number, mode: RowHitMode = 'any'): RowHit | undefined {
  const rows = visibleRows(host).filter((row) => mode !== 'selectable' || rowSelectable(row.block))
  if (rows.length === 0) return undefined
  const hit = rows.find((row) => {
    const r = row.el.getBoundingClientRect()
    return y >= r.top && y <= r.bottom
  })
  if (hit) return hit
  let best = rows[0]!
  let bestDist = Infinity
  for (const row of rows) {
    const r = row.el.getBoundingClientRect()
    const dist = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
    if (dist < bestDist) {
      bestDist = dist
      best = row
    }
  }
  return best
}

function writable(row: RowHit): boolean {
  const tx = rowTxEl(row.el)
  return Boolean(tx?.isContentEditable) && !tx?.closest('[data-readonly]')
}

/**
 * **光标意图**：返回落字目标，或「这一行只能聚焦」。
 *
 * 日记日期与字段定义名都没有行内改字路径；有子内容就落第一条可写内容
 * （用户要的是「从这一天/这个定义开始」），没有子内容才退到聚焦身份块。
 */
export function caretTargetOf(host: RowHost, row: RowHit): CaretTarget {
  if (writable(row)) return { kind: 'caret', id: row.id }
  const identity = isJournalBlock(row.block) || isPropDefBlock(row.block)
  if (!identity) return { kind: 'caret', id: row.id }
  const rows = visibleRows(host)
  const start = rows.findIndex((r) => r.id === row.id)
  if (start < 0) return { kind: 'caret', id: row.id }
  for (let i = start + 1; i < rows.length; i++) {
    const next = rows[i]!
    if (next.depth <= row.depth) break
    if (writable(next)) return { kind: 'caret', id: next.id }
  }
  // 日记没有正文时仍回原行（旧行为）；字段定义没有内容时唯一动作是聚焦定义。
  return isPropDefBlock(row.block) ? { kind: 'focus', id: row.id } : { kind: 'caret', id: row.id }
}
