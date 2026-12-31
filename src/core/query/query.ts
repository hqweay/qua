/**
 * **查询**：一个块要「显示哪些块」的声明。
 *
 * 三层分工，别混：
 *   · **条件**（本文件的 `QuerySpec`）——「选谁、按什么序」，写成 `canonical JSON` 存进块属性 `_query`；
 *   · **结果集**（`runQuery` 的输出）——一次**求值**，**冻结**的是「成员与顺序」；
 *   · **内容**——永远按 `block id` 现读现渲染（D5：集合冻、内容不冻）。
 *
 * ⚠️ 这里零 DOM、零持久化：求值只吃森林（指向边住在块内容里），所以能直接单测。
 * ⚠️ 接索引后本文件是**语义的唯一实现**：`evaluateQuery`（walk）与 `evaluateQueryIds`
 *    （候选迭代）共用同一份 matcher／`applySort`／回退判据；索引路径见 `index-port.ts`
 *    的 `queryByIndex`；`QuerySpec` 仍是那个 canonical JSON。
 */
import { contentMatches, joinMatchWords, matchWords, type ContentMatch } from '../search/content-match.ts'
import { authoredTextOf, blockTypeOf, hasList, isAutomationBlock, isJournalBlock, isPropDefBlock, isQueryBlock, isRecordHost, assetSourceOf, remoteUrlOf, type Block, type IdentityKind } from '../model/model.ts'
import { remoteMediaOf } from '../infra/remote-media.ts'
import { ASSET_TYPE } from '../model/types.ts'
import { assetKindOf, isAssetKind, type AssetKind } from '../infra/assets.ts'
import { MARK_KINDS, isMarkable, normMarks, type Content, type Marks } from '../model/runs.ts'
import { walkForest } from '../model/walk.ts'
import { findPath } from '../model/tree.ts'
import { tagIdsOf, tagMemberIds } from '../identity/tags.ts'
import { membersOf } from '../identity/tag-tree.ts'
import { buildAdjacency, type Adjacency } from '../relations/hierarchy.ts'
import { dayStartMs, journalDateInChain, journalDays, shiftISO, todayISO } from '../identity/journal.ts'
import { displayTextOf } from '../identity/alias.ts'
import { systemFieldOf, type FieldOp } from '../props/fields.ts'
import {
  allPropDefs,
  fieldTableOf,
  isQueryableField,
  readField,
  rowDeriveOf,
  type FieldTable,
  type RowDerive,
} from '../props/props.ts'
import { evaluateRollup, parseRollup, readRollup, type RollupEvaluator } from '../rollup.ts'
import { isRefKind, relationEdgesOfForest, REFERENCE_KINDS, type RefKind, type RelationEdge, type RelationKind } from '../relations/relations.ts'
import { annotatesPairsOf } from '../relations/annotates.ts'
import { compareRanks } from '../infra/order.ts'
import type { KbClient } from '../kb/types.ts'
import { isRelationPath, relationPathIds, type PathIndex, type RelationPath } from './relation-path.ts'
import { getLocale } from '../infra/msg.ts'

/**
 * 本地化字符串比较**只建一次**：旧写法在 `compareValues` 里每次比较都
 * `new Intl.Collator`（或传 options 的 `localeCompare`），排序 10k 命中时
 * 光构造 collator 就有几十万次。只读、无状态，模块级共享安全。
 */
const ZH_COLLATOR = new Intl.Collator('zh-Hans-CN', { numeric: true })
const EN_COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/* ------------------------------------------------------------ 条件形状 */

/**
 * 条件**原子**。够表达「反链」「某标签下的块」「某天之后改过的待办」这类常见诉求，
 * 且每一种都能用一次线性扫描算出来（不用索引）。
 *
 * ⚠️ **能用通用属性条件表达的，就别造专用键**：专用键每多一个，`canonicalSpec` 就要多一支，
 *    漏一处 = 条件存进 `_query` 时被静默丢掉（而丢掉的后果是「条件没变、结果却对不上」）。
 *
 * ⚠️ **待办没有专用键**：三态用属性条件就能写全 ——
 *    「不是任务」＝ `{prop:{id, exists:false}}`、「未完成」＝ `{prop:{id, eq:false}}`、
 *    「已完成」＝ `{prop:{id, eq:true}}`。曾经有一个 `{todo}` 原子，理由是「有槽未填」
 *    （屏幕上画着空心方框的块）用属性条件问不出来；那条理由的病根在**读通道**：
 *    判「有没有这一栏」只看了值，漏了 `_ownProps` 与**标签声明**。
 *    读侧归一之后（`core/props.ts` 的 `readField`）三态只剩一种写法，专用键就是第二份答案。
 *
 * 组合：`{ all: [...] }` / `{ any: [...] }` / `{ not: ... }`，可嵌套。
 * ⚠️ **不加 `mentions`**：未链接提及＝`text` 里出现某个词，那是全文检索的事，
 *    塞进这里会让「引用」与「文本匹配」变成同一个东西，反链语义当场糊掉。
 */
/**
 * `ref` 的值位：字符串＝默认的全部引用 kind；对象＝可收窄到某几类。
 *
 * `inline` 是正文里的 `[[ ]]` 与行内实例胶囊（`#名` 指向记录的那一枚），
 * `property` 是 `kind:'ref'` 的属性值，`embed` 是露面。
 * 标签归属**不在**这里：它是分类（`tag`），不是引用。
 */
export interface RefTarget {
  /** 目标块 id；**缺省＝不限目标**（「这块引用了别的东西」，`{ref}` 不指名） */
  to?: string
  kind?: RefKind | readonly RefKind[]
}

/** 从锚点块沿具名关系路径可达的块（路径是冻结的具名预设，不是引用边本身） */
export function usesRelationPath(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesRelationPath)
  if ('any' in node) return node.any.some(usesRelationPath)
  if ('not' in node) return usesRelationPath(node.not)
  if ('up' in node) return usesRelationPath(node.up)
  if ('down' in node) return usesRelationPath(node.down)
  if ('near' in node) return usesRelationPath(node.near)
  return 'related' in node
}

/** 条件里的 ref 目标 id；不限目标时为 undefined。 */
export function refTargetOf(ref: string | RefTarget): string | undefined {
  return typeof ref === 'string' ? ref : ref.to
}

/** 条件里的 ref kind（缺省＝全部引用 kind） */
export function refKindsOf(ref: string | RefTarget): readonly RefKind[] {
  if (typeof ref === 'string') return REFERENCE_KINDS
  if (ref.kind === undefined) return REFERENCE_KINDS
  if (typeof ref.kind === 'string') return [ref.kind]
  return ref.kind
}

/**
 * **语义判据值域**（`{role}` 的封闭值域）。
 *
 * 一份常量，五处消费（AST 联合、`ROLE_MATCHERS`、条件树解析守卫、`TreeRow`、值下拉）
 * ——加一个值时要改的是**判据**，不是五张清单。缺一份的表现各不相同：少了守卫，
 * 条件树拆不动新值（退化成只读 JSON）；少了判据，行选得出来但恒不命中（更糟：不报错）。
 *
 * 顺序**就是**值下拉的顺序，所以它是显式写死的一份，不从集合拼接（拼接会把新值
 * 挪到末尾，改变用户已经熟悉的相对次序）。
 *
 * 与外观面 `IDENTITY_KINDS` 的关系见文件下方的两条类型断言。
 */
export const ROLE_KINDS = ['journal', 'page', 'tag', 'doc', 'note', 'schema', 'query', 'automation'] as const
export type RoleKind = (typeof ROLE_KINDS)[number]

/**
 * 编译期集合断言：**外观面身份 ⊆ 查询值域**，且查询专有的差集恰好只有备注与资料库文档两格。
 *
 * 加一种身份却忘了让它可查 ⇒ 编译错；多出一种「不是身份的查询专有值」⇒ 也编译错
 * （要求显式决定它算不算身份）。
 *
 * ⚠️ 两条都是 `export` 的：`noUnusedLocals` 对未使用的 `type` 也报（TS6196），
 *    「导出的类型契约」是让断言留在编译期、又不引入运行时死代码的唯一办法。
 *    消费方就是编译器本身，没有运行时代码会 import 它们。
 */
export type Assert<T extends true> = T
export type QueryOnlyRole = Exclude<RoleKind, IdentityKind>
export type RoleKindsCoverIdentity = Assert<Exclude<IdentityKind, RoleKind> extends never ? true : false>
export type QueryOnlyRolesAreNoteAndDoc = Assert<
  Exclude<QueryOnlyRole, 'note' | 'doc'> extends never
    ? 'note' extends QueryOnlyRole
      ? 'doc' extends QueryOnlyRole
        ? true
        : false
      : false
    : false
>

/** 是不是一个已知身份值（读侧对未知值降级成只读 JSON，不猜着拆） */
export function isRoleKind(v: unknown): v is RoleKind {
  return typeof v === 'string' && (ROLE_KINDS as readonly string[]).includes(v)
}

export type QueryNode =
  /**
   * 指向 `targetId` 的块（反链的最小形态：只认 id，不认 label）。
   *
   * **不限目标**（对象形态缺 `to`）＝「这块引用了别的东西」：存在任一条指定 kind 的
   * 出向引用边。它**不是恒真条件**——「有引用」是有意义的判定；kind 缺省五类全算
   * （inline／property／embed／tagMention／cites，与指名时同一口径）。正文里的 `#名` 按**目标身份**分两半：
   * 目标是标签类 ⇒ 行内标签（`tagMention` 边，也算引用；它的分类语义由 `{tag}` 原子另答）；
   * 目标是记录（行内实例胶囊）或普通块 ⇒ `inline` 引用，与 `[[ ]]` 同一问。
   * 判据在 `relations.ts` 的边生成处，与渲染层 `refKindOf` 同一份目标身份读法。
   */
  | { ref: string | RefTarget }
  /**
   * 从锚点块沿具名关系路径可达的块。
   *
   * 路径是冻结的预设词汇（`RELATION_PATHS`），不是引用边谓词本身——所以不借 `ref` 的壳，
   * 也没有 `kind` 收窄轴（路径预设自己决定经过哪些边）。
   */
  | { related: { to: string; path: RelationPath } }
  /**
   * 带某个标签的块：值是**块 id**（与 `{prop}` 同一条「键是 id」纪律——改名不影响查询语义）；
   * id 解析不到活着的块就是空集。`_tags` 存 id：目标不必带 `tag` 露面（无别名的实例
   * 被宿主按原 id 选作块标签时，归属/成员仍按 id 成立）。
   *
   * 两态：字符串＝只算**直读**归属（存量查询的写法，语义不变）；
   * 对象＋`desc:true` ＝ **含子标签**（「算作」：沿下级标签展开成员）。
   * 同一个问题（「这个标签有哪些成员」）在库里有**一条**判据
   * （`identity/tag-tree.ts` 的 `membersOf`）；查询默认问的是更窄的那一问。
   */
  | { tag: string | { id: string; desc?: true } }
  /**
   * 正文问法：
   *   · 字符串：正文逐字包含某串（**空串拒形**，contains 空串恒真）——存量条件与 `$self` 的写法；
   *   · `{nonempty}`：有正文。
   */
  | { text: string | { nonempty: true } }
  /**
   * 在**检索文档**（正文、名字、标签、属性、引用名）里找这几个词（`search/content-match.ts`）。
   * 这是一条独立的派生投影谓词，不是 `{text}` 的第三种问法。
   */
  | { search: ContentMatch }
  /**
   * **这一块的身体是什么能力**（`image` 放大看 / `book` 阅读）。
   *
   * 问题问的是**身体**，不是块形状：图与书都是 `core/asset`（同一个 TypeDecl），
   * 差别只在 `_asset` 指向的字节 mime。所以它是一条派生谓词：
   *   · 不落盘（mime 的唯一真相是资产表；写进块＝第二真相，索引未就绪时还会静默假阴性）；
   *   · 值域是**能力**不是格式（pdf/epub 合成 book），加一种身体只加一个值，不动类型轴；
   *   · 求值需要注入 `assetKindOf(hash)`（`QueryEnv`）；没有注入 ⇒ 不命中，
   *     不猜一个「看起来像」的答案。
   *
   * 与 `{prop:{id:'_type',eq:'core/asset'}}` 的关系：那一问是「有没有身体」，
   * 这一问是「身体是哪一类」——两问两答，不是同一件事的两种写法。
   */
  | { asset: AssetKind }
  /**
   * **有子级**（直接子块 ≥1，可见树口径与 `{down}` 同一条：属性定义的子树不进判定）。
   *
   * 只留真值档：`{children:false}` 与 `{not:{children:true}}` 是同一件事的两种字节，
   * 「叶子块」由 `not` 表达 —— 一个语义不许两种形状（与 `{ref}` 不限目标同一条判据：
   * 「没有子级」不是恒真条件，否定是有意义的判定，所以它归「非」那一格管）。
   * children 是结构事实不是属性槽，不进 `{prop}` 白名单——`_children` 会是第二份写法。
   */
  | { children: true }
  /**
   * 某属性**等于某值**，或**有没有这一栏**。
   *
   * 属性条件是**通用路径**：键是定义块的 id（不是名字），所以改显示名不影响查询语义；
   * 类型、日期这类身份位也是 `props` 里的槽，所以同一个条件能把它们都问到。
   * `Object.is` 让 `false` 与 `undefined`（未填）严格区分开。
   *
   * `eq` 与 `exists` **互斥**；同时给时按 `exists` 判（不猜）。
   * 「有没有这一栏」问的是 `core/props.ts` 的 `fieldDeclared`（值 ∪ 自有槽 ∪ 标签声明），
   * 不是「值键在不在」—— 后者会让标签声明的字段、面板刚加的空槽从查询里消失。
   *
   * ⚠️ **id 有守卫**（`core/props.ts` 的 `isQueryableField`）：只认属性定义块的 id
   *    与系统槽白名单（`_date`／`_kind`／`_type`／`_aliases`／`_tags`／
   *    `core/created`／`core/modified`）。系统槽逐项问模型判据，不读 `props` 裸键 ——
   *    否则 `exists` 会比模型宽（`_date: ''` 的块会被当成日记）。
   *
   * ⚠️ **布尔属性声明了就等于 `false`**（勾选框没有「未填」这一态）。所以
   *    `{prop:{id, eq:false}}` 命中「点了但没做完」，也命中「一次都没点过、靠标签声明的」。
   */
  | { prop: { id: string } & PropOp }
  /**
   * **就是这一块**（身份判定，不是成员判定）。
   *
   * 与 `ref` 的分工：`ref` 问「谁引用了它」，这一条问「它自己」。
   */
  | { is: string }
  /**
   * **存在一个祖先**满足这个条件（祖先链**不含自己**）。
   *
   * 方向是独立的一轴，不是另一种组：任意条件都能套进任意方向，
   * 所以「上级匹配所有／任一」「链条里匹配」不必各造一个组。
   * 「在某一天下面」＝ `{up:{all:[{role:'journal'},{prop:{id:'_date',eq:'2026-10-20'}}]}}`；
   * 天自己不会入选——它的祖先链里没有自己。
   */
  | { up: QueryNode }
  /** **存在一个子孙**满足这个条件（子树不含自己） */
  | { down: QueryNode }
  /** 自己／祖先／子孙 **任一处**满足这个条件 */
  | { near: QueryNode }
  /**
   * **是某种东西**的块本身（成员条件，可兼位）。
   *
   * ⚠️ 与方向原子的分工写死：`{up}`／`{down}` 问的是**位置**（谁在谁下面），
   *    `{role:'journal'}` 问的是**身份**（这块是不是日记）。「某一天下面」是
   *    `{up:{prop:{id:'_date',eq}}}`（相对日期就是 `eq:{rel:{days}}`）：
   *    方向与条件正交之后，它可进 `any`／`not`，也不偷换候选集。
   * ⚠️ 逐值分发到**既有唯一判据**，不另设第二份答案：journal 的判据只有「`_date` 在不在」，
   *    page／tag／doc 的判据只有「`_lists` 里有没有对应露面」——身份由数据推出，查询问的就是这份判据。
   *    `tag` 的续支由日记的内置栏「当日新建」兑现（它要问「今天开的页或标签」）。
   *    `note`（备注）的判据只有「`_annotates` 在不在」——与日记同构，不认类型标记。
   *    `schema`／`query`／`automation` 是三种由数据派生的身份（`_kind`／`_query`／`_automation`）。
   *    ⇒ 备注与资料库文档可查但**不是外观身份**，是查询专有的两格（见文件头的断言）。
   */
  | { role: RoleKind }
  /**
   * **正文里存在一段带这组 marks 的内容**（run.marks ⊇ 给定键值，子集匹配）。
   *
   * 没指定的轴不参与判定——`{mark:{bg:'red'}}` 命中「有红底字的块」，不管它有没有
   * 同时加粗；与 `toggleMark` 的「一格」语义同一条人话。**子集不是全等**：
   * 全等会让「加粗的红字」从「红字」的查询里消失，那不是用户想问的。
   *
   * 参与判定的 run：text／ref／link（给引用加粗是真实格式）；asset 结构上不许带
   * marks（写入红线剥掉），天然不参与。实现＝一次线性扫描。
   *
   * ⚠️ **空 marks 恒真 ⇒ 形状校验拒绝**（`isQueryNode` 判 ill-formed、构建器不产空行）：
   *    `{mark:{}}` 命中全库，一条写歪的条件看起来像「这条条件成立」——同 `{prop}` id 守卫。
   * ⚠️ 与 `{text}` 是**两个独立的存在量化**：`{text:'X'}` ∧ `{mark:{bg}}` ≠ 「X 那段字带红底」
   *    （会伪命中「另一处有红底」的块）。同一段的组合语义将来扩 `{text}` 值位表达，
   *    不在这里造第二种写法。
   * ⚠️ marks 的 canonical 形状复用 `normMarks`（固定键序）——与 run 上的 marks 同一份
   *    归一化口径，`specKey` 与往返断言免费。
   */
  | { mark: Marks }
  /**
   * **正文里有外链 run**；`url` 给了比 contains（大小写不敏），缺省＝「有外链即可」。
   *
   * 「有外链」**不是恒真**（与 `{mark:{}}` 的空值恒真两回事），所以不需要守卫；
   * 但 `url:''` 是伪条件（空串 contains），`canonicalNode` 归一成不带 url。
   */
  | { link: { url?: string } }
  | { all: QueryNode[] }
  | { any: QueryNode[] }
  | { not: QueryNode }

