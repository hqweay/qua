/**
 * **快速筛选**：chips 状态、判定、候选，以及它与条件语言的双向投影。
 *
 * ## 不造新机制：chips 是「条件」的另一个编辑档
 *
 * chips 的状态按**条件语言的形状**存——页是 `{up:{is:页 id}}`、标签是 `{tag:标签块 id}`、
 * 正文引用是 `{ref:{to,kind:['inline']}}`、属性是 `{prop:{id,empty:false}}`；
 * 排除列包一层「非」。它就是「这一屏按什么选」的另一种画法，不是第二套过滤：
 * 摘一颗 chip ＝ 删一个条件节点；`quickFilterNode` 是这份状态的**全路径投影**，
 * `chipsOfFilter` 是它的**逆**（认得出的形状原样读回来，认不出返回 `null`）。
 * 两个方向都只有一个落点，所以「chips 改的」与「条件树改的」永远是同一份答案。
 *
 * ## 三条语义（三个面共用一条）
 *
 *   · **包含列之间是「且」**：再点一颗是**收窄**，不是并集。用户的动作是「再筛一刀」，
 *     所以候选上的计数会随选择变小——那是「再筛一刀还剩几行」，正是这次手势要回答的。
 *   · **排除列之间也是「且」**（都不许命中）；
 *   · **排除藏的是「这一块 ＋ 它的子树」**：块级大纲里，一条被排除的块带着它的孩子
 *     一起消失（孩子属于它）。判定 = 「自己或任一祖先命中」，在记录面上就是
 *     `path` 命中——同一个判据，两处行形状不同但答案一致。
 *   · **两列同时有值时先藏后留**：排除优先。
 *
 * ## 判定读**行自己的事实**
 *
 * 一行要回答的是：祖先链上有没有这个页、自己带没带这个标签／正文引用／有值的栏。
 * `QuickFilterRow` 把这些事实现给出来，所以同一份判定能喂给记录面与编辑器面。
 * 中心大纲的正式路径走**既有查询引擎**（`kb.query`），这里保留同一个窄谓词给记录
 * 与测试——条件语义仍然只有求值器那一份，chip 只是它的投影。
 *
 * ⚠️ **标签 chip 存的是标签块 id**：条件语言的 `{tag}` 按 id 解析（与 `{prop}` 同一条
 *    「键是 id」纪律）⇒ 投影出去的节点可以直接求值；显示名一律现解析。
 *    标签**改名**不再影响任何存下来的条件或 chip。
 */
import { displayTextOf } from '../identity/alias.ts'
import { hasList, type Block } from '../model/model.ts'
import type { RowVerdict } from '../model/tree.ts'
import { refRunsOf } from '../model/runs.ts'
import { isEngineProp } from '../props/fields.ts'
import { readField, type FieldTable } from '../props/props.ts'
import type { QueryNode } from '../query/query.ts'

/**
 * 一颗 chip：条件语言里的一个原子。
 *
 * 四族都是**同一份条件语言**的子集，不是四套过滤：
 *   · `up` —— 祖先链上有这个块（页／被引用块）；
 *   · `tag` —— 行块带着这条归属边；
 *   · `ref` —— 行块的正文引用了这个目标（日期引用也是它）；
 *   · `prop` —— 行块的这一栏有值（「所有任务」＝任务状态有值）。
 */
export type QuickFilterAtom =
  | { up: { is: string } }
  | { tag: string }
  | { ref: { to: string; kind: readonly ['inline'] } }
  | { prop: { id: string; empty: false } }

/** 快速筛选的状态：两列 chips（包含／排除），按条件语言的原子存 */
export interface QuickFilterState {
  include: QuickFilterAtom[]
  remove: QuickFilterAtom[]
}

/** 空 chips＝无筛选：判定原样放行（当初始值用） */
export const EMPTY_QUICK_FILTER: QuickFilterState = { include: [], remove: [] }

/**
 * 判定一行要读的事实。
 *
 * `ViewRecord` 结构满足它（记录面直接用）；编辑器的一行现造（见 `ui/chrome/center-filter`）。
 * `block` 是行块本身（引用与属性问的是它自己的正文／值）；`fields` 只在判 `prop` 时需要，
 * 同一批记录共享一份字段表。
 */
