/**
 * **同步 IPC 的主进程侧**：把六个动作接到钥匙、存储、SQLite 上。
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
import type { Db } from '../../src/kernel/library/sqlite.ts'
import type { LibraryKeyState } from './keys.ts'
import { deriveSubkeys, initCrypto, open, sealContent, sealUnique } from './envelope.ts'
import { targetFailureReason, type SyncTarget } from './target.ts'
import { packCtxLookup, readClock, writeClock } from '../../src/kernel/library/sync-store.ts'
import {
  beginFullBook,
  bookCtxs,
  bookFlush,
  bookLoad,
  changesTake,
  hashes,
  orphanHashesRead,
  snapshotState,
  stateHashesRead,
  versions,
} from '../../src/kernel/library/sync-book.ts'

/** handler 的依赖（每会话一份） */
export interface SyncIpcDeps {
  /** 这个库的 db（簿记住这里） */
  db: Db
  /** 这个库在用的存储（没选 ⇒ `null`） */
  store: () => SyncTarget | null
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

interface StoreWriteDeps {
  store: () => Pick<SyncTarget, 'put' | 'list'> | null
  pendingPuts: Map<Promise<void>, string>
}

export async function handleStorePut(deps: StoreWriteDeps, name: unknown, bytesRaw: unknown): Promise<unknown> {
  if (typeof name !== 'string' || name === '') return { ok: false, error: 'bad-args' }
  const bytes = asBytes(bytesRaw)
  if (!bytes) return { ok: false, error: 'bad-bytes' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    const put = store.put(name, bytes)
    deps.pendingPuts.set(put, name)
    await put.finally(() => deps.pendingPuts.delete(put))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: targetFailureReason(err) }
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
    return { ok: false, error: targetFailureReason(err) }
  }
}

export async function handleStoreList(deps: StoreWriteDeps, prefix: unknown, startAfterRaw?: unknown): Promise<unknown> {
  if (typeof prefix !== 'string') return { ok: false, error: 'bad-args' }
  if (startAfterRaw !== undefined && startAfterRaw !== null && typeof startAfterRaw !== 'string') {
    return { ok: false, error: 'bad-args' }
  }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    // 重载不会中断主进程的旧 PUT。若提前列举，新窗口会复用旧包的日志序号。
    const pending = [...deps.pendingPuts].flatMap(([put, name]) => name.startsWith(prefix) ? [put] : [])
    if (pending.length > 0) await Promise.allSettled(pending)
    const startAfter = typeof startAfterRaw === 'string' && startAfterRaw !== '' ? startAfterRaw : undefined
    return { ok: true, names: await store.list(prefix, startAfter !== undefined ? { startAfter } : undefined) }
  } catch (err) {
    return { ok: false, error: targetFailureReason(err) }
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
    return { ok: false, error: targetFailureReason(err) }
  }
}

export async function handleStoreListPrefixes(deps: SyncIpcDeps, prefix: unknown): Promise<unknown> {
  if (typeof prefix !== 'string') return { ok: false, error: 'bad-args' }
  const store = deps.store()
  if (!store) return { ok: false, error: 'no-connector' }
  try {
    return { ok: true, prefixes: await store.listPrefixes(prefix) }
  } catch (err) {
    return { ok: false, error: targetFailureReason(err) }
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
    return { ok: false, error: targetFailureReason(err) }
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
    return { ok: false, error: targetFailureReason(err) }
  }
}

/* ------------------------------------------------------------ 簿记 */

export function handleBookLoad(deps: SyncIpcDeps): unknown {
  return bookLoad(deps.db)
}
export function handleBookCtxs(deps: SyncIpcDeps, pairsRaw: unknown): unknown {
  return bookCtxs(deps.db, pairsRaw)
}
export function handleSnapshotState(deps: SyncIpcDeps): unknown {
  return snapshotState(deps.db)
}
export function handleChangesTake(deps: SyncIpcDeps): unknown {
  return changesTake(deps.db)
}
export function handleBeginFull(deps: SyncIpcDeps): unknown {
  return beginFullBook(deps.db)
}
export function handleHashes(deps: SyncIpcDeps, idsRaw: unknown): unknown {
  return hashes(deps.db, idsRaw)
}
export function handleStateHashes(deps: SyncIpcDeps): unknown {
  return stateHashesRead(deps.db)
}
export function handleVersions(deps: SyncIpcDeps, keysRaw: unknown): unknown {
  return versions(deps.db, keysRaw)
}
export function handleOrphanHashes(deps: SyncIpcDeps): unknown {
  return orphanHashesRead(deps.db)
}
export function handleBookFlush(deps: SyncIpcDeps, deltaRaw: unknown): unknown {
  return bookFlush(deps.db, deltaRaw)
}

/* ------------------------------------------------------------ 供装配层 */

/** 供断言用：`packCtxLookup` 与 `readClock`／`writeClock` 仍是簿记的真实现（这里只是转发） */
export { packCtxLookup, readClock, writeClock }
