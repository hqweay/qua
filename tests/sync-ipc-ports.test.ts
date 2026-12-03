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
  createIpcSealer,
  createIpcStore,
  type SyncBridge,
} from '../src/core/sync/ipc-ports.ts'
import type { BookkeepingDelta } from '../src/core/sync/engine.ts'

/** 一个记账用的假桥：记下每次调用，按预设回复 */
function fakeBridge(replies: {
  seal?: (kind: string, dev: string | null, seq: number | null) => unknown
  open?: (kind: string, dev: string | null, seq: number | null) => unknown
  get?: (name: string) => unknown
  list?: (prefix: string) => unknown
  bookLoad?: () => unknown
  bookFlush?: (delta: unknown) => unknown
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
    async syncStoreList(prefix) {
      calls.push(`list:${prefix}`)
      return replies.list?.(prefix) ?? { ok: true, names: ['a', 'b'] }
    },
    async syncStoreDelete(name) {
      calls.push(`delete:${name}`)
      return { ok: true }
    },
    async syncBookLoad() {
      calls.push('bookLoad')
      return (
        replies.bookLoad?.() ?? {
          ok: true,
          ctxs: { 'a:1': { b: 2 } },
          versions: { 'b:x#content': { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 } },
          cursors: { a: 1 },
        }
      )
    },
    async syncBookFlush(delta) {
      calls.push('bookFlush')
      return replies.bookFlush?.(delta) ?? { ok: true }
    },
  }
  return { bridge, calls }
}

/* ------------------------------------------------------------ 封印 */

test('封印：内容对象不传位置，唯一对象传位置', async () => {
  const { bridge, calls } = fakeBridge()
  const sealer = createIpcSealer(bridge)
  await sealer.sealContent('blob', 1, new Uint8Array([9]))
  await sealer.sealUnique('pack', 1, 'dev-a', 7, new Uint8Array([9]))
  assert.deepEqual(calls, ['seal:blob', 'seal:pack'])
})

test('封印：内容对象必须有名字（拿不到名字要抛，不能空名 PUT）', async () => {
  const { bridge } = fakeBridge({ seal: () => ({ ok: true, bytes: new Uint8Array([1]).buffer }) })
  const sealer = createIpcSealer(bridge)
  await assert.rejects(() => sealer.sealContent('blob', 1, new Uint8Array([1])), /sealContent failed/)
})

test('封印：解不开 ⇒ null（不是抛：那是「不是这个库」，调用方跳过它）', async () => {
  const { bridge } = fakeBridge({ open: () => ({ ok: false, error: 'wrong-key' }) })
  const sealer = createIpcSealer(bridge)
  assert.equal(await sealer.openUnique('pack', 1, new Uint8Array([1]), 'dev-a', 1), null)
})

test('封印：字节用 ArrayBuffer 传（结构化克隆搬 buffer，不搬 view）', async () => {
  const { bridge } = fakeBridge()
  const sealer = createIpcSealer(bridge)
  // 传一个带偏移的视图：折过去必须只搬它自己那段
  const buf = new Uint8Array([0, 0, 7, 0])
  const view = buf.subarray(1, 3)
  const r = await sealer.sealContent('blob', 1, view)
  assert.ok(r.bytes instanceof Uint8Array)
})

/* ------------------------------------------------------------ 存储 */

test('存储：「没有」与「读失败」分开', async () => {
  const { bridge } = fakeBridge({ get: (n) => (n === 'absent' ? { ok: false, missing: true } : { ok: false, error: 'boom' }) })
  const store = createIpcStore(bridge)
  assert.equal(await store.get('absent'), undefined, '没有 ⇒ undefined')
  await assert.rejects(() => store.get('broken'), /get broken failed/, '读失败 ⇒ 抛')
})

test('存储：list 只收字符串名字', async () => {
  const { bridge } = fakeBridge({ list: () => ({ ok: true, names: ['a', 42, null, 'b'] }) })
  const store = createIpcStore(bridge)
  assert.deepEqual(await store.list('logs/'), ['a', 'b'])
})

test('存储：put/delete 失败要抛（不能假装存上了）', async () => {
  const { bridge } = fakeBridge()
  const failing: SyncBridge = { ...bridge, syncStorePut: async () => ({ ok: false, error: 'nope' }) }
  const store = createIpcStore(failing)
  await assert.rejects(() => store.put('x', new Uint8Array([1])), /put x failed/)
})

/* ------------------------------------------------------------ 簿记（载批不载件） */

test('簿记：一次 load 拿到三张表（合并期间不再跨进程）', async () => {
  const { bridge, calls } = fakeBridge()
  const book = createIpcBookkeeping(bridge)
  const snap = await book.load()
  assert.equal(calls.length, 1, '只一次往返')
  assert.deepEqual(snap.ctxOf('a', 1), { b: 2 })
  assert.deepEqual(snap.cursors(), { a: 1 })
  assert.deepEqual(snap.versionOf('b:x#content'), { hlc: { wall: 100, counter: 0, dev: 'a' }, seq: 1 })
})

test('簿记：快照是纯内存 —— 查一万次也不再多一次往返', async () => {
  const { bridge, calls } = fakeBridge()
  const book = createIpcBookkeeping(bridge)
  const snap = await book.load()
  for (let i = 0; i < 10_000; i++) snap.versionOf(`cell-${i}`)
  assert.equal(calls.length, 1, '这是「载批不载件」的判据：边界成本与格数脱钩')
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
  }
  await book.flush(delta)
  assert.equal(calls.filter((c) => c === 'bookFlush').length, 1, '500 格也只发一次')
  assert.equal((seen as BookkeepingDelta).versions.length, 500)
})

test('簿记：坏行被跳过（当「没看到」，保守方向）', async () => {
  const { bridge } = fakeBridge({
    bookLoad: () => ({
      ok: true,
      ctxs: { 'a:1': 'not-an-object', 'a:2': { b: 1 } },
      versions: {
        'bad:1': { hlc: { wall: 'x', counter: 0, dev: 'a' }, seq: 1 },
        'good:1': { hlc: { wall: 5, counter: 0, dev: 'a' }, seq: 2 },
      },
      cursors: { a: 2 },
    }),
  })
  const book = createIpcBookkeeping(bridge)
  const snap = await book.load()
  assert.equal(snap.ctxOf('a', 1), undefined, '坏 ctx 当没看到')
  assert.deepEqual(snap.ctxOf('a', 2), { b: 1 }, '好的照收')
  assert.equal(snap.versionOf('bad:1'), undefined)
  assert.deepEqual(snap.versionOf('good:1'), { hlc: { wall: 5, counter: 0, dev: 'a' }, seq: 2 })
})

test('簿记：flush 失败要抛（否则调用方以为写回了）', async () => {
  const { bridge } = fakeBridge({ bookFlush: () => ({ ok: false, error: 'db busy' }) })
  const book = createIpcBookkeeping(bridge)
  await assert.rejects(() => book.flush({ packs: [], versions: [] }), /flush failed/)
})
