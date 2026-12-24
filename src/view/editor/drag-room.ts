/**
 * 拖块时的**行让位**：被拖的行拎起，其余行用弹簧让出一个与它等高的空位，松手滑进去。
 *
 * 只写行的 `transform`，不碰布局、数据与行序：落点仍由事件层判、结构仍由 `struct` 写。
 * 命中按每一行**最终会停在哪**算：按动画中途的位置算，行一动指针底下就换了人，落点来回跳。
 */
import { ROW_SPRING, stepOffset, type SpringState } from '../../core/infra/spring.ts'
import { dropZone } from '../dnd.ts'
import type { BlockEditor } from './editor.ts'

type Zone = 'before' | 'after' | 'inside'
export type RoomHit = { kind: 'slot' } | { kind: 'end' } | { kind: 'row'; el: HTMLElement; zone: Zone }

/** 被拖内容高过视口的这一份就不让位：空位比屏幕还大，看不出落在哪 */
const MAX_SLOT = 0.6
/** 离开落点多久才合拢：拒绝格一闪而过时不跟着开合 */
const RELEASE_MS = 120

interface Item {
  el: HTMLElement
  /** 可见行序；段尾挂载区＝段内最后一行 ＋ 0.9 */
  pos: number
  sec: HTMLElement
  source: boolean
}

/** 弹簧位移场：元素 → 当前偏移，停稳即清掉内联样式 */
class Offsets {
  private readonly live = new Map<HTMLElement, { x: SpringState; y: SpringState; ty: number }>()
  private raf = 0
  private last = 0

  current(el: HTMLElement): { x: number; y: number } {
    const o = this.live.get(el)
    return { x: o?.x.x ?? 0, y: o?.y.x ?? 0 }
  }

  aim(el: HTMLElement, ty: number): void {
    const o = this.live.get(el)
    if (o) o.ty = ty
    else if (ty !== 0) this.live.set(el, { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, ty })
    this.run()
  }

  /** 从偏移处滑回布局位 */
  glide(el: HTMLElement, x: number, y: number): void {
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return
    this.live.set(el, { x: { x, v: 0 }, y: { x: y, v: 0 }, ty: 0 })
    this.paint(el, x, y)
    this.run()
  }

  clear(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf)
    this.raf = 0
    for (const el of this.live.keys()) el.style.transform = ''
    this.live.clear()
  }

  private paint(el: HTMLElement, x: number, y: number): void {
    el.style.transform = x === 0 && y === 0 ? '' : `translate(${CSS.px(x).toString()}, ${CSS.px(y).toString()})`
  }

  private run(): void {
    if (this.raf !== 0 || this.live.size === 0) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  private readonly frame = (now: number): void => {
    const dt = Math.max(0, (now - this.last) / 1000)
    this.last = now
    let moving = false
    for (const [el, o] of this.live) {
      if (!el.isConnected) {
        this.live.delete(el)
        continue
      }
      o.x = stepOffset(o.x, 0, dt, ROW_SPRING)
      o.y = stepOffset(o.y, o.ty, dt, ROW_SPRING)
      this.paint(el, o.x.x, o.y.x)
      if (o.x.v !== 0 || o.y.v !== 0 || o.x.x !== 0 || o.y.x !== o.ty) moving = true
      else if (o.ty === 0) this.live.delete(el)
    }
    this.raf = moving ? requestAnimationFrame(this.frame) : 0
  }
}

/** 每个编辑器一份：落定的余动画要能被下一次拖拽接住 */
const fields = new WeakMap<BlockEditor, Offsets>()

export interface RoomSnapshot {
  /** 结构写完后调用：每一行从刚才画着的地方滑到新的布局位 */
  settle(): void
}

export class DragRoom {
  private items: Item[] = []
  /** 空位开在哪一行之前（可见行序）；`home` ＝ 原处 */
  private at: number
  private readonly field: Offsets
  private readonly slot = document.createElement('div')
  private readonly scroller: HTMLElement | null
  private slotLeft = 0
  private releaseTimer = 0

