/**
 * **接库门面**的形状：一个读入口（`KbClient`）、一个写入口（`tx`），以及两边分家的
 * `Op`（承载持久化）与 `Change`（只做失效通知）。
 *
 * 为什么先立形状再接 SQLite：现在的写路径直接改内存、落盘是整份 JSON，
 * 一旦适配器按这个形状写死，「整库 payload ＋ 直接改内存」就会被固化成契约，
 * 后面换成 SQLite 只能重写调用方。先把**读写入口**与**变更形状**立起来，
 * 换实现就只是在 `KbClient` 背后换一个类。
 *
 * 三条口径（与模型层的三条判据同源）：
 *   · 读面**不实现业务派生**：属性行、gutter 行、查询、反链仍是 `core/` 的纯函数，
 *     `MemoryKb` 只是把「整片森林」这个到处传的隐式参数收进自己；
 *   · 写面**只产出 op**：`tx` 成功才给 `{ ops, changes }`，失败整批回滚、不落半批；
 *   · 结构**不许靠 diff 猜**：`patch` 只看正文与属性，子树变化一律要求显式
 *     `insert`／`move`／`remove`——diff 猜出来的结构 op 会漏掉「删了哪些后代」这类事实。
 *
 * ⚠️ 本文件只有类型与常量，零运行时依赖、零 DOM。
 */
import type { BackrefBlock, BackrefSource } from '../relations/backrefs.ts'
import type { FieldTable, GutterField, FieldRow } from '../props/props.ts'
import type { QueryHit, QuerySpec } from '../query/query.ts'
import type { RelationEdge } from '../relations/relations.ts'
import type { Block, BlockList } from '../model/model.ts'
import type { JournalFeedEntry } from '../identity/journal.ts'
import type { Anno, Run } from '../model/runs.ts'
import type { UndoCapture } from './scoped.ts'

/**
 * **按 id 读一片森林**（撤销/校验的读面）：只回答「这块在不在、父是谁」，不摊平。
 *
 * 为什么单独一个端口：⌘Z 的作用域收窄后，若还拿 `Block[]` 摊平一遍整库，
 * 省掉的只有序列化。索引里有一张含软删的「全部块」表，正好能 O(1) 回答这两问。
 *
 * ⚠️ `get` 必须**看得见被软删的块**（它们在树上的原位，恢复路径要找它们）。
 *    `store.index.blocks` 是可见集，不能直接充当它；`Index.all` 才是。
 */
export interface ForestLookup {
  /** 在树上（含软删）就返回块；不在树上返回 `undefined` */
  get(id: string): Block | undefined
  /** 这一块的树父；`null` ＝ 森林顶层。只对 `get` 得到的块调用 */
  parentOf(id: string): string | null
}

/* ------------------------------------------------------------ 存储槽位 */

/* ------------------------------------------------------------ 写面 */

/**
 * 一个块的**块级格补丁**。
 *
 * 结构用 `parent`＋`prev` 表达插入与移动（不另造一个 `insert` 事件：
 * 「它现在在哪」是同一件事的两种说法，两个事件就会有两种真相）。
 *
 * **同步 wire 另带 `ord`**：`prev` 是本地相对锚点，两台设备兄弟集不同就会落错位置；
 * `parent`＋`ord` 才是可合并的落点（收端按 `(ord,id)` 落位）。旧日志没有 `ord`，回放退回 `prev`。
 *
 * **新块的 genesis 用同一条 op 说全**：`{parent, prev, created, modified, content}`。
 * 属性与 annos 仍各走各的格（`prop`／`anno`）—— 把整袋属性塞进这里，
 * 会让「改一格」变成「写一整袋」，而那是同一个格两种地址的老路。
 */
