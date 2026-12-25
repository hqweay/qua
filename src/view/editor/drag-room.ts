/**
 * 拖块时的**行让位**：被拖的行原样浮起、跟着指针走，其余行用弹簧让出一个与它等高的空位，松手滑进去。
 *
 * 只写行的 `transform`，不碰布局、数据与行序：落点在这里判，结构仍由 `struct` 写。
 * 命中按**起拖前的布局**算：按动画中途的位置算，行一动指针底下就换了人，落点来回跳。
 */
import { landingDepth } from '../../core/model/landing.ts'
import { styleOf, typeDeclOf } from '../../core/index.ts'
import { HAND_SPRING } from '../../core/infra/spring.ts'
import { Follower } from '../follow.ts'
import { Offsets } from '../offsets.ts'
import { setRowsMoving } from '../row-motion.ts'
import { DragSlot } from './drag-slot.ts'
import { RailStitch, type StitchRow } from './rail-stitch.ts'
import { joinPlates } from './row-plate.ts'
import { currentDraggedBlockIds } from '../dnd.ts'
import { mirrorsIn, spotBeside, stageOf, stageRows, type StageRow } from './drag-stage.ts'
import type { BlockEditor } from './editor.ts'

type Zone = 'before' | 'after' | 'inside'
/** 落点：接在某一行后面、前面，或成为它的下级 */
export interface RoomHit {
  /** 这条缝归哪台编辑器写：镜像里的行与正文的行在同一屏，不一定是指针底下那台 */
  ed: BlockEditor
  targetId: string
  zone: Zone
}

/** 被拖内容高过视口的这一份就不让位：空位比屏幕还大，看不出落在哪 */
const MAX_SLOT = 0.6
/** 空位与卡片比内容宽出多少 */
const PAD = 4
/** 量不到行高时的空位 */
const ROW_HEIGHT = 28
/** 可见次序是小数（镜像里的行）：比相邻两行的间隔小得多就行 */
const EPS = 1e-6
/** 离开落点多久才合拢：拒绝格一闪而过时不跟着开合 */
const RELEASE_MS = 120

interface Item {
  el: HTMLElement
  /** 量文字与块标用的那一行：镜像的宿主行自己没有块标，看里面的首行 */
  face: HTMLElement
  /** 落点认的行；段尾挂载区与镜像的宿主行没有 */
  row: StageRow | null
  /** 哪一台编辑器的哪一块（挂载区没有）：结构写完后按它认回同一行 */
  key: string | null
  id: string | null
  /** 可见次序；段尾挂载区＝段内最后一行 ＋ 0.9 */
  pos: number
  sec: HTMLElement
  /** 装着它的镜像宿主行：位移是叠加的，自己只补差的那一截 */
  shell: Item | null
  source: boolean
  /** 布局位（去掉正在播的位移），视口坐标 */
  top: number
  bottom: number
}

/** 每个编辑器一份：落定的余动画要能被下一次拖拽接住 */
const fields = new WeakMap<BlockEditor, { field: Offsets; stitch: RailStitch }>()
/** 比这更高的一组按这个高度找中线：不然要拖过大半屏才够得着下一行 */
const PROBE_MAX = 360

/** 被搬的行松手前画在哪；`card` ＝ 由小卡片代表时它停在哪 */
export interface Carried {
  at: ReadonlyMap<string, { x: number; y: number }>
  ids: ReadonlySet<string>
  card: DOMRect | null
}

export interface RoomSnapshot {
  carried: Carried
  /** 结构写完后调用：每一行从刚才画着的地方滑到新的布局位 */
  settle(carried?: Carried): void
}

let uid = 0
const uids = new WeakMap<BlockEditor, number>()
function keyOf(ed: BlockEditor, id: string): string {
  let n = uids.get(ed)
  if (n === undefined) uids.set(ed, (n = ++uid))
  return `${n}/${id}`
}