/** 一个排序键：按**属性 id** 取值升/降序（与属性条件同一个理由：键是 id，改名不影响语义） */
/**
 * 属性条件上的**一个算子**（`{prop:{id}}` 与它组合）。
 *
 * 为什么是「一个算子」而不是「一串算子」：多个算子写在同一条上时，
 * `canonicalSpec` 要判 `and` 还是 `or`，而那个问题在**条件树**那一层已经有了答案
 * （`all`／`any`）。在这里再造一个组合层，等于让同一件事有两种写法。
 *
 * 九个算子分三组，语义各不同：
 *
 * | 组 | 算子 | 判据 |
 * |---|---|---|
 * | 值比较 | `eq`／`neq`／`contains`／`gt`／`gte`／`lt`／`lte` | **有这一栏**才比（没有就是不匹配） |
 * | 栏存在 | `exists` | 值 ∪ 自有槽 ∪ 标签声明（`false` ＝ 这块没有这一栏） |
 * | 空/非空 | `empty` | 值算不算空（`undefined`／`null`／`''`／`[]`） |
 *
 * ⚠️ `empty` 与 `exists` **必须分开**：文本字段「有这一栏、还没填」是前者的典型问法，
 *    「这块没有这一栏」是后者。合成一个算子，就再也问不出前者。
 * ⚠️ **布尔属性没有「未填」**：声明了就按 `false` 读（见 `core/props.ts` 的 `readField`）
 *    ⇒ 对它而言 `empty:true` 只剩「这块没有这一栏」一种命中（与 `exists:false` 同义）。
 * ⚠️ `neq` 只对**有这一栏**的块成立（与 `eq` 同一条口径）。「没有这一栏」也算「不等于」
 *    的话，`neq` 会突然变成「绝大多数块」，而那不是用户想问的。
 * ⚠️ 一条属性条件**恰好一个算子**，写两个会被 `isQueryNode` 拒形；组合走 `all`／`any`。
 */
export type PropOp =
  | { eq: unknown }
  | { neq: unknown }
  /** 正文/值里含这一串（数组按任一元素判，其余按字符串化判） */
  | { contains: string }
  | { gt: unknown }
  | { gte: unknown }
  | { lt: unknown }
  | { lte: unknown }
  | { exists: boolean }
  | { empty: boolean }

export interface SortKey {
  by: string
  dir: 'asc' | 'desc'
  /** 只给 `by:'random'` 用：同一份种子 ⇒ 同一个「随机」序（成员顺序是冻结契约的一部分，每次刷新换一批就没法回访） */
  seed?: number
}

/**
 * 整个查询：条件 ＋ 顺序。
 *
 * ⚠️ **没有「范围」**：原 `scope`（这一块之下／全库）已并进方向轴——
 *    「这一块之下」＝条件 `{up:{is:'$self'}}`，「全库」＝没有这条。
 *    两条轴答同一件事必漂移，且方向条件能表达范围表达不了的东西
 *    （`{up:{tag:X}}`、`{not:{up:{is:X}}}`）。语义收窄一处：不再含锚块自己。
 *
 * ⚠️ **没有顶层 `todo`**，也**没有 `{todo}` 原子**：三态由属性条件表达
 *    （见 `QueryNode` 那一段）。曾经两种写法并存，于是同一条语义有两份表示，
 *    能同时写上并静默 AND —— 用户看到的是「条件就写了这一条，结果却像两条」。
 */
export interface QuerySpec {
  where: QueryNode
  /**
   * **成员顺序**：取哪些、按什么序（在 `limit` 之前生效）。
   *
   * ⚠️ 与「显示排序」是两件事：显示排序住在视图配置上（`ViewConfig.table.sort`），
   *    点表头只改当前这批成员的显示序，**不重查**。写 `_query.sort` 会让
   *    「按这一列排一下」变成「换一批行」。
   */
  sort?: SortKey[]
  /** 取多少条（在排序之后截断，所以「取最新的 3 天」取得到）；缺省不限 */
  limit?: number
  /**
   * 相对日期值位（`{rel:{days:N}}`）的**基准从哪来**：缺省＝系统今天；`'host'`＝宿主那一天的 `_date`。
   *
   * 锚进 spec 而不进视图配置／设备状态：它改变的是**哪些块命中**（查询语义），
   * 与条件同一个拥有者（`_query`）——换台设备、换个看法，同一份查询的语义不该变。
   * 宿主不是日记块（查询块被搬到普通页）⇒ 按系统今天算（退回缺省语义，
   * 不撒谎也不空集；`$self` 的「永不命中」留给「会命中一切」的危险值，这里不是）。
   */
  todayFrom?: 'host'
}

/* ------------------------------------------------------------ 求值 */

/**
 * **查询上下文**：一次求值相对什么。三件事分开给，不许合并。
 *
 * | 字段 | 回答 |
 * |---|---|
 * | `selfId` | 条件里的 `'$self'` 指谁 |
 * | `excludeIds` | 结果里剔除谁 |
 * | `today` | 相对日期值位的基准日（`'YYYY-MM-DD'`） |
 *
 * ⚠️ 为什么 `selfId` 不再顺带排除：那是两件事被塞进同一个字段的后果 ——
 *    想解析 `$self`，就不得不把它从结果里去掉；而「查询块自己不该出现在自己的结果里」
 *    与「宿主不该出现在挂载区里」是**各自独立**的两条规则，合并之后只能成对表达。
 * ⚠️ `today` 是**解析完的具体日期**，不是 `'host'` 那个开关：进冻结键的必须是
 *    「这一次求值相对哪天」——跨天之后冻结结果才算真过期。
 */
export interface QueryContext {
  selfId?: string
  excludeIds?: readonly string[]
  today?: string
}

/** 上下文的**稳定串**（冻结结果的判据之一；顺序无关 ⇒ 排序后再拼） */
export function contextKey(ctx: QueryContext): string {
  const ex = [...new Set((ctx.excludeIds ?? []).filter((x) => typeof x === 'string' && x !== ''))].sort()
  return JSON.stringify({ selfId: ctx.selfId ?? null, excludeIds: ex, today: ctx.today ?? null })
}

/**
 * 按上下文求值。**只读**：不写块、不改 `_query`。
 *
 * 走读门面（索引路径），调用方不必持有整片森林。
 */
export function evaluateQuerySpec(
  spec: QuerySpec,
  kb: Pick<KbClient, 'query'>,
  ctx: QueryContext,
): QueryHit[] {
  return kb.query(spec, { selfId: ctx.selfId, excludeIds: ctx.excludeIds, ...(ctx.today ? { today: ctx.today } : {}) })
}

export interface QueryRunInput {
  blocks: readonly Block[]
  /**
   * **宿主块**：条件里的 `'$self'` 按它解析。
   *
   * ⚠️ **它不再顺带把自己从结果里剔除** —— 那是 `excludeIds` 的事。
   *    曾经两件事都随这个字段而来，于是「想解析 `$self`，又不得不排除它」
   *    这种形状无法表达（挂载区的宿主不进结果是位置性质，查询块自己不进结果是
   *    另一条规则，两者曾经只能成对生效）。
   * 普通查询块不传它 ⇒ 条件里的 `$self` 解析不了 ⇒ 空结果（调用方给一行提示）。
   */
  selfId?: string
  /** 结果里剔除这些块（`selfId` 之外的独立一条） */
  excludeIds?: readonly string[]
  /** `{asset}` 的读面（与 `QueryEnv.assetKindOf` 同一份）。缺省 ⇒ 该条件不命中。 */
  assetKindOf?: (hash: string) => AssetKind | null
  /**
   * 相对日期值位（`{rel:{days:N}}`）的基准日（`'YYYY-MM-DD'`，本地日历）。
   *
   * 必须由调用方注入、不许在这里读时钟：求值是纯函数（同样输入同样输出），
   * 时钟进来「隔天同结果」就没法单测了（相对日期的验收第一条）。
   */
  today?: string
}

/** 一条结果：块 id ＋ 它在森林里的路径（D8：可编辑列表必须给上下文，否则不知道这条住哪） */
export interface QueryHit {
  blockId: string
  /** 从根到**父块**的祖先链（不含自己）；`[]` ＝ 顶层 */
  path: string[]
}

function walk(blocks: readonly Block[], fn: (b: Block, ancestors: Block[]) => void): void {
  walkForest(blocks, (b, ctx) => {
    /**
     * **属性定义的子树不是内容行**：它的子块是选项、选项的子块是说明 ——
     * 把其中任何一层当查询结果，等于把「这条属性能选什么」当成「库里有这几条内容」。
     *
     * 判据用**祖先链**（不含自己）：`walkForest` 的 visitor 返回 `undefined` 不会剪枝，
     * 只看直接父块会漏掉选项的子块。定义块自己**仍然可查** —— 它是一块有属性的块，
     * `_kind`／`_type` 这类通用属性条件是「哪些定义是日期」的唯一问法。
     */
    const ancestors = ctx.path.slice(0, -1)
    if (isRecordHost(b) || ancestors.some(isPropDefBlock)) return
    fn(b, ancestors)
  })
}

