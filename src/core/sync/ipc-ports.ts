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
 * | `SyncBookkeeping` | **整份快照 / 整份增量** | 一轮同步两次 |
 *
 * 最后一行是关键：合并时每格都要问「本地版本是什么」，若按需跨进程就是 O(格数)。
 * 所以簿记 `load()` 一次读全、`flush()` 一次写回——与存储层「一次编辑只写动过的行」
 * 同一条纪律：**边界成本必须与库体量脱钩。**
 *
 * ## 为什么加解密不批量攒
 *
 * 包本身就是批量的（一次 flush 的所有格在一个包里），再攒一层只会让
 * 「一个包失败」变成「一批包都失败」，而失败时我们要能说清是哪一个。
 */
import type { CellVersion } from './cells.ts'
import type { PackCtx } from './merge.ts'
import type {
  BookkeepingDelta,
  BookkeepingSnapshot,
  LocalLibrary,
  RemoteStore,
  Sealer,
  SyncBookkeeping,
} from '../../core/sync/engine.ts'

/** 渲染层需要的桥面（与 preload 暴露的 `qua.*` 一一对应） */
export interface SyncBridge {
  syncSeal(kind: string, epoch: number, dev: string | null, seq: number | null, plain: ArrayBuffer): Promise<unknown>
  syncOpen(kind: string, epoch: number, dev: string | null, seq: number | null, bytes: ArrayBuffer): Promise<unknown>
  syncStorePut(name: string, bytes: ArrayBuffer): Promise<unknown>
  syncStoreGet(name: string): Promise<unknown>
  syncStoreList(prefix: string): Promise<unknown>
  syncStoreDelete(name: string): Promise<unknown>
  syncBookLoad(): Promise<unknown>
  syncBookFlush(delta: unknown): Promise<unknown>
  /** 快照增量状态（脏 root ＋ 必须全量）；旧宿主没有 ⇒ 引擎按全量处理 */
  syncSnapshotState?(): Promise<unknown>
  /** 同步读面（可选：web 宿主没有；缺了 ⇒ 走整库读面的退化由调用方决定） */
  syncChangesTake?(): Promise<unknown>
  syncBeginFull?(): Promise<unknown>
  syncHashes?(ids: string[]): Promise<unknown>
  syncVersions?(keys: string[]): Promise<unknown>
  syncOrphanHashes?(): Promise<unknown>
}

/** 桥的回复折成结果；形状不对 ⇒ 当成失败（不猜） */
function okOf(r: unknown): boolean {
  return r !== null && typeof r === 'object' && (r as { ok?: unknown }).ok === true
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
      if (!okOf(r)) throw new Error(`sync: put ${name} failed`)
    },
    async get(name) {
      const r = await bridge.syncStoreGet(name)
      // 「没有」与「读失败」分开：404 是 undefined，其他失败抛
      if (r !== null && typeof r === 'object' && (r as { missing?: unknown }).missing === true) return undefined
      const b = bytesOf(r)
      // `ok` 但没字节 ⇒ 空对象（不该发生）：当失败，不把 `null` 混进 `undefined` 那一档
      if (!b) {
        if (!okOf(r)) throw new Error(`sync: get ${name} failed`)
        return undefined
      }
      return b
    },
    async list(prefix) {
      const r = await bridge.syncStoreList(prefix)
      if (!okOf(r)) throw new Error('sync: list failed')
      const names = (r as { names?: unknown }).names
      return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : []
    },
    async delete(name) {
      const r = await bridge.syncStoreDelete(name)
      if (!okOf(r)) throw new Error(`sync: delete ${name} failed`)
    },
  }
}

/**
 * **簿记**：`load()` 读「小半份」，`flush()` 一次写回。
 *
 * 格版本与值哈希不再随 `load` 整表进内存：push 按块取哈希（删除判据），
 * pull 按包取版本（合并判据）。读表的大小回到「本轮碰到的格」，与库体量脱钩。
 */
export function createIpcBookkeeping(bridge: SyncBridge): SyncBookkeeping {
  return {
    async load(): Promise<BookkeepingSnapshot> {
      const r = await bridge.syncBookLoad()
      if (!okOf(r)) throw new Error('sync: bookkeeping load failed')
      const ctxs = (r as { ctxs?: unknown }).ctxs
      const cursors = (r as { cursors?: unknown }).cursors
      const ownSeqRaw = (r as { ownSeq?: unknown }).ownSeq
      const hlcRaw = (r as { hlc?: unknown }).hlc
      const logBytesRaw = (r as { logBytes?: unknown }).logBytes
      // 折成内存表：合并期间不再跨进程（「载批」那条纪律的落点）
      const ctxMap = new Map<string, PackCtx>()
      if (ctxs !== null && typeof ctxs === 'object') {
        for (const [k, v] of Object.entries(ctxs as Record<string, unknown>)) {
          if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            const bag: Record<string, number> = {}
            for (const [d, n] of Object.entries(v as Record<string, unknown>)) {
              if (typeof n === 'number') bag[d] = n
            }
            ctxMap.set(k, bag)
          }
        }
      }
      const ownSeq = typeof ownSeqRaw === 'number' && Number.isInteger(ownSeqRaw) ? ownSeqRaw : 0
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
        ctxOf: (dev, seq) => ctxMap.get(`${dev}:${seq}`),
        cursors: () => cursorBag,
        ownSeq: () => ownSeq,
        hlc: () => hlc,
        logBytes: () => logBytes,
      }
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
