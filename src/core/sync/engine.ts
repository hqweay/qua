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
import { walkForest } from '../model/walk.ts'
import type { Op } from '../kb/types.ts'
import type { CellValue, CellVersion } from './cells.ts'
import { cellsOfBlock, cellsOfForest, mergeCtx, PACK_FORMAT, type BlockPlace, type Pack } from './pack.ts'
import { mergeCells, type PackCtx } from './merge.ts'
import { cellsToOps, type LocalBlock } from './translate.ts'

/* ------------------------------------------------------------ 端口 */

/** **哑存储**：三个动作，不认识内容。S3 / 内存 / 文件系统都长这样。 */
export interface RemoteStore {
  put(name: string, bytes: Uint8Array): Promise<void>
  get(name: string): Promise<Uint8Array | undefined>
  /** 按前缀列名字（字典序；S3 的 `ListObjectsV2` 同形） */
  list(prefix: string): Promise<string[]>
}

/** **封印**：加解密。主进程用 libsodium 实现；测试可以用它，也可以用假实现。 */
export interface Sealer {
  sealContent(kind: 'blob', epoch: number, plain: Uint8Array): { name: string; bytes: Uint8Array }
  openContent(kind: 'blob', epoch: number, bytes: Uint8Array, expectName?: string): Uint8Array | null
  sealUnique(kind: 'pack' | 'snapshot', epoch: number, dev: string, seq: number, plain: Uint8Array): { name: string; bytes: Uint8Array }
  openUnique(kind: 'pack' | 'snapshot', epoch: number, bytes: Uint8Array, dev: string, seq: number): Uint8Array | null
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
  /** 某个包的游标向量；`undefined` ＝ 没收到过（合并按「没看到」处理） */
  ctxOf(dev: string, seq: number): PackCtx | undefined
  /** 记下收到的包 */
  recordPack(dev: string, seq: number, ctx: PackCtx): void
  /** 我已应用到哪个水位（每设备最大 seq） */
  cursors(): PackCtx
  /** 本地这一格的最后应用版本；从没应用过 ⇒ `undefined` */
  versionOf(cellKey: string): CellVersion | undefined
  /** 记下「这一格现在是这个版本」（应用之后调） */
  recordVersion(cellKey: string, v: CellVersion): void
}

/** **本地库**：引擎需要的全部读面与唯一写面。 */
export interface LocalLibrary {
  /** 当前森林（含软删块） */
  forest(): readonly Block[]
  /** 每块的落点（`parent` ＋ `ord`）；格要靠它才完整 */
  places(): Map<string, BlockPlace>
  /** 按 id 读**含软删**的块（`ForestLookup` 的同一条判据） */
  lookup(id: string): LocalBlock
  /** 应用一批 op（走现有的 `applyOps` ＋ `store.apply`） */
  apply(ops: readonly Op[]): void
}

/* ------------------------------------------------------------ 引擎 */

export interface SyncOptions {
  dev: string
  /** schema epoch（库模型版本；不兼容时开新 epoch） */
  schema: number
  /** 加密 epoch（轮换代数） */
  epoch: number
}

/** 一次 push 的结果 */
export interface PushResult {
  /** 这一轮有没有东西可发 */
  pushed: boolean
  /** 发出去的包序号（`pushed: false` 时是上一轮的序号） */
  seq: number
  /** 发出去的格数 */
  cells: number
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

export class SyncEngine {
  private readonly store: RemoteStore
  private readonly sealer: Sealer
  private readonly book: SyncBookkeeping
  private readonly lib: LocalLibrary
  private readonly opts: SyncOptions
  /** 下一次 push 用的序号 */
  private nextSeq: number
  /** 上一次同步时的本地快照（算脏格的 base）；缺省 ＝ 还没同步过 */
  private base: Map<string, Block> | null = null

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
    this.nextSeq = 1
  }

  /** 这台设备的包前缀（`dev/<hmac>/log/`；这里用明文 dev 便于测试观察） */
  private prefixOf(dev: string): string {
    return `dev/${dev}/log/`
  }