export class DragRoom {
  private items: Item[] = []
  private rows: StageRow[] = []
  /** 空位开在哪一行之前（可见行序）；`home` ＝ 原处 */
  private at: number
  private readonly field: Offsets
  /** 被拎起的行离原位多远（视口坐标，滚了多少在画的时候补） */
  private readonly hand = new Follower((x, y) => this.hold(x, y), HAND_SPRING)
  private readonly stitch: RailStitch
  private readonly slot: DragSlot
  /** 行的位置量过还有效；滚动、换行之后重量 */
  private fresh = false
  private measured = 0
  private readonly watch: MutationObserver
  /** 起拖时量下的源行：拖着滚远了它们会被虚拟化摘掉，高度不能再现量 */
  private readonly lifted: readonly { pos: number; height: number }[]
  /** 原处在哪一行之前；自己没有被拎起的行 ⇒ 没有原处 */
  private readonly home: number
  /** 起拖时被拎起那一组的中线相对指针多高：找落点按卡片的中线，不按手捏在哪 */
  private readonly probe: number
  private readonly scroller: HTMLElement | null
  private readonly homeDepth: number
  private readonly indent: number
  private readonly scrollFrom: number
  /** 此刻瞄准的落点：空位开在第几行之前、哪一层 */
  private next: (RoomHit & { at: number; depth: number; prev: StageRow; until: number }) | null = null
  private releaseTimer = 0
  private hideRaf = 0

  /** 从这一屏里拎起几行。量不出它们多高时返回 null */
  static open(ed: BlockEditor, ids: readonly string[], from: { x: number; y: number }): DragRoom | null {
    if (!canRoom(ed)) return null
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
    for (const id of source) {
      const el = ed.blockEl(id)
      // 有一行没挂在 DOM 里（虚拟化）就量不出空位多高
      if (!el) return null
      height += el.getBoundingClientRect().height
    }
    if (first < 0 || height <= 0 || height > window.innerHeight * MAX_SLOT) return null
    return new DragRoom(stageOf(ed), new Set([...source].map((id) => keyOf(ed, id))), height, from, ids.length === 1)
  }

  /** 东西从别处拖来，或原来那几行拎不起来：这一屏只开空位，自己的行一条不少 */
  static guest(stage: BlockEditor, height: number | null): DragRoom | null {
    if (!canRoom(stage)) return null
    const room = new DragRoom(stage, new Set(), height ?? 0, { x: 0, y: 0 }, false)
    if (height === null) {
      const rows = room.items.filter((i) => i.row !== null && i.row.depth > 0).map((i) => i.bottom - i.top)
      room.height = rows.length > 0 ? Math.min(...rows) : ROW_HEIGHT
    }
    return room
  }

  private constructor(
    /** 这一屏最外层那台编辑器 */
    readonly ed: BlockEditor,
    private readonly source: ReadonlySet<string>,
    public height: number,
    private readonly from: { x: number; y: number },
    alone: boolean,
  ) {
    this.scrollFrom = scrollParentOf(ed.container)?.scrollTop ?? 0
    const indent = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-indent'))
    this.indent = Number.isFinite(indent) && indent > 0 ? indent : 28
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
    const movers = this.movers()
    this.lifted = movers.map((i) => ({ pos: i.pos, height: i.bottom - i.top }))
    const head = movers[0]
    this.home = head?.pos ?? Infinity
    this.homeDepth = this.rows.find((r) => r.pos >= this.home - EPS)?.depth ?? 0
    this.at = this.home
    // 只对捏着抓手拎一行的拖法：从一片选区里起拖时，手在哪就是要放在哪
    const held = head !== undefined && alone && from.y >= head.top && from.y < head.top + height
    this.probe = held ? head.top + Math.min(height, PROBE_MAX) / 2 - from.y : 0
    if (this.guest) ed.container.dataset.dragRoom = 'guest'
    // 起拖这一拍不能改被拖行的样式：浏览器会当场取消系统拖拽
    else
      requestAnimationFrame(() => {
        // 同一拍里就松手的，等轮到这里早已收场
        if (this.done || this.ed.container.dataset.dragRoom !== undefined) return
        this.ed.container.dataset.dragRoom = 'lift'
        this.lift()
        this.paintSlot(true)
      })
    document.addEventListener('scroll', this.onScroll, true)
    // 手还没松就一直算在动：后台的活夹在两次让位之间照样看得见一顿
    setRowsMoving(this, true)
  }