export type BlockPatch = {
  /** 行内内容整组替换（文本/格式/原子改动都是这一条 op） */
  content?: Run[]
  /** 出生时刻：只在 genesis 里出现一次，此后不许改（可重放的前提） */
  created?: number
  /**
   * 最后一次改动时刻。**与 `content` 并进同一条 op**：一次编辑是一条账，
   * 多一个属性写账本就会翻倍（而「这一次改动」本来就只有一个时刻）。
   */
  modified?: number
  parent?: string | null
  /**
   * 兄弟顺序键（`Block.ord`，分数索引值）。与 `parent` 一起构成一个落点寄存器：
   * 收端按 `(ord,id)` 落位，不依赖本地相对锚点 `prev`。
   * 旧日志没有这一格 ⇒ 回放退回 `prev`。
   */
  ord?: string
  /**
   * **前兄弟的 id**（`null` ＝ 落在父的第一个位置；`parent: null` ＋ `prev: null` ＝ 森林最前）。
   *
   * 为什么不是整数 `index`：`index` 只对「那一刻的兄弟列表」有意义。
   * 同一个 `index=2` 在一个短了一截的列表上会落到另一个位置，而且**不报错**
   * （落点计算里有 `Math.max(0, Math.min(index, len))` 的夹取）。
   * 进了不可逆历史之后「当时那条 index 指的是哪」就再也补不回来。
   *
   * `prev` 只解决本地落点：两台设备兄弟集不同，同一个 `prev` 会落到不同位置。
   * 同步的可合并落点是同格的 `ord`；它不是第二套序，模型本来就读 `(ord,id)`。
   *
   * ⚠️ **前兄弟已被删／不在本次重放集合**时：落成「父的第一个位置」并在
   * `at` 相同的两条 op 之间按 `(prev, id)` 定序（确定性 tie-break）。
   * 这条兜底是**显式**的：宁可把块放到可预期的位置，也不要静默夹取。
   */
  prev?: string | null
}

/** 一块的存在：在场 / 软删（可恢复） / 清除（身份不复活） */
export type Existence = 'present' | 'deleted' | 'purged'

/**
 * 一条**持久化 op**。
 *
 * `at` 现在写 `Date.now()`，为将来的 HLC／设备标识留位；它**不参与排序**，
 * 消费者不得靠它重建顺序（顺序由 op 序列本身表达）。
 *
 * ## 四个种类，一格一个地址
 *
 * 每个 op 说「**某一个格现在是什么**」，不说「它变了多少」——这是全域性（重放幂等、
 * 撤销可表达、同步可收敛）的前提：只有绝对的格写入才能「应用两次等于一次」。
 *
 * | op | 寻址的格 |
 * |---|---|
 * | `block.upsert{content}` | 这一块的正文（整组 run 序列） |
 * | `block.upsert{created}` | 这一块的出生时刻（只写一次） |
 * | `block.upsert{modified}` | 这一块的改动时刻 |
 * | `block.upsert{parent, prev}` | 这一块的位置（**唯一的相对格**，见 `BlockPatch.prev`） |
 * | `block.exist{state}` | 这一块的存在（三态，见 `Existence`） |
 * | `prop.set` / `prop.delete` | `block:<id>.prop:<name>` 这一格 |
 * | `anno.set` / `anno.delete` | `block:<id>.annos:<aid>` 这一格 |
 *
 * ## 为什么存在是三态、且只有一个词
 *
 * 「软删」与「清除」在内存里是两件事：前者留在原位、可恢复；后者从树上消失、身份不复活。
 * 曾经它们都叫 `block.delete`，于是 `Tx.remove` 与 `diff`（撤销一次插入）发出同一条 op，
 * 而落盘侧只能按软删解释 —— **撤销一次插入再重开，块会从回收站里冒出来**。
 * 一个格只能有一种地址，存在这一格也一样。
 *
 * ## 为什么查询结果不进日志
 *
 * 它是「这一个表面实例的冻结结果」，派生值；重开重算。曾经它住在块上
 * （`_queryResult`）并以「不投影」的方式豁免日志 —— 而这正是问题的一半：
 * 一个**本该是投影**的东西被迫进了内容层，于是它要么说谎（外部改了数据）、
 * 要么让「刷新」变成一次可撤销的写。现在它根本不在模型里（见 `FrozenResult`）。
 *
 * ⚠️ **地址与露面走 `prop`，没有自己的 op 种类**（`_aliases`／`_lists` 各一条整袋值）。
 * 曾经有过 `alias`／`list` 两种「按项增量」的 op，它们与 `prop.set` **指向同一个格**：
 * 日志里同一个格出现两条地址，重放顺序不同结果不同、幂等性也破
 * （`prop.set([a,b])` 后再来一条 `alias.set(a, pos 0)` 会把它覆盖一遍）。
 * ⇒ 一个格只能有一种地址，否则「应用两次等于一次」不成立，而那是撤销与同步的共同前提。
 * 代价：改名从写 1 行变成清 N 行 + 写 N 行——改名是低频动作，别名表是 1–3 项。
 */