/**
 * 谓词环境：`ref`／`tag` 条件已经**按条件收好**的块集合。
 *
 * 为什么单独立一份：求值有两条路 —— 纯函数路径从森林收集，
 * 索引路径从 `IndexPort` 的表里查表；**判定与顺序只有一份**（`evaluateQuery`），
 * 两条路只许在「环境怎么来」上不同。
 */
export interface QueryEnv extends PathIndex {
  /**
   * **引用条件的读面：按「目标」查，不按「整份 where」并集**。
   *
   * 从前这里是一个 `Set`（整份条件里所有 `{ref}` 目标的来源并集）——
   * 于是同一份条件出现两个不同目标时互相串味：`{all:[{ref:X},{not:{ref:Y}}]}`
   * 会拿「引用 X 或 Y 的块」当「引用 X 的块」，结果静默变空。
   * 现在判定读当前节点自己的目标（这一步），并集不存在了。
   *
   * 表按需建：`where` 里没有 `{ref}` 时给一个恒 `undefined` 的读面，一趟都不扫。
   */
  refSources: RefSources
  /**
   * `{ref}` **不限目标**的读面。表按需建：`where` 里没有「缺 `to` 的 `{ref}`」时缺省
   * ——缺省读面一个块都不命中（`NO_REF_FROMS`），不会静默放宽成「命中全库」。
   */
  refFroms?: RefFroms
  /**
   * `{tag}` 成员表：**按当前节点自己的标签 id 查**，不读整份 where 的并集。
   *
   * 并集会让两个不同标签在同一 `all` 里互相串味：`{all:[{tag:A},{tag:B}]}` 退化成
   * `any`（只带 A 的块也命中两个原子）——与上面 `{ref}` 修复前同一族 bug。
   * 候选层另取这些集合的并集（宽表只答 ⊇ 真命中），判定层必须逐条件精确。
   */
  tags: ReadonlyMap<string, ReadonlySet<string>>
  /**
   * **标签原子直读主体**（事件引擎的 before/after 主体适配专用）：置位时 `{tag}` 判定
   * 读**传入块自己的标签账**，不查 `tags` 成员集。为什么要注入位：reactor 跑在索引修补
   * **之前**，走成员集读到的成员表是事务前的（after 侧会读到旧账）；而 before 侧的主体
   * 根本不在索引里，成员集对它永远为空。两种注入面（直读主体的账 vs 按成员集）是
   * **同一份判据的两个读源**——成员集本身也是从各块的标签账推出来的。
   */
  blockLocalTags?: true
  /**
   * **字段读取表**：判「这块有没有这一栏」要看标签声明与定义 kind，
   * 两条求值路径都必须给同一份（`core/props.ts` 的 `fieldTableOf`）。
   */
  fields: FieldTable
  /**
   * **资产 hash → 身体能力**（`{asset}` 谓词的读面；资产表在库里的那份真相）。
   * 缺省＝没有资产索引：条件不命中（不把「不知道」当成「不是书」）。
   */
  assetKindOf?: (hash: string) => AssetKind | null
  /** 按 id 找块：`{search}` 要读标签、属性、引用目标的名字。缺省 ⇒ 只在这一块自己的字里找 */
  find?: (id: string) => Block | undefined
  /**
   * 相对日期值位的基准日（调用方注入；缺省 ⇒ 相对日期不命中，不猜一个「今天」）。
   *
   * 它住在环境而不是条件里：基准是「这一次求值相对哪天」，同一份条件
   * 隔天该有另一份答案——写进条件就是又把今天固化了一遍。
   */
  today?: string
  /**
   * 结果里剔除这些块。
   *
   * 它不进 spec，因为「看不见自己」是**位置**的性质（挂在这一块下面、或这就是
   * 查询块自己），不是条件的性质：写进条件就成了「同一份条件换个地方求值结果不同」。
   *
   * ⚠️ 与 `selfId` 分开：那条只负责解析 `'$self'`，不再顺带排除。
   */
  excludeIds?: ReadonlySet<string>
}

/**
 * 引用条件的读面：**目标块 → （引用种类 → 来源块集合）**。
 *
 * 没有人指向它时返回 `undefined`（不是空 Map：一条边都没建过的目标不该在表里留格子）。
 * 返回的集合是**只读快照**，调用方不许改。
 */
export type RefSources = (targetId: string) => ReadonlyMap<RelationKind, ReadonlySet<string>> | undefined

/**
 * 「这块自己发过哪些 kinds 的引用边」——`{ref}` **不限目标**时的读面。
 * 与 `RefSources` 同一次扫描顺带建（纯函数路径）；索引路径按块懒查 `outgoing`。
 */
export type RefFroms = (blockId: string) => ReadonlySet<RelationKind>

/** 没有 `{ref}` 条件时的读面：一个块都不命中，且不建表 */
const NO_REF_SOURCES: RefSources = () => undefined

const NO_REF_FROMS: RefFroms = () => new Set()

/**
 * 条件里有没有 `{ref}`。两条求值路径都用它决定「要不要建引用表」——
 * 纯 `tag`／`text` 查询不该为引用条件付一次全林扫描。
 */
export function usesRef(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesRef)
  if ('any' in node) return node.any.some(usesRef)
  if ('not' in node) return usesRef(node.not)
  if ('up' in node) return usesRef(node.up)
  if ('down' in node) return usesRef(node.down)
  if ('near' in node) return usesRef(node.near)
  return 'ref' in node || 'related' in node
}

/** 条件里有没有 `{search}`：只有它要读别的块的名字 */
export function usesMatch(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesMatch)
  if ('any' in node) return node.any.some(usesMatch)
  if ('not' in node) return usesMatch(node.not)
  if ('up' in node) return usesMatch(node.up)
  if ('down' in node) return usesMatch(node.down)
  if ('near' in node) return usesMatch(node.near)
  return 'search' in node
}

function findIn(forest: readonly Block[]): (id: string) => Block | undefined {
  const byId = new Map<string, Block>()
  walkForest(forest, (b) => {
    byId.set(b.id, b)
  })
  return (id) => byId.get(id)
}

/**
 * 条件里有没有「**不限目标**的 `{ref}`」（对象形态缺 `to`）。
 * 两条求值路径都用它决定「要不要建出向表」——指名目标用入向表就够了。
 */
export function usesRefAny(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesRefAny)
  if ('any' in node) return node.any.some(usesRefAny)
  if ('not' in node) return usesRefAny(node.not)
  if ('up' in node) return usesRefAny(node.up)
  if ('down' in node) return usesRefAny(node.down)
  if ('near' in node) return usesRefAny(node.near)
  return 'ref' in node && typeof node.ref !== 'string' && node.ref.to === undefined
}

/**
 * 森林里的引用边 → 引用条件的两张读面（按目标 ＋ 按来源）。**整片森林只扫一趟**，
 * 与 `relationEdgesOfForest` 同一份提取口径（正文引用／属性引用／嵌入都算引用）。
 */
function refTablesOfForest(forest: readonly Block[], paths = false): { sources: RefSources; froms: RefFroms } & PathIndex {
  const byTarget = new Map<string, Map<RelationKind, Set<string>>>()
  const byFrom = new Map<string, Set<RelationKind>>()
  const outgoing = paths ? new Map<string, RelationEdge[]>() : undefined
  for (const e of relationEdgesOfForest(forest).edges) {
    if (outgoing) {
      const edges = outgoing.get(e.from)
      if (edges) edges.push(e)
      else outgoing.set(e.from, [e])
    }
    let perKind = byTarget.get(e.to)
    if (!perKind) {
      perKind = new Map()
      byTarget.set(e.to, perKind)
    }
    let froms = perKind.get(e.kind)
    if (!froms) {
      froms = new Set()
      perKind.set(e.kind, froms)
    }
    froms.add(e.from)
    let ks = byFrom.get(e.from)
    if (!ks) {
      ks = new Set()
      byFrom.set(e.from, ks)
    }
    ks.add(e.kind)
  }
  const empty: ReadonlySet<RelationKind> = new Set()
  return {
    sources: (targetId) => byTarget.get(targetId),
    froms: (blockId) => byFrom.get(blockId) ?? empty,
    ...(outgoing ? { outgoing } : {}),
  }
}

/**
 * 谓词判定与**顺序**的唯一一份实现：按森林先序走，命中即收，
 * 有 `sort` 时按 spec 排序，最后按 `limit` 截断（先排序后截断——「取最新的 3 天」才取得到）。
 *
 * ⚠️ 顺序是契约的一部分（「冻结」保存的是输出的 `blockId[]`）：缺省按森林先序，
 *    索引的插入顺序在挪位之后会漂移，不能拿来当序；`sort` 是 spec 的一部分，
 *    同值时稳定排序保留森林先序。
 * ⚠️ `forest` 是**位置事实的来源**：候选集可以被 `roots` 收窄（锚点／范围），
 *    但 `{up}` 要看得见锚点上面的祖先、`{down}` 要看得见整棵子树——两者不是一回事。
 */
export function evaluateQuery(
  spec: QuerySpec,
  roots: readonly Block[],
  env: QueryEnv,
  forest: readonly Block[] = roots,
  /**
   * 可选**候选集**：必须是真命中的超集（如顶层单标签的成员集）。
   * 它只跳过不可能命中的块——顺序、真实祖先链、去重、`excludeIds` 仍由下面的 walk 决定。
   */
  candidates?: ReadonlySet<string>,
  matcher: Matcher = createMatcher(forest, env),
): QueryHit[] {
  const hits: { blockId: string; path: string[]; block: Block; ancestors: readonly Block[] }[] = []
  /** 收窄过的候选集里，同一块可能既当「后代」又当「候选根」被走到——一条结果只许出现一次 */
  const seen = new Set<string>()
  walk(roots, (b, ancestors) => {
    if (candidates && !candidates.has(b.id)) return
    if (env.excludeIds?.has(b.id)) return
    if (!matcher.matches(spec.where, b)) return
    if (seen.has(b.id)) return
    seen.add(b.id)
    hits.push({ blockId: b.id, path: ancestors.map((a) => a.id), block: b, ancestors })
  })
  applySort(hits, spec.sort, refCountNeeds(spec.sort) ? refTargetCounts(forest) : undefined, env.fields)
  return hits.slice(0, queryLimitOf(spec.limit)).map(({ blockId, path }) => ({ blockId, path }))
}

/** `Array#slice` 截断正分数；NaN 与负值的有效结果数为 0。 */
export function queryLimitOf(limit: unknown): number {
  if (typeof limit !== 'number') return Infinity
  return Number.isNaN(limit) ? 0 : Math.max(0, Math.trunc(limit))
}

/** 这份排序要不要 `refCount`（全林边扫描）——两条求值路径各自决定从哪里取 */
export function refCountNeeds(sort: readonly SortKey[] | undefined): boolean {
  return sort?.some((s) => s.by === 'refCount') === true
}

/** 目标 → 指向它的边条数（现状口径：**全部关系边**，不只是引用；与 `inboundRefCount` 不同） */
export function refTargetCounts(forest: readonly Block[]): ReadonlyMap<string, number> {
  const m = new Map<string, number>()
  for (const e of relationEdgesOfForest(forest).edges) m.set(e.to, (m.get(e.to) ?? 0) + 1)
  return m
}

/* ------------------------------------------------------------ 候选迭代 */

/**
 * 这份条件**要按整棵树判定**：`down`/`near` 要看候选的子树，`children` 要看子块表。
 *
 * 候选迭代的契约是「标记不足时整次回退」——但 `up` 不需要回退：候选站（`CandidateSite`）
 * 已经带着真实祖先链，`up` 只需要沿这条链判，不建全库可见树。把 `up` 留在这条路上，
 * 分页每页都能增量求值，不用把已装工作集反复重判。
 */
export function needsForestWalk(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(needsForestWalk)
  if ('any' in node) return node.any.some(needsForestWalk)
  if ('not' in node) return needsForestWalk(node.not)
  if ('up' in node) return needsForestWalk(node.up)
  if ('down' in node || 'near' in node) return true
  return 'children' in node
}

/** 候选块的一站：块本体、真实祖先链（root→父）、逐层先序 rank（root→自己） */
export interface CandidateSite {
  block: Block
  ancestors: readonly Block[]
  ranks: readonly number[]
}

/**
 * 候选 id → 位置。三态，别合并：
 *   · `CandidateSite`：可见、链完整；
 *   · `null`：**确实不可见**（不存在／被软删）——它不是命中，跳过是确定的（walk 也不会走到它）；
 *   · `undefined`：可见却拼不出链／缺 rank —— 索引分叉，整次回退，不猜。
 */
export type CandidateLocator = (id: string) => CandidateSite | null | undefined

/** 候选 id 可见但拼不出位置：索引分叉，批量判定必须显式失败而不是静默丢行或回退全林 */
export class QuerySiteUnavailableError extends Error {
  readonly blockId: string
  constructor(blockId: string) {
    super(`query candidate site unavailable: ${blockId}`)
    this.name = 'QuerySiteUnavailableError'
    this.blockId = blockId
  }
}

/**
 * **按候选 id 求值**：判定与顺序语义与 `evaluateQuery` 同一份，只是不遍历森林。
 *
 * 必须原样保留的四条（与 walk 路径逐条相等，测试钉住）：
 *   · 顺序：先按**真实先序 rank** 排（不是候选传入顺序），再 `sort`，最后 `limit`；
 *   · 路径：`QueryHit.path` 是真实 root→parent 链（候选块不能被当成 root）；
 *   · 属性定义的子树不是内容行——用真实祖先链判，不是看直接父块；
 *   · 去重与 `excludeIds`。
 *
 * 可见却定不了位 ⇒ 返回 `undefined`（整次回退），不返回半批结果；**确实不可见**的候选
 * （不存在／被软删）跳过——walk 也不会走到它，那不是「不知道」而是「确定不命中」。
 * `down`/`near`/`children` 与 `refCount` 排序需要整树事实：提供 `forest` 时同批判定，
 * 不提供时返回 `undefined`（调用方走完整候选流或 `matchIds`）。
 */
