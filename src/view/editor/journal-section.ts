/**
 * 日记段之间的几何留白（只用于虚拟化高度索引）。
 *
 * CSS 把段间留白画在 `.sec:not(:first-child)` 上：`--ui-gap-6`(24) +
 * `--ui-gap-4`(10) + 1px 上边线 = 35px。高度索引按行记账，必须把这 35px
 * 记到**段根行**上，否则窗口外的段根占位不含它，多段日记的总高系统性偏短。
 *
 * 判据与 CSS 的 `:not(:first-child)` 对齐：第一段根没有留白，之后每个日记段根
 * 带一份。只扫新增行用于下滚追加。
 */
import { isJournalBlock, type VisibleRow } from '../../core/index.ts'

/** 与 tokens.css 的 `--ui-gap-6` + `--ui-gap-4` + `--ui-sep` 同源 */
export const JOURNAL_SECTION_GAP_H = 35

export interface JournalSectionGaps {
  ids: Set<string>
  hasRoot: boolean
}

export function journalSectionGaps(rows: readonly VisibleRow[]): JournalSectionGaps {
  const meta: JournalSectionGaps = { ids: new Set(), hasRoot: false }
  appendJournalSectionGaps(meta, rows)
  return meta
}

/** 追加一批顶端根行：只扫新增行，返回这批里需要段间留白的根 id。 */
export function appendJournalSectionGaps(meta: JournalSectionGaps, added: readonly VisibleRow[]): Set<string> {
  const addedIds = new Set<string>()
  let seenRoot = meta.hasRoot
  for (const r of added) {
    if (r.depth !== 0) continue
    if (seenRoot && isJournalBlock(r.block)) {
      meta.ids.add(r.block.id)
      addedIds.add(r.block.id)
    }
    seenRoot = true
  }
  meta.hasRoot = seenRoot
  return addedIds
}
