/**
 * **快速筛选**：chips 的投影/编辑、候选，以及行筛选拆分。命中判定只有查询引擎一份。
 *
 * ## 不造新机制：chips 是「条件」的另一个编辑档
 *
 * **状态本身是 `QueryNode`**（一棵条件树）；两列 chips 只是它在「根层是一串原子／非原子」
 * 时的紧凑画法。投影认得出就画 chips，认不出就画一句摘要并把编辑权交回条件树——
 * 所以「再加一种属性/算子」不需要动筛选器：它本来就是条件语言的一格。
 *
 * chips 的原子按**条件语言的形状**存——页是 `{up:{is:页 id}}`、标签是 `{tag:标签块 id}`、
 * 正文引用是 `{ref:{to,kind:['inline']}}`、行内标签是 `{ref:{to,kind:['tagMention']}}`、
 * 属性是 `{prop:{id,empty:false}}`、直接打的字是 `{text}`；标签有两颗 chip（归属 `{tag}` 与行内提及）各答一问，见候选处；
 * 排除列包一层「非」。摘一颗 chip ＝ 删一个条件节点；`quickFilterNode` 是这份状态的**全路径投影**，
 * `chipsOfFilter` 是它的**逆**（认得出的形状原样读回来，认不出返回 `null`）。
 * 两个方向都只有一个落点，所以「chips 改的」与「条件树改的」永远是同一份答案。
 * `filterAddAtom`／`filterDropAtom` 直接改任意树：复杂条件不被拆开，新 chip 追加到根 `all`。
 *
 * ## 语义（所有筛选面共用一条）
 *
 *   · **包含列之间可切「且／或」**：默认「且」（再点一颗是**收窄**，条件树根 `all`）；
 *     切到「或」时同一组包含 chips 投影成根 `any`（满足任一即可）。模式编码在条件树里，
 *     没有第二份状态：`{any:[...]}` 与 `{all:[{any:[...]}, {not:...}]}` 就是「或」的 canonical 形状。
 *   · **排除列之间也是「且」**（都不许命中）；
 *   · **排除藏的是「这一块 ＋ 它的子树」**：块级大纲里，一条被排除的块带着它的孩子
 *     一起消失（孩子属于它）。判定 = 「自己或任一祖先命中」，由 `quickFilterParts` 拆出
 *     根层「非原子」，再喂给行遍历。
 *   · **两列同时有值时先藏后留**：排除优先；「或」模式下＝满足任一包含且不满足排除。
 *
 * ## 判定不在这里
 *
 * 命中判定只有**查询引擎**一份（`kb.query`）。这里只做三件事：
 *   ① 从当前材料发现候选（页／标签／正文引用／有值属性）；
 *   ② 把任意条件树投影成 chips，或拆成行筛选的两份（`quickFilterParts`）；
 *   ③ 在任意树上增删一颗 chip（`filterAddAtom`／`filterDropAtom`），不拆原有结构。
 *
 * ⚠️ **标签 chip 存的是标签块 id**：条件语言的 `{tag}` 按 id 解析（与 `{prop}` 同一条
 *    「键是 id」纪律）⇒ 投影出去的节点可以直接求值；显示名一律现解析。
 *    标签**改名**不再影响任何存下来的条件或 chip。
 */
import { aliasLeaf, displayTextOf } from '../identity/alias.ts'
import { aliasesOf, hasList, type Block } from '../model/model.ts'
import { refEdgeIsTagMention } from '../model/ref-flavor.ts'
import { refRunsOf } from '../model/runs.ts'
import { isEngineProp, systemFieldOf } from '../props/fields.ts'
import { readField, type FieldTable, type PropKind } from '../props/props.ts'
import type { ContentMatch } from '../search/content-match.ts'
import { treeLeafCount, treeOfSpec } from '../query/query-tree.ts'
import { SELF, canonicalNode, type QueryNode } from '../query/query.ts'
import type { RefKind } from '../relations/relations.ts'

