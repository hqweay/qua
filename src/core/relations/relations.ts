/**
 * **关系边**：一张可重建的派生表，回答「谁指向谁／谁归谁／谁提到谁」。
 *
 * 关系不是块：它不落盘、不进森林、不进 undo／同步。唯一真相仍是块内容与属性槽，
 * 这里只是把三处分散的读路径（正文 ref run、`_tags`、属性里的 `ref` 值、`_embed`…）
 * 收成**一份带 kind 的边表**，避免「同一个问题有多个答案」。
 *
 * 为什么 kind 必须显式：块 id 出现在很多槽里，但语义不同 ——
 * `[[名]]`是引用、`_tags`是归类、`Author`属性是属性引用、`_embed`是露面、
 * `_items`是收藏、`_belongsTo`是归属。按形状猜「凡是一个块 id 就是引用」会把
 * 这些关系混成一锅，且不报错。
 */
import { hasList, isPropDefBlock, type Block } from '../model/model.ts'
import { refRunsOf } from '../model/runs.ts'
import { tagIdsOf } from '../identity/tags.ts'
import { propKindOf, type PropKind } from '../props/props.ts'
import { canonicalEmbedRef, readEmbed } from '../views/embed.ts'
import { parentIdsOf } from './hierarchy.ts'
import { annotatesPairsOf } from './annotates.ts'
import { citeTargetOf } from './cite.ts'
import { walkForest } from '../model/walk.ts'

/**
 * 关系种类。
 *
 * | kind | 从哪来 | 回答 |
 * |---|---|---|
 * | `inline` | 正文里无 flavor 的 ref run；或 flavor `#` 但目标**不是标签类**（记录＝实例胶囊、普通块） | 谁在正文里引用了我 |
 * | `property` | 用户属性定义 `kind:'ref'` 的值 | 哪个属性指向我 |
 * | `embed` | `_embed.block` | 谁把我露在别处 |
 * | `tag` | `_tags` | 谁归我管 |
 * | `tagMention` | 正文里 `flavor:'tag'` 的显式行内标签（不看目标身份）或 `flavor:'#'` 且目标是标签类的 ref run | 谁在正文里用行内标签指向我 |
 * | `belongsTo` | `_belongsTo` | 谁归在谁下面 |
 * | `annotates` | `_annotates`（备注块的指向槽） | 谁在评论我的一段 |
 * | `cites` | `_cite.block`（摘录块的出处槽） | 谁把我摘出来／引用了 |
 * | `item` | `_items` | 谁把我收进集合 |
 */
export type RelationKind =
  | 'inline'
  | 'property'
  | 'embed'
  | 'tag'
  | 'tagMention'
  | 'belongsTo'
  | 'annotates'
  | 'cites'

/**
 * 「引用」收五类：正文引用、属性引用、露面指针、**行内标签**（指向标签类的 `#名`）、
 * **摘录**（`_cite.block` 指向书）。
 * 行内标签有指向边、点击跳目标、改名跟随，符合术语表「引用＝有指向边的出现」；
 * 它的**分类语义**由 `{tag}` 另答，不影响它作为引用被计数与查询。
 * 摘录同理：它是一条指向书的边；「它是从书里摘的」这层语义由出处 chip／阅读面另答。
 * 标签归属（`tag`）与备注（`annotates`）是另外两种事实，不是引用。
 */
export type RefKind = Extract<RelationKind, 'inline' | 'property' | 'embed' | 'tagMention' | 'cites'>

export const REFERENCE_KINDS: readonly RefKind[] = ['inline', 'property', 'embed', 'tagMention', 'cites']

export function isRefKind(v: unknown): v is RefKind {
  return v === 'inline' || v === 'property' || v === 'embed' || v === 'tagMention' || v === 'cites'
}

/** 一个边对象。同一 `(from,to,kind,propId,view,pos)` 只出现一次；`inline` 用 `count` 记次数。 */
export interface RelationEdge {
  from: string
  to: string
  kind: RelationKind
  /** `property`：字段定义块 id；`annotates`：被标注区间锚（anno）的 id——同宿主多区间靠它消歧 */
  propId?: string
  /** `inline`／`tagMention`：同一源块里出现几次 */
  count?: number
  /** `embed`：这次露面选的视图（`''`／`'outline'`／视图 id） */
  view?: string
  /** `item`：它在这一格里的位置 */
  pos?: number
}

/** 稳定排序用：同一条边在两条路径（全量／增量）里必须得到同一个串。 */
export function relationEdgeKey(e: RelationEdge): string {
  return [
    e.to,
    e.from,
    e.kind,
    e.propId ?? '',
    e.view ?? '',
    e.pos === undefined ? '' : String(e.pos),
    e.count === undefined ? '' : String(e.count),
  ].join('\u0001')
}

/**
 * 一块上的全部出向关系（纯函数；`propKinds`／`tagClass` 由调用方一次建好，避免每块扫全库）。
 *
 * `tagClass` 是「目标 id → 是不是标签类」的集合（`collectTagClassIds` 的产物）：
 * 行内 `#名` 的语义**由目标身份决定**，不由 run 的显示风味决定 —— 指向标签类的那一枚
 * 是分类提及（tagMention），指向记录／普通块的那一枚是指向具体目标的引用（inline）。
 * 渲染层按同一份目标身份分流三种呈现（`refKindOf`），这里不另认一遍。目标不在集合里
 * （含目标已退场的 dangling）一律 inline；集合变化时由调用方全量重算边。
 *
 * `annoHosts` 是「anno id → 宿主块」的反查表：`to` 可以指向 anno，但边的 `to`
 * 必须是块 id —— 在**边生成处**归一化一次，下游的反链／入向计数／`{ref}` 查询
 * 就都不必认识 anno。不传这张表时行为与从前完全一致。
 */
