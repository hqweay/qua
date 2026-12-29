/**
 * 派生栏的兜底精确计数（装配层能力；app/boot 不直接持有块存储实现）。
 *
 * 候选页装进**临时**工作集，用同一 matcher 计数；不污染主工作集，也不留下第二份结果。
 * 有廉价关系/结构计数的来源不会走到这里。
 */
import type { Block } from '../../core/model/model.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import { Workset } from '../../core/storage/workset.ts'
import { BlockStore } from '../../core/model/store.ts'
import { MemoryKb } from '../../core/kb/memory.ts'
import { derivedQuerySpecOf, type DerivedLens, type DerivedSource, type RowCountState } from '../../core/index.ts'
import { usesRelationPath, type QueryContext } from '../../core/query/query.ts'
import { loadCandidatePage } from '../boot/query-load.ts'

export async function countDerivedByScan(
  client: LibraryClient | null,
  forest: readonly Block[],
  host: Block,
  source: DerivedSource,
  lens: DerivedLens,
): Promise<RowCountState> {
  if (!client) return { kind: 'pending' }
  const spec = derivedQuerySpecOf(host, forest, source, lens)
  if (!spec) return { kind: 'exact', value: 0 }
  const store = new BlockStore([])
  store.setWorkset([], new Set())
  const workset = new Workset(store)
  const kb = new MemoryKb(store)
  const tempDeps = { client, workset, store }
  const ctx: QueryContext = { selfId: host.id, excludeIds: [host.id] }
  let after: string | null = null
  let total = 0
  for (let i = 0; i < 100_000; i++) {
    const step = await loadCandidatePage(tempDeps, spec, ctx, host, after, false, 400)
    const matchCtx = { selfId: host.id, host, excludeIds: [host.id] }
    const indexedHits = kb.queryIds?.call(kb, spec, step.ids, matchCtx)
    if (indexedHits !== undefined) {
      total += indexedHits.length
    } else {
      const endpoints = usesRelationPath(spec.where) ? new Set(kb.query(spec, matchCtx).map((h) => h.blockId)) : null
      for (const id of step.ids) {
        if (id === host.id) continue
        const block = store.find(id)
        if (!block) continue
        if (endpoints ? endpoints.has(id) : kb.matchesSpec(spec, block, matchCtx)) total++
      }
    }
    after = step.next
    if (after === null) break
  }
  return { kind: 'exact', value: total }
}