export type Op =
  | { e: 'block'; id: string; op: 'upsert'; value: BlockPatch; at: number }
  | { e: 'block'; id: string; op: 'exist'; state: Existence; at: number }
  | { e: 'prop'; block: string; name: string; op: 'set' | 'delete'; value?: unknown; at: number }
  | { e: 'anno'; block: string; id: string; op: 'set' | 'delete'; value?: Anno; at: number }

/** 被写的两类对象：块森林 ＋ 块上的可引用区间 */
export type ChangeKind = 'blocks' | 'annos'

/**
 * 一条**失效通知**：只说「这类对象里的这一条动过」，不带 payload。
 *
 * 索引与视图订阅不该被迫接收大对象（一次打字就会把整块正文推给每个订阅者）；
 * 需要字节的是 `StoragePort`，它只吃 `Op[]`。
 *
 * `id` 两种取值：具体 id（精确到块／区间），或者 `'*'`（整类都可能动过）。
 * `'*'` 现在**只剩一个来源**：零 op 的提交（例如只换了落点）——
 * 那不是「不知道变了什么」，而是「这一批确实什么都没改」。
 * 有 op 的时候永远给具体 id（`changesOf` 从 op 推导）。
 */
export interface Change {
  kind: ChangeKind
  /** 对象 id（块／区间），或 `'*'` ＝ 整类对象都动过 */
  id: string
}

/**
 * 事务来源：用户动作（缺省）或机器/外部数据写入——只决定自动化反应是否响应（`machine` 静默）。
 * 撤销归属不从这里派生：它由装配层写入口的策略决定（见 `UndoStack.absorbAction`）。
 */
export type TxOrigin = 'user' | 'machine'

/** `tx` 的调用选项：谁发起的（写路径的诊断标签；不改变哪一格可写） */
export interface TxOpts {
  source?: unknown
  /**
   * 自动化来源轴：`machine` 只落数据、不触发自动化；缺省 `user`。
   * `source` 回答通知给谁，`origin` 回答自动化要不要响应。
   */
  origin?: TxOrigin
}

/** 一次事务的产出。失败时**什么都不返回**（没有「半批」这种形状） */
export interface TxResult {
  ops: Op[]
  changes: Change[]
}

/**
 * 事务句柄：**唯一**的模型写入口。
 *
 * 每个方法都只声明「发生了什么」，不回答「怎么落」——回落由 `KbClient` 的实现决定
 * （先是内存 ``＋ op 累积，之后是 SQLite）。这也让「失败整批回滚」只有一个落点。
 */
export interface Tx {
  /** 单块 patch（迁移期覆盖现有的 `write(id, mutate)`）：只允许动正文与属性 */
  patch(id: string, fn: (b: Block) => void): void

  /** 字段定义改名：正文就是名字，这是唯一允许绕过 `canWriteText` 的整行命名路径 */
  renameDef(id: string, label: string): void

