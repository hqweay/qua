/**
 * **跨进程的同步端口**（渲染层）：把 IPC 桥折成引擎认识的四个端口。
 *
 * ## 一句话
 *
 * 引擎留在渲染层（模型在那边），能力留在主进程（密钥、凭据、SQLite 在那边）。
 * 本文件是那条边界：**引擎不知道自己在跨进程**，它只看到 `Sealer`／`RemoteStore`／
 * `SyncBookkeeping` 三个接口。
 *
 * ## 边界成本口径：载批，不载件
 *
 * | 端口 | 一次调用搬什么 | 频率 |
 * |---|---|---|
 * | `Sealer` | 一整个包 | 一次 push／一个远端包一次 |
 * | `RemoteStore` | 一整个对象 | 每个对象一次 |
 * | `SyncBookkeeping` | **一小半 / 本轮碰到的格与包** | 一轮同步两次 ＋ 每包一次 |
 *
 * 最后一行是关键：合并时每格都要问「本地版本是什么」，若逐格跨进程就是 O(格数)。
 * 所以按**包**批量取（`versionsOf`／`ctxsOf`）、按**块**取哈希（`hashesOfBlocks`），
 * 一轮一次写回——与存储层「一次编辑只写动过的行」同一条纪律：
 * **边界成本必须与库体量脱钩。**
 *
 * ## 为什么加解密不批量攒
 *
 * 包本身就是批量的（一次 flush 的所有格在一个包里），再攒一层只会让
 * 「一个包失败」变成「一批包都失败」，而失败时我们要能说清是哪一个。
 */
import type { CellVersion } from './cells.ts'
import type { PackCtx } from './merge.ts'
import type {
  BaselineRow,
  BookkeepingDelta,
  BookkeepingSnapshot,
  LocalLibrary,
  RemoteStore,
  Sealer,
  SyncBookkeeping,
} from '../../core/sync/engine.ts'

export type SyncHashRequest = string[] | { ids: string[]; token: string }

/** 渲染层需要的桥面（与 preload 暴露的 `qua.*` 一一对应） */
export interface SyncBridge {
  syncSeal(kind: string, epoch: number, dev: string | null, seq: number | null, plain: ArrayBuffer): Promise<unknown>
  syncOpen(kind: string, epoch: number, dev: string | null, seq: number | null, bytes: ArrayBuffer): Promise<unknown>
  syncStorePut(name: string, bytes: ArrayBuffer): Promise<unknown>
  syncStoreGet(name: string): Promise<unknown>
  /** `startAfter` 只对第一页生效（渲染层只传游标，翻页归主进程/服务端） */
  syncStoreList(prefix: string, startAfter?: string): Promise<unknown>
  /** 只列直接子段（`delimiter='/'`）；旧宿主没有 ⇒ 端口层退化成「列前缀再切名」 */
  syncStoreListPrefixes?(prefix: string): Promise<unknown>
  /** 列名字与写入时刻（分片 GC 的对象年龄）；旧宿主没有 ⇒ 引擎不删分片 */
  syncStoreListWithTime?(prefix: string): Promise<unknown>
  syncStoreDelete(name: string): Promise<unknown>
  /** 批量删（1000/请求）；旧宿主没有 ⇒ 端口层退化成逐个删 */
  syncStoreDeleteMany?(names: string[]): Promise<unknown>
  syncBookLoad(): Promise<unknown>
  /** 一批 carrier 的包游标（合并前按包取）；旧宿主没有 ⇒ 空表（保守：多报冲突） */
  syncBookCtxs?(pairs: { dev: string; seq: number }[]): Promise<unknown>
  syncBookFlush(delta: unknown): Promise<unknown>
  /** 快照增量状态（脏 root ＋ 必须全量）；旧宿主没有 ⇒ 引擎按全量处理 */
  syncSnapshotState?(): Promise<unknown>
  /** 同步读面（可选：web 宿主没有；缺了 ⇒ 走整库读面的退化由调用方决定） */
  syncChangesTake?(): Promise<unknown>
  syncBeginFull?(): Promise<unknown>
  syncHashes?(ids: SyncHashRequest): Promise<unknown>
  syncVersions?(keys: string[]): Promise<unknown>
  syncStateHashes?(): Promise<unknown>
  syncOrphanHashes?(): Promise<unknown>
}

/** 桥的回复折成结果；形状不对 ⇒ 当成失败（不猜） */
function okOf(r: unknown): boolean {
  return r !== null && typeof r === 'object' && (r as { ok?: unknown }).ok === true
}

