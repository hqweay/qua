/**
 * **共享 block store**：块（含行内内容与 annos）、undo 只有一份，
 * 多个 `BlockEditor` 视图读同一份数据；编辑任一实例，其他实例经 `apply` 的通知重渲染。
 *
 * 为什么需要它：反链/查询视图和正文会渲染**同一个源块**。如果编辑器各持一份拷贝，
 * 两份可编辑拷贝会分叉。store 让「块」只有一份，视图只是它的投影。
 *
 * 边界：
 *   · store 在 `core/`，**零 DOM**；视图通过 `subscribe` 得到通知。
 *   · undo 是全局的；条目只记这次事务动过的块（前态／后态 ＋ 落点）。
 *     行内内容与 annos 住块上 ⇒ 天然带全它们，没有第二份要拼装。
 *   · **宣布只有一个入口**：`apply(ops)`（事务的出口）。调用方不许自己发通知 ——
 *     否则索引会被无谓作废、订阅者会被通知两次（两者都不报错，只是变慢/抖动）。
 *   · **撤销条目只记这次事务动过的块**（前态／后态 ＋ 落点），不存整片森林；
 *     撤销/重做只对那几块生成 op（`kb/scoped.ts`）。
 */
import { UndoStack, type DeviceUndoStep, type UndoKind } from './undo.ts'
import type { Block, SystemPropId } from './model.ts'
import { ALIASES_PROP, DELETED_AT_PROP, aliasesOf, isDeleted, primaryAliasOf } from './model.ts'
import { changedRefTargets, refTargetCountsOfEdges, type RelationEdge } from '../relations/relations.ts'
import type { Sel } from './selection.ts'
import { applyOps as patchIndex, blockIdByAlias, cloneIndex, indexInsertedSubtrees, lookupBlock, rebuild, relationsTo, type Index } from '../infra/index-port.ts'
import { aliasLeaf, normalizeAlias } from '../identity/alias.ts'
import { isJournal, journalDate, journalDateRefsOf, journalFeedEntriesOf, journalHasContent, type JournalFeedEntry } from '../identity/journal.ts'
import { applyOps } from '../kb/diff.ts'
import type { UndoCapture } from '../kb/scoped.ts'
import { scopedOps } from '../kb/scoped.ts'
import type { AliasState, ForestLookup, Op } from '../kb/types.ts'
import { changesOf, structuralOf } from '../kb/changes.ts'
import { walkForest } from './walk.ts'

/** 草稿分叉的深拷：手写递归比 `structuredClone` 快一个数量级（实测 20k 块 47ms → 5ms） */
function cloneValue<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) {
    const out: unknown[] = []
    for (const item of v) out.push(cloneValue(item))
    return out as T
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(v)) out[key] = cloneValue((v as Record<string, unknown>)[key])
  return out as T
}

function cloneBlock(b: Block, byId: Map<string, Block>): Block {
  const copy: Block = {
    ...b,
    content: cloneValue(b.content),
    children: b.children.map((child) => cloneBlock(child, byId)),
  }
  if (b.annos !== undefined) copy.annos = cloneValue(b.annos)
  if (b.props !== undefined) copy.props = cloneValue(b.props)
  byId.set(copy.id, copy)
  return copy
}

/** 子树里的每一块（含软删）：淘汰与钉住判据共用「子树」这一条口径 */
function walkSubtree(root: Block, fn: (b: Block) => void): void {
  walkForest([root], (b) => fn(b), { includeDeleted: true })
}

/**
 * 这批 op 可能改到哪些**源块**的引用边（用于事务出口的前后对账）。
 *
 * 删除/恢复的 op 只报操作根，但子树里每一块的边都会一起退场/入场 ⇒ 要补走子树。
 * 清除按子树**逐块**发 op（重放需要每一块自己的账），因此不再走子树。
 */
function relationSourceIdsOf(index: Index, ops: readonly Op[]): Set<string> {
  const out = new Set<string>()
  const walked = new Set<string>()
  for (const op of ops) {
    if (op.e === 'prop' || op.e === 'anno') {
      out.add(op.block)
      continue
    }
    out.add(op.id)
    if (op.op !== 'exist') continue
    if (op.state === 'purged') continue
    if (op.state === 'present' && index.blocks.has(op.id)) continue
    if (op.state === 'deleted' && !index.blocks.has(op.id)) continue
    if (walked.has(op.id)) continue
    const root = index.blocks.get(op.id) ?? index.all.get(op.id)
    if (!root) continue
    walkSubtree(root, (b) => {
      out.add(b.id)
      walked.add(b.id)
    })
  }
  return out
}

/** 事务前后的入向引用目标差异：`reset` 表示整张关系表被重算 */
function relationDeltaOf(
  index: Index,
  sources: ReadonlySet<string>,
  before: ReadonlyMap<string, readonly RelationEdge[] | undefined>,
  reset: boolean,
): RelationDelta {
  if (reset) return { targets: [], sources: [], reset: true }
  const targets = new Set<string>()
  const changedSources: string[] = []
  for (const id of sources) {
    const b = refTargetCountsOfEdges(before.get(id))
    const a = refTargetCountsOfEdges(index.outgoing.get(id))
    const changed = changedRefTargets(b, a)
    if (changed.length === 0) continue
    changedSources.push(id)
    for (const to of changed) targets.add(to)
  }
  return { targets: [...targets], sources: changedSources, reset: false }
}

/**
 * 订阅者收到的信号。
 *
 * `ids`（可选）＝**这次动过哪些块**。查询视图靠它判断「结果里的块是不是变了」，
 * 而不是靠「store 被碰过几次」——后者会把「刷新顺带引起的重渲染」也算成过期（实测假阳性）。
 * ⚠️ 拿不到精确 id 的调用方（续用旧的 `touch(this)`）就不传，订阅者必须容忍 `ids === undefined`。
 */
/**
 * 订阅者收到的信号：**谁发起的**、**动过哪些块**、**是不是结构变化**。
 *
 * 第三参（`structural`）由 op 形状推导（`structuralOf`，单一判据）：
 * 正文改动可以「按 id 局部替换」，树变了之后行集合本身变了 ⇒ 要整页重画。
 * 订阅者可省略它（TS 允许多参函数被少参调用）；只有需要区分两类重画的视图用它。
 *
 * ⚠️ 曾经还有第三个参数 `forestReplaced`（「整片森林被换掉了」）：撤销那时
 * `JSON.parse` 换掉整片森林 ⇒ 各视图手里的块对象当场过期，必须靠这个旗标
 * 让它们「按 id 重取、并且不许推迟」。撤销改走 `applyOps`（原地写格、对象身份不变）之后，
 * **没有任何地方需要它了** —— 旗标存在的唯一原因是旧机制的实现细节。
 *
 * 第四参（`relations`）＝ 这次变化动了哪些**引用目标的入向计数**。
 * 派生读数（行尾引用数、反链缓存）不该由每个写路径各自记得失效——那正是
 * 「删引用后角标停在旧数字」反复出现的形状。事务出口已经知道改前/改后两张边表，
 * 就在这里一次算清：`reset` 表示整张关系表被重建（schema/标签类/anno 成员变化），
 * 所有缓存的全库计数都可能过期；否则 `targets` 是精确集合。
 *
 * 第五参（`reacted`）＝ 这一笔事务里**事件引擎跑过规则**。规则与用户的写共用同一个
 * tx（同一批 op、同一次撤销），但规则写出的块不是发起者画过的；只按 `source`
 * 判「自己发起 ⇒ 屏幕已画好」会把那部分漏在屏幕外。
 */
export interface RelationDelta {
  /** 入向引用计数变了的目标（`reset` 时为空 —— 所有目标都该重取） */
  targets: readonly string[]
  /** 出向引用边真的变了的源块：本地边集缓存按源替换，不必整表重取 */
  sources: readonly string[]
  /** 关系表被整体重算：任何缓存的全库引用计数都不可信 */
  reset: boolean
  /** 显示名/呈现可能变了的块（改名、属性、存在性，或无别名块的正文） */
  labelTargets?: readonly string[]
  /** 显示名依赖 labelTargets 的已装载源块（引用、行内标签、实例、块标签、摘录、属性/露面） */
  labelSources?: readonly string[]
}

/** 在行上显示目标名字的关系边（只走已装载索引的入向表，不扫全库） */
const LABEL_EDGE_KINDS = new Set<RelationEdge['kind']>([
  'inline',
  'tagMention',
  'tag',
  'cites',
  'property',
  'annotates',
  'belongsTo',
])

/**
 * 改了也不影响「别处怎么显示这一块」的格子：底部面板挂哪几栏、怎么筛怎么排。
 * 标签的面板换一次排序，不该让带着它的每一行、每一张卡都重画一遍。
 */
