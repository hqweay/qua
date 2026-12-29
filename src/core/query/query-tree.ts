/**
 * **条件树草稿**：把 `QuerySpec.where` 拆成可编辑的「组 ＋ 叶子行」树，再拼回去。
 *
 * 为什么单独一层（零 DOM）：树 UI 要能**左右互搏** —— 点一下改一处，拼回来的 spec 必须与
 * `canonicalSpec` 逐字节相等。UI 自己拼节点就一定会漏掉某个算子，而漏掉的后果是
 * 「看起来没改、结果却对不上」。转换住在这里，单测能直接钉住往返。
 *
 * 与 `query-draft.ts`（平铺的一层行）的分工：
 *   · **平铺草稿**是旧构建器的模型，只表达一层 `all`／`any` ＋ 叶子；
 *   · **条件树**支持任意嵌套组、每层一个「非」，叶子多出 `ref`／`is`／`role`／`path`。
 *
 * ⚠️ **拆不动就返回 `null`**，调用方显示只读 JSON，**不许猜着拆一半**：
 *    把 `{near:…}` 或带 kind 收窄的 `ref` 显示成一行「差不多的条件」，用户改完一应用就丢了原意。
 * ⚠️ 这里的「能不能表达」是**形状判据**，不是语义判据：空组 `all:[]`／`any:[]` 可表达，
 *    它们分别是恒真／恒假，拼回来不能换。
 */
import { matchWords } from '../search/content-match.ts'
import { literalOf, type DraftOp } from './query-draft.ts'
import { normMarks, type Marks } from '../model/runs.ts'
import { isRoleKind, SELF, isEmptyWhere, type QueryNode, type QuerySpec, type RoleKind, type SortKey } from './query.ts'
import type { RelationPath } from './relation-path.ts'
import { isTagPath, type TagPath } from './tag-paths.ts'
import type { RefKind } from '../relations/relations.ts'
import { canonicalSpec } from './query-view.ts'
import { isAssetKind, type AssetKind } from '../infra/assets.ts'
import { ENGINE_CREATED, ENGINE_MODIFIED } from '../props/fields.ts'
import { TAGS_PROP } from '../identity/tags.ts'
import { dateOfMs, dayStartMs, isJournalDate, shiftISO } from '../identity/journal.ts'

/** 方向：一格值位（缺省「自身」＝不包方向）。`up`／`down` 不含自己，`near` 含自己 */
export type TreeDir = 'up' | 'down' | 'near'

/** 叶子行能表达的几种条件 */
export type TreeRow =
  /**
   * 标签行。`value: ''` ＝ **有任意标签**（`{prop:{id:'_tags',exists:true}}`，一条完整条件）；
   * 填了 ＝ 带那个标签（标签块 id，与 `{prop}` 同一条「键是 id」纪律）。
   * 「没有标签」＝ 这一行挂「非」（值位仍空）——`_tags` 的 `exists:false` 不映射回这一行
   * （拼回字节不同，`specKey` 会误判「条件变了」），那种形状走通用属性行如实显示。
   *
   * `desc: true` ＝ **含子标签**（「算作」）。值位空时它没有意义（问的是「有任意标签」），
   * 拼回时忽略——开关只在选了标签之后出现。
   */
  | { kind: 'tag'; value: string; desc?: true }
  /**
   * 内容行。`how` 给了 ＝ 正文、标签、属性里找这几个词（`{text:{match}}`，`value` 是空格分开的词）；
   * 缺省 ＝ 存量写法：`value: ''` ＝ **有正文**，填了 ＝ 正文逐字包含。
   */
  | { kind: 'text'; value: string; how?: 'smart' | 'exact' }
  | { kind: 'prop'; field: string; op: DraftOp; value: string }
  /**
   * 引用行。`target: ''` ＝ **不限目标**（「有引用即可」，`{ref:{}}`，一条完整条件）；
   * 填了目标 ＝ 指名（字符串形态拼回，既有写法不变）。`kinds` 收窄引用种类
   * （缺省 `undefined` ＝ 三类全算）——它出现在条件里时拼回对象形态（canonical 的样子）。
   */
  | { kind: 'ref'; target: string; kinds?: readonly RefKind[]; path?: RelationPath; paths?: never }
  | { kind: 'ref'; target: string; paths: readonly [TagPath, TagPath, ...TagPath[]]; kinds?: never; path?: never }
  /** **有子级**（直接子块 ≥1；`{children:true}`）。无值位：「叶子块」＝ 挂「非」 */
  | { kind: 'children' }
  | { kind: 'is'; target: string }
  | { kind: 'role'; role: RoleKind }
  /**
   * **资产身体的能力**（图 / 书）。值域封闭（`ASSET_KINDS`），拼回是 `{asset: value}`。
   * 不是字段行：资产表不是块上的一栏（`{prop}` 会把它伪装成第二个 `_asset`）。
   */
  | { kind: 'asset'; value: AssetKind }
  /**
   * **正文里有一段带这组 marks 的内容**（`{mark}` 原子，子集匹配）。
   *
   * 值是归一化前的自由态，拼回时过 `normMarks`（与 run 上的 marks 同一份口径）；
   * **空（归一化后无键）＝ 还没选**，行未完成（空 marks 恒真，不许拼出去）。
   */
  | { kind: 'mark'; value: Marks }
  /** **正文里有外链**；`url: ''` ＝「有外链即可」（一条完整条件），填了比 contains */
  | { kind: 'link'; url: string }
  /**
   * **某一天**（日记身份）：三种值形态，拼回去各是一种既有原子。
   *
   * · `date` 是日期串 ⇒ `{all:[{role:'journal'},{prop:{_date,eq:日期}}]}`；
   * · `date === '$self'` ⇒ 同一条但 `eq:'$self'`（宿主那一天）；
   * · `rel` 有值 ⇒ `{today:{offset}}`（**存表达式**，隔天求值自然换一天）。
   *
   * ⚠️ 它不是「方向行」：方向是节点上的独立一格（`TreeLeaf.dir`／`TreeGroup.dir`），
   *    「某一天之下」＝ 这一行挂上「上级」。
   */
  | { kind: 'day'; date: string; rel?: number }
  /**
   * **时间范围**（引擎属性 `core/created`／`core/modified`）。
   *
   * 值存**绝对毫秒**：`on` ＝ `[当天零点, 次日零点)` 两条条件，`after` ＝ `gte 当天零点`，
   * `before` ＝ `lt 当天零点`。日期只是值控件的投影——把「某一天」写成日期串再比毫秒
   * 是比不了的（类型不同），而把毫秒固定成日期串又会在时区/边界上撒谎。
   */
  | { kind: 'stamp'; field: 'core/created' | 'core/modified'; op: 'on' | 'after' | 'before' | 'recent'; date: string; days?: number }