/**
 * 一颗 chip：条件语言里的一个原子。
 *
 * 四族都是**同一份条件语言**的子集，不是四套过滤：
 *   · `up` —— 祖先链上有这个块（页／被引用块）；也可以收窄成「祖先里有引用这个目标的块」；
 *   · `tag` —— 行块带着这条归属边（块标签）；
 *   · `ref` —— 行块的正文引用了这个目标（日期引用也是它）；kind 收窄到
 *     `tagMention` 时是**行内标签**（正文 `#名` 指名标签块）——与归属是两问：
 *     一个块可以只提不归、只归不提，两颗 chip 各答各的；
 *   · `prop` —— 行块的这一栏有值（「所有任务」＝任务状态有值）；
 *   · `text` —— 存量写法，只比正文；
 *   · `search` —— 用户直接打的字：在正文、标签、属性里找（检索文档）。
 */
export type QuickFilterAtom =
  | { up: { is: string } }
  | { up: { ref: { to: string; kind: readonly RefKind[] } } }
  | { tag: string }
  | { ref: { to: string; kind: readonly RefKind[] } }
  | { prop: { id: string; empty: false } }
  | { role: 'journal' }
  | { text: string }
  | { search: ContentMatch }

/** 包含条件之间的组合方式：`all`＝且（默认），`any`＝或 */
export type QuickFilterMode = 'all' | 'any'

/** 快速筛选的状态：两列 chips（包含／排除）＋ 包含之间的组合方式，按条件语言的原子存 */
export interface QuickFilterState {
  include: QuickFilterAtom[]
  remove: QuickFilterAtom[]
  mode: QuickFilterMode
}

/** 已保存的筛选预设：名字是用户的，条件是 canonical 条件树 */
export interface FilterPreset {
  id: string
  name: string
  where: QueryNode
}

/** 空 chips＝无筛选：判定原样放行（当初始值用；默认「且」） */
export const EMPTY_QUICK_FILTER: QuickFilterState = { include: [], remove: [], mode: 'all' }

/**
 * 判定候选要读的事实：行块本身 ＋ 祖先链 ＋ 自己的标签。
 *
 * `ViewRecord` 结构满足它（记录面直接用）；编辑器的一行现造（见 `ui/chrome/center-filter`）。
 * 真正的命中判定不在这里复写：中心/视图都交给查询引擎（`kb.query`），这里只负责发现候选。
 */
export interface QuickFilterRow {
  block: Block
  path: readonly Block[]
  tags: readonly Block[]
}

/** 一颗 chip 的目标 id（页／标签／引用目标／属性定义；显示名由调用方现解析） */
export function quickFilterAtomId(atom: QuickFilterAtom): string {
  if ('tag' in atom) return atom.tag
  if ('ref' in atom) return atom.ref.to
  if ('prop' in atom) return atom.prop.id
  if ('role' in atom) return atom.role
  if ('text' in atom) return atom.text
  if ('search' in atom) return atom.search.match
  return 'is' in atom.up ? atom.up.is : atom.up.ref.to
}

/** 用户直接打的那几个字；其余原子指向一块，返回 null（显示名按 id 现解析） */
export function quickFilterAtomText(atom: QuickFilterAtom): string | null {
  return 'text' in atom ? atom.text : 'search' in atom ? atom.search.match : null
}

/** 这颗 chip 是不是「引用目标之下」（`{up:{ref}}`）：显示名要带后缀，避免和直接引用混同 */
export function quickFilterAtomIsUnder(atom: QuickFilterAtom): boolean {
  return 'up' in atom && 'ref' in atom.up
}

/* ------------------------------------------------------------ 状态操作 */

/** 两个原子是不是同一颗 chip（结构相等；两态键不同，逐键比就够） */
export function sameQuickFilterAtom(a: QuickFilterAtom, b: QuickFilterAtom): boolean {
  if ('up' in a && 'up' in b) {
    if ('is' in a.up && 'is' in b.up) return a.up.is === b.up.is
    if ('ref' in a.up && 'ref' in b.up) return a.up.ref.to === b.up.ref.to && sameKinds(a.up.ref.kind, b.up.ref.kind)
    return false
  }
  if ('tag' in a && 'tag' in b) return a.tag === b.tag
  // kind 进相等：同一目标的 inline 引用与 tagMention 是两颗 chip（问法不同）
  if ('ref' in a && 'ref' in b) return a.ref.to === b.ref.to && sameKinds(a.ref.kind, b.ref.kind)
  if ('prop' in a && 'prop' in b) return a.prop.id === b.prop.id
  if ('role' in a && 'role' in b) return a.role === b.role
  if ('text' in a && 'text' in b) return a.text === b.text
  if ('search' in a && 'search' in b) return JSON.stringify(canonicalNode(a)) === JSON.stringify(canonicalNode(b))
  return false
}