const NOT_A_LABEL: ReadonlySet<string> = new Set<SystemPropId>(['_mounts'])

/** 这块的显示名是否由正文派生（有主名叶子或日记日期就不是） */
function labelDerivesFromContent(b: Block | undefined): boolean {
  if (!b) return true
  if (isJournal(b)) return false
  return aliasLeaf(primaryAliasOf(b)) === ''
}

function collectSubtreeIds(root: Block | undefined, out: Set<string>): void {
  if (!root) return
  walkSubtree(root, (b) => {
    out.add(b.id)
  })
}

/**
 * 沿现有入向关系边收集依赖 labelTargets 显示名的已装载源块（最多两跳，匹配 summaryText 的默认预算）。
 * 只读索引表：无入边时 O(1)，打字改有主名块的正文时 labelTargets 为空。
 */
function labelSourceIdsOf(
  index: Index,
  labelTargets: readonly string[],
  before: ReadonlyMap<string, readonly RelationEdge[] | undefined>,
): string[] {
  if (labelTargets.length === 0) return []
  const sources = new Set<string>()
  // 标题还会反向显示直接下级。摘边或删除后只有事务前的出边能找到原上级。
  for (const id of labelTargets) {
    for (const edges of [before.get(id), index.outgoing.get(id)]) {
      for (const e of edges ?? []) if (e.kind === 'belongsTo') sources.add(e.to)
    }
  }
  const queued = new Set<string>(labelTargets)
  let frontier: Array<{ id: string; depth: number }> = labelTargets.map((id) => ({ id, depth: 0 }))
  while (frontier.length > 0) {
    const next: Array<{ id: string; depth: number }> = []
    for (const item of frontier) {
      for (const e of relationsTo(index, item.id)) {
        if (!LABEL_EDGE_KINDS.has(e.kind)) continue
        if (e.from === item.id) continue
        sources.add(e.from)
        if (item.depth === 0 && !queued.has(e.from)) {
          const fromBlock = index.blocks.get(e.from)
          if (fromBlock && labelDerivesFromContent(fromBlock)) {
            queued.add(e.from)
            next.push({ id: e.from, depth: 1 })
          }
        }
      }
    }
    frontier = next
  }
  return [...sources]
}

export type StoreSubscriber = (
  source?: unknown,
  ids?: readonly string[],
  structural?: boolean,
  relations?: RelationDelta,
  reacted?: boolean,
) => void

/**
 * **这一条通知是不是「我」发起的那笔编辑**。
 *
 * `source` 是发起写的那台编辑器（见 `Run` 的口径）。自己发起的编辑，本视图已经画过了；
 * 再整片重载一次只会把正在发生的事打断（光标、组合期、正被按的按钮）。但「欠不欠
 * 一次重装」是另一件事：可编辑块列的成员判定读内容，自己的编辑也会让它过期。
 *
 * ⚠️ 「我没有编辑器」不算「我发起的」：懒建的视图、表格分支下没有大纲时，一条没有
 *    source 的写入（换库）仍是**别人的**变化，该跟。
 * ⚠️ 它只回答这一句，不回答「结果要不要重算」——撤销时 source 正是自己，但条件
 *    真的回滚了；那是调用方按「条件变没变」判的。
 */
export function isOwnEdit(source: unknown, mine: unknown): boolean {
  return mine != null && source === mine
}

/**
 * **工作集状态**：这一份 store 里到底装了库的多少。
 *
 * | 模式 | `blocks` | `isLoaded` | 谁在用 |
 * |---|---|---|---|
 * | 整库（旧路径／web） | 整片森林 | 索引里有它就算 | 浏览器单库、种子库、换库 |
 * | 工作集（桌面启动） | 当前视图闭包 | `loaded` 集合里有它才算 | 首帧之后的所有桌面读 |
 *
 * 为什么把「有没有加载」放在 store 而不是另造一层：多个视图共享**同一份块对象**
 * （I3）。如果工作集是第二个对象表，同一个 id 就会有两个对象；把 loaded 挂在
 * 唯一持有块对象的 store 上，`find` 与 `isLoaded` 天然回答同一个问题。
 *
 * ⚠️ 部分模式下 `blocks` **不是库**：顶层只代表「这些块的父没被装载」。
 * 任何把 `roots()` 当「库的页清单／顶层身份」的读都必须换实现，不能在这里猜。
 */
export type WorksetState = {
  /** `null` ＝ 整库在内存（旧路径）；非 null ＝ 已加载块 id 集合 */
  loaded: Set<string> | null
  /** 不可淘汰的块（打开着的视图、它们引用的身份块与祖先链） */
  pinned: Set<string>
  /** 装载顺序（LRU 淘汰的读数；`find` 命中会刷新） */
  order: Map<string, number>
  tick: number
  /**
   * **children 已读全的块**（正集：装进来默认未知，只有真的读全子树的装载方显式标入）。
   *
   * 与 `loaded` 分开：`loaded` 只回答「有没有这一块」，不回答「它的子树读全了没有」。
   * 裸块（按 id 预取）、祖先链行与真叶子的 `children` 都是 `[]`，形状上分不开——
   * 默认「已知」就会让漏标的装载路径把残缺子树当成完整内容。用正集让「未知」成为
   * 默认值：新装载路径忘了标最多多补读一次，不会静默少一截子树。
   *
   * 只有工作集模式有意义；整库模式恒为「知道」。
   */
  childrenKnown: Set<string>
}

/**
 * `markRefsSettled`/`markDerivedSettled` 宣布时的来源凭据：不是任何一台编辑器 ⇒
 * 订阅方按外部变化处理；装配层的唤醒合并也认它（同一宿主刚被订阅路径重画过，
 * 合并队列里就不必再画一次）。
 */
export const REFS_SETTLED_SOURCE = {}

/** 派生缓存的失效凭据（`BlockStore.deriveStamp` 的形状；住 store 上，缓存方只存它） */
export interface DeriveStamp {
  structureRev: number
  propsRev: number
  loadRev: number
  index: Index
}

export class BlockStore {
  blocks: Block[]
  undoStack = new UndoStack()
  /**
   * **森林被整片换过没有**（只有 `reset` ＝ 换库会置它）。
   *
   * 为什么需要它：增量落盘按 op 走，而换库**不产生 op** —— 它把森林整个换成另一份。
   * 落盘层据此判「这批必须整份写」，而不是靠「这批 op 是空的」去猜
   * （那会把「只是换了个落点」也当成整库重写）。
   */
  private replaced = 0
  /**
   * **模型修订号**：每次真改动（`apply` 带着非空 ops／`reset`）单调加一。
   *
   * 为什么渲染层需要它：行的派生物（块标图标、关闭态标记、chips、块下属性行……）
   * 都是**构造期**写进行元素上的，「同构重装」这类保留旧元素的快路必须先回答
   * 「这行画下之后模型动过没有」——按块逐个对账等于把渲染重做一遍，一个全局
   * 修订号是唯一便宜的答案。渲染在 stamp 时读它，保留时对它。
   */
  revision = 0
  /**
   * **结构修订号**：只随「树形／存在」变化推进（`block.upsert` 带 parent/prev、
   * `block.exist`、换库），**内容与属性的写入不推**。
   *
   * 为什么不能复用 `revision`：`revision` 每键都变，拿它当行投影的缓存键等于
   * 每键都失效。可见行只由「谁是活的、谁的孩子」＋折叠态决定——内容改一个字
   * 不改变行集合，却会推 `revision`。这两个问题的失效条件分开，缓存才有意义。
   */
  structureRevision = 0
  /**
   * **属性修订号**：任何 `prop.set` 都推（身份/字段声明/选项表这些「派生表的形状」
   * 可能跟着变）。内容与结构各有自己的键，这一格只回答「行派生的扫库结果还能不能复用」。
   * 低频：打字不产生 prop op。
   */
  propsRevision = 0
  /**
   * **装载代次**：工作集装载原地修补索引时推进（`indexLoaded` 非空批），不推结构／属性修订号。
   *
   * 为什么要单独一格：装载是**读**，不该惊动行集合（编辑器的行在装载前已经画好，
   * 整页重画会打断选区）——可它确实改了「读面」：新块、新子块、新引用边进了索引，
   * 按快照建的派生（行派生、字段表、汇总求值器）从这一刻起是旧的。缓存要认这个代次，
   * 否则「装载不推修订号」就等于「派生永远看不见后到的块」（汇总域实测：
   * 刚打开只算直接子块，增删一块才刷新）。
   */
  loadRevision = 0
  /**
   * **完整反链域已穷尽装载的宿主**（会话内事实）：机器接口导出前把「指向这一块的引用
   * 连一层子块」取到底后在这里登记；读面据此区分完整结果与未齐。换库与淘汰清空。
   */
  private refsSettledIds = new Set<string>()
  /**
   * **派生栏已穷尽装载的 (宿主，来源）**：键 `${hostId}\0${source}`（source 是装配层来源名，
   * store 只当不透明键）。与 `refsSettledIds`、`throughRefsSettledIds` 分开存：三个问题。
   * 同样随换库/淘汰作废。
   */
  private derivedSettledIds = new Set<string>()
  /** `throughRefs` 汇总的门已装载并读全子块（与完整反链域分开：它只覆盖正文透传门） */
  private throughRefsSettledIds = new Set<string>()
  /** 透传引用门补装触发口（装配层经 `setThroughRefsLoader` 注入） */
  private throughRefsLoader: ((hostId: string) => void) | null = null
  private subs = new Set<StoreSubscriber>()
  /** 装载唤醒口的订阅者（见 `subscribeLoaded`）：与 `subs` 分开，因为收件人不同 */
  private loadSubs = new Set<(ids: readonly string[]) => void>()
  /**
   * **派生索引**（懒重建）：`null` ＝ 已失效，下次访问时从当前 `blocks` 重算一遍。
   *
   * 为什么挂在 store 上：它是**共享数据**的唯一持有者，多个视图读同一份；
   * 索引挂在别处就会出现「两个视图拿着不同代的索引」。
   * 为什么是懒的：一次渲染里会问很多次「这个 id 是哪块」，重建一次摊到所有查询上；
   * 每次改动都立刻重建则把成本提前到了**输入路径**上（打字时卡）。
   */
  private idx: Index | null = null
  /**
   * **诊断计数**（只增、不清零；给「成本不随体量增长」这类断言一个可判定的读数）。
   *
   * 为什么要它：这类退化（索引被作废后整库重建、订阅者被通知两次）**不报错**，
   * 界面只是慢一点；没有读数就只能靠推理，而推理验不出「修复是否真的生效」。
   */
  readonly probe = { rebuildCount: 0, notifyCount: 0 }
  /**
   * **工作集读数**（只增、不清零）：给「首帧到底装了多少、淘汰过没有」一个可判定的数。
   * `loaded`／`pinned` 是当前值，不是累计值。
   */
  readonly worksetProbe = { merges: 0, evictions: 0, loaded: 0, pinned: 0 }
  private workset: WorksetState = { loaded: null, pinned: new Set(), order: new Map(), tick: 0, childrenKnown: new Set() }