  private get guest(): boolean {
    return this.source.size === 0
  }

  /** 整个跟着指针走的那几行：宿主行被拎起时，镜像里的行随它，不单算 */
  private movers(): Item[] {
    return this.items.filter((i) => i.source && !i.shell?.source)
  }

  /** 给浮起的行垫一张贴着内容的底：几行共用一张，挂在第一行上 */
  private lift(): void {
    const movers = this.movers()
    movers.forEach((i, k) => {
      i.el.dataset.dragLift = k === 0 ? 'head' : '1'
      // 宿主行滑动时自成一层，里面浮起的行会被后面的行盖住：整层一起抬
      if (i.shell) i.shell.el.dataset.dragCarrier = '1'
      if (k > 0) return
      i.el.style.setProperty('--lift-x', CSS.px(this.edgeOf(i.face) - i.el.getBoundingClientRect().left).toString())
      i.el.style.setProperty('--lift-h', CSS.px(this.height).toString())
    })
    this.stitch.set(this.stitchRows(this.homeDepth), true)
  }

  /** 正文一列、每个镜像里各一列：线只在自己那一列里往上接 */
  private stitchRows(float: number): StitchRow[] {
    const own = (i: Item): number => Math.max(0, float - (i.shell ? (i.row?.base ?? 0) : 0))
    return this.items
      .filter((i) => i.key !== null)
      .map((i) => ({ el: i.el, sec: i.shell ? null : i.sec, chain: i.shell?.el ?? null, top: i.top, bottom: i.bottom, float: i.source && !i.shell?.source ? own(i) : null }))
      .sort((a, b) => Number(a.chain !== null) - Number(b.chain !== null))
  }

  /**
   * 被拖的行跟着指针走。`lift` 为假（按着 ⌥ 只留引用、指针出了正文）⇒ 行不在指针上，改由小卡片代表。
   */
  carry(x: number, y: number, mode: 'lift' | 'ref' | 'out'): void {
    if (this.guest) return
    const was = this.ed.container.dataset.dragRoom
    this.ed.container.dataset.dragRoom = mode
    this.measure()
    if (was !== mode || !this.ed.container.querySelector('[data-drag-lift]')) this.lift()
    if (mode === 'out') this.hand.jump(0, -this.scrolled)
    else if (mode === 'ref') this.hand.aim(0, -this.scrolled)
    // 从正文外面回来：这段时间由小卡片代表，行直接出现在指针上，不从原处飞过来
    else if (was === 'out') this.hand.jump(x - this.from.x, y - this.from.y)
    else this.hand.aim(x - this.from.x, y - this.from.y)
  }

  private get scrolled(): number {
    return (this.scroller?.scrollTop ?? 0) - this.scrollFrom
  }

  private hold(x: number, y: number): void {
    this.measure()
    for (const i of this.movers()) this.field.place(i.el, x, y + this.scrolled)
    this.stitch.paint()
  }

  /** 指针在正文可视区里吗（出了就看不见浮起的行了） */
  covers(x: number, y: number): boolean {
    const r = (this.scroller ?? this.ed.container).getBoundingClientRect()
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom
  }