  /** 插入一棵子树（`block` 自带 children）；`index` 超出范围按末尾处理 */
  insert(block: Block, parentId: string | null, index: number): void
  /** 移动整棵子树（**自己不能移进自己的子树**） */
  move(id: string, parentId: string | null, index: number): void
  /**
   * 删除整棵子树：**原位软删** —— 块带着子树留在树上的原位，打上删除标记；
   * 之后的遍历（读门面的每一条读）都看不见它。
   *
   * op 是**一条** `block.exist{state:'deleted'}`：子树的不可见是继承来的，后代不各报一条
   * （落库时这也是一行的事：`deleted_at` 写在根行上；恢复才需要把整棵子树接回来，
   * 而它的行一直都在）。
   */
  remove(id: string): void
  /**
   * 恢复一个被删的块：摘掉它身上的删除标记，块**回到原位**（它从未离开过树）。
   *
   * op 是**一条** `block.exist{state:'present'}` —— 与 `remove` 同一个格、同一个词。
   * 恢复的是操作根：整棵子树随它一起重新可见。
   */
  restore(id: string): void
  /**
   * 从回收站恢复一块并**在同一笔事务里**移到新落点（`parentId`/`index` 口径同 `move`）。
   *
   * 为什么不用 `restore` + `move` 两步：删除态块在出口更新索引前按可见树读不到
   * 自己的父（`require` 只认可见块），独立 `move` 会摘错列表；同笔还让「恢复 +
   * 移动」共享一份撤销捕获（一次撤销回到回收站原位）。
   */
  restoreAt(id: string, parentId: string | null, index: number): void

  /**
   * 写一个属性槽。**一格一个地址**：`block:<id>.prop:<name>` 这一格现在的值。
   *
   * （曾有一个 `pos` 参数，只有 `alias`／`list` 那两种「按项增量」的 op 会用到它；
   * 那两种 op 已删——同一个格不许有两种地址。属性行的显示顺序不是模型语义，
   * 不靠 op 传。）
   */
  setProp(id: string, name: string, value: unknown): void
  clearProp(id: string, name: string): void

  setAliases(id: string, aliases: readonly string[]): void
  setLists(id: string, lists: readonly BlockList[]): void
  setTags(id: string, tagIds: readonly string[]): void

  /**
   * 整块可引用区间替换（只换这一块的，别的块原样）。
   *
   * annos 是**按需物化**的：没有「被引用的区间」就没有 anno，这一格保持空。
   * 空数组 ⇒ 摘掉这一块的全部 annos（属性袋不留空壳的同一条纪律）。
   */
  setAnnos(id: string, annos: readonly Anno[]): void
}

/* ------------------------------------------------------------ 读面 */

/** 一条「有名块」：页／标签列表这种小集合才用；大库时改走 `query` */
export interface PathEntry {
  name: string
  block: Block
}

/**
 * 渲染侧唯一读入口。
 *
 * 判据：**方法只按 id 或子树取，不泄漏「整库在内存」**。
 * 阶段 1 的实现可以整库缓存，但调用方写不出来「遍历全库」——
 * 否则懒加载（P5）那天要改遍每个调用方。
 */
/**
 * **一个名字此刻的归属**（三态）。
 *
 * 为什么不是 `string | undefined`：部分装载下，「库里没有这个名字」与「还没去库里问」
 * 必须分开——前者的正确处理是**新建**，后者是**先问再建**。把两者混成一个值，
 * 就会在「名字属于一个未装载的块」时造出第二个同名身份。
 */
export type AliasState =
  /** 有人认领。`loaded` 说明这块此刻在不在内存里——不在就得先装载再复用 */
  | { kind: 'owned'; id: string; loaded: boolean }
  /** 问过了：库里没有这个名字 */
  | { kind: 'absent' }
  /** 内存里没有、也还没问过库 */
  | { kind: 'unchecked' }