  constructor(blocks: Block[]) {
    this.blocks = blocks
  }

  subscribe(fn: StoreSubscriber): () => void {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }

  /**
   * **装载完成的唤醒口**：装载把新块挂进索引后通知「这一批新进了哪些块」。
   *
   * 为什么不走 `subscribe`：`subscribe` 的收件人是编辑器（行集合／选区跟着事务走），
   * 装载不该惊动它们；要被唤醒的只有**读面依赖装载的派生值**——汇总的宿主行
   * （值是子块／沿引用子块的函数，装载后要重算）。唤醒口只带 id 清单，
   * 「谁依赖谁」仍由依赖方自己按 id 推（`repaintRollupDependents` 的祖先＋门扫描）。
   *
   * 调用方只有装载咽喉（`Workset.absorb`，在 `indexLoaded` 之后）；这里只做分发。
   */
  subscribeLoaded(fn: (ids: readonly string[]) => void): () => void {
    this.loadSubs.add(fn)
    return () => this.loadSubs.delete(fn)
  }

  /** 装载出口的单次唤醒（空清单不发：没有新块就没有可依赖的读面变化） */
  announceLoaded(ids: readonly string[]): void {
    if (ids.length === 0) return
    for (const fn of this.loadSubs) fn(ids)
  }

  /** 这一块的「指向它的引用」装齐了没有（整库模式恒真：读面本来就全） */
  refsSettled(id: string): boolean {
    return this.workset.loaded === null || this.refsSettledIds.has(id)
  }

  /** `throughRefs` 汇总所需的透传门域齐了没有（整库模式恒真） */
  throughRefsSettled(id: string): boolean {
    return this.workset.loaded === null || this.throughRefsSettledIds.has(id)
  }

  markThroughRefsSettled(id: string): void {
    if (this.throughRefsSettledIds.has(id)) return
    this.throughRefsSettledIds.add(id)
    this.notify(REFS_SETTLED_SOURCE, [id], false)
  }

  /**
   * **登记引用穷尽并宣布**：装配层取到底后调一次。宣布走事务的同一出口（`notify`）、
   * 定点单块、非结构：编辑器按 id 重画该行、抽屉排一次重画、查询面重算——
   * 待定格子在这一刻变真值。重复登记不重复宣布。
   */
  markRefsSettled(id: string): void {
    if (this.refsSettledIds.has(id)) return
    this.refsSettledIds.add(id)
    this.notify(REFS_SETTLED_SOURCE, [id], false)
  }

  /** 这一栏的候选读齐了没有（整库模式恒真，同 `refsSettled` 的口径） */
  derivedSettled(hostId: string, source: string): boolean {
    return this.workset.loaded === null || this.derivedSettledIds.has(`${hostId}\0${source}`)
  }

  /** 登记一栏穷尽并宣布（同 `markRefsSettled` 的出口；栏面在宣布后重画一次变真值） */
  markDerivedSettled(hostId: string, source: string): void {
    const key = `${hostId}\0${source}`
    if (this.derivedSettledIds.has(key)) return
    this.derivedSettledIds.add(key)
    this.notify(REFS_SETTLED_SOURCE, [hostId], false)
  }

  /** 注透传引用门的补装触发口（显示面待定时调） */
  setThroughRefsLoader(fn: (hostId: string) => void): void {
    this.throughRefsLoader = fn
  }

  /** 索引重建后清「穷尽」登记：下一次渲染按新表重新补装，不把旧子集继续当齐 */
  resetDerivedLoads(): void {
    if (
      this.refsSettledIds.size === 0 &&
      this.derivedSettledIds.size === 0 &&
      this.throughRefsSettledIds.size === 0
    ) {
      return
    }
    this.refsSettledIds.clear()
    this.derivedSettledIds.clear()
    this.throughRefsSettledIds.clear()
  }

  kickThroughRefsLoad(id: string): void {
    this.throughRefsLoader?.(id)
  }

  /**
   * **派生缓存的失效凭据**：结构／属性／装载三代修订号＋索引对象身份，四样一起看。
   *
   * 收成 store 的方法而不是各缓存自拼键：漏拼一样的表现不是报错，是静默的旧读面
   * （装载代曾在六处缓存里整片缺席）。「构造时取一份，比对时问 store」是唯一一份判据，
   * 新增失效轴只改这里。
   */
  deriveStamp(): DeriveStamp {
    return {
      structureRev: this.structureRevision,
      propsRev: this.propsRevision,
      loadRev: this.loadRevision,
      index: this.index,
    }
  }

  matchesDeriveStamp(stamp: DeriveStamp): boolean {
    return (
      stamp.structureRev === this.structureRevision &&
      stamp.propsRev === this.propsRevision &&
      stamp.loadRev === this.loadRevision &&
      stamp.index === this.index
    )
  }

  /**
   * 通知其他视图：源视图自己已经渲染过；`source` 不参与重渲染。
   * `ids` ＝ 这次动过的块（可选）；`structural` ＝ 树的形状变没变（都从 op 推导，
   * 见 `StoreSubscriber` 的说明）。
   *
   * ⚠️ **不是公开的宣布入口**：调用方不许自己宣布模型变了。
   * 唯一的宣布者是一次事务的出口（`Kb.apply`），因为只有它知道「变了哪几格」。
   * 自己宣布 ⇒ 索引会被无谓作废、订阅者会被通知两次（真踩过：打字每键两次全视图重载）。
   * 唯一的例外是 `markRefsSettled`（装载穷尽也是 store 的事实，同一出口、单块定点）。
   */
  private notify(
    source?: unknown,
    ids?: readonly string[],
    structural?: boolean,
    relations?: RelationDelta,
    reacted?: boolean,
  ): void {
    this.probe.notifyCount++
    for (const fn of this.subs) fn(source, ids, structural, relations, reacted)
  }

