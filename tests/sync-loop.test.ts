/**
 * **本地回环**：A 写 → 展开格 → 打包 → B 合并 → 翻译成 op → 应用 ⇒ 指纹相等。
 *
 * 这是步 1 的验收判据（`待定-同步设计（第一性原理稿）` §12）。它证明的是
 * **格这一层能无损地穿过真模型**，不是「再测一遍 diff」：
 *   · `sync-*` 的前三个文件测的是纯代数（格、合并、包）；
 *   · 本文件测的是「那套代数接到 `applyOps` 上，结果与本地直接编辑逐字节相同」。
 *
 * 不带网络、不带加密、不带落库——那些是步 3 之后的事。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'
import { cellsOfBlock, type Pack } from '../src/core/sync/pack.ts'
import { mergeCells, type PackCtx } from '../src/core/sync/merge.ts'
import { cellsToOps } from '../src/core/sync/translate.ts'

/** 一片森林里每块的落点（`parent` ＋ `ord`）——格要靠它才完整 */
function placesOf(forest: readonly ReturnType<typeof mkBlock>[]): Map<string, { parent: string | null; ord?: string }> {
  const out = new Map<string, { parent: string | null; ord?: string }>()
  const walk = (list: readonly ReturnType<typeof mkBlock>[], parent: string | null) => {
    for (const b of list) {
      out.set(b.id, { parent, ord: b.ord })
      walk(b.children, b.id)
    }
  }
  walk(forest, null)
  return out
}

/** 从一片森林展开全部格（首次同步 ＝ 快照） */
function cellsOfForestAt(forest: readonly ReturnType<typeof mkBlock>[], dev: string, seq: number) {
  const places = placesOf(forest)
  return forest.flatMap((b) => {
    const p = places.get(b.id)!
    return cellsOfBlock(b, { hlc: { wall: 1000, counter: 0, dev }, seq }, undefined, undefined, p)
  })
}

/** 建一个最小库：两块 ＋ 一个标签块 */
function seedKb() {
  const tag = { ...mkBlock('', { created: 1, modified: 1, props: { _aliases: ['工作'], _lists: ['tag'] } }), id: 'tag1' }
  const a = { ...mkBlock('第一块', { created: 2, modified: 2, props: { _tags: ['tag1'] } }), id: 'b1' }
  const b = { ...mkBlock('第二块', { created: 3, modified: 3 }), id: 'b2' }
  const forest = [a, b, tag]
  /**
   * **整层必须有 `ord`**：`applyOps` 的 `placeAt` 只在「整层都有 ord」时按 `(ord,id)` 落位，
   * 否则退回 `prev` 落首位。真实库装载时 `normalizeOrds` 保证这条；夹具不铺就会测出
   * 一个只有夹具才有的顺序错乱。
   */
  normalizeOrds(forest)
  const store = new BlockStore(forest)
  return { store, kb: new MemoryKb(store), a, b, tag }
}

/** 从「改前/改后」两片森林算脏格（把重复的展开逻辑收成一处） */
function dirtyCells(
  after: readonly ReturnType<typeof mkBlock>[],
  before: readonly ReturnType<typeof mkBlock>[],
  dev: string,
  seq = 1,
) {
  const placesAfter = placesOf(after)
  const placesBefore = placesOf(before)
  return after.flatMap((b) =>
    cellsOfBlock(
      b,
      { hlc: { wall: 1000 + seq, counter: 0, dev }, seq },
      before.find((x) => x.id === b.id),
      undefined,
      placesAfter.get(b.id),
      placesBefore.get(b.id),
    ),
  )
}

/**
 * 在 B 上应用一批格。
 *
 * 顺序与 `MemoryKb` 的远端路径同形（`memory.ts` 的 applyOps 调用点）：
 * **先 `applyOps` 改森林，再 `store.apply` 修索引**。反过来做会让索引修补读到旧森林，
 * 于是新块在 `find` 里看不见——这个坑只在「直接调 store」时才会踩到。
 */
function applyCellsTo(store: BlockStore, cells: Parameters<typeof cellsToOps>[0]): void {
  const lookup = store.undoLookup()
  const { ops } = cellsToOps(cells, (id) => ({
    block: lookup.get(id),
    parent: lookup.parentOf(id),
  }))
  applyOps(store.blocks, ops)
  store.apply(ops)
}

test('回环：A 改正文 → B 应用后指纹相等', () => {
  const { store, kb, a } = seedKb()
  const before = structuredClone(store.blocks)

  // A 打字
  kb.tx((tx) => tx.patch(a.id, (blk) => writeBlockContent(blk, textRuns('第一块改过了'))))
  const afterA = structuredClone(store.blocks)

  const cells = dirtyCells(afterA, before, 'a')
  assert.ok(cells.length > 0, '改正文必须产生脏格')

  // B：从同一基线出发，应用 A 的格
  const storeB = new BlockStore(structuredClone(before))
  applyCellsTo(storeB, cells)

  assert.equal(forestFingerprint(storeB.blocks), forestFingerprint(afterA), 'B 必须与 A 逐字节相同')
})

