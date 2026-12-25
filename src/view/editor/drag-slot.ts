/**
 * 拖行时的空位：一层盖在正文可视区上的浮层，里面是空位、空位里补的层级线。
 * 位置走弹簧、显隐走淡入淡出；滚动时跟着内容走，不掉队。
 */
import { FrameClock, stepOffset, type SpringState } from '../../core/infra/spring.ts'

export interface SlotSpot {
  left: number
  top: number
  right: number
  height: number
  /** 成为谁的下级：目标那一行连同空位一起亮底。`top` 问的是它此刻画在哪，行还在滑时底色跟着 */
  host: { left: number; top: () => number } | null
  /** 空位里要补的层级线；`quote` ＝ 引述的竖线，值是它的颜色 */
  lines: readonly { x: number; quote?: string }[]
  /** 上一行此刻画到哪：补的线从那里接起，行还在滑也不露缝 */
  above: () => number
}

type Key = 'left' | 'top' | 'right'

export class DragSlot {
  private readonly layer = part('drag-layer')
  private readonly zone = part('drag-zone')
  private readonly slot = part('drag-slot')
  private readonly rails = part('drag-rails')
  private spot: SlotSpot | null = null
  private now: Record<Key, SpringState> | null = null
  private raf = 0
  private readonly clock = new FrameClock()
  private clip = { left: 0, top: 0 }

  constructor(private readonly view: () => DOMRect) {
    this.layer.append(this.zone, this.slot, this.rails)
    document.body.appendChild(this.layer)
  }

  aim(spot: SlotSpot): void {
    // 刚淡入（或正淡着）时直接落在新位置：从老远滑过来会像另有一行在动
    if (!this.now || this.slot.dataset.on === undefined) {
      this.now = { left: still(spot.left), top: still(spot.top), right: still(spot.right) }
    }
    this.spot = spot
    this.slot.dataset.on = '1'
    if (spot.host) this.zone.dataset.on = '1'
    else delete this.zone.dataset.on
    if (spot.host) this.slot.dataset.into = '1'
    else delete this.slot.dataset.into
    this.rails.replaceChildren(
      ...spot.lines.map(({ x, quote }) => {
        const line = part('drag-rail')
        if (quote !== undefined) {
          line.dataset.quote = '1'
          line.style.setProperty('--callout-c', quote)
        }
        line.style.transform = `translateX(${CSS.px(x - spot.left).toString()})`
        return line
      }),
    )
    this.rails.dataset.on = '1'
    this.place()
    this.run()
  }

  hide(): void {
    for (const el of [this.zone, this.slot, this.rails]) delete el.dataset.on
  }

  /** 内容滚了多少，空位当场跟多少 */
  scroll(dy: number): void {
    if (!this.now) return
    this.now.top = { x: this.now.top.x + dy, v: this.now.top.v }
    this.place()
  }

  /** 松手：空位原地淡掉，行滑进来；补的那截线等行落定、接上自己的线再撤 */
  close(): void {
    delete this.slot.dataset.on
    delete this.zone.dataset.on
    if (this.spot) {
      const y = this.spot.above()
      const { host } = this.spot
      const top = host?.top() ?? 0
      this.spot = { ...this.spot, above: () => y, host: host && { ...host, top: () => top } }
    }
    window.setTimeout(() => delete this.rails.dataset.on, 180)
    const { layer } = this
    window.setTimeout(() => {
      cancelAnimationFrame(this.raf)
      layer.remove()
    }, 280)
  }

  /** 正文可视区可能因为开合侧栏变过：每次瞄准时认一次 */
  private place(): void {
    const v = this.view()
    this.clip = { left: v.left, top: v.top }
    this.layer.style.transform = `translate(${CSS.px(v.left).toString()}, ${CSS.px(v.top).toString()})`
    this.layer.style.width = CSS.px(v.width).toString()
    this.layer.style.height = CSS.px(v.height).toString()
    this.paint()
  }

  /** 行又画了一帧：线跟上（弹簧各走各的，不能等空位自己那一拍） */
  sync(): void {
    if (this.rails.dataset.on !== undefined || this.zone.dataset.on !== undefined) this.paint()
  }

  private paint(): void {
    const { now, spot } = this
    if (!now || !spot) return
    const x = now.left.x - this.clip.left
    const y = now.top.x - this.clip.top
    const at = `translate(${CSS.px(x).toString()}, ${CSS.px(y).toString()})`
    this.slot.style.transform = at
    this.slot.style.width = CSS.px(Math.max(0, now.right.x - now.left.x)).toString()
    this.slot.style.height = CSS.px(spot.height).toString()
    const from = spot.above()
    this.rails.style.transform = `translate(${CSS.px(spot.left - this.clip.left).toString()}, ${CSS.px(from - this.clip.top).toString()})`
    this.rails.style.height = CSS.px(Math.max(0, spot.top + spot.height - from)).toString()
    if (!spot.host) return
    const top = spot.host.top() - this.clip.top
    this.zone.style.transform = `translate(${CSS.px(spot.host.left - this.clip.left).toString()}, ${CSS.px(top).toString()})`
    this.zone.style.width = CSS.px(Math.max(0, now.right.x - spot.host.left)).toString()
    this.zone.style.height = CSS.px(Math.max(0, y + spot.height - top)).toString()
  }

  private run(): void {
    if (this.raf !== 0) return
    this.clock.start()
    this.raf = requestAnimationFrame(this.frame)
  }

  private readonly frame = (t: number): void => {
    const { now, spot } = this
    if (!now || !spot) return
    const dt = this.clock.tick(t)
    let moving = false
    for (const k of ['left', 'top', 'right'] as const) {
      now[k] = stepOffset(now[k], spot[k], dt)
      if (now[k].x !== spot[k] || now[k].v !== 0) moving = true
    }
    this.paint()
    this.raf = moving ? requestAnimationFrame(this.frame) : 0
  }
}

const still = (x: number): SpringState => ({ x, v: 0 })

function part(name: string): HTMLElement {
  const el = document.createElement('div')
  el.className = name
  el.setAttribute('aria-hidden', 'true')
  return el
}