  static open(ed: BlockEditor, ids: readonly string[]): DragRoom | null {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    // 几天并排（行／网格布局）时同一高度有好几列：让位是单列的事，按高度命中会落到别的列
    if (hasSideBySide(ed.container)) return null
    const rows = ed.rows()
    const source = new Set<string>()
    let first = -1
    for (const id of ids) {
      const i = ed.rowPosition(id)
      if (i === undefined) return null
      if (first === -1 || i < first) first = i
      source.add(id)
      for (let j = i + 1; j < rows.length && rows[j]!.depth > rows[i]!.depth; j++) source.add(rows[j]!.block.id)
    }
    let height = 0
    const lifted: { pos: number; height: number }[] = []
    for (const id of source) {
      const el = ed.blockEl(id)
      // 有一行没挂在 DOM 里（虚拟化）就量不出空位多高
      if (!el) return null
      const h = el.getBoundingClientRect().height
      lifted.push({ pos: ed.rowPosition(id) ?? first, height: h })
      height += h
    }
    if (first < 0 || height <= 0 || height > window.innerHeight * MAX_SLOT) return null
    return new DragRoom(ed, source, lifted, first, height)
  }

  private constructor(
    private readonly ed: BlockEditor,
    private readonly source: ReadonlySet<string>,
    /** 起拖时量下的源行：拖着滚远了它们会被虚拟化摘掉，高度不能再现量 */
    private readonly lifted: readonly { pos: number; height: number }[],
    private readonly home: number,
    private readonly height: number,
  ) {
    this.at = home
    this.field = fields.get(ed) ?? new Offsets()
    fields.set(ed, this.field)
    this.field.clear()
    this.scroller = scrollParentOf(ed.container)
    this.slot.className = 'drag-slot'
    this.slot.setAttribute('aria-hidden', 'true')
    document.body.appendChild(this.slot)
    this.collect()
    this.slotLeft = this.textLeft(ed.blockEl(ed.rows()[home]!.block.id))
    // 起拖这一拍不能改被拖行的样式：浏览器会当场取消这次拖拽
    requestAnimationFrame(() => {
      if (this.slot.isConnected) this.ed.container.dataset.dragRoom = '1'
      this.paintSlot(true)
    })
    document.addEventListener('scroll', this.onScroll, true)
  }

  /** 指针命中谁 */
  hit(clientY: number): RoomHit {
    window.clearTimeout(this.releaseTimer)
    this.collect()
    const top = this.slotTop()
    if (top !== null && clientY >= top && clientY < top + this.height && this.at !== this.home) return { kind: 'slot' }
    let above: { el: HTMLElement; bottom: number } | null = null
    for (const i of this.items) {
      // 空位还在原处时，被拖的行自己也照常分三区：边缘是「不动」，中间是「放进自己」（由守卫拒绝）
      if ((i.source && this.at !== this.home) || !i.el.classList.contains('blk')) continue
      const r = i.source ? this.layoutRect(i.el, i.sec) : this.restRect(i)
      if (clientY >= r.top && clientY < r.bottom) return { kind: 'row', el: i.el, zone: zoneIn(r, clientY) }
      if (r.bottom <= clientY) above = { el: i.el, bottom: r.bottom }
    }
    if (!above) return { kind: 'row', el: this.items[0]!.el, zone: 'before' }
    // 行与行之间的缝（段尾挂载区、行距）归上面那一行的下沿；全文最后一行下面才是「末尾」
    const rows = this.ed.rows()
    let last = rows.length - 1
    while (last > 0 && this.source.has(rows[last]!.block.id)) last--
    return above.el.dataset.blockId === rows[last]?.block.id ? { kind: 'end' } : { kind: 'row', el: above.el, zone: 'after' }
  }