/** 存储动作失败：把主进程给的原因码（`network`、`auth`…）带出去，界面才说得清是哪一种 */
function storeError(r: unknown, what: string): Error {
  const code = r !== null && typeof r === 'object' ? (r as { error?: unknown }).error : undefined
  return new Error(typeof code === 'string' && code !== '' ? code : `sync: ${what} failed`)
}

function bytesOf(r: unknown): Uint8Array | null {
  if (!okOf(r)) return null
  const b = (r as { bytes?: unknown }).bytes
  if (b instanceof ArrayBuffer) return new Uint8Array(b)
  if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
  return null
}

/**
 * **封印**：每次加解密一次 IPC。
 *
 * `kind` 决定 AAD 的形状（内容对象不绑位置、唯一对象绑）——那套判据住在主进程，
 * 这里只传「是哪一种」。
 */
export function createIpcSealer(bridge: SyncBridge): Sealer {
  const seal = async (
    kind: 'blob' | 'pack' | 'snapshot',
    epoch: number,
    dev: string | null,
    seq: number | null,
    plain: Uint8Array,
  ): Promise<{ name: string; bytes: Uint8Array } | null> => {
    const r = await bridge.syncSeal(kind, epoch, dev, seq, toArrayBuffer(plain))
    if (!okOf(r)) return null
    const name = (r as { name?: unknown }).name
    const bytes = bytesOf(r)
    if (typeof name !== 'string' || !bytes) return null
    return { name, bytes }
  }

  return {
    async sealContent(kind, epoch, plain) {
      const r = await seal(kind, epoch, null, null, plain)
      // 内容对象必须有名字（HMAC 名）；拿不到就是失败，不能返回一个空名去 PUT
      if (!r) throw new Error('sync: sealContent failed')
      return r
    },
    async openContent(kind, epoch, bytes) {
      const r = await bridge.syncOpen(kind, epoch, null, null, toArrayBuffer(bytes))
      return bytesOf(r)
    },
    async sealUnique(kind, epoch, dev, seq, plain) {
      const r = await seal(kind, epoch, dev, seq, plain)
      if (!r) throw new Error('sync: sealUnique failed')
      return r
    },
    async openUnique(kind, epoch, bytes, dev, seq) {
      const r = await bridge.syncOpen(kind, epoch, dev, seq, toArrayBuffer(bytes))
      return bytesOf(r)
    },
  }
}

/** **哑存储**：四个动作各一次 IPC。 */
export function createIpcStore(bridge: SyncBridge): RemoteStore {
  return {
    async put(name, bytes) {
      const r = await bridge.syncStorePut(name, toArrayBuffer(bytes))
      if (!okOf(r)) throw storeError(r, `put ${name}`)
    },
    async get(name) {
      const r = await bridge.syncStoreGet(name)
      // 「没有」与「读失败」分开：404 是 undefined，其他失败抛
      if (r !== null && typeof r === 'object' && (r as { missing?: unknown }).missing === true) return undefined
      const b = bytesOf(r)
      // `ok` 但没字节 ⇒ 空对象（不该发生）：当失败，不把 `null` 混进 `undefined` 那一档
      if (!b) {
        if (!okOf(r)) throw storeError(r, `get ${name}`)
        return undefined
      }
      return b
    },
    async list(prefix, opts) {
      const r = await bridge.syncStoreList(prefix, opts?.startAfter)
      if (!okOf(r)) throw storeError(r, 'list')
      const reply = r as Record<string, unknown> // okOf 已验过是对象；字段逐个校验
      const names = reply.names
      return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : []
    },
    async listPrefixes(prefix) {
      if (bridge.syncStoreListPrefixes) {
        const r = await bridge.syncStoreListPrefixes(prefix)
        if (!okOf(r)) throw storeError(r, 'list prefixes')
        const reply = r as Record<string, unknown> // okOf 已验过是对象；字段逐个校验
        const prefixes = reply.prefixes
        return Array.isArray(prefixes) ? prefixes.filter((n): n is string => typeof n === 'string') : []
      }
      // 旧宿主：没有 delimiter ⇒ 列名字再切第一段（多列一份，但语义相同）
      const names = await this.list(prefix)
      const out = new Set<string>()
      for (const name of names) {
        const rest = name.slice(prefix.length)
        const i = rest.indexOf('/')
        if (i > 0) out.add(`${prefix}${rest.slice(0, i + 1)}`)
      }
      return [...out].sort()
    },
    async listWithTime(prefix) {
      // 宿主没有这个面（旧桥）⇒ 空候选集：引擎看到「没有可删的」就不删（保守方向）
      if (bridge.syncStoreListWithTime === undefined) return []
      const r = await bridge.syncStoreListWithTime(prefix)
      if (!okOf(r)) throw storeError(r, 'list with time')
      const items = (r as Record<string, unknown>).items
      if (!Array.isArray(items)) return []
      const out: { name: string; at: number }[] = []
      for (const raw of items) {
        if (raw === null || typeof raw !== 'object') continue
        const o = raw as Record<string, unknown>
        if (typeof o.name !== 'string' || typeof o.at !== 'number') continue
        out.push({ name: o.name, at: o.at })
      }
      return out
    },
    async delete(name) {
      const r = await bridge.syncStoreDelete(name)
      if (!okOf(r)) throw storeError(r, `delete ${name}`)
    },
    async deleteMany(names) {
      if (names.length === 0) return
      if (bridge.syncStoreDeleteMany) {
        const r = await bridge.syncStoreDeleteMany([...names])
        if (!okOf(r)) throw storeError(r, 'delete many')
        return
      }
      // 旧宿主：逐个删（协议相同，只是多几次往返）
      for (const name of names) {
        const r = await bridge.syncStoreDelete(name)
        if (!okOf(r)) throw storeError(r, `delete ${name}`)
      }
    },
  }
}

