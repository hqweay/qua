/**
 * **同步引擎**：把「格 / 包 / 合并」接到一个哑存储上（纯编排，零 I/O）。
 *
 * ## 一句话
 *
 * `push()` 把本地脏格打成包、封好、放上去；`pull()` 把别人的包拿下来、解开、合并、
 * 翻成 op 应用。两个方法都不认识 S3、不认识 libsodium、不认识 SQLite——
 * 它们只认识三个端口（存储、封印、簿记）与一个「本地库」接口。
 *
 * ## 为什么引擎在 core 而加密在 host
 *
 * 「发什么、按什么顺序、什么时候记游标」是**协议**，属于 core；
 * 「怎么加密、怎么发 HTTP」是**宿主能力**，属于主进程。
 * 把协议放 core 的好处是：它可以用假存储与真加密单测，也可以用真存储与假加密单测，
 * 还可以两条都用真的端到端跑——三档成本，同一份代码。
 *
 * ## 一条硬纪律：收到远端包 ⇒ 先 flush 本地包
 *
 * 包里所有格共享同一个 `cur`（因果上下文）。若本地包跨越了一次「收到远端」，
 * 它前半段的格与后半段的格就不再有共同的因果上下文，`cur` 会变成错的近似。
 * ⇒ `pull()` 在应用任何远端格**之前**要求本地已 flush；`pull()` 自己不做 flush
 * （那是调用方的调度决定），但它会把「有未 flush 的改动」这个事实暴露出来。
 *
 * ## 幂等与顺序
 *
 * - 同一个 `(dev, seq)` 重传：包里内容相同、名字相同 ⇒ 存储上覆盖或跳过都等价。
 * - 包的到达顺序无关：`mergeCells` 只依赖候选集合（`merge.ts` 已证）。
 */
import type { Block } from '../model/model.ts'
import { uuidv7Hex } from '../model/ids.ts'
import type { Op } from '../kb/types.ts'
import type { CellValue, CellVersion, Hlc } from './cells.ts'
import { cellValueHash, parseElemKey } from './cells.ts'
import { mapBounded, mapBoundedStrict } from './bounded.ts'
import type { HlcState } from './hlc.ts'
import { blockIdOf, cellsOfBlock, mergeCtx, packId, PACK_FORMAT, type BlockPlace, type Pack, type PlaceValue } from './pack.ts'
import { mergeCells, type PackCtx } from './merge.ts'
import {
  STATE_SNAPSHOT_FALLBACK_VERSION,
  STATE_SNAPSHOT_ROOT,
  applyStateCells,
  cellsOfLibraryState,
  isStateCellKey,
  isStateElementKey,
  parseStateCellKey,
} from './state-cells.ts'
import { mergeStateConflicts, stateConflictOf, type StateConflict } from './state-conflicts.ts'
import type { LibraryState } from '../storage/state-subject.ts'
import { conflictCellKey, conflictCellOf, entryFrom, entriesOf, isConflictKey } from './conflicts.ts'
import { sameValue } from '../infra/same-value.ts'
import { sha256Hex } from '../infra/assets.ts'
import { conflictKind } from './resolve.ts'
import { cellsToOps, type LocalBlock } from './translate.ts'
import { expiredSnapshots, mergeCoverage, settleWithSnapshot, snapshotAged, unreachableSegments, type SnapshotAge, type StoredSegment } from './snapshot.ts'
import {
  encodeCell,
  initialSnapshotCheckpoint,
  manifestName,
  parseInitialSnapshotCheckpoint,
  SEGMENT_OVERHEAD,
  SEGMENT_TARGET_BLOCKS,
  parseManifest,
  parseManifestName,
  parseSegment,
  serializeEncodedSegment,
  serializeManifest,
  SNAPSHOT_FORMAT,
  type InitialSnapshotCheckpoint,
  type SnapshotManifest,
  type SnapshotRootRef,
  type SnapshotSegment,
  type SnapshotSegmentRef,
} from './snapshot-v2.ts'

/* ------------------------------------------------------------ 端口 */

/** `list` 的限度：只列名字**严格大于**这个的对象（S3 的 `start-after`） */
export interface ListOptions {
  /**
   * 游标列举：不列 ≤ 它的名字。
   *
   * 为什么它是协议的一部分而不是优化：包名零填充，字典序即序号序；
   * 「已应用到 `seq`」之下没有新东西——从那里开始列，成本只与**新增**同阶，
   * 而不是与整个日志区同阶（1M 目标的「普通一轮 = 2 个 LIST」）。
   */
  startAfter?: string
}

/** **哑存储**：五个动作，不认识内容。S3 / 内存 / 文件系统都长这样。 */
export interface RemoteStore {
  put(name: string, bytes: Uint8Array): Promise<void>
  get(name: string): Promise<Uint8Array | undefined>
  /** 按前缀列名字（字典序；S3 的 `ListObjectsV2` 同形） */
  list(prefix: string, opts?: ListOptions): Promise<string[]>
  /**
   * **按前缀列名字与写入时刻**（`LastModified`）。
   *
   * 只有分片 GC 用：判据是「不被任何 manifest 引用 **且** 已存在超过宽限期」，
   * 后者需要对象年龄。为什么不复用 `list` 再逐个 `get`：那会把 10 万个分片全下载
   * 一遍（1GB）；ListObjectsV2 一次就给 `LastModified`，是唯一的免费来源。
   *
   * 缺省（旧宿主／测试夹具）⇒ 实现方应退回 `list` 并把时间当成「很老」还是「很新」，
   * 取决于安全方向：GC 宁可少删。见 `collect` 的兜底。
   */
  listWithTime?(prefix: string): Promise<{ name: string; at: number }[]>
  /**
   * **只列直接子段**（`<prefix><seg>/`）：S3 的 `delimiter='/'` ＋ `CommonPrefixes`。
   *
   * 用途只有一个、但很关键：**枚举设备**。`logs/` 下每个设备一个目录，
   * 不知道设备名就没法用 `start-after` 按游标取每个设备的包——只能把整个
   * 日志区列一遍再筛（O(收到的包数)）。
   */
  listPrefixes(prefix: string): Promise<string[]>
  /**
   * 删一个对象（GC 用）。
   *
   * 为什么它属于「哑存储」的必备面：日志截断是**客户端**的活（E2EE 下服务器
   * 算不出可达性），所以客户端必须能删。S3 的 `DeleteObject` 同形。
   * 删一个不存在的对象必须**成功**（幂等）——GC 会重删，那不是错误。
   */
  delete(name: string): Promise<void>
  /**
   * **批量删**：实现按服务端能力分批（S3 的 `DeleteObjects`，单请求 ≤1000）。
   *
   * 截断在 1M 库上要删几千个包；逐对象一次请求会把 ~120 次往返变成几千次。
   * 幂等口径与 `delete` 相同：不存在的名字必须成功。
   */
  deleteMany(names: readonly string[]): Promise<void>
}

/**
 * **封印**：加解密。
 *
 * ⚠️ **异步**：密钥住主进程（可达面最小），引擎住渲染层（模型在那边），
 * 所以每一次加解密都是一次跨进程往返。做成异步是这个事实的直接表达，
 * 不是「为了统一而统一」——同步签名会让跨进程实现只能靠阻塞等待。
 *
 * 成本口径：一次 push／一个远端包各一次调用，**与格数无关**（包是批量单位）。
 */
export interface Sealer {
  sealContent(kind: 'blob', epoch: number, plain: Uint8Array): Promise<{ name: string; bytes: Uint8Array }>
  openContent(kind: 'blob', epoch: number, bytes: Uint8Array, expectName?: string): Promise<Uint8Array | null>
  sealUnique(kind: 'pack' | 'snapshot', epoch: number, dev: string, seq: number, plain: Uint8Array): Promise<{ name: string; bytes: Uint8Array }>
  openUnique(kind: 'pack' | 'snapshot', epoch: number, bytes: Uint8Array, dev: string, seq: number): Promise<Uint8Array | null>
}

/**
 * **簿记**：因果上下文、游标、**每格的最后应用版本**。
 *
 * 为什么它单独一个端口而不是塞进 `RemoteStore`：存储是**别人的**，簿记是**我的**。
 * 前者可以换成任何 S3 兼容实现，后者必须跟库走（落 SQLite）。
 *
 * ## 为什么必须记「每格的最后应用版本」
 *
 * 合并要在「本地此刻的值」与「远端包里的值」之间判胜负。判胜负需要**两边都有版本**，
 * 而本地值住在模型里（`props._tags` 这种），模型不存 HLC。
 * ⇒ 版本只能由同步层自己记：每次应用一个格，记下它的版本。
 *
 * 不记的后果是**本地格没有版本**，于是合并只能把本地格当成「与远端同版本」，
 * 结果要么本地永远赢（远端改动进不来），要么按顺序随机——两种都是错的。
 */
export interface SyncBookkeeping {
  /**
   * **读「小半份」**：水位、HLC、自上次快照以来的包字节。
   *
   * 格版本、值哈希、包游标都不在这里：它们按「本轮碰到的格 / 包」读
   * （`versionsOf`／`hashesOfBlocks`／`ctxsOf`）。整表读在 1M 块时是 600 万行，
   * 包游标也会随收到的包数线性长大——读面的成本必须与体量脱钩。
   */
  load(): Promise<BookkeepingSnapshot>
  /**
   * **一批 carrier 的包游标向量**（`(dev, seq)` → 那个包的 `cur`）。
   *
   * 合并只对「候选格的 carrier」问因果（`merge.ts` 的 `carrierOf`）。按包取，
   * 而不是整表读：一次 pull 的 carrier 集合就是这一包碰到的格的版本来源，
   * 与历史包数无关。
   *
   * 找不到（没收到过 / 已剪枝）⇒ 不在结果里；合并按「没看到」处理（保守：多报冲突）。
   */
  ctxsOf(pairs: readonly { dev: string; seq: number }[]): Promise<Map<string, PackCtx>>
  /** **一批格的本地版本**（pull 合并前按包取；从没应用过 ⇒ 不在结果里） */
  versionsOf(keys: readonly string[]): Promise<Map<string, CellVersion>>
  /**
   * **一批块的值哈希**（push 的删除判据，按块前缀范围取）。
   *
   * 删除不需要写路径记录格地址：某格记过哈希、这一轮本块的格集合里却没有它 ⇒ 删了。
   */
  hashesOfBlocks(ids: readonly string[]): Promise<Map<string, string>>
  baselineOf?(ids: readonly string[], token: string): Promise<BaselineRow[]>
  /** **库编排格（`l:` 前缀）的值哈希**（push 的跳过与删除判据）；缺省 ⇒ 空表 */
  stateHashes?(): Promise<Map<string, string>>
  /**
   * **一轮同步末写回一次**（只写变了的那些）。
   *
   * 为什么不是每记一格写一次：同上，O(格数) 次往返。而且同步是批量的——
   * 中途崩了重来一轮即可（写回是幂等的）。
   */
  flush(delta: BookkeepingDelta): Promise<void>
  /**
   * **拍照那一刻的快照增量状态**（现读，不用 `load` 的缓存）。
   *
   * `roots` 是自上次成功快照以来变过的顶层 root；`all` 表示必须全量
   * （整份替换／远端世代切换）。缺省（测试夹具）⇒ 引擎按「全量」处理，
   * 保证不会拿旧分片拼出一份不完整的快照。
   */
  snapshotState?(): Promise<{ roots: readonly string[]; all: boolean }>
}

/** 簿记的只读快照（纯内存；开库读一次，一轮内不再跨进程） */
export interface BookkeepingSnapshot {
  /** 我已应用到哪个水位（每设备最大 seq） */
  cursors(): PackCtx
  /** 本设备已写出的最大包序号；引擎每轮新建时从它接上 */
  ownSeq(): number
  /** 本设备的 HLC 水位；重启后从它接上，慢时钟设备才不会永远判输 */
  hlc(): HlcState
  /** 自上次快照以来推出去的明文包字节（跨引擎实例；快照触发判据的输入） */
  logBytes(): number
  /** **全量 purge 墓碑**（本地已知的永久删除 id）：合并过滤 + 快照全量 */
  purged(): ReadonlySet<string>
  /** **还没随包发出去的墓碑**（push 每轮带走） */
  pendingPurged(): readonly string[]
  /** **已知含墓碑的包坐标**（截断的保留集；快照清单也带这一列） */
  purgePacks(): readonly { dev: string; seq: number }[]
}

/**
 * **一轮同步要写回的增量**（与快照的形状对称：只有新增/变化）。
 *
 * ## 它其实是两样东西，不该混在一个类型里
 *
 * 十四个字段分两类，主语不同：
 *
 * - **事实**（`packs`／`versions`／`valueHashes`／`hlc`／`ownSeq`／`logBytes`／
 *   `cursors`／`purged`／`purgePacks`／`fullAfter`）：**我记住了什么**。
 *   它们是持久状态，下一轮要从这里接着走。
 * - **命令**（`dirtyAck`／`finishFull`／`snapshotDone`／`purgeAck`）：**这一轮要做什么**。
 *   它们执行完就没有意义，不是状态——写进同一个对象会让读者以为它们要「保住」。
 *
 * 分成 `BookkeepingWrites`（事实）与 `BookkeepingCommands`（命令）后，签名自己会回答
 * 「这个字段该不该在下一轮被读到」。
 *
 * ## 为什么没有一个是可派生的
 *
 * 逐个量过（判据：能从已有持久状态重算、成本同阶、且不被截断/剪枝/GC 改变）：
 *
 * | 字段 | 为什么不能派生 |
 * |---|---|
 * | `cursors` | 看似 = `max(packs.seq)`，但 bootstrap 时 manifest 的 `cur` 覆盖的包**一行都还没到**——它是「我没收到但知道已被覆盖」，pack 行表达不了 |
 * | `ownSeq` | 截断会删掉本设备的旧包 ⇒ `max(远端包名)` 会**回退** |
 * | `valueHashes` | 可由格值重算，但那样每轮 push 要重算全库哈希——成本从 O(脏格) 变 O(库) |
 * | `hlc` | 墙钟可回退，单调性不能从结果重建 |
 * | `purged`／`purgePacks` | 只增集合，删了无法重建；且它们是截断的保留集 |
 * | `logBytes`／`fullAfter` | 一个是跨轮计数、一个是断点，都只能存 |
 */
