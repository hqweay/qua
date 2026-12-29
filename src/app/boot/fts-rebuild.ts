/**
 * **FTS 的流式后台重建**（层 5 bulk）：按顶层根逐批「读子树 → 算索引行 → 同队列落盘」，
 * 全部成功才置 `fts_state='ready'`。
 *
 * ## 为什么必须有这一条
 *
 * 工作集模式下启动路径不读全库，内存森林只有已装载块——旧的整森林重建
 * （`rebuild.ts`）会把索引建残，所以被 `isPartial` 闸住。结果是新库（种子后）/
 * 分词器升版的库永远停在 `pending`，⌘K 显式空。流式重建补上这一段：
 * 读的单位是根（与派生重建同形状），内存 O(单棵子树)，落盘每根一个小事务，
 * 与用户输入在同一串行队列里交错。
 *
 * ## helper 闭包
 *
 * 索引文本不只来自切片自己的块：tag 行要标签块的名字、prop 行要定义块的 kind、
 * link 行要引用目标的现算名。切片森林里没有跨子树的块 ⇒ 每根先算 helper 清单，
 * 缺的按 id 从库里补进来（`ftsWantedIds` 是唯一判据）。缺一个，那个来源行就
 * 静默少词——搜标签名找不到归属块这种错，用户只能感知为「搜索不可信」。
 *
 * ## 失败与 dirty
 *
 * 与派生重建同一条承诺：**有失败就不置 ready**。清表在开头、状态先落 building，
 * 失败/取消都压回 pending（内存 indexer 同步 failRebuild），读面降级扫描；
 * 重建期间的编辑被增量路径跳过（两份身份不能并存）⇒ 结尾按 dirty 判据重试一轮
 * （与整森林重建同一上限）；跑不完的部分等下次重来。清表发生在开头——迁移老库
 * （索引已 ready）根本不会进这条路径，所以「建一半失败」只发生在本来就没有可用
 * 索引的库上；手动重建则本来就要覆盖全表。
 */
import { rowsToWorkspace, type RowWrite } from '../../core/storage/db-rows.ts'
import { META_KEYS } from '../../core/identity/library.ts'
import { FTS_TOKENIZER_VERSION } from '../../core/search/tokenizer.ts'
import { ftsWantedIds } from '../../core/search/rows.ts'
import type { Block } from '../../core/model/model.ts'
import { walkForest } from '../../core/model/walk.ts'
import type { SearchIndexer } from '../search/indexer.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import type { WorkspaceStore } from '../../core/storage/index.ts'

export interface FtsRebuildDeps {
  client: LibraryClient
  store: WorkspaceStore
  indexer: SearchIndexer
  onProgress?: (done: number, total: number) => void
  shouldCancel?: () => boolean
}

export interface FtsRebuildResult {
  ok: boolean
  done: number
  total: number
  failed: number
  reason?: 'read' | 'write' | 'cancel' | 'dirty'
}

function meta(key: string, value: string): RowWrite {
  return { table: 'meta', op: 'upsert', key: { key }, values: { value } }
}

/** 整森林重建的脏判据重试上限（同一份答案，不另写一份） */
const MAX_ATTEMPTS = 4

async function markPending(store: WorkspaceStore): Promise<void> {
  try {
    await store.commitRaw([meta(META_KEYS.ftsState, 'pending')])
  } catch (e) {
    console.warn('[fts] mark pending failed:', e instanceof Error ? e.message : String(e))
  }
}

