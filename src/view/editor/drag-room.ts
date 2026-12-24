/**
 * 拖块时的**行让位**：被拖的行原样浮起、跟着指针走，其余行用弹簧让出一个与它等高的空位，松手滑进去。
 *
 * 只写行的 `transform`，不碰布局、数据与行序：落点在这里判，结构仍由 `struct` 写。
 * 命中按**起拖前的布局**算：按动画中途的位置算，行一动指针底下就换了人，落点来回跳。
 */
import { landingDepth } from '../../core/model/landing.ts'
import { styleOf, typeDeclOf } from '../../core/index.ts'
import { Offsets } from '../offsets.ts'
import type { BlockEditor } from './editor.ts'

type Zone = 'before' | 'after' | 'inside'
/** 落点：接在某一行后面、前面，或成为它的下级 */
export interface RoomHit {
  targetId: string
  zone: Zone
}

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
  private slotRight = 0
  private readonly homeDepth: number
  private readonly indent: number
  private readonly scrollFrom: number
  /** 此刻瞄准的落点：空位开在第几行之前、哪一层 */
  private next: (RoomHit & { at: number; depth: number; left: number; right: number }) | null = null
  private releaseTimer = 0

  static open(ed: BlockEditor, ids: readonly string[], from: { x: number; y: number }): DragRoom | null {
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
    return new DragRoom(ed, source, lifted, first, height, from)
  }

  private constructor(
    private readonly ed: BlockEditor,
    private readonly source: ReadonlySet<string>,
    /** 起拖时量下的源行：拖着滚远了它们会被虚拟化摘掉，高度不能再现量 */
    private readonly lifted: readonly { pos: number; height: number }[],
    private readonly home: number,
    private readonly height: number,
    private readonly from: { x: number; y: number },
  ) {
    this.homeDepth = ed.rows()[home]!.depth
    this.scrollFrom = scrollParentOf(ed.container)?.scrollTop ?? 0
    const indent = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-indent'))
    this.indent = Number.isFinite(indent) && indent > 0 ? indent : 28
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
    this.slotRight = this.rightOf(ed.blockEl(ed.rows()[home]!.block.id))
    // 起拖这一拍不能改被拖行的样式：浏览器会当场取消系统拖拽
    requestAnimationFrame(() => {
      if (this.slot.isConnected && this.ed.container.dataset.dragRoom === undefined) this.ed.container.dataset.dragRoom = 'lift'
      this.paintSlot(true)
    })
    document.addEventListener('scroll', this.onScroll, true)
  }

  /**
   * 被拖的行跟着指针走。`lift` 为假（按着 ⌥ 只留引用、指针出了正文）⇒ 行不在指针上，改由小卡片代表。
   */
  carry(x: number, y: number, mode: 'lift' | 'ref' | 'out'): void {
    this.ed.container.dataset.dragRoom = mode
    const scrolled = (this.scroller?.scrollTop ?? 0) - this.scrollFrom
    const dx = mode === 'lift' ? x - this.from.x : 0
    const dy = mode === 'lift' ? y - this.from.y + scrolled : 0
    for (const id of this.source) {
      const el = this.ed.blockEl(id)
      if (!el) continue
      el.dataset.dragLift = '1'
      this.field.place(el, dx, dy)
    }
  }

  /** 指针在正文可视区里吗（出了就看不见浮起的行了） */
  covers(x: number, y: number): boolean {
    const r = (this.scroller ?? this.ed.container).getBoundingClientRect()
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom
  }

  /** 指针命中的落点：纵向挑哪条缝，横向挑哪一层 */
  hit(clientX: number, clientY: number): RoomHit {
    window.clearTimeout(this.releaseTimer)
    this.collect()
    const rows = this.ed.rows()
    const blocks = this.items.filter((i) => i.el.classList.contains('blk'))
    let over = blocks.at(-1)!
    let below = true
    for (const i of blocks) {
      const r = this.layoutRect(i.el, i.sec)
      if (clientY >= r.bottom) continue
      over = i
      below = clientY >= (r.top + r.bottom) / 2
      break
    }
    // 缝在第几行之前；悬在被拖的行自己身上就是原处那条缝
    let at = over.source ? this.home : over.pos + (below ? 1 : 0)
    const mine = (i: number): boolean => this.source.has(rows[i]?.block.id ?? '')
    while (mine(at)) at++
    let up = at - 1
    while (up > 0 && mine(up)) up--
    if (up < 0) {
      up = 0
      at = 1
      while (mine(at)) at++
    }
    const prev = rows[up]!
    const next = rows[at]
    const deeper = next !== undefined && next.depth > prev.depth
    const depth = landingDepth({
      prev: prev.depth,
      // 下一行是另一段的开头（另一天）⇒ 不约束这一段
      next: next && next.depth > 0 ? next.depth : null,
      nests: prev.depth === 0 || this.nests(prev.block.id),
      floor: 1,
      want: this.homeDepth + (clientX - this.from.x) / this.indent,
      held: this.next?.at === at ? this.next.depth : null,
    })
    const prevEl = this.ed.blockEl(prev.block.id)
    const left = prevEl ? this.textLeft(prevEl) + (depth - prev.depth) * this.indent : this.slotLeft
    const spot = { at, depth, left, right: prevEl ? this.rightOf(prevEl) : this.slotRight }
    if (deeper) this.next = { targetId: next.block.id, zone: 'before', ...spot }
    else if (depth > prev.depth) this.next = { targetId: prev.block.id, zone: 'inside', ...spot }
    else {
      let host = up
      while (host > 0 && (rows[host]!.depth > depth || mine(host))) host--
      this.next = { targetId: rows[host]!.block.id, zone: 'after', ...spot }
    }
    return this.next
  }

  /** 横向拖能不能进到它里面：段落与文档标题不收下级，收了会变成谁也没想要的缩进 */
  private nests(id: string): boolean {
    const block = this.ed.store.find(id)
    if (!block || typeDeclOf(block).children === 'none') return false
    const style = styleOf(block)
    return style !== 'p' && !(style === 'h' && this.ed.presentation === 'document')
  }

  /** 落点变了：把空位开到那里；成为下级时空位跟着缩进，父行一起变色 */
  aim(targetId: string | null, zone: Zone, asRef: boolean): void {
    window.clearTimeout(this.releaseTimer)
    const next = this.next
    if (asRef || !next || next.targetId !== targetId || next.zone !== zone) {
      // 引用不搬走原块：原块照画，落点回到指示线
      this.openAt(this.home, false)
      return
    }
    this.slotLeft = next.left
    this.slotRight = next.right
    if (zone === 'inside' && next.depth > 1) this.slot.dataset.into = '1'
    else delete this.slot.dataset.into
    this.openAt(next.at, true)
  }

  /** 落点被拒或指针离开：空位先隐去，过一会儿还没回来才合拢 */
  release(): void {
    this.next = null
    this.paintSlot(false)
    window.clearTimeout(this.releaseTimer)
    this.releaseTimer = window.setTimeout(() => this.openAt(this.home, false), RELEASE_MS)
  }

  /** 收场：记下每一行此刻画在哪，撤掉全部位移与空位。`card` ＝ 代表它的小卡片停在哪 */
  take(card: DOMRect | null): RoomSnapshot {
    const lifted = this.ed.container.dataset.dragRoom === 'lift'
    window.clearTimeout(this.releaseTimer)
    document.removeEventListener('scroll', this.onScroll, true)
    this.collect()
    const drawn = new Map<string, { x: number; y: number }>()
    for (const i of this.items) {
      const id = i.el.dataset.blockId
      if (id === undefined || (i.source && !lifted)) continue
      const r = i.el.getBoundingClientRect()
      drawn.set(id, { x: i.source ? this.textLeft(i.el) : 0, y: r.top })
    }
    // 出了正文才松手（多半是取消）：从小卡片那里回来
    const ghost = this.ed.container.dataset.dragRoom === 'out' ? card : null
    const { ed, source, field } = this
    field.clear()
    this.slot.remove()
    delete ed.container.dataset.dragRoom
    for (const el of ed.container.querySelectorAll<HTMLElement>('[data-drag-lift]')) delete el.dataset.dragLift
    const order = ed.rows().filter((r) => source.has(r.block.id)).map((r) => r.block.id)
    const textLeft = (el: HTMLElement): number => this.textLeft(el)
    return {
      settle() {
        // 先读完所有布局位再写位移，避免逐行强制回流
        const moves: { el: HTMLElement; x: number; y: number }[] = []
        for (const [id, from] of drawn) {
          const el = ed.blockEl(id)
          if (el) moves.push({ el, x: source.has(id) ? from.x - textLeft(el) : 0, y: from.y - el.getBoundingClientRect().top })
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

  /** 内容从哪条线起：文档里段落的抓手挂在文字左边，不算内容 */
  private textLeft(row: HTMLElement | null): number {
    const flow = this.ed.presentation === 'document' && row?.dataset.docList !== '1' ? row?.querySelector<HTMLElement>(':scope > .blk-flow') : null
    const el = flow ?? row?.querySelector<HTMLElement>(':scope > .left') ?? row ?? this.ed.container
    return el.getBoundingClientRect().left
  }

  private rightOf(row: HTMLElement | null): number {
    if (!row) return this.ed.container.getBoundingClientRect().right
    return row.getBoundingClientRect().right - this.field.current(row).x
  }

  private paintSlot(on: boolean): void {
    const top = this.slotTop()
    if (top === null) return
    const clip = this.scroller?.getBoundingClientRect()
    // 空位画在正文之外的浮层里：滚出正文可视区的部分裁掉，不盖住顶栏
    const from = Math.max(top, clip?.top ?? 0)
    const to = Math.min(top + this.height, clip?.bottom ?? window.innerHeight)
    this.slot.style.transform = `translate(${CSS.px(this.slotLeft).toString()}, ${CSS.px(from).toString()})`
    this.slot.style.width = CSS.px(Math.max(0, this.slotRight - this.slotLeft)).toString()
    this.slot.style.height = CSS.px(Math.max(0, to - from)).toString()
    if (on) this.slot.dataset.on = '1'
    else delete this.slot.dataset.on
  }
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