  /** 指针命中的落点：纵向挑哪条缝，横向挑哪一层 */
  hit(clientX: number, clientY: number): RoomHit | null {
    window.clearTimeout(this.releaseTimer)
    this.measure()
    const y = clientY + this.probe
    const { rows } = this
    const blocks = this.items.filter((i) => i.row !== null)
    let over = blocks.at(-1)
    if (!over) return null
    let below = true
    for (const i of blocks) {
      if (y >= i.bottom) continue
      over = i
      below = y >= (i.top + i.bottom) / 2
      break
    }
    const mine = (i: number): boolean => rows[i] !== undefined && this.isSource(rows[i])
    const index = (pos: number): number => {
      const i = rows.findIndex((r) => r.pos >= pos - EPS)
      return i === -1 ? rows.length : i
    }
    // 缝在第几行之前；悬在被拖的行自己身上就是原处那条缝
    let at = over.source ? index(this.home) : rows.indexOf(over.row!) + (below ? 1 : 0)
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
    // 从上一行之后算起：段尾挂载区夹在两行之间，空位开在段末时它也要让开
    const gap = prev.pos + 2 * EPS
    const deeper = next !== undefined && next.depth > prev.depth
    const depth = landingDepth({
      prev: prev.depth,
      // 下一行是另一段的开头（另一天）⇒ 不约束这一段
      next: next && next.depth > 0 ? next.depth : null,
      nests: prev.depth === 0 || this.nests(prev),
      floor: 1,
      want: this.guest ? this.lane(over, clientX, prev.depth) : this.homeDepth + (clientX - this.from.x) / this.indent,
      held: this.next?.at === gap ? this.next.depth : null,
    })
    const spot = { at: gap, depth, prev, until: next && next.depth > 0 ? next.depth : 0 }
    const beside = (k: number, zone: 'before' | 'after'): RoomHit => {
      const { ed, id, zone: at } = spotBeside(rows, k, zone, new Set(currentDraggedBlockIds()))
      return { ed, targetId: id, zone: at }
    }
    if (deeper) this.next = { ...beside(at, 'before'), ...spot }
    else if (depth > prev.depth) this.next = { ed: prev.ed, targetId: prev.id, zone: 'inside', ...spot }
    else {
      let host = up
      while (host > 0 && (rows[host]!.depth > depth || mine(host))) host--
      this.next = { ...beside(host, 'after'), ...spot }
    }
    return this.next
  }

  /** 从别处拖来的没有「原来在哪一层」：指着块标那几列就进那一层，指着文字就和上一行同层 */
  private lane(over: Item, x: number, sibling: number): number {
    const gutter = over.face.querySelector<HTMLElement>(':scope > .left')?.getBoundingClientRect() ?? over.face.getBoundingClientRect()
    const want = over.row!.depth + (x - gutter.left - this.railAt) / this.indent
    return want > sibling + 1.5 ? sibling : want
  }

  private isSource(r: StageRow): boolean {
    return this.source.has(keyOf(r.ed, r.id)) || (r.host !== null && this.source.has(keyOf(this.ed, r.host)))
  }

  /** 横向拖能不能进到它里面：段落与文档标题不收下级，收了会变成谁也没想要的缩进 */
  private nests({ ed, id }: StageRow): boolean {
    const block = ed.store.find(id)
    if (!block || typeDeclOf(block).children === 'none') return false
    const style = styleOf(block)
    return style !== 'p' && !(style === 'h' && ed.presentation === 'document')
  }

  /** 落点变了：把空位开到那里；成为下级时空位跟着缩进，父行连同空位一起铺底 */
  aim(targetId: string | null, zone: Zone, asRef: boolean): void {
    window.clearTimeout(this.releaseTimer)
    cancelAnimationFrame(this.hideRaf)
    this.grow(true)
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
    window.clearTimeout(this.releaseTimer)
    cancelAnimationFrame(this.hideRaf)
    // 跨过镜像的边时「离开里面」紧跟着「进到外面」：等一帧，空位才是滑过去而不是闪一下
    this.hideRaf = requestAnimationFrame(() => this.paintSlot(false))
    this.releaseTimer = window.setTimeout(() => {
      this.openAt(this.home, false)
      this.grow(false)
    }, RELEASE_MS)
  }