  /**
   * **状态转移的唯一入口**：把一批 op 应用到当前森林，并**同时**做三件事 ——
   * 按 op 增量修补索引、通知订阅者、记诊断计数。
   *
   * 为什么收成一个：这三件事是同一个事实（「模型变成了这样」）的三个投影。
   * 分成两个入口（`applyOps` ＋ `touch`）时，第二个会把第一个的成果当场作废
   * （`touch` 无条件 `invalidateIndex`）—— 而那正是打字路径上每次按键都在发生的事。
   *
   * `ids` **从 op 推导**（`changesOf`）：调用方不再另外传一份「这次动过谁」，
   * 于是「索引修补的集合」与「视图重画的集合」结构上不可能分叉。
   *
   * ⚠️ 索引是**增量修补**，不是整库作废：一批 op 之后与全量重建逐字节一致
   * （`tests/index-port.test.ts` 的等式断言钉住）。
   */
  /**
   * catalog 的日记表是**全库身份摘要**，不是一次性快照：工作集外的天回答「哪些天存在」，
   * 写进来的天回答「这一天刚出现／刚删掉」。摘要必须跟 op 一起走，否则每条写路径都要
   * 记得回头重读库——同步出口补一次重读救不了本地物化／删除，那条洞第二次还会踩。
   * 落点就在 `apply`：本地事务、撤销重做、同步合并、purge 都经这里，一份投影全包。
   *
   * ⚠️ **未装载 ≠ 不存在**：工作集里查不到块时不能摘掉摘要行。今天之所以安全，是因为
   * 写路径先保证 touched id 已装载、purge 另走 undoLookup；这些都是入口前提，不是读面
   * 自己的判据。所以摘行只认 `exist{purged}` 这条显式 op，其他情况在 `index.all` 缺失时
   * 一律不动——将来出现「未装载块上的非 purge op」也只会留下旧摘要，不会静默丢一天。
   */
  private syncCatalogJournals(ids: readonly string[], ops: readonly Op[]): void {
    const catalog = this.catalogJournals
    if (catalog === null || ids.length === 0) return
    const purged = new Set<string>()
    for (const op of ops) {
      if (op.e === 'block' && op.op === 'exist' && op.state === 'purged') purged.add(op.id)
    }
    for (const id of ids) {
      const at = catalog.get(id)
      const b = this.index.all.get(id)
      if (!b) {
        // 没装载的块只能由 purge op 证明「全库里也没了」；其它 op 不碰摘要。
        if (purged.has(id)) catalog.delete(id)
        continue
      }
      const date = journalDate(b)
      if (at && date === '') catalog.delete(id)
      else if (at && date !== '') {
        at.date = date
        at.deleted = isDeleted(b) ? Number(b.props?.[DELETED_AT_PROP] ?? 0) : null
      } else if (date !== '') catalog.set(id, { id, date, deleted: isDeleted(b) ? Number(b.props?.[DELETED_AT_PROP] ?? 0) : null })
    }
  }

  /**
   * 地址被写：新地址按名字失效；旧地址不在 op 里（set 替换整组、delete 只带名字），
   * 连同指向该块的旧事实一起弃掉。存在状态被写（删/恢复/purge）同理整表作废：
   * 「没人占」的事实可能反转，无法按 op 反推旧名字。都是低频显式写，不进打字路径。
   */
  private syncAliasFacts(ops: readonly Op[]): void {
    if (this.aliasFacts.size === 0) return
    if (ops.some((op) => op.e === 'block' && op.op === 'exist')) {
      this.aliasFacts.clear()
      return
    }
    const changed = new Set<string>()
    for (const op of ops) {
      if (op.e === 'prop' && op.name === ALIASES_PROP) {
        changed.add(op.block)
        if (op.op === 'set' && Array.isArray(op.value)) {
          for (const raw of op.value) if (typeof raw === 'string') this.aliasFacts.delete(normalizeAlias(raw))
        }
      }
    }
    if (changed.size === 0) return
    for (const [norm, id] of this.aliasFacts) if (id !== null && changed.has(id)) this.aliasFacts.delete(norm)
  }

  apply(ops: readonly Op[], source?: unknown, opts: { reacted?: boolean } = {}): void {
    if (ops.length > 0) this.revision++
    const structural = structuralOf(ops)
    if (structural) this.structureRevision++
    if (ops.some((o) => o.e === 'prop')) this.propsRevision++
    /**
     * **入向引用计数变了哪些目标**——在修补索引的同一处算，写路径不必各自记得失效。
     * 改前那一侧只能在这里取：`applyOps` 之后旧边表就没了。
     */
    const index = this.index
    const sources = ops.length > 0 ? relationSourceIdsOf(index, ops) : new Set<string>()
    const before = new Map<string, readonly RelationEdge[] | undefined>()
    for (const id of sources) before.set(id, index.outgoing.get(id))
    /** 删除/恢复/清除只在根上发一条 exist；显示名解析看得到整棵子树的退场/回场 ⇒ 改前先把子树 id 收好 */
    const existLabelIds = new Set<string>()
    for (const op of ops) {
      if (op.e !== 'block' || op.op !== 'exist') continue
      existLabelIds.add(op.id)
      collectSubtreeIds(index.all.get(op.id), existLabelIds)
    }
    const resetBefore = index.relationsResetRevision
    patchIndex(index, ops, this.blocks)
    const baseRelations =
      ops.length > 0 ? relationDeltaOf(index, sources, before, index.relationsResetRevision !== resetBefore) : undefined
    const labelTargets = new Set<string>(existLabelIds)
    for (const op of ops) {
      if (op.e === 'prop') {
        // 属性低频（非打字）：任何一格都可能改显示名/身份色/图标/类型兜底或状态图标
        if (!NOT_A_LABEL.has(op.name)) labelTargets.add(op.block)
        continue
      }
      if (op.e !== 'block' || op.op !== 'upsert' || op.value.content === undefined) continue
      const b = index.blocks.get(op.id) ?? index.all.get(op.id)
      if (labelDerivesFromContent(b)) labelTargets.add(op.id)
    }
    const targetIds = [...labelTargets]
    const relations: RelationDelta | undefined = baseRelations
      ? targetIds.length > 0
        ? { ...baseRelations, labelTargets: targetIds, labelSources: labelSourceIdsOf(index, targetIds, before) }
        : baseRelations
      : undefined
    const ids = [...new Set(changesOf(ops).map((c) => c.id))]
    this.syncAliasFacts(ops)
    this.syncCatalogJournals(ids, ops)
    for (const c of changesOf(ops)) {
      if (c.kind === 'blocks' && c.id !== '*') this.dirtyDateRefSources.add(c.id)
    }
    this.notify(source, ids, structural, relations, opts.reacted === true)
  }

  /** 索引（**懒重建**）。任何改动之后第一次访问会重算一次，之后所有查询共用。 */
  get index(): Index {
    this.idx ??= (this.probe.rebuildCount++, rebuild(this.blocks))
    return this.idx
  }

  /** 按 id 找块（当前工作集；zoom 后当前对象可能在任意深度）—— 走索引，O(1) */
  find(id: string): Block | undefined {
    const b = lookupBlock(this.index, id)
    // 命中就刷新 LRU：淘汰该先淘汰「更久没被读到」的那一批
    if (b !== undefined && this.workset.loaded !== null) this.touch(id)
    return b
  }

  /* ------------------------------------------------------------ 工作集 */

  /**
   * **这一份 store 是不是只装了一个工作集**。
   *
   * 判据只有一个：`loaded` 不为 null。读侧据此决定「读不到就是未加载，不是不存在」，
   * 不能靠「blocks 少」去猜——小库的工作集与整库在形状上完全一样。
   */
  get partial(): boolean {
    return this.workset.loaded !== null
  }

  /** 工作集里有多少块（整库模式返回索引里的全部块，含软删） */
  get loadedCount(): number {
    return this.workset.loaded?.size ?? this.index.all.size
  }

  /**
   * **这块在不在内存里**（与「在不在库里」是两件事）。
   *
   * 整库模式：索引里有它就算加载（含软删——撤销/修复要按 id 找回被删块）。
   * 工作集模式：只有 `loaded` 集合里的才算。未加载的块**没有对象**，
   * 不造占位块：占位块会让同一个 id 出现第二份对象（I3）。
   */
  isLoaded(id: string): boolean {
    if (this.workset.loaded !== null) return this.workset.loaded.has(id)
    return this.index.all.has(id)
  }

  /**
   * 这一块的 **children 读全了没有**（整库模式恒真）。
   *
   * 只有工作集模式会返回假：按 id 预取的裸块（身份块／引用目标／候选闭包）
   * `children` 是空的，但那不是「它没有子块」。打开导航前必须补读，否则正文只有根行。
   */
  childrenKnown(id: string): boolean {
    return this.workset.loaded === null ? true : this.workset.childrenKnown.has(id)
  }

  /** 标记这批块的 children 还没读（裸块／祖先链装载、或子树只读到一半时） */
  markChildrenUnknown(ids: Iterable<string>): void {
    if (this.workset.loaded === null) return
    for (const id of ids) this.workset.childrenKnown.delete(id)
  }

  /** 标记这批块的 children 已经读全（子树读全之后） */
  markChildrenKnown(ids: Iterable<string>): void {
    if (this.workset.loaded === null) return
    for (const id of ids) this.workset.childrenKnown.add(id)
  }

