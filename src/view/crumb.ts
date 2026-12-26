/**
 * **面包屑共享原语**：第二行光标路径与行首上下文路径共用同一套 DOM 与分隔符交互。
 *
 * 两处宿主只决定「有哪些祖先」和「点击后往哪走」；DOM 形状、`data-*`
 * 契约、分隔符的可点语义只在这里写一份——否则同一颗 `›` 会在两处长出两种行为。
 * 当前光标块自身不进路径：正文那一行已经显示它，面包屑只回答「它住在哪」。
 */
import { blockLabel, tabIconOf, type Block, type FindBlock } from '../core/index.ts'
import { t } from '../core/infra/msg.ts'
import { renderIcon } from './icons.ts'

export interface CrumbTrailInput {
  /** 从根到父的祖先链（不含当前块） */
  ancestors: readonly Block[]
  /** 当前块：不进可见路径，只作为读屏的当前位置标记（aria-current） */
  current?: Block | null
  /** 引用目标的显示名解析器（`blockLabel` 用） */
  find?: FindBlock
  /** 祖先格额外宿主类（例如行首上下文格 `blk-context-cell`） */
  cellClass?: string
  /** 完整路径之后的附加操作提示（如展开上下文） */
  crumbTip?: string
  /** 已算好的标签（中心路径用来与签名比较，避免重复投影）；不传按 `blockLabel` 现算 */
  labelOf?: (block: Block) => string
  /** 已算好的图标（中心路径用来与签名比较，避免重复投影）；不传按 `tabIconOf` 现算 */
  iconOf?: (block: Block) => string
}

export interface CrumbTrailHandlers {
  /** 点了祖先格（中心路径直接挂监听；行首上下文走事件委托，不传此项） */
  onCrumb?: (blockId: string, e: MouseEvent) => void
  /** 点了分隔符 `›`：`nextId` 是分隔符后那一格（用于高亮当前同级） */
  onSiblings?: (parentId: string, nextId: string, anchor: DOMRect, trigger: HTMLElement) => void
}

const defaultLabel = (b: Block, find?: FindBlock): string => blockLabel(b, find)

/** 祖先名就地变化也更新整条可读路径，不必重建按钮。 */
export function refreshCrumbTips(container: ParentNode): void {
  const cells = [...container.querySelectorAll<HTMLElement>(':scope > [data-crumb-for]')]
  const path = cells.map((cell) => cell.querySelector('.crumb-label')?.textContent ?? '').filter(Boolean).join(' › ')
  for (const cell of cells) {
    cell.dataset.peekContext = path
    cell.dataset.tip = cell.dataset.crumbHint ? `${path}\n${cell.dataset.crumbHint}` : path
  }
}

/** 生成一条面包屑（祖先格 + 相邻分隔符）；调用方决定塞进哪个容器。 */
export function buildCrumbTrail(input: CrumbTrailInput, handlers: CrumbTrailHandlers = {}): DocumentFragment {
  const { ancestors } = input
  const label = input.labelOf ?? ((b: Block) => defaultLabel(b, input.find))
  const icon = input.iconOf ?? ((b: Block) => tabIconOf(b, { find: input.find }))
  const fragment = document.createDocumentFragment()
  const path = ancestors.map(label).filter(Boolean).join(' › ')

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
    if (input.crumbTip) el.dataset.crumbHint = input.crumbTip
    el.dataset.peekContext = path
    el.dataset.tip = input.crumbTip ? `${path}\n${input.crumbTip}` : path
    const ico = document.createElement('span')
    ico.className = 'crumb-ico'
    renderIcon(ico, icon(b), 'circle-help', 'sm')
    const text = document.createElement('span')
    text.className = 'crumb-label ui-ellipsis'
    text.textContent = label(b)
    el.append(ico, text)
    if (handlers.onCrumb) {
      const onCrumb = handlers.onCrumb
      el.addEventListener('click', (e) => onCrumb(b.id, e))
    }
    fragment.appendChild(el)
  }

  if (input.current) {
    const here = document.createElement('span')
    here.className = 'crumb-sr'
    here.dataset.blockId = input.current.id
    here.setAttribute('aria-current', 'location')
    here.textContent = label(input.current)
    fragment.appendChild(here)
  }

  return fragment
}
