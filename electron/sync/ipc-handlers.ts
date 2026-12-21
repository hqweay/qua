/**
 * **同步 IPC 的主进程侧**：把六个动作接到钥匙、S3、SQLite 上。
 *
 * ## 为什么在这里而不在 `service.ts`
 *
 * `service.ts` 是**策略**（什么时候能同步、钥匙从哪来）；本文件是**传输**（把
 * 渲染层的调用折成具体实现）。分开之后：
 *   · 策略可以单测（注入假端口）；
 *   · 传输只做「参数校验 ＋ 调用 ＋ 折形状」，不判业务。
 *
 * ## 每个 handler 的第一件事都是**验参数**
 *
 * 渲染层送来的东西不可信（插件、DevTools、被改过的页面）。而这里的失败模式很糟：
 * 一个坏的 `kind` 会让 AAD 算错，一个坏的 `name` 会写到桶的别处。
 * 所以每个 handler 都先判形状，不合法就返回 `{ok:false}` 而不是抛——
 * 渲染层拿到的是「这次调用失败」，不是一个未捕获的拒绝。
 */
import type { Db } from '../library/sqlite.ts'
import type { LibraryKeyState } from './keys.ts'
import { deriveSubkeys, initCrypto, open, sealContent, sealUnique } from './envelope.ts'
import type { S3Store } from './s3-store.ts'
import {
  cellVersionStore,
  markPurgePacks,
  markPurged,
  markPurgedPushed,
  packCtxLookup,
  packCtxOf,
  pendingPurged,
  prunePackCtx,
  purgedIds,
  purgedPacks,
  readCursors,
  readClock,
  readOwnSeq,
  writeClock,
  writeOwnSeq,
  writePackCtx,
  writeStartCursors,
} from '../library/sync-store.ts'
import {
  ackDirty,
  advanceFull,
  beginFull,
  clearSnapshotDirty,
  finishFull,
  hashesOfBlocks,
  orphanHashes,
  readDirtyState,
  readSnapshotAll,
  stateHashes,
  takeDirty,
  takeSnapshotRoots,
  versionsOf,
  writeLogBytes,
} from '../library/dirty.ts'
import type { BookkeepingDelta } from '../../src/core/sync/engine.ts'
import type { PackCtx } from '../../src/core/sync/merge.ts'

/** handler 的依赖（每会话一份） */
export interface SyncIpcDeps {
  /** 这个库的 db（簿记住这里） */
  db: Db
  /** 这个库的 S3 存储（凭据来自选中的连接器；没选 ⇒ `null`） */
  store: () => S3Store | null
  /** 本次会话解开的 RK；没解锁 ⇒ `null` */
  rootKey: () => Uint8Array | null
  /** 这个库的钥匙状态（拿 `epoch` 与 `kid`） */
  keyState: () => LibraryKeyState | null
}

/**
 * **加密 epoch**：从钥匙状态里取。
 *
 * 没有钥匙状态时按 1——那时对象本来就发不出去（没解锁 ⇒ 早退了），
 * 这个值不会被真正用上。默认取 1 而不是 0：epoch 0 会与「未初始化」混在一起，
 * 而那是两种不同的状态。
 */
function epochOf(deps: SyncIpcDeps): number {
  return deps.keyState()?.epoch ?? 1
}

/** 参数里的 `kind` 只认三种（内容对象／包／快照） */
function isKind(v: unknown): v is 'blob' | 'pack' | 'snapshot' {
  return v === 'blob' || v === 'pack' || v === 'snapshot'
}

/** 把 `ArrayBuffer` 视图折成 `Uint8Array`（结构化克隆给回来的是 buffer） */
function asBytes(v: unknown): Uint8Array | null {
  if (v instanceof ArrayBuffer) return new Uint8Array(v)
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
  return null
}

