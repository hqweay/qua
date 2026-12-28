/**
 * 拖拽预览：一段被拖内容的「小卡片」，多块时收成一叠。
 *
 * 原生拖影是 dragstart 时截的静态位图，补不了聚合动画；这里用页面内 ghost 顶替它，
 * 原生拖影换成透明像素（`hideNativeDragImage`）。ghost 只画模型摘要，不复制行 DOM。
 */
import { HAND_SPRING } from '../../core/infra/spring.ts'
import { fixedSpace } from '../fixed-space.ts'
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
  private ghost: { root: HTMLElement; hand: Follower } | null = null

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
    // 预览在本次拖拽中不会换内容。只在起手量一次，右下给后两张卡和计数留出伸出量。
    const { scale, vw, vh } = fixedSpace(root)
    const maxX = vw - root.offsetWidth - 8
    const maxY = vh - root.offsetHeight - 12
    const paint = (px: number, py: number): void => {
      const left = Math.max(0, Math.min(px / scale - GRAB_X, maxX))
      const top = Math.max(0, Math.min(py / scale - GRAB_Y, maxY))
      root.style.transform = `translate3d(${CSS.px(left).toString()}, ${CSS.px(top).toString()}, 0)`
    }
    const hand = new Follower(paint, HAND_SPRING)
    this.ghost = { root, hand }
    hand.jump(x, y)
  }

  get shown(): boolean {
    return this.ghost !== null
  }

  move(x: number, y: number): void {
    this.ghost?.hand.aim(x, y)
  }

  /** 此刻画在哪（没在画就是 null）：落手后行从这里滑进空位 */
  rect(): DOMRect | null {
    return this.ghost?.root.getBoundingClientRect() ?? null
  }

  remove(): void {
    this.ghost?.hand.stop()
    this.ghost?.root.remove()
    this.ghost = null
  }
}