export function evaluateQueryIds(
  spec: QuerySpec,
  ids: Iterable<string>,
  env: QueryEnv,
  locate: CandidateLocator,
  /**
   * 可选森林：提供时 `down`/`near`/`children` 与 `refCount` 排序也可在同一批里判；
   * 不提供时这些形状返回 `undefined`（调用方明确选择完整候选流后一次求值）。
   */
  forest?: readonly Block[],
  matcher: Matcher = createMatcher(forest, env),
  /** `false` ＝ 只返回命中，不按 rank／spec.sort 排序、也不截 limit（渐进扫描收尾统一排序用）。 */
  order = true,
): QueryHit[] | undefined {
  if ((needsForestWalk(spec.where) || refCountNeeds(spec.sort)) && forest === undefined) return undefined
  const rows: CandidateSite[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    if (env.excludeIds?.has(id)) continue
    const site = locate(id)
    if (site === undefined) return undefined
    if (site === null) continue
    // 与 `walk()` 同一条：祖先链里有属性定义块 ⇒ 这行不是内容行（定义块自己仍可命中）
    if (isRecordHost(site.block) || site.ancestors.some(isPropDefBlock)) continue
    if (!matcher.matches(spec.where, site.block, site.ancestors)) continue
    rows.push(site)
  }
  if (order) {
    rows.sort((a, b) => compareRanks(a.ranks, b.ranks))
    applySort(rows, spec.sort, refCountNeeds(spec.sort) && forest !== undefined ? refTargetCounts(forest) : undefined, env.fields)
  }
  const out = order ? rows.slice(0, queryLimitOf(spec.limit)) : rows
  return out.map((site) => ({
    blockId: site.block.id,
    path: site.ancestors.map((a) => a.id),
  }))
}

/**
 * **按页求值（文档序）**：与 `evaluateQuery` 同一份 matcher，但只收集这一页，
 * 不先产出全部 `QueryHit`。`after` 是上一页最后一条的块 id；排序条件仍走全集路径，
 * 这里只回答「无排序」的流。
 */
export function evaluateQueryPage(
  spec: QuerySpec,
  roots: readonly Block[],
  env: QueryEnv,
  forest: readonly Block[] = roots,
  after: string | null = null,
  limit = 80,
  matcher: Matcher = createMatcher(forest, env),
): { hits: QueryHit[]; next: string | null } {
  if (spec.sort && spec.sort.length > 0) {
    const all = evaluateQuery(spec, roots, env, forest, undefined, matcher)
    const start = after === null ? 0 : Math.max(0, all.findIndex((h) => h.blockId === after) + 1)
    const end = Math.min(all.length, start + Math.max(1, limit))
    return { hits: all.slice(start, end), next: end >= all.length ? null : all[end - 1]!.blockId }
  }
  const out: QueryHit[] = []
  let started = after === null
  const max = Math.max(1, limit)
  const totalCap = queryLimitOf(spec.limit)
  if (totalCap === 0) return { hits: [], next: null }
  let matched = 0
  walkForest(
    roots,
    (b, ctx) => {
      const emit = started
      if (b.id === after) started = true
      if (!emit && totalCap === Infinity) return
      const ancestors = ctx.path.slice(0, -1)
      if (isRecordHost(b) || ancestors.some(isPropDefBlock) || env.excludeIds?.has(b.id) || !matcher.matches(spec.where, b)) return
      matched++
      if (emit) {
        out.push({ blockId: b.id, path: ancestors.map((a) => a.id) })
        if (out.length > max) return false
      }
      if (matched >= totalCap) return false
    },
  )
  if (out.length > max) {
    out.pop()
    return { hits: out, next: out[out.length - 1]!.blockId }
  }
  return { hits: out, next: null }
}

/**
 * 与 `evaluateQueryIds` 同一条判定/顺序契约，但只消费一页候选；
 * 候选须由调用方按文档序排好。`after` 仍按块 id 跳过上一页最后一条。
 */
export function evaluateQueryPageIds(
  spec: QuerySpec,
  ids: Iterable<string>,
  env: QueryEnv,
  locate: CandidateLocator,
  after: string | null = null,
  limit = 80,
  matcher: Matcher = createMatcher(undefined, env),
): { hits: QueryHit[]; next: string | null } | undefined {
  if (needsForestWalk(spec.where) || refCountNeeds(spec.sort)) return undefined
  const rows: QueryHit[] = []
  let started = after === null
  const max = Math.max(1, limit)
  const totalCap = queryLimitOf(spec.limit)
  if (totalCap === 0) return { hits: [], next: null }
  let matched = 0
  let previousId: string | undefined
  for (const id of ids) {
    if (id === previousId) continue
    previousId = id
    const emit = started
    if (id === after) started = true
    if (!emit && totalCap === Infinity) continue
    const site = env.excludeIds?.has(id) ? null : locate(id)
    if (site === undefined) return undefined
    if (site === null || isRecordHost(site.block) || site.ancestors.some(isPropDefBlock) || !matcher.matches(spec.where, site.block, site.ancestors)) continue
    matched++
    if (emit) {
      rows.push({ blockId: site.block.id, path: site.ancestors.map((a) => a.id) })
      if (rows.length > max) {
        rows.pop()
        return { hits: rows, next: rows[rows.length - 1]!.blockId }
      }
    }
    if (matched >= totalCap) return { hits: rows, next: null }
  }
  return { hits: rows, next: null }
}

/**
 * 排序键可能不止一个：从最后一个键往前排，稳定排序让写在前面的键成为主键。
 *
 * 取值不只属性袋（保留键 H 批：能显示的列也要能排序）——`created`／`modified` 是块字段，
 * `refCount` 是关系事实（引用几处是这一刻的派生，不进属性袋）、一次扫描整林现算，
 * `random` 按 (块 id, 种子) 确定性散列——同一种子同一序，「随机抽 N 条」才回访得回来。
 * `_date` 读**所属的那一天**（`journalDateInChain`）：命中行自己不是日记时，
 * 它住在哪一天下面，那一天就是它的日志时间——只读自己的属性袋会让
 * 「按日志时间排」对日记下的块整体失效（全都取不到值 ＝ 等于没排）。
 * `path`／`matched`／`sharedTags` 仍未接：按什么比要先有语义（path 是深度还是链上名字？）。
 */
export function applySort(
  hits: { block: Block; ancestors: readonly Block[] }[],
  sort: readonly SortKey[] | undefined,
  refCounts: ReadonlyMap<string, number> | undefined,
  fields?: FieldTable,
): void {
  if (!sort || sort.length === 0) return
  for (let i = sort.length - 1; i >= 0; i--) {
    const { by, dir, seed } = sort[i]!
    const sign = dir === 'desc' ? -1 : 1
    /**
     * **每个命中每键只算一次**：比较器会被调 O(n log n) 次，`sortValueOf` 里
     * `_date` 要爬祖先链、`random` 要哈希；逐次算等于把排序成本乘上比较次数。
     */
    const values = new Map<object, unknown>()
    const valueOf = (h: { block: Block; ancestors: readonly Block[] }): unknown => {
      if (values.has(h)) return values.get(h)
      const v = sortValueOf(h, by, seed, refCounts, fields)
      values.set(h, v)
      return v
    }
    hits.sort((x, y) => {
      const xv = valueOf(x)
      const yv = valueOf(y)
      if (xv === undefined || yv === undefined) {
        if (xv === undefined && yv === undefined) return 0
        return xv === undefined ? 1 : -1
      }
      return sign * cmpValues(xv, yv)
    })
  }
}

/** 一次算齐一个命中的全部排序键值：比较器/合并堆只读这份投影，不重读属性与祖先链 */
export function sortProjectionOf(
  hit: { block: Block; ancestors: readonly Block[] },
  sort: readonly SortKey[] | undefined,
  refCounts: ReadonlyMap<string, number> | undefined,
  fields?: FieldTable,
): readonly unknown[] {
  if (!sort || sort.length === 0) return []
  return sort.map(({ by, seed }) => sortValueOf(hit, by, seed, refCounts, fields))
}

/** 与 `applySort` 同一份空值/方向口径；比较两份已算好的排序投影 */
export function compareSortProjections(
  a: readonly unknown[],
  b: readonly unknown[],
  sort: readonly SortKey[] | undefined,
): number {
  if (!sort || sort.length === 0) return 0
  for (let i = 0; i < sort.length; i++) {
    const av = a[i]
    const bv = b[i]
    if (av === undefined || bv === undefined) {
      if (av === undefined && bv === undefined) continue
      return av === undefined ? 1 : -1
    }
    const c = cmpValues(av, bv)
    if (c !== 0) return sort[i]!.dir === 'desc' ? -c : c
  }
  return 0
}

export function compareRowsBySort(
  a: { block: Block; ancestors: readonly Block[] },
  b: { block: Block; ancestors: readonly Block[] },
  sort: readonly SortKey[] | undefined,
  refCounts: ReadonlyMap<string, number> | undefined,
  fields?: FieldTable,
): number {
  return compareSortProjections(
    sortProjectionOf(a, sort, refCounts, fields),
    sortProjectionOf(b, sort, refCounts, fields),
    sort,
  )
}

/** 排序键的取值：属性键读属性袋，保留键读块字段与派生量（与保留列键同名同义） */
function sortValueOf(
  hit: { block: Block; ancestors: readonly Block[] },
  by: string,
  seed: number | undefined,
  refCounts: ReadonlyMap<string, number> | undefined,
  fields?: FieldTable,
): unknown {
  const b = hit.block
  if (by === 'created') return b.created
  if (by === 'modified') return b.modified
  if (by === 'refCount') return refCounts?.get(b.id) ?? 0
  if (by === 'random') return randomRankOf(b.id, seed)
  // 「不在任何一天下」＝缺槽（`undefined` ⇒ 排最后）；空串是值，会让 desc 把它排到最前
  if (by === '_date') {
    const d = journalDateInChain(b, hit.ancestors)
    return d === '' ? undefined : d
  }
  /**
   * 属性键走 `readField`：普通属性读 `props`，汇总属性读时算。
   * 汇总值不落盘，只有这一条读通道能让排序和显示看到同一个答案。
   */
  if (fields) {
    const { value } = readField(b, by, fields)
    if (value !== undefined) return value
  }
  return b.props?.[by]
}

/**
 * (块 id, 种子) → 确定性伪随机序值（fnv-1a 的 32 位折叠）。
 *
 * 成员排序与视图显示排序**共用这一份**：两处各写一遍哈希，同一个「随机」在两个面
 * 就会给出两个顺序，而人只会以为其中一个是坏的。同一份种子 ⇒ 同一序——视图刷新、
 * 重开都不应把用户刚认过位置的那批卡重新洗一遍。
 */