export function relationEdgesOfBlock(
  block: Block,
  propKinds: ReadonlyMap<string, PropKind>,
  tagClass: ReadonlySet<string>,
  annoHosts?: ReadonlyMap<string, { hostId: string }>,
  find?: (id: string) => Block | undefined,
): RelationEdge[] {
  const out: RelationEdge[] = []
  const inline = new Map<string, number>()
  const tagMention = new Map<string, number>()
  for (const r of refRunsOf(block.content)) {
    if (!r.to) continue
    if (r.flavor === 'tag' || (r.flavor === '#' && tagClass.has(r.to))) {
      tagMention.set(r.to, (tagMention.get(r.to) ?? 0) + 1)
      continue
    }
    const to = annoHosts?.get(r.to)?.hostId ?? r.to
    inline.set(to, (inline.get(to) ?? 0) + 1)
  }
  for (const [to, count] of inline) out.push({ from: block.id, to, kind: 'inline', count })
  for (const [to, count] of tagMention) out.push({ from: block.id, to, kind: 'tagMention', count })

  for (const tagId of tagIdsOf(block)) out.push({ from: block.id, to: tagId, kind: 'tag' })

  for (const [propId, value] of Object.entries(block.props ?? {})) {
    if (propKinds.get(propId) !== 'ref') continue
    if (typeof value !== 'string' || value === '') continue
    out.push({ from: block.id, to: value, kind: 'property', propId })
  }

  const embed = readEmbed(block)
  if (embed) {
    // 露面是一条指向源的边：镜像的镜像收到最终源，与显示/菜单/预取同一份解析
    const resolved = find ? canonicalEmbedRef(embed, find) : embed
    out.push({ from: block.id, to: resolved.block, kind: 'embed', view: resolved.view })
  }

  for (const parentId of parentIdsOf(block)) out.push({ from: block.id, to: parentId, kind: 'belongsTo' })

  // 备注边：一对一条。同宿主多区间靠 propId＝anno id 消歧，边的唯一键才不互踩。
  for (const pair of annotatesPairsOf(block)) {
    out.push({ from: block.id, to: pair.block, kind: 'annotates', propId: pair.anno })
  }

  // 摘录边：一条摘录 → 它引的那本书。跨页位置住 `_cite.locator`，边只记「谁指向谁」。
  const citeTo = citeTargetOf(block)
  if (citeTo) out.push({ from: block.id, to: citeTo, kind: 'cites' })
  return out
}

/** 森林里**可见**块的属性定义 kind 表（全量路径与增量路径共用这一份口径） */
export function collectPropKinds(forest: readonly Block[]): Map<string, PropKind> {
  const out = new Map<string, PropKind>()
  walkForest(forest, (x) => {
    if (isPropDefBlock(x)) out.set(x.id, propKindOf(x))
  })
  return out
}

/**
 * 森林里**可见**的标签类块 id 集（行内 `#名` 分类判据的同一份上游，与 `refKindOf` 的
 * `hasList(b,'tag')` 同一读法）。集合只在建/删标签、同名块被收编时变 —— 低频动作，
 * 调用方在变化时全量重算关系边，不必逐边追踪。
 */
export function collectTagClassIds(forest: readonly Block[]): Set<string> {
  const out = new Set<string>()
  walkForest(forest, (b) => {
    if (hasList(b, 'tag')) out.add(b.id)
  })
  return out
}

/** 一份森林的关系边（先收定义 kind 与标签类，再收边：定义块可能住在后面的顶层根里） */
export function relationEdgesOfForest(forest: readonly Block[]): {
  edges: RelationEdge[]
  propKinds: Map<string, PropKind>
} {
  const propKinds = collectPropKinds(forest)
  const tagClass = collectTagClassIds(forest)
  const byId = new Map<string, Block>()
  walkForest(forest, (b) => { byId.set(b.id, b) }, { includeDeleted: true })
  const find = (id: string): Block | undefined => byId.get(id)
  const edges: RelationEdge[] = []
  walkForest(forest, (b) => {
    edges.push(...relationEdgesOfBlock(b, propKinds, tagClass, undefined, find))
  })
  return { edges, propKinds }
}

/**
 * 一组**出向边**按引用目标聚合的次数（只认 `REFERENCE_KINDS`）。
 *
 * 事务出口拿改前/改后的 `Index.outgoing` 两侧各算一次、比出差异，就知道
 * 哪些目标的入向计数变了。这是「哪个角标该重画」的唯一判据，不依赖写路径自己上报。
 */
export function refTargetCountsOfEdges(edges: readonly RelationEdge[] | undefined): Map<string, number> {
  const out = new Map<string, number>()
  if (!edges) return out
  for (const e of edges) {
    if (!isRefKind(e.kind)) continue
    out.set(e.to, (out.get(e.to) ?? 0) + (e.count ?? 1))
  }
  return out
}

/** 两次「目标 → 次数」的差异：新增、删除、同目标次数变化都算目标变了 */
export function changedRefTargets(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): string[] {
  const changed = new Set<string>()
  for (const [to, n] of before) if ((after.get(to) ?? 0) !== n) changed.add(to)
  for (const [to, n] of after) if ((before.get(to) ?? 0) !== n) changed.add(to)
  return [...changed]
}