  /**
   * 钉住一批块：淘汰不许动它们。
   *
   * 钉的是**对象所在的子树**：视图打开着的根、它引用的身份块、以及为面包屑加载的
   * 祖先链都要钉，否则一次淘汰会让正在显示的视图拿到过期副本（I3）。
   */
  pin(ids: Iterable<string>): void {
    for (const id of ids) this.workset.pinned.add(id)
    this.worksetProbe.pinned = this.workset.pinned.size
  }

  unpin(ids: Iterable<string>): void {
    for (const id of ids) this.workset.pinned.delete(id)
    this.worksetProbe.pinned = this.workset.pinned.size
  }

  isPinned(id: string): boolean {
    return this.workset.pinned.has(id)
  }

  /**
   * **换工作集的根**（装载器算好之后交给 store）。
   *
   * 两个口径由调用方保证、这里只执行：
   *   · `roots` 里的块对象必须是**已经共享的那一个**（已在工作集里的 id 不许换对象）；
   *   · `ids` 是这次装完后的全部已加载 id（含工作集里的软删块）。
   *
   * 为什么原地 `splice` 而不是换数组：`ws.blocks` 与 store 共用同一个数组
   * （装配层的 `syncSections` 直接搬引用）。换数组会让装配层手里的那份当场过期，
   * 下一次读就可能读到旧的根集合。
   *
   * 不通知订阅者：装载是**读**，不是一次编辑。把新载入的页画出来是装载方的事；
   * 这里通知只会让其它视图白重画一遍（还可能把它们的选区/折叠打断）。
   */
  /**
   * ⚠️ **整份换**（O(已装)）：生产装载路径已改走 `adoptLoaded` 的增量一格；
   * 这一格留给「把工作集整个换掉」的形状（测试夹具、将来换库）。
   */
  setWorkset(roots: Block[], ids: ReadonlySet<string>): void {
    this.blocks.splice(0, this.blocks.length, ...roots)
    const previous = this.workset.loaded
    this.workset.loaded = new Set(ids)
    // 整份换进来的那批按「形状完整」对待（测试夹具／将来换库）
    this.workset.childrenKnown = new Set(ids)
    // 只给**新装进来的**块盖装载时刻：否则每次再装一页都会把所有块刷成“刚用过”，LRU 失真
    for (const id of ids) if (!previous?.has(id)) this.touch(id)
    this.worksetProbe.merges++
    this.worksetProbe.loaded = ids.size
    this.discardIndex()
  }

  /* ------------------------------------------------------------ 装载的增量路径 */

  /**
   * **装载也走增量**（与编辑同一条索引路径）：把新装进来的块并入已加载集合，
   * 并按 op 修补索引——**不作废索引**。
   *
   * 为什么不能继续用 `setWorkset`：它整份换 `loaded`（O(已装)）再 `discardIndex`（下次
   * 访问整份 `rebuild`，也是 O(已装））。分窗装载一个万级块的单篇时，每窗一次 O(已装)
   * 就是 O(N²)：实测 10 万块分 50 窗要 31 秒，而一次装完只要 0.39 秒。
   */
  adoptLoaded(ids: Iterable<string>): void {
    if (this.workset.loaded === null) this.workset.loaded = new Set()
    const loaded = this.workset.loaded
    for (const id of ids) {
      if (loaded.has(id)) continue
      loaded.add(id)
      this.touch(id)
    }
    this.worksetProbe.merges++
    this.worksetProbe.loaded = loaded.size
  }

  /**
   * **本笔事务新插进来的子树**入册：它们本来就在内存里、形状完整（`children` 就是
   * 构造时给的那棵），所以「这一块要不要补装载」对它们只有一个答案——不用。
   *
   * 不入册的后果不是性能而是**行为**：`needsDoc` 会把「刚建出来的块」报成未装载，
   * 于是所有「建完就打开」的入口都去库里补读一次，而这时这一次写还躺在落盘防抖窗口里
   * （250ms）⇒ 读回空 ⇒ 打开闸按「没读到」中止（`whenDocLoaded`），屏幕毫无反应。
   * 整库模式（web／种子库）不走这条路，所以这个洞只在真库的部分装载面出现。
   *
   * 整库模式（`loaded === null`）什么都不做：那里 `isLoaded` 问的是索引。
   */
  markCreated(ids: Iterable<string>): void {
    const loaded = this.workset.loaded
    if (loaded === null) return
    for (const id of ids) {
      loaded.add(id)
      // 新子树的形状就是手上这一份：不欠子树读（欠了的话打开时正文只有根行）
      this.workset.childrenKnown.add(id)
      this.touch(id)
    }
    this.worksetProbe.loaded = loaded.size
  }

  /**
   * 装载路径的索引修补：`roots` 是这一批**挂进树里的片段根**（父可能已装载或为顶层）。
   *
   * 走 `patchIndex` 与编辑同一条路（`indexSubtree` 会把整棵新片段收进去），所以
   * 「装载出来的索引」与「整份重建」逐字节一致——`tests/index-port.test.ts` 的等式
   * 已经钉住这条；装载只是换了个调用方。
   */
  indexLoaded(entries: readonly { block: Block; parent: string | null }[]): void {
    indexInsertedSubtrees(this.index, entries, this.blocks)
    // 索引被装载原地改过一格：读面变了。推进装载代次（`deriveStamp` 的失效轴之一）——
    // 不推结构/属性修订号是刻意的（不惊动行集合），但缓存必须看得见这次读面变化。
    if (entries.length > 0) this.loadRevision++
  }

  /** 已装载块的对象（含软删块）；没装载 ⇒ `undefined`。装载路径用它保留对象身份 */
  loadedObject(id: string): Block | undefined {
    return this.index.all.get(id)
  }

  /** 这块在索引里吗（装载路径据此判断「新」与「换位置」） */
  isIndexed(id: string): boolean {
    return this.index.all.has(id)
  }

  /** 这块在树上此刻的父 id（`null` = 顶层；`undefined` = 索引里没有它） */
  parentIdInTree(id: string): string | null | undefined {
    return this.index.parentOfAll.get(id)
  }

  /** 从当前位置（父的 children 或森林顶层）摘下来；找不到就什么都不做 */
  detachFromTree(id: string, parentId: string | null): void {
    const block = this.index.all.get(id)
    if (!block) return
    const holder = parentId === null ? this.blocks : (this.index.all.get(parentId)?.children ?? null)
    if (!holder) return
    const at = holder.indexOf(block)
    if (at >= 0) holder.splice(at, 1)
  }

  /**
   * **按内存预算淘汰**未钉住的块，返回淘汰了多少块。
   *
   * 只在工作集模式下有作用；整库模式返回 0（旧路径的预算不在这里）。
   * 淘汰单位是**整棵子树**：摘一个父块却不摘子块，会留下「父不在、子还在顶层」的
   * 半截树；留下一个到处都在按 id 读的孤儿比少几块更糟。
   *
   * 顺序按 LRU（`order`）：最久没被 `find`/装载碰过的先走。候选页给出新装 id 收据时，
   * 只摘整棵都在收据里的子树，并保留任何钉住节点上下的整段链。
   */
  trimWorkset(budget: number, introduced?: ReadonlySet<string>): number {
    const loaded = this.workset.loaded
    if (loaded === null || loaded.size <= budget) return 0
    if (introduced?.size === 0) return 0
    /**
     * 收集候选：子树里**没有**被钉住的块。父块被摘时子块一起走，所以候选表里
     * 只需要「可以整棵摘掉」的那些；按 LRU 排，逐个摘到预算内。
     */
    const parentOf = new Map<string, Block | null>()
    const listOf = new Map<string, Block[]>()
    const order: string[] = []
    walkForest(
      this.blocks,
      (b, ctx) => {
        parentOf.set(b.id, ctx.parent)
        listOf.set(b.id, ctx.parent ? ctx.parent.children : this.blocks)
        if (introduced) order.push(b.id)
      },
      { includeDeleted: true },
    )
    let candidates: string[]
    if (introduced) {
      // Compute protected and wholly introduced subtrees in one reverse/forward pass.
      const pinnedBelow = new Set<string>()
      const protectedByAncestor = new Set<string>()
      const mixedSubtree = new Set<string>()
      for (const id of [...order].reverse()) {
        const parent = parentOf.get(id)
        if (this.workset.pinned.has(id) || pinnedBelow.has(id)) {
          pinnedBelow.add(id)
          if (parent) pinnedBelow.add(parent.id)
        }
        if (!introduced.has(id) || mixedSubtree.has(id)) {
          mixedSubtree.add(id)
          if (parent) mixedSubtree.add(parent.id)
        }
      }
      for (const id of order) {
        const parent = parentOf.get(id)
        if (this.workset.pinned.has(id) || (parent && protectedByAncestor.has(parent.id))) protectedByAncestor.add(id)
      }
      candidates = [...loaded].filter((id) => introduced.has(id) && !mixedSubtree.has(id) && !pinnedBelow.has(id) && !protectedByAncestor.has(id))
    } else {
      candidates = [...loaded].filter((id) => this.workset.pinned.size === 0 || !this.hasPinnedInSubtree(id))
    }
    candidates.sort((a, b) => (this.workset.order.get(a) ?? 0) - (this.workset.order.get(b) ?? 0))
    let evicted = 0
    for (const id of candidates) {
      if (loaded.size <= budget) break
      if (!loaded.has(id)) continue // 已经被父块的淘汰带走
      const b = this.index.all.get(id)
      const list = listOf.get(id)
      if (!b || !list) continue
      // 父块还留着（没被摘）才算一次真实摘除；父已摘 ⇒ 这块已经随之上路
      if (parentOf.get(id) && !loaded.has(parentOf.get(id)!.id)) continue
      list.splice(list.indexOf(b), 1)
      let n = 0
      walkSubtree(b, (node) => {
        if (loaded.delete(node.id)) n++
      })
      evicted += n
    }
    if (evicted > 0) {
      // 淘汰掉的块不再有「children 全不全」这件事；留着会让将来重装它时跳过子树读
      for (const id of this.workset.childrenKnown) if (!loaded.has(id)) this.workset.childrenKnown.delete(id)
      // 淘汰可能摘掉门的子树：穷尽登记随之作废（回来重访时待定→补装，不画摘剩的半截域）
      this.refsSettledIds.clear()
      this.derivedSettledIds.clear()
      this.throughRefsSettledIds.clear()
      this.worksetProbe.evictions++
      this.worksetProbe.loaded = loaded.size
      this.discardIndex()
    }
    return evicted
  }

