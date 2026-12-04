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
import type { Op } from '../kb/types.ts'
import type { CellValue, CellVersion, Hlc } from './cells.ts'
import { cellValueHash, parseElemKey } from './cells.ts'
import type { HlcState } from './hlc.ts'
import { blockIdOf, cellsOfBlock, mergeCtx, PACK_FORMAT, type BlockPlace, type Pack, type PlaceValue } from './pack.ts'
import { mergeCells, type PackCtx } from './merge.ts'
import { conflictCellKey, conflictCellOf, entryFrom, entriesOf, isConflictKey, sameValue } from './conflicts.ts'
import { cellsToOps, type LocalBlock } from './translate.ts'
import { coveredBy, mergeCoverage, type PackCoord, type SnapshotCoverage } from './snapshot.ts'
import {
  manifestName,
  PAGE_TARGET_CELLS,
  parseManifest,
  parseManifestName,
  parsePage,
  serializeManifest,
  serializePage,
  SNAPSHOT_FORMAT,
  type SnapshotManifest,
  type SnapshotRoot,
} from './snapshot-v2.ts'

/* ------------------------------------------------------------ 端口 */

/** **哑存储**：三个动作，不认识内容。S3 / 内存 / 文件系统都长这样。 */
export interface RemoteStore {
  put(name: string, bytes: Uint8Array): Promise<void>
  get(name: string): Promise<Uint8Array | undefined>
  /** 按前缀列名字（字典序；S3 的 `ListObjectsV2` 同形） */
  list(prefix: string): Promise<string[]>
  /**
   * 删一个对象（GC 用）。
   *
   * 为什么它属于「哑存储」的必备面：日志截断是**客户端**的活（E2EE 下服务器
   * 算不出可达性），所以客户端必须能删。S3 的 `DeleteObject` 同形。
   * 删一个不存在的对象必须**成功**（幂等）——GC 会重删，那不是错误。
   */
  delete(name: string): Promise<void>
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
   * **读「小半份」**：包游标向量、水位、HLC、自上次快照以来的包字节。
   *
   * 格版本与值哈希不在这里：它们按「本轮碰到的格」读（`versionsOf`／`hashesOfBlocks`）。
   * 整表读在 10 万块时是 60 万行——读面换掉的第一件事。
   */
  load(): Promise<BookkeepingSnapshot>
  /** **一批格的本地版本**（pull 合并前按包取；从没应用过 ⇒ 不在结果里） */
  versionsOf(keys: readonly string[]): Promise<Map<string, CellVersion>>
  /**
   * **一批块的值哈希**（push 的删除判据，按块前缀范围取）。
   *
   * 删除不需要写路径记录格地址：某格记过哈希、这一轮本块的格集合里却没有它 ⇒ 删了。
   */
  hashesOfBlocks(ids: readonly string[]): Promise<Map<string, string>>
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
   * 保证不会拿旧页拼出一份不完整的快照。
   */
  snapshotState?(): Promise<{ roots: readonly string[]; all: boolean }>
}

/** 簿记的只读快照（纯内存；合并全靠它，不再跨进程） */
export interface BookkeepingSnapshot {
  /** 某个包的游标向量；`undefined` ＝ 没收到过（合并按「没看到」处理） */
  ctxOf(dev: string, seq: number): PackCtx | undefined
  /** 我已应用到哪个水位（每设备最大 seq） */
  cursors(): PackCtx
  /** 本设备已写出的最大包序号；引擎每轮新建时从它接上 */
  ownSeq(): number
  /** 本设备的 HLC 水位；重启后从它接上，慢时钟设备才不会永远判输 */
  hlc(): HlcState
  /** 自上次快照以来推出去的明文包字节（跨引擎实例；`shouldSnapshot` 的输入） */
  logBytes(): number
}

/** 一轮同步要写回的增量（与快照的形状对称：只有新增/变化） */
export interface BookkeepingDelta {
  /** 这一轮收到的包：`(dev, seq) → cur` */
  packs: { dev: string; seq: number; cur: PackCtx }[]
  /** 这一轮变过的格：`cellKey → 新版本` */
  versions: { key: string; v: CellVersion }[]
  /** 这一轮发出的格的值哈希：`cellKey → hash`（push 后写回，供下轮跳过未变的格） */
  valueHashes: { key: string; hash: string }[]
  /** 本轮 tick 后的 HLC 水位；写回后重启不清零 */
  hlc?: HlcState
  ownSeq?: number
  /** 自上次快照以来推出去的明文包字节（绝对值；跨引擎实例） */
  logBytes?: number
  /** 删掉 `seq <= dirtyAck` 的脏行（与包的写回同一事务） */
  dirtyAck?: number
  /** 全量扫描断点（上一页最后一个块 id；`null` ＝ 收尾） */
  fullAfter?: string | null
  /** 全量结束：清扫描前的脏行、关开关 */
  finishFull?: boolean
  /** 起始游标（bootstrap 应用 manifest 后写；与包 ctx 分开） */
  cursors?: PackCtx
  /** 快照成功：清脏 root 与「必须全量」标志 */
  snapshotDone?: boolean
}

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
  /** 应用一批 op（走现有的 `applyOps` ＋ `store.apply`） */
  apply(ops: readonly Op[]): void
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
}