export async function rebuildFtsStreaming(deps: FtsRebuildDeps): Promise<FtsRebuildResult> {
  let last: FtsRebuildResult = { ok: false, done: 0, total: 0, failed: 0, reason: 'read' }
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (deps.shouldCancel?.()) {
      deps.indexer.failRebuild()
      await markPending(deps.store)
      return { ...last, ok: false, reason: 'cancel' }
    }
    let rootsResult: Awaited<ReturnType<LibraryClient['roots']>>
    try {
      rootsResult = await deps.client.roots()
    } catch (e) {
      console.warn('[fts] root list failed:', e instanceof Error ? e.message : String(e))
      deps.indexer.failRebuild()
      await markPending(deps.store)
      return { ok: false, done: 0, total: 0, failed: 0, reason: 'read' }
    }
    if (rootsResult.status !== 'ok') {
      console.warn('[fts] root list failed:', rootsResult.status === 'error' ? rootsResult.error : rootsResult.status)
      deps.indexer.failRebuild()
      await markPending(deps.store)
      return { ok: false, done: 0, total: 0, failed: 0, reason: 'read' }
    }
    const roots = rootsResult.value
    let pass: PassResult
    try {
      pass = await rebuildPass(deps, roots)
    } catch (e) {
      console.warn('[fts] rebuild pass failed:', e instanceof Error ? e.message : String(e))
      deps.indexer.failRebuild()
      await markPending(deps.store)
      return { ...last, ok: false, total: roots.length, reason: 'write' }
    }
    last = pass.result
    if (pass.cancelled) return pass.result
    if (!pass.ok || !pass.dirty) return pass.result
    // 期间有编辑被跳过：索引还差一批——按当前内容再来一轮（整森林重建同一条规则）
  }
  return { ...last, ok: false, reason: 'dirty' }
}

type PassResult = {
  ok: boolean
  dirty: boolean
  cancelled: boolean
  result: FtsRebuildResult
}