/** 一个 IPC 字节回复（`bytes` 用 ArrayBuffer 传，结构化克隆能搬） */
function bytesReply(bytes: Uint8Array): { ok: true; bytes: ArrayBuffer } {
  return { ok: true, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
}

/**
 * **加解密**（`qua:sync/seal` 与 `qua:sync/open`）。
 *
 * `dev`／`seq` 为 `null` ＝ 内容对象（AAD 不绑位置）；否则是唯一对象（AAD 绑位置）。
 * 这个区别**只在这里判**——引擎那边只知道「是哪种对象」，不知道 AAD 怎么拼。
 */
export async function handleSeal(
  deps: SyncIpcDeps,
  kind: unknown,
  epoch: unknown,
  dev: unknown,
  seq: unknown,
  plainRaw: unknown,
): Promise<unknown> {
  if (!isKind(kind) || typeof epoch !== 'number') return { ok: false, error: 'bad-args' }
  const plain = asBytes(plainRaw)
  if (!plain) return { ok: false, error: 'bad-bytes' }
  const rk = deps.rootKey()
  if (!rk) return { ok: false, error: 'locked' }
  await initCrypto()
  const keys = deriveSubkeys(rk)
  const e = epochOf(deps)
  if (kind === 'blob') {
    const r = sealContent(keys, kind, e, plain)
    return { name: r.name, ...bytesReply(r.bytes) }
  }
  // 唯一对象必须带位置：缺了就是调用方写错了，不能猜一个
  if (typeof dev !== 'string' || typeof seq !== 'number') return { ok: false, error: 'bad-args' }
  const r = sealUnique(keys, kind, e, dev, seq, plain)
  return { name: r.name, ...bytesReply(r.bytes) }
}

export async function handleOpen(
  deps: SyncIpcDeps,
  kind: unknown,
  epoch: unknown,
  dev: unknown,
  seq: unknown,
  bytesRaw: unknown,
): Promise<unknown> {
  if (!isKind(kind) || typeof epoch !== 'number') return { ok: false, error: 'bad-args' }
  const bytes = asBytes(bytesRaw)
  if (!bytes) return { ok: false, error: 'bad-bytes' }
  const rk = deps.rootKey()
  if (!rk) return { ok: false, error: 'locked' }
  await initCrypto()
  const keys = deriveSubkeys(rk)
  const e = epochOf(deps)
  const position =
    kind === 'blob'
      ? undefined
      : typeof dev === 'string' && typeof seq === 'number'
        ? { dev, seq }
        : undefined
  const r = open(keys, kind, e, bytes, position)
  return r.ok ? bytesReply(r.plain) : { ok: false, error: r.failure.reason }
}

/* ------------------------------------------------------------ 存储 */

export async function handleStorePut(deps: SyncIpcDeps, name: unknown, bytesRaw: unknown): Promise<unknown> {
  if (typeof name !== 'string' || name === '') return { ok: false, error: 'bad-args' }
  const bytes = asBytes(bytesRaw)
  if (!bytes) return { ok: false, error: 'bad-bytes' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    await store.put(name, bytes)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function handleStoreGet(deps: SyncIpcDeps, name: unknown): Promise<unknown> {
  if (typeof name !== 'string' || name === '') return { ok: false, error: 'bad-args' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    const bytes = await store.get(name)
    // 「没有」必须与「读失败」分开：前者是 `missing`，后者是 `ok:false`
    return bytes ? bytesReply(bytes) : { ok: false, missing: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function handleStoreList(deps: SyncIpcDeps, prefix: unknown, startAfterRaw?: unknown): Promise<unknown> {
  if (typeof prefix !== 'string') return { ok: false, error: 'bad-args' }
  if (startAfterRaw !== undefined && startAfterRaw !== null && typeof startAfterRaw !== 'string') {
    return { ok: false, error: 'bad-args' }
  }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    const startAfter = typeof startAfterRaw === 'string' && startAfterRaw !== '' ? startAfterRaw : undefined
    return { ok: true, names: await store.list(prefix, startAfter !== undefined ? { startAfter } : undefined) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * **列名字与写入时刻**（分片 GC 的对象年龄来源）。
 *
 * 宿主不支持 `listWithTime`（旧 store）⇒ 回 `{ok:true, items:[]}` 而不是报错：
 * GC 看到空候选集就不删，保守方向正确；报错会让整轮同步失败。
 */
export async function handleStoreListWithTime(deps: SyncIpcDeps, prefix: unknown): Promise<unknown> {
  if (typeof prefix !== 'string') return { ok: false, error: 'bad-args' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  if (typeof store.listWithTime !== 'function') return { ok: true, items: [] }
  try {
    return { ok: true, items: await store.listWithTime(prefix) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function handleStoreListPrefixes(deps: SyncIpcDeps, prefix: unknown): Promise<unknown> {
  if (typeof prefix !== 'string') return { ok: false, error: 'bad-args' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    return { ok: true, prefixes: await store.listPrefixes(prefix) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function handleStoreDelete(deps: SyncIpcDeps, name: unknown): Promise<unknown> {
  if (typeof name !== 'string' || name === '') return { ok: false, error: 'bad-args' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    await store.delete(name)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * **批量删**（截断用）：名字清单一次交出去，服务端按 1000/请求分批。
 *
 * 上限 10,000：截断自己按 1000 切，再大就是调用方没分页；跨进程一次搬几千个
 * 字符串只占几十 KB，不值得为它加协议。
 */
export async function handleStoreDeleteMany(deps: SyncIpcDeps, namesRaw: unknown): Promise<unknown> {
  if (!Array.isArray(namesRaw) || namesRaw.length > 10_000 || !namesRaw.every((x) => typeof x === 'string' && x !== '')) {
    return { ok: false, error: 'bad-args' }
  }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    await store.deleteMany(namesRaw as string[])
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/* ------------------------------------------------------------ 簿记 */

/**
 * **读簿记的「小半份」**：包游标向量、水位、HLC、自上次快照以来的包字节。
 *
 * 格版本与值哈希**不再整表读**：push 按块取（`hashesOfBlocks`），pull 按包取
 * （`versionsOf`）。整表读在 10 万块时是 60 万行、约 200MB 堆——这是读面换掉的第一件事。
 */
export function handleBookLoad(deps: SyncIpcDeps): unknown {
  // 包游标不进这份读面：合并按 carrier 惰性取（`handleBookCtxs`），
  // 整表读会让「一轮同步的成本」随收到的包数线性增长。
  return {
    ok: true,
    cursors: readCursors(deps.db),
    ownSeq: readOwnSeq(deps.db),
    hlc: readClock(deps.db),
    logBytes: readDirtyState(deps.db).logBytes,
    // purge 墓碑：全量（合并过滤/快照）、待发（push）、含墓碑的包坐标（截断保留集）
    purged: purgedIds(deps.db),
    pendingPurged: pendingPurged(deps.db),
    purgePacks: purgedPacks(deps.db),
  }
}

/**
 * **一批 carrier 的包游标**（合并前按包取）：`(dev, seq)` 主键点查。
 *
 * 上限 20,000：一页快照 ~4000 格、每个格一个 carrier 去重后通常只有几十个；
 * 取到几万说明调用方没去重，宁可拒绝也不做 O(格数) 的往返。
 */
export function handleBookCtxs(deps: SyncIpcDeps, pairsRaw: unknown): unknown {
  if (!Array.isArray(pairsRaw) || pairsRaw.length > 20_000) return { ok: false, error: 'bad-args' }
  const pairs: { dev: string; seq: number }[] = []
  for (const p of pairsRaw) {
    if (p === null || typeof p !== 'object') return { ok: false, error: 'bad-args' }
    const o = p as Record<string, unknown>
    if (typeof o.dev !== 'string' || typeof o.seq !== 'number') return { ok: false, error: 'bad-args' }
    pairs.push({ dev: o.dev, seq: o.seq })
  }
  return { ok: true, rows: packCtxOf(deps.db, pairs) }
}

/** **拍照那一刻的快照增量状态**（现读；脏 root ＋ 必须全量） */
export function handleSnapshotState(deps: SyncIpcDeps): unknown {
  return { ok: true, roots: takeSnapshotRoots(deps.db), all: readSnapshotAll(deps.db) }
}

/**
 * **本轮的脏块**（push 的读面）：块 id ＋ 水位 ＋ 全量开关/游标。
 *
 * 全量开关打开时 `ids` 为空——渲染层走分页扫描（`syncOrder` 的父先于子序），
 * 不把整库 id 一次搬过去。
 */
export function handleChangesTake(deps: SyncIpcDeps): unknown {
  return { ok: true, ...takeDirty(deps.db) }
}

/** **开始一轮全量**：记下起始水位（返回它）；下一次 take 会带 `fullAfter=''` */
export function handleBeginFull(deps: SyncIpcDeps): unknown {
  return { ok: true, start: beginFull(deps.db) }
}

/** **按块取值哈希**（push 的删除判据；每块一次主键范围查询） */
export function handleHashes(deps: SyncIpcDeps, idsRaw: unknown): unknown {
  if (!Array.isArray(idsRaw) || !idsRaw.every((x) => typeof x === 'string')) return { ok: false, error: 'bad-args' }
  return { ok: true, rows: hashesOfBlocks(deps.db, idsRaw as string[]) }
}

/** **库编排格的旧值哈希**（push 的跳过与删除判据） */
export function handleStateHashes(deps: SyncIpcDeps): unknown {
  return { ok: true, rows: stateHashes(deps.db) }
}

/** **按包取本地格版本**（合并前一次批量；`cell_key` 主键点查） */
export function handleVersions(deps: SyncIpcDeps, keysRaw: unknown): unknown {
  if (!Array.isArray(keysRaw) || !keysRaw.every((x) => typeof x === 'string')) return { ok: false, error: 'bad-args' }
  return { ok: true, rows: versionsOf(deps.db, keysRaw as string[]) }
}

/** **全量收尾的孤儿哈希**：格簿记里有、`Block` 里已经没有的块（扫描前就被清除的） */
export function handleOrphanHashes(deps: SyncIpcDeps): unknown {
  const r = orphanHashes(deps.db)
  return { ok: true, ids: r.ids, rows: r.rows }
}

/**
 * **写回增量**（一轮同步一次事务）。
 *
 * 为什么增量而不是整份覆盖：整份覆盖会重写几万行没变的格；
 * 而增量天然幂等（同一批写两次结果相同），所以中途崩了重来一轮即可。
 *
 * 读面的推进也在这个事务里：`dirtyAck`（删已推送的脏行）、`fullAfter`（全量断点）、
 * `finishFull`（关全量并清扫描前的脏行）、`logBytes`（快照判据的输入）。分开写会留下
 * 「包发出去了、脏行没删」或「全量关了、断点没落」的半状态。
 */
export function handleBookFlush(deps: SyncIpcDeps, deltaRaw: unknown): unknown {
  if (deltaRaw === null || typeof deltaRaw !== 'object') return { ok: false, error: 'bad-args' }
  const delta = deltaRaw as Partial<BookkeepingDelta>
  const packs = Array.isArray(delta.packs) ? delta.packs : []
  const versions = Array.isArray(delta.versions) ? delta.versions : []
  const valueHashes = Array.isArray(delta.valueHashes) ? delta.valueHashes : []
  const ownSeq = typeof delta.ownSeq === 'number' && Number.isInteger(delta.ownSeq) && delta.ownSeq >= 0 ? delta.ownSeq : null
  const hlcRaw = delta.hlc
  const hlc = hlcRaw !== null && typeof hlcRaw === 'object' && typeof hlcRaw.wall === 'number' && typeof hlcRaw.counter === 'number'
    ? { wall: hlcRaw.wall, counter: hlcRaw.counter }
    : null
  const dirtyAck =
    typeof delta.dirtyAck === 'number' && Number.isInteger(delta.dirtyAck) && delta.dirtyAck >= 0 ? delta.dirtyAck : undefined
  const fullAfter = delta.fullAfter === null ? null : typeof delta.fullAfter === 'string' ? delta.fullAfter : undefined
  const finish = delta.finishFull === true
  const logBytes =
    typeof delta.logBytes === 'number' && Number.isFinite(delta.logBytes) && delta.logBytes >= 0 ? delta.logBytes : undefined
  const snapshotDone = delta.snapshotDone === true
  const purgedRaw = delta.purged
  const purged = Array.isArray(purgedRaw)
    ? purgedRaw.filter((x): x is string => typeof x === 'string' && x !== '')
    : []
  const purgeAckRaw = delta.purgeAck
  const purgeAck = Array.isArray(purgeAckRaw)
    ? purgeAckRaw.filter((x): x is string => typeof x === 'string' && x !== '')
    : []
  const purgePacksRaw = delta.purgePacks
  const purgePacks: { dev: string; seq: number }[] = []
  if (Array.isArray(purgePacksRaw)) {
    for (const x of purgePacksRaw) {
      if (x === null || typeof x !== 'object') continue
      const o = x as Record<string, unknown>
      if (typeof o.dev === 'string' && o.dev !== '' && typeof o.seq === 'number' && Number.isInteger(o.seq) && o.seq >= 1) {
        purgePacks.push({ dev: o.dev, seq: o.seq })
      }
    }
  }
  let cursors: PackCtx | null = null
  if (delta.cursors !== null && typeof delta.cursors === 'object' && !Array.isArray(delta.cursors)) {
    const bag: Record<string, number> = {}
    for (const [dev, seq] of Object.entries(delta.cursors as Record<string, unknown>)) {
      if (typeof seq === 'number' && Number.isInteger(seq) && seq >= 0) bag[dev] = seq
    }
    cursors = bag
  }
  try {
    deps.db.exec('begin')
    for (const p of packs) {
      if (typeof p?.dev !== 'string' || typeof p?.seq !== 'number') continue
      if (p.cur === null || typeof p.cur !== 'object') continue
      writePackCtx(deps.db, p.dev, p.seq, p.cur)
    }
    const vs = cellVersionStore(deps.db)
    for (const v of versions) {
      if (typeof v?.key !== 'string' || v.v === null || typeof v.v !== 'object') continue
      vs.set(v.key, v.v)
    }
    for (const h of valueHashes) {
      if (typeof h?.key !== 'string' || typeof h?.hash !== 'string') continue
      const known = vs.get(h.key)
      // 哈希随版本一起写：有版本就带 hash 更新，没版本就先用一个零版本占位
      // （push 总会同时给 versions，所以这里主要防乱序）
      vs.set(h.key, known ?? { hlc: { wall: 0, counter: 0, dev: '' }, seq: 0 }, h.hash)
    }
    vs.flush()
    if (ownSeq !== null) writeOwnSeq(deps.db, ownSeq)
    if (hlc !== null) writeClock(deps.db, hlc)
    if (fullAfter !== undefined) advanceFull(deps.db, fullAfter)
    if (finish) finishFull(deps.db)
    if (dirtyAck !== undefined) ackDirty(deps.db, dirtyAck)
    if (logBytes !== undefined) writeLogBytes(deps.db, logBytes)
    if (cursors !== null) writeStartCursors(deps.db, cursors)
    // purge 墓碑：收到的记为已发过（不再转发）；发出去的本轮置 pushed=1；坐标进保留集
    if (purged.length > 0) markPurged(deps.db, purged, Date.now(), 1)
    if (purgeAck.length > 0) markPurgedPushed(deps.db, purgeAck)
    if (purgePacks.length > 0) markPurgePacks(deps.db, purgePacks)
    let pruned = 0
    if (snapshotDone) {
      clearSnapshotDirty(deps.db)
      /**
       * **剪枝包游标**：快照成功后格版本已是最新，没有活格版本再引用 `(dev, seq)`
       * 的包不再被合并询问，它的 `cur` 行可以走（水位先搬进 `sync_cursors`）。
       */
      pruned = prunePackCtx(deps.db)
    }
    deps.db.exec('commit')
    return { ok: true, pruned }
  } catch (err) {
    try {
      deps.db.exec('rollback')
    } catch {
      // 回滚失败不是这里的错（事务可能已断）
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/* ------------------------------------------------------------ 供装配层 */

/** 供断言用：`packCtxLookup` 与 `readClock`／`writeClock` 仍是簿记的真实现（这里只是转发） */
export { packCtxLookup, readClock, writeClock }
