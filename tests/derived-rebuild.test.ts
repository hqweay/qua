/**
 * **派生表流式重建的编排**：逐根成功才置 ready；失败/取消都不置（半表比空表危险）。
 * 派生行本身的正确性由 `library-derived`（重建==增量）钉住；这里只钉编排的三条出口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rebuildDerivedTables, type DerivedRebuildDeps } from '../src/app/boot/derived-rebuild.ts'
import { DERIVED_PATH_VERSION } from '../src/core/identity/library.ts'
import { pathSegmentOf } from '../src/core/storage/derived-rows.ts'
import type { LibraryClient, LibraryReadResult } from '../src/core/storage/library-client.ts'
import type { RawLibraryRows } from '../src/core/storage/db-rows.ts'
import type { RowWrite } from '../src/core/storage/db-rows.ts'

type Row = Record<string, unknown>

const segPath = (rank: number): string => `/${pathSegmentOf(rank)}`

const indexUpserts = (writes: readonly RowWrite[]): RowWrite[] =>
  writes.filter((w) => w.table === 'BlockIndex' && w.op === 'upsert')

/** 顶层根 r1..rN 铺出来的路径（写入序＝逐根的文档序） */
const topPaths = (writes: readonly RowWrite[]): string[] =>
  indexUpserts(writes)
    .filter((w) => /^r\d+$/.test(String((w.key as Row).block)))
    .map((w) => String((w.values as Row).path))

const pathOf = (writes: readonly RowWrite[], id: string): string =>
  String((indexUpserts(writes).find((w) => (w.key as Row).block === id)!.values as Row).path)

const blockRow = (id: string, parent: string | null = null): Row => ({
  id,
  parent,
  ord: null,
  content: '[]',
  created: 1,
  modified: 1,
})

function rows(blocks: Row[]): RawLibraryRows {
  return { blocks, props: [], aliases: [], lists: [], meta: {} }
}

/** 假客户端：roots ＋ 每根的子树行；失败表按 id 让 doc 返回 error */
function fakeClient(
  rootIds: string[],
  subtrees: Map<string, RawLibraryRows>,
  failDocs: ReadonlySet<string> = new Set(),
  top: { block: string; path: string }[] = [],
): LibraryClient & { calls: string[] } {
  const calls: string[] = []
  const okIds = <T>(value: T): LibraryReadResult<T> => ({ status: 'ok', value })
  return {
    calls,
    doc: async (ids) => {
      calls.push(`doc:${ids.join(',')}`)
      if (ids.some((id) => failDocs.has(id))) return { status: 'error', error: 'boom' }
      return okIds({
        rows: subtrees.get(ids[0]!) ?? rows([]),
        ancestors: [],
        rootIds: [...ids],
      })
    },
    blocks: async () => okIds({ blocks: [], props: [], aliases: [], lists: [], meta: {} }),
    candidates: async () => okIds([]),
    tree: async () => okIds({ blocks: [], props: [], aliases: [], lists: [], meta: {} }),
    identity: async () => okIds({ blocks: [], props: [], aliases: [], lists: [], meta: {} }),
    ftsMap: async () => okIds([]),
    dependents: async () => okIds({ content: [], tag: [], prop: [] }),
    roots: async () => {
      calls.push('roots')
      return okIds(rootIds)
    },
    catalog: async () => okIds({} as never),
    indexChildren:
      top.length === 0
        ? undefined
        : async (parent: string | null) => {
            calls.push(`indexChildren:${String(parent)}`)
            return okIds(
              parent === null
                ? top.map((r) => ({ block: r.block, root: r.block, path: r.path, hidden: null as null }))
                : [],
            )
          },
  }
}

function fakeStore(failCommitAt = -1): WorkspaceStoreStub {
  const writes: RowWrite[] = []
  const commits: RowWrite[][] = []
  return {
    writes,
    commits,
    commitRaw: async (w) => {
      commits.push([...w])
      if (commits.length === failCommitAt) return { ok: false as const, error: 'commit failed' }
      writes.push(...w)
      return { ok: true as const }
    },
  } as WorkspaceStoreStub
}

