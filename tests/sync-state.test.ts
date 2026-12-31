/**
 * **库编排事实的同步**：编码/投影 ＋ 两台设备收敛（含并发不同条目、删除、快照冷启动）。
 *
 * 主语是库 ⇒ 跟库同步；粒度按「两台设备能不能各自都对」拆成格：
 * 不同块折叠/不同固定/不同筛选各是一格，不互相覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { LibraryState } from '../src/core/storage/state-subject.ts'
import { SYNC_SCHEMA_VERSION } from '../src/core/identity/library.ts'
import { EXTRACT_TODOS_RECIPE_ID } from '../src/core/ai/recipe.ts'
import { DEFAULT_DOCK } from '../src/core/infra/workspace.ts'
import type { CellValue, CellVersion, Hlc } from '../src/core/sync/cells.ts'
import { cellValueHash } from '../src/core/sync/cells.ts'
import { mergeCells, type PackCtx } from '../src/core/sync/merge.ts'
import { STATE_SNAPSHOT_ROOT, applyStateCells, changedLibraryStateCells, cellsOfLibraryState, isStateCellKey } from '../src/core/sync/state-cells.ts'
import { keepStateConflict, takeStateConflict } from '../src/core/sync/state-conflicts.ts'
import {
  SyncEngine,
  type BookkeepingDelta,
  type BookkeepingSnapshot,
  type LocalLibrary,
  type RemoteStore,
  type Sealer,
  type SyncBookkeeping,
} from '../src/core/sync/engine.ts'
import { HlcClock } from '../src/core/sync/hlc.ts'

const baseState = (): LibraryState => ({
  dock: structuredClone(DEFAULT_DOCK),
  folded: { b0: true },
  bodyFolded: {},
  mountViews: { 'journal:refs': 'table' },
  mountGroups: { 'journal:refs': 'tag' },
  directorySorts: { page: 'name' },
  pageMode: 'outline',
  journalMounts: [{ id: 'j0', kind: 'derived', source: 'refs' }],
  palettePins: ['auto-a'],
  slashPins: [],
  tagPins: {},
  filterPresets: [{ id: 'f0', name: 'A', where: { tag: 'task' } }],
  savedSearches: [{ id: 's0', query: '&任务&' }],
  keys: { 'auto/one|null': 'mod+u' },
  aiRecipes: [],
  aiMenuRecipes: ['builtin/icon'],
  libraryTheme: {},
})

const v = (seq: number, dev: string, wall = 10 + seq): CellVersion => ({ hlc: { wall, counter: 0, dev }, seq })

test('库编排格：编码 → 投影往返保留全部字段；删一个元素只动那一格', () => {
  const state = baseState()
  const cells = cellsOfLibraryState(state)
  assert.ok(cells.every((c) => isStateCellKey(c.key)))
  assert.ok(cells.some((c) => c.key === 'l:dock'), '标量是一格')
  assert.ok(cells.some((c) => c.key === 'l:folded:b0'))
  assert.equal(cells.some((c) => c.key === 'l:folded:b0:b1'), false)

  const versioned: CellValue[] = cells.map((c) => ({ ...c, v: v(1, 'a') }))
  const emptyBase: LibraryState = {
    ...baseState(),
    folded: {},
    bodyFolded: {},
    mountViews: {},
    mountGroups: {},
    directorySorts: {},
    journalMounts: [],
    palettePins: [],
    slashPins: [],
    filterPresets: [],
    savedSearches: [],
    keys: {},
    aiRecipes: [],
    aiMenuRecipes: [],
  }
  const roundTrip = applyStateCells(emptyBase, versioned)
  assert.deepEqual(roundTrip, state)

  const removed = applyStateCells(state, [
    { key: 'l:folded:b0', value: { present: false }, v: v(2, 'b') },
    { key: 'l:palettePins:auto-a', value: { present: false }, v: v(2, 'b') },
  ])
  assert.deepEqual(removed.folded, {})
  assert.deepEqual(removed.palettePins, [])
  assert.deepEqual(removed.mountGroups, state.mountGroups, '别的字段未被这批格碰到，必须留着')
})

test('库设置增量：map/set 忽略合成顺序键，记录重排不覆盖远端更新', () => {
  const base: LibraryState = {
    ...baseState(),
    quickNoteLast: { journal: 'note-old', keep: 'note-keep' },
    folded: { old: true, stable: true },
    savedSearches: [{ id: 's0', query: 'base' }],
  }
  const local: LibraryState = {
    ...base,
    quickNoteLast: { journal: 'note-local', 'block-x': 'note-x' },
    folded: { stable: true, added: true },
    pageMode: 'document',
    savedSearches: [{ id: 's0', query: 'base' }, { id: 's1', query: 'local' }],
  }
  assert.deepEqual(changedLibraryStateCells(base, structuredClone(base)), [], '无变化时不产生任何折叠格')

  const remote: LibraryState = {
    ...base,
    quickNoteLast: { journal: 'note-remote', keep: 'note-remote-keep', remote: 'note-remote' },
    folded: { old: true, stable: true, remote: true },
    savedSearches: [{ id: 's0', query: 'remote' }, { id: 's2', query: 'remote-only' }],
  }
  const merged = applyStateCells(remote, changedLibraryStateCells(base, local))
  assert.deepEqual(merged.quickNoteLast, { journal: 'note-local', 'block-x': 'note-x', remote: 'note-remote' })
  assert.equal(Object.hasOwn(merged.quickNoteLast, 'keep'), false, '真实删除格生效')
  assert.deepEqual(merged.folded, { stable: true, added: true, remote: true }, '未改的旧 set 元素不复活')
  assert.equal(merged.pageMode, 'document')
  assert.deepEqual(merged.savedSearches, [
    { id: 's0', query: 'remote' },
    { id: 's1', query: 'local' },
    { id: 's2', query: 'remote-only' },
  ])
})

test('库设置顺序增量：前插只加新项，反序保留远端负载且不复活删除项', () => {
  const base: LibraryState = {
    ...baseState(),
    palettePins: ['a', 'b'],
    savedSearches: [{ id: 's0', query: 'base' }, { id: 's1', query: 'second' }],
  }
  const front = changedLibraryStateCells(base, { ...base, palettePins: ['z', 'a', 'b'] })
  assert.deepEqual(front.map((cell) => cell.key), ['l:palettePins:z'], '前插只增加新元素格')
  assert.deepEqual(applyStateCells(base, front).palettePins, ['z', 'a', 'b'])

  const reversed = changedLibraryStateCells(base, {
    ...base,
    palettePins: ['b', 'a'],
    savedSearches: [{ id: 's1', query: 'second' }, { id: 's0', query: 'base' }],
  })
  const pinMoves = reversed.filter((cell) => cell.key.startsWith('l:palettePins:'))
  assert.equal(pinMoves.length, 2, '反序改变两项顺序格')
  assert.ok(pinMoves.every((cell) => cell.existingOnly && !('item' in (cell.value as object))))
  const remote = {
    ...base,
    palettePins: ['b'],
    savedSearches: [{ id: 's0', query: 'remote edit' }, { id: 's1', query: 'second' }],
  }
  const merged = applyStateCells(remote, reversed)
  assert.deepEqual(merged.palettePins, ['b'], '另一窗删掉的旧项不因重排复活')
  assert.deepEqual(merged.savedSearches, [
    { id: 's1', query: 'second' },
    { id: 's0', query: 'remote edit' },
  ], '记录只改顺序时沿用当前负载')
})

test('库编排格：两台各改不同条目合并后都在（不同键各是一格）', () => {
  const state = baseState()
  const a: CellValue[] = [
    { key: 'l:folded:bA', value: { present: true, ord: 'a1' }, v: v(1, 'a') },
    { key: 'l:palettePins:auto-b', value: { present: true, ord: 'b1' }, v: v(1, 'a') },
  ]
  const b: CellValue[] = [
    { key: 'l:folded:bB', value: { present: true, ord: 'b2' }, v: v(1, 'b') },
    { key: 'l:palettePins:auto-c', value: { present: true, ord: 'c1' }, v: v(1, 'b') },
  ]
  const local = cellsOfLibraryState(state).map((c) => ({ ...c, v: v(0, 'base', 1) }))
  const merged = mergeCells(local, [...a, ...b], () => undefined)
  const winners = merged.winners
  const baseByKey = new Map(cellsOfLibraryState(state).map((c) => [c.key, c.value]))
  // 合并结果里，新键的胜者来自远端；未变的本地键保留
  const applied = [...a, ...b].map((c) => winners.get(c.key)!).filter(Boolean)
  const next = applyStateCells(state, applied)
  assert.equal(next.folded.bA, true)
  assert.equal(next.folded.bB, true)
  assert.equal(next.folded.b0, true, '原本的折叠保留')
  assert.deepEqual(next.palettePins, ['auto-a', 'auto-b', 'auto-c'])
  assert.ok(baseByKey.has('l:folded:b0'))
})

/* ------------------------------------------------------------ 引擎级 */