function sameKinds(a: readonly RefKind[], b: readonly RefKind[]): boolean {
  return a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i])
}

/**
 * 这份状态有没有在筛（两列都空＝没有）。chips 是条件树的投影；
 * 真正的编辑走 `filterAddAtom`／`filterDropAtom`（任意树）。
 */
export function quickFilterActive(state: QuickFilterState): boolean {
  return state.include.length > 0 || state.remove.length > 0
}

/**
 * 一棵条件树算不算「在筛」。空条件 `{all:[]}` 是「一条都不留」还是「没有条件」？
 * 在这个入口里它是**没有条件**：面板里清空条件再应用，用户的意思是撤掉筛选。
 */
export function filterNodeActive(node: QueryNode | null): node is QueryNode {
  if (node === null) return false
  // 条件树清空后应用的是空组（编辑器用 `{all:[]}`／`{any:[]}` 表示「没有条件」）
  if ('all' in node && node.all.length === 0) return false
  if ('any' in node && node.any.length === 0) return false
  return true
}

/**
 * 条件树的叶子数（面板摘要用）。条件树表达不了（`treeOfSpec` 返回 `null`）⇒ `null`：
 * 调用方说「复合条件」，不拿一个猜出来的条数冒充。
 */
export function quickFilterNodeLeafCount(node: QueryNode | null): number | null {
  if (node === null) return 0
  const draft = treeOfSpec({ where: node })
  return draft ? treeLeafCount(draft.root) : null
}

/** 几棵条件合成一棵：0 ⇒ null（没有条件），1 ⇒ 它自己（不包 `all`），多 ⇒ `all` */
function combineNodes(items: readonly QueryNode[]): QueryNode | null {
  if (items.length === 0) return null
  if (items.length === 1) return items[0]!
  return { all: [...items] }
}

/** 一次 chip 编辑：`changed:false` ＝ 没变化（调用方不必重画） */
export interface QuickFilterEdit {
  node: QueryNode | null
  changed: boolean
}

/**
 * **把一颗 chip 加进任意条件树**——这是面板能对「复杂条件」也保持可操作的原因。
 *
 * 规则与两列 chips 逐字一致：同一颗在目标列 ⇒ 不重复；在另一列 ⇒ **挪列**（不是并存）。
 * 认得出是 chips 形状（含「或」的根 `any` 组）时按模式改那份投影，模式不丢；
 * 其余情况追加到根 `all`，根不是 `all` 时包一层 `all`，不拆原有条件——
 * 「我知道该做、也做得了」的编辑只有这一种，剩下的交给条件树。
 */
export function filterAddAtom(
  node: QueryNode | null,
  atom: QuickFilterAtom,
  to: 'include' | 'remove',
): QuickFilterEdit {
  const state = chipsOfFilter(node)
  if (state !== null) {
    const has = (list: readonly QuickFilterAtom[]): boolean => list.some((a) => sameQuickFilterAtom(a, atom))
    if (to === 'include') {
      if (has(state.include)) return { node, changed: false }
      const include = [...state.include.filter((a) => !sameQuickFilterAtom(a, atom)), atom]
      const remove = state.remove.filter((a) => !sameQuickFilterAtom(a, atom))
      return { node: quickFilterNode({ ...state, include, remove }), changed: true }
    }
    if (has(state.remove)) return { node, changed: false }
    const include = state.include.filter((a) => !sameQuickFilterAtom(a, atom))
    const remove = [...state.remove.filter((a) => !sameQuickFilterAtom(a, atom)), atom]
    return { node: quickFilterNode({ ...state, include, remove }), changed: true }
  }
  const items: readonly QueryNode[] = node === null ? [] : 'all' in node ? node.all : [node]
  const direct = items.findIndex((n) => {
    const a = atomOfNode(n)
    return a !== null && sameQuickFilterAtom(a, atom)
  })
  const negated = items.findIndex((n) => {
    const a = removedAtomOfNode(n)
    return a !== null && sameQuickFilterAtom(a, atom)
  })
  const addition: QueryNode = to === 'include' ? atom : { not: atom }
  if (to === 'include') {
    if (direct >= 0) return { node, changed: false }
    const rest = negated >= 0 ? items.filter((_, i) => i !== negated) : items
    return { node: combineNodes([...rest, addition]), changed: true }
  }
  if (negated >= 0) return { node, changed: false }
  const rest = direct >= 0 ? items.filter((_, i) => i !== direct) : items
  return { node: combineNodes([...rest, addition]), changed: true }
}