/** 一次快照的结果：manifest 名字、页数、格数与明文字节数 */
export interface SnapshotResult {
  name: string
  pages: number
  cells: number
  bytes: number
}

/** 一次 pull 的结果 */
export interface PullResult {
  /** 收下并应用了几个包 */
  packs: number
  /** 应用了多少条 op */
  ops: number
  /** 合并出的真冲突（格地址 → 并存的候选） */
  conflicts: Map<string, CellValue[]>
}

/**
 * 删除格的**哈希哨兵**（不是值哈希）。
 *
 * 不用 `cellValueHash(undefined)`：它和 `cellValueHash(null)` 相同（都序列化成 `"null"`），
 * 会把「值就是 null 的属性」误判成已删除。哨兵用非 hex 串，与真实值哈希不可能撞。
 */
const DELETED_CELL_HASH = '__deleted__'

/** 一格在簿记里的值哈希；`undefined`（删除格）记哨兵 */
function hashOfCell(value: unknown): string {
  return value === undefined ? DELETED_CELL_HASH : cellValueHash(value)
}

/**
 * **两个格值在「用户眼里」是否相同**。
 *
 * 正文格的值是 `{runs, modified}`，而 `modified` 会被**任何属性写入** touch
 * （改一个图标也算）。两台设备各改一个属性时，两边的正文 `runs` 相同、
 * `modified` 差几毫秒；按整值比较会报一条「正文冲突」，但用户看到的是同一段字。
 * ⇒ 正文格只比 `runs`；其它格仍按整值。
 */
