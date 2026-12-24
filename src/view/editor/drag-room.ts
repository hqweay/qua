/**
 * 拖块时的**行让位**：被拖的行原样浮起、跟着指针走，其余行用弹簧让出一个与它等高的空位，松手滑进去。
 *
 * 只写行的 `transform`，不碰布局、数据与行序：落点在这里判，结构仍由 `struct` 写。
 * 命中按**起拖前的布局**算：按动画中途的位置算，行一动指针底下就换了人，落点来回跳。
 */
import { landingDepth } from '../../core/model/landing.ts'
import { styleOf, typeDeclOf } from '../../core/index.ts'
import { Offsets } from '../offsets.ts'
import { DragSlot } from './drag-slot.ts'
import { RailStitch, type StitchRow } from './rail-stitch.ts'
import { joinPlates } from './row-plate.ts'
import type { BlockEditor } from './editor.ts'

type Zone = 'before' | 'after' | 'inside'
/** 落点：接在某一行后面、前面，或成为它的下级 */
export interface RoomHit {
  targetId: string
  zone: Zone
}

/** 被拖内容高过视口的这一份就不让位：空位比屏幕还大，看不出落在哪 */
const MAX_SLOT = 0.6
/** 空位与卡片比内容宽出多少 */
const PAD = 4
/** 离开落点多久才合拢：拒绝格一闪而过时不跟着开合 */
const RELEASE_MS = 120

interface Item {
  el: HTMLElement
  /** 可见行序；段尾挂载区＝段内最后一行 ＋ 0.9 */
  pos: number
  sec: HTMLElement
  source: boolean
  /** 布局位（去掉正在播的位移），视口坐标 */
  top: number
  bottom: number
}

/** 每个编辑器一份：落定的余动画要能被下一次拖拽接住 */
const fields = new WeakMap<BlockEditor, { field: Offsets; stitch: RailStitch }>()
/** 比这更高的一组按这个高度找中线：不然要拖过大半屏才够得着下一行 */
const PROBE_MAX = 360

export interface RoomSnapshot {
  /** 结构写完后调用：每一行从刚才画着的地方滑到新的布局位 */
  settle(): void
}