export function randomRankOf(id: string, seed: number | undefined): number {
  let h = 2166136261 ^ (seed ?? 0)
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** 值的原生比较：数值按大小、其余按字符串序（`_date` 这类 ISO 串字典序即时间序）。异型值不做承诺 */
function cmpValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

/**
 * 方向原子的求值器。
 *
 * `{up}`／`{down}`／`{near}` 把「条件」与「方向」拆成两轴之后，判定不再只关于这一块，
 * 而是关于「它和它的位置」：
 *   · `up` 需要祖先链（O(深度)，沿父指针向上）；
 *   · `down` 需要「子树里有没有」——**不许对每个候选块各走一遍子树**（那是 O(n²)）。
 *     这里按 (条件节点, 块) 记忆化：一次求值里每对只算一次，总量仍是 O(条件数 × 块数)。
 *
 * 「可见树」与 `walk` 同一口径：属性定义的子树不是内容行，不进祖先／子孙判定。
 * ⚠️ 记忆化以**条件节点对象**为键：同一份条件里两个写法相同的条件各算一次。
 *    条件树很小，这不是问题；拿结构串当键反而会把 `canonicalSpec` 的口径拖进来。
 */
export interface Matcher {
  matches(node: QueryNode, block: Block, ancestors?: readonly Block[]): boolean
}

/**
 * 判定器。`forest` 只在条件含 `down`/`near`/`children` 时才用到；`up` 可由候选站
 * 自带的祖先链判定（第三参），**候选求值不传 forest**——结构上防止候选路径偷偷建
 * 一棵全库可见树。需要整树判定的形状由 `needsForestWalk` 整次挡掉。
 */
export function createMatcher(forest: readonly Block[] | undefined, env: QueryEnv): Matcher {
  /** 位置事实（祖先／子孙）**按需**建：纯 `tag`／`text` 查询不该为方向原子付一次全树遍历 */
  interface VisibleTree {
    byId: Map<string, Block>
    parentOf: Map<string, string | null>
    childrenOf: Map<string, Block[]>
  }
  let tree: VisibleTree | undefined
  const visibleTree = (): VisibleTree => {
    if (tree) return tree
    if (!forest) {
      // 内部不变量：候选求值必须先被 `needsForestWalk` 挡掉。走到这里说明守卫漏了
      throw new Error('candidate evaluation cannot build a visible tree')
    }
    const byId = new Map<string, Block>()
    const parentOf = new Map<string, string | null>()
    const childrenOf = new Map<string, Block[]>()
    walkForest(forest, (b, ctx) => {
      if (ctx.path.slice(0, -1).some(isPropDefBlock)) return
      byId.set(b.id, b)
      const parent = ctx.parent
      if (parent && byId.has(parent.id)) {
        parentOf.set(b.id, parent.id)
        const siblings = childrenOf.get(parent.id)
        if (siblings) siblings.push(b)
        else childrenOf.set(parent.id, [b])
      } else {
        parentOf.set(b.id, null)
      }
    })
    tree = { byId, parentOf, childrenOf }
    return tree
  }

  /** (节点 → 块 id → 判定)；`downMemo` 单列，理由同 `down` 的两趟：子树判定与自身判定不是一回事 */
  const pathMemo = new WeakMap<RefTarget, Set<string>>()
  const hitMemo = new Map<QueryNode, Map<string, boolean>>()
  const downMemo = new Map<QueryNode, Map<string, boolean>>()
  /** 正在算的 (节点, 块)：挡条件树里的环（JSON 构造不出，代码直接构造可能） */
  const busy = new Set<string>()
  const nodeIds = new WeakMap<object, number>()
  let nextNodeId = 0
  const keyOf = (node: QueryNode, blockId: string): string => {
    let id = nodeIds.get(node)
    if (id === undefined) {
      id = nextNodeId
      nextNodeId += 1
      nodeIds.set(node, id)
    }
    return `${id}:${blockId}`
  }
  const readMemo = (
    memo: Map<QueryNode, Map<string, boolean>>,
    node: QueryNode,
    blockId: string,
  ): boolean | undefined => memo.get(node)?.get(blockId)
  const writeMemo = (
    memo: Map<QueryNode, Map<string, boolean>>,
    node: QueryNode,
    blockId: string,
    value: boolean,
  ): void => {
    const forNode = memo.get(node)
    if (forNode) forNode.set(blockId, value)
    else memo.set(node, new Map([[blockId, value]]))
  }

  /**
   * 存在一个祖先满足条件（祖先链不含自己）。
   * 候选站给的真实祖先链优先：不建全库可见树，也不把森林扫描带进增量求值。
   */
  const hasAncestor = (node: QueryNode, blockId: string, ancestors?: readonly Block[]): boolean => {
    if (ancestors !== undefined) {
      for (let i = ancestors.length - 1; i >= 0; i--) {
        if (matches(node, ancestors[i]!, ancestors.slice(0, i))) return true
      }
      return false
    }
    const { byId, parentOf } = visibleTree()
    let cur = parentOf.get(blockId) ?? null
    while (cur !== null) {
      const parent = byId.get(cur)
      if (parent && matches(node, parent)) return true
      cur = parentOf.get(cur) ?? null
    }
    return false
  }

  /** 存在一个子孙满足条件（子树不含自己） */
  const hasDescendant = (node: QueryNode, blockId: string): boolean => {
    const memoized = readMemo(downMemo, node, blockId)
    if (memoized !== undefined) return memoized
    const { childrenOf } = visibleTree()
    const key = `d${keyOf(node, blockId)}`
    if (busy.has(key)) return false
    busy.add(key)
    let hit = false
    for (const child of childrenOf.get(blockId) ?? []) {
      if (matches(node, child) || hasDescendant(node, child.id)) {
        hit = true
        break
      }
    }
    busy.delete(key)
    writeMemo(downMemo, node, blockId, hit)
    return hit
  }

  const matches = (node: QueryNode, block: Block, ancestors?: readonly Block[]): boolean => {
    const memoized = readMemo(hitMemo, node, block.id)
    if (memoized !== undefined) return memoized
    const key = `m${keyOf(node, block.id)}`
    if (busy.has(key)) return false
    busy.add(key)
    const result = compute(node, block, ancestors)
    busy.delete(key)
    writeMemo(hitMemo, node, block.id, result)
    return result
  }

  const compute = (node: QueryNode, block: Block, ancestors?: readonly Block[]): boolean => {
    if ('all' in node) return node.all.every((n) => matches(n, block, ancestors))
    if ('any' in node) return node.any.some((n) => matches(n, block, ancestors))
    if ('not' in node) return !matches(node.not, block, ancestors)
    if ('is' in node) return block.id === node.is
    if ('up' in node) return hasAncestor(node.up, block.id, ancestors)
    if ('down' in node) return hasDescendant(node.down, block.id)
    if ('near' in node) {
      return matches(node.near, block) || hasAncestor(node.near, block.id) || hasDescendant(node.near, block.id)
    }
    if ('role' in node) return roleMatches(node.role, block)
    if ('asset' in node) return assetKindMatches(node.asset, block, env)
    if ('related' in node) {
      const related = node.related
      let ids = pathMemo.get(related)
      if (!ids) {
        const find = env.find ?? ((id: string) => visibleTree().byId.get(id))
        ids = relationPathIds(related.to, related.path, find, env.refSources, {
          outgoing: env.outgoing,
          get parentOf() { return env.parentOf ?? visibleTree().parentOf },
        })
        pathMemo.set(related, ids)
      }
      return ids.has(block.id)
    }
    /**
     * 引用条件：**按当前节点自己的目标与 kind** 查表。
     *
     * 不读「整份 where 的并集」——那会让两个不同目标互相串味
     * （`{all:[{ref:X},{not:{ref:Y}}]}` 曾静默变空）。
     */
    if ('ref' in node) {
      const kinds = refKindsOf(node.ref)
      const to = refTargetOf(node.ref)
      // 指名目标：按当前节点自己的目标查入向表，不读「整份 where 的并集」
      if (to !== undefined) {
        const perKind = env.refSources(to)
        if (!perKind) return false
        return kinds.some((kind) => perKind.get(kind)?.has(block.id) === true)
      }
      // 不限目标：这块自己发过任一指定 kind 的出向边。环境没给读面 ⇒ 不命中
      //（调用方按 usesRefAny 接表；缺省读面恒空，不静默放宽成「命中全库」）
      const froms = env.refFroms?.(block.id) ?? NO_REF_FROMS(block.id)
      return kinds.some((kind) => froms.has(kind))
    }
    /**
     * 标签条件：**按边判定**，不扫文本。
     *
     * 标签＝指向标签块的边，判定只在 `core/tags.ts` 里发生（`tagMemberIds`）。
     * 不要在正文上再扫一遍 `#tag`：那会得到「看起来是标签的文本」与「真的是一条边」
     * 两套答案 —— 两条路径对同一个块说法不一，改名也不同步。
     * 名字→标签块只解析一次（`collectTags`），不在逐块判定里查，
     * 否则一次查询会退化成 O(块数 × 条件数) 次森林遍历。
     */
    if ('tag' in node) {
      // 直读注入位：触发器主体的标签账（before 快照／刚写完的活块）是此刻的事实，
      // 索引成员表在这两个时刻都不可信（见 QueryEnv.blockLocalTags 的说明）
      if (env.blockLocalTags === true) return tagIdsOf(block).includes(typeof node.tag === 'string' ? node.tag : node.tag.id)
      const id = typeof node.tag === 'string' ? node.tag : node.tag.id
      const desc = typeof node.tag === 'string' ? false : node.tag.desc === true
      return env.tags.get(tagMemberKey(id, desc))?.has(block.id) ?? false
    }
    /**
     * 正文条件：字符串＝包含**作者文本**（行 ＋ `_code` 身体；原子不占格）；
     * 对象形态＝「有作者文本」。只有图没有字不算（「正文」这个词问的是字，
     * 问 asset 是另一轴，等真实问法出现再立，不预造）。
     *
     * ⚠️ 不要改成 `searchSourcesOf`：子串候选只给 content 建行，候选短路以
     *    「{text} 命中 ⊆ content」为前提；把锚文本、外链、别名并进来，会让稀疏/无命中
     *    查询在索引路径**静默漏行**。跨来源找是 `{search}` 那一档，它的候选不走子串索引。
     */
    if ('search' in node) {
      return contentMatches(block, node.search, env.find ?? (() => undefined))
    }
    if ('text' in node) {
      if (typeof node.text === 'string') return authoredTextOf(block).includes(node.text)
      return authoredTextOf(block).trim() !== ''
    }
    /**
     * 有子级：可见树按需建（与 `{up}`/`{down}` 共用同一份——纯 tag/text 查询
     * 不为它付一次全树遍历）。直接子块，不含孙：那是「有子级」的字面意思，
     * 「子树里有东西」由 `{down}` 答，两条不混。
     */
    if ('children' in node) return (visibleTree().childrenOf.get(block.id)?.length ?? 0) > 0
    if ('mark' in node) return contentHasMarks(block.content, node.mark)
    if ('link' in node) return contentHasLink(block.content, node.link.url)
    if ('prop' in node) {
      /**
       * **守卫**：`{prop}` 只认两种 id —— 属性定义块的 id，或系统槽白名单
       * （`core/props.ts` 的 `isQueryableField`，与构建器的字段下拉同源）。
       *
       * 不认的 id **一个块都不命中**。从前它按 `props` 裸键判：`exists:false` 会命中全库，
       * 于是一个拼错的名字看起来像「这条条件成立」。而条件读不出来时用户只在结果上
       * 看到「数量不对」，没有任何线索指向那条属性。
       *
       * ⚠️ 不认的 id 在条件树里显示成「属性已删除」（`ui.query.fieldMissing`）；
       *    `not` 包着它仍会成立（否定一个无效条件在二值逻辑里就是真），所以文案要说清
       *    是「这条问的属性不在了」，而不是让用户以为是数据问题。
       */
      const op = node.prop
      if (!isQueryableField(op.id, env.fields)) return false
      /**
       * 先问「有没有这一栏」（值 ∪ 自有槽 ∪ 标签声明），再决定比值、比存在性、还是判空。
       *
       * 这样 `eq: false` 与「没有这一栏」是两件事，`eq: undefined` 也不会误命中所有块；
       * 而「面板刚加的槽」与「靠标签声明拿到的字段」都被算成有 —— 它们屏幕上有方框。
       * **值比较这一类（含 `neq`）只对「有这一栏」的块成立** —— 否则 `neq`
       * 会变成「绝大多数块」，而用户想问的是「这些值不是 A 的那几条」。
       */
      const { declared, value: v } = readField(block, node.prop.id, env.fields)
      if ('exists' in op) return declared === op.exists
      if ('empty' in op) return isEmptyValue(v) === op.empty
      if (!declared) return false
      /**
       * 多值字段的 `eq`/`neq` 按**包含**判（数组里有没有这一项）：
       * 一个块可以选多个值，「等于」在用户眼里就是「其中一个是我要的」。
       * 这不是新算子——同一个 `eq` 在单值上是相等、在多值上是包含，
       * 由值形态决定，条件语言不需要为多值再分一套。相对日期值 `{rel:{days}}` 现算。
       */
      if ('eq' in op) return eqOp(v, op.eq, env.today, false)
      if ('neq' in op) return eqOp(v, op.neq, env.today, true)
      if ('contains' in op) return valueContains(v, op.contains)
      // 比较前把相对界解析到**与被比较值同量纲**（数值→毫秒；日期串→ISO；没有基准 ⇒ 不命中）
      return compareOp(v, op, env.today)
    }
    // 形状不认识（例如旧库里存过的已删原子）⇒ 不命中，不抛。
    // 库里存的那份由 `readSpec` 先验形；能走到这里说明是调用方直接构造的 spec。
    return false
  }

  return { matches }
}

/**
 * role 逐值分发到**既有唯一判据**（与 `identityTags` 调同一批叶子，不造第二份答案）。
 *
 * `Record<RoleKind, …>` 而不是 if 链：if 链 ＋ `return false` 兜底时，加一个值而忘了
 * 补分支**不会报错**——那一格恒不命中，屏幕只表现为「查询结果不对」。收成表之后，
 * 漏一支是编译错误。
 */
const ROLE_MATCHERS: Record<RoleKind, (b: Block) => boolean> = {
  journal: isJournalBlock,
  page: (b) => hasList(b, 'page'),
  tag: (b) => hasList(b, 'tag'),
  doc: (b) => hasList(b, 'doc'),
  note: (b) => annotatesPairsOf(b).length > 0,
  schema: isPropDefBlock,
  query: isQueryBlock,
  automation: isAutomationBlock,
}

/**
 * 判据分发。
 *
 * 参数收 `string` 而不是 `RoleKind`：直接构造／绕过读入校验的调用方仍可能送来未知值；
 * 守卫在求值侧再答一次「不命中、不抛」，不假定只有验形入口会构造条件。
 */
function roleMatches(role: string, b: Block): boolean {
  if (!isRoleKind(role)) return false
  return ROLE_MATCHERS[role](b)
}

/**
 * `{asset}` 的判定：媒体/文件块**此刻是什么能力**等于查询值。
 *
 * 来源按同一个联合分派：owned 查资产索引、external 读引用快照、remote 从地址
 * 派生为 `video`／`audio`。资产库没有读面时 owned 不命中（不能把「不知道」说成「不是」）。
 */
function assetKindMatches(kind: string, b: Block, env: QueryEnv): boolean {
  if (!isAssetKind(kind)) return false
  if (blockTypeOf(b) !== ASSET_TYPE) return false
  const remote = remoteUrlOf(b)
  if (remote !== '') return remoteMediaOf(remote)?.media === kind
  const source = assetSourceOf(b)
  if (!source) return false
  const actual =
    source.kind === 'owned'
      ? source.hash !== ''
        ? env.assetKindOf?.(source.hash)
        : null
      : assetKindOf(source.ref.mime)
  return actual === kind
}

/**
 * 值算不算「空」。
 *
 * 与 `exists` 分开：对**文本类**字段，`empty:true` 匹配「有这一栏但没有值」**和**
 * 「根本没有这一栏」，而 `exists:false` 只匹配后者 —— 这是两个真问题。
 * 对**布尔**属性不成立：声明了就按 `false` 读，所以 `empty:true` 只剩「没有这一栏」一种命中。
 */
function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true
  return Array.isArray(v) && v.length === 0
}

/** 含这一串：数组按**任一元素**判（多值字段的常见问法），其余按字符串化判 */
function valueContains(v: unknown, needle: string): boolean {
  const want = needle.toLowerCase()
  if (want === '') return false
  if (Array.isArray(v)) return v.some((x) => String(x).toLowerCase().includes(want))
  return String(v).toLowerCase().includes(want)
}