interface WorkspaceStoreStub {
  writes: RowWrite[]
  commits: RowWrite[][]
  commitRaw: (w: readonly RowWrite[]) => Promise<{ ok: true } | { ok: false; error: unknown }>
}

function deps(client: LibraryClient, store: WorkspaceStoreStub, opts: Partial<DerivedRebuildDeps> = {}): DerivedRebuildDeps {
  return { client, store: store as never, ...opts }
}

test('全部根成功 ⇒ 合批落盘并置 ready，顶层段唯一且按根序递增', async () => {
  const client = fakeClient(['r1', 'r2'], new Map([
    ['r1', rows([blockRow('r1'), blockRow('c1', 'r1')])],
    ['r2', rows([blockRow('r2')])],
  ]))
  const store = fakeStore()
  const r = await rebuildDerivedTables(deps(client, store))
  assert.equal(r.ok, true)
  assert.deepEqual(client.calls, ['roots', 'doc:r1', 'doc:r2'])
  // 重建先清表并落 pending，收尾同一批写 ready ＋ 路径版本
  for (const table of ['BlockIndex', 'BlockRelation', 'BlockDateRef']) {
    assert.ok(store.writes.some((w) => w.table === table && w.op === 'clear'), `${table} 重建前必须清表`)
  }
  const meta = store.writes.filter((w) => w.table === 'meta')
  assert.deepEqual(
    meta.map((w) => w.key),
    [{ key: 'derived_state' }, { key: 'derived_state' }, { key: 'derived_path_version' }],
  )
  assert.deepEqual(
    meta.map((w) => w.values),
    [{ value: 'pending' }, { value: 'ready' }, { value: DERIVED_PATH_VERSION }],
  )
  // 每根的派生行都进了
  const indexWrites = store.writes.filter((w) => w.table === 'BlockIndex' && w.op === 'upsert')
  assert.ok(indexWrites.length >= 3, 'r1/c1/r2 的 index 行都落了')
  /**
   * 逐根算时每棵只有一个顶层根（`ctx.index` 恒 0）——重建必须把整层的段分配好再传进去，
   * 否则 37 个根会全落在 `/1000000001024/`（真实库里就是这样坏的）。
   */
  const paths = topPaths(store.writes)
  assert.equal(new Set(paths).size, 2, `顶层段必须两两不同：${JSON.stringify(paths)}`)
  assert.ok(paths[0]! < paths[1]!, '段序 == roots 的文档序')
  const child = pathOf(store.writes, 'c1')
  assert.ok(child.startsWith(paths[0]!), '子块的路径必须挂在它自己那根的前缀下')
})

test('许多小根按累计派生行合批，输出顺序与逐根结果相同', async () => {
  const rootIds = Array.from({ length: 300 }, (_, i) => `r${i}`)
  const subtrees = new Map(rootIds.map((id) => [id, rows([blockRow(id)])]))
  const client = fakeClient(rootIds, subtrees)
  const store = fakeStore()
  const progress: number[] = []
  const r = await rebuildDerivedTables(deps(client, store, { onProgress: (done) => progress.push(done) }))
  assert.equal(r.ok, true)
  assert.equal(r.done, 300)
  assert.equal(client.calls.filter((call) => call.startsWith('doc:')).length, 300, '仍逐根读取')
  const dataCommits = store.commits.filter((batch) => batch.some((w) => w.table === 'BlockIndex' && w.op === 'upsert'))
  assert.equal(dataCommits.length, 2, `300 个单行根应落成 2 批，实际 ${dataCommits.length} 次派生提交`)
  assert.ok(dataCommits.every((batch) => batch.length <= 256), '派生行预算应限制每批大小')
  assert.equal(progress.length, 300)
  assert.deepEqual(progress.slice(-2), [299, 300])
  assert.equal(store.commits.flat().length, store.writes.length, '合批不改变成功提交输出')
  assert.deepEqual(store.commits.flat(), store.writes)
})