export type TreeRowKind = TreeRow['kind']

function tagPathRowOfValid(target: string, paths: readonly TagPath[]): Extract<TreeRow, { kind: 'ref' }> {
  if (paths.length === 1) return { kind: 'ref', target, path: paths[0]! }
  return { kind: 'ref', target, paths: [...paths] as [TagPath, TagPath, ...TagPath[]] }
}

export function tagPathRow(target: string, paths: readonly TagPath[]): Extract<TreeRow, { kind: 'ref' }> | null {
  if (typeof target !== 'string' || target.trim() === '' || !Array.isArray(paths) || paths.length === 0) return null
  const seen = new Set<TagPath>()
  for (const path of paths) {
    if (!isTagPath(path) || seen.has(path)) return null
    seen.add(path)
  }
  return tagPathRowOfValid(target, paths)
}

/** 行种类下拉的顺序（与「加一条条件」的选择器分开） */
export const TREE_ROW_KINDS: readonly TreeRowKind[] = ['tag', 'prop', 'text', 'ref', 'children', 'is', 'role', 'asset', 'day', 'stamp', 'mark', 'link']

export interface TreeLeaf {
  kind: 'leaf'
  not: boolean
  /** 方向（缺省＝自身）。**与「非」同构的一格**：叶子与组都能挂 */
  dir?: TreeDir
  row: TreeRow
}

export interface TreeGroup {
  kind: 'group'
  mode: 'all' | 'any'
  not: boolean
  /** 方向（缺省＝自身）；挂组上＝「存在一个上级满足**整组**」 */
  dir?: TreeDir
  /** 条件子项（**不是块树的 children**：这里装的是条件节点） */
  items: TreeNode[]
}

export type TreeNode = TreeGroup | TreeLeaf

/** 整份草稿：树 ＋ 上限/顺序（这两格不在条件里，但同一次应用一起写） */
export interface TreeDraft {
  /** 根永远是组：它承载根层的「且／或」与「非」 */
  root: TreeGroup
  /**
   * 根组是**从单个条件合成出来的包装**（原 spec 的 `where` 不是组）。
   * 只有一个孩子且没有「非」时，拼回去直接给那个孩子 —— 否则 `{tag:'a'}` 会变成
   * `{all:[{tag:'a'}]}`，同一语义两种字节，`specKey` 会误判「条件变了」。
   */
  synthesizedRoot: boolean
  limit?: number
  /** 成员顺序（多键，按数组序生效）；树不再编辑它（抬头排序编辑器是唯一入口），只随往返保全 */
  sort?: SortKey[]
  /** `{today}` 的基准锚（抬头那颗「按本页日期」）；树自己不编辑它，只随往返保全 */
  todayFrom?: 'host'
}

const PROP_OP_KEYS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists', 'empty'] as const