export class DragRoom {
  private items: Item[] = []
  /** 空位开在哪一行之前（可见行序）；`home` ＝ 原处 */
  private at: number
  private readonly field: Offsets
  private readonly stitch: RailStitch
  private readonly slot: DragSlot
  /** 行的位置量过还有效；滚动、换行之后重量 */
  private fresh = false
  private readonly watch: MutationObserver
  /** 起拖时被拎起那一组的中线相对指针多高：找落点按卡片的中线，不按手捏在哪 */
  private readonly probe: number
  private readonly scroller: HTMLElement | null
  private readonly homeDepth: number
  private readonly indent: number
  private readonly scrollFrom: number
  /** 此刻瞄准的落点：空位开在第几行之前、哪一层 */
  private next: (RoomHit & { at: number; depth: number; prev: number; until: number }) | null = null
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
    return new DragRoom(ed, source, lifted, first, height, from, ids.length === 1)
  }

  private constructor(
    private readonly ed: BlockEditor,
    private readonly source: ReadonlySet<string>,
    /** 起拖时量下的源行：拖着滚远了它们会被虚拟化摘掉，高度不能再现量 */
    private readonly lifted: readonly { pos: number; height: number }[],
    private readonly home: number,
    private readonly height: number,
    private readonly from: { x: number; y: number },
    alone: boolean,
  ) {
    this.homeDepth = ed.rows()[home]!.depth
    this.scrollFrom = scrollParentOf(ed.container)?.scrollTop ?? 0
    const indent = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-indent'))
    this.indent = Number.isFinite(indent) && indent > 0 ? indent : 28
    this.at = home
    const kept = fields.get(ed)
    this.field = kept?.field ?? new Offsets()
    this.stitch = kept?.stitch ?? new RailStitch(this.field)
    fields.set(ed, { field: this.field, stitch: this.stitch })
    this.field.clear()
    this.stitch.clear()
    this.scroller = scrollParentOf(ed.container)
    this.slot = new DragSlot(() => (this.scroller ?? ed.container).getBoundingClientRect())
    this.field.after = () => {
      this.stitch.paint()
      this.slot.sync()
    }
    this.watch = new MutationObserver(() => (this.fresh = false))
    this.watch.observe(ed.container, { childList: true, subtree: true })
    this.measure()
    const head = this.items.find((i) => i.source)
    // 只对捏着抓手拎一行的拖法：从一片选区里起拖时，手在哪就是要放在哪
    const held = head !== undefined && alone && from.y >= head.top && from.y < head.top + height
    this.probe = held ? head.top + Math.min(height, PROBE_MAX) / 2 - from.y : 0
    // 起拖这一拍不能改被拖行的样式：浏览器会当场取消系统拖拽
    requestAnimationFrame(() => {
      // 同一拍里就松手的，等轮到这里早已收场
      if (this.done || this.ed.container.dataset.dragRoom !== undefined) return
      this.ed.container.dataset.dragRoom = 'lift'
      this.lift()
      this.paintSlot(true)
    })
    document.addEventListener('scroll', this.onScroll, true)
  }

  /** 给浮起的行垫一张贴着内容的底：几行共用一张，挂在第一行上 */
  private lift(): void {
    const rows = this.ed.rows()
    let head: HTMLElement | null = null
    for (const id of this.source) {
      const el = this.ed.blockEl(id)
      if (!el) continue
      el.dataset.dragLift = '1'
      if (head) continue
      head = el
      el.dataset.dragLift = 'head'
      el.style.setProperty('--lift-x', CSS.px(this.edgeOf(el) - el.getBoundingClientRect().left).toString())
      el.style.setProperty('--lift-h', CSS.px(this.height).toString())
    }
    this.stitch.set(this.stitchRows(rows[this.home]?.depth ?? 0), true)
  }

  private stitchRows(float: number): StitchRow[] {
    return this.items
      .filter((i) => i.el.classList.contains('blk'))
      .map((i) => ({ el: i.el, sec: i.sec, top: i.top, bottom: i.bottom, float: i.source ? float : null }))
  }

  /**
   * 被拖的行跟着指针走。`lift` 为假（按着 ⌥ 只留引用、指针出了正文）⇒ 行不在指针上，改由小卡片代表。
   */
  carry(x: number, y: number, mode: 'lift' | 'ref' | 'out'): void {
    const was = this.ed.container.dataset.dragRoom
    this.ed.container.dataset.dragRoom = mode
    this.measure()
    if (was !== mode || !this.ed.container.querySelector('[data-drag-lift]')) this.lift()
    const scrolled = (this.scroller?.scrollTop ?? 0) - this.scrollFrom
    const dx = mode === 'lift' ? x - this.from.x : 0
    const dy = mode === 'lift' ? y - this.from.y + scrolled : 0
    for (const id of this.source) {
      const el = this.ed.blockEl(id)
      if (el) this.field.place(el, dx, dy)
    }
    this.stitch.paint()
  }

  /** 指针在正文可视区里吗（出了就看不见浮起的行了） */
  covers(x: number, y: number): boolean {
    const r = (this.scroller ?? this.ed.container).getBoundingClientRect()
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom
  }

  /** 指针命中的落点：纵向挑哪条缝，横向挑哪一层 */
  hit(clientX: number, clientY: number): RoomHit {
    window.clearTimeout(this.releaseTimer)
    this.measure()
    const y = clientY + this.probe
    const rows = this.ed.rows()
    const blocks = this.items.filter((i) => i.el.classList.contains('blk'))
    let over = blocks.at(-1)!
    let below = true
    for (const i of blocks) {
      if (y >= i.bottom) continue
      over = i
      below = y >= (i.top + i.bottom) / 2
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
    const spot = { at, depth, prev: up, until: next && next.depth > 0 ? next.depth : 0 }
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

  /** 落点变了：把空位开到那里；成为下级时空位跟着缩进，父行的块标亮一下 */
  aim(targetId: string | null, zone: Zone, asRef: boolean): void {
    window.clearTimeout(this.releaseTimer)
    const next = this.next
    if (asRef || !next || next.targetId !== targetId || next.zone !== zone) {
      // 引用不搬走原块：原块照画，落点回到指示线
      this.openAt(this.home, false)
      return
    }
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
    const mode = this.ed.container.dataset.dragRoom
    window.clearTimeout(this.releaseTimer)
    document.removeEventListener('scroll', this.onScroll, true)
    this.watch.disconnect()
    this.done = true
    this.fresh = false
    this.measure()
    const drawn = new Map<string, { x: number; y: number }>()
    for (const i of this.items) {
      const id = i.el.dataset.blockId
      if (id === undefined || (i.source && mode !== 'lift')) continue
      const o = this.field.current(i.el)
      drawn.set(id, { x: i.source ? this.textLeft(i.el) : 0, y: i.top + o.y + this.field.current(i.sec).y })
    }
    // 出了正文才松手（多半是取消）：从小卡片那里回来
    const ghost = mode === 'out' ? card : null
    const { ed, field, stitch } = this
    const shape = (): string => ed.rows().map((r) => r.block.id + r.depth).join()
    const was = shape()
    field.after = stitch.paint
    field.clear()
    stitch.clear()
    this.slot.close()
    delete ed.container.dataset.dragRoom
    for (const el of ed.container.querySelectorAll<HTMLElement>('[data-drag-lift]')) {
      delete el.dataset.dragLift
      el.style.removeProperty('--lift-x')
      el.style.removeProperty('--lift-h')
    }
    return {
      settle: () => {
        // 先读完所有布局位再写位移，避免逐行强制回流
        this.fresh = false
        this.measure()
        const rows = ed.rows()
        const moved = this.items.filter((i) => i.source)
        const float = Math.min(...moved.map((i) => rows[i.pos]?.depth ?? 0))
        const moves: { el: HTMLElement; x: number; y: number }[] = []
        let step = 0
        for (const i of this.items) {
          const id = i.el.dataset.blockId
          if (id === undefined) continue
          const from = drawn.get(id)
          if (from) moves.push({ el: i.el, x: i.source ? from.x - this.textLeft(i.el) : 0, y: from.y - i.top })
          else if (ghost && i.source) {
            moves.push({ el: i.el, x: ghost.left - this.textLeft(i.el), y: ghost.top + step - i.top })
            step += i.bottom - i.top
          }
        }
        for (const m of moves) field.glide(m.el, m.x, m.y)
        // 位移先写好再登记：登记时要是都停着，它就当没事可做收工了
        stitch.set(this.stitchRows(float), false)
        if (mode === 'lift' && was !== shape()) this.land(moved)
      },
    }
  }

  /** 落定：在新位置上亮一下再淡掉，眼睛跟得上它去了哪。还选着的行已经有底色，样式表不再叠一层 */
  private land(moved: readonly Item[]): void {
    const rows = moved.map((i) => i.el).filter((el) => el.classList.contains('blk'))
    for (const el of rows) el.dataset.dropLand = '1'
    joinPlates(this.ed.ownRowEls())
    window.setTimeout(() => {
      for (const el of rows) delete el.dataset.dropLand
      joinPlates(this.ed.ownRowEls())
    }, 1100)
  }

  private readonly onScroll = (): void => {
    const before = this.items[0]
    const top = before?.top
    this.fresh = false
    this.measure()
    const same = before && this.items.find((i) => i.el === before.el)
    if (same && top !== undefined) this.slot.scroll(same.top - top)
    this.shift()
    this.paintSlot(this.showing)
  }

  private openAt(at: number, on: boolean): void {
    this.at = this.source.has(this.ed.rows()[at]?.block.id ?? '') ? this.home : at
    this.measure()
    this.shift()
    this.paintSlot(on)
  }

  /**
   * 认一遍还挂着的行并量好布局位。拖动中布局不变（只写 transform），所以量一次用到滚动或换行为止：
   * 每次指针移动都逐行重量，长页面上就是掉帧的来源。
   */
  private measure(): void {
    if (this.fresh) return
    this.fresh = true
    const items: Item[] = []
    for (const sec of this.ed.container.querySelectorAll<HTMLElement>(':scope > .sec')) {
      let pos = -1
      const shift = this.field.current(sec).y
      const add = (el: HTMLElement, at: number, source: boolean): void => {
        const r = el.getBoundingClientRect()
        const y = shift + this.field.current(el).y
        items.push({ el, pos: at, sec, source, top: r.top - y, bottom: r.bottom - y })
      }
      for (const el of sec.children) {
        if (!(el instanceof HTMLElement)) continue
        const id = el.classList.contains('blk') ? el.dataset.blockId : undefined
        if (id !== undefined) {
          const at = this.ed.rowPosition(id)
          if (at === undefined) continue
          pos = at
          add(el, at, this.source.has(id))
        } else if (el.classList.contains('sec-mount') && pos >= 0) add(el, pos + 0.9, false)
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

  private slotTop(): number | null {
    const next = this.items.find((i) => !i.source && i.pos >= this.at - 0.1)
    if (next) return next.top + this.offsetAt(next.pos) - this.height
    const prev = this.items.filter((i) => !i.source && i.pos < this.at).at(-1)
    return prev ? prev.bottom + this.offsetAt(prev.pos) : null
  }

  /** 内容从哪条线起：文档里段落的抓手挂在文字左边，不算内容 */
  private textLeft(row: HTMLElement | null): number {
    // 引述的正文行：块标在竖线左边，文字在右边，内容从文字算起
    const inset = row?.dataset.quoteLine !== undefined || (this.ed.presentation === 'document' && row?.dataset.docList !== '1' && row?.dataset.quoteHead === undefined)
    const flow = inset ? row?.querySelector<HTMLElement>(':scope > .blk-flow') : null
    const el = flow ?? row?.querySelector<HTMLElement>(':scope > .left') ?? row ?? this.ed.container
    return el.getBoundingClientRect().left
  }

  /** 卡片与空位的左缘：比内容略宽一点 */
  private edgeOf(row: HTMLElement | null): number {
    return this.textLeft(row) - PAD
  }

  private showing = false
  private done = false

  private paintSlot(on: boolean): void {
    this.showing = on
    const top = on ? this.slotTop() : null
    if (top === null) return this.slot.hide()
    const rows = this.ed.rows()
    const next = this.next
    const base = this.items.find((i) => i.pos === (next ? next.prev : this.home))
    if (!base) return this.slot.hide()
    const depth = next?.depth ?? this.homeDepth
    const own = rows[base.pos]!.depth
    const row = base.el
    const x = this.field.current(row).x
    // 引述的一组行共用抬头那一列，正文再往里一档：按行自己的层级推算会偏出一格
    const quote = row.dataset.quoteHead !== undefined || row.dataset.quoteLine !== undefined ? Number(row.style.getPropertyValue('--quote-depth')) : null
    const gutter = row.querySelector<HTMLElement>(':scope > .left')?.getBoundingClientRect() ?? row.getBoundingClientRect()
    const column = quote ?? own
    const inQuote = quote !== null && depth > quote
    const left = quote === null ? this.edgeOf(row) - x + (depth - own) * this.indent : (inQuote ? gutter.right + this.railAt - PAD : gutter.left - PAD + (depth - quote) * this.indent) - x
    const right = row.getBoundingClientRect().right - x + PAD
    // 下一行的线已经往上接过来了；空位只补它没有的那几层
    const lines: { x: number; quote?: string }[] = []
    if (this.ed.presentation !== 'document') {
      const from = next ? next.until : (rows[this.after()]?.depth ?? 0)
      for (let k = from; k < (inQuote ? column : depth); k++) lines.push({ x: gutter.left - x + this.railAt + (k - column) * this.indent })
    }
    if (inQuote) {
      const bar = getComputedStyle(row, '::before')
      lines.push({ x: row.getBoundingClientRect().left - x + Number.parseFloat(bar.left), quote: bar.backgroundColor })
    }
    this.slot.aim({
      left, top, right, height: this.height, lines,
      above: () => base.bottom + this.field.current(base.el).y + this.field.current(base.sec).y,
    })
  }

  /** 被拖那一组后面的第一行 */
  private after(): number {
    const rows = this.ed.rows()
    let i = this.home
    while (this.source.has(rows[i]?.block.id ?? '')) i++
    return i
  }

  /** 层级线在块标槽里的横向位置（槽中心） */
  private readonly railAt = 10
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