/**
 * 正文里有没有一段 run 的 marks **盖住** `want`（子集匹配：没指定的轴不参与）。
 * ref/link 的 marks 算数（真实格式）；asset 结构上没有 marks，跳过不是特判。
 */
function contentHasMarks(content: Content, want: Marks): boolean {
  for (const r of content) {
    if (!isMarkable(r)) continue
    const m = r.marks
    if (!m) continue
    let covered = true
    for (const k of MARK_KINDS) {
      const w = want[k]
      if (w === undefined) continue
      if (m[k] !== w) {
        covered = false
        break
      }
    }
    if (covered) return true
  }
  return false
}

/** 正文里有没有外链 run；`url` 给了（非空）比 contains，大小写不敏 */
function contentHasLink(content: Content, url: string | undefined): boolean {
  const want = url === undefined ? '' : url.toLowerCase()
  for (const r of content) {
    if (r.t !== 'link') continue
    if (want === '' || r.url.toLowerCase().includes(want)) return true
  }
  return false
}

/**
 * 大小比较的**相对界**：值位可以是 `{rel:{days}}`——**存表达式不存字面量**，
 * 否则「最近 7 天」隔天就说谎。解析发生在 `compareOp`
 * （要看被比较值的量纲：毫秒数 vs 日期串），见那里的注释。
 */

/**
 * 大小比较。
 *
 * **相对界**（`{rel:{days}}`）在**比的时候**才解析，因为量纲要看被比较值：
 *   · 数值（`core/created`／`core/modified` 这类毫秒）→ 当天零点 ± N 天的毫秒；
 *   · 日期串（`_date` 与 date 属性，`YYYY-MM-DD`／`YYYY-MM`／`YYYY-MM-DD HH:mm`）
 *     → `shiftISO` 的 ISO 串（字典序即时间序）；
 *   · 普通文本 → 与相对日期界没有共同量纲，不命中（不猜）。
 * 没有基准日 ⇒ 不命中：猜一个「今天」等于把时钟偷偷接回求值器。
 */
function compareOp(v: unknown, op: PropOp, today: string | undefined): boolean {
  const key = 'gt' in op ? 'gt' : 'gte' in op ? 'gte' : 'lt' in op ? 'lt' : 'lte'
  const raw = (op as Record<string, unknown>)[key]
  const resolved = resolveRelativeBound(v, raw, today)
  if (resolved.relative && resolved.value === undefined) return false
  const cmp = compareValues(v, resolved.value)
  // 比不了（类型不在同一个量纲上）⇒ **不匹配**：`true > 5` 不是一个有意义的答案，
  // 而按字符串比会给它一个（`'true' > '5'`），于是勾选框会出现在「评分大于 5」的结果里。
  if (cmp === null) return false
  if ('gt' in op) return cmp > 0
  if ('gte' in op) return cmp >= 0
  if ('lt' in op) return cmp < 0
  return cmp <= 0
}

/** 日期/日期时刻前缀（月粒度也认：`2026-12`） */
const DATE_PREFIX = /^\d{4}-\d{2}(-\d{2})?/

function isValidComparisonValue(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v)
  if (v === null || typeof v !== 'object') return true
  if (Array.isArray(v) || !('rel' in v)) {
    // JSON 会把非有限数静默写成 null。字面量可任意嵌套，迭代检查避免耗尽调用栈。
    const pending = new Set([v])
    for (const obj of pending) {
      for (const value of Object.values(obj)) {
        if (typeof value === 'number' && !Number.isFinite(value)) return false
        if (value !== null && typeof value === 'object') pending.add(value)
      }
    }
    return true
  }
  const keys = Object.keys(v)
  if (keys.length !== 1 || keys[0] !== 'rel') return false
  const rel = v.rel
  if (rel === null || typeof rel !== 'object' || Array.isArray(rel)) return false
  const relKeys = Object.keys(rel)
  if (relKeys.length !== 1 || relKeys[0] !== 'days' || !('days' in rel)) return false
  const days = rel.days
  return typeof days === 'number' && Number.isInteger(days)
}

/** 相对界 `{rel:{days:N}}`；不是这个形状 ⇒ `undefined`（按字面界比） */
export function relativeDaysOf(x: unknown): number | undefined {
  if (x === null || typeof x !== 'object' || !('rel' in x)) return undefined
  const days = (x as { rel?: { days?: unknown } }).rel?.days
  return typeof days === 'number' && Number.isFinite(days) ? Math.trunc(days) : undefined
}

function resolveRelativeBound(v: unknown, raw: unknown, today: string | undefined): { relative: boolean; value?: unknown } {
  const days = relativeDaysOf(raw)
  if (days === undefined) return { relative: false, value: raw }
  if (today === undefined) return { relative: true }
  if (typeof v === 'number') return { relative: true, value: dayStartMs(shiftISO(today, days)) }
  if (typeof v === 'string' && DATE_PREFIX.test(v)) return { relative: true, value: shiftISO(today, days) }
  return { relative: true }
}

/** `eq`/`neq`：多值按包含；相对日期值按被比较值的量纲现算 */
function eqOp(v: unknown, raw: unknown, today: string | undefined, negate: boolean): boolean {
  const days = relativeDaysOf(raw)
  if (days !== undefined) {
    if (today === undefined || Array.isArray(v)) return false
    const merged = resolveRelativeBound(v, raw, today)
    if (merged.value === undefined) return false
    return negate ? !Object.is(v, merged.value) : Object.is(v, merged.value)
  }
  if (Array.isArray(v)) {
    const hit = v.some((x) => Object.is(x, raw))
    return negate ? !hit : hit
  }
  return negate ? !Object.is(v, raw) : Object.is(v, raw)
}

/**
 * 两个值比大小：两边都是数字按数值、都是字符串按本地化序；**其余返回 `null`（比不了）**。
 *
 * 与 `view.ts` 的 `compareAny` 同形不合并：那边「比不了」也得给个数（显示排序总要有个先后），
 * 这边 `null` 是**契约**——查询拿它判「不匹配」（`true > 5` 不是有意义的结果，不能给数）。
 */
function compareValues(a: unknown, b: unknown): number | null {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  // 属性值可能是 `"3"` 这种旧输入遗留：一边是数字串也按数值比
  if (typeof a === 'string' && typeof b === 'string') {
    return (getLocale() === 'zh' ? ZH_COLLATOR : EN_COLLATOR).compare(a, b)
  }
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b))) {
    return a - Number(b)
  }
  if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a))) {
    return Number(a) - b
  }
  return null
}

/**
 * where 的**顶层**就是 `{ role: 'journal' }` 本身（日记流形态）。
 *
 * 只有这个形态允许把候选集换成「库里有哪些天」：**一天一个**是身份口径
 * （坏数据里同一天多块时只取先序第一个，与 `journalDays` 同源），不是范围。
 * 嵌进组合里的 role 是普通谓词，收窄会把其它分支的候选丢掉
 * （比如 `{ not: { role: 'journal' } }` 恰恰要非天的块）。
 */
export function isExactRoleJournal(node: QueryNode): boolean {
  return 'role' in node && node.role === 'journal'
}

/** 属性条件上认得的算子（验形与 `PropOp` 保持同一张表） */
const PROP_OP_KEYS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists', 'empty'] as const

/**
 * 落盘/外部送进来的条件**读不读得出来**。
 *
 * 为什么要验：条件语言的形状会变（例如 `{todo}` 原子退场）。旧字节里留着已删的原子时，
 * 求值器只能「不命中」——界面上看起来只是「没有结果」，没有任何线索指向条件。
 * 验形之后，调用方可以把这句话说出来（`readSpec` 返回 `null` ⇒ 那一栏走空态提示），
 * 而不是让一条读不懂的条件悄悄变成空集。
 *
 * ⚠️ 只判**形状**，不判语义：形状必须单一明确——顶层恰好一个键、`{prop}` 恰好一个算子、
 *    相对日期对象只认 `{rel:{days:<整数>}}`；写歪的形状不当成「读得懂」。
 */
export function isQueryNode(raw: unknown): raw is QueryNode {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const n = raw as Record<string, unknown>
  if (Object.keys(n).length !== 1) return false
  if ('all' in n) return Array.isArray(n.all) && n.all.every(isQueryNode)
  if ('any' in n) return Array.isArray(n.any) && n.any.every(isQueryNode)
  if ('not' in n) return isQueryNode(n.not)
  if ('is' in n) return typeof n.is === 'string' && n.is !== ''
  if ('up' in n) return isQueryNode(n.up)
  if ('down' in n) return isQueryNode(n.down)
  if ('near' in n) return isQueryNode(n.near)
  if ('ref' in n) {
    if (typeof n.ref === 'string') return n.ref !== ''
    const r = n.ref
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false
    const ref = r as Record<string, unknown>
    if (Object.keys(ref).some((k) => k !== 'to' && k !== 'kind')) return false
    if (ref.to !== undefined && (typeof ref.to !== 'string' || ref.to === '')) return false
    if (ref.kind === undefined) return true
    if (typeof ref.kind === 'string') return isRefKind(ref.kind)
    return Array.isArray(ref.kind) && ref.kind.length > 0 && ref.kind.every((k) => isRefKind(k))
  }
  if ('related' in n) {
    const rel = n.related
    if (!rel || typeof rel !== 'object' || Array.isArray(rel)) return false
    const r = rel as Record<string, unknown>
    const rk = Object.keys(r)
    if (rk.length !== 2 || !rk.includes('to') || !rk.includes('path')) return false
    return typeof r.to === 'string' && r.to !== '' && isRelationPath(r.path)
  }
  /**
   * 标签条件两态：字符串＝**只算直读**（存量写法不变）；对象＝带 `desc:true` 的
   * 「含子标签」（算作，与同类栏／引用候选同一份闭包）。只认这一个键，未知键拒形——
   * 「写歪了但看起来成立」的条件比没写更危险。
   */
  if ('tag' in n) {
    if (typeof n.tag === 'string') return true
    const tg = n.tag
    if (!tg || typeof tg !== 'object' || Array.isArray(tg)) return false
    const keys = Object.keys(tg)
    if (keys.some((k) => k !== 'id' && k !== 'desc')) return false
    const obj = tg as { id?: unknown; desc?: unknown }
    if (typeof obj.id !== 'string' || obj.id === '') return false
    return obj.desc === undefined || obj.desc === true
  }
  /**
   * 正文条件两态：字符串＝包含，**空串拒形**（`includes('')` 恒真——一条写歪的条件
   * 看起来像「这条条件成立」，与 `{mark:{}}` 同一条守卫；「有正文」有对象形态，不用它）；
   * 对象＝「有正文」，只认 `{nonempty:true}` 这一个形状。
   */
  if ('text' in n) {
    if (typeof n.text === 'string') return n.text !== ''
    if (!n.text || typeof n.text !== 'object' || Array.isArray(n.text)) return false
    const x = n.text as Record<string, unknown>
    const xk = Object.keys(x)
    return xk.length === 1 && xk[0] === 'nonempty' && x.nonempty === true
  }
  if ('search' in n) {
    const s = n.search
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false
    const x = s as Record<string, unknown>
    if (Object.keys(x).some((k) => k !== 'match' && k !== 'exact')) return false
    if (typeof x.match !== 'string' || matchWords(x.match).length === 0) return false
    return x.exact === undefined || x.exact === true
  }
  if ('children' in n) return n.children === true
  /**
   * `{mark}`：键必须是已知的 mark 键、值轴必须是合法槽名，且**归一化后非空**——
   * 空 marks 恒真（命中全库），一条写歪的条件看起来像「这条条件成立」。
   */
  if ('mark' in n) {
    const m = n.mark
    if (!m || typeof m !== 'object' || Array.isArray(m)) return false
    return normMarks(m as Marks) !== undefined
  }
  if ('link' in n) {
    const p = n.link
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false
    const l = p as Record<string, unknown>
    const keys = Object.keys(l)
    if (keys.some((k) => k !== 'url')) return false
    return l.url === undefined || typeof l.url === 'string'
  }
  if ('role' in n) return isRoleKind(n.role)
  // 值域封闭：能力只有这几档；未知值拒形（与 `{mark}` 的空值同一条「写歪不许通过」）
  if ('asset' in n) return isAssetKind(n.asset)
  if ('prop' in n) {
    const p = n.prop
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false
    const op = p as Record<string, unknown>
    if (Object.keys(op).length !== 2) return false
    if (typeof op.id !== 'string' || op.id === '') return false
    const opKey = PROP_OP_KEYS.find((k) => k in op)
    if (opKey === undefined) return false
    const value = op[opKey]
    if ((opKey === 'exists' || opKey === 'empty') && typeof value !== 'boolean') return false
    if (opKey === 'contains' && typeof value !== 'string') return false
    if (opKey !== 'exists' && opKey !== 'empty' && opKey !== 'contains' && !isValidComparisonValue(value)) return false
    const allowed = systemFieldOf(op.id)?.ops as readonly FieldOp[] | undefined
    return allowed === undefined || allowed.includes(opKey)
  }
  return false
}

/** 一整份条件读不读得出来（`where` 是必填；`sort`／`limit` 只判形状） */
export function isQuerySpec(raw: unknown): raw is QuerySpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const s = raw as Record<string, unknown>
  if (!isQueryNode(s.where)) return false
  if (s.limit !== undefined && typeof s.limit !== 'number') return false
  if (s.todayFrom !== undefined && s.todayFrom !== 'host') return false
  if (s.sort !== undefined) {
    if (!Array.isArray(s.sort)) return false
    for (const k of s.sort) {
      if (!k || typeof k !== 'object') return false
      const key = k as Record<string, unknown>
      if (typeof key.by !== 'string' || (key.dir !== 'asc' && key.dir !== 'desc')) return false
    }
  }
  return true
}