function literalText(v: unknown): string {
  if (typeof v !== 'string') return JSON.stringify(v) ?? ''
  /**
   * 字符串里有一部分**长得像字面量**（`42`／`true`／`""`／`[1]`）：直接放进输入框，
   * 拼回来会变成数字／布尔／数组 ⇒ 条件变了。用 JSON 引号把它钉成字符串。
   * 这也是 `eq:''`（空串）唯一的可编辑写法：空输入框表示「还没填」，不是「等于空串」。
   */
  const raw = v.trim()
  const looksLiteral =
    raw === '' ||
    raw === 'true' ||
    raw === 'false' ||
    /^-?\d+(\.\d+)?$/.test(raw) ||
    raw.startsWith('"') ||
    raw.startsWith('[') ||
    raw.startsWith('{')
  return looksLiteral ? JSON.stringify(v) : v
}

/**
 * 一个条件节点 → 树节点；**形状不在可编辑范围内就返回 `null`**（调用方走只读 JSON）。
 *
 * 可编辑范围是**刻意收窄**的：方向里再套方向、`{dir:{not:…}}`（只有「非在外」一种写法）、
 * 带 kind 的 `ref` 都还表达不了。语言层不限制它们；限制只在这里（UI），
 * 所以把 spec 存进库、从别处改它们仍然合法。
 *
 * ⚠️ **「非」在外、方向在内**：`{not:{up:C}}` ＝「没有这样的上级」，
 *    拼回去也按这个顺序；另一种 `{up:{not:C}}` 只读 JSON（一个语义不许两种形状）。
 */
export function treeNodeOf(node: QueryNode): TreeNode | null {
  if ('not' in node) {
    const inner = node.not
    if ('not' in inner) return null
    const mapped = treeNodeOf(inner)
    if (!mapped) return null
    return { ...mapped, not: true }
  }
  if ('up' in node) return withDirection('up', node.up)
  if ('down' in node) return withDirection('down', node.down)
  if ('near' in node) return withDirection('near', node.near)
  const day = dayRowOf(node)
  if (day) return { kind: 'leaf', not: false, row: day }
  const stamp = stampRowOf(node)
  if (stamp) return { kind: 'leaf', not: false, row: stamp }
  if ('all' in node || 'any' in node) {
    if ('any' in node) {
      const row = tagPathGroupRow(node)
      if (row) return { kind: 'leaf', not: false, row }
    }
    const items: TreeNode[] = []
    for (const child of 'all' in node ? node.all : node.any) {
      const mapped = treeNodeOf(child)
      if (!mapped) return null
      items.push(mapped)
    }
    return { kind: 'group', mode: 'all' in node ? 'all' : 'any', not: false, items }
  }
  const row = treeRowOf(node)
  return row ? { kind: 'leaf', not: false, row } : null
}

function tagPathGroupRow(node: Extract<QueryNode, { any: QueryNode[] }>): Extract<TreeRow, { kind: 'ref' }> | null {
  if (node.any.length < 2 || Reflect.ownKeys(node).length !== 1) return null
  let target: string | undefined
  const paths: TagPath[] = []
  const seen = new Set<TagPath>()
  for (const child of node.any) {
    if (!('ref' in child) || Reflect.ownKeys(child).length !== 1 || typeof child.ref === 'string') return null
    const ref = child.ref
    const keys = Reflect.ownKeys(ref)
    if (keys.length !== 2 || !keys.includes('to') || !keys.includes('path')) return null
    if (typeof ref.to !== 'string' || ref.to.trim() === '' || !isTagPath(ref.path)) return null
    if (target !== undefined && target !== ref.to) return null
    if (seen.has(ref.path)) return null
    seen.add(ref.path)
    target = ref.to
    paths.push(ref.path)
  }
  return target === undefined ? null : tagPathRowOfValid(target, paths)
}

/** 把一个条件套进方向：内层再套方向、或内层是「非」都拆不动（只读 JSON） */
function withDirection(dir: TreeDir, inner: QueryNode): TreeNode | null {
  const nested = 'up' in inner || 'down' in inner || 'near' in inner
  if (nested || 'not' in inner) return null
  const mapped = treeNodeOf(inner)
  if (!mapped || mapped.not) return null
  return { ...mapped, dir }
}

/** 把一组 / 一条条件套进方向 */
function dirNode(dir: TreeDir, inner: QueryNode): QueryNode {
  return dir === 'up' ? { up: inner } : dir === 'down' ? { down: inner } : { near: inner }
}

/**
 * **某一天**这一行的形状：`{all:[{role:'journal'},{prop:{_date,eq}}]}`（顺序写死）与
 * `{today:{offset}}`。
 *
 * ⚠️ 顺序只认 `[role, _date]`：反过来的 `all` 语义相同但字节不同，重排会改 `specKey`
 * —— 那种形状走 JSON，不在树上假装能编辑。
 */
function dayRowOf(node: QueryNode): TreeRow | null {
  if ('today' in node) {
    return Number.isFinite(node.today.offset) ? { kind: 'day', date: '', rel: node.today.offset } : null
  }
  if (!('all' in node) || node.all.length !== 2) return null
  const [first, second] = node.all
  if (!first || !second) return null
  if (!('role' in first) || first.role !== 'journal') return null
  if (!('prop' in second) || second.prop.id !== '_date') return null
  if (!('eq' in second.prop) || typeof second.prop.eq !== 'string') return null
  return { kind: 'day', date: second.prop.eq }
}