class MemStore implements RemoteStore {
  private readonly objects = new Map<string, Uint8Array>()
  async put(name: string, bytes: Uint8Array) { this.objects.set(name, bytes) }
  async get(name: string) { return this.objects.get(name) }
  async list(prefix: string, opts?: { startAfter?: string }) {
    const all = [...this.objects.keys()].filter((k) => k.startsWith(prefix))
    const after = opts?.startAfter
    return (after === undefined ? all : all.filter((k) => k > after)).sort()
  }
  async listPrefixes(prefix: string) {
    const out = new Set<string>()
    for (const k of this.objects.keys()) {
      if (!k.startsWith(prefix)) continue
      const rest = k.slice(prefix.length)
      const i = rest.indexOf('/')
      if (i > 0) out.add(prefix + rest.slice(0, i + 1))
    }
    return [...out].sort()
  }
  async delete(name: string) { this.objects.delete(name) }
  async deleteMany(names: readonly string[]) { for (const n of names) this.objects.delete(n) }
  names(): string[] { return [...this.objects.keys()].sort() }
}

const memSealer = (): Sealer => ({
  async sealContent(_kind, _epoch, plain) {
    const name = createHash('sha256').update(plain).digest('hex')
    return { name, bytes: plain }
  },
  async openContent(_kind, _epoch, bytes) { return bytes },
  async sealUnique(_kind, _epoch, _dev, _seq, plain) { return { name: 'unique', bytes: plain } },
  async openUnique(_kind, _epoch, bytes) { return bytes },
})