function sameCellValue(key: string, a: unknown, b: unknown): boolean {
  if (key.endsWith('#content')) {
    const ra = (a as { runs?: unknown } | null | undefined)?.runs
    const rb = (b as { runs?: unknown } | null | undefined)?.runs
    return sameValue(ra, rb)
  }
  return sameValue(a, b)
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
  /**
   * **自上次快照以来推出去的包字节数**（明文）。
   *
   * 快照判据要比「日志体积 vs 快照体积」（`shouldSnapshot`）；日志体积本来只有远端
   * 知道，但**每个包从这台机器发出去时都经过这里**——累计它，判据就有了零成本的输入，
   * 不必为它加一个「列对象大小」的跨进程端口。
   *
   * 计数在这里而不在调用方：调用方只看得到「这轮推了几包」，看不到包多大。
   * **跨引擎实例**：初值从簿记读（`snap.logBytes()`），否则引擎每轮新建会让它归零，
   * 第一份快照之后 `shouldSnapshot` 永远不成立（实测过这个静默停摆）。
   * `snapshot()` 成功后归零（此后要被替代的是新的这段日志）。
   */
  private logBytesSinceSnapshot = 0
  private logBytesRestored = false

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
  async commit(): Promise<void> {
    const versions = [...this.versionDelta]
    const valueHashes = [...this.hashDelta]
    const hasReadAck =
      this.delta.dirtyAck !== undefined || this.delta.fullAfter !== undefined || this.delta.finishFull === true
    if (
      this.delta.packs.length === 0 &&
      versions.length === 0 &&
      valueHashes.length === 0 &&
      this.delta.ownSeq === undefined &&
      this.delta.hlc === undefined &&
      this.delta.logBytes === undefined &&
      this.delta.cursors === undefined &&
      this.delta.snapshotDone !== true &&
      !hasReadAck
    ) {
      return
    }
    await this.book.flush({
      packs: this.delta.packs,
      versions: versions.map(([key, v]) => ({ key, v })),
      valueHashes: valueHashes.map(([key, hash]) => ({ key, hash })),
      ...(this.delta.hlc ? { hlc: this.delta.hlc } : {}),
      ...(this.delta.ownSeq !== undefined ? { ownSeq: this.delta.ownSeq } : {}),
      ...(this.delta.logBytes !== undefined ? { logBytes: this.delta.logBytes } : {}),
      ...(this.delta.dirtyAck !== undefined ? { dirtyAck: this.delta.dirtyAck } : {}),
      ...(this.delta.fullAfter !== undefined ? { fullAfter: this.delta.fullAfter } : {}),
      ...(this.delta.finishFull === true ? { finishFull: true } : {}),
      ...(this.delta.cursors !== undefined ? { cursors: this.delta.cursors } : {}),
      ...(this.delta.snapshotDone === true ? { snapshotDone: true } : {}),
    })
    this.delta = { packs: [], versions: [], valueHashes: [] }
    this.versionDelta.clear()
    this.hashDelta.clear()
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
    const hashes = input.hashes ?? (await this.book.hashesOfBlocks(input.blockIds))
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
      if (oldHash === hashOfCell(value)) continue
      cells.push({ key, value, v })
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
    const changed = cells.filter((c) => {
      const id = blockIdOf(c.key)
      if (id !== null && firstPlaceBlocks.has(id)) return true
      return hashes.get(c.key) !== hashOfCell(c.value)
    })

    this.applyAck(input.ack)
    if (changed.length === 0) {
      // 没有脏格也要写回：时钟水位、脏行确认、全量断点都在这一个事务里
      await this.commit()
      return { pushed: false, seq: this.nextSeq - 1, cells: 0, bytes: 0 }
    }
    cells.length = 0
    cells.push(...changed)

    const pack: Pack = {
      f: PACK_FORMAT,
      dev: this.opts.dev,
      seq,
      cur: this.fullCursors(snap),
      cells,
      schema: this.opts.schema,
      at: this.opts.now(),
    }
    const plain = new TextEncoder().encode(JSON.stringify(pack))
    const sealed = await this.sealer.sealUnique('pack', this.opts.epoch, this.opts.dev, seq, plain)
    await this.store.put(`${this.prefixOf(this.opts.dev)}${String(seq).padStart(12, '0')}`, sealed.bytes)

    // 成功之后才推进：半上传不留「本地以为发出去了」的状态
    this.delta.ownSeq = seq
    this.nextSeq = seq + 1
    /**
     * **本地写出的格也要记版本**：否则下一次 pull 时这些格在本地没有版本，
     * 会被判成「与远端同版本」。push 与 pull 必须走同一本版本账。
     */
    for (const c of cells) this.rememberVersion(c.key, c.v)
    for (const c of cells) this.rememberHash(c.key, hashOfCell(c.value))
    // 记账用**明文**长度：判据比的是「快照替掉多少内容」，与加密开销无关
    this.logBytesSinceSnapshot += plain.length
    this.delta.logBytes = this.logBytesSinceSnapshot
    // 与 pull 同一条纪律：自己收尾，调用方不必知道「增量」这回事
    await this.commit()
    return { pushed: true, seq, cells: cells.length, bytes: plain.length }
  }

  /** 把调用方的读面推进并进本轮 delta（push 的写回事务） */
  private applyAck(ack: PushInput['ack']): void {
    if (!ack) return
    if (ack.dirtySeq !== undefined) this.delta.dirtyAck = ack.dirtySeq
    if (ack.fullAfter !== undefined) this.delta.fullAfter = ack.fullAfter
    if (ack.finishFull === true) this.delta.finishFull = true
  }

  /**
   * **自上次快照以来推出去的日志字节数**（明文）——`shouldSnapshot` 的 `logBytes`。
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
   * 每设备按游标往后读，字典序即序号序（名字零填充保证）。
   */
  async pull(opts: { includeOwn?: boolean } = {}): Promise<PullResult> {
    const snap = await this.bookSnapshot()
    const cursors = snap.cursors()
    const packs = await this.store.list('logs/')
    const conflicts = new Map<string, CellValue[]>()
    let applied = 0
    let opsApplied = 0

    for (const name of packs) {
      // 名字形如 `logs/<设备 id>/<seq12>`：只认这一层，跳过别的
      const parsed = parsePackName(name)
      if (!parsed) continue
      const { dev, seq } = parsed
      // bootstrap（本地刚清空）要连自己设备的旧包一起拉；增量 pull 则跳过自己的包
      if (!opts.includeOwn && dev === this.opts.dev) continue
      if ((cursors[dev] ?? 0) >= seq) continue

      const bytes = await this.store.get(name)
      if (!bytes) continue
      const plain = await this.sealer.openUnique('pack', this.opts.epoch, bytes, dev, seq)
      if (!plain) continue // 解不开：不是我们的库，或 epoch 不对——跳过而不是炸掉整轮
      const pack = parsePack(plain)
      if (!pack) continue

      /**
       * **合并前按包取本地版本**：只有这一包碰到的格，不再整表读。
       * 版本表的键是格地址，`cell_key` 主键点查；包多大就取多少。
       */
      const versions = await this.book.versionsOf(pack.cells.map((c) => c.key))
      const result = await this.applyPack(pack, snap, true, versions)
      applied++
      opsApplied += result.ops
      for (const [k, v] of result.conflicts) conflicts.set(k, v)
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
    return { packs: applied, ops: opsApplied, conflicts }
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
    snap: BookkeepingSnapshot,
    prefetch: boolean,
    versions: ReadonlyMap<string, CellVersion>,
    opts: { recordCtx?: boolean } = {},
  ): Promise<{ ops: number; conflicts: Map<string, CellValue[]> }> {
    if (prefetch) await this.lib.ensure(idsTouchedByPack(pack))
    // 快照页不是包：不记 `(dev,seq)` 的 ctx（页共用 manifest 的 dev/seq，记了会互相覆盖）
    if (opts.recordCtx !== false) this.rememberPack(pack.dev, pack.seq, pack.cur)

    // ② 本地这一批块此刻的格（与包的格同键，供合并取候选）
    const localCells: CellValue[] = []
    /** 本地版本未知（簿记里没有）的格：它们是**同步层从没见过的基线**，不是并发编辑 */
    const baselineKeys = new Set<string>()
    const touched = new Set<string>()
    for (const c of pack.cells) {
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
        // 同一轮里前一个包刚写的版本要看得见（否则并发同格被误判成基线、静默覆盖）
        const known = this.versionDelta.get(cell.key) ?? versions.get(cell.key)
        if (known) localCells.push({ ...cell, v: known })
        else {
          localCells.push(cell)
          baselineKeys.add(cell.key)
        }
      }
    }

    /**
     * **合并用的 `ctxOf` 必须含当前包自己的 `cur`**（不只是簿记里已有的包）。
     *
     * `rememberPack` 只写进这一轮要 flush 的增量，`snap` 是开库时读的快照、不会跟着变。
     * 若合并时只问 `snap.ctxOf`，**这一包自己的格永远找不到自己的上下文** ⇒
     * 包里的每个格都跟本地判成「互不遮蔽」⇒ 每个首次到达的包都造出一批假冲突。
     * 包里所有格共享同一个 `cur`，所以只需为「这一包」补一条。
     */
    // ctxOf 也要带上本轮已应用的包：同轮多包互不遮蔽时才不会漏判因果
    const ctxOf = (dev: string, seq: number): PackCtx | undefined => {
      if (dev === pack.dev && seq === pack.seq) return pack.cur
      const applied = this.delta.packs.find((p) => p.dev === dev && p.seq === seq)
      return applied ? applied.cur : snap.ctxOf(dev, seq)
    }

    const merged = mergeCells(localCells, pack.cells, ctxOf)
    // ④ 只翻这一包碰到的格（别的格没变，翻它们只会白写）
    const winners = pack.cells.map((c) => merged.winners.get(c.key)).filter((c): c is CellValue => c !== undefined)
    const { ops } = cellsToOps(winners, (id) => this.lib.lookup(id))
    if (ops.length > 0) {
      this.lib.apply(ops)
      this.appliedDirty = true
    }
    // ⑤ 记下每格现在的版本（下一次合并要用它判本地与远端）
    for (const [key, cell] of merged.winners) {
      this.rememberVersion(key, cell.v)
      this.rememberHash(key, hashOfCell(cell.value))
    }

    /**
     * **把输家落成 `#conflict:*` 格**（§4.4 的落点）。
     *
     * 为什么在这里、而不是只把 `merged.conflicts` 返回给调用方：返回给调用方只够
     * 「这一轮知道有冲突」，而输家必须**成为格**才能随普通格同步给所有设备、才能进快照。
     *
     * 四个过滤，缺一个都会让冲突失真或无限增长：
     *   ① 跳过 `#conflict:*` 格自身的冲突——冲突格按「同一格」去重（见 `conflicts.ts`），
     *      不该再为它造一条「冲突的冲突」；
     *   ② 跳过**输家值与赢家值相同**的——那不是冲突，是两台设备写下了同一个值
     *      （`created`／`exist`／`place` 这类块天生就有的格几乎总相同）。
     *      报它会每块长出一堆「A 版 = B 版」的假卡片；
     *   ③ 跳过**本地已有这条冲突**的——两台设备会各算一次同一条冲突，
     *      重复写会把它当成一次新改动；
     *   ④ 跳过**输家就是本地现值**的——那不是「输家不可见」，是「赢家没赢」。
     *
     * 冲突格的版本派生自输家（`conflictCellOf` 里定），不吃本地时钟——于是两台设备
     * 对同一条冲突写出的是同一个格，合并时按同一元素去重。
     */
    const conflictCells: CellValue[] = []
    for (const [key, losers] of merged.conflicts) {
      if (isConflictKey(key)) continue
      // 本地版本未知 ⇒ 本地那份是**基线**（同步层从没发过它），不是并发编辑
      if (baselineKeys.has(key)) continue
      const winner = merged.winners.get(key)
      const id = blockIdOf(key)
      const local = id === null ? { block: undefined } : this.lib.lookup(id)
      if (!local.block) continue
      const existing = new Set(localConflictTags(local.block))
      for (const loser of losers) {
        if (winner && winner === loser) continue
        if (winner && sameCellValue(key, winner.value, loser.value)) continue
        const entry = entryFrom(key, loser)
        const cell = conflictCellOf(local.block.id, entry)
        if (existing.has(cell.key)) continue
        conflictCells.push(cell)
      }
    }
    if (conflictCells.length > 0) {
      const { ops: conflictOps } = cellsToOps(conflictCells, (id) => this.lib.lookup(id))
      if (conflictOps.length > 0) {
        this.lib.apply(conflictOps)
        this.appliedDirty = true
      }
      for (const c of conflictCells) {
        this.rememberVersion(c.key, c.v)
        this.rememberHash(c.key, hashOfCell(c.value))
      }
    }

    /**
     * **返回给调用方的冲突也去掉「值相同」的那一批**：合并层只回答「两份互不遮蔽」，
     * 而「两台写下了同一个值」在合并层是并发、在用户眼里不是冲突。这里的口径要与
     * 「落成格」一致——否则「提示有 3 条冲突」而用户点开只看到 1 条。
     *
     * 保留赢家（与合并层的口径一致：`conflicts` 是「并存的候选」，含赢家），
     * 只滤掉值与赢家相同的输家。一条冲突都不剩 ⇒ 这个格不进结果。
     */
    const realConflicts = new Map<string, CellValue[]>()
    for (const [key, losers] of merged.conflicts) {
      if (isConflictKey(key)) continue
      if (baselineKeys.has(key)) continue
      const winner = merged.winners.get(key)
      const live = winner ? [winner, ...losers.filter((l) => l !== winner && !sameCellValue(key, winner.value, l.value))] : losers
      if (live.length > 1) realConflicts.set(key, live)
    }

    return { ops: ops.length, conflicts: realConflicts }
  }

  /* ------------------------------------------------------------ 快照与截断 */

  /**
   * **上传一份 v2 快照**（manifest ＋ 内容寻址页）。
   *
   * 页按结构序切、**不跨 root、不拆块**：见到顶层块就开新 root；每块的全部格进同一页
   * （genesis 的 place 格不能与它的其它格分家）。页内容是确定性的，页名内容寻址 ⇒
   * 跨快照去重、失败重试跳过已传页。
   *
   * **版本必须忠实**：每一格用簿记里记的真实版本，只有从没同步过的格才用 `fallback`。
   *
   * 写入顺序：页先、manifest 最后；**不删日志**——截断是单独一步（`truncate`）。
   */
  async snapshot(
    fallback: CellVersion,
    opts: { pageCells?: number; label?: string; ack?: { dirtySeq?: number; finishFull?: boolean }; onBlocks?: (hit: readonly Block[]) => void } = {},
  ): Promise<SnapshotResult> {
    const snap = await this.bookSnapshot()
    const seq = this.nextSeq
    const cur = this.fullCursors(snap)
    const target = Math.max(1, opts.pageCells ?? PAGE_TARGET_CELLS)
    /** 已经存在的页名（`blobs/` 与资产共用）：内容寻址 ⇒ 已传过的不再 PUT */
    const known = new Set(await this.store.list('blobs/'))
    const roots: SnapshotRoot[] = []
    let root: SnapshotRoot | null = null
    let pageCells: CellValue[] = []
    let pages = 0
    let totalCells = 0
    let totalBytes = 0
    const flushPage = async (): Promise<void> => {
      if (pageCells.length === 0) return
      if (!root) throw new Error('sync: snapshot page outside a root')
      const plain = serializePage(pageCells)
      const sealed = await this.sealer.sealContent('blob', this.opts.epoch, plain)
      const name = `blobs/${sealed.name}`
      if (!known.has(name)) {
        await this.store.put(name, sealed.bytes)
        known.add(name)
      }
      root.pages.push({ name: sealed.name, cells: pageCells.length, bytes: plain.length })
      totalCells += pageCells.length
      totalBytes += plain.length
      pages++
      pageCells = []
    }

    let lastId: string | null = null
    const closeRoot = (): void => {
      if (!root) return
      if (lastId !== null) root.last = lastId
      roots.push(root)
      root = null
    }
    /** 一页块的格与版本（一批读）；版本只来自簿记，缺的才用 `fallback` */
    const addEntries = async (entries: readonly SyncBlockEntry[]): Promise<void> => {
      if (entries.length === 0) return
      opts.onBlocks?.(entries.map((e) => e.block))
      const cellsByBlock = new Map<string, CellValue[]>()
      const keys: string[] = []
      for (const e of entries) {
        const cells = cellsOfBlock(e.block, fallback, undefined, undefined, e.place)
        cellsByBlock.set(e.block.id, cells)
        for (const c of cells) keys.push(c.key)
      }
      const versions = await this.book.versionsOf(keys)
      for (const e of entries) {
        lastId = e.block.id
        for (const c of cellsByBlock.get(e.block.id) ?? []) {
          const knownV = this.versionDelta.get(c.key) ?? versions.get(c.key)
          pageCells.push(knownV ? { ...c, v: knownV } : c)
        }
        // **只在块边界 flush**：一块的格永远在同一页（place 格与其它格不能分家）
        if (pageCells.length >= target) await flushPage()
      }
    }

    /**
     * **增量**：只读脏 root；干净 root 直接复制上一份**本设备** manifest 的页名。
     *
     * 为什么必须是本设备的 manifest：别的设备的快照可能含本机还没拉到的格；
     * 复用它会把「本机没见过的状态」写进本机快照。
     *
     * `roots/rootPage` 缺省（测试夹具）或 `all`（整份替换/世代切换）⇒ 走全量。
     */
    const state = (await this.book.snapshotState?.()) ?? { roots: [], all: true }
    const dirty = new Set(state.roots)
    const prev = state.all ? null : await this.previousManifest()
    const prevByRoot = new Map((prev?.roots ?? []).map((r) => [r.id, r]))
    if (prev !== null && this.lib.roots !== undefined && this.lib.rootPage !== undefined) {
      for (const id of await this.lib.roots()) {
        const p = prevByRoot.get(id)
        if (p !== undefined && !dirty.has(id) && typeof p.last === 'string' && p.last !== '' && p.pages.length > 0) {
          const pagesCopy = p.pages.map((x) => ({ ...x }))
          roots.push({ id, last: p.last, pages: pagesCopy })
          for (const x of pagesCopy) {
            totalCells += x.cells
            totalBytes += x.bytes
            pages++
          }
          continue
        }
        root = { id, pages: [] }
        lastId = null
        let after: string | null = null
        for (;;) {
          const page = await this.lib.rootPage(id, after, SNAPSHOT_PAGE)
          await addEntries(page.entries)
          after = page.next
          if (after === null) break
        }
        await flushPage()
        closeRoot()
      }
    } else {
      let after: string | null = null
      do {
        const page = await this.lib.blockPage(after, SNAPSHOT_PAGE)
        let group: SyncBlockEntry[] = []
        for (const e of page.entries) {
          /**
           * **结构序是 DFS ⇒ 见到顶层块就开新 root**。页永远不跨 root：
           * 一个 root 的改动只影响它自己的页（增量重建的单位）。
           */
          if (e.place.parent === null) {
            if (group.length > 0) {
              await addEntries(group)
              group = []
            }
            await flushPage()
            closeRoot()
            root = { id: e.block.id, pages: [] }
            lastId = null
          } else if (!root) {
            // 全量扫描必然从顶层块开始；走到这里说明装配层给的不是 DFS 序
            throw new Error(`sync: snapshot order is not root-first (${e.block.id})`)
          }
          group.push(e)
        }
        if (group.length > 0) await addEntries(group)
        after = page.next
      } while (after !== null)
      await flushPage()
      closeRoot()
    }

    const manifest: SnapshotManifest = {
      f: SNAPSHOT_FORMAT,
      dev: this.opts.dev,
      seq,
      at: this.opts.now(),
      schema: this.opts.schema,
      cur,
      roots,
      totalCells,
      totalBytes,
      ...(opts.label !== undefined && opts.label !== '' ? { label: opts.label } : {}),
    }
    const plain = serializeManifest(manifest)
    const sealed = await this.sealer.sealUnique('snapshot', this.opts.epoch, this.opts.dev, seq, plain)
    const name = manifestName(this.opts.dev, seq)
    await this.store.put(name, sealed.bytes)
    this.nextSeq = seq + 1
    /**
     * 这一份快照把此前推出去的那段日志替掉了：累计从这里重新开始。
     * **ownSeq 也要随这一笔落库**：不落的话重启后包序号回到快照之前，
     * 新包会被快照的 `cur` 误判成「已被覆盖」——截断可能把它们当成可删的旧包。
     */
    this.logBytesSinceSnapshot = 0
    this.delta.logBytes = 0
    this.delta.ownSeq = seq
    // 快照成功：清脏 root 与「必须全量」标志（与 ownSeq/logBytes 同一笔）
    this.delta.snapshotDone = true
    if (opts.ack?.dirtySeq !== undefined) this.delta.dirtyAck = opts.ack.dirtySeq
    if (opts.ack?.finishFull === true) this.delta.finishFull = true
    await this.commit()
    return { name, pages, cells: totalCells, bytes: totalBytes }
  }

  /** 本设备上一份 v2 manifest（增量快照的复用基；没有 ⇒ 全量） */
  private async previousManifest(): Promise<SnapshotManifest | null> {
    const names = (await this.store.list('snapshots/')).filter((n) => {
      const p = parseManifestName(n)
      return p !== null && p.dev === this.opts.dev
    })
    let best: { m: SnapshotManifest; seq: number } | null = null
    for (const name of names) {
      const parsed = parseManifestName(name)!
      const bytes = await this.store.get(name)
      if (!bytes) continue
      const plain = await this.sealer.openUnique('snapshot', this.opts.epoch, bytes, parsed.dev, parsed.seq)
      const m = plain ? parseManifest(plain) : null
      if (!m) continue
      if (best === null || m.seq > best.seq) best = { m, seq: m.seq }
    }
    return best?.m ?? null
  }

  /** 远端有没有内容（logs 包或 v2 manifest）；空桶首推用它决定写快照而不是初始日志包 */
  async remoteHasContent(): Promise<boolean> {
    const [logs, snapshots] = await Promise.all([this.store.list('logs/'), this.store.list('snapshots/')])
    return logs.some((n) => parsePackName(n) !== null) || snapshots.some((n) => parseManifestName(n) !== null)
  }

  /**
   * **冷启动**：拉最新的 v2 快照（manifest ＋ 页）应用，再补各设备的尾巴。
   *
   * 快照按 `at` 选（名字按设备分目录，字典序最大的 dev 可能是一台慢机器的旧快照）。
   * 页必须完整：缺页／解不开 ⇒ 抛错，让这一轮失败可见——半份快照不能当基线。
   *
   * ⚠️ **快照应用之后必须记下每格版本**（`applyPack` 已经做了）——否则本地格
   * 全都没有版本，下一次合并会把整库当成「极旧」再覆盖一遍。
   */
  async bootstrap(): Promise<{ snapshot: boolean; packs: number; ops: number; remotePacks: number }> {
    const snap = await this.bookSnapshot()
    const names = (await this.store.list('snapshots/')).filter((n) => parseManifestName(n) !== null)
    let usedSnapshot = false
    let snapshotCur: PackCtx | null = null
    let ops = 0

    if (names.length > 0) {
      let best: { manifest: SnapshotManifest; at: number } | null = null
      for (const name of names) {
        const parsed = parseManifestName(name)!
        const bytes = await this.store.get(name)
        if (!bytes) continue
        const plain = await this.sealer.openUnique('snapshot', this.opts.epoch, bytes, parsed.dev, parsed.seq)
        const manifest = plain ? parseManifest(plain) : null
        if (!manifest) continue
        if (best === null || manifest.at > best.at) best = { manifest, at: manifest.at }
      }
      if (best) {
        const m = best.manifest
        for (const root of m.roots) {
          for (const p of root.pages) {
            const bytes = await this.store.get(`blobs/${p.name}`)
            if (!bytes) throw new Error(`sync: snapshot page missing (${p.name})`)
            const plain = await this.sealer.openContent('blob', this.opts.epoch, bytes, p.name)
            const page = plain ? parsePage(plain) : null
            if (!page) throw new Error(`sync: snapshot page unreadable (${p.name})`)
            const versions = await this.book.versionsOf(page.cells.map((c) => c.key))
            const pack: Pack = {
              f: PACK_FORMAT,
              dev: m.dev,
              seq: m.seq,
              cur: m.cur,
              cells: page.cells,
              schema: m.schema,
              at: m.at,
            }
            ops += (await this.applyPack(pack, snap, false, versions, { recordCtx: false })).ops
            usedSnapshot = true
          }
        }
        snapshotCur = m.cur
      }
    }

    /**
     * **先落盘、再写起始游标**：manifest 的 `cur` 一旦写进簿记，pull 就会跳过
     * 它覆盖的旧包；若这时快照的格还没落盘，崩溃后重开就是「游标说看过、盘上没有」。
     */
    if (usedSnapshot) {
      const saved = await this.lib.flush()
      if (!saved) throw new Error('sync: local save failed; snapshot cursors not advanced')
      this.appliedDirty = false
      if (snapshotCur !== null) this.delta.cursors = snapshotCur
      await this.commit()
    }

    // 本地刚清空：自己设备的旧包正是要拉的内容，不能跳过
    const tail = await this.pull({ includeOwn: true })
    // 远端到底有没有内容：join 判据要用它区分「空桶首次」与「有内容却拉不到」
    const remoteLogs = (await this.store.list('logs/')).filter((n) => parsePackName(n) !== null)
    return { snapshot: usedSnapshot, packs: tail.packs, ops: ops + tail.ops, remotePacks: remoteLogs.length }
  }

  /**
   * **截断日志**：删掉已被快照覆盖、且过了宽限期的包。
   *
   * 判据见 `snapshot.ts` 的 `coveredBy`：`cur[dev] ≥ seq` **且** 过了宽限期。
   * 两条缺一不可——只按 `cur` 会删掉「刚上传、别人还没读到」的包；
   * 只按时间会删掉「还没被任何快照覆盖」的包（那是真丢数据）。
   *
   * 这是**客户端**的活（E2EE 下服务器算不出可达性），而且**幂等**：
   * 对象不可变、名字即地址，重删一次不产生任何效果。
   */
  async truncate(opts: { graceMs: number }): Promise<{ deleted: string[] }> {
    // 日志与快照各在一个顶层命名空间：两处都列，后面对照覆盖关系
    const names = [...(await this.store.list('logs/')), ...(await this.store.list('snapshots/'))]
    const manifests = names.filter((n) => parseManifestName(n) !== null)
    if (manifests.length === 0) return { deleted: [] }

    /**
     * **覆盖证明只读 manifest**（小）：不再下载整份快照读 `cur`。
     * 1M 库的快照是 ~1GB；截断如果把它整份拉下来，光读面就退化成分钟级。
     */
    const coverage: SnapshotCoverage[] = []
    for (const n of manifests) {
      const p = parseManifestName(n)!
      const bytes = await this.store.get(n)
      if (!bytes) continue
      const plain = await this.sealer.openUnique('snapshot', this.opts.epoch, bytes, p.dev, p.seq)
      const m = plain ? parseManifest(plain) : null
      if (m) coverage.push({ dev: m.dev, seq: m.seq, cur: m.cur, at: m.at })
    }
    if (coverage.length === 0) return { deleted: [] }

    const packs: (PackCoord & { name: string })[] = []
    for (const n of names) {
      const p = parsePackName(n)
      if (!p) continue
      const bytes = await this.store.get(n)
      if (!bytes) continue
      const plain = await this.sealer.openUnique('pack', this.opts.epoch, bytes, p.dev, p.seq)
      const pack = plain ? parsePack(plain) : null
      if (pack) packs.push({ dev: pack.dev, seq: pack.seq, at: pack.at, name: n })
    }

    const merged = mergeCoverage(coverage)
    const doomed = coveredBy(
      packs.map((p) => ({ dev: p.dev, seq: p.seq, at: p.at })),
      { dev: this.opts.dev, seq: 0, cur: merged, at: Math.max(...coverage.map((c) => c.at)) },
      { now: this.opts.now(), graceMs: opts.graceMs },
    )
    const doomedSet = new Set(doomed.map((d) => `${d.dev}:${d.seq}`))
    const deleted: string[] = []
    for (const p of packs) {
      if (!doomedSet.has(`${p.dev}:${p.seq}`)) continue
      await this.store.delete(p.name)
      deleted.push(p.name)
    }
    return { deleted }
  }
}

/**
 * 「同步层从没见过这一格」的版本：极早的墙钟、负计数、空设备名。
 *
 * 用负计数而不是 0：任何真实 HLC 的 `counter` 都 ≥ 0，所以 `ANCIENT` 严格早于
 * 任何真实版本，且同墙钟时也输——这是「本地这份是旧状态」的物化。
 */
const ANCIENT: CellVersion = { hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }

/** 快照分页的页大小（块数）；与首同步的页一致 */
const SNAPSHOT_PAGE = 500

/** 包的存储名 → `{dev, seq}`；不是包名 ⇒ `null` */
export function parsePackName(name: string): { dev: string; seq: number } | null {
  const m = /^logs\/([^/]+)\/(\d{12})$/.exec(name)
  if (!m) return null
  const seq = Number(m[2])
  if (!Number.isInteger(seq) || seq < 1) return null
  return { dev: m[1]!, seq }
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
    return p
  } catch {
    return null
  }
}

/** 供断言用：两个游标向量的合并（`push` 之后本地游标怎么走） */
export { mergeCtx }