/** 时间范围认哪两个引擎属性（其它 prop id 不归这一行） */
function isStampField(id: string): id is 'core/created' | 'core/modified' {
  return id === ENGINE_CREATED || id === ENGINE_MODIFIED
}

/** 毫秒 → 日期，但**只认本地日零点**（不是零点的时刻没有日期等价物 ⇒ 走 JSON） */
function msAsDay(ms: unknown): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  const date = dateOfMs(ms)
  return dayStartMs(date) === ms ? date : null
}

/** `{prop:{id, op:key}}` 里「只有这一个算子」时返回它的值，否则 `undefined` */
function singleOpValue(prop: { id: string } & Record<string, unknown>, key: 'gte' | 'lt'): unknown {
  const keys = PROP_OP_KEYS.filter((k) => k in prop)
  return keys.length === 1 && keys[0] === key ? prop[key] : undefined
}

/**
 * **时间范围**的三种形状：`{prop:{id,gte}}`（从这天起）、`{prop:{id,lt}}`（早于这一天）、
 * `{all:[{prop:{id,gte:当天零点}},{prop:{id,lt:次日零点}}]}`（就在这一天）。
 *
 * ⚠️ 只认**本地日零点**上的毫秒：一个 `13:45` 的时刻在日期控件里没有等价物，
 *    拆成日期再拼回去就不再是它自己 —— 那种形状留给只读 JSON。
 * ⚠️ `all` 只认 `[gte, lt]` 这一种顺序（与生成顺序一致）；反过来字节不同，不假装能编辑。
 */
function stampRowOf(node: QueryNode): TreeRow | null {
  if ('prop' in node) {
    const id = node.prop.id
    if (!isStampField(id)) return null
    const after = singleOpValue(node.prop as { id: string } & Record<string, unknown>, 'gte')
    const before = singleOpValue(node.prop as { id: string } & Record<string, unknown>, 'lt')
    // 相对界（`{rel:{days}}`）＝「最近 N 天」：只认 gte 档（UI 只生成这一种）
    if (after !== null && typeof after === 'object' && after !== null && 'rel' in (after as object)) {
      const days = (after as { rel?: { days?: unknown } }).rel?.days
      if (typeof days !== 'number' || !Number.isFinite(days)) return null
      return { kind: 'stamp', field: id, op: 'recent', date: '', days: Math.trunc(-days) }
    }
    const day = msAsDay(after ?? before)
    if (day === null) return null
    return { kind: 'stamp', field: id, op: after !== undefined ? 'after' : 'before', date: day }
  }
  if (!('all' in node) || node.all.length !== 2) return null
  const [first, second] = node.all
  if (!first || !second || !('prop' in first) || !('prop' in second)) return null
  const id = first.prop.id
  if (!isStampField(id) || second.prop.id !== id) return null
  const start = singleOpValue(first.prop as { id: string } & Record<string, unknown>, 'gte')
  const end = singleOpValue(second.prop as { id: string } & Record<string, unknown>, 'lt')
  const day = msAsDay(start)
  if (day === null || typeof end !== 'number' || end !== dayStartMs(shiftISO(day, 1))) return null
  return { kind: 'stamp', field: id, op: 'on', date: day }
}