export interface KbClient {
  get(id: string): Block | undefined
  /**
   * **按 id 读，含软删**（回收站里的块也要拿得到）。
   *
   * 与 `get` 分开而不是改 `get` 的语义：绝大多数读路径要的是「此刻可见的树」，
   * 让它们都去判「这块删没删」是给每个调用方加一条它不需要的判断。需要含软删的
   * 只有几处——恢复、永久清除、以及**冲突**（一边删一边改时块在回收站里，
   * 它的 `_conflicts` 正是用户要解决的东西）。
   */
  getIncludingDeleted(id: string): Block | undefined
  /**
   * **这块当前在不在内存里**（与「在不在库里」是两件事）。
   *
   * 部分装载下 `get` 返回 `undefined` 只说明「没装」，不说明「不存在」；
   * 需要区分这两件事的读路径（打开引用、创建同名块、诊断）必须问这一格。
   */
  isLoaded(id: string): boolean
  /** 这一份读门面是不是只装了库的一个工作集（浏览器全量实现恒 false） */
  readonly partial: boolean
  children(id: string): readonly Block[]
  roots(): readonly Block[]
  parentOf(id: string): Block | undefined
  /** 从根到它（含自身）——面包屑；找不到是空数组 */
  pathOf(id: string): readonly Block[]

  /** 按地址找块（先序第一个命中，比较口径只在 `core/alias.ts` 里有一份） */
  resolveAlias(name: string): Block | undefined
  /**
   * **这个名字现在归谁**（只回答 id）。索引里有的当场答；问过库的也答；
   * **没问过的返回 `undefined`**——要与「库里没有」区分就用 `aliasState`。
   */
  aliasTargetId(name: string): string | undefined
  /** **三态归属**：`owned`／`absent`（问过了，库里没有）／`unchecked`（还没问） */
  aliasState(name: string): AliasState
  /**
   * **去库里核定这批名字**（创建路径在开事务之前调一次）。
   *
   * 事务是同步的、库是异步的：把 await 放在**入口**、判据留在核心，同步路径
   * 就永远只会见到两种答案（`owned`／`absent`），见到 `unchecked` 就拒建。
   */
  prepareAlias(names: readonly string[]): Promise<void>
  /**
   * **按 id 把块装进工作集**（子树＋祖先链），装完回调。
   * 「这个名字归一个未装载的块」时，先装它再重放动作——与 `prepareAlias` 同级的一半：
   * 前者核定归属，后者把块装进来；整库模式恒同步回调（块本来就在内存里）。
   */
  ensureLoaded(ids: readonly string[], then: () => void): void
  /**
   * **单块轻装**：只把块自己的行装进来（不读子树）。补露面／改指向这类「只需要块本身」
   * 的动作走这里；要打开、要子树的走 `ensureLoaded`。
   */
  ensureBlockLoaded(ids: readonly string[], then: () => void): void
  allPaths(): readonly PathEntry[]

  fieldsOf(id: string): readonly FieldRow[]
  /**
   * **派生读面**：这一格的现算值（公式／汇总读时算、不落盘）。
   *
   * 记录层排序/显示读派生属性靠它——缺了它，读面就掉回属性袋，
   * 同一块在「显示」与「排序」上会读出两个答案（有数、却排不动）。
   * 可选：测试替身不实现时记录层退回属性袋（既有口径），不新造第二份答案。
   */
  readFieldOf?(block: Block, key: string): unknown
  /**
   * **带派生求值器的字段表**（与 `readFieldOf` 同一份缓存）：候选枚举要按表判
   * 「这一栏有没有值」时用它——裸 `fieldTableOf` 没有汇总求值器，
   * 汇总字段会恒读成不可用、在候选里静默消失。返回的是缓存表，调用方只读不改。
   */
  fieldTableOf?(): FieldTable
  gutterFieldsOf(ids: readonly string[]): Map<string, GutterField[]>
  tagsOf(id: string): readonly Block[]

  /** 库里全部属性定义（面板的「添加已有属性」用；顺序就是先序） */
  propDefs(): readonly Block[]
  /** 这个页/标签**声明**的字段（不是值）——声明解析不到的定义跳过 */
  declaredFieldsOf(id: string): readonly Block[]