export interface BookkeepingWrites {
  /** 这一轮收到的包：`(dev, seq) → cur` */
  packs: { dev: string; seq: number; cur: PackCtx }[]
  /** 这一轮变过的格：`cellKey → 新版本` */
  versions: { key: string; v: CellVersion }[]
  /** 这一轮发出的格的值哈希：`cellKey → hash`（push 后写回，供下轮跳过未变的格） */
  valueHashes: { key: string; hash: string }[]
  /** 本轮 tick 后的 HLC 水位；写回后重启不清零 */
  hlc?: HlcState
  /** 本设备已写出的最大包序号（截断后不能靠远端包名重建） */
  ownSeq?: number
  /** 自上次快照以来推出去的明文包字节（绝对值；跨引擎实例） */
  logBytes?: number
  /** 全量断点：普通分页位置，或尚待确认的首拍清单凭据 */
  fullAfter?: string | null
  /** 起始游标（bootstrap 应用 manifest 后写；与包 ctx 分开） */
  cursors?: PackCtx
  /** 收到的墓碑：记录为「已发过」（pushed=1） */
  purged?: string[]
  /** 含墓碑的包坐标（本设备写出 / 远端收到的；截断永不删它们） */
  purgePacks?: { dev: string; seq: number }[]
}

/**
 * **这一轮要执行的写入命令**（执行完即无意义，不是状态）。
 *
 * 与 `BookkeepingWrites` 分家的理由见那边：混在一起会让「命令」看起来像「要保住的事实」。
 */
export interface BookkeepingCommands {
  /** 删掉 `seq <= dirtyAck` 的脏行（与包的写回同一事务） */
  dirtyAck?: number
  /** 全量结束：清扫描前的脏行、关开关 */
  finishFull?: boolean
  /** 快照成功：清脏 root 与「必须全量」标志 */
  snapshotDone?: boolean
  baseline?:
    | { kind: 'stage'; token: string; offset: number; rows: readonly BaselineRow[] }
    | { kind: 'adopt'; token: string; offset: number; checkpoint?: string }
    | { kind: 'recover'; token: string; offset: number; checkpoint: string }
    | { kind: 'page'; token: string; offset: number }
  /** 本设备刚发出去的墓碑（PUT 成功后同一笔置 pushed=1） */
  purgeAck?: string[]
}

export type BaselineRow = { key: string; v: CellVersion; hash: string }

/** 一轮同步要写回的增量：事实 ＋ 命令（形状见两个分类型） */
export type BookkeepingDelta = BookkeepingWrites & BookkeepingCommands

/** **本地库**：引擎需要的全部读面与唯一写面。 */
export interface LocalLibrary {
  /** 一块的落点（`parent` ＋ `ord`）；格要靠它才完整。未装载 ⇒ `undefined` */
  place(id: string): BlockPlace | undefined
  /**
   * **保证这批块（连祖先链）在本地模型里**（合并前调；幂等、批量）。
   *
   * 为什么合并前必须：`cellsToOps` 要拿本地块算「新块还是旧块」「集合折回什么数组」，
   * 块不在模型里时，只有带 `place` 的格才能造出它——一条只改正文的增量包会被
   * **静默丢掉**（实测）。整库装载时代这个缺口被掩盖了。
   */
  ensure(ids: readonly string[]): Promise<void>
  /** 按 id 读**含软删**的块（`ForestLookup` 的同一条判据） */
  lookup(id: string): LocalBlock
  /** 当前库编排事实（`LibraryState` JSON）；提供它才启用库编排同步 */
  libraryState?(): LibraryState
  /** 收端合并后的库编排：本地库负责把新状态落盘并刷新界面 */
  applyLibraryState?(state: LibraryState): void
  /**
   * 应用一批 op（走现有的 `applyOps` ＋ `store.apply`）。
   *
   * `purge: true` 表示这批是**远端墓碑的级联**：落库时要同时记墓碑（只增集合），
   * 不能按「撤销一次插入」处理（那种 purged 可重做）。
   */
  apply(ops: readonly Op[], opts?: { purge?: boolean }): void | Promise<void>
  /**
   * **把已应用的 op 落盘**（pull 推进游标前调）。
   *
   * 为什么游标必须等它：`apply` 只改内存 + 排队（防抖 250ms）。若先推进包游标、
   * 崩溃在落盘前，这批内容就既不在盘上、也不会再被拉一次——静默丢数据。
   * 返回 `false` ⇒ 这批没落盘，本轮 pull 必须以失败收场（不 commit 游标）。
   */
  flush(): Promise<boolean>
  /**
   * **分页枚举块**（首同步／全量／快照用）：父先于子、`after=null` 从头。
   *
   * 顺序由装配层保证（`orderBlockIds`），引擎只按页取；`next=null` ＝ 到底。
   */
  blockPage(after: string | null, limit: number): Promise<{ entries: readonly SyncBlockEntry[]; next: string | null }>
  /**
   * **顶层 root 的 id（结构序）**；提供它才启用增量快照。
   *
   * 缺省（测试夹具）⇒ 快照回退到 `blockPage` 全量；生产装配必须给。
   */
  roots?(): Promise<readonly string[]>
  /**
   * **一个 root 的分页**（父先于子）：`after=null` 从 root 头开始，`next=null` ＝ 到底。
   *
   * 干净 root 不该被读——增量快照靠它跳过整棵子树；脏 root 只读自己。
   */
  rootPage?(root: string, after: string | null, limit: number): Promise<{ entries: readonly SyncBlockEntry[]; next: string | null }>
  /**
   * **一棵（或多棵）子树的 id**（含已软删的后代）：远端 purge 的级联读面。
   *
   * 缺省（测试夹具）⇒ 只清墓碑 id 自己；生产装配必须给（否则本地多出来的后代
   * 会留成「父行删了、自己还在」的孤儿）。
   */
  subtreeIds?(ids: readonly string[]): Promise<readonly string[]>
}

/** 一块在同步读面上的形状：块 ＋ 它的落点（父已在库里不存在 ⇒ parent=null） */
export interface SyncBlockEntry {
  block: Block
  place: BlockPlace
}

/** 一次 push 要考察的块（脏块 / 全量的一页 / 收尾的空数组） */
export interface PushInput {
  /**
   * 这一次考察的块 id（**含已清除的块**：它们没有 block 行，但簿记里有旧哈希，
   * 删除格要从哈希差集里发出去）。
   */
  blockIds: readonly string[]
  /** 这些块的当前状态（只含存在的块；用 `cellsOfBlock` 展开） */
  blocks: readonly SyncBlockEntry[]
  /** 覆盖簿记读（全量收尾的孤儿哈希用）；缺省 ⇒ `book.hashesOfBlocks(blockIds)` */
  hashes?: ReadonlyMap<string, string>
  /** 与包同事务写回的读面推进 */
  ack?: { dirtySeq?: number; fullAfter?: string | null; finishFull?: boolean }
}

/* ------------------------------------------------------------ 引擎 */

export interface SyncOptions {
  dev: string
  /** schema epoch（库模型版本；不兼容时开新 epoch） */
  schema: number
  /** 加密 epoch（轮换代数） */
  epoch: number
  /** 墙钟（注入只为可断言；快照与宽限期要它） */
  now: () => number
}

/** 一次 push 的结果 */
export interface PushResult {
  /** 这一轮有没有东西可发 */
  pushed: boolean
  /** 发出去的包序号（`pushed: false` 时是上一轮的序号） */
  seq: number
  /** 发出去的格数 */
  cells: number
  /** 这一个包**明文**的字节数（`pushed: false` 时是 0）——快照判据要用它 */
  bytes: number
  /** 这个包带走的墓碑数（只有 purge 的一轮 `cells` 为 0） */
  purged?: number
}

/** 一次快照的结果：manifest 名字、分片数、格数与明文字节数 */
export interface SnapshotResult {
  name: string
  /** 写出的分片数（一个 root 至少一片；大 root 按块数拆多片） */
  segments: number
  cells: number
  bytes: number
}

/** 远端已有一份快照的读数（「快照列表」；只来自 manifest，不碰分片） */
export interface SnapshotInfo {
  /** manifest 的对象名（恢复时原样传回 `bootstrap({ name })`） */
  name: string
  dev: string
  seq: number
  /** 快照时刻（墙钟；列表按它倒序） */
  at: number
  /** 用户起的名字；自动基线没有 */
  label: string | null
  cells: number
  bytes: number
  /** 分片数（一个 root 至少一片） */
  segments: number
}

/** 一次 pull 的结果 */
export interface PullResult {
  /** 收下并应用了几个包 */
  packs: number
  /** 应用了多少条 op */
  ops: number
  /** 合并出的真冲突（格地址 → 并存的候选） */
  conflicts: Map<string, CellValue[]>
  /**
   * **还在等哪几台设备的包**：它们的日志中间缺一包（网盘把后写的先送到了），
   * 缺口之后的先不应用。不为空时这一轮不能说成「已是最新」。
   */
  waiting: string[]
}

/**
 * 删除格的**哈希哨兵**（不是值哈希）。
 *
 * 不用 `cellValueHash(undefined)`：它和 `cellValueHash(null)` 相同（都序列化成 `"null"`），
 * 会把「值就是 null 的属性」误判成已删除。哨兵用非 hex 串，与真实值哈希不可能撞。
 */
const DELETED_CELL_HASH = '__deleted__'

/**
 * **两个格值在「用户眼里」是否相同**。
 *
 * 正文格的值是 `{runs, modified}`，而 `modified` 会被**任何属性写入** touch
 * （改一个图标也算）。两台设备各改一个属性时，两边的正文 `runs` 相同、
 * `modified` 差几毫秒；按整值比较会报一条「正文冲突」，但用户看到的是同一段字。
 * ⇒ 正文格只比 `runs`；其它格仍按整值。
 */
function comparableValue(key: string, value: unknown): unknown {
  return key.startsWith('b:') && conflictKind(key) === 'content' ? (value as { runs?: unknown } | null | undefined)?.runs : value
}

function sameCellValue(key: string, a: unknown, b: unknown): boolean {
  return sameValue(comparableValue(key, a), comparableValue(key, b))
}

function hashOfCell(key: string, value: unknown): string {
  return value === undefined ? DELETED_CELL_HASH : cellValueHash(comparableValue(key, value))
}

function stageBaseline(book: SyncBookkeeping) {
  const token = uuidv7Hex()
  let offset = 0
  let rows: BaselineRow[] = []
  const stage = async (fullAfter?: string): Promise<void> => {
    await book.flush({
      packs: [], versions: [], valueHashes: [],
      baseline: { kind: 'stage', token, offset, rows },
      ...(fullAfter !== undefined ? { fullAfter } : {}),
    })
    offset += rows.length
    rows = []
  }
  return {
    token,
    async add(cells: readonly CellValue[]): Promise<void> {
      for (const { key, value, v } of cells) {
        if (rows.length === BASELINE_BATCH_CELLS) await stage()
        rows.push({ key, v, hash: hashOfCell(key, value) })
      }
    },
    async finish(total: number, checkpoint?: string) {
      if (offset + rows.length !== total) throw new Error('sync: incomplete snapshot baseline')
      await stage(checkpoint)
      return { token, offset }
    },
  }
}

export class SyncEngine {
  private readonly store: RemoteStore
  private readonly sealer: Sealer
  private readonly book: SyncBookkeeping
  /** 开库读进来的簿记快照（合并全程用它，不再跨进程） */
  private snap: BookkeepingSnapshot | null = null
  /** 这一轮要写回的增量（flush 时一次交出去） */
  private delta: BookkeepingDelta = { packs: [], versions: [], valueHashes: [] }
  /**
   * 本轮要写回的格版本／值哈希。
   *
   * 为什么是 Map 而不是直接在 `delta.versions` 数组上 `findIndex`：首推／全量一轮要记
   * 全库的格（1 万块约 6.3 万格），数组查找是 O(格²)——实测 1 万块首推因此从 ~0.2s
   * 涨到 10.2s，10 万块按二次律到分钟级。Map 把它压回 O(格)。
   * `BookkeepingDelta` 仍是数组：跨进程 flush 的形状不变，这里只是攒批的实现。
   */
  private readonly versionDelta = new Map<string, CellVersion>()
  private readonly hashDelta = new Map<string, string>()
  /**
   * 本轮有没有「已应用、还没落盘」的远端 op。
   *
   * `pull` 在推进游标前必须 `lib.flush()` 把它落盘；`bootstrap` 先应用快照、
   * 再调 `pull`，所以这个标记比 `pull` 自己的 `applied` 计数更准：尾包为空时，
   * 快照的 op 也必须落盘。
   */
  private appliedDirty = false
  private readonly lib: LocalLibrary
  private readonly opts: SyncOptions
  /** 下一次 push 用的序号；首轮由簿记的 ownSeq 复位 */
  private nextSeq: number = 1
  private seqRestored = false
  /** 本设备在远端的最后一个日志包（`undefined` ＝ 这一轮还没看过）；写进下一包的 `prev` */
  private lastLog: number | undefined
  private rebuild?: InitialSnapshotCheckpoint
  /**
   * **自上次快照以来推出去的包字节数**（明文）。
   *
   * 快照的触发判据是「自上次快照以来的日志字节 > 阈值」；日志体积本来只有远端
   * 知道，但**每个包从这台机器发出去时都经过这里**——累计它，判据就有了零成本的输入，
   * 不必为它加一个「列对象大小」的跨进程端口。
   *
   * 计数在这里而不在调用方：调用方只看得到「这轮推了几包」，看不到包多大。
   * **跨引擎实例**：初值从簿记读（`snap.logBytes()`），否则引擎每轮新建会让它归零，
   * 第一份快照之后判据永远不成立（实测过这个静默停摆）。
   * `snapshot()` 成功后归零（此后要被替代的是新的这段日志）。
   */
  private logBytesSinceSnapshot = 0
  private logBytesRestored = false
  /**
   * **本轮已知的墓碑集合**（本地 + 本轮收到）：入站格按它过滤。
   *
   * 为什么是实例状态而不是每包重读：一次 pull 会连续应用多个包，后一个包里的格
   * 可能挂在前一个包刚墓碑掉的父下；不带着走就漏过滤（S5 的 `parent does not exist`）。
   */
  private readonly roundPurged = new Set<string>()

  constructor(args: {
    store: RemoteStore
    sealer: Sealer
    book: SyncBookkeeping
    lib: LocalLibrary
    opts: SyncOptions
  }) {
    this.store = args.store
    this.sealer = args.sealer
    this.book = args.book
    this.lib = args.lib
    this.opts = args.opts
    // nextSeq 在首次 bookSnapshot 时由 ownSeq 复位（构造时无法异步读簿记）
  }