/** 一个**叶子**条件 → 一行。 */
export function treeRowOf(node: QueryNode): TreeRow | null {
  const day = dayRowOf(node)
  if (day) return day
  const stamp = stampRowOf(node)
  if (stamp) return stamp
  if ('tag' in node) {
    if (typeof node.tag === 'string') return { kind: 'tag', value: node.tag }
    return node.tag.desc === true
      ? { kind: 'tag', value: node.tag.id, desc: true }
      : { kind: 'tag', value: node.tag.id }
  }
  /**
   * 对象形态＝「有正文」，行的值位就是空的（与 ref/link 行同一条「空值＝存在量化」模式）。
   * 空串是**拒形**（contains '' 恒真）：拆不动返回 null，不许把它拆成空值行——
   * 那样拼回去会变成 `{text:{nonempty:true}}`，语义被悄悄改写。
   */
  if ('text' in node) {
    if (typeof node.text === 'string') return node.text === '' ? null : { kind: 'text', value: node.text }
    if ('match' in node.text) return { kind: 'text', value: node.text.match, how: node.text.exact === true ? 'exact' : 'smart' }
    return { kind: 'text', value: '' }
  }
  /** 只认真值档：`{children:false}` 是拒形（否定走 `not`），拆不动 */
  if ('children' in node && node.children === true) return { kind: 'children' }
  if ('ref' in node) {
    if (typeof node.ref === 'string') return { kind: 'ref', target: node.ref }
    if (node.ref.path !== undefined && node.ref.to) return { kind: 'ref', target: node.ref.to, path: node.ref.path }
    /**
     * 对象形态分两半：**缺 `to`**（不限目标）可编辑——值位「目标」就是空的，
     * 拼回去还是对象；**有 `kind` 收窄**的指名目标也可编辑（拼回带 kind 的对象，
     * 与 canonical 字节相等）。只有 `{ref:{to}}`（对象、无 kind）拼回去会变字符串形态
     * ——语义同、字节不同，`specKey` 会误判「条件变了」⇒ 走只读 JSON。
     */
    if (node.ref.to === undefined || node.ref.kind !== undefined) {
      const kinds =
        node.ref.kind === undefined
          ? undefined
          : typeof node.ref.kind === 'string'
            ? [node.ref.kind]
            : [...node.ref.kind]
      return { kind: 'ref', target: node.ref.to ?? '', ...(kinds ? { kinds } : {}) }
    }
    return null
  }
  if ('is' in node) return { kind: 'is', target: node.is }
  if ('mark' in node) {
    const m = normMarks(node.mark)
    return m ? { kind: 'mark', value: m } : null
  }
  if ('link' in node) return { kind: 'link', url: node.link.url ?? '' }
  if ('role' in node) {
    return isRoleKind(node.role) ? { kind: 'role', role: node.role } : null
  }
  if ('asset' in node) {
    return isAssetKind(node.asset) ? { kind: 'asset', value: node.asset } : null
  }
  if (!('prop' in node)) return null

  /**
   * 「有任意标签」拆回**标签行**（值位空）——它是 tag 行空值的拼回形状，往返必须闭合。
   * 只认 `exists:true` 单算子这一种形状：`exists:false`（没有标签）语义相同、
   * 拼回字节不同（会多包一层「非」），那种形状走下面的通用属性行如实显示。
   */
  if (node.prop.id === TAGS_PROP) {
    const opKeys = PROP_OP_KEYS.filter((k) => k in node.prop)
    if (opKeys.length === 1 && opKeys[0] === 'exists' && 'exists' in node.prop && node.prop.exists === true) {
      return { kind: 'tag', value: '' }
    }
  }

  const op = node.prop
  const id = node.prop.id
  const keys = PROP_OP_KEYS.filter((k) => k in op)
  // 多个算子写在同一条上是「写歪但读得懂」；树只能表达一个 ⇒ 交给 JSON，别挑一个显示
  if (keys.length !== 1) return null
  const key = keys[0]!
  switch (key) {
    case 'eq':
      return 'eq' in op ? { kind: 'prop', field: id, op: 'eq', value: literalText(op.eq) } : null
    case 'neq':
      return 'neq' in op ? { kind: 'prop', field: id, op: 'neq', value: literalText(op.neq) } : null
    case 'gt':
      return 'gt' in op ? { kind: 'prop', field: id, op: 'gt', value: literalText(op.gt) } : null
    case 'gte':
      return 'gte' in op ? { kind: 'prop', field: id, op: 'gte', value: literalText(op.gte) } : null
    case 'lt':
      return 'lt' in op ? { kind: 'prop', field: id, op: 'lt', value: literalText(op.lt) } : null
    case 'lte':
      return 'lte' in op ? { kind: 'prop', field: id, op: 'lte', value: literalText(op.lte) } : null
    case 'contains':
      return 'contains' in op ? { kind: 'prop', field: id, op: 'contains', value: op.contains } : null
    case 'exists':
      return 'exists' in op ? { kind: 'prop', field: id, op: 'exists', value: op.exists ? 'true' : 'false' } : null
    case 'empty':
      return 'empty' in op ? { kind: 'prop', field: id, op: 'empty', value: op.empty ? 'true' : 'false' } : null
  }
  return null
}

/** 一份条件 → 树草稿；拆不动返回 `null` */
export function treeOfSpec(spec: QuerySpec): TreeDraft | null {
  const where = spec.where
  const common = {
    ...(typeof spec.limit === 'number' ? { limit: spec.limit } : {}),
    ...(spec.sort && spec.sort.length > 0 ? { sort: spec.sort.map((s) => ({ ...s })) } : {}),
    ...(spec.todayFrom === 'host' ? { todayFrom: 'host' as const } : {}),
  }

  const single = treeNodeOf(where)
  if (!single) return null
  /**
   * 顶层本来就是组（`all`／`any`／`not` 包着组）⇒ 它就是根；
   * 其余（单个条件、带方向的组）包一层合成根 —— 拼回去时合成根直接吐回那个孩子。
   *
   * ⚠️ 「某一天」的形状是 `{all:[role,_date]}`，但它在树上是**一行**（`day`）：
   *    所以这里不能按「where 是 all 就当根组」判，得看拆出来的节点是不是组。
   */
  if (single.kind === 'group') {
    const topLevelGroup =
      ('all' in where || 'any' in where) || ('not' in where && ('all' in where.not || 'any' in where.not))
    if (topLevelGroup) return { root: single, synthesizedRoot: false, ...common }
    return {
      root: { kind: 'group', mode: 'all', not: false, items: [single] },
      synthesizedRoot: true,
      ...common,
    }
  }
  return {
    // 「非」留在这一条自己身上：挂到根上，再加一条就成了「不是（甲且乙）」
    root: { kind: 'group', mode: 'all', not: false, items: [single] },
    synthesizedRoot: true,
    ...common,
  }
}

