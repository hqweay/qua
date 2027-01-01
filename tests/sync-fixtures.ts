/**
 * **同步测试的共享夹具**：把「整库在模型里」的假本地库折成新的读面形状。
 *
 * - `pushAll(engine, store, tick)`：测试大多要「把整库推一遍」，这里按
 *   `SyncBlockEntry` 的形状给出全部块（生产里由脏表给 scope）；
 * - `blockPageOf(store)`：快照分页的假实现（DFS 即父先于子）。
 *
 * 两者都只服务测试，不进产品构建。
 */
import assert from 'node:assert/strict'
import { forestFingerprint } from '../src/core/kb/diff.ts'
import { walkForest } from '../src/core/model/walk.ts'
import type { BlockStore } from '../src/core/model/store.ts'
import type { Hlc } from '../src/core/sync/cells.ts'
import type { SyncBlockEntry, SyncEngine } from '../src/core/sync/engine.ts'
import type { BlockPlace } from '../src/core/sync/pack.ts'

/** 整库的「块＋落点」（DFS；父先于子） */
export function allEntries(store: BlockStore): { blockIds: string[]; blocks: SyncBlockEntry[] } {
  const places = new Map<string, BlockPlace>()
  walkForest(
    store.blocks,
    (b, ctx) => {
      places.set(b.id, { parent: ctx.parent?.id ?? null, ord: b.ord })
    },
    { includeDeleted: true },
  )
  const blockIds: string[] = []
  const blocks: SyncBlockEntry[] = []
  walkForest(
    store.blocks,
    (b) => {
      blockIds.push(b.id)
      blocks.push({ block: b, place: places.get(b.id)! })
    },
    { includeDeleted: true },
  )
  return { blockIds, blocks }
}

/** 测试专用：一轮推整库（等价于生产里「脏表把所有块都给了」） */
export function pushAll(engine: SyncEngine, store: BlockStore, tick: () => Hlc) {
  const { blockIds, blocks } = allEntries(store)
  return engine.push(tick, { blockIds, blocks })
}

/** 纯属性编辑的 modified 只在本机更新。推前取两端原值，拉后分别验时间与整树其余字段。 */
export function checkAfterPropSync(a: BlockStore, b: BlockStore, rootId: string): () => void {
  const modified = (store: BlockStore) => store.undoLookup().get(rootId)!.modified
  const left = modified(a)
  const right = modified(b)
  return () => {
    assert.equal(modified(a), left, 'A 的属性编辑时间不能被同步覆盖')
    assert.equal(modified(b), right, 'B 的属性编辑时间不能被同步覆盖')
    const aligned = b.blocks.map((block) => block.id === rootId ? { ...block, modified: left } : block)
    assert.equal(forestFingerprint(a.blocks), forestFingerprint(aligned), '除本机的属性编辑时间外，两端整树必须相同')
  }
}

/** 快照分页的假实现：DFS 序、按 id 游标切页（夹具都很小，现算即可） */
export function blockPageOf(store: BlockStore) {
  return async (
    after: string | null,
    limit: number,
  ): Promise<{ entries: readonly SyncBlockEntry[]; next: string | null }> => {
    const { blockIds, blocks } = allEntries(store)
    const start = after === null ? 0 : blockIds.indexOf(after) + 1
    const page = blockIds.slice(start, start + limit)
    const byId = new Map(blocks.map((e) => [e.block.id, e]))
    const entries = page.map((id) => byId.get(id)).filter((e): e is SyncBlockEntry => e !== undefined)
    const next = start + limit < blockIds.length ? (page[page.length - 1] ?? null) : null
    return { entries, next }
  }
}

/** 顶层 root（DFS 序；与 `rootsOfOrder` 同一条判据） */
export function rootsOf(store: BlockStore): string[] {
  return allEntries(store)
    .blocks.filter((e) => e.place.parent === null)
    .map((e) => e.block.id)
}

/** 一个 root 的分页：结构序里 root 子树连续，切到下一个顶层为止 */
export function rootPageOf(store: BlockStore) {
  return async (
    root: string,
    after: string | null,
    limit: number,
  ): Promise<{ entries: readonly SyncBlockEntry[]; next: string | null }> => {
    const { blockIds, blocks } = allEntries(store)
    const byId = new Map(blocks.map((e) => [e.block.id, e]))
    const parentOf = new Map(blocks.map((e) => [e.block.id, e.place.parent]))
    const start = blockIds.indexOf(root)
    if (start < 0) return { entries: [], next: null }
    let end = start
    while (end + 1 < blockIds.length && parentOf.get(blockIds[end + 1]!) !== null) end++
    let from = start
    if (after !== null) {
      const i = blockIds.indexOf(after, start)
      if (i >= 0 && i <= end) from = i + 1
    }
    const to = Math.min(from + limit, end + 1)
    const page = blockIds.slice(from, to)
    const entries = page.map((id) => byId.get(id)).filter((e): e is SyncBlockEntry => e !== undefined)
    const next = to <= end ? (page[page.length - 1] ?? null) : null
    return { entries, next }
  }
}