  /**
   * 别处来的行会让这一屏多出一截。自己滚动的正文底下有余地；窗口、挂载区的高度贴着内容，
   * 不先腾出来，最后几行就压到后面的东西上。
   */
  private grow(on: boolean): void {
    if (!this.guest || this.ed.container === this.scroller || this.ed.container.id === 'editor') return
    const { style } = this.ed.container
    const want = on ? CSS.px(this.height).toString() : ''
    if (style.marginBottom === want) return
    style.marginBottom = want
    this.fresh = false
  }

  /** 收场：记下每一行此刻画在哪，撤掉全部位移与空位。`card` ＝ 代表它的小卡片停在哪 */
  take(card: DOMRect | null): RoomSnapshot {
    const mode = this.ed.container.dataset.dragRoom
    this.hand.stop()
    window.clearTimeout(this.releaseTimer)
    cancelAnimationFrame(this.hideRaf)
    document.removeEventListener('scroll', this.onScroll, true)
    this.watch.disconnect()
    this.done = true
    setRowsMoving(this, false)
    this.fresh = false
    this.measure()
    const { ed, field, stitch } = this
    const drawn = new Map<string, number>()
    const at = new Map<string, { x: number; y: number }>()
    for (const i of this.items) {
      if (i.key === null) continue
      const y = i.top + this.drift(i)
      if (!i.source) drawn.set(i.key, y)
      else if (mode === 'lift') at.set(i.id!, { x: this.textLeft(i.face), y })
    }
    // 按着 ⌥ 只留引用：原块没动过，不滑也不亮。出了正文才松手（多半是取消）：从小卡片那里回来
    const moving = mode === 'ref' ? [] : this.items.filter((i) => i.source && i.id !== null)
    const carried: Carried = { at, ids: new Set(moving.map((i) => i.id!)), card: mode === 'out' ? card : null }
    const shape = (): string => stageRows(ed).map((r) => keyOf(r.ed, r.id) + r.depth).join()
    const was = shape()
    // 先定住空位里那截线，再撤位移：撤完上一行的位置就不是画着的位置了
    this.slot.close()
    field.after = stitch.paint
    field.clear()
    stitch.clear()
    this.grow(false)
    delete ed.container.dataset.dragRoom
    for (const el of ed.container.querySelectorAll<HTMLElement>('[data-drag-lift], [data-drag-carrier]')) {
      delete el.dataset.dragLift
      delete el.dataset.dragCarrier
      el.style.removeProperty('--lift-x')
      el.style.removeProperty('--lift-h')
    }
    return {
      carried,
      settle: (from = carried) => {
        // 先读完所有布局位再写位移，避免逐行强制回流
        this.fresh = false
        this.measure()
        /** 被搬的行落到这一屏的哪里：原来不在这儿，或原来就是被拎起的那几行 */
        const landed = (i: Item): boolean => i.id !== null && from.ids.has(i.id) && !drawn.has(i.key!)
        const moved = this.items.filter(landed)
        const moves: { el: HTMLElement; x: number; y: number }[] = []
        const shift = new Map<Item, number>()
        let step = 0
        for (const i of this.items) {
          if (i.key === null) continue
          const inner = i.shell ? (shift.get(i.shell) ?? 0) : 0
          let y = drawn.get(i.key)
          let x = 0
          // 宿主行带着整个镜像落下：里面的行跟着它，不再各滑各的
          if (landed(i) || (i.shell && landed(i.shell))) {
            if (i.shell && landed(i.shell)) continue
            const spot = from.at.get(i.id!)
            if (spot) x = spot.x - this.textLeft(i.face)
            else if (from.card) x = from.card.left - this.textLeft(i.face)
            y = spot?.y ?? (from.card ? from.card.top + step : undefined)
            step += i.bottom - i.top
          }
          if (y === undefined) continue
          shift.set(i, y - i.top)
          moves.push({ el: i.el, x, y: y - i.top - inner })
        }
        for (const m of moves) field.glide(m.el, m.x, m.y)
        const float = Math.min(...moved.map((i) => i.row?.depth ?? this.rowAt(i)?.depth ?? 0))
        for (const i of this.items) i.source = moved.includes(i)
        // 位移先写好再登记：登记时要是都停着，它就当没事可做收工了
        stitch.set(this.stitchRows(moved.length > 0 ? float : 0), false)
        if (moved.length > 0 && was !== shape()) this.land(moved)
      },
    }
  }

