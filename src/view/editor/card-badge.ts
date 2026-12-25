/**
 * 标题行尾的「N 张该复习」：页面、资料库文档、日记日期都用这一枚。
 *
 * 数字由装配层注入（它才有全库清单），这里只画；没有该复习的就不生成节点。
 */
import { t } from '../../core/infra/msg.ts'

export interface CardBadgeSource {
  /** 这一篇（含下级文档）此刻该复习几张 */
  count: (homeId: string) => number
  open: (homeId: string) => void
}

let source: CardBadgeSource | null = null

export function setCardBadgeSource(s: CardBadgeSource): void {
  source = s
}

export function makeCardBadgeEl(blockId: string): HTMLElement | null {
  const n = source?.count(blockId) ?? 0
  if (n === 0) return null
  const el = document.createElement('span')
  el.className = 'tag-chip card-badge'
  el.dataset.cardBadge = blockId
  el.contentEditable = 'false'
  el.setAttribute('role', 'button')
  el.textContent = t('ui.card.dueCount', { n })
  el.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    source?.open(blockId)
  })
  return el
}
