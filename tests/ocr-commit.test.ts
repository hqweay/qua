/**
 * **完成提交的形状**：一次 `save`（同事务）写「资产行标记 ＋ 这批 FTS 行」。
 *
 * 两条判据：
 *   · 反查给的是超集（SQL），**真正进计划的只有 `blockRefsAsset` 认下的块**——
 *     超集不设闸，就会给没引用这张图的块写上它的文字（搜到不该搜到的块）；
 *   · 标记与索引在同一次 save 的 opts 里——两次写会留下「done 但搜不到」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { createOcrCommit } from '../src/app/ocr/commit.ts'
import { createOcrTextCache } from '../src/app/ocr/text-cache.ts'

const H1 = 'a'.repeat(64)
const H2 = 'b'.repeat(64)

test('只给真正引用这张图的块重铺索引；标记与写行一次 save', async () => {
  const hit = mkBlock('图块')
  hit.props = { _asset: H1 }
  const other = mkBlock('无关块')
  other.props = { _asset: H2 }
  const blocks = new Map([
    [hit.id, hit],
    [other.id, other],
  ])
  const cache = createOcrTextCache()
  let saved: { writes: unknown[]; opts: Record<string, unknown> } | null = null
  let planned: string[] = []
  let applied = false

  const commit = createOcrCommit({
    save: async (writes, opts) => {
      saved = { writes, opts }
      return { ok: true }
    },
    // SQL 超集：把无关块也报回来（判定在下面）
    refBlocks: async () => [hit.id, other.id],
    texts: async (hashes) => new Map(hashes.filter((h) => h === H1).map((h) => [h, '合同号 123'])),
    loadBlocks: async () => {},
    find: (id) => blocks.get(id),
    plan: async (ids) => {
      planned = [...ids]
      return {
        writes: [{ table: 'BlockFTS', op: 'delete', key: { rowid: 1 } }],
        apply: () => {
          applied = true
        },
      }
    },
    cache,
  })

  await commit([{ hash: H1, text: '合同号 123', rev: 9 }])

  assert.deepEqual(planned, [hit.id], '无关块不重铺')
  assert.ok(saved)
  assert.deepEqual(saved.writes, [{ table: 'BlockFTS', op: 'delete', key: { rowid: 1 } }])
  assert.deepEqual(saved.opts.ocr, [{ hash: H1, text: '合同号 123', rev: 9 }])
  assert.equal(saved.opts.derived, true)
  assert.equal(applied, true, '事务成功之后才改内存映射')
  assert.equal(cache.get(H1), '合同号 123')
})

test('没有引用块：仍写标记（索引侧空批次），不抛', async () => {
  let savedOcr: unknown = null
  const commit = createOcrCommit({
    save: async (_w, opts) => {
      savedOcr = opts.ocr
      return { ok: true }
    },
    refBlocks: async () => [],
    texts: async () => new Map(),
    loadBlocks: async () => {},
    find: () => undefined,
    plan: async () => null,
    cache: createOcrTextCache(),
  })
  await commit([{ hash: H1, text: '', rev: 1 }])
  assert.deepEqual(savedOcr, [{ hash: H1, text: '', rev: 1 }])
})

test('save 失败 ⇒ 抛出（调度器据此让游标下次再选它，不冒充完成）', async () => {
  const commit = createOcrCommit({
    save: async () => ({ ok: false, error: 'disk' }),
    refBlocks: async () => [],
    texts: async () => new Map(),
    loadBlocks: async () => {},
    find: () => undefined,
    plan: async () => null,
    cache: createOcrTextCache(),
  })
  await assert.rejects(() => commit([{ hash: H1, text: 'x', rev: 1 }]), /ocr save failed/)
})

test('内核模式没有 save 桥也能提交：整批交给宿主', async () => {
  const calls: unknown[][] = []
  const kernel = { callLong: async (...a: unknown[]) => (calls.push(a), { ok: true }) }
  const commit = createOcrCommit({
    save: null,
    kernel: kernel as never,
    refBlocks: async () => assert.fail('内核模式不走本地路径'),
    texts: async () => new Map(),
    loadBlocks: async () => {},
    find: () => undefined,
    plan: async () => null,
    cache: { merge: () => {} } as never,
  })
  const rows = [{ hash: H1, text: '合同号 123' }] as never
  await commit(rows)
  assert.deepEqual(calls, [['ocrCommit', [rows], 120_000]])
})
