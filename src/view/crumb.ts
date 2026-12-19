/**
 * **面包屑共享原语**：第二行光标路径与行首上下文路径共用同一套 DOM 与分隔符交互。
 *
 * 两处宿主只决定「有哪些祖先／当前块」和「点击后往哪走」；DOM 形状、`data-*`
 * 契约、分隔符的可点语义只在这里写一份——否则同一颗 `›` 会在两处长出两种行为。
 */
import { blockLabel, type Block, type FindBlock } from '../core/index.ts'
import { t } from '../core/infra/msg.ts'

export interface CrumbTrailInput {
  /** 从根到父的祖先链（不含当前块） */
  ancestors: readonly Block[]
  /** 当前块（只在第二行光标路径出现；行首上下文不传） */
  current?: Block | null
  /** 引用目标的显示名解析器（`blockLabel` 用） */
  find?: FindBlock
  /** 祖先格额外宿主类（例如行首上下文格 `blk-context-cell`） */
  cellClass?: string
  /** 祖先格的悬停提示；不传不挂（中心路径没有「展开上下文」文案） */
  crumbTip?: string
  /** 已算好的标签（中心路径用来与签名比较，避免重复投影）；不传按 `blockLabel` 现算 */
  labelOf?: (block: Block) => string
}

export interface CrumbTrailHandlers {
  /** 点了祖先格（中心路径直接挂监听；行首上下文走事件委托，不传此项） */
  onCrumb?: (blockId: string, e: MouseEvent) => void
  /** 点了分隔符 `›`：`nextId` 是分隔符后那一格（用于高亮当前同级） */
  onSiblings?: (parentId: string, nextId: string, anchor: DOMRect, trigger: HTMLElement) => void
}

const defaultLabel = (b: Block, find?: FindBlock): string => blockLabel(b, find)

/** 生成一条面包屑（祖先格 + 相邻分隔符 + 可选当前块）；调用方决定塞进哪个容器。 */
export function buildCrumbTrail(input: CrumbTrailInput, handlers: CrumbTrailHandlers = {}): DocumentFragment {
  const { ancestors, current } = input
  const label = input.labelOf ?? ((b: Block) => defaultLabel(b, input.find))
  const fragment = document.createDocumentFragment()

  const sep = (parent: Block, next: Block): HTMLButtonElement => {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'crumb-sep'
    el.dataset.crumbSepFor = parent.id
    el.dataset.crumbNext = next.id
    el.dataset.tip = t('ui.crumb.siblings')
    el.setAttribute('aria-label', t('ui.crumb.siblings'))
    el.setAttribute('aria-haspopup', 'menu')
    el.textContent = '›'
    if (handlers.onSiblings) {
      const onSiblings = handlers.onSiblings
      el.addEventListener('click', (e) => {
        e.preventDefault()
        onSiblings(parent.id, next.id, el.getBoundingClientRect(), el)
      })
    }
    return el
  }

  for (const [i, b] of ancestors.entries()) {
    if (i > 0) fragment.appendChild(sep(ancestors[i - 1]!, b))
    const el = document.createElement('button')
    el.type = 'button'
    el.className = input.cellClass ? `crumb ${input.cellClass} ui-ellipsis` : 'crumb ui-ellipsis'
    el.dataset.crumbFor = b.id
    el.dataset.blockId = b.id
    if (input.crumbTip) el.dataset.tip = input.crumbTip
    el.textContent = label(b)
    if (handlers.onCrumb) {
      const onCrumb = handlers.onCrumb
      el.addEventListener('click', (e) => onCrumb(b.id, e))
    }
    fragment.appendChild(el)
  }

  if (current) {
    if (ancestors.length > 0) fragment.appendChild(sep(ancestors[ancestors.length - 1]!, current))
    const el = document.createElement('span')
    el.className = 'crumb-here ui-ellipsis'
    el.dataset.blockId = current.id
    el.setAttribute('aria-current', 'location')
    el.textContent = label(current)
    fragment.appendChild(el)
  }

  return fragment
}