class MemBook implements SyncBookkeeping {
  private readonly ctx = new Map<string, PackCtx>()
  private readonly versions = new Map<string, CellVersion>()
  private readonly hashes = new Map<string, string>()
  own = 0
  clock = { wall: 0, counter: 0 }
  async load(): Promise<BookkeepingSnapshot> {
    return {
      cursors: () => {
        const out: Record<string, number> = {}
        for (const k of this.ctx.keys()) {
          const [dev, seq] = k.split(':')
          out[dev!] = Math.max(out[dev!] ?? 0, Number(seq))
        }
        return out
      },
      ownSeq: () => this.own,
      hlc: () => ({ ...this.clock }),
      logBytes: () => 0,
      purged: () => new Set(),
      pendingPurged: () => [],
      purgePacks: () => [],
    }
  }
  async ctxsOf(pairs: readonly { dev: string; seq: number }[]) {
    const out = new Map<string, PackCtx>()
    for (const p of pairs) {
      const c = this.ctx.get(`${p.dev}:${p.seq}`)
      if (c) out.set(`${p.dev}:${p.seq}`, c)
    }
    return out
  }
  async versionsOf(keys: readonly string[]) {
    const out = new Map<string, CellVersion>()
    for (const k of keys) {
      const x = this.versions.get(k)
      if (x) out.set(k, x)
    }
    return out
  }
  async hashesOfBlocks(ids: readonly string[]) {
    const out = new Map<string, string>()
    for (const id of ids) {
      for (const [k, h] of this.hashes) if (k.startsWith(`b:${id}#`)) out.set(k, h)
    }
    return out
  }
  async stateHashes() {
    return new Map([...this.hashes].filter(([k]) => k.startsWith('l:')))
  }
  async flush(delta: BookkeepingDelta) {
    for (const p of delta.packs) this.ctx.set(`${p.dev}:${p.seq}`, p.cur)
    for (const x of delta.versions) this.versions.set(x.key, x.v)
    for (const h of delta.valueHashes) this.hashes.set(h.key, h.hash)
    if (delta.ownSeq !== undefined) this.own = delta.ownSeq
    if (delta.hlc) this.clock = { ...delta.hlc }
  }
}

function memLibrary(initial: LibraryState) {
  const lib = initial
  const local: LocalLibrary & { applied: LibraryState[] } = {
    applied: [],
    place: () => undefined,
    ensure: async () => {},
    lookup: () => ({ block: undefined, parent: null }),
    apply: () => {},
    flush: async () => true,
    blockPage: async () => ({ entries: [], next: null }),
    libraryState: () => lib,
    applyLibraryState: (next) => {
      Object.assign(lib, next)
      for (const k of Object.keys(lib)) {
        if (!(k in next)) Reflect.deleteProperty(lib, k)
      }
      local.applied.push(structuredClone(next))
    },
  }
  return { lib, local }
}