/**
 * 条件的**canonical 形状**：键序固定、同一语义只有一种写法。
 *
 * 为什么单一来源：`_query` 与视图切片（`_views[].filter`）都要进 KB、都要能比较
 * 「条件变没变」（冻结的 `specKey` 就是它）。两份 canonical 会让同一份条件的键序
 * 随对象字面量写法漂移，于是「改一次写的顺序」就被判成「条件变了」。
 *
 * ⚠️ **每一种 `QueryNode` 都要在这里有一支**，否则存进 `_query`／`_views` 时会被静默丢掉。
 *    丢掉的后果不是报错，而是「条件看起来没变、结果却对不上」——所以这一支必须与
 *    上面的联合类型逐条对齐，加一个新原子时两处一起加。
 */
export function canonicalNode(n: QueryNode): QueryNode {
  if ('all' in n) return { all: n.all.map(canonicalNode) }
  if ('any' in n) return { any: n.any.map(canonicalNode) }
  if ('not' in n) return { not: canonicalNode(n.not) }
  if ('ref' in n) {
    if (typeof n.ref === 'string') return { ref: n.ref }
    const kinds =
      n.ref.kind === undefined
        ? undefined
        : [...new Set(typeof n.ref.kind === 'string' ? [n.ref.kind] : n.ref.kind)].sort()
    if (n.ref.to !== undefined && kinds === undefined) return { ref: n.ref.to }
    return {
      ref: {
        ...(n.ref.to === undefined ? {} : { to: n.ref.to }),
        ...(kinds === undefined ? {} : { kind: kinds }),
      },
    }
  }
  if ('related' in n) return { related: { to: n.related.to, path: n.related.path } }
  if ('tag' in n) {
    // 对象形态只在 `desc:true` 时保留（canonical：缺省不带 `desc`），其余压回字符串——
    // 同一个语义不许两种字节，`specKey` 靠这条判「条件变了没有」
    if (typeof n.tag === 'string') return { tag: n.tag }
    return n.tag.desc === true ? { tag: { id: n.tag.id, desc: true } } : { tag: n.tag.id }
  }
  if ('text' in n) {
    if (typeof n.text === 'string') return { text: n.text }
    return { text: { nonempty: true } }
  }
  if ('search' in n) {
    // 词间空格多少个都是同一份条件
    const match = joinMatchWords(matchWords(n.search.match))
    return { search: n.search.exact === true ? { match, exact: true } : { match } }
  }
  if ('children' in n) return { children: true }
  if ('mark' in n) return { mark: normMarks(n.mark) ?? {} }
  if ('link' in n) return n.link.url ? { link: { url: n.link.url } } : { link: {} }
  /**
   * 属性条件**逐算子原样带走**，不补默认值（补了两种写法就不再等价）。
   *
   * ⚠️ 每加一个算子，这里必须加一支：漏掉的那一支会被静默丢掉，
   *    表现是「条件看起来没变、结果却对不上」。
   */
  if ('prop' in n) {
    const { id } = n.prop
    const op = n.prop
    if ('exists' in op) return { prop: { id, exists: op.exists } }
    if ('empty' in op) return { prop: { id, empty: op.empty } }
    if ('eq' in op) return { prop: { id, eq: op.eq } }
    if ('neq' in op) return { prop: { id, neq: op.neq } }
    if ('contains' in op) return { prop: { id, contains: op.contains } }
    if ('gt' in op) return { prop: { id, gt: op.gt } }
    if ('gte' in op) return { prop: { id, gte: op.gte } }
    if ('lt' in op) return { prop: { id, lt: op.lt } }
    return { prop: { id, lte: op.lte } }
  }
  if ('is' in n) return { is: n.is }
  if ('up' in n) return { up: canonicalNode(n.up) }
  if ('down' in n) return { down: canonicalNode(n.down) }
  if ('near' in n) return { near: canonicalNode(n.near) }
  if ('asset' in n) return { asset: n.asset }
  return { role: n.role }
}

/**
 * 空字段表：条件里没有 `{prop}` 也没有 `$self` 时用它。
 *
 * 只读（消费者只查不改）；不共享可变状态——各 Map/Set 都是空容器，
 * 即便有人误写也只会写进这一次求值的空表。
 */
const EMPTY_FIELD_TABLE: FieldTable = {
  byTag: new Map(),
  liveTags: new Set(),
  kinds: new Map(),
  defaults: new Map(),
  byUse: new Map(),
  cardinality: new Map(),
  rollups: new Map(),
  formulas: new Map(),
  formats: new Map(),
  units: new Map(),
  targets: new Map(),
  targetProps: new Map(),
}

/**
 * 求值一次。**纯函数**：同样的输入永远同样的输出顺序（按森林的先序），
 * 这样「冻结」只要保存输出的 `blockId[]` 就够了（D4：冻结成员与顺序）。
 *
 * ⚠️ 索引路径（`index-port.ts` 的 `queryByIndex`）与环境收集方式不同；可枚举形状走
 *    `evaluateQueryIds`（候选迭代），判定与排序规则共用本文件，结果与这里逐条相等（测试钉住）。
 * ⚠️ `'$self'` 的解析只有一份（`resolveSelfSpec`），两条路径都在**求值第一行**调它。
 */
/**
 * 汇总域的**读面**：子块表 ＋ byId ＋ 反向引用来源。
 *
 * 为什么它们一起给：域可以沿传递型引用展开——**反向**：指向宿主的那些透传块，
 * 名下的子块也算宿主的子块。找「谁指着这一块」要正文引用边（懒建一次，用到才付）。
 */
export interface RollupForestFace {
  childrenOf: (id: string) => readonly Block[]
  blockOf: (id: string) => Block | undefined
  /** 正文引用指向这一块的块（`inline` 边）；第一次调用时整片森林扫一趟 */
  referrersOf: (id: string) => readonly Block[]
}

export function rollupForestFaceOf(forest: readonly Block[]): RollupForestFace {
  const children = new Map<string, Block[]>()
  const byId = new Map<string, Block>()
  walkForest(forest, (b, ctx) => {
    byId.set(b.id, b)
    const parent = ctx.parent
    if (!parent) return
    const list = children.get(parent.id)
    if (list) list.push(b)
    else children.set(parent.id, [b])
  })
  let inbound: ((id: string) => readonly Block[]) | null = null
  const referrersOf = (id: string): readonly Block[] => {
    if (!inbound) {
      const sources = refTablesOfForest(forest).sources
      inbound = (targetId) => {
        const froms = sources(targetId)?.get('inline')
        if (!froms) return []
        const out: Block[] = []
        for (const fromId of froms) {
          const b = byId.get(fromId)
          if (b) out.push(b)
        }
        return out
      }
    }
    return inbound(id)
  }
  return {
    childrenOf: (id) => children.get(id) ?? [],
    blockOf: (id) => byId.get(id),
    referrersOf,
  }
}

/**
 * **显示面的行派生**：与 `rowDeriveOf` 同一份表，但**总是注入汇总求值器**。
 *
 * 为什么单开这一个入口：`_rollup` 只在 `readField` 里现算；任何显示宿主（抽屉、
 * 卡片、日历、表格、块下行）自己建表而忘了注入，症状都是静默的「—」。把注入
 * 收进一个「显示用」构造函数，宿主只需记得用这一个——没有第二件要记得的事。
 */
/** 汇总求值读面的覆写：宿主有活索引时传这两条，避免快照漏掉后装载/新敲的引用 */
export interface RollupFaceOverrides {
  indexedRows?: (forest: readonly Block[]) => Pick<RowDerive, 'defs' | 'fields'>
  childrenOf?: (id: string) => readonly Block[]
  referrersOf?: (id: string) => readonly Block[]
  /**
   * **待定判据**（显示面专用）：这一块的沿引用域齐没齐。工作集模式下门要等引用穷尽装载
   * 才齐；没齐时求值直接返回 `pending`（不画半截数），并经 `onPending` 触发补装。
   * 查询路径不传 ⇒ 不待定（结果随装载自愈，待定只服务「人看的这一格」）。
   */
  pendingOf?: (hostId: string) => boolean
  /** 待定时的补装触发（去重与穷尽标记在装配层；这里只负责「被问到就去叫」） */
  onPending?: (hostId: string) => void
}

export function displayDeriveOf(
  forest: readonly Block[],
  blocksById?: ReadonlyMap<string, Block>,
  /** 相对日期值位的基准日（查询视图按自己的“今天”注入；缺省取系统今天） */
  today?: string,
  /**
   * 读面覆写：宿主有**活索引**时传 `childrenOf`／`referrersOf`（子块在工作集装载后
   * 原地进树、引用边住在正文——按森林快照建的读面都会漏掉新到的那批）。
   */
  overrides: RollupFaceOverrides = {},
): RowDerive {
  const derive = rowDeriveOf(forest, blocksById, overrides.indexedRows?.(forest))
  if (derive.fields.rollups.size > 0) {
    derive.fields.evaluateRollup = rollupEvaluatorOf(forest, derive.fields, today, overrides, derive.defs.values())
  }
  return derive
}

/**
 * 渲染批的汇总求值器：建一次环境，返回 `(host, raw) => RollupResult`。
 *
 * 只收集**汇总定义里用到的**标签/引用条件，不建全库成员表——渲染热路径不该为
 * 一个 `{tag}` 付全量扫描。`today` 缺省取系统今天：相对日期在聚合谓词里
 * 与查询同一条语义（存表达式、求值现算）。
 */
export function rollupEvaluatorOf(
  forest: readonly Block[],
  fields: FieldTable,
  today: string = todayISO(),
  /** 读面覆写（活索引的 `childrenOf`／`referrersOf`；缺省用这次森林快照建） */
  overrides: RollupFaceOverrides = {},
  definitions: Iterable<Block> = allPropDefs(forest),
): RollupEvaluator {
  const nodes: QueryNode[] = []
  for (const def of definitions) {
    const spec = readRollup(def)
    if (!spec) continue
    if (spec.measure.kind === 'ratio') {
      if (spec.measure.numerator.where) nodes.push(spec.measure.numerator.where)
      if (spec.measure.denominator.where) nodes.push(spec.measure.denominator.where)
    } else if (spec.measure.where) {
      nodes.push(spec.measure.where)
    }
  }
  const tags = new Map<string, Set<string>>()
  for (const node of nodes) {
    for (const [key, ids] of collectTags(node, forest)) tags.set(key, ids)
  }
  const refs = nodes.some(usesRef) ? refTablesOfForest(forest, nodes.some(usesRelationPath)) : undefined
  const env: QueryEnv = {
    refSources: refs?.sources ?? NO_REF_SOURCES,
    ...(refs?.outgoing ? { outgoing: refs.outgoing } : {}),
    ...(refs ? { refFroms: refs.froms } : {}),
    tags,
    fields,
    today,
    ...(nodes.some((n) => usesMatch(n) || usesRelationPath(n)) ? { find: findIn(forest) } : {}),
  }
  const matcher = createMatcher(forest, env)
  // 活索引优先：工作集装载原地挂子块、引用边只推 revision——按快照缓存的派生会漏。
  // 森林面**懒建**：两个覆写都在时面根本不被读（实测占重建约两成），建一遍纯浪费；
  // 缺哪个覆写就为哪个现建，且只建一次。
  let face: RollupForestFace | undefined
  const lazyFace = (): RollupForestFace => (face ??= rollupForestFaceOf(forest))
  const childrenOf = overrides.childrenOf ?? ((id: string) => lazyFace().childrenOf(id))
  const referrersOf = overrides.referrersOf ?? ((id: string) => lazyFace().referrersOf(id))
  /**
   * **`$self` 在汇总里的主语是候选块**（被数的那个子块），不是持有属性的块。
   * 解析只发生在条件真的用到 `$self` 时：按候选块把记号替换成它的 id／值再判，
   * 与查询路径同一份 `resolveSelfSpec`——第二套解析就会有两种「当前」。
   */
  const matches = (node: QueryNode, block: Block): boolean => {
    if (!usesSelf(node)) return matcher.matches(node, block)
    return matcher.matches(resolveSelfSpec({ where: node }, block, forest, fields).where, block)
  }
  return (host, raw) => {
    const spec = parseRollup(raw)
    if (!spec) return { value: undefined, error: 'unsupported' }
    // 待定闸：沿引用域还没穷尽装载 ⇒ 不算（算出来也是半截数，画上去就是闪烁），顺手叫补装
    if (spec.domain.throughRefs === true && overrides.pendingOf?.(host.id)) {
      overrides.onPending?.(host.id)
      return { value: undefined, pending: true }
    }
    return evaluateRollup(host, spec, { matches, childrenOf, referrersOf, fields })
  }
}