  /**
   * **确保簿记快照已就位**（开库读一次）。
   *
   * 为什么懒读而不是构造时读：构造发生在装配阶段，那时库可能还没开；
   * 而每次同步前读一次也足够便宜（一次往返）。
   */
  private async bookSnapshot(): Promise<BookkeepingSnapshot> {
    if (!this.snap) {
      this.snap = await this.book.load()
      for (const id of this.snap.purged()) this.roundPurged.add(id)
      if (!this.seqRestored) {
        this.nextSeq = Math.max(this.nextSeq, this.snap.ownSeq() + 1)
        this.seqRestored = true
      }
      if (!this.logBytesRestored) {
        this.logBytesSinceSnapshot = this.snap.logBytes()
        this.logBytesRestored = true
      }
    }
    return this.snap
  }

  /**
   * **一格此刻该用哪个版本**：本轮刚写下的优先，其次才是批量查到的。
   *
   * 三处都要这条判据（合并本地格、快照造格、快照回填），各自写一遍就会漂——
   * 而它漂了不会报错，只会让「本轮已应用的版本」被旧值盖掉，表现为跨包父子丢块
   * 或快照把未发布的状态写进基线。判据只有一份，放在这里。
   */
  private versionFor(key: string, versions: ReadonlyMap<string, CellVersion>): CellVersion | undefined {
    return this.versionDelta.get(key) ?? versions.get(key)
  }

  /** 记下「这一格的版本变成了 v」（增量，flush 时写回） */
  private rememberVersion(key: string, v: CellVersion): void {
    this.versionDelta.set(key, v)
  }

  /** 记下「这一格的值哈希变成了 h」（push 时写回，供下轮跳过未变的格） */
  private rememberHash(key: string, hash: string): void {
    this.hashDelta.set(key, hash)
  }

  /** 记下「收到了这个包」 */
  private rememberPack(dev: string, seq: number, cur: PackCtx): void {
    this.delta.packs.push({ dev, seq, cur })
  }

  /** **把这一轮的增量写回**（一轮同步结束时调一次） */
  async commit(snapshot?: Pick<BookkeepingDelta, 'ownSeq' | 'logBytes' | 'snapshotDone' | 'baseline' | 'dirtyAck' | 'finishFull'>): Promise<void> {
    const versions = [...this.versionDelta]
    const valueHashes = [...this.hashDelta]
    /**
     * **「有没有东西要写」由字段自己回答**，不靠一串手写合取。
     *
     * 那串合取最危险的不是长，是**加字段时容易漏**：漏了就会在「只有这一项变了」
     * 的那一轮直接 return，改动静默丢失。这里改成「除 `packs`/`versions`/`valueHashes`
     * 这三个恒在的之外，还有没有任何一项被设过」——加字段自动被覆盖。
     */
    const d = { ...this.delta, ...snapshot }
    const changed = Object.entries(d).some(([k, v]) =>
      k === 'packs' || k === 'versions' || k === 'valueHashes' ? false : v !== undefined,
    )
    if (!changed && d.packs.length === 0 && versions.length === 0 && valueHashes.length === 0) {
      return
    }
    await this.book.flush({
      ...d,
      versions: versions.map(([key, v]) => ({ key, v })),
      valueHashes: valueHashes.map(([key, hash]) => ({ key, hash })),
    })
    this.delta = { packs: [], versions: [], valueHashes: [] }
    this.versionDelta.clear()
    this.hashDelta.clear()
    if (d.finishFull) this.rebuild = undefined
    // 快照要跟上刚写回的内容，否则同一会话的下一轮会读到旧值
    this.snap = await this.book.load()
  }

  /** 这台设备的包前缀（桶内 `logs/<设备 id>/`） */
  private prefixOf(dev: string): string {
    return `logs/${dev}/`
  }

  /**
   * **本设备此刻的完整游标向量**：已应用的远端水位 ＋ **本设备已写出的包**。
   *
   * 为什么必须加上「自己」：快照的 `cur` 是截断判据的唯一依据
   * （`cur[dev] ≥ seq` ⇒ 这个包的内容已在快照里）。若不记自己的序号，
   * 自己写的包**永远不被覆盖**，日志就永远删不掉——而自己写的包正是日志的大头。
   *
   * `book.cursors()` 只回答「我收到了谁」；这里回答「我收到了谁 ＋ 我写到了哪」，
   * 是两个不同的问题，所以不合并成一个方法。
   */
  private fullCursors(snap: BookkeepingSnapshot): PackCtx {
    const mine = this.nextSeq - 1
    return mine > 0 ? { ...snap.cursors(), [this.opts.dev]: mine } : snap.cursors()
  }

  /**
   * **把本地脏格打包发上去**。
   *
   * `tick` 由调用方给（生成这一批的**时钟**）：它必须是本地时钟的下一次 tick，
   * 而且整批共用一个——一次 flush 是一次事件，不是 N 次。
   *
   * ⚠️ **包的 `seq` 由引擎填，不由调用方给**。格的版本里那个 `seq` 是**因果证据**
   * （`ctx[dev] >= seq` 判「谁看到过谁」），它必须等于「这一格所在的包的序号」。
   * 让调用方给会让两者分叉：所有格都写 `seq: 1` 时，别人见过**任何一个**包之后
   * 这些格就全被判成「已被看到」，于是它们永远被遮蔽——静默丢改动。
   */
  async push(tick: () => Hlc, input: PushInput): Promise<PushResult> {
    const snap = await this.bookSnapshot()
    const seq = this.nextSeq
    const hlc = tick()
    const v: CellVersion = { hlc, seq }
    this.delta.hlc = { wall: hlc.wall, counter: hlc.counter }
    /**
     * **只考察这一轮给的块**（脏块 / 全量的一页 / 收尾的空数组）。
     *
     * 格照旧由 `cellsOfBlock` 展开（唯一编码）；`hashes` 是这些块在簿记里的旧值哈希，
     * 缺省按块前缀范围取。删除判据 = 「旧哈希里有、这一轮本块的格集合里没有」。
     */
    const previous = this.rebuild ? await this.book.baselineOf?.(input.blockIds, this.rebuild.token) : undefined
    if (this.rebuild && !previous) throw new Error('sync: missing local snapshot baseline')
    let stateHashes = new Map<string, string>()
    let blockHashes: Map<string, string> | undefined
    let prior: Map<string, BaselineRow> | undefined
    if (previous) {
      blockHashes = new Map()
      prior = new Map()
      for (const row of previous) {
        prior.set(row.key, row)
        const target = isStateCellKey(row.key) ? stateHashes : blockHashes
        target.set(row.key, row.hash)
      }
    }
    const hashes = input.hashes ?? blockHashes ?? await this.book.hashesOfBlocks(input.blockIds)
    const cells: CellValue[] = []
    for (const entry of input.blocks) {
      cells.push(...cellsOfBlock(entry.block, v, undefined, undefined, entry.place))
    }
    /**
     * **删除也是格**：某格以前发过（簿记里有值哈希）、这一轮本块的格集合里却没有它
     * ⇒ 本地删了它。范围**只到这一轮的块**：别的块的哈希不在 `hashes` 里，不会被误判。
     *
     * 结构格的缺席不在这里表达（整块删除是 `exist`）：给收端发 `undefined` 的
     * `#content`／`#place` 会被当成一次写入，而不是「这块没了」。
     */
    const outgoing = new Set(cells.map((c) => c.key))
    for (const [key, oldHash] of hashes) {
      // 这一轮已经要发它（哪怕是删除格）就不重复发：元素删格的两种值形状
      // （带/不带 ord）混在一批里会被合并层判成两个版本，反而造出假冲突。
      if (outgoing.has(key)) continue
      const field = key.slice(key.indexOf('#') + 1)
      if (field === 'content' || field === 'created' || field === 'place' || field === 'exist') continue
      // 集合元素格的「不在」有专用值形状；发 undefined 会让收端 `applyElemCells` 炸
      const value = parseElemKey(key) !== null ? { present: false } : undefined
      // 已经发过同一种「不在」就不再重发（元素格的值不是 undefined，要按值比）
      if (oldHash === hashOfCell(key, value)) continue
      cells.push({ key, value, v })
    }

    /**
     * **库编排事实也走同一套格**：每次 push 都考察当前库编排，靠值哈希跳过未变的格
     * （与块格同一条完备性判据）。删除的条目从旧哈希差集里补 `absent`。
     */
    if (this.lib.libraryState !== undefined) {
      const stateRaw = cellsOfLibraryState(this.lib.libraryState())
      if (stateHashes.size === 0 && this.book.stateHashes) stateHashes = await this.book.stateHashes()
      const current = new Set(stateRaw.map((c) => c.key))
      for (const c of stateRaw) cells.push({ key: c.key, value: c.value, v })
      for (const [key, oldHash] of stateHashes) {
        if (current.has(key)) continue
        const value = isStateElementKey(key) ? { present: false } : undefined
        if (oldHash === hashOfCell(key, value)) continue
        cells.push({ key, value, v })
      }
    }

    /** 落点首次发送的块整块都算脏：否则半块会停在收端的半成品状态（名字有了、正文没有） */
    const firstPlaceBlocks = new Set<string>()
    for (const c of cells) {
      if (!c.key.endsWith('#place')) continue
      const id = blockIdOf(c.key)
      if (id !== null && hashes.get(c.key) === undefined) firstPlaceBlocks.add(id)
    }
    /**
     * **跨重启的脏格判据**：值哈希是持久的——hash 相同的格跳过，只发真正变过的。
     * 这正是设计稿 §7.1 的脏格队列，只是「哪些块要考察」由本地脏表给（`input.blockIds`）。
     */
    // 重建时未改的正文和库设置仍是首拍版本。冒充新编辑会覆盖其他设备在首拍后的改动。
    const changed = cells.filter((c) => {
      const id = blockIdOf(c.key)
      const row = prior?.get(c.key)
      if (row) {
        if (row.hash === hashOfCell(c.key, c.value)) c.v = row.v
        return true
      }
      if (id !== null && (prior || firstPlaceBlocks.has(id))) return true
      return (hashes.get(c.key) ?? stateHashes.get(c.key)) !== hashOfCell(c.key, c.value)
    })

    /**
     * **待发墓碑随包走，即使这一轮没有格**：purge 之后本来就没有要发的格；
     * 漏掉「只有墓碑」的那一轮，对端就永远收不到。
     */
    const pendingPurged = [...snap.pendingPurged()]
    if (changed.length === 0 && pendingPurged.length === 0) {
      this.applyAck(input.ack)
      // 没有脏格也要写回：时钟水位、脏行确认、全量断点都在这一个事务里
      await this.commit()
      return { pushed: false, seq: this.nextSeq - 1, cells: 0, bytes: 0 }
    }
    /**
     * **真要写的时候才看一眼自己写到哪了**（每轮一次列举）。
     *
     * 上一次可能是「包已经到了远端、本机还没来得及记账」（上传途中关窗）。
     * 那个序号已经被别的设备拉走过，再用它写不同的内容，别人永远不会重读。
     * ⇒ 换到远端最后一包之后，整批重来（格的版本里带着序号）。
     */
    if (this.lastLog === undefined) {
      const mine = await this.store.list(this.prefixOf(this.opts.dev))
      this.lastLog = Math.max(0, ...mine.map((n) => parsePackName(n)?.seq ?? 0))
      if (this.lastLog >= seq) {
        this.nextSeq = this.lastLog + 1
        return this.push(tick, input)
      }
    }
    cells.length = 0
    cells.push(...changed)

    const pack: Pack = {
      f: PACK_FORMAT,
      dev: this.opts.dev,
      seq,
      prev: this.lastLog,
      cur: this.fullCursors(snap),
      cells,
      schema: this.opts.schema,
      at: this.opts.now(),
      ...(pendingPurged.length > 0 ? { purged: pendingPurged } : {}),
    }
    const plain = new TextEncoder().encode(JSON.stringify(pack))
    const sealed = await this.sealer.sealUnique('pack', this.opts.epoch, this.opts.dev, seq, plain)
    await this.store.put(`${this.prefixOf(this.opts.dev)}${String(seq).padStart(12, '0')}`, sealed.bytes)

    // 成功之后才推进：半上传不留「本地以为发出去了」的状态
    this.applyAck(input.ack)
    this.delta.ownSeq = seq
    this.nextSeq = seq + 1
    this.lastLog = seq
    /**
     * **本地写出的格也要记版本**：否则下一次 pull 时这些格在本地没有版本，
     * 会被判成「与远端同版本」。push 与 pull 必须走同一本版本账。
     */
    for (const c of cells) this.rememberVersion(c.key, c.v)
    for (const c of cells) this.rememberHash(c.key, hashOfCell(c.key, c.value))
    // 记账用**明文**长度：判据比的是「快照替掉多少内容」，与加密开销无关
    this.logBytesSinceSnapshot += plain.length
    this.delta.logBytes = this.logBytesSinceSnapshot
    if (pendingPurged.length > 0) {
      /**
       * **PUT 成功后才确认墓碑**：半上传不能把 pushed 置 1（否则对端永远收不到）。
       * 同时记下这个包含墓碑：截断永不删它（离线设备靠它补墓碑）。
       */
      this.delta.purgeAck = pendingPurged
      this.delta.purgePacks = [...(this.delta.purgePacks ?? []), { dev: this.opts.dev, seq }]
    }
    // 与 pull 同一条纪律：自己收尾，调用方不必知道「增量」这回事
    await this.commit()
    return { pushed: true, seq, cells: cells.length, bytes: plain.length, purged: pendingPurged.length }
  }

  /** 把调用方的读面推进并进本轮 delta（push 的写回事务） */
  private applyAck(ack: PushInput['ack']): void {
    if (!ack) return
    if (this.rebuild) {
      const { token, offset } = this.rebuild
      this.delta.baseline = { kind: 'page', token, offset }
    }
    if (ack.dirtySeq !== undefined) this.delta.dirtyAck = ack.dirtySeq
    if (ack.fullAfter !== undefined) {
      this.delta.fullAfter = this.rebuild && ack.fullAfter !== null
        ? initialSnapshotCheckpoint({ ...this.rebuild, after: ack.fullAfter })
        : ack.fullAfter
    }
    if (ack.finishFull === true) this.delta.finishFull = true
  }