  private touch(id: string): void {
    this.workset.order.set(id, ++this.workset.tick)
  }

  private hasPinnedInSubtree(id: string): boolean {
    const root = this.index.all.get(id)
    if (!root) return false
    let pinned = false
    walkSubtree(root, (b) => {
      if (this.workset.pinned.has(b.id)) pinned = true
    })
    return pinned
  }

  /* ------------------------------------------------------------ catalog（工作集外的全库身份摘要） */

  /**
   * **catalog 摘要**：全库的日记日期（由装载器喂进来，整库模式也可以喂）。
   *
   * 为什么挂在 store 上：创建路径的防重判据（`#名字` 归谁、这一天在不在）是
   * **全局**问题，而工作集只有当前视图的闭包。store 是编辑器、命令、读门面
   * 共同持有的唯一对象——把摘要放这里，三层都不必各自传一份。
   */
  private catalogJournals: Map<string, { id: string; date: string; deleted: number | null }> | null = null
  /** 全库日期引用目录（`BlockDateRef` 的 `(from_id, date)` 行）；未装载源由它回答，已装载源现扫正文 */
  private catalogDateRefs: { from_id: string; date: string }[] | null = null
  /** 这次会话里动过的源块：catalog 里的旧引用行不再可信，当前正文或已删状态才是答案 */
  private dirtyDateRefSources = new Set<string>()

  setCatalog(
    catalog: {
      journals: readonly { id: string; date: string; deleted: number | null }[]
      dateRefs?: readonly { from_id: string; date: string }[]
    } | null,
  ): void {
    this.catalogJournals = catalog === null ? null : new Map(catalog.journals.map((j) => [j.id, { ...j }]))
    this.catalogDateRefs = catalog === null ? null : (catalog.dateRefs ?? []).map((r) => ({ ...r }))
    this.dirtyDateRefSources.clear()
  }

  /* ------------------------------------------------------------ 按 id 补装载（工作集全局能力） */

  /**
   * **「这块还没装载，先装再重放」的宿主能力**，与 `prepareAlias` 同级：
   * 名字被未装载块占有时，`#`／`@` 落点与引用修复要复用那一块，不能按名字新建。
   * 正文、窗口、挂载区、查询视图共用这一台 store ⇒ 所有编辑器都读同一格；
   * 早先它只是正文编辑器的私有选项，非正文表面遇到未装载别名会直接拒建。
   * 没有 loader（整库模式）时直接回调——所有块本来就在内存里。
   */
  private docLoader: ((ids: readonly string[], then: () => void) => void) | null = null

  setDocLoader(fn: ((ids: readonly string[], then: () => void) => void) | null): void {
    this.docLoader = fn
  }

  ensureLoaded(ids: readonly string[], then: () => void): void {
    if (ids.length === 0 || !this.docLoader) {
      then()
      return
    }
    this.docLoader(ids, then)
  }

  /**
   * **单块轻装**：只把块自己的行装进来（children 未知，不读子树首窗）。
   *
   * 给「只需要块本身」的动作用的（补露面、改指向）：读整棵子树首窗（≤2000 行）只为给
   * 一块补个标签露面，是拿打开一页的成本付一次点查的钱。装进来的是裸块——要打开它、
   * 要看它子块的入口仍走 `ensureLoaded` 的全量路，这里装的只是「块在场」这一格事实。
   * 没有 loader（整库模式）时直接回调。
   */
  private bareLoader: ((ids: readonly string[], then: () => void) => void) | null = null

  setBareLoader(fn: ((ids: readonly string[], then: () => void) => void) | null): void {
    this.bareLoader = fn
  }

  ensureBlockLoaded(ids: readonly string[], then: () => void): void {
    const missing = ids.filter((id) => !this.isLoaded(id))
    if (missing.length === 0 || !this.bareLoader) {
      then()
      return
    }
    this.bareLoader(missing, then)
  }

  /* ------------------------------------------------------------ 地址归属（全局，按名点查） */

  /**
   * **「这个名字归谁」的两半**：内存里已知的 ＋ 去库里问过的。
   *
   * 为什么不再在启动时读全表：那张表随库线性长（大方量库上是启动的大头），而问它的
   * 只有创建路径的防重判据——一次点查就够。问到的答案在这次打开期间**是定论**：
   * 要改一个未装载块的名字，必须先把它装载进来，而装载过的块由（永远新鲜的）索引
   * 先回答；新造出来的块也当场进索引。所以这里没有失效问题，只有一个「问过没有」。
   */
  private aliasFacts = new Map<string, string | null>()
  private aliasResolver: ((norms: readonly string[]) => Promise<ReadonlyMap<string, string>>) | null = null

  /** 喂「按名点查」的库面（桌面＝IPC 具名读，web＝内存全森林）；没有它 ⇒ 永远 `unchecked` */
  setAliasResolver(fn: ((norms: readonly string[]) => Promise<ReadonlyMap<string, string>>) | null): void {
    this.aliasResolver = fn
    this.aliasFacts.clear()
  }

  /**
   * **这个名字此刻的归属**：三态。
   *
   * - `owned`：有人认领（索引里的活块，或库里查到的、可能未装载的块）；
   * - `absent`：**问过了**，库里没有——新建是安全的；
   * - `unchecked`：内存里没有、也没问过——**建块前必须先 `prepareAlias`**。
   *
   * `absent` 与 `unchecked` 必须分开：把「还没问」当作「没有」，就是造出第二个同名身份。
   */
  aliasState(name: string): AliasState {
    const local = blockIdByAlias(this.index, name)
    if (local !== undefined) return { kind: 'owned', id: local, loaded: this.isLoaded(local) }
    const norm = normalizeAlias(name)
    if (norm === '') return { kind: 'absent' }
    const fact = this.aliasFacts.get(norm)
    /**
     * **事实只对「未装载的块」有发言权**：装载过的块由索引回答（它是活的）。
     * 走到这里而事实指向一个**已装载**的块 ⇒ 那块已经把这个名字让出去了（改名／软删），
     * 事实过期 ⇒ 弃掉它、按「还不知道」处理（下次问库时会有新答案）。
     */
    if (fact !== undefined) {
      if (fact === null) return { kind: 'absent' }
      if (!this.isLoaded(fact)) return { kind: 'owned', id: fact, loaded: false }
      this.aliasFacts.delete(norm)
    }
    /**
     * 整库模式（索引覆盖全库）⇒ 查不到就是真的没有；只有工作集模式才存在「还没问」。
     * 这条判据与 `partial` 同源，不能靠「库小」去猜。
     */
    if (!this.partial) return { kind: 'absent' }
    return { kind: 'unchecked' }
  }

