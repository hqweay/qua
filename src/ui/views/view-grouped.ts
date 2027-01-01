/**
 * **分组包装**：表格按某一列分成「一组一段」时的宿主。
 *
 * 段头（组名 ＋ 条数）归这里，段身归各 kind 自己的渲染器——`makeBody` 由宿主
 * （ViewHost）给：它知道一台 ViewList／ViewTable 要接哪些依赖，这里不重复那份
 * 装配。子渲染器按组 id 建一次、跨 render 复用：组集没变时只换每段的记录
 * （闭包槽位），不整段重建——整表重建是「滚动一下全屏闪」的来源。
 *
 * 多值键（`isMultiValueKey`）的口径与看板一致：一块**出现在每个所属组**
 * （fan-out）；一个值都没有 ⇒ 只进「未设置」。这里不禁多值——表格没有
 * 「拖去某组写值」的动作，fan-out 展示没有歧义（看板禁多值是拖卡语义逼的）。
 */
import { renderIcon } from '../../view/icons.ts'
import { type ViewConfig, type ViewRecord } from '../../core/index.ts'
import { viewNote } from './view-note.ts'
import { bucketize, bucketLabel, orderBuckets, recordsForGrouping, selectionGroupOf, type BucketizeOptions, type GroupBucket, type SelectionGroup } from './grouping.ts'

export interface ViewGroupedDeps {
  view: () => ViewConfig | null
  records: () => ViewRecord[]
  choices: (propId: string) => readonly { id: string; label: string }[]
  /** 字段基数解析：多值字段 fan-out（一块进每个所属组） */
  cardinalityOf?: (propId: string) => 'one' | 'many'
  /** **段头的值名解析**（ref 等值是块 id 的字段）：段头不露裸 id（判据见 grouping.ts） */
  valueLabel?: (propId: string, raw: unknown) => string | undefined
  /** 一组都没有时的实话（与大纲/表格同一份判据） */
  /** 组头的图标：看按什么分的 */
  icon: (groupBy: string) => string
  empty?: () => { text: string; hint?: string }
  /** 造一个装某组记录的段身（宿主决定用哪台渲染器） */
  makeBody: (records: () => ViewRecord[]) => {
    root: HTMLElement
    render(): void
    dispose(): void
    syncSelection?(): void
    selectionOrder?(): readonly string[]
  }
}

interface Slot {
  records: ViewRecord[]
  body: { root: HTMLElement; render(): void; dispose(): void; syncSelection?(): void; selectionOrder?(): readonly string[] }
  wrap: HTMLElement
  /** 组名 ＋ 图标：换了分组键或改了名，同一段接着用，抬头要跟上 */
  title: HTMLElement
  titleSig: string
  count: HTMLElement
}

function slotOrder(s: Slot): readonly string[] {
  return s.body.selectionOrder?.() ?? s.records.map((r) => r.block.id)
}

export class ViewGrouped {
  readonly root: HTMLElement
  private readonly deps: ViewGroupedDeps
  /** 组 id → 段（跨 render 复用；组消失才 dispose） */
  private readonly slots = new Map<string, Slot>()
  private emptyEl: HTMLElement | null = null
  private emptySig = ''

  constructor(deps: ViewGroupedDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'vgroup'
  }

  dispose(): void {
    for (const s of this.slots.values()) s.body.dispose()
    this.slots.clear()
  }

  /** 选择态变了：每段自己的表把 checkbox 对齐（段体可能是窗口化的，不能整段重画） */
  syncSelection(): void {
    for (const s of this.slots.values()) s.body.syncSelection?.()
  }

  private selectionGroups(): [string, readonly string[]][] {
    const positions = new Map([...this.root.children].map((el, i) => [el, i]))
    const slots = [...this.slots].sort(([, a], [, b]) => positions.get(a.wrap)! - positions.get(b.wrap)!)
    return slots.map(([key, slot]) => [key, slotOrder(slot)])
  }

  /** 键盘和全选每块只认首次出现的位置。 */
  selectionOrder(): readonly string[] {
    return [...new Set(this.selectionGroups().flatMap(([, ids]) => ids))]
  }

  selectionGroup(target: Element): SelectionGroup | undefined {
    for (const [key, slot] of this.slots) {
      if (slot.wrap.contains(target)) return selectionGroupOf(this.deps.view(), key, () => this.selectionGroups())
    }
    return undefined
  }

  render(): void {
    const view = this.deps.view()
    const key = view?.groupBy ?? ''
    const o: BucketizeOptions = {
      choices: this.deps.choices,
      groupOrder: view?.groupOrder,
      ...(this.deps.cardinalityOf ? { cardinalityOf: this.deps.cardinalityOf } : {}),
      ...(this.deps.valueLabel ? { valueLabel: this.deps.valueLabel } : {}),
    }
    const { buckets, order } = bucketize(recordsForGrouping(this.deps.records(), view), key, o)
    const ordered = orderBuckets(buckets, order).filter((b) => b.records.length > 0 || b.unset)

    const keep = new Set(ordered.map((b) => b.id))
    for (const [id, s] of this.slots) {
      if (keep.has(id)) continue
      s.body.dispose()
      s.wrap.remove()
      this.slots.delete(id)
    }
    ordered.forEach((b, i) => {
      const slot = this.slots.get(b.id) ?? this.addSlot(b)
      this.paintTitle(slot, bucketLabel(b, key, o), this.deps.icon(key))
      if (this.root.children[i] !== slot.wrap) this.root.insertBefore(slot.wrap, this.root.children[i] ?? null)
      slot.records = b.records
      slot.count.textContent = String(b.records.length)
      slot.body.render()
    })
    this.root.dataset.empty = ordered.length === 0 ? '1' : '0'
    if (ordered.length === 0) {
      const info = this.deps.empty?.()
      const sig = `${info?.text ?? ''}|${info?.hint ?? ''}`
      if (!this.emptyEl || this.emptySig !== sig) {
        this.emptyEl?.remove()
        this.emptyEl = viewNote(info?.text ?? '', info?.hint)
        this.emptySig = sig
      }
      if (this.emptyEl.parentElement !== this.root) this.root.appendChild(this.emptyEl)
    } else {
      this.emptyEl?.remove()
      this.emptyEl = null
      this.emptySig = ''
    }
  }

  /** 段头文案：与看板列头同一份解析（块 id 值翻译成名字） */
  private paintTitle(slot: Slot, label: string, icon: string): void {
    const sig = `${icon}|${label}`
    if (slot.titleSig === sig) return
    slot.titleSig = sig
    const name = document.createElement('span')
    name.className = 'vgroup-name ui-ellipsis'
    name.textContent = label
    const ico = document.createElement('span')
    ico.className = 'vgroup-ico'
    renderIcon(ico, icon, 'list', 'sm')
    slot.title.replaceChildren(ico, name)
  }

  private addSlot(b: GroupBucket): Slot {
    const wrap = document.createElement('section')
    wrap.className = 'vgroup-sec'
    const head = document.createElement('div')
    head.className = 'vgroup-head'
    const title = document.createElement('span')
    title.className = 'vgroup-title'
    const count = document.createElement('span')
    count.className = 'vgroup-count'
    head.append(title, count)
    wrap.appendChild(head)
    this.root.appendChild(wrap)

    const slot: Slot = { records: [], body: null as never, wrap, title, titleSig: '', count }
    slot.body = this.deps.makeBody(() => slot.records)
    wrap.appendChild(slot.body.root)
    this.slots.set(b.id, slot)
    return slot
  }
}
