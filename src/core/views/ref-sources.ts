/**
 * 引用数的**唯一读法**：从入向关系边聚合出「几次 / 几个来源 / 每来源几次」。
 *
 * 只认 `REFERENCE_KINDS`（inline／property／embed／tagMention）这四类：标签归属与备注是另外两种
 * 关系，不进反链 —— 与 `mount.ts:refRecords` 同一份口径，别在别处再写一遍过滤器。
 *
 * 两个数字不是一回事，也不许互相代替：
 *   · `total`   ＝ Σ count，回答「改这一块会波及几处」—— 写前预警，行尾徽标显示它；
 *   · `sources` ＝ 去重后的来源块数，回答「哪几个块引用了我」—— 列表的行数。
 * 同一个来源块引两次时 total=2、sources=1：列表那一行标「2 次」，加总与徽标对得上。
 * 把徽标改成「来源数」会丢掉「一处来源引了两次」这件事，把列表改成按次数拆行
 * 又会让「哪些块引用了我」变成一堆重复行 —— 所以两个数字都留着，由行上的次数对账。
 *
 * ⚠️ 派生的：不进 `props`、不落盘、不进撤销、不随复制带走。它是这一刻关系的事实，
 *    写进内容层就等于承认「复制一份可以短暂地不是真值」。
 */
import { isRefKind, type RefKind, type RelationEdge } from '../relations/relations.ts'
import { refRunsOf, type Content } from '../model/runs.ts'
import { DELETED_AT_PROP, type Block } from '../model/model.ts'
import type { PropKind } from '../props/props.ts'
import type { TouchedState, UndoCapture } from '../kb/scoped.ts'
import { canonicalViewRef, EMBED_PROP } from './embed.ts'

/** 一个来源块：它引用了宿主几次，以及经由哪几类关系 */
export interface RefSource {
  from: string
  count: number
  kinds: readonly RefKind[]
}

export interface RefSummary {
  /** 引用次数（Σ count）；0 ⇒ 不画徽标 */
  total: number
  /** 来源块数（按 `from` 去重） */
  sources: number
  /** 按次数降序、同次数按 id 字典序；`rows.length === sources` */
  rows: readonly RefSource[]
}

/**
 * 聚合一次入向边表。
 *
 * `count` 缺省按 1 算（`property`／`embed` 一条边就是一处；`inline` 用 count 记同块
 * 重复提及）。稳定序不用 `localeCompare`：不同 locale 下同一份数据会排出不同次序，
 * 重画一次行就跳一下。
 */
export function refSourcesOf(edges: readonly RelationEdge[]): RefSummary {
  const bySource = new Map<string, { count: number; kinds: Set<RefKind> }>()
  for (const e of edges) {
    if (!isRefKind(e.kind)) continue
    const acc = bySource.get(e.from) ?? { count: 0, kinds: new Set<RefKind>() }
    acc.count += e.count ?? 1
    acc.kinds.add(e.kind)
    bySource.set(e.from, acc)
  }
  const rows: RefSource[] = [...bySource].map(([from, a]) => ({
    from,
    count: a.count,
    kinds: [...a.kinds],
  }))
  rows.sort((a, b) => b.count - a.count || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
  let total = 0
  for (const r of rows) total += r.count
  return { total, sources: rows.length, rows }
}

/**
 * 一块的**出向引用**（目标 → 次数），从「块的内容 ＋ 属性」现算。
 *
 * 为什么需要它：事务出口之后，关系索引只剩**改后**这一侧；删掉的引用在改后表里
 * 已经没有目标，反查不出「刚才还指着谁」。撤销快照带着改前的 cells，用同一份
 * 引用口径重算两侧、比出差异，才知道哪些目标的角标要重画。
 *
 * 口径与 `relationEdgesOfBlock` 的引用部分一致：正文 run（inline／tagMention 都算）、
 * `ref` 属性值、`_embed` 露面；anno 引用在边生成处归一化到宿主块，这里同样归一化。
 * 标签归属／备注不是引用，不计入。
 */
export function refTargetCountsOfCells(
  cells: { content: Content; props: Block['props'] | undefined },
  propKinds: ReadonlyMap<string, PropKind>,
  annoHosts?: ReadonlyMap<string, { hostId: string }>,
): Map<string, number> {
  const out = new Map<string, number>()
  const add = (to: string): void => {
    out.set(to, (out.get(to) ?? 0) + 1)
  }
  for (const r of refRunsOf(cells.content)) {
    if (!r.to) continue
    add(annoHosts?.get(r.to)?.hostId ?? r.to)
  }
  for (const [propId, value] of Object.entries(cells.props ?? {})) {
    if (propKinds.get(propId) !== 'ref') continue
    if (typeof value === 'string' && value !== '') add(value)
  }
  const embed = canonicalViewRef(cells.props?.[EMBED_PROP])
  if (embed) add(embed.block)
  return out
}

/** 两次「目标 → 次数」的差异：新增、删除、同目标次数变化都算目标变了 */
export function changedRefTargets(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): string[] {
  const changed = new Set<string>()
  for (const [to, n] of before) if ((after.get(to) ?? 0) !== n) changed.add(to)
  for (const [to, n] of after) if ((before.get(to) ?? 0) !== n) changed.add(to)
  return [...changed]
}

/** 一侧撤销快照里的**可见**格；不存在／已软删都不算「这一刻在引用谁」 */
function visibleCells(state: TouchedState | undefined): { content: Content; props: Block['props'] } | null {
  if (!state?.present || !state.cells) return null
  if (state.cells.props?.[DELETED_AT_PROP] !== undefined) return null
  return { content: state.cells.content, props: state.cells.props }
}

/**
 * 一次事务（或撤销/重做条目）两侧比出来的**引用目标变化**。
 *
 * 改前那一侧只能从捕获里取：事务出口之后索引只剩改后边表，删掉的引用
 * 在改后表里已经没有目标，反查不出「刚才指着谁」。
 * 纯文本改动不发生目标差异 ⇒ 返回空数组，调用方可以据此不重画。
 */
export function refTargetsChangedByCapture(
  capture: UndoCapture,
  propKinds: ReadonlyMap<string, PropKind>,
  annoHosts?: ReadonlyMap<string, { hostId: string }>,
): string[] {
  const before = new Map(capture.before.map((s) => [s.id, s]))
  const after = new Map(capture.after.map((s) => [s.id, s]))
  const targets = new Set<string>()
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = visibleCells(before.get(id))
    const a = visibleCells(after.get(id))
    const bc = b ? refTargetCountsOfCells(b, propKinds, annoHosts) : new Map<string, number>()
    const ac = a ? refTargetCountsOfCells(a, propKinds, annoHosts) : new Map<string, number>()
    for (const to of changedRefTargets(bc, ac)) targets.add(to)
  }
  return [...targets]
}