  /** Permanent address claim, including blocks hidden in the recycle bin. */
  aliasClaimState(name: string): AliasState {
    const norm = normalizeAlias(name)
    if (norm === '') return { kind: 'absent' }
    const local = this.index.aliasClaims.get(norm)
    if (local !== undefined) {
      const owner = Array.isArray(local) ? local[0] : local
      return { kind: 'owned', id: owner, loaded: this.isLoaded(owner) }
    }
    const fact = this.aliasFacts.get(norm)
    if (fact === null) return { kind: 'absent' }
    if (fact !== undefined) {
      if (!this.isLoaded(fact)) return { kind: 'owned', id: fact, loaded: false }
      const block = this.index.all.get(fact)
      if (block && aliasesOf(block).some((alias) => normalizeAlias(alias) === norm)) {
        return { kind: 'owned', id: fact, loaded: true }
      }
      this.aliasFacts.delete(norm)
    }
    return this.partial ? { kind: 'unchecked' } : { kind: 'absent' }
  }

  /** Check complete target claims before the index and storage commit are advanced. */
  canApplyAliases(ops: readonly Op[], allowUnchecked = false): boolean {
    return this.canApplyAliasesCore(ops, allowUnchecked)
  }

  /** A scoped undo/redo may replay a historical claim when no known competing owner exists. */
  canReplayAliases(ops: readonly Op[]): boolean {
    return this.canApplyAliases(ops, true)
  }

  private canApplyAliasesCore(ops: readonly Op[], allowUncheckedHistory: boolean): boolean {
    const targets = new Map<string, string[]>()
    const existence = new Map<string, 'present' | 'deleted' | 'purged'>()
    const claims = new Map<string, string>()
    for (const op of ops) {
      if (op.e === 'prop' && op.name === ALIASES_PROP) {
        if (op.op === 'set') {
          if (!Array.isArray(op.value) || !op.value.every((name) => typeof name === 'string')) return false
          targets.set(op.block, op.value)
        } else targets.set(op.block, [])
      } else if (op.e === 'block' && op.op === 'exist') {
        existence.set(op.id, op.state)
      }
    }

    const visibility = new Map<string, boolean>()
    const visibleAfter = (id: string): boolean => {
      const known = visibility.get(id)
      if (known !== undefined) return known
      const block = this.index.all.get(id)
      if (!block) return false
      const state = existence.get(id)
      if (state === 'purged') return false
      const parent = this.index.parentOfAll.get(id)
      const visibleParent = parent == null || visibleAfter(parent)
      const visible = visibleParent && (state === 'present' || (state !== 'deleted' && !isDeleted(block)))
      visibility.set(id, visible)
      return visible
    }
    for (const [id, state] of existence) {
      if (state === 'deleted') continue
      const root = this.index.all.get(id)
      if (!root) return false
      if (state === 'purged') {
        walkForest([root], (block) => { targets.set(block.id, []) }, { includeDeleted: true })
      } else if (state === 'present') {
        walkForest([root], (block) => {
          if (!visibleAfter(block.id) || targets.has(block.id)) return
          targets.set(block.id, aliasesOf(block))
        }, { includeDeleted: true })
      }
    }
    for (const [id, rawNames] of targets) {
      const names = new Set<string>()
      for (const raw of rawNames) {
        const name = normalizeAlias(raw)
        if (name === '') continue
        if (names.has(name)) return false
        names.add(name)
        const owner = claims.get(name)
        if (owner !== undefined && owner !== id) return false
        claims.set(name, id)
      }
    }

    for (const [name, id] of claims) {
      const state = this.aliasClaimState(name)
      if (state.kind === 'unchecked' && allowUncheckedHistory) continue
      if (state.kind === 'unchecked') return false
      if (state.kind !== 'owned') continue
      const knownOwners = this.index.aliasClaims.get(name)
      const ownerIds = Array.isArray(knownOwners) ? knownOwners : [state.id]
      for (const ownerId of ownerIds) {
        if (ownerId === id) continue
        const ownerTarget = targets.get(ownerId)
        if (!ownerTarget || ownerTarget.some((raw) => normalizeAlias(raw) === name)) return false
      }
    }
    return true
  }

  /**
   * **去库里核定这一批名字**，把它变成这次打开期间的事实。没有解析器（整库模式）：无事可做，
   * 因为整库模式的索引就是全库。失败**不**记成「没有」——留成 `unchecked`，让调用方拒建。
   */
  async prepareAlias(names: readonly string[]): Promise<void> {
    const pending = [...new Set(names.map((n) => normalizeAlias(n)).filter((n) => n !== ''))].filter(
      (n) => !this.aliasFacts.has(n),
    )
    if (pending.length === 0 || this.aliasResolver === null) return
    let found: ReadonlyMap<string, string>
    try {
      found = await this.aliasResolver(pending)
    } catch (e) {
      // 问不到 ≠ 没有：留成 `unchecked`（调用方据此拒建），下一次再问
      console.warn('[alias] lookup failed:', e)
      return
    }
    for (const norm of pending) this.aliasFacts.set(norm, found.get(norm) ?? null)
  }

  /**
   * **这个名字现在归谁**（只回答 id）。索引优先（它反映已装载块的最新名字），
   * 其次是这次打开期间**问过**的库答案；`unchecked` 仍返回 `undefined`——调用方要
   * 区分「没有」与「还没问」就改用 `aliasState`。
   */
  aliasTargetId(name: string): string | undefined {
    const local = blockIdByAlias(this.index, name)
    if (local !== undefined) return local
    const norm = normalizeAlias(name)
    return this.aliasFacts.get(norm) ?? undefined
  }

  /** 这一天在库里的记录（含软删）；catalog 在场回答全库，不在场走含软删的索引块表 */
  journalRecord(date: string): { id: string; deleted: number | null } | undefined {
    if (this.catalogJournals) {
      const hit = [...this.catalogJournals.values()].find((j) => j.date === date)
      return hit ? { id: hit.id, deleted: hit.deleted } : undefined
    }
    for (const b of this.index.all.values()) {
      if (b.props?.['_date'] === date) {
        return { id: b.id, deleted: isDeleted(b) ? Number(b.props?.[DELETED_AT_PROP] ?? 0) : null }
      }
    }
    return undefined
  }

  /** 全部可见日记天（升序）；catalog 在场回答全库（工作集只有当前窗口） */
  journalDates(): readonly string[] {
    if (this.catalogJournals) {
      return [...new Set([...this.catalogJournals.values()].filter((j) => j.deleted === null).map((j) => j.date))].sort()
    }
    return [...this.index.journals.keys()].sort()
  }

  /**
   * **真正写过东西的日记天**（日历圆点的口径）。
   *
   * 与 `journalDates` 的区别只在「有块」还是「有内容」：懒物化之后，今天仍然恒在，
   * 旧库也可能留着被删空的空天——它们存在，但没写过。已装载的块能现算完整子树；
   * 未装载的块只能相信存在（不能为了日历去下载/加载全库）。
   */
  journalWrittenDates(): readonly string[] {
    const out: string[] = []
    for (const date of this.journalDates()) {
      const rec = this.journalRecord(date)
      const b = rec ? (this.find(rec.id) ?? this.index.all.get(rec.id)) : undefined
      if (!b || journalHasContent(b)) out.push(date)
    }
    return out
  }

  /** 全库日记记录（含软删）：catalog 在场问摘要，否则看当前工作集/整库索引。 */
  private journalRecordsOf(): { date: string; deleted: number | null }[] {
    if (this.catalogJournals) {
      return [...this.catalogJournals.values()].map((j) => ({ date: j.date, deleted: j.deleted }))
    }
    const out: { date: string; deleted: number | null }[] = []
    walkForest(
      this.blocks,
      (b) => {
        const date = journalDate(b)
        if (date === '') return
        const at = b.props?.[DELETED_AT_PROP]
        out.push({ date, deleted: isDeleted(b) && typeof at === 'number' ? at : null })
      },
      { includeDeleted: true },
    )
    return out
  }

  /**
   * 日记流成员：**写过的天 ∪ 被引用但还没有块的天**（升序）。
   *
   * 目录来源分两半：未装载源读 catalog 的 `BlockDateRef` 摘要（索引口径，全库），
   * 已装载／这次动过的源读当前正文（索引不滞后于本地写）。目标块是否已存在仍由
   * 同一份 journal 目录回答——被引用的已存在天只按普通天出现一次。
   */
  journalFeedEntries(): readonly JournalFeedEntry[] {
    const refs: { date: string }[] = []
    if (this.catalogDateRefs) {
      for (const r of this.catalogDateRefs) {
        if (this.index.all.has(r.from_id) || this.dirtyDateRefSources.has(r.from_id)) continue
        refs.push({ date: r.date })
      }
    }
    for (const r of journalDateRefsOf(this.blocks)) refs.push({ date: r.date })
    return journalFeedEntriesOf(this.journalRecordsOf(), refs)
  }

