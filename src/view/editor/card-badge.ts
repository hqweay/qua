/**
 * 标题行尾的「N 张该复习」：页面、资料库文档、日记日期都用这一枚。
 *
 * 数字由装配层注入（它才有全库清单），这里只画；没有该复习的就不生成节点。
 */
import { asksOf } from '../../core/cards/asks.ts'
import { cardsOf } from '../../core/cards/card.ts'
import { t } from '../../core/infra/msg.ts'
import { styleOf, type Block } from '../../core/model/model.ts'

export interface CardBadgeSource {
  /** 这一篇（含下级文档）此刻该复习几张 */
  count: (homeId: string) => number
  open: (homeId: string) => void
  /** 打开某一行的「这一行的卡」 */
  panel: (blockId: string, chip: HTMLElement) => void
}

let source: CardBadgeSource | null = null

export function setCardBadgeSource(s: CardBadgeSource): void {
  source = s
}

/**
 * 行尾的「N 张卡」：平时不显，指到这一行或光标在这一行才出来。另外出过题的行一直显——
 * 那些题在正文里看不见，不标出来就没人知道有。
 *
 * 数字随打字变，而打字不重建整行，所以这一枚不走行的渲染参数，由每次收尾来对齐。
 *
 * @param siblings 只有标题的答案会落到平级行，别的行不必为它去找一次上级
 */
export function syncCardChip(row: HTMLElement, block: Block, siblings: () => readonly Block[]): void {
  let chip = row.querySelector<HTMLElement>(':scope > .blk-cards')
  const n = source && row.dataset.subjectRoot !== '1' ? cardsOf(block, styleOf(block) === 'h' ? siblings() : []).length : 0
  if (n === 0) {
    chip?.remove()
    return
  }
  if (!chip) {
    chip = document.createElement('span')
    chip.className = 'blk-cards tag-chip card-badge'
    chip.contentEditable = 'false'
    chip.setAttribute('role', 'button')
    chip.setAttribute('aria-haspopup', 'dialog')
    chip.setAttribute('aria-expanded', 'false')
    chip.tabIndex = 0
    chip.addEventListener('keydown', (e) => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== ' ')) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) (e.currentTarget as HTMLElement).click()
    })
    chip.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      source?.panel(row.dataset.blockId ?? '', e.currentTarget as HTMLElement)
    })
    const flow = row.querySelector(':scope > .blk-flow')
    if (flow) flow.after(chip)
    else row.append(chip)
  }
  const text = t('ui.card.chip', { n })
  if (chip.textContent !== text) chip.textContent = text
  if (asksOf(block).length > 0) chip.dataset.asks = '1'
  else delete chip.dataset.asks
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