test('回环：A 加标签 → B 应用后标签在', () => {
  const { store, kb, a } = seedKb()
  const before = structuredClone(store.blocks)
  const tag2 = { ...mkBlock('', { created: 9, modified: 9, props: { _aliases: ['阅读'], _lists: ['tag'] } }), id: 'tag2' }

  // A 同时建一个新标签块并打上（两步都在 A 的库里）
  kb.tx((tx) => {
    tx.insert(structuredClone(tag2), null, 2)
    tx.setTags(a.id, ['tag1', 'tag2'])
  })
  const afterA = structuredClone(store.blocks)

  const cells = dirtyCells(afterA, before, 'a')

  const storeB = new BlockStore(structuredClone(before))
  applyCellsTo(storeB, cells)

  const applied = storeB.find(a.id)!
  assert.deepEqual(applied.props?._tags, ['tag1', 'tag2'])
})

test('回环：软删 → 恢复，B 跟得上', () => {
  const { store, kb, a } = seedKb()
  const before = structuredClone(store.blocks)
  kb.tx((tx) => tx.remove(a.id))
  const afterA = structuredClone(store.blocks)

  const cells = dirtyCells(afterA, before, 'a')

  const storeB = new BlockStore(structuredClone(before))
  applyCellsTo(storeB, cells)

  /**
   * 读**含软删**的那一面（`undoLookup`，与 `ForestLookup` 同一条判据）：
   * `store.find` 只查可见集，软删块本来就不该在那里。
   */
  const applied = storeB.undoLookup().get(a.id)!
  assert.ok(applied, 'B 必须有这块（它在回收站里，不是不存在）')
  assert.ok(applied.props?._deletedAt !== undefined, 'B 的这块必须也进了回收站')
})

test('回环：新块（A 建、B 从没见过）能被造出来', () => {
  const { store, kb } = seedKb()
  const before = structuredClone(store.blocks)
  const fresh = { ...mkBlock('新的一行', { created: 50, modified: 50 }), id: 'b9' }
  kb.tx((tx) => tx.insert(structuredClone(fresh), null, 2))
  const afterA = structuredClone(store.blocks)

  const cells = dirtyCells(afterA, before, 'a')

  const storeB = new BlockStore(structuredClone(before))
  applyCellsTo(storeB, cells)

  const made = storeB.find('b9')
  assert.ok(made, 'B 必须造出这块（genesis 先于格）')
  assert.equal(made!.content.length > 0, true)
})

/* ---------------- 真正的收敛：两台并发编辑 ---------------- */

test('收敛：两台各加一个标签，交换后两边都是三个', () => {
  const { store, kb, a } = seedKb()
  const base = structuredClone(store.blocks)
  const tag2 = { ...mkBlock('', { created: 9, modified: 9, props: { _aliases: ['阅读'], _lists: ['tag'] } }), id: 'tag2' }
  const tag3 = { ...mkBlock('', { created: 10, modified: 10, props: { _aliases: ['生活'], _lists: ['tag'] } }), id: 'tag3' }

  // A：建 tag2 并打上
  kb.tx((tx) => {
    tx.insert(structuredClone(tag2), null, 2)
    tx.setTags(a.id, ['tag1', 'tag2'])
  })
  const afterA = structuredClone(store.blocks)

  // B：从**同一基线**出发，建 tag3 并打上
  const storeB = new BlockStore(structuredClone(base))
  const kbB = new MemoryKb(storeB)
  kbB.tx((tx) => {
    tx.insert(structuredClone(tag3), null, 2)
    tx.setTags(a.id, ['tag1', 'tag3'])
  })
  const afterB = structuredClone(storeB.blocks)

  const packA: Pack = { f: 1, dev: 'a', seq: 1, cur: {}, schema: 19, cells: dirtyCells(afterA, base, 'a') }
  const packB: Pack = { f: 1, dev: 'b', seq: 1, cur: {}, schema: 19, cells: dirtyCells(afterB, base, 'b') }

  const ctxOf = (dev: string, seq: number): PackCtx | undefined =>
    dev === 'a' && seq === 1 ? packA.cur : dev === 'b' && seq === 1 ? packB.cur : undefined

  const baseCells = base.flatMap((b) => {
    const p = placesOf(base).get(b.id)
    return cellsOfBlock(b, { hlc: { wall: 500, counter: 0, dev: 'seed' }, seq: 1 }, undefined, undefined, p)
  })

  const tagsOf = (m: ReturnType<typeof mergeCells>) =>
    [...m.winners.entries()]
      .filter(([k]) => k.includes('#tag:'))
      .map(([k]) => k.slice(k.lastIndexOf(':') + 1))
      .sort()

  const mergedA = mergeCells([...baseCells, ...packA.cells], packB.cells, ctxOf)
  assert.deepEqual(tagsOf(mergedA), ['tag1', 'tag2', 'tag3'], 'A 上必须三个标签都在')

  const mergedB = mergeCells([...baseCells, ...packB.cells], packA.cells, ctxOf)
  assert.deepEqual(tagsOf(mergedB), ['tag1', 'tag2', 'tag3'], 'B 上也必须三个都在')
  assert.equal(mergedA.conflicts.size, 0)
  assert.equal(mergedB.conflicts.size, 0)
})