  /**
   * **撤销的读面**：按 id 找块，**看得见被软删的块**（`Index.all`）。
   *
   * 为什么不复用 `find`：`index.blocks` 是可见集，软删的块在退场时就摘掉了；
   * 撤销一次删除要按 id 找回它（否则会被当成「不存在」而走 genesis，落点又没记）。
   * 返回的对象绑定**这一次**取到的索引：只用于紧接着的一批 op（同一棵树上同步跑）。
   */
  undoLookup(): ForestLookup {
    const idx = this.index
    return {
      get: (id) => idx.all.get(id),
      parentOf: (id) => idx.parentOfAll.get(id) ?? null,
    }
  }

  /**
   * **整片森林被换掉**之后丢掉索引（下次访问整库重建）。
   *
   * 与 `apply` 的区别：`apply` 有一批 op 可依，所以只做增量修补；
   * 这里对象全换了，没有 op 可依 ⇒ 只能整库重建。
   * 今天只有 `reset`（换库）会走到这里 —— 撤销改走 `diff` + `applyOps` 之后，
   * 对象身份不变，不再需要整库重建。
   */
  discardIndex(): void {
    this.idx = null
  }

  /**
   * **草稿分叉**（需同意档的提案沙箱）：深拷森林，并带上读面赖以一致的工作集成员、
   * 别名已知事实与 catalog 摘要；不复制订阅者、撤销栈与装载回调。已建索引按块浅分叉，
   * 草稿首次读不再整库重建。
   *
   * 为什么不能只拷 `blocks` 数组／只建空 `BlockStore`：工作集模式下别名归属与
   * 「未装载」判据都读这些私有格——漏拷会让草稿把库里已有的名字判成可用。
   */
  fork(): BlockStore {
    const byId = new Map<string, Block>()
    const blocks = this.blocks.map((b) => cloneBlock(b, byId))
    const copy = new BlockStore(blocks)
    if (this.idx !== null) copy.idx = cloneIndex(this.idx, byId)
    copy.workset = {
      loaded: this.workset.loaded === null ? null : new Set(this.workset.loaded),
      pinned: new Set(this.workset.pinned),
      order: new Map(this.workset.order),
      tick: this.workset.tick,
      childrenKnown: new Set(this.workset.childrenKnown),
    }
    copy.worksetProbe.merges = this.worksetProbe.merges
    copy.worksetProbe.evictions = this.worksetProbe.evictions
    copy.worksetProbe.loaded = this.worksetProbe.loaded
    copy.worksetProbe.pinned = this.worksetProbe.pinned
    copy.catalogJournals = this.catalogJournals === null
      ? null
      : new Map([...this.catalogJournals].map(([id, rec]) => [id, { ...rec }]))
    copy.catalogDateRefs = this.catalogDateRefs === null ? null : this.catalogDateRefs.map(rec => ({ ...rec }))
    copy.dirtyDateRefSources = new Set(this.dirtyDateRefSources)
    copy.aliasFacts = new Map(this.aliasFacts)
    copy.aliasResolver = this.aliasResolver
    copy.refsSettledIds = new Set(this.refsSettledIds)
    copy.derivedSettledIds = new Set(this.derivedSettledIds)
    copy.throughRefsSettledIds = new Set(this.throughRefsSettledIds)
    return copy
  }

  /**
   * 整体换库：换数组引用，清 undo，通知所有视图（source 不传）。
   *
   * ⚠️ 这是**今天唯一**还会「整片换掉森林」的路径 —— 而它天然跨库，不产 op 是对的
   *    （op 记的是「这个库里发生了什么」，换库不是这个库里的一次编辑）。
   *    撤销/重做曾走同一条路（`JSON.parse` + `splice`），现在改走 `diff`+`applyOps`。
   */
  reset(blocks: Block[]): void {
    this.replaced++
    this.revision++
    // 整片森林换掉 = 最强的一次结构变化（行集合的前提全变了）
    this.structureRevision++
    this.propsRevision++
    this.blocks = blocks
    /** 摘要属于上一份库：catalog 的 id 与这一份森林没有对应关系，留着会把旧天当全库答案 */
    this.catalogJournals = null
    this.catalogDateRefs = null
    this.dirtyDateRefSources.clear()
    /**
     * **换库回到整库模式**：`reset` 的输入是一份完整模型（种子／演示状态），
     * 它没有「未加载」这部分语义。工作集模式下的 pin/loaded 若留着，会把整库
     * 里不在旧工作集的块判成「未加载」——那正是两份模型会打架的地方。
     */
    this.workset = { loaded: null, pinned: new Set(), order: new Map(), tick: 0, childrenKnown: new Set() }
    this.worksetProbe.loaded = 0
    this.worksetProbe.pinned = 0
    /** 名字归属的答案只属于上一份库：换库必须连它一起清 */
    this.aliasFacts.clear()
    /** 引用穷尽登记只属于上一份工作集（整库模式恒真，这份留着无害但别带走） */
    this.refsSettledIds.clear()
    this.derivedSettledIds.clear()
    this.throughRefsSettledIds.clear()
    this.discardIndex()
    this.undoStack.clear()
    this.notify()
  }

  /**
   * **森林被整片换掉的次数**（只有 `reset` ＝ 换库会让它加一）。
   *
   * 为什么是**计数**而不是标志：标志需要在消费后清零（否则第二次换库检测不到），
   * 而那会引入一个「谁负责清零」的协议。计数天然是「比上一次的值」，不需要协议。
   *
   * 为什么不看「这批 op 是空的」：换落点（`setActiveId`）也是零 op，
   * 而它只需要写 `meta` 两格。把两者混成一件事，每次翻页都要整库重写一遍。
   */
  get swapCount(): number {
    return this.replaced
  }

  /** 记一笔撤销：捕获来自事务出口（`capture === null` ＝ 这次动作没写过）。 */
  record(
    capture: UndoCapture | null,
    sel: Sel | null,
    kind: UndoKind,
    at: number,
    opts: { standalone?: boolean } = {},
  ): boolean {
    return this.undoStack.record(capture, sel, kind, at, opts)
  }

  /** 把一笔写并进命名动作的撤销袋（跨异步动作）；见 `UndoStack.absorbAction`。 */
  absorbAction(action: string, capture: UndoCapture, sel: Sel | null): void {
    this.undoStack.absorbAction(action, capture, sel)
  }

  /** 动作边界：袋里的写收成一条撤销条目；见 `UndoStack.finishAction`。 */
  finishAction(action: string, kind?: UndoKind, at?: number): boolean {
    return this.undoStack.finishAction(action, kind, at)
  }

  /** 记一笔**设备步**（不碰块的配置改动，如日记宿主的挂载栏）：栈只存闭包，调用在 undo/redo。 */
  recordDevice(step: DeviceUndoStep): boolean {
    return this.undoStack.recordDevice(step)
  }

  /**
   * 撤销一步：**只对条目里那几块**生成 op（不再有整库快照与整库 diff）。
   *
   * 三条口径没变，只是作用域变了：
   *   · **状态仍是唯一真相**：`scopedOps` 回答「这几块该长成什么样」；op 是绝对值，
   *     不是「怎么退回去」的指令；
   *   · **未动块的对象身份不变**（`applyOps` 原地写格）⇒ 索引按 op 修补；
   *   · `at` 从目标侧派生 ⇒ 同一次撤销重放两次字节相同。
   *
   * @returns `{ ops, sel }`：`ops` 交给装配层落盘；`sel` 让发起者自己恢复选区。
   */
  undo(source: unknown, sel: Sel | null): { ops: Op[]; sel: Sel | null } | null {
    const pending = this.undoStack.peekUndo()
    if (!pending) return null
    const lookup = this.undoLookup()
    const ops = scopedOps(lookup, pending.before)
    if (!this.canReplayAliases(ops)) return null
    const entry = this.undoStack.undo(sel)
    if (!entry) return null
    applyOps(this.blocks, ops, lookup)
    this.apply(ops, source)
    // 设备步：块侧零 op，回滚的是装配层在记录时交给栈的那份配置
    entry.device?.undo()
    return { ops, sel: entry.sel }
  }

  /** 重做一步；同 `undo`，目标侧换成条目的 `after` */
  redo(source: unknown, _sel: Sel | null): { ops: Op[]; sel: Sel | null } | null {
    /** 撤销那一刻的选区由栈在 `undo()` 时记下；没有就退回改动前的选区 */
    const pending = this.undoStack.peekRedo()
    if (!pending) return null
    const lookup = this.undoLookup()
    const ops = scopedOps(lookup, pending.after)
    if (!this.canReplayAliases(ops)) return null
    const entry = this.undoStack.redo()
    if (!entry) return null
    const redoSel = entry.redoSel ?? entry.sel
    delete entry.redoSel
    applyOps(this.blocks, ops, lookup)
    this.apply(ops, source)
    entry.device?.redo()
    return { ops, sel: redoSel }
  }
}