function memEngine(store: RemoteStore, dev: string, state: LibraryState, schema = 27) {
  const book = new MemBook()
  const { lib, local } = memLibrary(state)
  const clock = new HlcClock(dev)
  const tick = (): Hlc => clock.tick()
  const engine = new SyncEngine({
    store,
    sealer: memSealer(),
    book,
    lib: local,
    opts: { dev, schema, epoch: 1, now: () => 1000 },
  })
  return { engine, book, lib, local, tick }
}

test('库编排同步：A push → B pull；之后两台各改不同条目都保留；删除也传过去', async () => {
  const store = new MemStore()
  const aState = baseState()
  const bState = baseState()
  bState.folded = {}
  bState.palettePins = []
  const A = memEngine(store, 'dev-a', aState)
  const B = memEngine(store, 'dev-b', bState)

  const first = await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  assert.equal(first.pushed, true)
  assert.ok(first.cells > 0, '库编排格随 push 走')

  const pulled = await B.engine.pull()
  assert.equal(pulled.packs, 1)
  assert.equal(B.lib.folded.b0, true, 'B 收到 A 的折叠')
  assert.deepEqual(B.lib.palettePins, ['auto-a'])
  assert.deepEqual(B.lib.mountGroups, { 'journal:refs': 'tag' })

  // 两台各改不同条目（离线）
  delete A.lib.folded.b0
  A.lib.folded.bA = true
  B.lib.folded.bB = true
  B.lib.palettePins = [...B.lib.palettePins, 'auto-b']

  const pa = await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  const pb = await B.engine.push(B.tick, { blockIds: [], blocks: [] })
  assert.equal(pa.pushed, true)
  assert.equal(pb.pushed, true)

  await A.engine.pull()
  await B.engine.pull()
  assert.deepEqual(A.lib.folded, { bA: true, bB: true }, '删除 b0 与新增 bA/bB 都收敛')
  assert.deepEqual(B.lib.folded, { bA: true, bB: true })
  assert.deepEqual(A.lib.palettePins, ['auto-a', 'auto-b'])
  assert.deepEqual(B.lib.palettePins, ['auto-a', 'auto-b'])

  // 没有任何变化再 push ⇒ 不发包（值哈希跳过）
  const quiet = await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  assert.equal(quiet.pushed, false)
})

test('库编排同步：快照含库编排分片，新设备 bootstrap 后拿到同一份', async () => {
  const store = new MemStore()
  const A = memEngine(store, 'dev-a', baseState())
  await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  const snap = await A.engine.snapshot()
  assert.ok(snap.segments >= 1)
  const manifests = (await store.list('snapshots/')).filter((n) => n.endsWith('/manifest'))
  assert.equal(manifests.length, 1)

  const C = memEngine(store, 'dev-c', { ...baseState(), folded: {}, palettePins: [] })
  const boot = await C.engine.bootstrap()
  assert.equal(boot.snapshot, true)
  assert.deepEqual(C.lib.folded, { b0: true })
  assert.deepEqual(C.lib.palettePins, ['auto-a'])
  assert.deepEqual(C.lib.savedSearches, baseState().savedSearches)
  assert.ok(STATE_SNAPSHOT_ROOT.length > 0)
})

test('库编排同步：只有库编排变化时下一次 push 只带变化的格（不重发未变格）', async () => {
  const store = new MemStore()
  const A = memEngine(store, 'dev-a', baseState())
  const p1 = await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  A.lib.pageMode = 'document'
  const p2 = await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  assert.equal(p2.pushed, true)
  assert.equal(p2.cells, 1, '只发 pageMode 这一格')
  assert.ok(p1.cells > p2.cells)
})