/**
 * **从条件树里摘一颗 chip**：只认 chips 投影认得出的根层原子与「非原子」。
 *
 * 嵌套组里的同名字原子不摘——那会悄悄拆掉一棵用户搭的结构；认不出的形状由条件树编辑。
 */
export function filterDropAtom(node: QueryNode | null, atom: QuickFilterAtom): QuickFilterEdit {
  const state = chipsOfFilter(node)
  if (state !== null) {
    if (!state.include.some((a) => sameQuickFilterAtom(a, atom)) && !state.remove.some((a) => sameQuickFilterAtom(a, atom))) {
      return { node, changed: false }
    }
    const include = state.include.filter((a) => !sameQuickFilterAtom(a, atom))
    const remove = state.remove.filter((a) => !sameQuickFilterAtom(a, atom))
    return { node: quickFilterNode({ ...state, include, remove }), changed: true }
  }
  const items: readonly QueryNode[] = node === null ? [] : 'all' in node ? node.all : [node]
  const index = items.findIndex((n) => {
    const direct = atomOfNode(n)
    if (direct !== null && sameQuickFilterAtom(direct, atom)) return true
    const negated = removedAtomOfNode(n)
    return negated !== null && sameQuickFilterAtom(negated, atom)
  })
  if (index < 0) return { node, changed: false }
  return { node: combineNodes(items.filter((_, i) => i !== index)), changed: true }
}

/**
 * **切换包含条件的组合方式（且／或）**：只在 chips 形状上生效，复杂条件原样不动。
 * 只排「排除」没有包含条件时模式不改变语义，也不动树；单颗包含在「或」下仍写成 `{any:[x]}`
 * 以保住用户选的模式，切回「且」再压回原子。
 */
export function filterSetMode(node: QueryNode | null, mode: QuickFilterMode): QuickFilterEdit {
  const state = chipsOfFilter(node)
  if (state === null || state.mode === mode || state.include.length === 0) return { node, changed: false }
  return { node: quickFilterNode({ ...state, mode }), changed: true }
}

/**
 * 把任意条件树拆成「行筛选要的两份」：
 *   · `include` —— 根层其余条件（命中行＋祖先上下文）；
 *   · `remove` —— 根层的「非原子」chip（命中即连子树藏掉）。
 *
 * 嵌套在组里的 `not` **不**升级成子树排除：它是条件逻辑的一部分，不是面板的排除手势。
 */
export function quickFilterParts(node: QueryNode | null): {
  include: QueryNode | null
  remove: QuickFilterAtom[]
} {
  const items: readonly QueryNode[] = node === null ? [] : 'all' in node ? node.all : [node]
  const include: QueryNode[] = []
  const remove: QuickFilterAtom[] = []
  for (const item of items) {
    const negated = removedAtomOfNode(item)
    if (negated !== null) {
      remove.push(negated)
      continue
    }
    include.push(item)
  }
  return { include: combineNodes(include), remove }
}

/** 值与查询的 `empty` 算子同一口径（缺省／空串／空数组＝空） */
function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true
  return Array.isArray(v) && v.length === 0
}

/* ------------------------------------------------------------ 与条件语言互转 */

/**
 * 排除列的条件投影（空 ⇒ `null`）。一条排除＝命中即去掉；多条之间是「任一命中」，
 * 所以投影成 `any`。**不带 `not`**：调用方拿它求「被排除的块集合」，再按祖先链连坐。
 */
export function quickFilterRemoveNode(state: Pick<QuickFilterState, 'remove'>): QueryNode | null {
  if (state.remove.length === 0) return null
  return state.remove.length === 1 ? state.remove[0]! : { any: [...state.remove] }
}