test('合批提交失败按批计失败且不推进未落盘进度', async () => {
  const rootIds = Array.from({ length: 300 }, (_, i) => `r${i}`)
  const subtrees = new Map(rootIds.map((id) => [id, rows([blockRow(id)])]))
  const store = fakeStore(3) // reset succeeds; second data batch fails
  const progress: number[] = []
  const r = await rebuildDerivedTables(deps(fakeClient(rootIds, subtrees), store, { onProgress: (done) => progress.push(done) }))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'write')
  assert.equal(r.done, 256)
  assert.equal(r.failed, 44)
  assert.deepEqual(progress, Array.from({ length: 256 }, (_, i) => i + 1))
  assert.equal(store.writes.some((w) => w.table === 'meta' && (w.key as Row).key === 'derived_state' && w.values?.value === 'ready'), false)
})

test('单个大根立即单独提交，不与后续根一起累积', async () => {
  const large = [blockRow('large'), ...Array.from({ length: 299 }, (_, i) => blockRow(`c${i}`, 'large'))]
  const client = fakeClient(['large', 'small'], new Map([
    ['large', rows(large)],
    ['small', rows([blockRow('small')])],
  ]))
  const store = fakeStore()
  const r = await rebuildDerivedTables(deps(client, store))
  assert.equal(r.ok, true)
  const data = store.commits.filter((batch) => batch.some((w) => w.table === 'BlockIndex' && w.op === 'upsert'))
  assert.equal(data.length, 2)
  assert.equal(data[0]!.filter((w) => w.table === 'BlockIndex' && w.op === 'upsert').length, 300)
  assert.equal(data[1]!.filter((w) => w.table === 'BlockIndex' && w.op === 'upsert').length, 1)
})

test('单根返回了错误 id 时不把其派生行写入请求根的 rank', async () => {
  const client = fakeClient(['r1'], new Map([['r1', rows([blockRow('other')])]]))
  const store = fakeStore()
  const r = await rebuildDerivedTables(deps(client, store))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'read')
  assert.equal(r.failed, 1)
  assert.equal(indexUpserts(store.writes).length, 0)
  assert.equal(store.writes.some((w) => w.table === 'meta' && (w.key as Row).key === 'derived_state' && w.values?.value === 'ready'), false)
})

test('存量段值可用时保留（不因重建改写已铺好的顶层段）', async () => {
  const client = fakeClient(
    ['r1', 'r2'],
    new Map([
      ['r1', rows([blockRow('r1')])],
      ['r2', rows([blockRow('r2')])],
    ]),
    new Set(),
    [
      { block: 'r1', path: segPath(512) },
      { block: 'r2', path: segPath(1536) },
    ],
  )
  const store = fakeStore()
  const r = await rebuildDerivedTables(deps(client, store))
  assert.equal(r.ok, true)
  assert.equal(client.calls.includes('indexChildren:null'), true, '重建要先读现存的顶层行')
  assert.deepEqual(topPaths(store.writes), [segPath(512), segPath(1536)])
})

test('存量段值撞车/缺失/乱序 ⇒ 整层按文档序重铺', async () => {
  const cases: { name: string; top: { block: string; path: string }[] }[] = [
    { name: '撞车（真实库的形状：多根同段）', top: [{ block: 'r1', path: segPath(1024) }, { block: 'r2', path: segPath(1024) }] },
    { name: '缺失一根', top: [{ block: 'r1', path: segPath(1024) }] },
    { name: '乱序', top: [{ block: 'r1', path: segPath(2048) }, { block: 'r2', path: segPath(1024) }] },
    { name: '路径不是单段', top: [{ block: 'r1', path: `${segPath(1024)}${segPath(1024)}` }, { block: 'r2', path: segPath(2048) }] },
  ]
  for (const c of cases) {
    const client = fakeClient(
      ['r1', 'r2'],
      new Map([
        ['r1', rows([blockRow('r1')])],
        ['r2', rows([blockRow('r2')])],
      ]),
      new Set(),
      c.top,
    )
    const store = fakeStore()
    const r = await rebuildDerivedTables(deps(client, store))
    assert.equal(r.ok, true, c.name)
    assert.deepEqual(topPaths(store.writes), [segPath(1024), segPath(2048)], `${c.name} ⇒ 按文档序整层重铺`)
  }
})

