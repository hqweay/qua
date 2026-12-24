/**
 * 拖页签时的让位：其余页签用弹簧让出一个等宽的空位，松手滑进去。与大纲拖行同一套弹簧。
 * 只写 `transform`；顺序仍由状态层改。横排与竖排是同一件事，只差读哪条轴。
 */
import { Offsets } from '../../view/offsets.ts'

interface Tab {
  el: HTMLElement
  /** 布局位（去掉正在播的位移） */
  start: number
  size: number
}

/** 翻转点的粘性（px） */
const STICKY = 4

/** 每条页签条一份：落定的余动画要能被下一次拖拽接住 */
const fields = new WeakMap<HTMLElement, Offsets>()

export class TabRoom {
  private readonly field: Offsets
  private readonly tabs: readonly Tab[]
  private readonly home: number
  /** 被拖页签占的长度，含一个间距 */
  private readonly stride: number
  /** 起拖时被拖页签的布局位：页签条中途滚动时，用它算出滚了多少 */
  private readonly origin: number
  /** 空位在其余页签里排第几 */
  private at: number

  static open(root: HTMLElement, id: string, vertical: boolean): TabRoom | null {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    const els = [...root.querySelectorAll<HTMLElement>('.center-tab')]
    const home = els.findIndex((el) => el.dataset.tabId === id)
    return home < 0 || els.length < 2 ? null : new TabRoom(root, els, home, vertical)
  }

  private constructor(root: HTMLElement, els: readonly HTMLElement[], home: number, private readonly vertical: boolean) {
    this.field = fields.get(root) ?? new Offsets()
    fields.set(root, this.field)
    this.field.clear()
    this.tabs = els.map((el) => ({ el, ...this.box(el) }))
    this.home = home
    this.at = home
    const [a, b] = [this.tabs[0]!, this.tabs[1]!]
    this.stride = this.tabs[home]!.size + Math.max(0, b.start - a.start - a.size)
    this.origin = this.tabs[home]!.start
  }

  private box(el: HTMLElement): { start: number; size: number } {
    const r = el.getBoundingClientRect()
    const o = this.field.current(el)
    return this.vertical ? { start: r.top - o.y, size: r.height } : { start: r.left - o.x, size: r.width }
  }

  private get others(): Tab[] {
    return this.tabs.filter((_, i) => i !== this.home)
  }

  /**
   * 指针在哪，空位就开在哪。每张页签的翻转点取「让开前」与「让开后」两个中线的正中：
   * 不看动画中途的位置；分界两侧各留几像素粘性，手停在分界上轻微抖动也不来回跳。
   */
  aim(e: { clientX: number; clientY: number }): void {
    const moved = this.box(this.tabs[this.home]!.el).start - this.origin
    const p = (this.vertical ? e.clientY : e.clientX) - moved
    this.at = this.others.filter((t, j) => {
      const packed = t.start - (j >= this.home ? this.stride : 0)
      return p > packed + (t.size + this.stride) / 2 + (j < this.at ? -STICKY : STICKY)
    }).length
    this.tabs[this.home]!.el.dataset.dragging = 'lift'
    this.shift()
  }

  /** 指针离开页签条（去分屏，或拖出窗口）：合拢，原处照旧画着它 */
  release(): void {
    this.at = this.home
    this.tabs[this.home]!.el.dataset.dragging = '1'
    this.shift()
  }

  /** 落点；没挪动 ⇒ null */
  target(): { id: string; place: 'before' | 'after' } | null {
    if (this.at === this.home) return null
    const next = this.others[this.at]
    if (next) return { id: next.el.dataset.tabId!, place: 'before' }
    return { id: this.others.at(-1)!.el.dataset.tabId!, place: 'after' }
  }

  /** 收场：`apply` 改完顺序后，每张从此刻画着的地方滑到新位置；被拖的那张从指针处滑进来 */
  finish(apply?: () => void, drop?: { clientX: number; clientY: number }): void {
    const self = this.tabs[this.home]!
    const drawn = this.others.map((t) => ({ el: t.el, at: this.edge(t.el) }))
    if (drop) drawn.push({ el: self.el, at: (this.vertical ? drop.clientY : drop.clientX) - self.size / 2 })
    this.field.clear()
    delete self.el.dataset.dragging
    apply?.()
    const moves = drawn.filter((d) => d.el.isConnected).map((d) => ({ el: d.el, by: d.at - this.edge(d.el) }))
    for (const m of moves) this.field.glide(m.el, this.vertical ? 0 : m.by, this.vertical ? m.by : 0)
  }

  private edge(el: HTMLElement): number {
    const r = el.getBoundingClientRect()
    return this.vertical ? r.top : r.left
  }

  private shift(): void {
    this.others.forEach((t, j) => {
      const by = (j >= this.at ? this.stride : 0) - (j >= this.home ? this.stride : 0)
      this.field.aim(t.el, this.vertical ? by : 0, this.vertical ? 0 : by)
    })
  }
}