export interface QuickFilterRow {
  block: Block
  path: readonly Block[]
  tags: readonly Block[]
  fields?: FieldTable
}

/** 一颗 chip 的目标 id（页／标签／引用目标／属性定义；显示名由调用方现解析） */
export function quickFilterAtomId(atom: QuickFilterAtom): string {
  if ('tag' in atom) return atom.tag
  if ('ref' in atom) return atom.ref.to
  if ('prop' in atom) return atom.prop.id
  return atom.up.is
}

/* ------------------------------------------------------------ 状态操作 */

/** 两个原子是不是同一颗 chip（结构相等；两态键不同，逐键比就够） */
export function sameQuickFilterAtom(a: QuickFilterAtom, b: QuickFilterAtom): boolean {
  if ('up' in a && 'up' in b) return a.up.is === b.up.is
  if ('tag' in a && 'tag' in b) return a.tag === b.tag
  if ('ref' in a && 'ref' in b) return a.ref.to === b.ref.to
  if ('prop' in a && 'prop' in b) return a.prop.id === b.prop.id
  return false
}

/**
 * 加一颗 chip（**纯函数**：不改入参，真变了才返回新状态）。
 *
 * 已在目标列 ⇒ `null`（没有变化，调用方不必重画）；在另一列 ⇒ **挪列**——
 * 「Shift+点」是改手势，不是同时加两颗：同一个原子同时出现在「且」与「非」里
 * 会互相抵消，条件语言的读法里就不该有这个状态。
 */
export function quickFilterAdd(
  state: QuickFilterState,
  atom: QuickFilterAtom,
  to: 'include' | 'remove',
): QuickFilterState | null {
  const target = state[to]
  if (target.some((a) => sameQuickFilterAtom(a, atom))) return null
  const drop = (list: readonly QuickFilterAtom[]): QuickFilterAtom[] =>
    list.filter((a) => !sameQuickFilterAtom(a, atom))
  if (to === 'include') return { include: [...target, atom], remove: drop(state.remove) }
  return { include: drop(state.include), remove: [...target, atom] }
}

/** 摘一颗 chip（＝删掉那个条件节点）；本来就不在 ⇒ `null`（没有变化） */
export function quickFilterDrop(state: QuickFilterState, atom: QuickFilterAtom): QuickFilterState | null {
  const include = state.include.filter((a) => !sameQuickFilterAtom(a, atom))
  const remove = state.remove.filter((a) => !sameQuickFilterAtom(a, atom))
  if (include.length === state.include.length && remove.length === state.remove.length) return null
  return { include, remove }
}

/** 这份状态有没有在筛（两列都空＝没有） */
export function quickFilterActive(state: QuickFilterState): boolean {
  return state.include.length > 0 || state.remove.length > 0
}

/* ------------------------------------------------------------ 判定 */

/**
 * 一颗 chip 对一行的**自身**命中不命中（不含「祖先被排除」那条——那是 `quickFilterVerdict`）。
 *
 * 祖先链读记录里已带着的那条（与求值器的可见树是同一条父链，不含自己）；
 * 标签读行块自己的归属边（`_tags`），**不含**经由下级标签的「算作」——
 * 那是成员栏的口径，不是「这块带着什么标签」的口径。
 *
 * 引用与属性读**行块自己**：引用只认正文里的 `[[ ]]`（`kind:'inline'`），属性走
 * `readField` 的同一条「有没有这一栏」口径（与 `{prop:{empty:false}}` 同答）。
 */
export function quickFilterAtomMatches(atom: QuickFilterAtom, row: QuickFilterRow): boolean {
  if ('up' in atom) return row.path.some((p) => p.id === atom.up.is)
  if ('tag' in atom) return row.tags.some((t) => t.id === atom.tag)
  if ('ref' in atom) return refRunsOf(row.block.content).some((r) => r.to === atom.ref.to)
  const table = row.fields
  if (table) return !isEmptyValue(readField(row.block, atom.prop.id, table).value)
  return !isEmptyValue(row.block.props?.[atom.prop.id])
}

