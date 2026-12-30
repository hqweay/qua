/**
 * **派生表的流式重建**（层 5 bulk 的第一片）：按顶层根逐个「读子树 → 算派生行」，
 * 累计到写入预算后同队列落盘，跑完置 `derived_state='ready'`。
 *
 * ## 为什么按根逐批，而不是一次全量
 *
 * 一次全量要把整库行读进渲染层（那是层 1 消灭掉的形状）；逐根批的内存是
 * O(单棵子树 + 写入预算)，落盘是有界的小批事务——与用户输入的写入在同一队列里交错，
 * 不抢锁也不阻塞首帧。失败按根记账：**有失败就不置 ready**（半表比空表更危险，
 * ready 是「可以信」的承诺）。
 *
 * ## 清表＋pending 是重建的一部分
 *
 * 重建先清 `BlockIndex`／`BlockRelation`／`BlockDateRef` 并把状态落成 `pending`，
 * 再逐根铺；这样孤儿行、旧段值、错边都能被修掉，半途失败/取消也不会留下
 * 「一半新表 + ready」。清表与状态同一批，读者只会在 pending 下退回扫描/宽候选。
 *
 * ⚠️ **顶层的段值必须先整层分配好**（`topRanksOf`）：逐根算时每棵只有一个顶层根，
 * 段编码会把每一根都铺成段 1。撞车后候选流按 `path > cursor` 翻页会静默少行。
 * 读存量段值只为少改路径；撞车/缺失/乱序一律按文档序整层重铺。
 *
 * ## 与并发编辑的交接
 *
 * 重建期间用户改了某块 ⇒ 增量写可能落在已清/半铺的表上，和逐根旧快照互相覆盖。
 * 调用方给 `revision` 时，一轮覆盖前后修订号变了就把整轮判脏重来（最多四轮）；
 * 仍不干净则保持 pending，交给下一次（读面仍能退回扫描/宽候选）。
 */
import { DERIVED_PATH_VERSION, META_KEYS } from '../../core/identity/library.ts'
import { derivedRowWrites, derivedRowsOf, topRanksOf } from '../../core/storage/derived-rows.ts'
import { rowsToWorkspace, type RowWrite } from '../../core/storage/db-rows.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import type { WorkspaceStore } from '../../core/storage/index.ts'

export interface DerivedRebuildDeps {
  client: LibraryClient
  store: WorkspaceStore
  onProgress?: (done: number, total: number) => void
  shouldCancel?: () => boolean
  /** 这一轮覆盖前后模型修订号变了 ⇒ 重建与并发编辑赛跑，整轮作废重来 */
  revision?: () => number
}

export interface DerivedRebuildResult {
  ok: boolean
  done: number
  total: number
  failed: number
  reason?: 'read' | 'write' | 'cancel' | 'dirty'
}

const MAX_ATTEMPTS = 4
const DERIVED_WRITE_BATCH_LIMIT = 256

function meta(key: string, value: string): RowWrite {
  return { table: 'meta', op: 'upsert', key: { key }, values: { value } }
}

/** 失败时把状态压回 pending（尽力而为：写不进去也不掩盖原来的失败） */
async function markPending(store: WorkspaceStore): Promise<void> {
  try {
    await store.commitRaw([meta(META_KEYS.derivedState, 'pending')])
  } catch (e) {
    console.warn('[derived] mark pending failed:', e instanceof Error ? e.message : String(e))
  }
}

async function existingTopRows(client: LibraryClient): Promise<{ block: string; path: string }[]> {
  const readChildren = client.indexChildren?.bind(client)
  if (!readChildren) return []
  const prev = await readChildren(null)
  if (prev.status === 'ok') return prev.value
  console.warn('[derived] top-level index read failed:', prev.status === 'error' ? prev.error : prev.status)
  return []
}

