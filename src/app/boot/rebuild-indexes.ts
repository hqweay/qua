/**
 * **「重建所有索引」的统一编排**：当前库的派生表（位置/关系/日期引用）与检索索引
 * （全文/子串/拼音）依次从内容行重算；两套都只读库里的根并逐流程式落盘。
 *
 * ## 范围
 *
 * 只碰派生表与索引状态：内容表（Block/BlockProperty/BlockAlias/BlockList）、
 * settings、同步簿记、资产字节与 OCR 文本都不在这条路上。桌面工作集只装了部分块，
 * 不能拿内存森林重建——两条流式重建都按 `client.roots()` 从库里逐根读。
 * 浏览器单库没有持久表，`persistent:false` 时显式跳过（由装配层刷新内存缓存/视图）。
 *
 * ## 取消与失败
 *
 * `shouldCancel` 在换库/失活时立刻让两条重建收尾；它们自己把状态留成 pending，
 * 不写 ready。任一条失败都返回 `ok:false`（另一条仍尽量尝试），由调用方如实提示。
 */
import type { LibraryClient } from '../../core/storage/library-client.ts'
import type { WorkspaceStore } from '../../core/storage/index.ts'
import type { SearchIndexer } from '../search/indexer.ts'
import { rebuildDerivedTables, type DerivedRebuildResult } from './derived-rebuild.ts'
import { rebuildFtsStreaming, type FtsRebuildResult } from './fts-rebuild.ts'

export interface RebuildIndexesDeps {
  /** 这个宿主有没有可重建的持久派生索引（桌面库有；浏览器单库没有） */
  persistent: boolean
  client: LibraryClient
  store: WorkspaceStore
  indexer: SearchIndexer
  /** 并发编辑判据：一轮重建前后修订号变了就作废重来 */
  revision?: () => number
  /** 换库/失活判据：true ⇒ 立刻取消，不写 ready */
  shouldCancel?: () => boolean
}

export interface RebuildIndexesResult {
  ok: boolean
  /** 当前宿主没有持久索引可重建（浏览器单库）：装配层只刷新缓存/视图 */
  skipped: boolean
  derived?: DerivedRebuildResult
  fts?: FtsRebuildResult
  reason?: 'cancelled' | 'derived' | 'fts' | 'error'
  /** `reason==='error'` 时的可显示原因 */
  error?: string
}

export async function rebuildAllIndexes(deps: RebuildIndexesDeps): Promise<RebuildIndexesResult> {
  if (!deps.persistent) return { ok: true, skipped: true }
  if (deps.shouldCancel?.()) return { ok: false, skipped: false, reason: 'cancelled' }
  try {
    const derived = await rebuildDerivedTables({
      client: deps.client,
      store: deps.store,
      ...(deps.revision ? { revision: deps.revision } : {}),
      ...(deps.shouldCancel ? { shouldCancel: deps.shouldCancel } : {}),
    })
    if (deps.shouldCancel?.()) {
      return { ok: false, skipped: false, derived, reason: 'cancelled' }
    }
    const fts = await rebuildFtsStreaming({
      client: deps.client,
      store: deps.store,
      indexer: deps.indexer,
      ...(deps.shouldCancel ? { shouldCancel: deps.shouldCancel } : {}),
    })
    if (deps.shouldCancel?.()) {
      return { ok: false, skipped: false, derived, fts, reason: 'cancelled' }
    }
    if (derived.ok && fts.ok) return { ok: true, skipped: false, derived, fts }
    return { ok: false, skipped: false, derived, fts, reason: !derived.ok ? 'derived' : 'fts' }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.warn('[indexes] rebuild failed:', message)
    return { ok: false, skipped: false, reason: 'error', error: message }
  }
}