  /** 落点变了：把空位开到那里。放进某一行里面时空位留在原处，只亮目标行 */
  aim(targetId: string | null, zone: Zone, asRef: boolean): void {
    window.clearTimeout(this.releaseTimer)
    if (asRef) {
      // 引用不搬走原块：原块照画，落点回到指示线
      delete this.ed.container.dataset.dragRoom
      this.openAt(this.home, false)
      return
    }
    this.ed.container.dataset.dragRoom = '1'
    const rows = this.ed.rows()
    if (targetId === null) {
      this.openAt(rows.length, true)
      return
    }
    const i = this.ed.rowPosition(targetId)
    if (i === undefined) return
    if (zone === 'inside') {
      this.paintSlot(false)
      return
    }
    let at = i
    if (zone === 'after') {
      at = i + 1
      while (at < rows.length && rows[at]!.depth > rows[i]!.depth) at++
    }
    this.slotLeft = this.textLeft(this.ed.blockEl(targetId))
    this.openAt(at, true)
  }

  /** 落点被拒或指针离开：空位先隐去，过一会儿还没回来才合拢 */
  release(): void {
    this.paintSlot(false)
    window.clearTimeout(this.releaseTimer)
    this.releaseTimer = window.setTimeout(() => this.openAt(this.home, false), RELEASE_MS)
  }

  /** 收场：记下每一行此刻画在哪，撤掉全部位移与空位 */
  take(preview: DOMRect | null): RoomSnapshot {
    // 原块没被拎起过（⌥ 引用、按下就松）：它一直在原处，没有「滑回来」可言
    const ghost = this.ed.container.dataset.dragRoom === '1' ? preview : null
    window.clearTimeout(this.releaseTimer)
    document.removeEventListener('scroll', this.onScroll, true)
    this.collect()
    const drawn = new Map<string, number>()
    for (const i of this.items) {
      const id = i.el.dataset.blockId
      if (id !== undefined && !i.source) drawn.set(id, i.el.getBoundingClientRect().top)
    }
    const { ed, source, field } = this
    field.clear()
    this.slot.remove()
    delete ed.container.dataset.dragRoom
    const order = ed.rows().filter((r) => source.has(r.block.id)).map((r) => r.block.id)
    const textLeft = (el: HTMLElement): number => this.textLeft(el)
    return {
      settle() {
        // 先读完所有布局位再写位移，避免逐行强制回流
        const moves: { el: HTMLElement; x: number; y: number }[] = []
        for (const [id, top] of drawn) {
          const el = ed.blockEl(id)
          if (el) moves.push({ el, x: 0, y: top - el.getBoundingClientRect().top })
        }
        const head = ghost && order[0] !== undefined ? ed.blockEl(order[0]) : null
        if (ghost && head) {
          const r = head.getBoundingClientRect()
          const x = ghost.left - textLeft(head)
          for (const id of order) {
            const el = ed.blockEl(id)
            if (el) moves.push({ el, x, y: ghost.top - r.top })
          }
        }
        for (const m of moves) field.glide(m.el, m.x, m.y)
      },
    }
  }

  private readonly onScroll = (): void => {
    this.collect()
    this.shift()
    this.paintSlot(this.slot.dataset.on === '1')
  }

  private openAt(at: number, on: boolean): void {
    this.at = this.source.has(this.ed.rows()[at]?.block.id ?? '') ? this.home : at
    this.collect()
    this.shift()
    this.paintSlot(on)
  }

  /** 虚拟化会在滚动时换行：每次用之前认一遍还挂着的 */
  private collect(): void {
    const items: Item[] = []
    for (const sec of this.ed.container.querySelectorAll<HTMLElement>(':scope > .sec')) {
      let pos = -1
      for (const el of sec.children) {
        if (!(el instanceof HTMLElement)) continue
        const id = el.classList.contains('blk') ? el.dataset.blockId : undefined
        if (id !== undefined) {
          const at = this.ed.rowPosition(id)
          if (at === undefined) continue
          pos = at
          items.push({ el, pos, sec, source: this.source.has(id) })
        } else if (el.classList.contains('sec-mount') && pos >= 0) {
          items.push({ el, pos: pos + 0.9, sec, source: false })
        }
      }
    }
    this.items = items
  }