  /**
   * **自上次快照以来推出去的日志字节数**（明文）——快照触发判据的 `logBytes` 输入。
   *
   * 为什么是「这台机器自己推出去的」而不是「远端日志区总大小」：判据要回答的是
   * 「现在拍一份快照，能替掉多少要重放的东西」。本地这一路日志是**我**造成的增量，
   * 而别人的包在各自的快照里已经处理过。用一个近似量换掉一个跨进程端口，方向是对的。
   */
  logBytesSinceLastSnapshot(): number {
    return this.logBytesSinceSnapshot
  }

  /**
   * **把别人的包拉下来合并**。
   *
   * 只拉**别的设备**的前缀：自己的包已经在本地（那是本地状态，不是远端）。
   *
   * 两次列举：**一次设备前缀**（`delimiter='/'`，与设备数同阶）＋ **每设备一次
   * `start-after`**（从自己的游标之后开始，与新增包数同阶）。旧写法把整个日志区
   * 列一遍再筛——成本随历史线性增长，而历史正是截断要对付的东西。
   */
  async pull(opts: { includeOwn?: boolean; caught?: Readonly<Record<string, number>> } = {}): Promise<PullResult> {
    const snap = await this.bookSnapshot()
    const cursors = snap.cursors()
    const prefixes = await this.store.listPrefixes('logs/')
    const conflicts = new Map<string, CellValue[]>()
    let applied = 0
    let opsApplied = 0
    const gaps = new LogGaps(this.store, () => this.latestManifests())
    /** 缺的那段在哪份快照里（设备 → 至少要覆盖到的序号） */
    const behind = new Map<string, number>()
    const waiting: string[] = []
    /**
     * **还没见过任何别的设备时，先看有没有快照**：第一次同步写的是一份基线快照，
     * 不写日志，只看 `logs/` 会以为对面什么都没有（换了存储位置、账本作废之后就是这样）。
     */
    if (opts.caught === undefined && !Object.keys(cursors).some((d) => d !== this.opts.dev)) {
      for (const prefix of await this.store.listPrefixes('snapshots/')) {
        const dev = prefix.split('/')[1]
        if (dev !== undefined && dev !== '' && dev !== this.opts.dev) behind.set(dev, 0)
      }
    }

    for (const prefix of prefixes) {
      const dev = deviceOfLogPrefix(prefix)
      if (dev === null) continue
      // bootstrap（本地刚清空）要连自己设备的旧包一起拉；增量 pull 则跳过自己的包
      if (!opts.includeOwn && dev === this.opts.dev) continue
      const cursor = cursors[dev] ?? 0
      /**
       * 名字零填充 ⇒ 字典序即序号序。`start-after` 是**严格大于**，所以用游标本身
       * 当起点（不是游标 +1）；游标为 0 时不带它（前缀本身已限定范围）。
       */
      const names = await this.store.list(
        prefix,
        cursor > 0 ? { startAfter: `${prefix}${String(cursor).padStart(12, '0')}` } : undefined,
      )
      /**
       * **先并发取/解/解析，再按序应用**。
       *
       * 应用必须按序（`applyPack` 改本地状态，且同一块的后一包要看到前一包写下的版本），
       * 但取包、解密、解析三段彼此独立，串着跑就是 N 个 RTT 首尾相接。
       * 离线几天后一轮可能有几十个包；并发把这段等待折叠成「包数 / 并发度」。
       *
       * 坏包（缺、解不开、形状不对）**不让整轮失败**，用 `null` 占位；它和「还没到」
       * 一样算缺口（见下方 `gaps`）。
       */
      const candidates = names
        .map((name) => ({ name, parsed: parsePackName(name) }))
        .filter((x): x is { name: string; parsed: { dev: string; seq: number } } =>
          x.parsed !== null && x.parsed.dev === dev && cursor < x.parsed.seq,
        )
      const loaded = await mapBoundedStrict(candidates, PULL_CONCURRENCY, async ({ name, parsed }) => {
        const bytes = await this.store.get(name)
        if (!bytes) return null
        const plain = await this.sealer.openUnique('pack', this.opts.epoch, bytes, parsed.dev, parsed.seq)
        if (!plain) return null // 解不开：不是我们的库，或 epoch 不对
        return parsePack(plain)
      })
      for (const pack of loaded) {
        if (pack !== null && pack.schema > this.opts.schema) {
          throw new Error(`sync: remote pack requires newer schema (${pack.schema} > ${this.opts.schema})`)
        }
      }
      /**
       * **只应用到第一个缺口为止**。游标是「最大的已应用序号」，跳过缺口往下走，
       * 缺的那一包就再也不会被读到。缺口有三种，见 `LogGaps`。
       */
      const ready: Pack[] = []
      let at = cursor
      for (const [i, { parsed }] of candidates.entries()) {
        const pack = loaded[i]
        if (pack === null || pack === undefined) continue // 坏包：由它后面那一包发现缺口
        // `prev === 0` 是发送方明说「远端没有更早的包」，不是缺口；只有旧包不带 prev 才按序号猜
        const missing =
          pack.prev !== undefined ? (pack.prev > at ? pack.prev : 0) : parsed.seq - 1 > at ? parsed.seq - 1 : 0
        if (missing > 0 && (opts.caught?.[dev] ?? 0) < missing) {
          const why = await gaps.why(dev, at, missing, pack.prev !== undefined && pack.prev > 0)
          if (why === 'covered') {
            behind.set(dev, missing)
            break
          }
          if (why === 'late' && this.opts.now() - pack.at < GAP_WAIT_MS) {
            waiting.push(dev)
            break
          }
        }
        ready.push(pack)
        at = parsed.seq
      }
      /**
       * **版本一次查完，不按包查**。
       *
       * `versionsOf` 在生产是一次跨进程查询；按包查就是「包数 × 一次往返」，而这一串
       * 恰好卡在串行应用路径上。全部键合成一次查询，成本与包数脱钩。
       *
       * **安全**：应用时读的是 `versionDelta.get(key) ?? versions.get(key)`——
       * 本轮前面某包刚写下的版本在 `versionDelta` 里，优先级更高，不会被这份
       * 提前查到的旧值盖掉。跨包父子依赖的正是这个优先级。
       */
      const packVersions =
        ready.length > 0
          ? await this.book.versionsOf(ready.flatMap((pack) => pack.cells.map((c) => c.key)))
          : new Map<string, CellVersion>()
      /**
       * **预取也一次做完**：`ensure` 是「把块从库里读进模型」，纯读、不改状态，
       * 所以可以拿所有包的 id 合成一批——`isComplete` 会跳过已在工作集的块，
       * 提前拿全集的 id 是逐包拿的超集，语义不变。
       *
       * 逐包预取的问题是它在串行应用路径上多出「包数 × 一次 IPC」，而这一批
       * 本来可以一次问完。
       */
      if (ready.length > 0) await this.lib.ensure(ready.flatMap(idsTouchedByPack))
      for (const pack of ready) {
        // 预取已在上方一次做完
        const result = await this.applyPack(pack, false, packVersions)
        applied++
        opsApplied += result.ops
        for (const [k, v] of result.conflicts) conflicts.set(k, v)
      }
    }

    // 后一个包可能已经解决前一包产生的冲突。提示只算整轮结束后仍在块上的条目。
    for (const key of conflicts.keys()) {
      const id = blockIdOf(key)
      if (id !== null && !entriesOf(this.lib.lookup(id).block).some((entry) => entry.cellKey === key)) conflicts.delete(key)
    }

    /**
     * **游标推进前先落盘**：`apply` 只改内存、把 op 排进防抖队列；先 `commit` 游标
     * 再落盘，崩溃在中间就是「游标说拉过了、盘上没有、也不会再拉」——静默丢数据。
     * 落盘失败 ⇒ 整轮 pull 失败，游标不动，下一轮重拉（幂等）。
     */
    if (this.appliedDirty) {
      const ok = await this.lib.flush()
      if (!ok) throw new Error('sync: local save failed; pull cursor not advanced')
      this.appliedDirty = false
    }

    /**
     * **pull 自己收尾**：把这一轮收到的包写回簿记。
     *
     * 为什么不让调用方 commit：漏掉它的后果是**下一轮重复应用同一批包**
     * （游标没推进），而那个 bug 只在「同一会话连跑两次同步」时出现——
     * 最容易漏测的形状。收在这里，调用方不必知道有「增量」这回事。
     */
    await this.commit()

    /**
     * **缺的那段只剩快照里有** ⇒ 合并那份快照（与冷启动同一条路，按格版本合并，
     * 本地较新的不会被盖），再接着拉剩下的包。
     */
    if (behind.size === 0) return { packs: applied, ops: opsApplied, conflicts, waiting }
    const merged = new Set<string>()
    const covered: Record<string, number> = { ...(opts.caught ?? {}) }
    for (const [dev, seq] of behind) {
      const m = await gaps.covering(dev, seq)
      if (m === null || merged.has(`${m.dev}/${m.seq}`)) continue
      merged.add(`${m.dev}/${m.seq}`)
      const reach = m.dev === dev ? Math.max(m.seq, m.cur[dev] ?? 0) : (m.cur[dev] ?? 0)
      if (reach > 0) covered[dev] = Math.max(covered[dev] ?? 0, reach)
      opsApplied += await this.applySnapshot(m)
    }
    const rest = await this.pull({ ...opts, caught: covered })
    for (const [k, v] of rest.conflicts) conflicts.set(k, v)
    return {
      packs: applied + rest.packs,
      ops: opsApplied + rest.ops,
      conflicts,
      waiting: [...new Set([...waiting, ...rest.waiting])],
    }
  }

  /**
   * **墓碑落成 op**：`ids` ＋ 本地已装载的整棵子树（含软删后代），每块一条
   * `exist{purged}`，并以 `purge` 意图交给本地库（写墓碑、清格版本，同一事务）。
   *
   * 为什么先查子树：发送端不知道收端多出来的后代（例如收端离线时在已删子树下
   * 新建过块）。只清发送端列的 id，会让那些后代留成「父行删了、自己还在」的孤儿。
   */
  private async applyIncomingPurge(ids: readonly string[]): Promise<void> {
    const known = ids.filter((id) => id !== '' && !this.roundPurged.has(id))
    if (known.length === 0) return
    const subtree = this.lib.subtreeIds !== undefined ? await this.lib.subtreeIds(known) : known
    const all = [...new Set([...known, ...subtree])].filter((id) => id !== '')
    const fresh = all.filter((id) => !this.roundPurged.has(id))
    if (fresh.length === 0) return
    for (const id of fresh) this.roundPurged.add(id)
    const at = this.opts.now()
    const ops: Op[] = fresh.map((id) => ({ e: 'block', id, op: 'exist', state: 'purged', at }))
    await this.lib.apply(ops, { purge: true })
    this.appliedDirty = true
    /**
     * **本轮已攒的版本/哈希也要清**：那些格属于刚被终结的块；写回它们会重新长出
     * `sync_cell_version` 行（与写路径的清账打架）。purge 罕见，逐 key 清可以接受。
     */
    for (const id of fresh) {
      const prefix = `b:${id}#`
      for (const key of [...this.versionDelta.keys()]) if (key.startsWith(prefix)) this.versionDelta.delete(key)
      for (const key of [...this.hashDelta.keys()]) if (key.startsWith(prefix)) this.hashDelta.delete(key)
    }
  }

  /** 入站格的墓碑过滤：块 id ∈ 墓碑，或 `place.parent` ∈ 墓碑 */
  private filterPurgedCells(cells: readonly CellValue[]): CellValue[] {
    if (this.roundPurged.size === 0) return [...cells]
    return cells.filter((c) => {
      const id = blockIdOf(c.key)
      if (id === null) return true
      if (this.roundPurged.has(id)) return false
      if (!c.key.endsWith('#place')) return true
      const parent = (c.value as PlaceValue | undefined)?.parent
      return !(typeof parent === 'string' && this.roundPurged.has(parent))
    })
  }

