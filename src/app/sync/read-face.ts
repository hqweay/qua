/**
 * **同步 push 的编排：一页一页读、一轮一轮推**（纯编排，不碰 DOM / 不碰 SQL）。
 *
 * ## 它回答什么、不回答什么
 *
 * 回答：「脏块分几页、每页读谁、ack 什么时候写、全量断点怎么走、孤儿什么时候补」。
 * 不回答：「块从模型还是从库读」（`readEntries` 由装配层给）、「包怎么封」（引擎）、
 * 「全量开关怎么落盘」（主进程）。把这几格抽成依赖之后，这一层能用一个假 deps 单测——
 * 它原先住在 `main.ts` 里，是同步读面唯一没有回归网的复杂路径。
 *
 * ## 三条纪律（改之前先读）
 *
 * 1. **ack 只在最后一批**：中途失败 ⇒ 不确认水位，下一轮整批重来（hash 过滤幂等）。
 * 2. **全量先推进断点、最后才关开关**：孤儿哈希补完才 `finishFull`；中途失败
 *    `dirty_all` 仍开着，下一轮从断点续扫。
 * 3. **断点按 id 定位**：同一轮里结构序缓存不变，删除的块仍在序里；跨重启找不到
 *    断点就从 0 重扫（hash 过滤让重复发送无害）。
 */
import type { Block } from '../../core/model/model.ts'
import type { Hlc } from '../../core/sync/cells.ts'
import type { PushInput, PushResult, SyncBlockEntry } from '../../core/sync/engine.ts'

/** 编排依赖（装配层注入：真实现走 IPC + 引擎；测试用假件） */
export interface ReadFaceDeps {
  /** 按 id 取「块＋落点」：已装载且祖先链完整读模型，否则读库行 */
  readEntries(ids: readonly string[]): Promise<SyncBlockEntry[]>
  /** 全库结构序（父先于子）；同一轮由装配层缓存 */
  order(): Promise<string[]>
  /** 引擎 push（协议在引擎里，这里只决定「推哪一批、ack 什么」） */
  push(tick: () => Hlc, input: PushInput): Promise<PushResult>
  /** 开始一轮全量（记起始水位）；false ⇒ 主进程没接住，整轮失败 */
  beginFull(): Promise<boolean>
  /** 扫描前就被清除的块的残留哈希（全量收尾补删除格） */
  orphanHashes(): Promise<{ ids: readonly string[]; rows: readonly { key: string; hash: string }[] }>
}

/** 一页的块数：限制单次回包与包大小（与首同步的页一致） */
const PAGE = 200

/**
 * **推脏块**：按页读、按页推；最后一批带脏水位确认。
 *
 * @returns 实际发出的包数（没变化的页不出包，快照判据按它累计）
 */
export async function pushDirty(
  deps: ReadFaceDeps,
  tick: () => Hlc,
  ids: readonly string[],
  watermark: number,
  onBlocks?: (hit: readonly Block[]) => void,
): Promise<number> {
  let packs = 0
  for (let i = 0; i < ids.length; i += PAGE) {
    const page = ids.slice(i, i + PAGE)
    const entries = await deps.readEntries(page)
    onBlocks?.(entries.map((e) => e.block))
    const last = i + PAGE >= ids.length
    const r = await deps.push(tick, {
      blockIds: page,
      blocks: entries,
      ...(last ? { ack: { dirtySeq: watermark } } : {}),
    })
    if (r.pushed) packs++
  }
  /**
   * **零脏块也要推一次**：purge 之后没有要发的格（脏行还被墓碑过滤掉了），
   * 但**墓碑本身必须随包走**，而且那批墓碑脏行也要 ack 掉。漏掉这一推，
   * 对端永远收不到「这块被彻底删了」。
   */
  if (ids.length === 0) {
    const r = await deps.push(tick, { blockIds: [], blocks: [], ack: { dirtySeq: watermark } })
    if (r.pushed) packs++
  }
  return packs
}

/**
 * **首同步 / dirty_all 的分页全量**：结构序切页、断点随包写回、孤儿哈希收尾。
 *
 * @param fullAfter `null` 未开始 / `''` 已开始尚无页 / 上一页最后一个块 id
 * @returns 实际发出的包数
 */
export async function pushFullPass(
  deps: ReadFaceDeps,
  tick: () => Hlc,
  fullAfter: string | null,
  onBlocks?: (hit: readonly Block[]) => void,
): Promise<number> {
  if (fullAfter === null) {
    if (!(await deps.beginFull())) throw new Error('sync: full-pass start failed')
  }
  const order = await deps.order()
  let start = 0
  if (fullAfter !== null && fullAfter !== '') {
    const i = order.indexOf(fullAfter)
    // 断点找不到（那一块在扫描期间被清除）⇒ 从头再扫；hash 过滤让重复发送无害
    start = i >= 0 ? i + 1 : 0
  }
  let packs = 0
  for (let i = start; i < order.length; i += PAGE) {
    const page = order.slice(i, i + PAGE)
    const entries = await deps.readEntries(page)
    onBlocks?.(entries.map((e) => e.block))
    const r = await deps.push(tick, {
      blockIds: page,
      blocks: entries,
      // 先推进断点；关开关留给下面的收尾（孤儿也要先补）
      ack: { fullAfter: page[page.length - 1] ?? null },
    })
    if (r.pushed) packs++
  }
  /**
   * **收尾**：已清除块的属性/元素删除格 ＋ 同一事务里关全量开关。
   * 失败 ⇒ 这里抛出，`dirty_all` 仍开着，下一轮重扫。
   */
  const orphans = await deps.orphanHashes()
  const hashes = new Map(orphans.rows.map((r) => [r.key, r.hash]))
  const tail = await deps.push(tick, {
    blockIds: orphans.ids,
    blocks: [],
    ...(orphans.ids.length > 0 ? { hashes } : {}),
    ack: { finishFull: true },
  })
  if (tail.pushed) packs++
  return packs
}

/**
 * 已成功 push 的格可能引用尚未传输的资产。即使随后的 pull 被拒收，仍尝试本轮资产
 * 同步，让对端可拿到已发布引用的字节。保留原 pull 错误，不推进其游标、不伪报成功。
 * push 未完成时调用方不进入本函数。
 */
export async function pullWithAssets<T>(
  pull: () => Promise<T>,
  assets: () => Promise<void>,
  onAssetFailure: (error: unknown) => void,
): Promise<T> {
  let result: T
  try {
    result = await pull()
  } catch (error) {
    try {
      await assets()
    } catch (assetError) {
      onAssetFailure(assetError)
    }
    throw error
  }
  await assets()
  return result
}
