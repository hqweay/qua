/**
 * 可见行的派生元数据：祖先链、引述组尾、段尾。
 *
 * 全量重排与日记流追加共用这一份判据。追加只允许顶端追加（新行从 depth 0 开始，
 * 旧行不会变样），所以逐批并入「这一批自己算出的结果」与全量重算等价；
 * `tests/row-meta.test.ts` 钉住这条等价性。
 */
import { cardSidesOf } from '../../core/cards/card.ts'
import { isBlankContent } from '../../core/model/runs.ts'
import {
  ancestorsByBlockId,
  quoteTailIds,
  sectionTailIds,
  styleOf,
  type VisibleRow,
} from '../../core/index.ts'

export interface RowMeta {
  ancestors: Map<string, string[]>
  quoteTails: Set<string>
  tailRows: Set<string>
}

/** 段根 id → 该段最后一个可见行 id（段尾挂载区的高度记在这一行上）。 */
export function sectionTailByRoot(rows: readonly VisibleRow[]): Map<string, string> {
  const out = new Map<string, string>()
  let rootId: string | null = null
  let last: string | null = null
  for (const r of rows) {
    if (r.depth === 0) {
      if (rootId !== null && last !== null) out.set(rootId, last)
      rootId = r.block.id
    }
    last = r.block.id
  }
  if (rootId !== null && last !== null) out.set(rootId, last)
  return out
}

export function rowMetaOf(rows: readonly VisibleRow[]): RowMeta {
  return {
    ancestors: ancestorsByBlockId(rows),
    quoteTails: quoteTailIds(rows),
    tailRows: sectionTailIds(rows),
  }
}

/**
 * 标题卡的答案范围：这一行后面、到下一个同级或更高的标题为止。
 *
 * 判据与 `answerBlocksOf` 同一条，只是按可见行说：标题的答案常常与标题平级，
 * 不画出来就没人知道哪几段算答案。
 */
export function cardScopeRows(rows: readonly VisibleRow[]): Set<string> {
  const out = new Set<string>()
  let from: number | null = null
  for (const r of rows) {
    if (from !== null && (r.depth < from || (r.depth === from && styleOf(r.block) === 'h'))) from = null
    if (from !== null) out.add(r.block.id)
    if (styleOf(r.block) !== 'h') continue
    const sides = cardSidesOf(r.block.content)
    if (sides && isBlankContent(sides.right)) from ??= r.depth
  }
  return out
}

/** 顶端追加一批可见行：只算新增行，结果并入已有集合。 */
export function appendRowMeta(meta: RowMeta, added: readonly VisibleRow[]): void {
  for (const [id, chain] of ancestorsByBlockId(added)) meta.ancestors.set(id, chain)
  for (const id of quoteTailIds(added)) meta.quoteTails.add(id)
  for (const id of sectionTailIds(added)) meta.tailRows.add(id)
}
