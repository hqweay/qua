/**
 * **摘录的行尾出处**：这条摘录引自哪本书、书里的哪一页。
 *
 * 它是**派生 chrome**，不落盘：`_cite` 是唯一真相，页码从 locator 现算（不存快照——
 * 字节内容寻址 ⇒ 位置写一次永久有效，存第二份只会两处不一致）。
 *
 * 三个上下文判据都住这里，因为三个面（正文／卡片／表格）读的是同一行：
 *   · 书还在祖先链上 ⇒ 不写书名（同一页里读者知道自己在哪）；
 *   · 摘录被拖到别处 ⇒ 前缀书名（同备注来源格的「离开宿主说明来路」）；
 *   · 书被删了 ⇒ `dangling`（灰色「原文已删除」，点击给一句实话，不静默消失）。
 */
import type { Index } from '../infra/index-port.ts'
import { indexPathOf } from '../infra/index-port.ts'
import { t } from '../infra/msg.ts'
import type { Block } from '../model/model.ts'
import { citeOf, type CiteLocator } from '../relations/cite.ts'
import { blockLabel } from '../relations/ref.ts'

export interface CiteChipInfo {
  /** 去哪本书（`dangling` 时是那个已经不在的 id） */
  blockId: string
  /** `p.42`／`p.42–43`／`原文`；`dangling` 时是「原文已删除」 */
  label: string
  /** 书不在祖先链上时的书名前缀；在书下 ⇒ 空串 */
  context: string
  dangling: boolean
}

/** 视频时刻只显示到秒：`83.4` → `01:23`；过一小时 `1:02:03`。 */
function videoTimeLabel(at: number): string {
  const total = Math.floor(at)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mmss = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return h > 0 ? `${h}:${mmss}` : mmss
}

function locatorLabel(loc: CiteLocator): string {
  if (loc.kind === 'epub' || loc.kind === 'md') return t('ui.reader.original')
  if (loc.kind === 'video') return videoTimeLabel(loc.at)
  const pages = [...new Set(loc.spans.map((s) => s.page))].sort((a, b) => a - b)
  const first = pages[0] ?? 1
  const last = pages[pages.length - 1] ?? first
  return first === last
    ? t('ui.reader.pageShort', { page: String(first) })
    : t('ui.reader.pageRange', { from: String(first), to: String(last) })
}

/** 这条块是摘录 ⇒ 出处 chip 的形状；不是摘录 ⇒ `null`（不画空槽） */
export function citeChipOf(excerpt: Block, index: Index): CiteChipInfo | null {
  const cite = citeOf(excerpt)
  if (!cite) return null
  const book = index.blocks.get(cite.block)
  if (!book) {
    return { blockId: cite.block, label: t('ui.reader.deleted'), context: '', dangling: true }
  }
  const inBook = indexPathOf(index, excerpt.id).some((b) => b.id === book.id)
  return {
    blockId: book.id,
    label: locatorLabel(cite.locator),
    context: inBook ? '' : blockLabel(book, (id) => index.blocks.get(id)),
    dangling: false,
  }
}