/** 值与查询的 `empty` 算子同一口径（缺省／空串／空数组＝空） */
function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true
  return Array.isArray(v) && v.length === 0
}

/** 一行在这一份状态下的三态：与行遍历的三态是同一份（`RowVerdict`） */
export type QuickFilterVerdict = RowVerdict

/**
 * 一行该不该留下。
 *
 * 判定顺序是语义，不是实现细节：**先看排除**（自己命中即去掉，连同子树），
 * 再要求包含列**全部**命中（且）。包含列为空 ⇒ 不因包含去掉任何行。
 */
export function quickFilterVerdict(state: QuickFilterState, row: QuickFilterRow): QuickFilterVerdict {
  // 排除：命中自身即去掉。祖先被排除的那条由行遍历负责（子树连带），不在这里追加——
  // 记录面本身没有嵌套，编辑器面由 `filterVisibleRows` 一次走完。
  if (state.remove.some((a) => quickFilterAtomMatches(a, row))) return 'drop'
  /**
   * **只有排除时其余全留**：`neutral` 在行遍历里是「靠命中后代才留下」，
   * 只排除的那一份没有任何「命中」行 —— 返回 neutral 会把整屏筛成空白。
   */
  if (state.include.length === 0) return 'keep'
  return state.include.every((a) => quickFilterAtomMatches(a, row)) ? 'keep' : 'neutral'
}

/**
 * 把 chips 状态用到一串记录上（派生面／查询结果的记录面）。
 *
 * 返回**新数组**，不改造入参的行；空 chips 时原样返回同一引用——
 * 「没筛」是调用方能一眼确认的事实，不是「筛了一遍恰好全过」。
 */
export function applyQuickFilter<R extends QuickFilterRow>(records: readonly R[], state: QuickFilterState): R[] {
  if (!quickFilterActive(state)) return records as R[]
  /**
   * 记录面**没有嵌套**：没有「留作上下文的祖先」这回事。
   * `neutral`（不命中包含列）在这一面就是不留——`keep` 才是答案。
   */
  return records.filter((r) => quickFilterVerdict(state, r) === 'keep')
}

/* ------------------------------------------------------------ 与条件语言互转 */

/**
 * 包含列的条件投影（空 ⇒ `null`）。**排除列不在里面**：排除在行遍历里要
 * 「自己或任一祖先命中 ⇒ 连子树藏掉」，那需要一份单独的集合。
 */
export function quickFilterIncludeNode(state: QuickFilterState): QueryNode | null {
  if (state.include.length === 0) return null
  return state.include.length === 1 ? state.include[0]! : { all: [...state.include] }
}

/**
 * 排除列的条件投影（空 ⇒ `null`）。一条排除＝命中即去掉；多条之间是「任一命中」，
 * 所以投影成 `any`。**不带 `not`**：调用方拿它求「被排除的块集合」，再按祖先链连坐。
 */
export function quickFilterRemoveNode(state: QuickFilterState): QueryNode | null {
  if (state.remove.length === 0) return null
  return state.remove.length === 1 ? state.remove[0]! : { any: [...state.remove] }
}

/**
 * chips 状态的**条件语言投影**（同一份条件的全路径读法；空 ⇒ `null`＝没有条件）。
 *
 * 包含列之间是「且」；排除是「自己或任一祖先命中 ⇒ 去掉」——这正是
 * 「藏掉这一块连同子树」，与 `quickFilterVerdict` ＋ 行遍历逐字对应。
 */
export function quickFilterNode(state: QuickFilterState): QueryNode | null {
  const parts: QueryNode[] = []
  for (const atom of state.include) parts.push(atom)
  for (const atom of state.remove) parts.push({ not: atom })
  if (parts.length === 0) return null
  if (parts.length === 1) return parts[0]!
  return { all: parts }
}

