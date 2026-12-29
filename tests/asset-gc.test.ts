/**
 * **无引用资产清理的纯判据**：`scanUnusedAssets` / `collectAllBlocks`。
 *
 * 判据只有一份（`assetRefsOfForest`），这里钉住安全取舍：
 * 三路引用（块体 `_asset`／正文行内 run／属性值）＋软删块里的引用都算使用；
 * 外链、索引外的 hash、派生记录不算引用；属性定义缺失时按「所有属性都可能是 asset 类」
 * 保守收集；全库扫描必须分页取全（当前工作集只是子集，漏页就会误删）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { collectAllBlocks, deleteAssetsInBatches, scanUnusedAssets } from '../src/core/storage/asset-gc.ts'
import type { AssetMeta } from '../src/core/infra/assets.ts'
import type { LibraryClient } from '../src/core/storage/library-client.ts'
import type { RawLibraryRows } from '../src/core/storage/db-rows.ts'

const H = (n: number): string => n.toString(16).padStart(64, '0')
const meta = (hash: string, size = 10, mime = 'image/png'): AssetMeta => ({ hash, mime, size, createdAt: 123 })
const forest = (...blocks: Block[]): Block[] => blocks

test('空库空索引：没有资产也没有可清理项', () => {
  const scan = scanUnusedAssets([], [])
  assert.deepEqual(scan, {
    totalCount: 0,
    totalBytes: 0,
    referencedCount: 0,
    unused: [],
    unusedCount: 0,
    unusedBytes: 0,
  })
})

test('无引用资产判定：块体 _asset／行内 run／属性单值与多值／软删块／多块共享都算引用', () => {
  const body = mkBlock('图')
  body.props = { _asset: H(1) }
  const inline = mkBlock([{ id: 'r1', t: 'asset', asset: H(2) }])
  const one = mkBlock('单值属性')
  one.props = { someField: H(3) }
  const many = mkBlock('多值属性')
  many.props = { someMulti: [H(4), H(5)] }
  const deleted = mkBlock('回收站里的图')
  deleted.props = { _asset: H(6), _deletedAt: 1000 }
  const sharedA = mkBlock('共享 A')
  sharedA.props = { _asset: H(7) }
  const sharedB = mkBlock('共享 B')
  sharedB.props = { someField: H(7) }
  const assets = [1, 2, 3, 4, 5, 6, 7, 99].map((n) => meta(H(n), n))

  const scan = scanUnusedAssets(forest(body, inline, one, many, deleted, sharedA, sharedB), assets)
  assert.equal(scan.totalCount, 8)
  assert.equal(scan.referencedCount, 7, '前 7 份都被引用（含回收站里的块与共享引用）')
  assert.deepEqual(
    scan.unused.map((a) => a.hash),
    [H(99)],
    '只有没被任何块/属性引用的那份可清理',
  )
  assert.equal(scan.unusedCount, 1)
  assert.equal(scan.unusedBytes, 99)
  assert.equal(scan.unused[0]?.mime, 'image/png')
  assert.equal(scan.unused[0]?.size, 99)
  assert.equal(scan.unused[0]?.path, `assets/00/${H(99)}.png`)
})

test('外链与索引外的 hash 不算引用；外部来源不被当作库内资产清理', () => {
  const externalBody = mkBlock('外链图')
  externalBody.props = { _asset: 'https://example.com/cover.png' }
  const externalProp = mkBlock('外链属性')
  externalProp.props = { someField: 'http://example.com/a.png' }
  const assets = [meta(H(1))]
  const scan = scanUnusedAssets(forest(externalBody, externalProp), assets)
  assert.deepEqual(scan.unused.map((a) => a.hash), [H(1)], '库内资产没被外链引用 ⇒ 可清理；外链本身不在索引里')
})

test('派生记录不算用户引用：资产行只有元信息、没有任何块引用即判无使用', () => {
  // OCR 文本与尺寸住在资产行上（删行即随行消失），不是块森林里的引用来源
  const assets = [meta(H(1), 42, 'image/jpeg')]
  const scan = scanUnusedAssets([], assets)
  assert.deepEqual(scan.unused.map((a) => ({ hash: a.hash, mime: a.mime, size: a.size })), [
    { hash: H(1), mime: 'image/jpeg', size: 42 },
  ])
})

test('全部被引用：没有可清理项，可释放 0', () => {
  const a = mkBlock([{ id: 'r1', t: 'asset', asset: H(1) }])
  const b = mkBlock('图')
  b.props = { _asset: H(2) }
  const scan = scanUnusedAssets(forest(a, b), [meta(H(1), 20), meta(H(2), 30)])
  assert.equal(scan.totalCount, 2)
  assert.equal(scan.referencedCount, 2)
  assert.equal(scan.unusedCount, 0)
  assert.equal(scan.unusedBytes, 0)
  assert.equal(scan.totalBytes, 50)
})

test('可识别的大写内部 hash 不会把小写库内资产误判为未引用', () => {
  const hash = 'ab'.repeat(32)
  const b = mkBlock('附件属性')
  b.props = { assetField: hash.toUpperCase() }
  const scan = scanUnusedAssets([b], [meta(hash)])
  assert.equal(scan.referencedCount, 1)
  assert.equal(scan.unusedCount, 0)
})

test('索引里同一 hash 的重复行只计一次；未引用项按 hash 稳定排序', () => {
  const scan = scanUnusedAssets([], [meta(H(9), 5), meta(H(2), 7), meta(H(9), 5)])
  assert.deepEqual(scan.unused.map((a) => a.hash), [H(2), H(9)])
  assert.equal(scan.totalCount, 2)
  assert.equal(scan.totalBytes, 12)
  assert.equal(scan.unusedBytes, 12)
})

/** 造一批假的库行：分页读回时只还原 id / 内容 / 软删 / 属性 */
function fakePage(ids: readonly string[], propsByBlock: Map<string, { name: string; value: unknown }>): RawLibraryRows {
  const blocks = ids.map((id) => ({
    id,
    content: '[]',
    annos: null,
    parent: null,
    ord: null,
    created: 1,
    modified: 1,
    deleted: id === 'deleted-1' ? 1000 : null,
  }))
  const props = ids.flatMap((id) =>
    propsByBlock.has(id)
      ? (() => {
          const p = propsByBlock.get(id)!
          return [{ block: id, name: p.name, pos: 0, multi: 0, value: JSON.stringify(p.value) }]
        })()
      : [],
  )
  return { blocks, props, aliases: [], lists: [], meta: {} }
}