  /** 库里的页（带 `page` 露面的块，先序；journal 不是页）；页清单是小集合，大库时改走 `query` */
  pages(): readonly Block[]
  /** 库里的标签块（先序）；标签清单是小集合，大库时改走 `query` */
  tags(): readonly Block[]
  /** 库里的自动化块（`_automation` 在场，先序）；投影与「自动化」库视图枚举它 */
  automations(): readonly Block[]
  /**
   * 回收站（**派生**）：库里所有带删除标记的块（被删子树的操作根，先序）。
   * 没有第二个存放处——这个清单每次从森林现算，恢复经 `Tx.restore` 回原位。
   */
  trash(): readonly Block[]
  /**
   * **永久清除回收站条目**（操作根集合；整棵子树级联，不可恢复、不进撤销栈）。
   *
   * 为什么不在 `Tx` 里：purge 没有「改前状态」可比对——它的 op 形状是固定的
   * （每块一条 `exist{purged}`），不是 diff 出来的；进 `Tx` 会要求撤销捕获的三态表
   * 为一条永不撤销的写入留位置。它与撤销/重做同形：建 op → 原地应用 → 宣布，
   * op 交给调用方落盘。
   *
   * @returns 实际发出的 op（含子树级联的每一条）；调用方为空批时可跳过后续。
   */
  purgeTrash(ids: readonly string[]): readonly Op[]
  /** 这个名字现在归哪个**标签块**（找不到 ≠ 没有同名块——同名地址可能被普通块占着） */
  findTag(name: string): Block | undefined
  /** 某天的 journal 块（一天一个；没有这一天 ⇒ `undefined`） */
  journalDay(date: string): Block | undefined
  /**
   * 库里**存在哪几天**（`YYYY-MM-DD`，升序）。
   *
   * 为什么要有它：日历卡要在一格里标出「这天写过／没写过」，
   * 而 `journalDay(date)` 是**单点**读——照日历那样一天问一次，
   * 一个 6 周视图就是 42 次整片森林遍历（每次 `journalDays` 都重建一张表）。
   *
   * ⚠️ 口径与 `journalDay` 同源：走索引里的 `journals` 表（日期 → id），
   *    不另开一条「从森林里数日期」的实现——两份答案迟早会分叉。
   */
  journalDates(): readonly string[]

  /**
   * **真正写过东西的日记天**（日历圆点的口径）：存在但空的天不算。
   * 工作集下只有已装载的天能确定空；未装载的天按存在算（不能为日历全库装机）。
   */
  journalWrittenDates(): readonly string[]

  /**
   * 日记流候选：**写过的天 ∪ 被引用但还没有块的天**（日期升序）。
   * 后者 `pending:true`，只画空天段、不写库；日历圆点仍走 `journalWrittenDates`。
   */
  journalFeedEntries(): readonly JournalFeedEntry[]

  /**
   * **这一天在库里的记录**（含软删）：创建路径的防重判据。
   * 日记块的 id 由日期确定性派生 ⇒ 「未加载就新建」会得到同 id 的第二块。
   * `undefined` ＝ 这一天真的没有块；`deleted` 非空 ＝ 存在但被软删（打开要复活同一块）。
   */
  journalRecord(date: string): { id: string; deleted: number | null } | undefined

  /**
   * 这一块的 **children 读全了没有**。整库模式恒真；工作集模式下，按 id 预取进来的
   * 裸块（身份块／引用目标／候选闭包）为假 ⇒ 打开它之前要先补一次子树读，
   * 不能把「还没装」当成「真的没有子块」（正文只有根行就是这么来的）。
   */
  childrenKnown(id: string): boolean

  /**
   * 打开这一块之前**要不要先补一次子树读**：工作集模式下「没装」或「只装了裸块」。
   * 四条打开入口（块打开／开页／聚焦／新 tab）共用的唯一判据——散成四份迟早漂。
   */
  needsDoc(id: string): boolean

  /** 这一块当前的可引用区间（通常为空——anno 只在被引用时存在） */
  annosOf(id: string): readonly Anno[]