/** 一颗 chip 的形状（认不出返回 null）——只认我们投影出去的那几种 */
function atomOfNode(node: QueryNode): QuickFilterAtom | null {
  if ('up' in node) {
    const inner = node.up
    return 'is' in inner && typeof inner.is === 'string' ? { up: { is: inner.is } } : null
  }
  if ('tag' in node && typeof node.tag === 'string') return { tag: node.tag }
  if ('ref' in node && typeof node.ref === 'object' && node.ref !== null) {
    const ref = node.ref as { to?: unknown; kind?: unknown }
    const kinds = typeof ref.kind === 'string' ? [ref.kind] : ref.kind
    if (typeof ref.to !== 'string' || ref.to === '') return null
    if (!Array.isArray(kinds) || kinds.length !== 1 || kinds[0] !== 'inline') return null
    return { ref: { to: ref.to, kind: ['inline'] } }
  }
  if ('prop' in node && typeof node.prop === 'object' && node.prop !== null) {
    const prop = node.prop as Record<string, unknown>
    const keys = Object.keys(prop)
    if (keys.some((k) => k !== 'id' && k !== 'empty')) return null
    if (typeof prop['id'] !== 'string' || prop['id'] === '') return null
    if (prop['empty'] !== false) return null
    return { prop: { id: prop['id'], empty: false } }
  }
  return null
}

/**
 * 一颗排除 chip 的形状：`{not: atom}`（我们唯一的写法）。
 *
 * 「连同子树」不是条件的一部分，而是**画法**：行遍历遇到 `drop` 之后
 * 更深的那几行一律不画（`filterVisibleRows`）。写进条件就需要「自己或祖先命中」，
 * 那在扁平的结果集里没有对应物——同一份条件在两张面上会给出两个答案。
 */
function removedAtomOfNode(node: QueryNode): QuickFilterAtom | null {
  if (!('not' in node)) return null
  return atomOfNode(node.not)
}

/**
 * **条件 → chips**（`quickFilterNode` 的逆）：认得出就原样读回来，认不出返回 `null`。
 *
 * 「认得出」的判据是形状**完全等于**我们投影出去的那几种——多一个键、少一层包装都算
 * 不认得。这样「chips 是这份 filter 的一个画法」才有意义：读者看到 chips，就知道
 * 编辑它落回的正是同一份条件；认不出的形状由摘要 chip 说实话（不静默画错）。
 */
export function chipsOfFilter(node: QueryNode | null | undefined): QuickFilterState | null {
  if (!node) return { include: [], remove: [] }
  const items: readonly QueryNode[] = 'all' in node ? node.all : [node]
  const include: QuickFilterAtom[] = []
  const remove: QuickFilterAtom[] = []
  for (const item of items) {
    const atom = atomOfNode(item)
    if (atom) {
      include.push(atom)
      continue
    }
    const removed = removedAtomOfNode(item)
    if (removed) {
      remove.push(removed)
      continue
    }
    return null
  }
  return { include, remove }
}

/* ------------------------------------------------------------ 候选 */

/** 一颗候选 chip：条件原子 ＋ 显示名 ＋ 这一批记录里的命中数 */
export interface QuickFilterCandidate {
  atom: QuickFilterAtom
  /** 显示名（页／标签／引用目标／属性定义都由调用方现解析） */
  label: string
  /** 这一批记录里命中这个条件的行数 */
  count: number
}

/** 候选的四个分组（顺序就是面板里的分组顺序） */
export interface QuickFilterCandidates {
  pages: QuickFilterCandidate[]
  tags: QuickFilterCandidate[]
  refs: QuickFilterCandidate[]
  fields: QuickFilterCandidate[]
}

/**
 * 候选从哪来：页／标签从**位置事实**现收；引用与属性要调用方给解析面。
 *
 * - `labelOfId`：id → 显示名（引用目标；属性定义也能用）。返回空串 ⇒ 这一族不产候选。
 * - `isTagTarget`：目标是不是标签类。`#名` 指向标签时是分类提及、不是正文引用，跳过。
 * - `fields`：判“有值”要同一份字段表；不给 ⇒ 不产属性候选。
 */
export interface QuickFilterCandidateOptions {
  labelOfId?: (id: string) => string
  isTagTarget?: (id: string) => boolean
  fields?: { table: FieldTable; labelOf?: (id: string) => string }
}