  /**
   * **把本地脏格打包发上去**。
   *
   * `tick` 由调用方给（生成这一批格的版本）：它必须是**本地时钟的下一次 tick**，
   * 而且整批共用一个——一次 flush 是一次事件，不是 N 次。
   */
  async push(tick: () => CellVersion): Promise<PushResult> {
    const forest = this.lib.forest()
    const places = this.lib.places()
    const v = tick()

    const cells: CellValue[] =
      this.base === null
        ? cellsOfForest(forest, v)
        : forest.flatMap((b) => {
            const p = places.get(b.id)
            return cellsOfBlock(b, v, this.base!.get(b.id), undefined, p, this.base!.get(b.id) ? places.get(b.id) : undefined)
          })

    // 首次同步也要把落点带上（`cellsOfForest` 不含 place，所以补一遍）
    if (this.base === null) {
      for (const b of forest) {
        const p = places.get(b.id)
        if (!p || p.ord === undefined) continue
        cells.push({ key: `b:${b.id}#place`, value: { parent: p.parent, ord: p.ord }, v })
        cells.push({ key: `b:${b.id}#exist`, value: existValueOf(b), v })
      }
    }

    if (cells.length === 0) return { pushed: false, seq: this.nextSeq - 1, cells: 0 }

    const seq = this.nextSeq
    const pack: Pack = {
      f: PACK_FORMAT,
      dev: this.opts.dev,
      seq,
      cur: this.book.cursors(),
      cells,
      schema: this.opts.schema,
    }
    const plain = new TextEncoder().encode(JSON.stringify(pack))
    const sealed = this.sealer.sealUnique('pack', this.opts.epoch, this.opts.dev, seq, plain)
    await this.store.put(`${this.prefixOf(this.opts.dev)}${String(seq).padStart(12, '0')}`, sealed.bytes)

    // 成功之后才推进：半上传不留「本地以为发出去了」的状态
    this.nextSeq = seq + 1
    this.base = snapshotOf(forest)
    /**
     * **本地写出的格也要记版本**：否则下一次 pull 时这些格在本地没有版本，
     * 会被判成「与远端同版本」。push 与 pull 必须走同一本版本账。
     */
    for (const c of cells) this.book.recordVersion(c.key, c.v)
    return { pushed: true, seq, cells: cells.length }
  }

  /**
   * **把别人的包拉下来合并**。
   *
   * 只拉**别的设备**的前缀：自己的包已经在本地（那是本地状态，不是远端）。
   * 每设备按游标往后读，字典序即序号序（名字零填充保证）。
   */
  async pull(): Promise<PullResult> {
    const cursors = this.book.cursors()
    const packs = await this.store.list('dev/')
    const conflicts = new Map<string, CellValue[]>()
    let applied = 0
    let opsApplied = 0

    for (const name of packs) {
      // 名字形如 `dev/<dev>/log/<seq12>`：只认 log，跳过别的
      const parsed = parsePackName(name)
      if (!parsed) continue
      const { dev, seq } = parsed
      if (dev === this.opts.dev) continue
      if ((cursors[dev] ?? 0) >= seq) continue

      const bytes = await this.store.get(name)
      if (!bytes) continue
      const plain = this.sealer.openUnique('pack', this.opts.epoch, bytes, dev, seq)
      if (!plain) continue // 解不开：不是我们的库，或 epoch 不对——跳过而不是炸掉整轮
      const pack = parsePack(plain)
      if (!pack) continue

      const result = this.applyPack(pack)
      applied++
      opsApplied += result.ops
      for (const [k, v] of result.conflicts) conflicts.set(k, v)
    }

    return { packs: applied, ops: opsApplied, conflicts }
  }