export function runQuery(spec: QuerySpec, input: QueryRunInput): QueryHit[] {
  const host = input.selfId !== undefined ? findById(input.blocks, input.selfId) : undefined
  const selfUsed = usesSelf(spec.where)
  // 含 `$self` 却没有宿主 ⇒ 空结果。**不退回全库**：那会把「看不懂的指代」变成一次大范围命中，
  // 而用户看到的只是「结果不对」，没有任何线索指向条件。
  if (!host && selfUsed) return []
  // 字段表服务 `{prop}`、`$self` 解析与**属性排序键**：where 不用 prop 时排序键仍要读派生值
  //（公式/汇总只在表里现算）——缺表等于按空值排、静默不生效，与「面板写得进就排得动」冲突。
  // 保留键（created/modified/refCount/random/_date）各自有取值口，不进这份判据。
  const sortUsesField = spec.sort?.some((s) => !['created', 'modified', 'refCount', 'random', '_date'].includes(s.by)) === true
  const fields = selfUsed || usesProp(spec.where) || sortUsesField ? fieldTableOf(input.blocks) : EMPTY_FIELD_TABLE
  const q = host ? resolveSelfSpec(spec, host, input.blocks, fields) : spec
  const refTables = usesRef(q.where) ? refTablesOfForest(input.blocks, usesRelationPath(q.where)) : undefined
  const env: QueryEnv = {
    refSources: refTables?.sources ?? NO_REF_SOURCES,
    ...(refTables?.outgoing ? { outgoing: refTables.outgoing } : {}),
    ...(refTables && usesRefAny(q.where) ? { refFroms: refTables.froms } : {}),
    tags: collectTags(q.where, input.blocks),
    fields,
    // 汇总属性自己的条件里也可能问「内容含…」
    ...(usesMatch(q.where) || usesRelationPath(q.where) || fields.rollups.size > 0 ? { find: findIn(input.blocks) } : {}),
    ...(input.assetKindOf ? { assetKindOf: input.assetKindOf } : {}),
    ...(input.today ? { today: input.today } : {}),
    ...(input.excludeIds && input.excludeIds.length > 0 ? { excludeIds: new Set(input.excludeIds) } : {}),
  }
  /**
   * 汇总求值器：查询条件/排序读 `readField` 时，`_rollup` 属性在这里现算。
   * 只给**这一份** fields 注入（索引路径的缓存表另复制一份），不污染模块级空表。
   */
  if (fields.rollups.size > 0) {
    const { childrenOf, referrersOf } = rollupForestFaceOf(input.blocks)
    const matcher = createMatcher(input.blocks, env)
    fields.evaluateRollup = (host, raw) => {
      const rollup = parseRollup(raw)
      if (!rollup) return { value: undefined, error: 'unsupported' }
      return evaluateRollup(host, rollup, { matches: matcher.matches, childrenOf, referrersOf, fields })
    }
  }
  const roots: readonly Block[] = input.blocks

  /**
   * 成员条件的候选集：顶层就是 `{role:'journal'}` 时，「库里有哪些天」的**一天一个**
   * 口径就是候选集（同一天多块的坏数据只取先序第一个）。
   * 它不是范围条件：判定不做任何特殊处理，换掉的只是同一批块去掉重复后的集合。
   *
   * ⚠️ 用**候选集**而不是 `roots`：把候选块当 root 会把 `QueryHit.path` 截成 `[]`。
   *    路径是真实 root→parent 链（`pathFixture` 的嵌套日用例钉住）。
   */
  const journalCandidates = isExactRoleJournal(q.where)
    ? new Set(journalDays(input.blocks).map((day) => day.id))
    : undefined
  return evaluateQuery(q, roots, env, input.blocks, journalCandidates)
}

/* ------------------------------------------------------------ `$self`：相对条件 */

/**
 * 条件里有没有 `'$self'` 这个**字符串哨兵**。
 *
 * 为什么是字符串而不是新原子：`canonicalSpec` 逐条列了每一种条件、只存字面量——
 * 加一个 `{self:true}` 原子就要两边一起加，而它表达的东西本来就能用**已有的值位**说清
 * （「指向我」「我这天」「我的标签」「我的可读文本」）。哨兵只是这些值位的一个特殊取值。
 */
export function usesSelf(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesSelf)
  if ('any' in node) return node.any.some(usesSelf)
  if ('not' in node) return usesSelf(node.not)
  if ('up' in node) return usesSelf(node.up)
  if ('down' in node) return usesSelf(node.down)
  if ('near' in node) return usesSelf(node.near)
  if ('is' in node) return node.is === SELF
  if ('ref' in node) return refTargetOf(node.ref) === SELF
  if ('related' in node) return node.related.to === SELF
  if ('tag' in node) return (typeof node.tag === 'string' ? node.tag : node.tag.id) === SELF
  if ('text' in node) return node.text === SELF
  if ('prop' in node) return 'eq' in node.prop && node.prop.eq === SELF
  return false
}

/**
 * 条件里有没有 `{prop}` 节点（含嵌套在 all/any/not/方向原子里的）。
 *
 * 字段表只服务 `{prop}` 判定与 `$self` 解析；纯 `{role}`／`{tag}`／`{text}`
 * 查询带一张表只是白扫两趟森林（日记流每次装载都会付）。
 */
function usesProp(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesProp)
  if ('any' in node) return node.any.some(usesProp)
  if ('not' in node) return usesProp(node.not)
  if ('up' in node) return usesProp(node.up)
  if ('down' in node) return usesProp(node.down)
  if ('near' in node) return usesProp(node.near)
  return 'prop' in node
}

/** 哨兵字面量：条件里写它 ＝ 「这一块自己」的这一侧面 */
export const SELF = '$self'

/**
 * 条件里有没有相对日期值位（`{rel:{days}}`）。
 *
 * 调用方用它决定两件事：要不要注入基准日、抬头要不要给「按本页日期」的锚。
 * 没有相对日期的查询带一个 today 上下文只是白算，还会让冻结键天天变。
 */
export function usesToday(node: QueryNode): boolean {
  if ('all' in node) return node.all.some(usesToday)
  if ('any' in node) return node.any.some(usesToday)
  if ('not' in node) return usesToday(node.not)
  if ('up' in node) return usesToday(node.up)
  if ('down' in node) return usesToday(node.down)
  if ('near' in node) return usesToday(node.near)
  if (!('prop' in node)) return false
  const op = node.prop
  if ('eq' in op && relativeDaysOf(op.eq) !== undefined) return true
  if ('neq' in op && relativeDaysOf(op.neq) !== undefined) return true
  if ('gt' in op && relativeDaysOf(op.gt) !== undefined) return true
  if ('gte' in op && relativeDaysOf(op.gte) !== undefined) return true
  if ('lt' in op && relativeDaysOf(op.lt) !== undefined) return true
  if ('lte' in op && relativeDaysOf(op.lte) !== undefined) return true
  return false
}

/**
 * 相对日期的**基准日**：锚在宿主上 ⇒ 宿主那一天的 `_date`；否则系统今天。
 *
 * 宿主没有日期（查询块被搬到普通页／投影到非日记页）⇒ **退回系统今天**：
 * 「按本页日期」问不出来的时候给出缺省语义，而不是空集——`$self` 的
 * 「永不命中」留给「会把一切命中」的危险值（空文本/空值），这里不是。
 */
export function resolveTodayBase(spec: QuerySpec, hostDate: string | undefined, systemToday: string): string {
  return spec.todayFrom === 'host' && hostDate !== undefined && hostDate !== '' ? hostDate : systemToday
}

/**
 * 把条件里的 `'$self'` 解析成**宿主的这一侧面**。纯函数，不改入参。
 *
 * | 条件 | 解析成 |
 * |---|---|
 * | `{is:'$self'}` | 宿主自己 |
 * | `{ref:'$self'}` | 指向宿主 id |
 * | `{tag:'$self'}` | 宿主带的那几个标签（`any` 并集） |
 * | `{text:'$self'}` | 宿主的可读文本（`displayTextOf`） |
 * | `{prop:{id, eq:'$self'}}` | 宿主**同一属性**的值（没有这一栏／值为空 ⇒ 永不命中） |
 *
 * 「在某一天下面」不再有专用值位：它是 `{up:{all:[{role:'journal'},{prop:{id:'_date',eq:'$self'}}]}}`
 * —— 日期本身用通用属性条件问，`$self` 只回答「宿主那一格的值」。
 *
 * ⚠️ **解析只写这一处**：纯函数路径与索引路径在求值第一行调它。写第二份就会得到
 *    「同一个 tab 在两条路径下结果不同」，而那是不报错的。
 * ⚠️ 解析出**空值**（宿主没有这一栏／可读文本／标签为空）⇒ 换成一条**永不命中**的条件，
 *    而不是把空串当成值去比 —— `{text:''}` 会命中所有块，`{eq:''}` 同理。
 * ⚠️ `{tag}` 按**标签块 id**存（与 `_tags` 同一条口径），宿主的标签 id 直接进 `any`；
 *    森林仍要传（`eq:'$self'` 的字段表按需建）。
 */
export function resolveSelfSpec(spec: QuerySpec, host: Block, forest: readonly Block[], provided?: FieldTable): QuerySpec {
  const hostTagIds = tagIdsOf(host)
  /** 字段表按需建：只有 `eq:'$self'` 需要它；调用方已有缓存时传进来，不重复扫两趟 */
  let fields: FieldTable | undefined = provided
  const node = (n: QueryNode): QueryNode => {
    if ('all' in n) return { all: n.all.map(node) }
    if ('any' in n) return { any: n.any.map(node) }
    if ('not' in n) return { not: node(n.not) }
    if ('up' in n) return { up: node(n.up) }
    if ('down' in n) return { down: node(n.down) }
    if ('near' in n) return { near: node(n.near) }
    if ('is' in n) return { is: n.is === SELF ? host.id : n.is }
    if ('ref' in n) {
      if (typeof n.ref === 'string') return { ref: n.ref === SELF ? host.id : n.ref }
      // 不限目标（缺 `to`）没有 `$self` 可解析，原样带走——不给它注入 `to: undefined`
      if (n.ref.to === undefined) return n
      return { ref: { ...n.ref, to: n.ref.to === SELF ? host.id : n.ref.to } }
    }
    if ('related' in n) {
      return n.related.to === SELF ? { related: { ...n.related, to: host.id } } : n
    }
    if ('prop' in n) {
      if (!('eq' in n.prop) || n.prop.eq !== SELF) return n
      fields ??= fieldTableOf(forest)
      const { declared, value } = readField(host, n.prop.id, fields)
      if (!declared || value === undefined || value === null || value === '') return NEVER
      return { prop: { id: n.prop.id, eq: value } }
    }
    if ('tag' in n) {
      const id = typeof n.tag === 'string' ? n.tag : n.tag.id
      const desc = typeof n.tag === 'string' ? false : n.tag.desc === true
      if (id !== SELF) return { tag: n.tag }
      if (hostTagIds.length === 0) return NEVER
      // `$self` 是对每个宿主标签分别展开的：`desc` 跟着每一支走，不在这里丢
      return { any: hostTagIds.map((tid) => (desc ? { tag: { id: tid, desc: true } } : { tag: tid })) }
    }
    if ('text' in n) {
      if (n.text !== SELF) return { text: n.text }
      const text = displayTextOf(host)
      return text === '' ? NEVER : { text }
    }
    return n
  }
  return { ...spec, where: node(spec.where) }
}

/**
 * **这个条件一条都匹配不到吗**（空条件树）。
 *
 * 「还没有条件」在模型里就是 `{any: []}`（`[].some` ＝ false）。界面要能把
 * 它与「有条件但没命中」说成两句不同的话：前者是「去加一条条件」，后者是
 * 「这批条件没有结果」——同一屏两种空，用户下一步做的事完全不同。
 */
export function isEmptyWhere(node: QueryNode): boolean {
  return 'any' in node && node.any.length === 0
}

/**
 * 「永不命中」的条件：`{any: []}` 的判定是 `[].some(...)` ＝ `false`。
 *
 * ⚠️ 不用 `{all: []}`：那是**恒真**（`[].every(...)`），正好相反。
 */
const NEVER: QueryNode = { any: [] }


/**
 * `{tag}` 成员表的键：同一标签的直读与「含子标签」是两种成员集，不许共用一格。
 */
export function tagMemberKey(id: string, desc: boolean): string {
  return desc ? `d:${id}` : id
}

/**
 * 每个 `{tag}` 条件的成员表：遍历条件树、按 `tagMemberKey` 去重、只问一次 resolver。
 *
 * 成员怎么算由调用方给（纯函数路径查森林、索引路径查成员表）；遍历与去重只此一份
 * —— 两条求值路径不会因为新增节点类型而分叉。
 *
 * ⚠️ 每个 tag 条件各建一张表：不能并成一张 `Set`，否则 `all:[tag:A, tag:B]` 退化成 `any`。
 */
export function collectTagMembers(
  node: QueryNode,
  membersOfTag: (tagId: string, desc: boolean) => ReadonlySet<string>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  const visit = (n: QueryNode): void => {
    if ('all' in n) n.all.forEach(visit)
    else if ('any' in n) n.any.forEach(visit)
    else if ('not' in n) visit(n.not)
    else if ('up' in n) visit(n.up)
    else if ('down' in n) visit(n.down)
    else if ('near' in n) visit(n.near)
    else if ('tag' in n) {
      // 条件里的值就是**标签块 id**；id 解析不到活着的标签块 ⇒ 空集（那个标签不存在，自然没有块带它）—— 不是「当文本搜」
      const id = typeof n.tag === 'string' ? n.tag : n.tag.id
      const desc = typeof n.tag === 'string' ? false : n.tag.desc === true
      const key = tagMemberKey(id, desc)
      if (out.has(key)) return
      out.set(key, new Set(membersOfTag(id, desc)))
    }
  }
  visit(node)
  return out
}

/**
 * 按**每个 tag 条件自己**建成员表（一次性算出，避免每个块都扫一遍森林）。
 *
 * ⚠️ 标签名先解析成标签块 id，再按归属查：认 id 不认名字 ⇒ 标签改名不影响查询语义。
 *    名字解析不到 ⇒ **空集**（那个标签还不存在，自然没有块带它）—— 不是「当文本搜」。
 */
function collectTags(node: QueryNode, forest: readonly Block[]): Map<string, Set<string>> {
  /** 「含子标签」那几支共用的邻接表（`membersOf` 缺省每次现建一张） */
  let adj: Adjacency | undefined
  return collectTagMembers(node, (id, desc) => {
    const tag = findById(forest, id)
    if (!tag) return new Set<string>()
    if (!desc) return new Set(tagMemberIds(tag.id, forest))
    // 「含子标签」不在这里另写一套闭包：成员判据只有 `tag-tree.ts` 那份（同类栏／引用候选同源）
    adj ??= buildAdjacency(forest)
    return membersOf(tag.id, forest, adj)
  })
}

/** 在森林里按 id 找块。复用 `tree.ts` 的 `findPath`（不另写一份遍历） */
export function findById(blocks: readonly Block[], id: string): Block | undefined {
  const path = findPath(blocks, id)
  return path ? path[path.length - 1] : undefined
}