/* ------------------------------------------------------------ 拼回去 */

/** 一行 → 叶子条件；没填完返回 `null`（UI 据此禁用「应用」） */
export function treeNodeOfRow(row: TreeRow): QueryNode | null {
  /**
   * 值位空＝**存在量化**（tag／text 两行；ref/link 早就是这条模式）：空值不是「还没填」，
   * 是「有任意标签／有正文」这条完整条件。「一个都没有」由行上的「非」表达。
   */
  if (row.kind === 'tag') {
    if (row.value.trim() === '') return { prop: { id: TAGS_PROP, exists: true } }
    // canonical：只有 `desc:true` 才用对象形态，否则保持存量的字符串写法
    return row.desc === true ? { tag: { id: row.value, desc: true } } : { tag: row.value }
  }
  if (row.kind === 'text' && row.how !== undefined) {
    if (matchWords(row.value).length === 0) return null
    return { text: row.how === 'exact' ? { match: row.value, exact: true } : { match: row.value } }
  }
  if (row.kind === 'text') return row.value.trim() === '' ? { text: { nonempty: true } } : { text: row.value }
  if (row.kind === 'children') return { children: true }
  if (row.kind === 'ref') {
    const target = row.target.trim()
    if (row.paths !== undefined) {
      if (target === '') return null
      return { any: row.paths.map(path => ({ ref: { to: target, path } })) }
    }
    if (row.path) return target ? { ref: { to: target, path: row.path } } : null
    if (target !== '') return row.kinds ? { ref: { to: target, kind: row.kinds } } : { ref: target }
    return row.kinds ? { ref: { kind: row.kinds } } : { ref: {} }
  }
  if (row.kind === 'is') return row.target === '' ? null : { is: row.target }
  if (row.kind === 'mark') {
    const m = normMarks(row.value)
    return m ? { mark: m } : null
  }
  if (row.kind === 'link') {
    const url = row.url.trim()
    return url === '' ? { link: {} } : { link: { url } }
  }
  if (row.kind === 'role') return { role: row.role }
  if (row.kind === 'asset') return { asset: row.value }
  if (row.kind === 'day') {
    if (row.date === SELF) return { all: [{ role: 'journal' }, { prop: { id: '_date', eq: SELF } }] }
    // 相对：存表达式（`{today:{offset}}`），不把任何一天的日期写进条件
    if (row.rel !== undefined) return { today: { offset: row.rel } }
    return row.date.trim() === ''
      ? null
      : { all: [{ role: 'journal' }, { prop: { id: '_date', eq: row.date } }] }
  }
  if (row.kind === 'stamp') {
    // 相对窗：存**表达式**（`{rel:{days}}`），求值对 env.today 现算——写死日期隔天就说谎
    if (row.op === 'recent') {
      if (row.days === undefined || !Number.isFinite(row.days) || row.days <= 0) return null
      return { prop: { id: row.field, gte: { rel: { days: -row.days } } } }
    }
    if (!isJournalDate(row.date)) return null
    const start = dayStartMs(row.date)
    if (row.op === 'after') return { prop: { id: row.field, gte: start } }
    if (row.op === 'before') return { prop: { id: row.field, lt: start } }
    return {
      all: [
        { prop: { id: row.field, gte: start } },
        { prop: { id: row.field, lt: dayStartMs(shiftISO(row.date, 1)) } },
      ],
    }
  }
  if (row.field === '') return null
  const op: DraftOp = row.op
  const v = row.value
  if (op === 'exists') return { prop: { id: row.field, exists: v !== 'false' } }
  if (op === 'empty') return { prop: { id: row.field, empty: v !== 'false' } }
  // 空输入框＝还没填；「等于空串」由 `literalText` 写成 `""`，不是空输入
  if (v.trim() === '') return null
  if (op === 'contains') return { prop: { id: row.field, contains: v } }
  const lit = literalOf(v)
  if (op === 'eq') return { prop: { id: row.field, eq: lit } }
  if (op === 'neq') return { prop: { id: row.field, neq: lit } }
  if (op === 'gt') return { prop: { id: row.field, gt: lit } }
  if (op === 'gte') return { prop: { id: row.field, gte: lit } }
  if (op === 'lt') return { prop: { id: row.field, lt: lit } }
  return { prop: { id: row.field, lte: lit } }
}