/**
 * 候选 chips：这批记录里**出现过的**页、标签、引用目标与属性，各带计数。
 *
 * 页＝祖先链上有 `page` 露面的块（行住在哪一页）；标签＝行块自己的归属边；
 * 引用＝行块正文里的 `[[ ]]`（日期引用也在这一族）；属性＝行块上**有值**的栏。
 *
 * ⚠️ **计数是「这一批记录里有多少行带它」，不是「叠上其它 chip 之后还剩几行」**：
 *    后者随手势变，前者是这份材料的稳定事实，也是「摘掉一颗一切回来」的参照。
 *    有的实现把计数算成「叠上其它 chip 之后还剩几行」——那份数字会随手势跳；
 *    我们取稳定值：同一颗 chip 上的数字不该在它自己没动的时候变。
 */
export function quickFilterCandidates(
  records: readonly QuickFilterRow[],
  opts: QuickFilterCandidateOptions = {},
): QuickFilterCandidates {
  const pages = new Map<string, { block: Block; count: number }>()
  const tags = new Map<string, { block: Block; count: number }>()
  /** 引用与属性只有「名字＋计数」，目标块未必在这批记录里 */
  const refs = new Map<string, { label: string; count: number }>()
  const fields = new Map<string, { label: string; count: number }>()

  const refLabel = opts.labelOfId
  const fieldLabel = opts.fields?.labelOf ?? opts.labelOfId
  const fieldIds = opts.fields
    ? [...opts.fields.table.kinds.keys()].filter((id) => !isEngineProp(id))
    : []
  const fieldTable = opts.fields?.table

  for (const r of records) {
    for (const p of r.path) {
      if (!hasList(p, 'page')) continue
      const acc = pages.get(p.id)
      if (acc) acc.count += 1
      else pages.set(p.id, { block: p, count: 1 })
    }
    for (const t of r.tags) {
      const acc = tags.get(t.id)
      if (acc) acc.count += 1
      else tags.set(t.id, { block: t, count: 1 })
    }
    if (refLabel) {
      const seen = new Set<string>()
      for (const run of refRunsOf(r.block.content)) {
        const to = run.to
        if (!to || seen.has(to)) continue
        seen.add(to)
        // `#名` 指向标签类是分类提及（tagMention），不是 `kind:'inline'` 的正文引用
        if (run.flavor === '#' && opts.isTagTarget?.(to)) continue
        // 这一行自己带着的标签 / 祖先链上的页已有各自的分组，不重复进引用组
        if (r.tags.some((t) => t.id === to)) continue
        if (r.path.some((p) => p.id === to)) continue
        const label = refLabel(to)
        if (label === '') continue
        const acc = refs.get(to)
        if (acc) acc.count += 1
        else refs.set(to, { label, count: 1 })
      }
    }
    if (fieldTable && fieldLabel) {
      for (const id of fieldIds) {
        const { value } = readField(r.block, id, fieldTable)
        if (isEmptyValue(value)) continue
        const acc = fields.get(id)
        if (acc) acc.count += 1
        else {
          const label = fieldLabel(id)
          if (label === '') continue
          fields.set(id, { label, count: 1 })
        }
      }
    }
  }

  const blockOut = (
    m: Map<string, { block: Block; count: number }>,
    atomOf: (block: Block) => QuickFilterAtom,
  ): QuickFilterCandidate[] =>
    [...m.values()]
      .map((acc) => ({
        atom: atomOf(acc.block),
        label: displayTextOf(acc.block) || acc.block.id.slice(-4),
        count: acc.count,
      }))
      .sort((a, b) => b.count - a.count)

  const plainOut = (
    m: Map<string, { label: string; count: number }>,
    atomOf: (id: string) => QuickFilterAtom,
  ): QuickFilterCandidate[] =>
    [...m.entries()]
      .map(([id, acc]) => ({ atom: atomOf(id), label: acc.label, count: acc.count }))
      .sort((a, b) => b.count - a.count)

  return {
    pages: blockOut(pages, (b) => ({ up: { is: b.id } })),
    tags: blockOut(tags, (b) => ({ tag: b.id })),
    refs: plainOut(refs, (to) => ({ ref: { to, kind: ['inline'] } })),
    fields: plainOut(fields, (id) => ({ prop: { id, empty: false } })),
  }
}