  /**
   * 求值一次。`today` 是相对日期值位（`{rel:{days}}`）的基准日——由调用方注入，
   * 不在这层读时钟（求值要保持「同样输入同样输出」）。
   */
  query(
    spec: QuerySpec,
    opts?: {
      selfId?: string
      /** `$self` 的显式宿主：视图可为一个尚未落库的虚拟块（如未物化的日记空天）提供宿主 */
      host?: Block
      excludeIds?: readonly string[]
      today?: string
    },
  ): QueryHit[]
  /**
   * **按候选 id 增量求值**：判定与 `query()` 同一份上下文，只判给定的 id；
   * `undefined` ＝ 这份条件需要完整候选流（整树/子树事实尚未装齐，或 `refCount` 排序），
   * 调用方走完整流后一次求值。供分页装载按页增量求值，不把已装工作集反复全量重判。
   */
  queryIds(
    spec: QuerySpec,
    ids: Iterable<string>,
    opts?: {
      selfId?: string
      host?: Block
      excludeIds?: readonly string[]
      today?: string
    },
  ): QueryHit[] | undefined
  /**
   * **批量判定**（唯一批量入口）：给定一批 id，返回命中的 `QueryHit[]`。
   * 与 `query()` 同一语义；`queryIds` 不能增量判定的形状在**当前已装载森林**上建一次
   * matcher 后批判，不再返回 `undefined`（调用方负责让候选事实已装载）。
   */
  matchIds(
    spec: QuerySpec,
    ids: Iterable<string>,
    opts?: {
      selfId?: string
      host?: Block
      excludeIds?: readonly string[]
      today?: string
    },
  ): QueryHit[]
  /**
   * **按页求值**（文档序）：只产出本页命中与下一页游标；内存后端不先算全量结果。
   * 可选：测试替身未实现时调用方退回 `query()`；真实 `MemoryKb` 走索引候选分页。
   */
  queryPage?(
    spec: QuerySpec,
    opts: {
      selfId?: string
      host?: Block
      excludeIds?: readonly string[]
      today?: string
    },
    after: string | null,
    limit: number,
  ): { hits: QueryHit[]; next: string | null }

  /**
   * **单块判定**：一个（可能还不在树里的）块若此刻在库里，会不会命中这份条件。
   * 环境与 `query` 同一份；消费者是看板列「新建」的可用性——按钮出现即兑现。
   */
  matchesSpec(
    spec: QuerySpec,
    block: Block,
    opts?: {
      selfId?: string
      host?: Block
      excludeIds?: readonly string[]
      today?: string
      blockLocalTags?: boolean
    },
  ): boolean
  backlinksOf(id: string): readonly BackrefSource[]
  /** 引用发生处的**块**（不是按页聚合）——反链 view block 的行；同一块多处引用各算一条 */
  backrefBlocksOf(id: string): readonly BackrefBlock[]
  /** 引用来源是否已经装齐（工作集模式用来区分「真的没有反链」与「还没查完」） */
  refsSettled?(id: string): boolean
  /** 指向这一块的全部关系边（引用／属性／嵌入／标签／提及…）；UI 按 kind 过滤 */
  relationsTo(id: string): readonly RelationEdge[]
  /** 这一块发出的全部关系边（出向；关系面板的方向切换用） */
  relationsFrom(id: string): readonly RelationEdge[]

  /**
   * 写入口：成功返回 `{ ops, changes, undo }`；抛错 ⇒ 整批回滚并重抛（不返回半批）。
   *
   * `opts.source` 是**发起这次写入的视图**，原样转给 `store.touch`（订阅者靠它跳过自己）。
   * 让调用方在事务里声明「我是谁」，比让每个调用点自己再 `touch` 一次安全：
   * 两次 `touch` 会让别的视图白渲染一遍，漏掉一次就让它们停在旧数据上。
   *
   * `undo` 是**这次事务动过的块**的前态／后态（已深拷）：撤销栈只存它，
   * 不再存整片森林。它不影响落盘（`ops` 仍是唯一写入面），只回答「怎么退回去」。
   */
  tx<R>(fn: (tx: Tx) => R, opts?: TxOpts): { ops: Op[]; changes: Change[]; result: R; undo: UndoCapture }
}
