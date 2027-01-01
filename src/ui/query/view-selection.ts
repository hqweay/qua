/**
 * **一个视图实例的选择态**：显式 id 集 ＋ 锚点。
 *
 * 三条判据（与「查询结果不是行，是身份集」同源）：
 *   · **目标是块 id，不是 DOM 行**。表格窗口化、大纲折叠、分页装载都只改变「看得见
 *     多少行」；选中集在它们之外活着，滚动与重画不会丢。
 *   · **选中集是一个快照**。批量动作在执行那一刻问 `idsNow()`，之后刷新/重算不改
 *     这一次的目标——「按下去时选的是谁」只有一个答案。
 *   · **行序由渲染器给**。Shift 连选必须按用户看见的顺序（表格排序、卡片网格），
 *     所以 `extendTo`／`selectAll` 都收一份当前 order，而不是这一层自己猜。
 *
 * 选择态**不进 KB、不进撤销**：它是「此刻对谁做事」，不是内容。
 */
import type { SelectionGroup } from '../views/grouping.ts'

export class ViewSelection {
  private ids = new Set<string>()
  private anchor: { id: string; group: string | undefined } | null = null
  /**
   * 在不在批量选择里。不能用「选中数 > 0」代替：刚进来时一条都没选，
   * 点结果却已经是「选它」而不是「打开它」。
   */
  private on = false
  private readonly onChange: () => void

  constructor(onChange: () => void) {
    this.onChange = onChange
  }

  get picking(): boolean {
    return this.on
  }

  /** 进入批量选择（还没选任何一条） */
  begin(): void {
    if (this.on) return
    this.on = true
    this.onChange()
  }

  has(id: string): boolean {
    return this.ids.has(id)
  }

  get size(): number {
    return this.ids.size
  }

  /** 执行批量动作时取的**那一刻**目标集（顺序＝进入选中的顺序，模型写不依赖它） */
  idsNow(): string[] {
    return [...this.ids]
  }

  private setAnchor(id: string | undefined, group?: string): void {
    this.anchor = id === undefined ? null : { id, group }
  }

  /** 单击行：选中/取消；锚点跟到这一行 */
  toggle(id: string, group?: string): void {
    if (this.ids.has(id)) this.ids.delete(id)
    else this.ids.add(id)
    this.on = true
    this.setAnchor(id, group)
    this.onChange()
  }

  /** 点一行（`extend` ＝ Shift 连选）：表格/卡片/大纲共用这一条 */
  pick(id: string, extend: boolean, order: readonly string[], group?: SelectionGroup): void {
    if (extend) this.extendTo(id, order, group)
    else this.toggle(id, group?.key)
  }

  /** Shift 连选：从锚点到 `id` 的可见区间；没有锚点就退化成单击 */
  extendTo(id: string, order: readonly string[], group?: SelectionGroup): void {
    const from = this.anchor
    let range = from?.group === undefined ? undefined : group?.range(from.group, from.id, id)
    if (!range) {
      const i = from === null ? -1 : order.indexOf(from.id)
      const j = order.indexOf(id)
      if (i < 0 || j < 0) {
        this.toggle(id, group?.key)
        return
      }
      range = order.slice(Math.min(i, j), Math.max(i, j) + 1)
    }
    for (const row of range) this.ids.add(row)
    this.on = true
    this.onChange()
  }

  /** 表头三态：全选当前 order；再点一次由调用方判「全选 ⇒ 清空」 */
  selectAll(order: readonly string[]): void {
    this.ids = new Set(order)
    this.on = true
    this.setAnchor(order[0])
    this.onChange()
  }

  /** 一条都不选，但还留在批量选择里 */
  dropAll(): void {
    this.ids.clear()
    this.anchor = null
    this.onChange()
  }

  /** 清空并退出批量选择 */
  clear(): void {
    if (!this.on && this.ids.size === 0 && this.anchor === null) return
    this.on = false
    this.ids.clear()
    this.anchor = null
    this.onChange()
  }

  /**
   * 大纲块选区是**另一台编辑器**的真相：它每次变化把可见行 id 推过来。
   * 集合没变就不回调（光标每动一次都会走这里，没必要重画批量条）。
   */
  setFromEditor(ids: readonly string[]): void {
    const next = new Set(ids)
    if (next.size === this.ids.size && [...next].every((id) => this.ids.has(id))) return
    this.ids = next
    this.on = next.size > 0
    this.setAnchor(ids[0])
    this.onChange()
  }

  /** 结果集/翻页/切视图之后：选中的人没了的就摘掉；返回是否真的变了 */
  prune(valid: ReadonlySet<string>): boolean {
    let changed = false
    for (const id of [...this.ids]) {
      if (!valid.has(id)) {
        this.ids.delete(id)
        changed = true
      }
    }
    // 结果空了就没有东西可选：别留一条「点一条，选一条」对着空白
    if (valid.size === 0 && this.on && !changed) {
      this.clear()
      return true
    }
    if (changed) {
      // 选中的都没了：没有目标的批量条留着也没用
      if (this.ids.size === 0) this.on = false
      if (this.anchor !== null && !this.ids.has(this.anchor.id)) this.setAnchor(this.ids.values().next().value)
      this.onChange()
    }
    return changed
  }

  allOf(order: readonly string[]): boolean {
    return order.length > 0 && order.every((id) => this.ids.has(id))
  }

  someOf(order: readonly string[]): boolean {
    return order.some((id) => this.ids.has(id))
  }
}
