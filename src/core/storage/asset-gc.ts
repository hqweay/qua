/**
 * **库内资产的引用清理判据**（纯逻辑；零 DOM、零 I/O 实现）。
 *
 * 判据只有一份：`assetRefsOfForest`（`core/sync/asset-refs.ts`）。这里只回答两件事：
 *   · 拿完整森林 ＋ 资产索引，哪些库内资产没有被任何块/属性引用；
 *   · 怎样从库读端口把**全库**森林分段取全（工作集模式内存里只有当前视图，不能拿它判引用）。
 *
 * 安全取舍：
 *   · 引用判据按「所有属性都可能是 asset 类」收集——属性定义缺失/回收站里时也不漏，
 *     宁可少删一份（多留一个未使用资产），不误删一份仍被引用的字节；
 *   · 软删块也在森林里（`includeDeleted`）：回收站可恢复，它引用的资产不算无引用；
 *   · 资产索引里只有库内资产；外链（`http(s)://…`）不在索引里，也不会被这里碰；
 *   · OCR 文本等派生记录住在资产行上，不算用户引用；删行时随行清掉。
 */
import {
  ASSET_DELETE_BATCH,
  extOf,
  type AssetDeleteFailure,
  type AssetDeleteResult,
  type AssetMeta,
} from '../infra/assets.ts'
import type { Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { assetRefsOfForest } from '../sync/asset-refs.ts'
import { rowsToWorkspace } from './db-rows.ts'
import type { LibraryClient } from './library-client.ts'

/** 一份可清理的库内资产（先按 hash 稳定排序，给确认框与结果计数同一份口径） */
export interface UnusedAsset {
  hash: string
  mime: string
  size: number
  /** 规范库内路径（相对库目录、POSIX 分隔）：`assets/<桶>/<hash>.<ext>` */
  path: string
  createdAt: number
}

export interface AssetGcScan {
  /** 资产索引里的库内资产总数（按 hash 去重） */
  totalCount: number
  totalBytes: number
  /** 至少被一个块/属性引用的库内资产数 */
  referencedCount: number
  /** 未被任何块/属性引用的库内资产（按 hash 升序） */
  unused: UnusedAsset[]
  unusedCount: number
  /** 可释放字节：按未使用资产索引行的 size 求和；文件缺失的行仍计其声明大小 */
  unusedBytes: number
}

/**
 * **扫描无引用资产**：`forest` 必须是库里全部的块（含软删块与未装载块）；
 * 只拿当前工作集会把「在别的页/回收站里被引用」的资产误判成未使用。
 */
export function scanUnusedAssets(forest: readonly Block[], assets: readonly AssetMeta[]): AssetGcScan {
  // 定义表可能缺失或定义块在回收站里：把每个属性名都当 asset 类读，值形状由
  // assetRefKindOf 挡住（只认库内 hash/外链），保守地多留，不误删。
  const referenced = new Set(assetRefsOfForest(forest, { isAssetProp: () => true }))
  const seen = new Set<string>()
  const unused: UnusedAsset[] = []
  let totalBytes = 0
  let referencedCount = 0
  for (const asset of assets) {
    if (seen.has(asset.hash)) continue
    seen.add(asset.hash)
    totalBytes += asset.size
    if (referenced.has(asset.hash)) {
      referencedCount++
      continue
    }
    unused.push({
      hash: asset.hash,
      mime: asset.mime,
      size: asset.size,
      path: `assets/${asset.hash.slice(0, 2)}/${asset.hash}.${extOf(asset.mime)}`,
      createdAt: asset.createdAt,
    })
  }
  unused.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
  const unusedBytes = unused.reduce((n, a) => n + a.size, 0)
  return { totalCount: seen.size, totalBytes, referencedCount, unused, unusedCount: unused.length, unusedBytes }
}

/** 一次从库读端口取回的块数（限制单次 IPC 回包与内存峰值） */
const BLOCK_PAGE = 400

/**
 * **按批删除无引用资产**：按 IPC 批上限把 hash 分片，累积每批的 deleted／failed。
 * 函数自身只编排顺序；任何一批抛错立即透传，调用方按已删部分刷新索引。
 */
export async function deleteAssetsInBatches(
  hashes: readonly string[],
  del: (batch: readonly string[]) => Promise<AssetDeleteResult>,
  batchSize: number = ASSET_DELETE_BATCH,
): Promise<AssetDeleteResult> {
  const deleted: string[] = []
  const failed: AssetDeleteFailure[] = []
  const uniq = [...new Set(hashes)]
  const size = Math.max(1, Math.floor(batchSize))
  for (let i = 0; i < uniq.length; i += size) {
    const r = await del(uniq.slice(i, i + size))
    deleted.push(...r.deleted)
    failed.push(...r.failed)
  }
  return { deleted, failed }
}

/**
 * **取全库森林**（含未装载块与软删块）：按全库结构序分页读库行，再用唯一解码器还原。
 *
 * 工作集模式下内存里的 `blocks.blocks` 只是当前视图的子树；拿它当全库判引用会误删
 * 其它页的资产。这里走既有同步读面（`syncOrder` ＋ `syncBlocks`），不新增主进程语义。
 * 扫描期间若有块被并发清除（序里的 id 读不到块）就整次失败——宁可让用户重试，
 * 也不在「森林不完整」的假设下删字节。
 */
export async function collectAllBlocks(
  client: Pick<LibraryClient, 'syncOrder' | 'syncBlocks'>,
): Promise<Block[]> {
  const order = await client.syncOrder()
  if (order.status !== 'ok') {
    throw new Error(`asset-gc: block order read failed (${order.status === 'error' ? order.error : order.status})`)
  }
  const ids = order.value
  const out: Block[] = []
  for (let i = 0; i < ids.length; i += BLOCK_PAGE) {
    const page = ids.slice(i, i + BLOCK_PAGE)
    const rows = await client.syncBlocks(page)
    if (rows.status !== 'ok') {
      throw new Error(`asset-gc: block read failed (${rows.status === 'error' ? rows.error : rows.status})`)
    }
    const forest = rowsToWorkspace(rows.value).blocks
    const got = new Set<string>()
    walkForest(
      forest,
      (b) => {
        out.push(b)
        got.add(b.id)
      },
      { includeDeleted: true },
    )
    for (const id of page) {
      if (!got.has(id)) throw new Error(`asset-gc: block vanished during scan (${id})`)
    }
  }
  return out
}