export async function rebuildDerivedTables(deps: DerivedRebuildDeps): Promise<DerivedRebuildResult> {
  let last: DerivedRebuildResult = { ok: false, done: 0, total: 0, failed: 0 }
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (deps.shouldCancel?.()) {
      await markPending(deps.store)
      return { ...last, ok: false, reason: 'cancel' }
    }
    const revBefore = deps.revision?.()
    const rootsResult = await deps.client.roots()
    if (rootsResult.status !== 'ok') {
      console.warn('[derived] root list failed:', rootsResult.status === 'error' ? rootsResult.error : rootsResult.status)
      await markPending(deps.store)
      return { ok: false, done: 0, total: 0, failed: 0, reason: 'read' }
    }
    const roots = rootsResult.value
    /**
     * **顶层段要先整层分配好，再逐根写。** 逐根算时每棵子树只有一个顶层根，
     * 编码器会把段 1 给每一根（37 个根同段：`docWindow` 跨根、候选流 `path > cursor`
     * 跳行）。分配见 `topRanksOf`：优先保留存量段值，撞车/缺失/乱序才按文档序重铺。
     */
    const ranks = topRanksOf(roots, await existingTopRows(deps.client))
    const pass = await rebuildPass(deps, roots, ranks)
    last = pass.result
    if (pass.cancelled) return pass.result
    if (!pass.ok) return pass.result
    if (revBefore !== undefined && deps.revision?.() !== revBefore) continue
    const saved = await deps.store.commitRaw([
      meta(META_KEYS.derivedState, 'ready'),
      meta(META_KEYS.derivedPathVersion, DERIVED_PATH_VERSION),
    ])
    if (!saved.ok) {
      console.warn('[derived] ready write failed:', String(saved.error))
      return { ok: false, done: pass.result.done, total: roots.length, failed: pass.result.failed + 1, reason: 'write' }
    }
    return { ok: true, done: pass.result.done, total: roots.length, failed: pass.result.failed }
  }
  return { ...last, ok: false, reason: 'dirty' }
}

async function rebuildPass(
  deps: DerivedRebuildDeps,
  roots: readonly string[],
  ranks: readonly number[],
): Promise<{ ok: boolean; cancelled: boolean; result: DerivedRebuildResult }> {
  const reset = await deps.store.commitRaw([
    { table: 'BlockIndex', op: 'clear', key: {} },
    { table: 'BlockRelation', op: 'clear', key: {} },
    { table: 'BlockDateRef', op: 'clear', key: {} },
    meta(META_KEYS.derivedState, 'pending'),
  ])
  if (!reset.ok) {
    console.warn('[derived] reset failed:', String(reset.error))
    await markPending(deps.store)
    return {
      ok: false,
      cancelled: false,
      result: { ok: false, done: 0, total: roots.length, failed: roots.length, reason: 'write' },
    }
  }

  let done = 0
  let failed = 0
  let readFailed = false
  let writeFailed = false
  let pendingWrites: RowWrite[] = []
  let pendingRoots = 0

  const flush = async (): Promise<void> => {
    if (pendingRoots === 0) return
    const rootsInBatch = pendingRoots
    const writes = pendingWrites
    pendingWrites = []
    pendingRoots = 0
    const saved = await deps.store.commitRaw(writes)
    if (!saved.ok) {
      console.warn('[derived] root batch write failed:', String(saved.error))
      writeFailed = true
      failed += rootsInBatch
      return
    }
    for (let i = 0; i < rootsInBatch; i++) {
      done++
      deps.onProgress?.(done, roots.length)
    }
  }

  const cancel = async (): Promise<{ ok: false; cancelled: true; result: DerivedRebuildResult }> => {
    await flush()
    await markPending(deps.store)
    return {
      ok: false,
      cancelled: true,
      result: { ok: false, done, total: roots.length, failed, reason: 'cancel' },
    }
  }

  for (const [i, rootId] of roots.entries()) {
    if (deps.shouldCancel?.()) return cancel()
    const doc = await deps.client.doc([rootId])
    if (doc.status !== 'ok') {
      console.warn('[derived] root read failed:', rootId, doc.status === 'error' ? doc.error : doc.status)
      readFailed = true
      failed++
      continue
    }
    if (deps.shouldCancel?.()) return cancel()
    const forest = rowsToWorkspace(doc.value.rows).blocks
    // `doc(root)` 的契约是一棵子树；根数不对说明读面坏了——不把一格 rank 乱铺到别处
    if (forest.length !== 1 || forest[0]!.id !== rootId) {
      console.warn('[derived] root read does not match requested root:', rootId, `top=${forest.length}`)
      readFailed = true
      failed++
      continue
    }
    const rootWrites = derivedRowWrites(derivedRowsOf(forest, { topRanks: [ranks[i]!] }))
    if (pendingRoots > 0 && pendingWrites.length + rootWrites.length > DERIVED_WRITE_BATCH_LIMIT) await flush()
    if (pendingWrites.length === 0) pendingWrites = rootWrites
    else for (const write of rootWrites) pendingWrites.push(write)
    pendingRoots++
    if (pendingWrites.length >= DERIVED_WRITE_BATCH_LIMIT) await flush()
  }

  await flush()
  if (deps.shouldCancel?.()) return cancel()

  // 全部成功才置 ready：半表比空表更危险（ready 是「可以信」的承诺）
  if (failed > 0 || done < roots.length) {
    await markPending(deps.store)
    return {
      ok: false,
      cancelled: false,
      result: { ok: false, done, total: roots.length, failed, reason: writeFailed ? 'write' : readFailed ? 'read' : 'write' },
    }
  }
  return { ok: true, cancelled: false, result: { ok: true, done, total: roots.length, failed: 0 } }
}