/**
 * chips 状态的**条件语言投影**（同一份条件的全路径读法；空 ⇒ `null`＝没有条件）。
 *
 * 包含列按 `mode` 组合：「且」是根层摊平的 `all`（与既有字节一致），「或」是根 `any`
 * （单颗也保留 `any` 以记住模式）；排除仍是一条条根层 `{not: atom}` 的「且」——
 * 两列同时有值时＝满足包含条件且不满足排除。排除的「连同子树」是行遍历的画法，不是条件的一部分。
 */
export function quickFilterNode(state: QuickFilterState): QueryNode | null {
  const parts: QueryNode[] = []
  if (state.mode === 'any' && state.include.length > 0) {
    parts.push({ any: [...state.include] })
  } else {
    for (const atom of state.include) parts.push(atom)
  }
  for (const atom of state.remove) parts.push({ not: atom })
  if (parts.length === 0) return null
  if (parts.length === 1) return parts[0]!
  return { all: parts }
}

/**
 * `{ref:{to,kind}}` 的目标（形状不对返回 null）。只认单 kind 的 `inline`／`tagMention`：
 * 前者是日期引用那一族，后者是行内标签——两问两答，不互相顶替。
 */
function inlineRefTarget(raw: unknown): { to: string; kind: readonly RefKind[] } | null {
  if (!raw || typeof raw !== 'object') return null
  const ref = raw as { to?: unknown; kind?: unknown }
  const kinds = typeof ref.kind === 'string' ? [ref.kind] : ref.kind
  if (typeof ref.to !== 'string' || ref.to === '') return null
  if (!Array.isArray(kinds) || kinds.length !== 1 || (kinds[0] !== 'inline' && kinds[0] !== 'tagMention')) return null
  return { to: ref.to, kind: [kinds[0]] }
}

