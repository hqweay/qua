/**
 * **跨进程端口的形状契约**：`ipc-ports.ts` 折得对不对。
 *
 * 这一组用假桥跑，钉的是**边界上的三件事**：
 *   ① 桥回复的形状被正确折成引擎认识的类型（`ok`／`missing`／字节）；
 *   ② 簿记是**一次读全、一次写回**（不是每格一次往返）；
 *   ③ 失败被翻译成异常（而不是静默返回空）。
 *
 * 为什么不测「真 IPC」：那要起 Electron。而这里要钉的是**折形状**这一层——
 * 它在两个进程之间，任何一边改了形状都不会被别的测试发现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createIpcBookkeeping,
  createIpcStore,
  type SyncBridge,
} from '../src/core/sync/ipc-ports.ts'
import type { BookkeepingDelta } from '../src/core/sync/engine.ts'

/** 一个记账用的假桥：记下每次调用，按预设回复 */
function fakeBridge(replies: {
  seal?: (kind: string, dev: string | null, seq: number | null) => unknown
  open?: (kind: string, dev: string | null, seq: number | null) => unknown
  get?: (name: string) => unknown
  list?: (prefix: string, startAfter?: string) => unknown
  listPrefixes?: (prefix: string) => unknown
  deleteMany?: (names: string[]) => unknown
  bookLoad?: () => unknown
  bookCtxs?: (pairs: { dev: string; seq: number }[]) => unknown
  bookFlush?: (delta: unknown) => unknown
  versions?: (keys: string[]) => unknown
  hashes?: (ids: string[]) => unknown
} = {}): { bridge: SyncBridge; calls: string[] } {
  const calls: string[] = []
  const bytes = (n: number): ArrayBuffer => new Uint8Array([n]).buffer
  const bridge: SyncBridge = {
    async syncSeal(kind, _e, dev, seq) {
      calls.push(`seal:${kind}`)
      return replies.seal?.(kind, dev, seq) ?? { ok: true, name: 'hmac-name', bytes: bytes(1) }
    },
    async syncOpen(kind, _e, dev, seq) {
      calls.push(`open:${kind}`)
      return replies.open?.(kind, dev, seq) ?? { ok: true, bytes: bytes(2) }
    },
    async syncStorePut(name) {
      calls.push(`put:${name}`)
      return { ok: true }
    },
    async syncStoreGet(name) {
      calls.push(`get:${name}`)
      return replies.get?.(name) ?? { ok: true, bytes: bytes(3) }
    },
    async syncStoreList(prefix, startAfter) {
      calls.push(`list:${prefix}${startAfter === undefined ? '' : `@${startAfter}`}`)
      return replies.list?.(prefix, startAfter) ?? { ok: true, names: ['a', 'b'] }
    },
    async syncStoreListPrefixes(prefix) {
      calls.push(`listPrefixes:${prefix}`)
      return replies.listPrefixes?.(prefix) ?? { ok: true, prefixes: ['logs/a/'] }
    },
    async syncStoreDelete(name) {
      calls.push(`delete:${name}`)
      return { ok: true }
    },
    async syncStoreDeleteMany(names) {
      calls.push(`deleteMany:${names.join(',')}`)
      return replies.deleteMany?.(names) ?? { ok: true }
    },
    async syncBookLoad() {
      calls.push('bookLoad')
      return (
        replies.bookLoad?.() ?? {
          ok: true,
          cursors: { a: 1 },
          logBytes: 42,
          purged: ['gone'],
          pendingPurged: ['gone2'],
          purgePacks: [{ dev: 'a', seq: 2 }],
        }
      )
    },
    async syncBookCtxs(pairs) {
      calls.push('bookCtxs')
      return replies.bookCtxs?.(pairs) ?? { ok: true, rows: [{ dev: 'a', seq: 1, ctx: { b: 2 } }] }
    },
    async syncBookFlush(delta) {
      calls.push('bookFlush')
      return replies.bookFlush?.(delta) ?? { ok: true }
    },
    async syncVersions(keys) {
      calls.push('versions')
      return (
        replies.versions?.(keys) ?? {
          ok: true,
          rows: [{ key: 'b:x#content', v: { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 } }],
        }
      )
    },
    async syncHashes(ids) {
      calls.push('hashes')
      return replies.hashes?.(ids) ?? { ok: true, rows: [{ key: 'b:x#content', hash: 'h1' }] }
    },
  }
  return { bridge, calls }
}

/* ------------------------------------------------------------ 簿记（载批不载件） */