  /** 宿主行画的是里面那一行 */
  private rowAt(i: Item): StageRow | undefined {
    return this.rows.find((r) => r.pos >= i.pos - EPS)
  }

  /** 落定：在新位置上亮一下再淡掉，眼睛跟得上它去了哪。还选着的行已经有底色，样式表不再叠一层 */
  private land(moved: readonly Item[]): void {
    const rows = moved.map((i) => i.face)
    const join = (): void => {
      for (const ed of new Set([this.ed, ...moved.flatMap((i) => (i.row ?? this.rowAt(i))?.ed ?? [])])) joinPlates(ed.ownRowEls())
    }
    for (const el of rows) el.dataset.dropLand = '1'
    join()
    window.setTimeout(() => {
      for (const el of rows) delete el.dataset.dropLand
      join()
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

  /** 上一次开在哪；指针在同一格里挪动时一样，不必重写一遍再逼浏览器当场排版 */
  private opened = ''

  private openAt(at: number, on: boolean): void {
    this.measure()
    const key = [at, on, this.height, this.next?.depth, this.next?.until, this.next?.prev.id, this.measured].join()
    if (key === this.opened && this.showing === on) return
    this.opened = key
    const row = this.rows.find((r) => r.pos >= at - EPS)
    this.at = row && at !== Infinity && this.isSource(row) ? this.home : at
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
    this.measured++
    const { ed } = this
    const mirrors = mirrorsIn(ed)
    this.rows = stageRows(ed, mirrors)
    const byKey = new Map(this.rows.map((r) => [keyOf(r.ed, r.id), r]))
    const items: Item[] = []
    const add = (el: HTMLElement, o: Pick<Item, 'row' | 'key' | 'id' | 'pos' | 'sec' | 'shell' | 'source'>): Item => {
      const r = el.getBoundingClientRect()
      const item: Item = { el, face: el, top: 0, bottom: 0, ...o }
      const y = this.drift(item)
      item.top = r.top - y
      item.bottom = r.bottom - y
      items.push(item)
      return item
    }
    for (const sec of ed.container.querySelectorAll<HTMLElement>(':scope > .sec')) {
      let pos = -1
      for (const el of sec.children) {
        if (!(el instanceof HTMLElement)) continue
        const id = el.classList.contains('blk') ? el.dataset.blockId : undefined
        if (id === undefined) {
          if (el.classList.contains('sec-mount') && pos >= 0) add(el, { row: null, key: null, id: null, pos: pos + 0.9, sec, shell: null, source: false })
          continue
        }
        const at = ed.rowPosition(id)
        if (at === undefined) continue
        pos = at
        const key = keyOf(ed, id)
        const item = add(el, { row: byKey.get(key) ?? null, key, id, pos: at, sec, shell: null, source: this.source.has(key) })
        const inner = mirrors.get(id)
        for (const r of inner?.rows() ?? []) {
          const own = keyOf(inner!, r.block.id)
          const row = byKey.get(own)
          const rowEl = inner!.blockEl(r.block.id)
          if (!row || !rowEl) continue
          const child = add(rowEl, { row, key: own, id: row.id, pos: row.pos, sec, shell: item, source: item.source || this.source.has(own) })
          if (r.depth === 0) item.face = child.el
        }
      }
    }
    this.items = items
  }

  /** 这一行此刻被位移带离布局位多少（段、宿主行、自己叠在一起） */
  private drift(i: Pick<Item, 'el' | 'sec' | 'shell'>): number {
    return this.field.current(i.sec).y + (i.shell ? this.field.current(i.shell.el).y : 0) + this.field.current(i.el).y
  }

  /** 这个位置最终要挪多少：上面的源行收走 −高，空位开在它上面 ＋高 */
  private offsetAt(pos: number): number {
    let y = pos >= this.at - EPS ? this.height : 0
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
      // 镜像里的行只补与宿主行差的那一截
      if (!i.source) this.field.aim(i.el, this.offsetAt(i.pos) - (i.shell ? this.offsetAt(i.shell.pos) : secs.get(i.sec)!))
    }
  }

  private slotTop(): number | null {
    const next = this.items.find((i) => !i.source && i.pos >= this.at - EPS)
    const prev = this.items.filter((i) => !i.source && i.pos < this.at - EPS).at(-1)
    // 段尾挂载区、下一段都和上一行隔着留白：从它们往上量，空位就掉下去一截，看着像多空了一行
    const beside = next && (!prev || (next.key !== null && next.sec === prev.sec))
    if (beside) return next.top + this.offsetAt(next.pos) - this.height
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
    const next = this.next
    const base = next
      ? this.items.find((i) => i.row?.ed === next.prev.ed && i.row.id === next.prev.id)
      : this.items.find((i) => i.row !== null && i.pos >= this.home - EPS)
    if (!base?.row) return this.slot.hide()
    const depth = next?.depth ?? this.homeDepth
    const own = base.row.depth
    const row = base.el
    const x = this.field.current(row).x
    // 引述的一组行共用抬头那一列，正文再往里一档：按行自己的层级推算会偏出一格
    const quote = row.dataset.quoteHead !== undefined || row.dataset.quoteLine !== undefined ? base.row.base + Number(row.style.getPropertyValue('--quote-depth')) : null
    const gutter = row.querySelector<HTMLElement>(':scope > .left')?.getBoundingClientRect() ?? row.getBoundingClientRect()
    const column = quote ?? own
    const inQuote = quote !== null && depth > quote
    const left = quote === null ? this.edgeOf(row) - x + (depth - own) * this.indent : (inQuote ? gutter.right + this.railAt - PAD : gutter.left - PAD + (depth - quote) * this.indent) - x
    const right = row.getBoundingClientRect().right - x + PAD
    // 下一行的线已经往上接过来了；空位只补它没有的那几层
    const lines: { x: number; quote?: string }[] = []
    if (this.ed.presentation !== 'document') {
      const from = next ? next.until : (this.after()?.depth ?? 0)
      for (let k = from; k < (inQuote ? column : depth); k++) lines.push({ x: gutter.left - x + this.railAt + (k - column) * this.indent })
    }
    if (inQuote) {
      const bar = getComputedStyle(row, '::before')
      lines.push({ x: row.getBoundingClientRect().left - x + Number.parseFloat(bar.left), quote: bar.backgroundColor })
    }
    // 比上一行深就是要成为它的下级：排在它已有的子块前面时，落点记在那个子块上，也算。
    // 页标题下面的第一行不算：那是这一页的内容，不是标题的下级
    const into = next !== null && next.prev.depth > 0 && next.depth > next.prev.depth
    this.slot.aim({
      left, top, right, height: this.height, lines,
      above: () => base.bottom + this.drift(base),
      host: into ? { left: this.edgeOf(row) - x, top: () => base.top + this.drift(base) } : null,
    })
  }

  /** 被拖那一组后面的第一行 */
  private after(): StageRow | undefined {
    return this.rows.find((r) => r.pos >= this.home - EPS && !this.isSource(r))
  }

  /** 层级线在块标槽里的横向位置（槽中心） */
  private readonly railAt = 10
}

function canRoom(ed: BlockEditor): boolean {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  // 几天并排（行／网格布局）时同一高度有好几列：让位是单列的事，按高度命中会落到别的列
  return !ed.noStructure && !hasSideBySide(stageOf(ed).container)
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