/** 一颗 chip 的形状（认不出返回 null）——只认我们投影出去的那几种 */
function atomOfNode(node: QueryNode): QuickFilterAtom | null {
  if ('up' in node) {
    const inner = node.up
    if ('is' in inner && typeof inner.is === 'string') return { up: { is: inner.is } }
    if ('ref' in inner) {
      const t = inlineRefTarget(inner.ref)
      return t === null ? null : { up: { ref: t } }
    }
    return null
  }
  if ('tag' in node && typeof node.tag === 'string') return { tag: node.tag }
  if ('role' in node && node.role === 'journal') return { role: 'journal' }
  // `$self` 是「宿主的名字」，不是用户打的字：当成 chip 会把哨兵直接摆给人看
  if ('text' in node && typeof node.text === 'string' && node.text !== '' && node.text !== SELF) return { text: node.text }
  if ('search' in node) return { search: node.search }
  if ('ref' in node) {
    const t = inlineRefTarget(node.ref)
    return t === null ? null : { ref: t }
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
 * 「或」只认两种 canonical 形状：根 `{any: 原子…}`，或根 `all` 里恰好一组
 * `{any: 原子…}` 加若干 `{not: 原子}`；把 `any` 组和普通原子混在根层是复合条件，不冒充。
 */
export function chipsOfFilter(node: QueryNode | null | undefined): QuickFilterState | null {
  if (!node) return { include: [], remove: [], mode: 'all' }
  if ('any' in node) {
    if (node.any.length === 0) return null
    const include: QuickFilterAtom[] = []
    for (const item of node.any) {
      const atom = atomOfNode(item)
      if (!atom) return null
      include.push(atom)
    }
    return { include, remove: [], mode: 'any' }
  }
  const items: readonly QueryNode[] = 'all' in node ? node.all : [node]
  const include: QuickFilterAtom[] = []
  const remove: QuickFilterAtom[] = []
  let anyGroup: QuickFilterAtom[] | null = null
  for (const item of items) {
    const atom = atomOfNode(item)
    if (atom) {
      if (anyGroup !== null) return null
      include.push(atom)
      continue
    }
    const removed = removedAtomOfNode(item)
    if (removed) {
      remove.push(removed)
      continue
    }
    if ('any' in item) {
      if (anyGroup !== null) return null
      if (item.any.length === 0) return null
      const group: QuickFilterAtom[] = []
      for (const child of item.any) {
        const childAtom = atomOfNode(child)
        if (!childAtom) return null
        group.push(childAtom)
      }
      anyGroup = group
      continue
    }
    return null
  }
  if (anyGroup !== null) {
    if (include.length > 0) return null
    return { include: anyGroup, remove, mode: 'any' }
  }
  return { include, remove, mode: 'all' }
}

/* ------------------------------------------------------------ 候选 */

/** 一颗候选 chip：条件原子 ＋ 显示名 ＋ 这一批记录里的命中数 */
export interface QuickFilterCandidate {
  atom: QuickFilterAtom
  /** 显示名（页／标签／引用目标／属性定义都由调用方现解析；主名） */
  label: string
  /**
   * 这颗 chip 的**其它拼写/别名**（行内 run 的 `anchor`，如以别名指名插入的标签；
   * 以及目标块的副别名叶子）：身份只有一份（atom 的目标 id），故不拆成多颗 chip；
   * 辅层只解决识别——「我写的是 #角色」要能在 `#人物` 这颗上认出来。
   * 改名跟随主名，辅层现算。搜索按这一层＋`names` 命中，显示也画这一层。
   */
  also?: readonly string[]
  /**
   * 目标的**全部地址原串**（搜索名，不直接显示）：按路径段（`项目/计划` 的
   * `项目`）也能搜中时，UI 把命中的那一个补进辅层显示。只给 `also`（叶子）
   * 不够——路径段不在任何叶子上，搜到了却无从自证。
   */
  names?: readonly string[]
  /** 这一批记录里命中这个条件的行数 */
  count: number
}

/** 候选的五个分组（顺序就是面板里的分组顺序） */
export interface QuickFilterCandidates {
  pages: QuickFilterCandidate[]
  /** 块归属标签（`{tag}`）：这块属于哪个类 */
  tags: QuickFilterCandidate[]
  /** 行内标签（`{ref,tagMention}`）：正文里写了 `#名` 指名标签类 */
  inlineTags: QuickFilterCandidate[]
  refs: QuickFilterCandidate[]
  fields: QuickFilterCandidate[]
}

/**
 * 候选从哪来：页／标签从**位置事实**现收；引用与属性要调用方给解析面。
 *
 * - `labelOfId`：id → 显示名（引用目标；属性定义也能用）。返回空串 ⇒ 这一族不产候选。
 * - `fields`：判“有值”要同一份字段表；不给 ⇒ 不产属性候选。
 */
export interface QuickFilterCandidateOptions {
  labelOfId?: (id: string) => string
  /** 目标块的全部地址（引用/内联标签的搜索名）；不给 ⇒ 这两族只认显示名＋出现过的拼写 */
  namesOfId?: (id: string) => readonly string[]
  fields?: { table: FieldTable; labelOf?: (id: string) => string; namesOfId?: (id: string) => readonly string[] }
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
  const refs = new Map<string, { label: string; count: number; also: Set<string> }>()
  const inlineTags = new Map<string, { label: string; count: number; also: Set<string> }>()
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
        if (!to) continue
        // 行内标签与正文引用分两组、两颗 chip：归属问「属于谁」、行内问「正文写了谁」。
        const mention = refEdgeIsTagMention(run)
        const key = `${mention ? 'm' : 'r'}:${to}`
        // 这处实际写的字（anchor）：以别名指名插入时跟随点名的字；与主名不同才进辅层
        const spelling = typeof run.anchor === 'string' && run.anchor !== '' ? run.anchor : undefined
        if (mention) {
          const label = refLabel(to)
          if (label === '') continue
          let acc = inlineTags.get(to)
          if (!acc) {
            acc = { label, count: 0, also: new Set<string>() }
            inlineTags.set(to, acc)
          }
          if (spelling !== undefined && spelling !== label) acc.also.add(spelling)
          if (!seen.has(key)) {
            seen.add(key)
            acc.count += 1
          }
          continue
        }
        if (seen.has(key)) continue
        seen.add(key)
        // 这一行自己带着的标签 / 祖先链上的页已有各自的分组，不重复进引用组
        if (r.tags.some((t) => t.id === to)) continue
        if (r.path.some((p) => p.id === to)) continue
        const label = refLabel(to)
        if (label === '') continue
        const acc = refs.get(to)
        if (acc) {
          acc.count += 1
          if (spelling !== undefined && spelling !== label) acc.also.add(spelling)
        } else {
          refs.set(to, { label, count: 1, also: new Set(spelling !== undefined && spelling !== label ? [spelling] : []) })
        }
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

  /** 副别名的显示形（叶子）：进辅层显示，也参与搜索；去重、去掉与主名同形的 */
  const secondaryLeaves = (aliases: readonly string[], label: string): string[] => {
    const out: string[] = []
    for (const a of aliases.slice(1)) {
      const leaf = aliasLeaf(a)
      if (leaf !== '' && leaf !== label && !out.includes(leaf)) out.push(leaf)
    }
    return out
  }

  const blockOut = (
    m: Map<string, { block: Block; count: number }>,
    atomOf: (block: Block) => QuickFilterAtom,
  ): QuickFilterCandidate[] =>
    [...m.values()]
      .map((acc) => {
        const label = displayTextOf(acc.block) || acc.block.id.slice(-4)
        const aliases = aliasesOf(acc.block)
        const also = secondaryLeaves(aliases, label)
        return {
          atom: atomOf(acc.block),
          label,
          ...(also.length > 0 ? { also } : {}),
          ...(aliases.length > 0 ? { names: aliases } : {}),
          count: acc.count,
        }
      })
      .sort((a, b) => b.count - a.count)

  const plainOut = (
    m: Map<string, { label: string; count: number; also?: Set<string> }>,
    atomOf: (id: string) => QuickFilterAtom,
    namesOfId?: (id: string) => readonly string[],
  ): QuickFilterCandidate[] =>
    [...m.entries()]
      .map(([id, acc]) => {
        const names = namesOfId?.(id)
        const also = new Set(acc.also ?? [])
        if (names !== undefined) for (const leaf of secondaryLeaves(names, acc.label)) also.add(leaf)
        return {
          atom: atomOf(id),
          label: acc.label,
          ...(also.size > 0 ? { also: [...also] } : {}),
          ...(names !== undefined && names.length > 0 ? { names } : {}),
          count: acc.count,
        }
      })
      .sort((a, b) => b.count - a.count)

  return {
    pages: blockOut(pages, (b) => ({ up: { is: b.id } })),
    tags: blockOut(tags, (b) => ({ tag: b.id })),
    inlineTags: plainOut(inlineTags, (to) => ({ ref: { to, kind: ['tagMention'] } }), opts.namesOfId),
    refs: plainOut(refs, (to) => ({ ref: { to, kind: ['inline'] } }), opts.namesOfId),
    fields: plainOut(fields, (id) => (id === '_date' ? { role: 'journal' } : { prop: { id, empty: false } }), opts.fields?.namesOfId ?? opts.namesOfId),
  }
}

/**
 * 视图面的候选装配：**用户定义属性 ＋ 系统日期槽**共用一个「有值」判据。
 *
 * 定义表（`fieldTableOf`）只收属性定义块，日记日期这类系统槽不在其中 —— 结果就是
 * 「属性」这一组里选不到日期。字段下拉（`queryFieldsOf`）已经把可问的系统槽列全了，
 * 这里直接拿它的名字与 kind 补进读取表；其余系统槽是必答槽或内部 id，做成 chip
 * 只会给每一行都盖上同一颗，不补。
 */
export function viewQuickFilterCandidates(
  records: readonly QuickFilterRow[],
  opts: {
    table: FieldTable
    fields: readonly { id: string; label: string; kind?: PropKind; names?: readonly string[] }[]
    labelOfId: (id: string) => string
    namesOfId?: (id: string) => readonly string[]
  },
): QuickFilterCandidates {
  const kinds = new Map(opts.table.kinds)
  const labels = new Map<string, string>()
  const names = new Map<string, readonly string[]>()
  for (const f of opts.fields) {
    if (isEngineProp(f.id)) continue
    const sys = systemFieldOf(f.id)
    if (sys !== undefined && sys.kind !== 'date') continue
    kinds.set(f.id, f.kind ?? sys?.kind ?? 'text')
    labels.set(f.id, f.label)
    if (f.names !== undefined) names.set(f.id, f.names)
  }
  return quickFilterCandidates(records, {
    labelOfId: opts.labelOfId,
    ...(opts.namesOfId !== undefined ? { namesOfId: opts.namesOfId } : {}),
    fields: {
      table: { ...opts.table, kinds },
      labelOf: (id) => labels.get(id) ?? opts.labelOfId(id),
      namesOfId: (id) => names.get(id) ?? opts.namesOfId?.(id) ?? [],
    },
  })
}