test('簿记：load 只读「小半份」；格版本/值哈希/包游标按需取', async () => {
  const { bridge, calls } = fakeBridge()
  const book = createIpcBookkeeping(bridge)
  const snap = await book.load()
  assert.equal(calls.length, 1, '只一次往返')
  assert.deepEqual(snap.cursors(), { a: 1 })
  assert.equal(snap.logBytes(), 42)
  assert.deepEqual([...snap.purged()], ['gone'], '全量墓碑随「小半份」读（快照/合并过滤）')
  assert.deepEqual(snap.pendingPurged(), ['gone2'], '待发墓碑随 push 走')
  assert.deepEqual(snap.purgePacks(), [{ dev: 'a', seq: 2 }], '截断保留集的坐标')
  assert.equal(
    (snap as unknown as { versionOf?: unknown }).versionOf,
    undefined,
    '整表格版本不再随 load 进内存（1M 块 = 600 万行）',
  )
  assert.equal(
    (snap as unknown as { ctxOf?: unknown }).ctxOf,
    undefined,
    '包游标也不再随 load 整表进内存（随收到的包数增长）',
  )

  const ctxs = await book.ctxsOf([{ dev: 'a', seq: 1 }])
  assert.deepEqual(ctxs.get('a:1'), { b: 2 })
  const versions = await book.versionsOf(['b:x#content'])
  assert.deepEqual(versions.get('b:x#content'), { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 })
  const hashes = await book.hashesOfBlocks(['x'])
  assert.equal(hashes.get('b:x#content'), 'h1')
  assert.deepEqual(calls, ['bookLoad', 'bookCtxs', 'versions', 'hashes'], '三次按需读各一次往返')
})

test('簿记：load 的快照是纯内存 —— 查一万次也不再多一次往返', async () => {
  const { bridge, calls } = fakeBridge()
  const book = createIpcBookkeeping(bridge)
  const snap = await book.load()
  for (let i = 0; i < 10_000; i++) snap.cursors()
  assert.equal(calls.length, 1, '这是「载批不载件」的判据：边界成本与格数脱钩')
})

test('存储：start-after 原样传过桥；批量删一次 IPC', async () => {
  const { bridge, calls } = fakeBridge()
  const store = createIpcStore(bridge)
  await store.list('logs/a/', { startAfter: 'logs/a/000000000003' })
  await store.listPrefixes('logs/')
  await store.deleteMany(['logs/a/000000000001', 'logs/a/000000000002'])
  assert.deepEqual(calls, [
    'list:logs/a/@logs/a/000000000003',
    'listPrefixes:logs/',
    'deleteMany:logs/a/000000000001,logs/a/000000000002',
  ])
})

test('簿记：flush 只发一次（一轮同步一次，不是每格一次）', async () => {
  let seen: unknown = null
  const { bridge, calls } = fakeBridge({ bookFlush: (d) => ((seen = d), { ok: true }) })
  const book = createIpcBookkeeping(bridge)
  const delta: BookkeepingDelta = {
    packs: [{ dev: 'a', seq: 1, cur: { b: 2 } }],
    versions: Array.from({ length: 500 }, (_, i) => ({
      key: `cell-${i}`,
      v: { hlc: { wall: 1, counter: 0, dev: 'a' }, seq: 1 },
    })),
    valueHashes: [],
  }
  await book.flush(delta)
  assert.equal(calls.filter((c) => c === 'bookFlush').length, 1, '500 格也只发一次')
  assert.equal((seen as BookkeepingDelta).versions.length, 500)
})

test('簿记：坏行被跳过（当「没看到」，保守方向）', async () => {
  const { bridge } = fakeBridge({
    bookLoad: () => ({ ok: true, cursors: { a: 2 } }),
    bookCtxs: () => ({
      ok: true,
      rows: [
        { dev: 'a', seq: 1, ctx: 'not-an-object' },
        { dev: 'a', seq: 2, ctx: { b: 1 } },
      ],
    }),
    versions: () => ({
      ok: true,
      rows: [
        { key: 'bad:1', v: { hlc: { wall: 'x', counter: 0, dev: 'a' }, seq: 1 } },
        { key: 'good:1', v: { hlc: { wall: 5, counter: 0, dev: 'a' }, seq: 2 } },
      ],
    }),
  })
  const book = createIpcBookkeeping(bridge)
  await book.load()
  const ctxs = await book.ctxsOf([{ dev: 'a', seq: 1 }, { dev: 'a', seq: 2 }])
  assert.equal(ctxs.get('a:1'), undefined, '坏 ctx 当没看到')
  assert.deepEqual(ctxs.get('a:2'), { b: 1 }, '好的照收')
  const versions = await book.versionsOf(['bad:1', 'good:1'])
  assert.equal(versions.get('bad:1'), undefined, '形状不对的版本行跳过')
  assert.deepEqual(versions.get('good:1'), { hlc: { wall: 5, counter: 0, dev: 'a' }, seq: 2 })
})

test('簿记：flush 失败要抛（否则调用方以为写回了）', async () => {
  const { bridge } = fakeBridge({ bookFlush: () => ({ ok: false, error: 'db busy' }) })
  const book = createIpcBookkeeping(bridge)
  await assert.rejects(() => book.flush({ packs: [], versions: [] }), /flush failed/)
})
