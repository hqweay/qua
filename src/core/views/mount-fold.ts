/**
 * **挂载区首行折叠的纯逻辑**：反链／成员栏的结果首行默认收起，
 * 正文只有一枚普通块引用（可附块标签）、或首行除标签外没有自己的正文时默认展开；
 * 第一层走会话记忆，第二层起交给正文折叠表（见 `FoldDelta`）。
 */
import { isAutoMirrorAliasRoot } from './mirror-title.ts'
import { hasFoldable } from '../model/tree.ts'
import type { Block, FoldState } from '../model/model.ts'
import { ordinaryBlockRef } from '../relations/transparent-ref.ts'
import { blockSummary } from '../relations/ref.ts'
import { tagIdsOf } from '../identity/tags.ts'
import type { FoldDelta } from './fold-sync.ts'

/** 首行默认收不收：没有可收的东西就不记；纯块引用或只有标签（无自身正文）时摊开 */
export function firstLineDefaultFolded(block: Block): boolean {
  if (!hasFoldable(block)) return false
  if (isAutoMirrorAliasRoot(block)) return true
  if (ordinaryBlockRef(block) !== null) return false
  // 首行除标签外没有自己的正文：折起来只剩一枚标签、读不出这一条是什么 ⇒ 默认摊开。
  if (tagIdsOf(block).length > 0 && blockSummary(block) === '') return false
  return true
}

/**
 * 反链／成员大纲的第一层折叠表：第二层起取正文那份，首行按
 * 「手动记过的值 → 默认规则」覆盖；正文对首行的折叠位不参与。
 */
export function mergeOutlineFirstLineFolds(
  main: FoldState | undefined,
  roots: readonly Block[],
  remembered: (blockId: string) => boolean | undefined,
): FoldState {
  const rootIds = new Set<string>()
  for (const b of roots) rootIds.add(b.id)
  const out: FoldState = {}
  for (const [id, value] of Object.entries(main ?? {})) {
    if (value === true && !rootIds.has(id)) out[id] = true
  }
  for (const b of roots) {
    const explicit = remembered(b.id)
    if (explicit ?? firstLineDefaultFolded(b)) out[b.id] = true
  }
  return out
}

/** 只给新进入结果列的具名页面和标签设默认值，留在列中的行保留用户的展开选择。 */
export function foldNewNamedRows(doc: { roots: readonly Block[]; folded?: FoldState }, roots: readonly Block[]): FoldState {
  const previous = new Set(doc.roots.map(b => b.id))
  let next: FoldState | undefined
  for (const b of roots) {
    if (previous.has(b.id) || doc.folded?.[b.id] || !isAutoMirrorAliasRoot(b) || !hasFoldable(b)) continue
    next ??= { ...doc.folded }
    next[b.id] = true
  }
  return next ?? doc.folded ?? {}
}

/** 去掉首行 id 的折叠表（第二层的身体折叠来自正文，首行不借正文的位） */
export function withoutFoldIds(table: FoldState | undefined, ids: ReadonlySet<string>): FoldState {
  const out: FoldState = {}
  for (const [id, value] of Object.entries(table ?? {})) {
    if (value === true && !ids.has(id)) out[id] = true
  }
  return out
}

/**
 * 把一份折叠差量拆成「首行（只在本次运行的会话里记）」与「第二层起（交给正文）」。
 * 首行的身体折叠位一并丢掉：首行不把任何折叠写回正文。
 */
export function splitFoldDeltaByFirstLine(
  delta: FoldDelta,
  firstLineIds: ReadonlySet<string>,
): { firstLine: Record<string, boolean>; shared: FoldDelta } {
  const firstLine: Record<string, boolean> = {}
  const shared: FoldDelta = { folded: {}, bodyFolded: {} }
  for (const [id, folded] of Object.entries(delta.folded)) {
    if (firstLineIds.has(id)) firstLine[id] = folded
    else shared.folded[id] = folded
  }
  for (const [id, folded] of Object.entries(delta.bodyFolded)) {
    if (!firstLineIds.has(id)) shared.bodyFolded[id] = folded
  }
  return { firstLine, shared }
}

/** 会话记忆键：同一库、同一位置（页面/侧槽卡）、同一栏、同一结果块 */
export function firstLineFoldKey(
  repoId: string,
  location: string,
  column: string,
  blockId: string,
): string {
  return `${repoId}\u0000${location}\u0000${column}\u0000${blockId}`
}