function fakeClient(ids: readonly string[], propsByBlock: Map<string, { name: string; value: unknown }>): LibraryClient {
  return {
    async syncOrder() {
      return { status: 'ok', value: [...ids] }
    },
    async syncBlocks(page) {
      return { status: 'ok', value: fakePage(page, propsByBlock) }
    },
  } as unknown as LibraryClient
}

test('deleteAssetsInBatches：按批上限分片、去重并按批累积删除与失败结果', async () => {
  const calls: string[][] = []
  const hashes = [H(1), H(2), H(3), H(4), H(5), H(1), H(6)]
  const r = await deleteAssetsInBatches(
    hashes,
    async (batch) => {
      calls.push([...batch])
      return {
        deleted: batch.filter((h) => h !== H(4)),
        failed: batch.filter((h) => h === H(4)).map((hash) => ({ hash, error: 'disk' })),
      }
    },
    2,
  )
  assert.deepEqual(
    calls.map((c) => c.length),
    [2, 2, 2],
    '去重后 6 个 hash 按每批 2 个分片',
  )
  assert.deepEqual([...new Set(calls.flat())].sort(), [H(1), H(2), H(3), H(4), H(5), H(6)].sort())
  assert.deepEqual(r.deleted, [H(1), H(2), H(3), H(5), H(6)])
  assert.deepEqual(r.failed, [{ hash: H(4), error: 'disk' }])
  assert.deepEqual(await deleteAssetsInBatches([], async () => { throw new Error('should not call') }), {
    deleted: [],
    failed: [],
  })
})

test('collectAllBlocks：分页取全全库（含软删与后续页），跨页引用不会漏判', async () => {
  const ids = Array.from({ length: 405 }, (_, i) => `blk-${i}`)
  ids[404] = 'deleted-1'
  const props = new Map<string, { name: string; value: unknown }>([
    ['blk-0', { name: '_asset', value: H(1) }],
    ['deleted-1', { name: '_asset', value: H(2) }],
  ])
  const blocks = await collectAllBlocks(fakeClient(ids, props))
  assert.equal(blocks.length, 405, '跨页全部取回，含最后一页的软删块')
  const scan = scanUnusedAssets(blocks, [meta(H(1), 11), meta(H(2), 22), meta(H(3), 33)])
  assert.deepEqual(scan.unused.map((a) => a.hash), [H(3)], '后页与软删块里的引用都算使用')
})

test('collectAllBlocks：序里的块在扫描中消失（并发清除）⇒ 整次失败，不在残缺森林上判引用', async () => {
  const ids = ['a', 'b']
  const client = {
    async syncOrder() {
      return { status: 'ok', value: ids }
    },
    async syncBlocks() {
      return { status: 'ok', value: fakePage(['a'], new Map()) }
    },
  } as unknown as LibraryClient
  await assert.rejects(() => collectAllBlocks(client), /block vanished during scan/)
})