  /**
   * **把一个包应用进本地库**（pull 的核心）。
   *
   * 步骤：① 预取包碰到的块 → ② 记下它的 `cur` → ③ 取本地格 → ④ 合并 → ⑤ 翻成 op → ⑥ 应用。
   *
   * 顺序有讲究：**先记 `cur` 再合并**。反过来的话，这一包自己的格在合并时读不到
   * 自己的上下文（`ctxOf` 会返回 undefined ⇒ 保守判成「没看到」⇒ 自己内部的前后编辑
   * 被判成并发）。包里所有格共享 `cur`，所以记一次就够。
   *
   * `prefetch` 由调用方给：增量包按包预取；bootstrap 的快照包不预取——快照对每个块
   * 都带 `place`，冷启动本来就该走 genesis，而为一份整库快照逐个 id 走 IPC 是 O(库) 往返。
   *
   * `versions` 是这一包碰到的格的本地版本（调用方按包取）。bootstrap 的快照包传空表：
   * 新设备本地没有版本，全部按 `ANCIENT` 处理、远端赢，这是正确方向。
   */
  private async applyPack(
    pack: Pack,
    prefetch: boolean,
    versions: ReadonlyMap<string, CellVersion>,
    opts: { recordCtx?: boolean; seen?: PackCtx } = {},
  ): Promise<{ ops: number; conflicts: Map<string, CellValue[]> }> {
    if (prefetch) await this.lib.ensure(idsTouchedByPack(pack))
    // 快照分片不是包：不记 `(dev,seq)` 的 ctx（分片共用 manifest 的 dev/seq，记了会互相覆盖）
    if (opts.recordCtx !== false) this.rememberPack(pack.dev, pack.seq, pack.cur)

    /**
     * **先墓碑，再格**（D5）。
     *
     * ① 这一包带来的新墓碑 → 按 `Block.parent` 查本地整棵子树，对每个 id 补
     *    `exist{purged}` op（含发送端不知道的本地后代；缺了它们行会变成孤儿）。
     * ② 入站格按两条过滤：块 id ∈ 墓碑，或 `place.parent` ∈ 墓碑。后者同时根治
     *    「父已终结、子块还在包里」导致的 `parent does not exist` 整批拒绝。
     *
     * 收到墓碑只记「已发过」（pushed=1）：本设备不该把它再转发一遍。
     */
    const incomingPurged = pack.purged ?? []
    if (incomingPurged.length > 0) {
      await this.applyIncomingPurge(incomingPurged)
      this.delta.purged = [...new Set([...(this.delta.purged ?? []), ...incomingPurged])]
      this.delta.purgePacks = [...(this.delta.purgePacks ?? []), { dev: pack.dev, seq: pack.seq }]
    }
    if (this.roundPurged.size > 0) {
      // 包里挂在新墓碑父下的块：本地也要级联终结（发送端可能不知道这些后代）
      const cascaded: string[] = []
      for (const c of pack.cells) {
        if (!c.key.endsWith('#place')) continue
        const id = blockIdOf(c.key)
        const parent = (c.value as PlaceValue | undefined)?.parent
        if (id !== null && typeof parent === 'string' && parent !== '' && this.roundPurged.has(parent)) {
          cascaded.push(id)
        }
      }
      if (cascaded.length > 0) await this.applyIncomingPurge(cascaded)
    }
    const incomingAll = this.filterPurgedCells(pack.cells)
    const incoming = incomingAll.filter((c) => !isStateCellKey(c.key))
    const incomingState = incomingAll.filter((c) => isStateCellKey(c.key))

    // ② 本地这一批块此刻的格（与包的格同键，供合并取候选）
    const localCells: CellValue[] = []
    const unmatched = new Set(incoming.map((c) => c.key))
    /** 本地版本未知（簿记里没有）的格：它们是**同步层从没见过的基线**，不是并发编辑 */
    const baselineKeys = new Set<string>()
    const touched = new Set<string>()
    for (const c of incoming) {
      const id = blockIdOf(c.key)
      if (id === null || touched.has(id)) continue
      touched.add(id)
      const local = this.lib.lookup(id)
      if (!local.block) continue
      const p = this.lib.place(id)
      /**
       * **本地格的版本只有一个来源：本地簿记，且逐格取。**
       *
       * ⚠️ 绝不能拿 `c.v`（远端格的版本）当本地格的版本——那会让两边版本相同，
       * 合并判成「互不遮蔽」⇒ 每个格都变成冲突，远端改动根本进不来。
       *
       * 逐格取而不是「这一块第一枚格的版本」：同一块的不同格可以来自不同包
       * （正文一个包、标签另一个包）。用一个近似版本会让本地格被当成它其实不是的版本，
       * 于是该赢的判输、该报的冲突不报。冲突格尤其依赖这一条：它的版本派生自输家，
       * 与正文格的版本本就不同。
       *
       * 簿记里没有（首次同步前）⇒ 用 `ANCIENT`：远端格带着真实版本，于是远端赢。
       * 这是正确方向——本地那份是同步层从没见过的旧状态。这类格另记进 `baselineKeys`：
       * 它们**不可能**是并发编辑（我们从没发过它们），所以即使合并判成并存也不该报冲突。
       */
      const cells = cellsOfBlock(local.block, ANCIENT, undefined, undefined, p)
      for (const cell of cells) {
        // 只批读了入站格的版本。把整块拿去合并会把无关格的版本写回 ANCIENT。
        if (!unmatched.delete(cell.key)) continue
        // 同一轮里前一个包刚写的版本要看得见（否则并发同格被误判成基线、静默覆盖）
        const known = this.versionFor(cell.key, versions)
        if (known) localCells.push({ ...cell, v: known })
        else {
          localCells.push(cell)
          baselineKeys.add(cell.key)
        }
      }
    }

    // 现值里没有的标量/冲突格，簿记有版本才表示清空。未写过的格没有本地候选。
    for (const key of unmatched) {
      const v = this.versionFor(key, versions)
      if (!v || (conflictKind(key) !== 'prop' && !isConflictKey(key))) continue
      const id = blockIdOf(key)
      if (id !== null && this.lib.lookup(id).block) localCells.push({ key, value: undefined, v })
    }

    const baseState =
      incomingState.length > 0 && this.lib.libraryState !== undefined && this.lib.applyLibraryState !== undefined
        ? this.lib.libraryState()
        : undefined
    const localState: CellValue[] = []
    if (baseState !== undefined) {
      for (const c of cellsOfLibraryState(baseState)) {
        const known = this.versionFor(c.key, versions)
        if (known) localState.push({ key: c.key, value: c.value, v: known })
        else {
          localState.push({ key: c.key, value: c.value, v: ANCIENT })
          baselineKeys.add(c.key)
        }
      }
    }

    /**
     * **合并用的 `ctxOf` 必须含当前包自己的 `cur`**（不只是簿记里已有的包）。
     *
     * 若只查簿记，**这一包自己的格永远找不到自己的上下文** ⇒ 包里的每个格都跟本地
     * 判成「互不遮蔽」⇒ 每个首次到达的包都造出一批假冲突。
     * 包里所有格共享同一个 `cur`，所以只需为「这一包」补一条。
     *
     * **按 carrier 惰性取**（`ctxsOf`）：合并只问候选格版本所属的 `(dev, seq)`，
     * 与「收到过多少个包」无关。本地全是基线格（`versions` 为空）时一个都不用取——
     * 那些格没有真实版本，因果判不出任何东西（远端赢、且不报冲突）。
     */
    if (opts.seen !== undefined && versions.size > 0) {
      settleWithSnapshot(localCells, incoming, pack.cur, opts.seen)
      settleWithSnapshot(localState, incomingState, pack.cur, opts.seen)
    }
    const carriers = new Map<string, { dev: string; seq: number }>()
    for (const c of [...localCells, ...localState]) {
      if (c.v.hlc.dev === '') continue // ANCIENT：基线格，没有真正的 carrier
      carriers.set(packId({ dev: c.v.hlc.dev, seq: c.v.seq }), { dev: c.v.hlc.dev, seq: c.v.seq })
    }
    for (const c of [...incoming, ...incomingState]) {
      carriers.set(packId({ dev: c.v.hlc.dev, seq: c.v.seq }), { dev: c.v.hlc.dev, seq: c.v.seq })
    }
    // 这一包自己与本轮已应用的包已经有 cur，不必再问簿记
    const asked = [...carriers.values()].filter(
      (p) =>
        !(p.dev === pack.dev && p.seq === pack.seq) &&
        !this.delta.packs.some((q) => q.dev === p.dev && q.seq === p.seq),
    )
    /**
     * **本地全是基线格时不查**（`versions.size === 0`）：
     * 每格只有一个真实候选（远端那一份），因果判不出也改不了结果；本地那份是
     * `ANCIENT`，按 HLC 必输、又已被 `baselineKeys` 排除在冲突之外。
     * 冷启动（1M 块 ≈ 1000 个分片）因此不需要逐片查历史 carrier。
     */
    const ctxs = asked.length > 0 && versions.size > 0 ? await this.book.ctxsOf(asked) : new Map<string, PackCtx>()

    // ctxOf 也要带上本轮已应用的包：同轮多包互不遮蔽时才不会漏判因果
    const ctxOf = (dev: string, seq: number): PackCtx | undefined => {
      if (dev === pack.dev && seq === pack.seq) return pack.cur
      const applied = this.delta.packs.find((p) => p.dev === dev && p.seq === seq)
      return applied ? applied.cur : ctxs.get(packId({ dev, seq }))
    }

    let stateChanged = false
    const stateConflicts = new Map<string, CellValue[]>()
    if (baseState !== undefined && incomingState.length > 0) {
      const stateMerged = mergeCells(localState, incomingState, ctxOf)
      const stateWinners = incomingState
        .map((c) => stateMerged.winners.get(c.key))
        .filter((c): c is CellValue => c !== undefined)
      const newConflicts: StateConflict[] = []
      for (const [key, losers] of stateMerged.conflicts) {
        if (!incomingState.some((c) => c.key === key)) continue
        if (baselineKeys.has(key)) continue
        const winner = stateMerged.winners.get(key)
        // 冲突记录自身不再产生「冲突的冲突」（与块 `#conflict:*` 同一条过滤）
        if (parseStateCellKey(key)?.field !== 'conflicts') {
          for (const loser of losers) {
            if (winner && winner === loser) continue
            if (winner && sameCellValue(key, winner.value, loser.value)) continue
            newConflicts.push(stateConflictOf(key, loser))
          }
        }
        const live = winner ? [winner, ...losers.filter((l) => l !== winner && !sameCellValue(key, winner.value, l.value))] : losers
        if (live.length > 1) stateConflicts.set(key, live)
      }
      let nextState = applyStateCells(baseState, stateWinners)
      if (newConflicts.length > 0) {
        nextState = { ...nextState, conflicts: mergeStateConflicts(nextState.conflicts, newConflicts) }
      }
      if (!sameValue(nextState, baseState)) {
        this.lib.applyLibraryState!(nextState)
        this.appliedDirty = true
        stateChanged = true
      }
      for (const c of incomingState) {
        const winner = stateMerged.winners.get(c.key)
        if (winner) {
          this.rememberVersion(c.key, winner.v)
          this.rememberHash(c.key, hashOfCell(c.key, winner.value))
        }
      }
    }

    const merged = mergeCells(localCells, incoming, ctxOf)
    const winners = incoming.map((c) => merged.winners.get(c.key)).filter((c): c is CellValue => c !== undefined)
    const realConflicts = new Map(stateConflicts)
    const candidates: { cell: CellValue; winner: CellValue; loser: CellValue }[] = []
    const checkIds = new Set<string>()
    for (const [key, versions] of merged.conflicts) {
      if (isConflictKey(key) || baselineKeys.has(key)) continue
      const winner = merged.winners.get(key)
      const id = blockIdOf(key)
      const block = id === null ? undefined : this.lib.lookup(id).block
      if (!block || !winner) continue
      const existing = new Set(localConflictTags(block))
      for (const loser of versions) {
        if (winner === loser || sameCellValue(key, winner.value, loser.value)) continue
        const cell = conflictCellOf(block.id, entryFrom(key, loser))
        // 同一输家有固定的冲突地址。原包晚到时，解决记录可能在当前包、本轮或更早的簿记中。
        if (merged.winners.has(cell.key) || existing.has(cell.key) || this.hashDelta.get(cell.key) === DELETED_CELL_HASH) continue
        checkIds.add(block.id)
        candidates.push({ cell, winner, loser })
      }
    }

    // 先查解决记录，再把赢家与输家一次应用。读取失败时不能只留下赢家。
    if (checkIds.size > 0) {
      const prior = await this.book.hashesOfBlocks([...checkIds])
      for (const { cell, winner, loser } of candidates) {
        if (prior.get(cell.key) === DELETED_CELL_HASH) continue
        winners.push(cell)
        const live = realConflicts.get(winner.key) ?? [winner]
        live.push(loser)
        realConflicts.set(winner.key, live)
      }
    }

    const { ops } = cellsToOps(winners, (id) => this.lib.lookup(id))
    if (ops.length > 0) {
      await this.lib.apply(ops)
      this.appliedDirty = true
    }
    for (const cell of winners) {
      this.rememberVersion(cell.key, cell.v)
      this.rememberHash(cell.key, hashOfCell(cell.key, cell.value))
    }

    // 库编排没有块 op；stateChanged 计 1 让调用方知道这一包改动了本地状态（刷新/落盘）
    return { ops: ops.length + (stateChanged ? 1 : 0), conflicts: realConflicts }
  }

  /* ------------------------------------------------------------ 快照与截断 */

