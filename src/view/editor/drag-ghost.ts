/**
 * 拖拽预览：一段被拖内容的「小卡片」，多块时收成一叠。
 *
 * 原生拖影是 dragstart 时截的静态位图，补不了聚合动画；这里用页面内 ghost 顶替它，
 * 原生拖影换成透明像素（`hideNativeDragImage`）。ghost 只画模型摘要，不复制行 DOM。
 */
import { HAND_SPRING } from '../../core/infra/spring.ts'
import { Follower } from '../follow.ts'

const MAX_CARDS = 3
const GRAB_X = 16
const GRAB_Y = 18

let blankImage: HTMLCanvasElement | null = null

/** 原生拖影换成 1×1 透明画布：用户看到的是页面内 ghost，不是系统截屏 */
export function hideNativeDragImage(dt: DataTransfer | null): void {
  if (!dt) return
  if (!blankImage) {
    blankImage = document.createElement('canvas')
    blankImage.width = 1
    blankImage.height = 1
    blankImage.className = 'dnd-native-blank'
    blankImage.setAttribute('aria-hidden', 'true')
    document.body.appendChild(blankImage)
  }
  dt.setDragImage(blankImage, 0, 0)
}

export interface DragGhostModel {
  cards: string[]
  extra: number
}

/**
 * 拖拽预览的纯投影：按下行优先，最多三张卡，其余收成 `+N`。
 * 空摘要用块名兜底（`blockLabel` 已给类型词），不在这里另造「空块」。
 */
export function dragGhostModel(
  ids: readonly string[],
  grabbedId: string,
  labelOf: (id: string) => string,
): DragGhostModel {
  const order = ids.includes(grabbedId) ? [grabbedId, ...ids.filter((id) => id !== grabbedId)] : [...ids]
  const shown = order.slice(0, MAX_CARDS)
  const cards = shown.map((id) => labelOf(id).replace(/\s+/g, ' ').trim()).filter((text) => text !== '')
  return { cards, extra: Math.max(0, ids.length - cards.length) }
}

/** 页面内拖拽预览层：建节点、跟指针、摘掉；不保存拖拽语义 */
export class DragGhost {
  private el: HTMLElement | null = null
  private readonly hand = new Follower((x, y) => {
    if (this.el) this.el.style.transform = `translate3d(${x - GRAB_X}px, ${y - GRAB_Y}px, 0)`
  }, HAND_SPRING)

  show(model: DragGhostModel, x: number, y: number): void {
    this.remove()
    const root = document.createElement('div')
    root.className = 'dnd-ghost'
    root.dataset.dragGhost = '1'
    root.setAttribute('aria-hidden', 'true')
    // 后层先挂：无 z-index，DOM 序即叠序（前卡画在最上面）
    for (let layer = model.cards.length - 1; layer >= 0; layer--) {
      const card = document.createElement('div')
      card.className = 'dnd-ghost-card'
      card.dataset.layer = String(layer)
      const line = document.createElement('div')
      line.className = 'dnd-ghost-line ui-ellipsis'
      line.textContent = model.cards[layer] ?? ''
      card.appendChild(line)
      root.appendChild(card)
    }
    if (model.extra > 0) {
      const more = document.createElement('span')
      more.className = 'dnd-ghost-more'
      more.textContent = `+${model.extra}`
      root.appendChild(more)
    }
    document.body.appendChild(root)
    this.el = root
    this.hand.jump(x, y)
  }

  get shown(): boolean {
    return this.el !== null
  }

  move(x: number, y: number): void {
    if (this.el) this.hand.aim(x, y)
  }

  /** 此刻画在哪（没在画就是 null）：落手后行从这里滑进空位 */
  rect(): DOMRect | null {
    return this.el?.getBoundingClientRect() ?? null
  }

  remove(): void {
    this.hand.stop()
    this.el?.remove()
    this.el = null
  }
}