/**
 * **簿记**：`load()` 读「小半份」，`flush()` 一次写回。
 *
 * 三张按需读面都不随库/历史线性增长：
 *   · 格版本 —— pull 按包取（`versionsOf`，合并判据）；
 *   · 值哈希 —— push 按块取（`hashesOfBlocks`，删除判据）；
 *   · 包游标 —— 合并按 carrier 取（`ctxsOf`，因果判据）。
 */
export function createIpcBookkeeping(bridge: SyncBridge): SyncBookkeeping {
  return {
    async load(): Promise<BookkeepingSnapshot> {
      const r = await bridge.syncBookLoad()
      if (!okOf(r)) throw new Error('sync: bookkeeping load failed')
      const reply = r as Record<string, unknown> // okOf 已验过是对象；字段逐个校验
      const cursors = reply.cursors
      const ownSeqRaw = reply.ownSeq
      const hlcRaw = reply.hlc
      const logBytesRaw = reply.logBytes
      const ownSeq = typeof ownSeqRaw === 'number' && Number.isInteger(ownSeqRaw) ? ownSeqRaw : 0
      const purgedRaw = reply.purged
      const purgedSet = new Set<string>(
        Array.isArray(purgedRaw) ? purgedRaw.filter((x): x is string => typeof x === 'string' && x !== '') : [],
      )
      const pendingRaw = reply.pendingPurged
      const pendingPurged = Array.isArray(pendingRaw)
        ? pendingRaw.filter((x): x is string => typeof x === 'string' && x !== '')
        : []
      const purgePacksRaw = reply.purgePacks
      const purgePacks = Array.isArray(purgePacksRaw)
        ? purgePacksRaw
            .filter((x): x is { dev: string; seq: number } => {
              if (x === null || typeof x !== 'object') return false
              const o = x as { dev?: unknown; seq?: unknown }
              return typeof o.dev === 'string' && o.dev !== '' && typeof o.seq === 'number'
            })
            .map((x) => ({ dev: x.dev, seq: x.seq }))
        : []
      const hlc = hlcRaw !== null && typeof hlcRaw === 'object'
        && typeof (hlcRaw as { wall?: unknown }).wall === 'number'
        && typeof (hlcRaw as { counter?: unknown }).counter === 'number'
        ? { wall: (hlcRaw as { wall: number }).wall, counter: (hlcRaw as { counter: number }).counter }
        : { wall: 0, counter: 0 }
      const cursorBag: Record<string, number> = {}
      if (cursors !== null && typeof cursors === 'object') {
        for (const [d, n] of Object.entries(cursors as Record<string, unknown>)) {
          if (typeof n === 'number') cursorBag[d] = n
        }
      }
      const logBytes =
        typeof logBytesRaw === 'number' && Number.isFinite(logBytesRaw) && logBytesRaw >= 0 ? logBytesRaw : 0
      return {
        cursors: () => cursorBag,
        ownSeq: () => ownSeq,
        hlc: () => hlc,
        logBytes: () => logBytes,
        purged: () => purgedSet,
        pendingPurged: () => pendingPurged,
        purgePacks: () => purgePacks,
      }
    },
    async ctxsOf(pairs): Promise<Map<string, PackCtx>> {
      if (pairs.length === 0) return new Map()
      const out = new Map<string, PackCtx>()
      // 旧宿主没有这个读面：返回空表（合并按「没看到」处理——多报冲突，不丢数据）
      if (!bridge.syncBookCtxs) return out
      const r = await bridge.syncBookCtxs([...pairs])
      if (!okOf(r)) throw new Error('sync: pack ctxs read failed')
      const reply = r as Record<string, unknown> // okOf 已验过是对象；字段逐个校验
      const rows = reply.rows
      if (!Array.isArray(rows)) return out
      for (const row of rows) {
        if (row === null || typeof row !== 'object') continue
        const o = row as Record<string, unknown>
        const ctx = o.ctx
        if (typeof o.dev !== 'string' || typeof o.seq !== 'number') continue
        if (ctx === null || typeof ctx !== 'object' || Array.isArray(ctx)) continue
        const bag: Record<string, number> = {}
        for (const [dev, seq] of Object.entries(ctx as Record<string, unknown>)) {
          if (typeof seq === 'number') bag[dev] = seq
        }
        out.set(`${String(o.dev)}:${String(o.seq)}`, bag)
      }
      return out
    },
    async snapshotState() {
      if (!bridge.syncSnapshotState) return { roots: [], all: true }
      const r = await bridge.syncSnapshotState()
      if (!okOf(r)) throw new Error('sync: snapshot state failed')
      const roots = (r as { roots?: unknown }).roots
      return {
        roots: Array.isArray(roots) ? roots.filter((x): x is string => typeof x === 'string') : [],
        all: (r as { all?: unknown }).all === true,
      }
    },
    async versionsOf(keys): Promise<Map<string, CellVersion>> {
      if (keys.length === 0) return new Map()
      if (!bridge.syncVersions) throw new Error('sync: bridge has no versions read')
      const r = await bridge.syncVersions([...keys])
      if (!okOf(r)) throw new Error('sync: versions read failed')
      const rows = (r as { rows?: unknown }).rows
      const out = new Map<string, CellVersion>()
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row === null || typeof row !== 'object') continue
          const o = row as Record<string, unknown>
          const v = o.v
          if (typeof o.key !== 'string' || v === null || typeof v !== 'object') continue
          const vo = v as Record<string, unknown>
          const h = vo.hlc
          if (h === null || typeof h !== 'object') continue
          const ho = h as Record<string, unknown>
          if (typeof ho.wall !== 'number' || typeof ho.counter !== 'number' || typeof ho.dev !== 'string') continue
          if (typeof vo.seq !== 'number') continue
          out.set(o.key, { hlc: { wall: ho.wall, counter: ho.counter, dev: ho.dev }, seq: vo.seq })
        }
      }
      return out
    },
    async baselineOf(ids, token): Promise<BaselineRow[]> {
      const result = await bridge.syncHashes?.({ ids: [...ids], token })
      const rows = okOf(result) ? (result as { rows?: unknown }).rows : null
      if (!Array.isArray(rows)) throw new Error('sync: snapshot baseline read failed')
      return rows
    },
    async hashesOfBlocks(ids): Promise<Map<string, string>> {
      if (ids.length === 0) return new Map()
      if (!bridge.syncHashes) throw new Error('sync: bridge has no hashes read')
      const r = await bridge.syncHashes([...ids])
      if (!okOf(r)) throw new Error('sync: hashes read failed')
      const rows = (r as { rows?: unknown }).rows
      const out = new Map<string, string>()
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row === null || typeof row !== 'object') continue
          const o = row as Record<string, unknown>
          if (typeof o.key === 'string' && typeof o.hash === 'string') out.set(o.key, o.hash)
        }
      }
      return out
    },
    async stateHashes(): Promise<Map<string, string>> {
      if (!bridge.syncStateHashes) return new Map()
      const r = await bridge.syncStateHashes()
      if (!okOf(r)) throw new Error('sync: state hashes read failed')
      const rows = (r as { rows?: unknown }).rows
      const out = new Map<string, string>()
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row === null || typeof row !== 'object') continue
          const o = row as Record<string, unknown>
          if (typeof o.key === 'string' && typeof o.hash === 'string') out.set(o.key, o.hash)
        }
      }
      return out
    },
    async flush(delta: BookkeepingDelta): Promise<void> {
      const r = await bridge.syncBookFlush(delta)
      if (!okOf(r)) throw new Error('sync: bookkeeping flush failed')
    },
  }
}

/** `Uint8Array` → `ArrayBuffer`（结构化克隆只搬 buffer，搬 view 会丢偏移） */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  // 必须是**独立副本**：subarray 的 buffer 可能比视图大，直接传会把多余字节也送过去
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

/** 供断言用：渲染层的 `LocalLibrary` 不需要跨进程（模型就在这层） */
export type { LocalLibrary }