test('库编排冲突：同一条目并发各写一版 ⇒ 双方都落成冲突记录；可保留当前或采用另一版；冲突本身不产生冲突之冲突', async () => {
  const store = new MemStore()
  const A = memEngine(store, 'dev-a', baseState())
  const B = memEngine(store, 'dev-b', baseState())
  await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  await B.engine.pull()

  A.lib.mountGroups = { ...A.lib.mountGroups, 'journal:refs': 'byName' }
  B.lib.mountGroups = { ...B.lib.mountGroups, 'journal:refs': 'byDate' }
  await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  await B.engine.push(B.tick, { blockIds: [], blocks: [] })
  const pa = await A.engine.pull()
  const pb = await B.engine.pull()
  assert.ok(pa.conflicts.size >= 1)
  assert.ok(pb.conflicts.size >= 1)
  assert.equal((A.lib.conflicts ?? []).length, 1, 'A 落成一条库编排冲突')
  assert.equal((B.lib.conflicts ?? []).length, 1, 'B 落成同一条库编排冲突')
  assert.deepEqual(A.lib.conflicts, B.lib.conflicts, '两台算出同一个冲突 id 与输家值')
  const entry = A.lib.conflicts![0]!
  assert.equal(entry.cellKey, 'l:mountGroups:journal%3Arefs')
  assert.ok(entry.value !== undefined)

  // 冲突记录本身随普通库编排格同步：再互推一轮不产生「冲突的冲突」
  await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  await B.engine.pull()
  await B.engine.push(B.tick, { blockIds: [], blocks: [] })
  await A.engine.pull()
  assert.equal((A.lib.conflicts ?? []).length, 1, '冲突记录互推后不增殖')
  assert.equal((B.lib.conflicts ?? []).length, 1)
  assert.deepEqual(A.lib.conflicts, B.lib.conflicts)

  // 保留当前：只摘掉冲突记录，现值不动
  const before = A.lib.mountGroups['journal:refs']
  const kept = keepStateConflict(A.lib, entry.id)
  assert.deepEqual(kept.conflicts, [])
  assert.equal(kept.mountGroups['journal:refs'], before)

  // 采用另一版：输家值写回状态并摘掉冲突记录
  const taken = takeStateConflict(A.lib, entry.id)
  assert.deepEqual(taken.conflicts, [])
  assert.notEqual(taken.mountGroups['journal:refs'], before)
})

test('标签主动作按标签独立同步，空映射不发格，解绑只移除指定入口', async () => {
  const store = new MemStore()
  const A = memEngine(store, 'dev-a', baseState(), SYNC_SCHEMA_VERSION)
  const B = memEngine(store, 'dev-b', baseState(), SYNC_SCHEMA_VERSION)
  assert.ok(!cellsOfLibraryState(A.lib).some((cell) => cell.key.startsWith('l:tagPins:')))
  A.lib.tagPins = { meeting: { recipeId: EXTRACT_TODOS_RECIPE_ID } }
  B.lib.tagPins = { project: { automationId: 'auto-a' } }
  await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  await B.engine.push(B.tick, { blockIds: [], blocks: [] })
  await A.engine.pull()
  await B.engine.pull()
  assert.deepEqual(A.lib.tagPins, { meeting: { recipeId: EXTRACT_TODOS_RECIPE_ID }, project: { automationId: 'auto-a' } })
  assert.deepEqual(B.lib.tagPins, A.lib.tagPins)
  A.lib.tagPins = { project: { automationId: 'auto-a' } }
  await A.engine.push(A.tick, { blockIds: [], blocks: [] })
  await B.engine.pull()
  assert.deepEqual(B.lib.tagPins, A.lib.tagPins)
})

test('同步协议 schema 闸：旧客户端拒绝比它新的包与快照，不静默丢新域格', async () => {
  const store = new MemStore()
  const pinned = { ...baseState(), tagPins: { meeting: { recipeId: EXTRACT_TODOS_RECIPE_ID } } }
  const newer = memEngine(store, 'dev-new', pinned, SYNC_SCHEMA_VERSION)
  const older = memEngine(store, 'dev-old', baseState(), 35)
  await newer.engine.push(newer.tick, { blockIds: [], blocks: [] })
  await assert.rejects(() => older.engine.pull(), /newer schema/)

  const snapStore = new MemStore()
  const newerSnap = memEngine(snapStore, 'dev-new', pinned, SYNC_SCHEMA_VERSION)
  await newerSnap.engine.snapshot()
  const olderSnap = memEngine(snapStore, 'dev-old', baseState(), 35)
  await assert.rejects(() => olderSnap.engine.bootstrap(), /newer schema/)
})

test('库编排格值哈希与摘要一致（便于跨实现核对）', () => {
  // 至少锁住：不同值不同哈希；删除格与 present 格不同
  assert.notEqual(cellValueHash({ present: false }), cellValueHash({ present: true, ord: 'a' }))
})