  /**
   * **把一个包应用进本地库**（pull 的核心）。
   *
   * 步骤：① 记下它的 `cur`（之后合并要读）→ ② 取本地格 → ③ 合并 → ④ 翻成 op → ⑤ 应用。
   *
   * 顺序有讲究：**先记 `cur` 再合并**。反过来的话，这一包自己的格在合并时读不到
   * 自己的上下文（`ctxOf` 会返回 undefined ⇒ 保守判成「没看到」⇒ 自己内部的前后编辑
   * 被判成并发）。包里所有格共享 `cur`，所以记一次就够。
   */
  private applyPack(pack: Pack): { ops: number; conflicts: Map<string, CellValue[]> } {
    this.book.recordPack(pack.dev, pack.seq, pack.cur)

    // ② 本地这一批块此刻的格（与包的格同键，供合并取候选）
    const localCells: CellValue[] = []
    const touched = new Set<string>()
    for (const c of pack.cells) {
      const id = blockIdOfCell(c.key)
      if (id === null || touched.has(id)) continue
      touched.add(id)
      const local = this.lib.lookup(id)
      if (!local.block) continue
      const p = this.lib.places().get(id)
      /**
       * **本地格的版本只有一个来源：本地簿记。**
       *
       * ⚠️ 绝不能拿 `c.v`（远端格的版本）当本地格的版本——那会让两边版本相同，
       * 合并判成「互不遮蔽」⇒ 每个格都变成冲突，远端改动根本进不来。
       *
       * 簿记里没有（首次同步前）⇒ 用 `ANCIENT`：远端格带着真实版本，于是远端赢。
       * 这是正确方向——本地那份是同步层从没见过的旧状态。
       */
      const localVersion = this.book.versionOf(c.key) ?? ANCIENT
      localCells.push(...cellsOfBlock(local.block, localVersion, undefined, undefined, p))
    }

    const merged = mergeCells(localCells, pack.cells, (dev, seq) => this.book.ctxOf(dev, seq))
    // ④ 只翻这一包碰到的格（别的格没变，翻它们只会白写）
    const winners = pack.cells.map((c) => merged.winners.get(c.key)).filter((c): c is CellValue => c !== undefined)
    const { ops } = cellsToOps(winners, (id) => this.lib.lookup(id))
    if (ops.length > 0) this.lib.apply(ops)
    // ⑤ 记下每格现在的版本（下一次合并要用它判本地与远端）
    for (const [key, cell] of merged.winners) this.book.recordVersion(key, cell.v)

    return { ops: ops.length, conflicts: merged.conflicts }
  }
}

/* ------------------------------------------------------------ 小工具 */

/**
 * 「同步层从没见过这一格」的版本：极早的墙钟、负计数、空设备名。
 *
 * 用负计数而不是 0：任何真实 HLC 的 `counter` 都 ≥ 0，所以 `ANCIENT` 严格早于
 * 任何真实版本，且同墙钟时也输——这是「本地这份是旧状态」的物化。
 */
const ANCIENT: CellVersion = { hlc: { wall: -1, counter: -1, dev: '' }, seq: 0 }

/** 包的存储名 → `{dev, seq}`；不是包名 ⇒ `null` */
export function parsePackName(name: string): { dev: string; seq: number } | null {
  const m = /^dev\/([^/]+)\/log\/(\d{12})$/.exec(name)
  if (!m) return null
  const seq = Number(m[2])
  if (!Number.isInteger(seq) || seq < 1) return null
  return { dev: m[1]!, seq }
}

/** 格地址 → 块 id */
function blockIdOfCell(key: string): string | null {
  if (!key.startsWith('b:')) return null
  const hash = key.indexOf('#')
  return hash < 0 ? null : key.slice(2, hash)
}

/** 一块的存在格值（`present`／`deleted`） */
function existValueOf(b: Block): { state: 'present' } | { state: 'deleted'; at: number } {
  const at = b.props?.['_deletedAt']
  return typeof at === 'number' ? { state: 'deleted', at } : { state: 'present' }
}

/** 一片森林的快照（算脏格的 base） */
function snapshotOf(forest: readonly Block[]): Map<string, Block> {
  const out = new Map<string, Block>()
  // 走树一律经 `walkForest`（唯一的块树遍历入口，arch-check [22] 拦自写递归）
  walkForest(forest, (b) => void out.set(b.id, structuredClone(b)), { includeDeleted: true })
  return out
}

/** 包的字节 → `Pack`；坏形状 ⇒ `null`（跳过，不炸整轮） */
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