/** 树节点 → 条件；没填完的行返回 `null` */
export function queryNodeOfTree(node: TreeNode): QueryNode | null {
  let body: QueryNode
  if (node.kind === 'leaf') {
    const n = treeNodeOfRow(node.row)
    if (!n) return null
    body = n
  } else {
    /**
     * **空组＝没有条件**，返回 `null`（＝未完成）而不是 `{all:[]}`。
     *
     * `{all:[]}` 在判定里是**恒真**（`[].every`）——把「还没条件」拼成它，
     * 结果就是整个库。而用户此刻看到的是一个空组，心里想的是「还没开始筛」。
     * 空组与「有行但没填完」走同一条出路：`specOfTree` 把它收成 `{any:[]}`（永不命中）。
     */
    if (node.items.length === 0) return null
    const children: QueryNode[] = []
    for (const child of node.items) {
      const n = queryNodeOfTree(child)
      if (!n) return null
      children.push(n)
    }
    body = node.mode === 'all' ? { all: children } : { any: children }
  }
  /**
   * **方向在内、「非」在外**：`{not:{up:body}}`。
   *
   * 另一种 `{up:{not:body}}`（祖先里存在一块**不**满足）语义不同，
   * 语言层合法但树不生成它、也不拆它（只读 JSON）——一个语义不许两种形状。
   */
  if (node.dir) body = dirNode(node.dir, body)
  return node.not ? { not: body } : body
}

/** 树上有没有没填完的行（有 ⇒「应用」禁用；不静默丢掉用户刚敲的那一行） */
export function treeIncomplete(node: TreeNode): boolean {
  if (node.kind === 'leaf') return treeNodeOfRow(node.row) === null
  // 刚加的空组也算没填完：它拼出来是「一条都不命中」，当场写进去结果会先清空再回来
  return node.items.some((c) => (c.kind === 'group' && c.items.length === 0) || treeIncomplete(c))
}

/** 树草稿 → `QuerySpec`（已 canonical） */
export function specOfTree(draft: TreeDraft): QuerySpec {
  const root = draft.root
  if (draft.synthesizedRoot && root.items.length === 1) {
    const child = queryNodeOfTree(root.items[0]!)
    let where: QueryNode = child ?? { any: [] }
    // 合成根上的方向也是真的（用户给这一条条件挂了方向）：`{up:C}`，不要再包一层 `all`
    if (root.dir && child) where = dirNode(root.dir, where)
    where = root.not ? { not: where } : where
    return finish(where)
  } else if (draft.synthesizedRoot && root.items.length === 0) {
    // 合成根被清空 ＝「还没有条件」；不沿用 all 的恒真（那会把全库倒出来）
    return finish({ any: [] })
  }
  return finish(queryNodeOfTree(root) ?? { any: [] })

  /** 把 sort／limit／锚带上（三条出口共用一份，免得某条路漏掉一格） */
  function finish(where: QueryNode): QuerySpec {
    const out: QuerySpec = { where }
    if (draft.sort && draft.sort.length > 0) out.sort = draft.sort.map((s) => ({ ...s }))
    if (typeof draft.limit === 'number' && draft.limit > 0) out.limit = Math.floor(draft.limit)
    if (draft.todayFrom === 'host') out.todayFrom = 'host'
    return canonicalSpec(out)
  }
}

/** 树上条件条数（叶子数，不含组）——抬头 chip 与面板标题用 */
export function treeLeafCount(node: TreeNode): number {
  if (node.kind === 'leaf') return 1
  return node.items.reduce((n, child) => n + treeLeafCount(child), 0)
}

/**
 * 草稿里**已经圈出的那批块**：把没填完的行摘掉后拼回 spec；一条完整的都没有 ⇒ `undefined`。
 *
 * 覆盖率候选（字段下拉按这批结果排序）的分子分母从这儿来——跟着**草稿**走，不跟已存储的
 * spec：弹层树是草稿制，改动点「应用」才落，跟随存储值会让「刚加的标签行」参与不了收窄。
 * 摘行而不是整树作废：一条没填完的属性行不该把「已钉住的标签」那批块也抹掉——
 * 未完成的行还不是问题的一部分，沉默地等它填完就是了。
 *
 * ⚠️ 摘行是**放宽**：`all` 组少一条约束、批次变大——这是候选排序的启发式分母，
 * 不是求值语义（「应用」仍走 `specOfTree`，未完成照旧禁用）。
 */
export function batchSpecOfDraft(draft: TreeDraft): QuerySpec | undefined {
  const root = pruneIncomplete(draft.root)
  if (root === null || root.kind !== 'group') return undefined
  const spec = specOfTree({ ...draft, root: root as TreeGroup })
  return isEmptyWhere(spec.where) ? undefined : spec
}

/** 摘掉没填完的行；组被摘空 ⇒ 整组摘掉（`all`/`any` 一样：空组不承载约束） */
function pruneIncomplete(node: TreeNode): TreeNode | null {
  if (node.kind === 'leaf') return treeNodeOfRow(node.row) === null ? null : node
  const items: TreeNode[] = []
  for (const child of node.items) {
    const kept = pruneIncomplete(child)
    if (kept) items.push(kept)
  }
  if (items.length === 0) return null
  return { ...node, items }
}

/* ------------------------------------------------------------ 拖动 */

/** 落在目标的前面／后面，或叠上去（两条合成「满足一条就行」） */
export type TreeDrop = 'before' | 'after' | 'join'