  /**
   * **上传一份快照**（manifest ＋ 内容寻址分片）。
   *
   * ## 形状（推导见 `snapshot-v2.ts` 头注）
   *
   * **分片永远不跨 root**：root 是失效单位，一片装多个 root 会让每次快照按「每片几个
   * root」放大上传量。一个 root 按块数切成若干分片——正文编辑不改块数 ⇒ 分片边界稳定
   * ⇒ 内容寻址的分片名不变 ⇒ 只重传真正变了的那一片。
   *
   * ## 增量
   *
   * 脏 root 重建；干净 root 直接复制上一份**本设备** manifest 的分片名（不读、不序列化、
   * 不上传）。为什么必须是本设备的 manifest：别的设备的快照可能含本机还没拉到的格，
   * 复用它会把「本机没见过的状态」写进本机快照。
   *
   * ## 不变量
   *
   * - 分片内容确定：root 内结构序（父先于子），块不可拆（place 格不能与其它格分家）；
   * - 版本必须忠实：用簿记里的真实版本，只有从没同步过的格才用 `fallback`；
   * - 分片先写、manifest 最后写；不删日志（截断是单独一步）。
   */
  async snapshot(
    opts: {
      segmentBlocks?: number
      label?: string
      ack?: { dirtySeq?: number; finishFull?: boolean }
      onBlocks?: (hit: readonly Block[]) => void
    } = {},
  ): Promise<SnapshotResult> {
    const snap = await this.bookSnapshot()
    const seq = this.nextSeq
    /**
     * **「从没同步过的格」的版本：块自己的 `modified`**（墙钟毫秒）。
     *
     * 三条都必须满足，缺一条就是实测过的 bug：
     *
     * 1. **不能用 `ANCIENT`**（`{-1,-1,''}`，即「没有版本」的哨兵）：两台设备各自从
     *    同一份快照冷启动时，本地那份与入站那份都是 ANCIENT、HLC 完全相等、又没有
     *    carrier 可判因果 ⇒ `relation` 判「互不遮蔽」⇒ 每块造一条假冲突。实测 100 万块
     *    的冷启动里 80 万条，`fnv1a64` 占 **27% 的 CPU**；假冲突被「值相同」过滤掉，
     *    用户看不到，只拖慢启动。
     * 2. **不能用本轮的 HLC**：那会让每次快照给所有未同步格一个新版本，分片字节随之
     *    改变 ⇒ 内容寻址失效 ⇒ **每次快照重传整库**。
     * 3. **`seq` 必须是常量 0**：`seq` 参与格版本，取本轮快照序号会让每份快照的
     *    未同步格版本都变，与第 2 条同罪。
     *
     * `modified` 只在块真的被写过时变，且两台设备对同一块算出同一个值（它随格同步）。
     * `dev` 留空表示「这不是某个包的版本」——但有确定的墙钟，所以两个不同状态的格
     * 不会判成同一版本。
     */
    const fallbackOf = (block: Block): CellVersion => ({ hlc: { wall: block.modified, counter: 0, dev: '' }, seq: 0 })
    const cur = this.fullCursors(snap)
    const segmentBlocks = Math.max(1, opts.segmentBlocks ?? SEGMENT_TARGET_BLOCKS)
    // 空远端首拍跳过了 push。只有清单发布后才可用这批格判断下次编辑删掉了哪些属性。
    const baseline = opts.ack?.finishFull ? stageBaseline(this.book) : null
    let segmentsWritten = 0
    let totalCells = 0
    let totalBytes = 0

    const state = (await this.book.snapshotState?.()) ?? { roots: [], all: true }
    const dirty = new Set(state.roots)
    const prev = state.all ? null : await this.previousManifest()
    /**
     * **已知分片名只取上一份本设备 manifest 的分片**，不 LIST `segments/`。
     *
     * 为什么：LIST 是「边界成本绑库体量」的那一类动作（1M 库十万个对象、上百个
     * 请求、几十 MB 临时数组），换来的只是「跳过重传若干未变分片」。内容寻址意味着
     * 重复 PUT 同一份字节是幂等的（同名同内容），所以漏判只会多传一片，不会错。
     * 上一份 manifest 恰好就是「本机已经写过的分片」的精确集合。
     */
    const known = new Set<string>()
    for (const r of prev?.roots ?? []) for (const seg of r.p) known.add(`${SEGMENT_PREFIX}${seg.n}`)

    const bytesOfSegments = (segs: readonly SnapshotSegmentRef[]): number => {
      let n = 0
      for (const s of segs) n += s.z
      return n
    }

    /**
     * **两阶段写分片：先封（算名字、攒密文），再并发上传**。
     *
     * 串行上传的代价与分片数成正比：首份快照 4096 片 × 一次 RTT，就是几分钟的纯等待，
     * 而这段时间里 CPU 完全空转。并发让这段等待折叠成「分片数 / 并发度」。
     *
     * 分片名是内容寻址的，所以「同内容只传一次」可以**在封的阶段用集合去重**——
     * 同一个名字进 pending 只会有一次 PUT，与串行时的语义完全一致。
     *
     * 内存代价：pending 里是「本次真正要传」的密文，不是全库；已传过的同名分片
     * 一个字节都不留（只留名字）。
     */
    const pending = new Map<string, Uint8Array>()
    const sealSegment = async (parts: readonly string[]): Promise<{ name: string; bytes: number }> => {
      const plain = serializeEncodedSegment(parts)
      const sealed = await this.sealer.sealContent('blob', this.opts.epoch, plain)
      const name = `${SEGMENT_PREFIX}${sealed.name}`
      if (!known.has(name) && !pending.has(name)) pending.set(name, sealed.bytes)
      return { name: sealed.name, bytes: plain.length }
    }

    /** 把攒下的分片并发传上去（构建全部结束后调一次） */
    const flushSegments = async (): Promise<void> => {
      if (pending.size === 0) return
      const items: [string, Uint8Array][] = [...pending.entries()]
      const results = await mapBounded(items, SEGMENT_PUT_CONCURRENCY, ([name, bytes]) =>
        this.store.put(name, bytes),
      )
      const failed = results.find((r) => !r.ok)
      if (failed !== undefined && !failed.ok) throw failed.error
      for (const [name] of items) known.add(name)
      pending.clear()
    }

    /**
     * **一个 root 的分片装配器**：按块数切片，块不可拆。
     *
     * 流式：读到一块就追加、到块边界才 flush——峰值内存 O(一个分片)，不是 O(root)。
     * 边装边量字节（每格先编码、累加长度），不把候选分片整体序列化一遍。
     */
    const newRootSegments = () => {
      const segments: SnapshotSegmentRef[] = []
      let parts: string[] = []
      let bytes = SEGMENT_OVERHEAD
      let cells = 0
      let blocks = 0
      let rootCells = 0
      let rootBytes = 0
      const flush = async (): Promise<void> => {
        if (parts.length === 0) return
        const seg = await sealSegment(parts)
        segments.push({ n: seg.name, z: seg.bytes })
        rootCells += cells
        rootBytes += seg.bytes
        parts = []
        bytes = SEGMENT_OVERHEAD
        cells = 0
        blocks = 0
      }
      return {
        /** 一块的全部格（原子：绝不跨片） */
        async addBlock(cellList: readonly CellValue[]): Promise<void> {
          if (cellList.length === 0) return
          if (baseline) await baseline.add(cellList)
          const encoded = cellList.map(encodeCell)
          let add = 0
          for (const e of encoded) add += e.length
          // 块数到预算就换分片；块永远不拆（即使单块超过预算）
          if (blocks > 0 && blocks + 1 > segmentBlocks) await flush()
          // 格之间的逗号：分片里已有格时每格前一个；空分片时块内格之间
          const sep = parts.length > 0 ? encoded.length : encoded.length - 1
          for (const e of encoded) parts.push(e)
          bytes += add + sep
          cells += encoded.length
          blocks++
        },
        async finish(): Promise<{ segments: SnapshotSegmentRef[]; cells: number; bytes: number }> {
          await flush()
          return { segments, cells: rootCells, bytes: rootBytes }
        },
      }
    }

    /** 一批块 → 各自的格（版本只来自簿记，缺的才用 `fallback`） */
    /**
     * **一批块 → 各自的格**。版本表由调用方成批查好传进来（见窗口循环）。
     * 版本只来自簿记，缺的才用块自己的 `fallback`。
     */
    const cellsOfEntries = async (
      entries: readonly SyncBlockEntry[],
      versions: ReadonlyMap<string, CellVersion>,
    ): Promise<CellValue[][]> => {
      if (entries.length === 0) return []
      opts.onBlocks?.(entries.map((e) => e.block))
      const groups = entries.map((e) => cellsOfBlock(e.block, fallbackOf(e.block), undefined, undefined, e.place))
      return groups.map((g) =>
        g.map((c) => {
          const knownV = this.versionFor(c.key, versions)
          return knownV ? { ...c, v: knownV } : c
        }),
      )
    }

    /** 一个 root 的全部块（结构序：父先于子）流进它的分片装配器 */
    /** 读完一个 root 的所有页（结构序；父先于子） */
    const readRootEntries = async (id: string): Promise<SyncBlockEntry[]> => {
      const entries: SyncBlockEntry[] = []
      let after: string | null = null
      for (;;) {
        const page = await this.lib.rootPage!(id, after, SNAPSHOT_PAGE)
        for (const e of page.entries) entries.push(e)
        after = page.next
        if (after === null) break
      }
      return entries
    }

    /** 一个 root 已造好的格流进它的分片装配器（版本由窗口循环成批回填） */
    const buildRoot = async (
      id: string,
      groups: readonly CellValue[][],
      versions: ReadonlyMap<string, CellVersion>,
    ): Promise<SnapshotRootRef> => {
      const sink = newRootSegments()
      for (const g of groups) {
        await sink.addBlock(g.map((c) => {
          const knownV = this.versionFor(c.key, versions)
          return knownV ? { ...c, v: knownV } : c
        }))
      }
      const done = await sink.finish()
      return { i: id, p: done.segments, c: done.cells }
    }

    /** 只有分片预算没变的上一份 manifest 才能复用（预算变了分片边界全变） */
    const prevByRoot = new Map((prev !== null && prev.segmentBlocks === segmentBlocks ? prev.roots : []).map((r) => [r.i, r]))
    const roots: SnapshotRootRef[] = []

    if (this.lib.roots !== undefined && this.lib.rootPage !== undefined) {
      /**
       * **按窗口读页、攒格、查一次版本**。
       *
       * 逐页造格会让版本查询变成「页数 × 一次跨进程读」——1M 库是十万次，全在构建的
       * 串行路径上。这里一窗只读页（本地，便宜）、攒成一批、查一次版本，再造格。
       *
       * 干净 root 不进这一批：它们只复制分片名，一个版本都不用查。
       * 内存 O(窗口)，与库体量脱钩。
       */
      const allRoots = await this.lib.roots()
      const pending: { id: string; entries: SyncBlockEntry[] }[] = []
      const flushWindow = async (): Promise<void> => {
        if (pending.length === 0) return
        /**
         * 三步：**造格（纯 CPU，先把键拿全）→ 一次查版本（跨进程，一窗一次）→ 回填**。
         *
         * 造格比一次 IPC 便宜得多，所以「先造后查」比「先算键再查再造」更省：
         * 算键要把 `cellsOfBlock` 的判据抄一遍，而那是第二份真相源。
         */
        const built: { id: string; groups: CellValue[][] }[] = []
        const keys: string[] = []
        for (const p of pending) {
          const groups = await cellsOfEntries(p.entries, new Map())
          built.push({ id: p.id, groups })
          for (const g of groups) for (const c of g) keys.push(c.key)
        }
        const got = keys.length > 0 ? await this.book.versionsOf(keys) : new Map<string, CellVersion>()
        for (const { id, groups } of built) {
          const ref = await buildRoot(id, groups, got)
          roots.push(ref)
          totalCells += ref.c
          totalBytes += bytesOfSegments(ref.p)
          segmentsWritten += ref.p.length
        }
        pending.length = 0
      }
      for (const id of allRoots) {
        const old = baseline ? undefined : prevByRoot.get(id)
        if (old !== undefined && !dirty.has(id) && old.p.length > 0) {
          // 干净 root：只复制分片名（不读、不序列化、不上传）
          roots.push({ i: id, p: old.p.map((s) => ({ ...s })), c: old.c })
          totalCells += old.c
          totalBytes += bytesOfSegments(old.p)
          segmentsWritten += old.p.length
          continue
        }
        pending.push({ id, entries: await readRootEntries(id) })
        if (pending.length >= SNAPSHOT_VERSION_WINDOW) await flushWindow()
      }
      await flushWindow()
    } else {
      /**
       * **测试夹具**：没有「按 root 分页」的读面，退回单趟结构序扫描。
       * 内存 O(库)——生产装配永远给 `roots`／`rootPage`，走上面的路径。
       */
      const all: SyncBlockEntry[] = []
      let after: string | null = null
      do {
        const page = await this.lib.blockPage(after, SNAPSHOT_PAGE)
        all.push(...page.entries)
        after = page.next
      } while (after !== null)
      const groups: { id: string; entries: SyncBlockEntry[] }[] = []
      for (const e of all) {
        if (e.place.parent === null) groups.push({ id: e.block.id, entries: [e] })
        else if (groups.length === 0) throw new Error(`sync: snapshot order is not root-first (${e.block.id})`)
        else groups[groups.length - 1]!.entries.push(e)
      }
      /**
       * 夹具路径也按窗口批：造格 → 一次查版本 → 回填。
       * 与生产路径同一形状，否则「版本查询次数」在两边含义不同。
       */
      for (let w = 0; w < groups.length; w += SNAPSHOT_VERSION_WINDOW) {
        const window = groups.slice(w, w + SNAPSHOT_VERSION_WINDOW)
        const built: { id: string; groups: CellValue[][] }[] = []
        const keys: string[] = []
        for (const g of window) {
          const cellGroups = await cellsOfEntries(g.entries, new Map())
          built.push({ id: g.id, groups: cellGroups })
          for (const cg of cellGroups) for (const c of cg) keys.push(c.key)
        }
        const versions = keys.length > 0 ? await this.book.versionsOf(keys) : new Map<string, CellVersion>()
        for (const { id, groups: cellGroups } of built) {
          const ref = await buildRoot(id, cellGroups, versions)
          roots.push(ref)
          totalCells += ref.c
          totalBytes += bytesOfSegments(ref.p)
          segmentsWritten += ref.p.length
        }
      }
    }

    /**
     * **库编排事实做一片独立伪 root**：块分片按块数切，库编排只有十几格且
     * 与块无关；每次快照都重建它，内容没变时同名分片被 `known` 跳过（不上传）。
     * 不放进任何块分片，否则每次改布局都会重传那个块的整片。
     */
    if (this.lib.libraryState !== undefined) {
      const rawStateCells = cellsOfLibraryState(this.lib.libraryState())
      const stateVersions =
        rawStateCells.length > 0 ? await this.book.versionsOf(rawStateCells.map((c) => c.key)) : new Map<string, CellVersion>()
      const sink = newRootSegments()
      await sink.addBlock(rawStateCells.map((c) => ({
        key: c.key,
        value: c.value,
        v: this.versionFor(c.key, stateVersions) ?? STATE_SNAPSHOT_FALLBACK_VERSION,
      })))
      const done = await sink.finish()
      if (done.segments.length > 0) {
        const ref = { i: STATE_SNAPSHOT_ROOT, p: done.segments, c: done.cells }
        roots.push(ref)
        totalCells += ref.c
        totalBytes += bytesOfSegments(ref.p)
        segmentsWritten += ref.p.length
      }
    }

    /**
     * **先把分片全部传完，再写 manifest**：manifest 是提交记录，它引用的分片
     * 必须已经在远端。并发上传到这里统一收口，构建期间只攒不传。
     */
    await flushSegments()

    const allPurged = [...snap.purged()].sort()
    const purgePacks = [...snap.purgePacks()].sort((a, b) => (a.dev < b.dev ? -1 : a.dev > b.dev ? 1 : a.seq - b.seq))
    const manifest: SnapshotManifest = {
      f: SNAPSHOT_FORMAT,
      dev: this.opts.dev,
      seq,
      at: this.opts.now(),
      schema: this.opts.schema,
      cur,
      segmentBlocks,
      roots,
      totalCells,
      totalBytes,
      ...(allPurged.length > 0 ? { purged: allPurged } : {}),
      ...(purgePacks.length > 0 ? { purgePacks } : {}),
      ...(opts.label !== undefined && opts.label !== '' ? { label: opts.label } : {}),
    }
    const plain = serializeManifest(manifest)
    const sealed = await this.sealer.sealUnique('snapshot', this.opts.epoch, this.opts.dev, seq, plain)
    const name = manifestName(this.opts.dev, seq)
    const checkpoint = baseline && !manifest.label
      ? initialSnapshotCheckpoint({ name, digest: await sha256Hex(sealed.bytes), token: baseline.token, offset: totalCells })
      : undefined
    const batch = await baseline?.finish(totalCells, checkpoint)
    await this.store.put(name, sealed.bytes)
    // 远端已经占用了这个名字。本地确认失败时重试必须换号，确认本身不能留给下一次普通提交。
    this.nextSeq = seq + 1
    await this.commit({
      logBytes: 0,
      ownSeq: seq,
      snapshotDone: true,
      ...(opts.ack?.dirtySeq !== undefined ? { dirtyAck: opts.ack.dirtySeq } : {}),
      ...(batch ? { finishFull: true, baseline: { kind: 'adopt', ...batch, checkpoint } } : {}),
    })
    this.logBytesSinceSnapshot = 0
    return { name, segments: segmentsWritten, cells: totalCells, bytes: totalBytes }
  }