  /** 这个位置最终要挪多少：上面的源行收走 −高，空位开在它上面 ＋高 */
  private offsetAt(pos: number): number {
    let y = pos >= this.at - 0.1 ? this.height : 0
    for (const s of this.lifted) if (s.pos < pos) y -= s.height
    return y
  }

  /** 整段都一样挪时挪段本身，段头的分隔线与行距跟着走 */
  private secOffset(sec: HTMLElement): number {
    const own = this.items.filter((i) => i.sec === sec)
    if (own.length === 0 || own.some((i) => i.source)) return 0
    const first = this.offsetAt(own[0]!.pos)
    return own.every((i) => this.offsetAt(i.pos) === first) ? first : 0
  }

  private shift(): void {
    const secs = new Map<HTMLElement, number>()
    for (const i of this.items) {
      if (!secs.has(i.sec)) {
        const o = this.secOffset(i.sec)
        secs.set(i.sec, o)
        this.field.aim(i.sec, o)
      }
      if (!i.source) this.field.aim(i.el, this.offsetAt(i.pos) - secs.get(i.sec)!)
    }
  }

  /** 布局位（去掉正在播的位移） */
  private layoutRect(el: HTMLElement, sec: HTMLElement): { top: number; bottom: number } {
    const r = el.getBoundingClientRect()
    const y = this.field.current(el).y + this.field.current(sec).y
    return { top: r.top - y, bottom: r.bottom - y }
  }

  private restRect(i: Item): { top: number; bottom: number } {
    const r = this.layoutRect(i.el, i.sec)
    const o = this.offsetAt(i.pos)
    return { top: r.top + o, bottom: r.bottom + o }
  }

  private slotTop(): number | null {
    const next = this.items.find((i) => !i.source && i.pos >= this.at - 0.1)
    if (next) return this.restRect(next).top - this.height
    const prev = this.items.filter((i) => !i.source && i.pos < this.at).at(-1)
    return prev ? this.restRect(prev).bottom : null
  }

  private textLeft(row: HTMLElement | null): number {
    const left = row?.querySelector<HTMLElement>(':scope > .left')
    return (left ?? row ?? this.ed.container).getBoundingClientRect().left
  }

  private paintSlot(on: boolean): void {
    const top = this.slotTop()
    if (top === null) return
    const box = this.ed.container.getBoundingClientRect()
    const clip = this.scroller?.getBoundingClientRect()
    // 空位画在正文之外的浮层里：滚出正文可视区的部分裁掉，不盖住顶栏
    const from = Math.max(top, clip?.top ?? 0)
    const to = Math.min(top + this.height, clip?.bottom ?? window.innerHeight)
    this.slot.style.transform = `translate(${CSS.px(this.slotLeft).toString()}, ${CSS.px(from).toString()})`
    this.slot.style.width = CSS.px(Math.max(0, box.right - this.slotLeft)).toString()
    this.slot.style.height = CSS.px(Math.max(0, to - from)).toString()
    if (on) this.slot.dataset.on = '1'
    else delete this.slot.dataset.on
  }
}

function zoneIn(r: { top: number; bottom: number }, y: number): Zone {
  return dropZone({ getBoundingClientRect: () => ({ ...r, height: r.bottom - r.top }) }, y)
}

function hasSideBySide(container: HTMLElement): boolean {
  let bottom = -Infinity
  for (const sec of container.querySelectorAll<HTMLElement>(':scope > .sec')) {
    // `.sec` 缺省是 display: contents，自己没有盒子：量段首那一行
    const r = sec.querySelector<HTMLElement>(':scope > .blk')?.getBoundingClientRect()
    if (!r) continue
    if (r.top < bottom - 1) return true
    bottom = r.bottom
  }
  return false
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}