function parentIn(group: TreeGroup, node: TreeNode): TreeGroup | null {
  if (group.items.includes(node)) return group
  for (const child of group.items) {
    const hit = child.kind === 'group' ? parentIn(child, node) : null
    if (hit) return hit
  }
  return null
}

const plain = (g: TreeGroup): boolean => !g.not && g.dir === undefined

/**
 * 收拾结构：空组摘掉，只剩一条的普通组拆开，根下只有一个普通组就让它当根。
 * 挂着「非」或方向的组不拆——那一格说的是整组。
 * 界面上看不见根组，所以改过之后根只剩一条就按单条存：`{tag:'a'}` 不会变成 `{all:[{tag:'a'}]}`。
 */
export function tidyTree(draft: TreeDraft): void {
  const visit = (g: TreeGroup): void => {
    g.items = g.items.flatMap((c): TreeNode[] => {
      if (c.kind === 'leaf') return [c]
      visit(c)
      if (c.items.length === 0) return []
      return c.items.length === 1 && plain(c) ? c.items : [c]
    })
  }
  visit(draft.root)
  if (draft.root.items.length === 1 && plain(draft.root)) draft.root.mode = 'all'
  const only = draft.root.items[0]
  if (draft.root.items.length === 1 && only?.kind === 'group' && only.mode === 'all' && plain(only)) draft.root = only
  draft.synthesizedRoot = true
  boxRoot(draft)
}

/**
 * 界面上最外层永远是「全部满足」：整条规则是「满足任意一条」（或整组反着问）时，把它收成里面的一组。
 * 不收的话，「再加一条」会加进那个「任意」里——本想缩小范围，结果反而变多。
 * 只换草稿的摆法：没改过就拼回去，字节与原来一样。
 */
export function boxRoot(draft: TreeDraft): void {
  const root = draft.root
  // 空查询的 any:[] 只表示无命中。新建和删光都不能把「或」、否定或方向留给下一条。
  if (root.items.length === 0) {
    draft.root = { kind: 'group', mode: 'all', not: false, items: [] }
    draft.synthesizedRoot = true
    return
  }
  if (root.mode === 'all' && plain(root)) return
  const only = root.items[0]!
  // 收拾到只剩一条：「非」与方向落到这一条自己身上，不为它单套一组
  if (draft.synthesizedRoot && root.items.length === 1 && !only.not && only.dir === undefined) {
    only.not = root.not
    if (root.dir) only.dir = root.dir
    draft.root = { kind: 'group', mode: 'all', not: false, items: [only] }
    return
  }
  draft.root = { kind: 'group', mode: 'all', not: false, items: [root] }
  draft.synthesizedRoot = true
}

/** 给一条配一个伴：外面是「全部满足」就合成「任意一条」，反过来同理；已经在组里的加进那组用组尾那颗 */
export function pairTreeNode(draft: TreeDraft, node: TreeNode, added: TreeNode): boolean {
  const parent = parentIn(draft.root, node)
  if (!parent) return false
  parent.items[parent.items.indexOf(node)] = { kind: 'group', mode: parent.mode === 'all' ? 'any' : 'all', not: false, items: [node, added] }
  return true
}

/** 一组怎么算数。「不全满足」（非且）界面上不给选，但库里有就照实说 */
export type GroupRule = 'all' | 'any' | 'none' | 'notAll'

export const groupRuleOf = (g: TreeGroup): GroupRule => (g.not ? (g.mode === 'any' ? 'none' : 'notAll') : g.mode)

export function setGroupRule(g: TreeGroup, rule: 'all' | 'any' | 'none'): void {
  g.not = rule === 'none'
  g.mode = rule === 'all' ? 'all' : 'any'
}

/** 把一组拆回外面那层；挂着「非」或方向的组拆了意思就变了，不拆 */
export function splitTreeGroup(draft: TreeDraft, group: TreeGroup): boolean {
  const parent = parentIn(draft.root, group)
  if (!parent || !plain(group)) return false
  parent.items.splice(parent.items.indexOf(group), 1, ...group.items)
  tidyTree(draft)
  return true
}

/** 把一条（或一组）挪到另一条旁边或叠上去；挪不了（目标在自己里面、原地不动）返回 `false` */
export function moveTreeNode(draft: TreeDraft, node: TreeNode, target: TreeNode, drop: TreeDrop): boolean {
  if (node === target || (node.kind === 'group' && parentIn(node, target) !== null)) return false
  const from = parentIn(draft.root, node)
  const to = parentIn(draft.root, target)
  if (!from || !to) return false
  const before = from.items.indexOf(node)
  from.items.splice(before, 1)
  const at = to.items.indexOf(target)
  if (drop === 'join' && to.mode !== 'any') to.items[at] = { kind: 'group', mode: 'any', not: false, items: [target, node] }
  else {
    const slot = drop === 'before' ? at : at + 1
    to.items.splice(slot, 0, node)
    if (from === to && slot === before) return false
  }
  tidyTree(draft)
  return true
}