test('任一根失败 ⇒ 不置 ready（半表比空表危险）', async () => {
  const client = fakeClient(['r1', 'r2'], new Map([
    ['r1', rows([blockRow('r1')])],
    ['r2', rows([blockRow('r2')])],
  ]), new Set(['r2']))
  const store = fakeStore()
  const r = await rebuildDerivedTables(deps(client, store))
  assert.equal(r.ok, false)
  assert.equal(r.failed, 1)
  assert.equal(
    store.writes.some((w) => w.table === 'meta' && (w.key as Record<string, unknown>).key === 'derived_state' && w.values?.value === 'ready'),
    false,
    '失败 ⇒ ready 永不出现',
  )
  assert.ok(
    store.writes.some((w) => w.table === 'meta' && (w.key as Record<string, unknown>).key === 'derived_state' && w.values?.value === 'pending'),
    '失败 ⇒ 状态停 pending，查询退回扫描/宽候选',
  )
})

test('取消 ⇒ 立刻返回且不置 ready', async () => {
  const client = fakeClient(['r1', 'r2'], new Map([
    ['r1', rows([blockRow('r1')])],
    ['r2', rows([blockRow('r2')])],
  ]))
  const store = fakeStore()
  let checks = 0
  const r = await rebuildDerivedTables(deps(client, store, {
    shouldCancel: () => ++checks >= 4,
  }))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'cancel')
  assert.equal(client.calls.includes('doc:r2'), false, '取消后不再读下一根')
  assert.equal(r.done, 1, '取消前已读根的缓冲行先成功提交')
  assert.equal(indexUpserts(store.writes).some((w) => (w.key as Row).block === 'r1'), true)
  assert.equal(
    store.writes.some((w) => w.table === 'meta' && (w.key as Record<string, unknown>).key === 'derived_state' && w.values?.value === 'ready'),
    false,
  )
  assert.ok(
    store.writes.some((w) => w.table === 'meta' && (w.key as Record<string, unknown>).key === 'derived_state' && w.values?.value === 'pending'),
    '取消也保留 pending 降级态',
  )
})

test('派生写入期间修订变化会丢弃首轮并以新修订重建', async () => {
  const client = fakeClient(['r1'], new Map([['r1', rows([blockRow('r1')])]]))
  const store = fakeStore()
  let revision = 0
  let changed = false
  const r = await rebuildDerivedTables(deps(client, store, {
    revision: () => revision,
    onProgress: () => {
      if (!changed) {
        revision++
        changed = true
      }
    },
  }))
  assert.equal(r.ok, true)
  assert.equal(client.calls.filter((call) => call === 'doc:r1').length, 2)
  assert.equal(store.commits.filter((batch) => batch.some((w) => w.table === 'BlockIndex' && w.op === 'clear')).length, 2)
  assert.equal(indexUpserts(store.writes).length, 2, '每轮旧修订都可能落盘，但 ready 仅在稳定重跑后出现')
})

test('最后一批进度回调触发取消时不置 ready', async () => {
  const client = fakeClient(['r1'], new Map([['r1', rows([blockRow('r1')])]]))
  const store = fakeStore()
  let cancelled = false
  const r = await rebuildDerivedTables(deps(client, store, {
    shouldCancel: () => cancelled,
    onProgress: () => {
      cancelled = true
    },
  }))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'cancel')
  assert.equal(r.done, 1)
  assert.equal(store.writes.some((w) => w.table === 'meta' && (w.key as Row).key === 'derived_state' && w.values?.value === 'ready'), false)
  assert.equal(store.writes.some((w) => w.table === 'meta' && (w.key as Row).key === 'derived_state' && w.values?.value === 'pending'), true)
})