  /**
   * **列远端已有的快照**（新 → 旧）：manifest 的名字、时刻、标签与体量。
   *
   * 只读 manifest（几十 KB），不碰分片与包——用户点开「快照」不该触发一次 1GB 下载。
   * 解不开/坏 manifest 跳过：它不能用于恢复，列出来只会让用户选到一条死路。
   */
  async snapshots(): Promise<SnapshotInfo[]> {
    const out: SnapshotInfo[] = []
    for (const name of await this.store.list('snapshots/')) {
      const m = await this.manifestAt(name)
      if (!m) continue
      out.push({
        name,
        dev: m.dev,
        seq: m.seq,
        at: m.at,
        label: typeof m.label === 'string' && m.label !== '' ? m.label : null,
        cells: m.totalCells,
        bytes: m.totalBytes,
        segments: m.roots.reduce((n, r) => n + r.p.length, 0),
      })
    }
    return out.sort((a, b) => b.at - a.at)
  }

  /**
   * **删掉一份快照的 manifest**（用户显式动作）。
   *
   * 只删 manifest，不删分片：分片是内容寻址的，且别的快照可能引用同一份分片。
   * 没有 manifest 的分片只是垃圾，由分片 GC（可达集）统一收——在这里逐个删
   * 会把「另一份快照还引用着它」的那一份拆坏，而那要读所有 manifest 才算得清。
   *
   * 删完这份快照就不再是基线：它不再覆盖任何日志包（截断会保守地保留），
   * 也不再参与冷启动选最新。名字不合法 ⇒ 抛错（调用方的名字来自列表，不该走到这）。
   */
  async deleteSnapshot(name: string): Promise<{ name: string }> {
    if (parseManifestName(name) === null) throw new Error(`sync: not a snapshot manifest (${name})`)
    await this.store.delete(name)
    return { name }
  }

  /** 本设备上一份 v2 manifest（增量快照的复用基；没有 ⇒ 全量） */
  private async previousManifest(): Promise<SnapshotManifest | null> {
    return this.latestIn(`snapshots/${this.opts.dev}/`)
  }

  /** 读一份 manifest（名字已校验）；不存在／解不开 ⇒ `null` */
  private async manifestAt(name: string, digest?: string): Promise<SnapshotManifest | null> {
    const parsed = parseManifestName(name)
    if (!parsed) return null
    const bytes = await this.store.get(name)
    if (!bytes || (digest !== undefined && await sha256Hex(bytes) !== digest)) return null
    const plain = await this.sealer.openUnique('snapshot', this.opts.epoch, bytes, parsed.dev, parsed.seq)
    return plain ? parseManifest(plain) : null
  }

  /**
   * **某个前缀下最新的一份 manifest**。
   *
   * 名字是 `snapshots/<dev>/<seq 零填充>/manifest`：字典序最后＝最新 seq。
   * 只读这一份，不读全部历史——快照多了不该让冷启动或增量快照变慢。
   */
  private async latestIn(prefix: string): Promise<SnapshotManifest | null> {
    const names = (await this.store.list(prefix)).filter((n) => parseManifestName(n) !== null)
    const name = names[names.length - 1]
    if (name === undefined) return null
    return this.manifestAt(name)
  }

  /**
   * **每台设备的最新 manifest**（冷启动按 `at` 挑最新的那份）。
   *
   * 一台设备的历史是 `snapshots/<dev>/<seq>/manifest`，字典序最后＝最新 seq；
   * 只读这一份，不读该设备的全部历史（快照多了不该让冷启动变慢）。
   */
  private async latestManifests(): Promise<SnapshotManifest[]> {
    const out: SnapshotManifest[] = []
    for (const prefix of await this.store.listPrefixes('snapshots/')) {
      const m = await this.latestIn(prefix)
      if (m) out.push(m)
    }
    return out
  }

  /** 全量入口先看远端是否为空。首拍在途时只取本机的暂存格，绝不回写用户内容。 */
  async prepareFullPush(after: string | null): Promise<{ emptyRemote: boolean; fullAfter: string | null }> {
    const checkpoint = parseInitialSnapshotCheckpoint(after)
    const [logs, snapshots] = await Promise.all([this.store.listPrefixes('logs/'), this.store.list('snapshots/')])
    let emptyRemote = logs.length === 0
    let latestOwn = 0
    for (const name of snapshots) {
      const parsed = parseManifestName(name)
      if (!parsed) continue
      emptyRemote = false
      if (parsed.dev === this.opts.dev) latestOwn = Math.max(latestOwn, parsed.seq)
    }
    // 清单与日志共用序号。即使清单已删，读过它的设备也会跳过同序号的新日志。
    const slot = checkpoint && parseManifestName(checkpoint.name)
    const mine = slot?.dev === this.opts.dev ? slot.seq : 0
    this.nextSeq = Math.max(this.nextSeq, latestOwn + 1, mine + 1)
    const plan = { emptyRemote, fullAfter: checkpoint ? null : after }
    if (!checkpoint || !mine || after === null) return plan
    if (checkpoint.after === undefined) {
      const snap = await this.bookSnapshot()
      if (mine !== snap.ownSeq() + 1 || latestOwn > mine) return plan
      let covered = false
      if (snapshots.includes(checkpoint.name)) {
        if (logs.includes(this.prefixOf(this.opts.dev))) return plan
        const m = await this.manifestAt(checkpoint.name, checkpoint.digest)
        const before = mine > 1 ? { ...snap.cursors(), [this.opts.dev]: mine - 1 } : snap.cursors()
        if (!m || m.dev !== this.opts.dev || m.seq !== mine || m.label !== undefined || !sameValue(m.cur, before)) return plan
        if (m.schema > this.opts.schema) throw new Error(`sync: remote snapshot requires newer schema (${m.schema} > ${this.opts.schema})`)
        let cells = 0
        for await (const window of this.segmentWindows(m)) for (const part of window) cells += part.cells.length
        if (cells !== checkpoint.offset) throw new Error('sync: incomplete snapshot baseline')
        covered = true
      } else if (snapshots.length) {
        const latest = await this.latestManifests()
        covered = latest.some((m) => (m.cur[this.opts.dev] ?? 0) >= mine)
      }
      if (covered) {
        const { token, offset } = checkpoint
        await this.commit({ ownSeq: mine, baseline: { kind: 'recover', token, offset, checkpoint: after } })
        return { emptyRemote: false, fullAfter: '' }
      }
    }
    // 没有快照兜底，冷启动要一整份日志；已读过首拍的设备还需要其中的删除格。
    this.rebuild = checkpoint
    return { emptyRemote: false, fullAfter: checkpoint.after ?? '' }
  }

  /**
   * **冷启动**：拉最新的快照（manifest ＋ 分片）应用，再补各设备的尾巴。
   *
   * 快照按 `at` 选（名字按设备分目录，字典序最大的 dev 可能是一台慢机器的旧快照）。
   * 分片必须完整：缺片／解不开 ⇒ 抛错，让这一轮失败可见——半份快照不能当基线。
   *
   * `opts.name` 指定某一份 manifest（**恢复即 fork**：新库从用户选的那一时刻起）。
   * 指定的 manifest 不存在 ⇒ 抛错，不回退到最新——「恢复成功」不能变成一个别的状态。
   *
   * ⚠️ **快照应用之后必须记下每格版本**（`applyPack` 已经做了）——否则本地格
   * 全都没有版本，下一次合并会把整库当成「极旧」再覆盖一遍。
   */
  async bootstrap(opts: { name?: string; tail?: boolean } = {}): Promise<{ snapshot: boolean; packs: number; ops: number; remotePacks: number }> {
    let chosen: SnapshotManifest | null = null
    if (opts.name !== undefined) {
      chosen = await this.manifestAt(opts.name)
      // 指定了却不在了：不回退到「最新」——那会让「恢复成功」悄悄变成另一个状态
      if (!chosen) throw new Error(`sync: snapshot not found (${opts.name})`)
    } else {
      for (const m of await this.latestManifests()) if (chosen === null || m.at > chosen.at) chosen = m
    }
    const ops = chosen !== null ? await this.applySnapshot(chosen) : 0

    // 恢复到某一刻：快照之后的改动正是用户不要的
    if (opts.tail === false) return { snapshot: chosen !== null, packs: 0, ops, remotePacks: 0 }
    // 本地刚清空：自己设备的旧包正是要拉的内容，不能跳过
    const tail = await this.pull({ includeOwn: true })
    // 远端到底有没有内容：join 判据要用它区分「空桶首次」与「有内容却拉不到」
    const remotePacks = (await this.store.listPrefixes('logs/')).filter((p) => deviceOfLogPrefix(p) !== null).length
    return { snapshot: chosen !== null, packs: tail.packs, ops: ops + tail.ops, remotePacks }
  }

  private async *segmentWindows(m: SnapshotManifest): AsyncGenerator<SnapshotSegment[]> {
    /**
     * **取分片并发、应用按序**。
     *
     * 一个分片冷启动的成本有三段，彼此不依赖：网络 GET、解密、`parseSegment`（CPU），
     * 以及按本地簿记查版本（IPC）。串着跑时三段互相等待，1M 库就是 10 万个往返
     * 首尾相接；并行取分片只让「应用」保持顺序（父先于子，且 `applyPack` 改本地
     * 状态，本来就不能并发）。
     *
     * **窗口按字节封顶，不按分片数**：分片体量由「一片装几块」决定（约 0.3–1MB），
     * 按个数封顶会让窗口内存随分片大小漂（16 × 1MB 还行，100 片就爆）。
     * 用 manifest 里每个分片自己的字节数（`p[].z`）累加到 `BOOTSTRAP_BYTES`
     * 为止，峰值内存就与分片大小无关。
     *
     * ⚠️ **必须是每片的字节，不能拿 root 总量冒充**：一个 root 拆 n 片时，
     * 用总量会让它被记成 n 倍体量，窗口只剩 1/n 的并行度。
     *
     * 分片序**就是**应用序：按 manifest 摊平后切窗口，不重排。
     */
    const segments: SnapshotSegmentRef[] = []
    for (const root of m.roots) for (const seg of root.p) segments.push(seg)
    for (let i = 0; i < segments.length; ) {
      const window: string[] = []
      let bytes = 0
      while (i < segments.length && (window.length === 0 || bytes + segments[i]!.z <= BOOTSTRAP_BYTES)) {
        window.push(segments[i]!.n)
        bytes += segments[i]!.z
        i++
      }
      /**
       * 只做只读的取/解密/解析；任何一个分片坏掉都让整轮失败（半份快照不是基线）。
       *
       * **窗口按字节封顶只保住了内存，没保住限流**：分片可以小到几 KB，8MB 窗口于是
       * 可能装下上千个分片，`Promise.all` 会同时打出去——对象存储按请求数限流，
       * 结果是一片 503，重试层再把时间花在退避上。所以请求数另有一个上限，
       * 与字节窗口互相独立：字节管峰值内存，个数管对端压力。
       */
      const loaded = await mapBoundedStrict(window, BOOTSTRAP_CONCURRENCY, async (segmentName) => {
        const bytes = await this.store.get(`${SEGMENT_PREFIX}${segmentName}`)
        if (!bytes) throw new Error(`sync: snapshot segment missing (${segmentName})`)
        const plain = await this.sealer.openContent('blob', this.opts.epoch, bytes, segmentName)
        const segment = plain ? parseSegment(plain) : null
        if (!segment) throw new Error(`sync: snapshot segment unreadable (${segmentName})`)
        return segment
      })
      yield loaded
    }
  }

  /** **把一份快照合并进本地**（冷启动与补缺口共用），返回应用了多少条 op */
  private async applySnapshot(m: SnapshotManifest): Promise<number> {
    let ops = 0
    // 合并前我见过谁的哪一包：本地已有的格和快照对账时要用（见 `settleWithSnapshot`）
    const seen = mergeCtx((await this.bookSnapshot()).cursors(), this.delta.cursors ?? {})
    if (m.schema > this.opts.schema) {
      throw new Error(`sync: remote snapshot requires newer schema (${m.schema} > ${this.opts.schema})`)
    }
    /**
     * **快照清单带全量墓碑**：先把它落成 op（含本地后代级联），再读分片。
     * 分片里的格若挂在已终结的父下，`filterPurgedCells` 会挡掉。
     */
    if (m.purged !== undefined && m.purged.length > 0) {
      await this.applyIncomingPurge(m.purged)
      this.delta.purged = [...new Set([...(this.delta.purged ?? []), ...m.purged])]
    }
    if (m.purgePacks !== undefined && m.purgePacks.length > 0) {
      this.delta.purgePacks = [...(this.delta.purgePacks ?? []), ...m.purgePacks]
    }
    for await (const loaded of this.segmentWindows(m)) {
      /**
       * **版本查询按窗口批量**，不按分片。
       *
       * 每片一次 `versionsOf` 在生产是**一次跨进程 DB 查询**：10 万片就是 10 万次
       * IPC 往返，而每次只问几十个键。窗口内一次问一批，成本降一个量级，
       * 且与分片数脱钩（同一条纪律：边界成本不随库体量线性涨）。
       *
       * 传**整个窗口**的版本表给每个分片是安全的：`applyPack` 按 key 取，
       * 而且本轮已写进 `versionDelta` 的版本优先级更高（`??` 左侧），不会读到旧值。
       */
      const windowKeys: string[] = []
      for (const segment of loaded) for (const c of segment.cells) windowKeys.push(c.key)
      const windowVersions = windowKeys.length > 0 ? await this.book.versionsOf(windowKeys) : new Map<string, CellVersion>()
      // 应用必须按 manifest 序：块不可拆且父先于子
      for (const segment of loaded) {
        const pack: Pack = {
          f: PACK_FORMAT,
          dev: m.dev,
          seq: m.seq,
          cur: m.cur,
          cells: segment.cells,
          schema: m.schema,
          at: m.at,
        }
        ops += (await this.applyPack(pack, false, windowVersions, { recordCtx: false, seen })).ops
      }
    }
    /**
     * **先落盘、再写起始游标**：manifest 的 `cur` 一旦写进簿记，pull 就会跳过
     * 它覆盖的旧包；若这时快照的格还没落盘，崩溃后重开就是「游标说看过、盘上没有」。
     */
    const saved = await this.lib.flush()
    if (!saved) throw new Error('sync: local save failed; snapshot cursors not advanced')
    this.appliedDirty = false
    const merged = mergeCtx(this.delta.cursors ?? {}, m.cur)
    // 快照序号本身也是这一设备消费掉的槽位；不记进游标，下一轮会把同一份快照判成缺口再拉一遍
    this.delta.cursors = { ...merged, [m.dev]: Math.max(merged[m.dev] ?? 0, m.seq) }
    await this.commit()
    return ops
  }