async function rebuildPass(deps: FtsRebuildDeps, roots: readonly string[]): Promise<PassResult> {
  const { indexer } = deps
  indexer.beginRebuild()
  const reset = await deps.store.commitRaw([
    { table: 'BlockFTS', op: 'clear', key: {} },
    { table: 'BlockFTSMap', op: 'clear', key: {} },
    // 子串索引与正文行同址：正文行从空重铺，它也必须同批清空（否则旧 rowid 会撞 UNIQUE）
    { table: 'BlockGram', op: 'clear', key: {} },
    { table: 'BlockCand', op: 'clear', key: {} },
    meta(META_KEYS.ftsState, 'building'),
    meta(META_KEYS.ftsRowidSeq, '0'),
  ])
  if (!reset.ok) {
    console.warn('[fts] reset failed:', String(reset.error))
    indexer.failRebuild()
    await markPending(deps.store)
    return {
      ok: false,
      dirty: false,
      cancelled: false,
      result: { ok: false, done: 0, total: roots.length, failed: roots.length, reason: 'write' },
    }
  }

  let done = 0
  let failed = 0
  let readFailed = false
  let writeFailed = false
  for (const rootId of roots) {
    if (deps.shouldCancel?.()) {
      indexer.failRebuild()
      await markPending(deps.store)
      return {
        ok: false,
        dirty: false,
        cancelled: true,
        result: { ok: false, done, total: roots.length, failed, reason: 'cancel' },
      }
    }
    const doc = await deps.client.doc([rootId])
    if (doc.status !== 'ok') {
      console.warn('[fts] root read failed:', rootId, doc.status === 'error' ? doc.error : doc.status)
      readFailed = true
      failed++
      continue
    }
    if (deps.shouldCancel?.()) {
      indexer.failRebuild()
      await markPending(deps.store)
      return {
        ok: false,
        dirty: false,
        cancelled: true,
        result: { ok: false, done, total: roots.length, failed, reason: 'cancel' },
      }
    }
    const forest = rowsToWorkspace(doc.value.rows).blocks
    const ids = new Set<string>()
    walkForest(
      forest,
      (b) => {
        ids.add(b.id)
      },
      { includeDeleted: false },
    )
    // helper 闭包：跨子树的标签/定义/引用目标从库里补齐，来源文本才与整森林重建同解
    const wanted = ftsWantedIds({ blocks: forest, activeId: '', savedAt: 0 }, ids)
    const have = new Set(ids)
    const missing = wanted.filter((id) => !have.has(id))
    let helperBlocks: Block[] = []
    if (missing.length > 0) {
      const h = await deps.client.blocks(missing)
      if (h.status !== 'ok') {
        console.warn('[fts] helper read failed:', rootId, h.status === 'error' ? h.error : h.status)
        readFailed = true
        failed++
        continue
      }
      helperBlocks = rowsToWorkspace(h.value).blocks
    }
    if (deps.shouldCancel?.()) {
      indexer.failRebuild()
      await markPending(deps.store)
      return {
        ok: false,
        dirty: false,
        cancelled: true,
        result: { ok: false, done, total: roots.length, failed, reason: 'cancel' },
      }
    }
    let built: Awaited<ReturnType<typeof indexer.planRebuild>>
    try {
      built = await indexer.planRebuild(
        { blocks: [...forest, ...helperBlocks], activeId: '', savedAt: 0 },
        ids,
      )
    } catch (e) {
      // 分词器（worker）抛错：这根建不了，但 rebuilding 标志必须放掉——
      // 卡在 building 等于把整场的增量索引一起禁掉
      console.warn('[fts] tokenize failed:', rootId, e instanceof Error ? e.message : String(e))
      indexer.failRebuild()
      await markPending(deps.store)
      return {
        ok: false,
        dirty: false,
        cancelled: false,
        result: { ok: false, done, total: roots.length, failed: failed + 1, reason: 'write' },
      }
    }
    const saved = await deps.store.commitRaw([
      ...built.writes,
      meta(META_KEYS.ftsRowidSeq, String(indexer.currentRowid)),
    ])
    if (!saved.ok) {
      console.warn('[fts] root write failed:', rootId, String(saved.error))
      writeFailed = true
      indexer.failRebuild()
      await markPending(deps.store)
      return {
        ok: false,
        dirty: false,
        cancelled: false,
        result: { ok: false, done, total: roots.length, failed: failed + 1, reason: 'write' },
      }
    }
    done++
    deps.onProgress?.(done, roots.length)
  }

  // 全部成功才置 ready；有失败把状态拉回 pending（增量索引恢复接流，下次打开再来）
  if (failed > 0 || done < roots.length) {
    indexer.failRebuild()
    await markPending(deps.store)
    return {
      ok: false,
      dirty: false,
      cancelled: false,
      result: {
        ok: false,
        done,
        total: roots.length,
        failed,
        reason: writeFailed ? 'write' : readFailed ? 'read' : 'read',
      },
    }
  }
  if (indexer.dirtyDuringBuild) {
    await markPending(deps.store)
    indexer.endRebuild(FTS_TOKENIZER_VERSION, true)
    return {
      ok: true,
      dirty: true,
      cancelled: false,
      result: { ok: false, done, total: roots.length, failed, reason: 'dirty' },
    }
  }
  const ready = await deps.store.commitRaw([
    meta(META_KEYS.ftsState, 'ready'),
    meta(META_KEYS.ftsTokenizer, FTS_TOKENIZER_VERSION),
    meta(META_KEYS.ftsRowidSeq, String(indexer.currentRowid)),
  ])
  if (!ready.ok) {
    indexer.failRebuild()
    await markPending(deps.store)
    return {
      ok: false,
      dirty: false,
      cancelled: false,
      result: { ok: false, done, total: roots.length, failed, reason: 'write' },
    }
  }
  const clean = indexer.endRebuild(FTS_TOKENIZER_VERSION, false)
  if (!clean) {
    await markPending(deps.store)
    return {
      ok: true,
      dirty: true,
      cancelled: false,
      result: { ok: false, done, total: roots.length, failed, reason: 'dirty' },
    }
  }
  return {
    ok: true,
    dirty: false,
    cancelled: false,
    result: { ok: true, done, total: roots.length, failed },
  }
}