  /**
   * **回收旧的自动快照、截断已被覆盖的包、回收不可达的分片**（一趟扫描）。
   *
   * ## 为什么合成一个方法
   *
   * 三件事都需要「所有 manifest 的清单＋覆盖证据＋分片引用集」。分开做就要把每份
   * manifest 各 GET + 解密一遍：截断一遍、保留决策一遍、引用集一遍。manifest 是
   * O(root) 的（100k root ≈ 7.5MB/份），三遍是数 GB 的读放大。这里只读一遍，
   * 三件事共用同一次解析结果。
   *
   * ## 顺序是判据的一部分
   *
   * ① **先删过期的自动快照**（每设备留 `KEEP_SNAPSHOTS_PER_DEVICE` 份；手动永久）；
   * ② **再截断**：覆盖证明只取「留下来的 ＋ 过宽限期的」快照；
   * ③ **最后收分片**：引用集只算留下来的 manifest。
   *
   * ⚠️ **只做 ③ 是死代码**：manifest 不去重，每份都钉住自己的分片，「不被引用」
   * 永远为假。必须先有 ① 才谈得上回收。
   *
   * ## 删旧 manifest 的安全性
   *
   * - **覆盖证据**：`cur` 是「我见过这些包」的向量，每设备只增不减。留下的每设备
   *   最新那份 ⊇ 任何被删的旧份的水位。某设备的水位只出现在被删份里 ⇒ 它那几个包
   *   **不再被截断**（留垃圾，不丢数据）——保守方向。
   * - **墓碑保护**：`purgePacks` 来自库内全表查询，每份快照都带**全集**，
   *   删旧份不会让任何含墓碑的包失去保护。
   * - **并发**：宽限期挡住「对端正在读这份 manifest 做冷启动」。
   *
   * ## 读面
   *
   * manifest 只读不解分片；分片候选来自 `listWithTime`（`LastModified`），不下载。
   * 旧宿主没有它 ⇒ 不删分片，但 manifest 保留期与截断照做。
   */
  async collect(opts: { graceMs: number; keepPerDevice?: number }): Promise<{
    deleted: string[]
    expired: string[]
    segments: string[]
    scanned: number
    referenced: number
  }> {
    const now = this.opts.now()
    const keepPerDevice = opts.keepPerDevice ?? KEEP_SNAPSHOTS_PER_DEVICE

    // ── 一趟：每份 manifest 只 GET + 解密一次
    const ages: SnapshotAge[] = []
    const manifests: {
      name: string
      dev: string
      seq: number
      at: number
      cur: PackCtx
      purgePacks: { dev: string; seq: number }[]
      segments: string[]
    }[] = []
    for (const name of await this.store.list('snapshots/')) {
      const m = await this.manifestAt(name)
      if (!m) continue
      const segments: string[] = []
      for (const root of m.roots) for (const seg of root.p) segments.push(seg.n)
      manifests.push({ name, dev: m.dev, seq: m.seq, at: m.at, cur: m.cur, purgePacks: m.purgePacks ?? [], segments })
      ages.push({ name, at: m.at, label: typeof m.label === 'string' && m.label !== '' ? m.label : null })
    }

    // ① 过期的自动快照（手动命名永久）
    const expired = expiredSnapshots(ages, { now, keepPerDevice, graceMs: opts.graceMs })
    if (expired.length > 0) await this.store.deleteMany(expired)
    const gone = new Set(expired)
    const kept = manifests.filter((m) => !gone.has(m.name))

    // ② 截断：覆盖证据只取留下来的、且过宽限期的快照
    const snap = await this.bookSnapshot()
    const keepPacks = new Set(snap.purgePacks().map(packId))
    for (const m of kept) for (const k of m.purgePacks) keepPacks.add(packId(k))
    const aged = kept.filter((m) =>
      snapshotAged({ dev: m.dev, seq: m.seq, cur: m.cur, at: m.at }, { now, graceMs: opts.graceMs }),
    )
    const deleted: string[] = []
    if (aged.length > 0) {
      const merged = mergeCoverage(aged.map((m) => ({ dev: m.dev, seq: m.seq, cur: m.cur, at: m.at })))
      for (const prefix of await this.store.listPrefixes('logs/')) {
        const dev = deviceOfLogPrefix(prefix)
        if (dev === null) continue
        const cur = merged[dev] ?? 0
        if (cur <= 0) continue
        const names = await this.store.list(prefix)
        const doomed = names.filter((n) => {
          const p = parsePackName(n)
          return p !== null && p.dev === dev && p.seq <= cur && !keepPacks.has(packId(p))
        })
        for (let i = 0; i < doomed.length; i += DELETE_BATCH) {
          const batch = doomed.slice(i, i + DELETE_BATCH)
          await this.store.deleteMany(batch)
          deleted.push(...batch)
        }
      }
    }

    // ③ 分片：引用集 = 留下来的 manifest 的分片并集
    if (this.store.listWithTime === undefined) {
      return { deleted, expired, segments: [], scanned: 0, referenced: 0 }
    }
    const referenced = new Set<string>()
    for (const m of kept) for (const n of m.segments) referenced.add(n)
    const stored: StoredSegment[] = []
    for (const e of await this.store.listWithTime('segments/')) {
      const name = e.name.startsWith(SEGMENT_PREFIX) ? e.name.slice(SEGMENT_PREFIX.length) : e.name
      if (name !== '') stored.push({ name, at: e.at })
    }
    const doomed = unreachableSegments(stored, referenced, { now, graceMs: opts.graceMs })
    const segments: string[] = []
    for (let i = 0; i < doomed.length; i += DELETE_BATCH) {
      const batch = doomed.slice(i, i + DELETE_BATCH).map((n) => `${SEGMENT_PREFIX}${n}`)
      await this.store.deleteMany(batch)
      segments.push(...batch)
    }
    return { deleted, expired, segments, scanned: stored.length, referenced: referenced.size }
  }
}

/**
 * 「同步层从没见过这一格」的版本：极早的墙钟、负计数、空设备名。
 *
 * 用负计数而不是 0：任何真实 HLC 的 `counter` 都 ≥ 0，所以 `ANCIENT` 严格早于
 * 任何真实版本，且同墙钟时也输——这是「本地这份是旧状态」的物化。
 */
const ANCIENT: CellVersion = { hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }

/**
 * **快照分片的对象前缀**。
 *
 * 与资产块（`chunks/`）、资产清单（`assets/`）分开：一个前缀一个家族，各自的
 * LIST 只看见自己的对象——资产去重列 `chunks/` 时不会顺带列出全库快照分片。
 */
const SEGMENT_PREFIX = 'segments/'

/**
 * **每台设备保留几份自动快照**（手动命名的永久保留）。
 *
 * 一份 manifest 是 O(root 数)（20k root ≈ 1.5MB、100k ≈ 7.5MB），所以保留量必须按
 * **份数**定而不是按天数——否则 manifest 总量随库增长无界。2 是下限：一份做冷启动
 * 基线，另一份迟早过宽限期，截断才有覆盖证据。
 */
const KEEP_SNAPSHOTS_PER_DEVICE = 2

/** 快照读面的每页块数（`rootPage` 的 limit）；与首同步一致 */
const SNAPSHOT_PAGE = 500
const BASELINE_BATCH_CELLS = 4096

/**
 * **构建快照时一批查多少个 root 的版本**。取 32：一窗的键数（生产每 root 十几块、
 * 每块 2-4 格）约几千，一次跨进程查得动；再大就把单次请求撑肥了。
 */
const SNAPSHOT_VERSION_WINDOW = 32

/**
 * **快照分片的上传并发度**。取 8：与资产下载同档，写比读保守但快照分片较大
 * （每个 0.3-1MB），8 个在飞 ≈ 8MB 未确认，对端与内存都可接受。
 */
const SEGMENT_PUT_CONCURRENCY = 8

/**
 * **冷启动一个并行窗口的字节上限**（取完一块、按序应用一块）。
 *
 * 分片之间没有依赖，并行度直接决定新设备的等待时间；窗口同时决定峰值内存
 * （窗口内每个分片的字节都要在场）。8MB 在 1MB 分片上是 8 个、在 0.3MB 分片上是
 * 26 个，两种分布下峰值都封在 ~8MB 明文（加上解压/对象开销仍远低于一个分片预算）。
 */
const BOOTSTRAP_BYTES = 8 * 1024 * 1024

/**
 * **冷启动同时在飞的分片请求数**。
 *
 * 冷启动的真实耗时是「分片数 × RTT / 并发度」——1M 库十万片，RTT 30ms 时：
 * 并发 8 要六分钟，并发 32 降到一分半。压缩让每片只有几 KB，所以带宽不是瓶颈，
 * 请求数与并发度才是。
 *
 * 取 32：约 1000 req/s，远低于对象存储的单前缀限流（数千/秒）；带宽约 4MB/s，
 * 普通宽带打得动。再高收益递减，而撞限流会让重试层空转。
 */
const BOOTSTRAP_CONCURRENCY = 32

/**
 * **一轮 pull 里同时在飞的包数**。取 8：与冷启动同档。
 * 包比快照分片小（一个包是「一轮改动」的格），8 个在飞的字节量很小。
 */
const PULL_CONCURRENCY = 8

/**
 * **缺口最多等多久**（按缺口后面那一包的写入时刻算）。
 *
 * 网盘送文件会乱序，但不会差三天；再等不到多半是那个文件坏了。放过它、继续往下走，
 * 好过让一台设备的全部改动从此停在这里。
 */
const GAP_WAIT_MS = 3 * 24 * 60 * 60 * 1000

/**
 * **日志里的缺口是哪一种**（一轮 pull 共用一份；没有缺口时一次请求都不发）。
 *
 * - `none`    那个序号被快照占了，本来就没有日志包；
 * - `covered` 包已经被快照替掉、从远端删了（这台设备很久没同步）⇒ 去合并那份快照；
 * - `late`    两样都不是 ⇒ 还没送到，等下一轮。
 */
class LogGaps {
  private readonly store: RemoteStore
  private readonly latest: () => Promise<SnapshotManifest[]>
  private manifests: Promise<SnapshotManifest[]> | null = null

  constructor(store: RemoteStore, latest: () => Promise<SnapshotManifest[]>) {
    this.store = store
    this.latest = latest
  }

  /** `exact` ＝ `missing` 那一包确实存在过（写的人自己说的），不用再猜是不是快照占的号 */
  async why(dev: string, at: number, missing: number, exact: boolean): Promise<'none' | 'covered' | 'late'> {
    if (!exact) {
      const taken = new Set((await this.store.list(`snapshots/${dev}/`)).map((n) => parseManifestName(n)?.seq))
      let hole = false
      for (let seq = at + 1; seq <= missing && !hole; seq++) hole = !taken.has(seq)
      // 从没见过这台设备时不算：第一份快照是基线，它的内容不在任何日志包里
      if (!hole && at > 0) return 'none'
    }
    return (await this.covering(dev, missing)) !== null ? 'covered' : 'late'
  }

  /** 覆盖到 `seq` 的那份快照；几份都够 ⇒ 取水位最高的 */
  async covering(dev: string, seq: number): Promise<SnapshotManifest | null> {
    this.manifests ??= this.latest()
    let best: SnapshotManifest | null = null
    const reach = (m: SnapshotManifest): number => (m.dev === dev ? Math.max(m.seq, m.cur[dev] ?? 0) : (m.cur[dev] ?? 0))
    for (const m of await this.manifests) {
      if (reach(m) >= Math.max(1, seq) && (best === null || reach(m) > reach(best))) best = m
    }
    return best
  }
}

/** 截断时单个 `DeleteObjects` 请求的上限（S3 协议固定 1000） */
const DELETE_BATCH = 1000

/** 包的存储名 → `{dev, seq}`；不是包名 ⇒ `null` */
export function parsePackName(name: string): { dev: string; seq: number } | null {
  const m = /^logs\/([^/]+)\/(\d{12})$/.exec(name)
  if (!m) return null
  const seq = Number(m[2])
  if (!Number.isInteger(seq) || seq < 1) return null
  return { dev: m[1]!, seq }
}

/** 设备前缀（`logs/<dev>/`）→ 设备 id；不是这一层 ⇒ `null` */
function deviceOfLogPrefix(prefix: string): string | null {
  const m = /^logs\/([^/]+)\/$/.exec(prefix)
  return m ? m[1]! : null
}

/** 一块上已有的冲突格地址（去重用；坏项跳过） */
function localConflictTags(b: Block): string[] {
  const out: string[] = []
  for (const e of entriesOf(b)) out.push(conflictCellKey(b.id, e))
  return out
}

/** 格地址 → 块 id */
/**
 * **一个包会碰到的本地块**（预取的 id 集合）。
 *
 * 不只有格里直接出现的块：`#place` 的 `parent` 也要——一个**新块**的父可能不在包里
 * （父没变），而 `applyOps` 落位时找不到父会抛 `missing parent`。把父也装进来，
 * `cellsToOps` 的 genesis 与 `placeAt` 才都能落地。
 */
function idsTouchedByPack(pack: Pack): string[] {
  const ids = new Set<string>()
  for (const c of pack.cells) {
    const id = blockIdOf(c.key)
    if (id !== null) ids.add(id)
    if (c.key.endsWith('#place')) {
      const parent = (c.value as PlaceValue | undefined)?.parent
      if (typeof parent === 'string' && parent !== '') ids.add(parent)
    }
  }
  return [...ids]
}

function parsePack(plain: Uint8Array): Pack | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(plain)) as unknown
    if (v === null || typeof v !== 'object') return null
    const p = v as Pack
    if (p.f !== PACK_FORMAT || typeof p.dev !== 'string' || !Array.isArray(p.cells)) return null
    // 墓碑：形状坏当没有（不让坏字段炸整轮）；去重排序保证同一包的解释确定
    const purged = Array.isArray(p.purged)
      ? [...new Set(p.purged.filter((x): x is string => typeof x === 'string' && x !== ''))].sort()
      : []
    if (purged.length > 0) p.purged = purged
    else delete p.purged
    return p
  } catch {
    return null
  }
}

/** 供断言用：两个游标向量的合并（`push` 之后本地游标怎么走） */
export { mergeCtx }
