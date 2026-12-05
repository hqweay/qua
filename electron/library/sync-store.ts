/**
 * **同步簿记的读写**：游标向量与 HLC 水位（主进程，`node:sqlite`）。
 *
 * ## 两张表，两个用途
 *
 * | 表 | 一行是什么 | 谁读 |
 * |---|---|---|
 * | `sync_pack_ctx` | 一个**收到的包**的游标向量 | 合并（判「谁被谁看到」） |
 * | `sync_clock` | 本设备的 HLC 水位（单行） | 写入（生成下一个版本） |
 *
 * ## 为什么两张都可丢
 *
 * 它们都是**推导物**：游标向量来自包，HLC 水位来自本机事件。
 * 丢掉 `sync_pack_ctx` 的后果是「顺序编辑被误报成冲突」（保守方向，不丢数据）；
 * 丢掉 `sync_clock` 的后果是重启后版本可能回到旧值——所以它**必须**落库，
 * 但那仍然是「同步层自己的状态」，不是内容。
 *
 * 包游标按 carrier **惰性取**（`packCtxOf`），并在快照成功后**剪枝**（`prunePackCtx`）：
 * 没有活格版本再引用 `(dev, seq)` 的行是死重。判据是「还有人引用它」，不是时间、
 * 也不是快照覆盖——被覆盖但某格仍以它为 carrier 的包，合并时还要问它。
 *
 * ⇒ 它们不进 `DB_CONTENT_TABLES`：换库／重 seed 时跟着清，不需要迁移。
 */
import type { PackCtx } from '../../src/core/sync/merge.ts'
import type { HlcState } from '../../src/core/sync/hlc.ts'
import type { CellVersion } from '../../src/core/sync/cells.ts'
import type { Db } from './sqlite.ts'
import { DB_TABLES } from '../../src/core/identity/library.ts'
import { resetDirty } from './dirty.ts'
import { packId } from '../../src/core/sync/pack.ts'

/**
 * **记下一个收到的包**：它的 `(dev, seq)` → 它的游标向量。
 *
 * 幂等：同一个 `(dev, seq)` 重发时覆盖而不是追加——包不可变，同一个包的 `cur`
 * 必然相同，覆盖与跳过等价；用 upsert 是为了「先收到坏数据、后收到好数据」也能收敛。
 */
export function writePackCtx(db: Db, dev: string, seq: number, ctx: PackCtx): void {
  db.prepare(
    `insert into ${DB_TABLES.syncPackCtx} (device_id, seq, ctx_json) values (?, ?, ?)
     on conflict(device_id, seq) do update set ctx_json = excluded.ctx_json`,
  ).run(dev, seq, JSON.stringify(ctx))
}

/**
 * **造一个 `ctxOf` 查询器**（`merge.ts` 要的形状）：整表读进内存。
 *
 * 只服务测试与少量旧调用点——生产合并走 `packCtxOf`（按 carrier 点查），
 * 因为整表读的成本随收到的包数增长。剪枝判据见 `prunePackCtx`：
 * 「没有活格版本再引用 `(dev, seq)`」，不是时间、也不是快照覆盖。
 */
export function packCtxLookup(db: Db): (dev: string, seq: number) => PackCtx | undefined {
  const rows = db.prepare(`select device_id, seq, ctx_json from ${DB_TABLES.syncPackCtx}`).all() as {
    device_id: string
    seq: number
    ctx_json: string
  }[]
  const table = new Map<string, PackCtx>()
  for (const r of rows) {
    try {
      const parsed = JSON.parse(r.ctx_json) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        table.set(packId({ dev: r.device_id, seq: r.seq }), parsed as PackCtx)
      }
    } catch {
      // 坏行当「没看到」：保守方向（多报冲突，不静默丢）
    }
  }
  return (dev, seq) => table.get(packId({ dev, seq }))
}

/**
 * **一批 carrier 的包游标**（合并前按包取；`(device_id, seq)` 主键点查）。
 *
 * 与 `packCtxLookup` 的区别：后者整表读（只服务测试与旧调用点），这里只读这一包
 * 候选格版本所属的那些包——不随「收到过多少个包」增长。
 */
export function packCtxOf(db: Db, pairs: readonly { dev: string; seq: number }[]): { dev: string; seq: number; ctx: PackCtx }[] {
  const stmt = db.prepare(`select ctx_json from ${DB_TABLES.syncPackCtx} where device_id = ? and seq = ?`)
  const out: { dev: string; seq: number; ctx: PackCtx }[] = []
  const seen = new Set<string>()
  for (const p of pairs) {
    const key = packId(p)
    if (p.dev === '' || seen.has(key)) continue
    seen.add(key)
    const row = stmt.get(p.dev, p.seq) as { ctx_json: string } | undefined
    if (!row) continue
    try {
      const parsed = JSON.parse(row.ctx_json) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push({ dev: p.dev, seq: p.seq, ctx: parsed as PackCtx })
      }
    } catch {
      // 坏行当「没看到」（保守方向）
    }
  }
  return out
}

/**
 * **剪枝包游标**：没有**活格版本**再引用 `(dev, seq)` 的包，它的 `cur` 不再被合并询问。
 *
 * 判据只有一条（不按快照覆盖、不按时间）：合并的 `ctxOf` 只对候选格的 carrier 问
 * 「这个包看到了什么」；一格都不再来自某个包 ⇒ 那行是死重。
 *
 * ⚠️ **先搬游标再删**：`readCursors` 从 `sync_pack_ctx ∪ sync_cursors` 取每设备最大值；
 * 直接删会让水位回退（重拉旧包、新包的 `cur` 还会变弱）。所以先把每设备最高 seq
 * upsert 进 `sync_cursors`，再删。
 *
 * 调用点：一轮写回里带 `snapshotDone` 时（快照之后格版本已是最新，剪枝最有意义）。
 * 成本 = 每个包一行 × 索引点查（`idx_sync_cell_version_carrier`），与包数同阶。
 */
export function prunePackCtx(db: Db): number {
  const rows = db.prepare(`select device_id, seq from ${DB_TABLES.syncPackCtx}`).all() as {
    device_id: string
    seq: number
  }[]
  // 每设备的水位先落进 sync_cursors（与包 ctx 分开的那张表）
  const max = new Map<string, number>()
  for (const r of rows) if ((max.get(r.device_id) ?? 0) < r.seq) max.set(r.device_id, r.seq)
  writeStartCursors(db, Object.fromEntries(max))
  const info = db
    .prepare(
      `delete from ${DB_TABLES.syncPackCtx}
       where not exists (
         select 1 from ${DB_TABLES.syncCellVersion}
         where ${DB_TABLES.syncCellVersion}.dev = ${DB_TABLES.syncPackCtx}.device_id
           and ${DB_TABLES.syncCellVersion}.seq = ${DB_TABLES.syncPackCtx}.seq
       )`,
    )
    .run()
  return Number(info.changes) || 0
}

/* ------------------------------------------------------------ purge 墓碑 */

/**
 * **记下墓碑**（与内容行同一个事务；调用方已在事务里）。
 *
 * 只由**明确的 purge 意图**调用（`purgeTrash` 的批与远端包的 `purged`），
 * 不从所有 `exist{purged}` op 反推：撤销一次插入也产同一种 op，但那个 id 可重做。
 *
 * 同一笔清掉这些块的 `sync_cell_version` 行（按块前缀）：行已经没了，哈希差集
 * 不再需要它们；留着还会被全量收尾的孤儿哈希反复补发删除格。
 *
 * `pushed=0` ＝ 本设备还没把它发出去；远端学到时传 `pushed=1`（不再转发）。
 * 墓碑单调：重复写取最早的 `at`、`pushed` 取或（一旦发过就保持发过）。
 */
export function markPurged(db: Db, ids: readonly string[], at: number, pushed = 0): void {
  if (ids.length === 0) return
  const ins = db.prepare(
    `insert into ${DB_TABLES.syncPurged} (block_id, at, pushed) values (?, ?, ?)
     on conflict(block_id) do update set at = min(${DB_TABLES.syncPurged}.at, excluded.at),
       pushed = max(${DB_TABLES.syncPurged}.pushed, excluded.pushed)`,
  )
  const del = db.prepare(
    `delete from ${DB_TABLES.syncCellVersion} where cell_key >= ? and cell_key < ?`,
  )
  for (const id of new Set(ids)) {
    if (id === '') continue
    ins.run(id, at, pushed ? 1 : 0)
    del.run(`b:${id}#`, `b:${id}$`)
  }
}

/** 本设备还没发出去的墓碑（push 随包带走）；按 id 排序保证输出确定 */
export function pendingPurged(db: Db): string[] {
  const rows = db
    .prepare(`select block_id from ${DB_TABLES.syncPurged} where pushed = 0 order by block_id`)
    .all() as { block_id: string }[]
  return rows.map((r) => r.block_id)
}

/** 全量墓碑（快照清单与入站过滤用）；按 id 排序 */
export function purgedIds(db: Db): string[] {
  const rows = db.prepare(`select block_id from ${DB_TABLES.syncPurged} order by block_id`).all() as {
    block_id: string
  }[]
  return rows.map((r) => r.block_id)
}

/** 把一批墓碑标记为「已发出去」（PUT 成功后的同一笔写回） */
export function markPurgedPushed(db: Db, ids: readonly string[]): void {
  if (ids.length === 0) return
  const stmt = db.prepare(`update ${DB_TABLES.syncPurged} set pushed = 1 where block_id = ?`)
  for (const id of ids) if (id !== '') stmt.run(id)
}

/** 记下含墓碑的包坐标（本设备写出的 / 远端收到的）；截断永不删它们 */
export function markPurgePacks(db: Db, coords: readonly { dev: string; seq: number }[]): void {
  if (coords.length === 0) return
  const stmt = db.prepare(
    `insert into ${DB_TABLES.syncPurgePack} (device_id, seq) values (?, ?)
     on conflict(device_id, seq) do nothing`,
  )
  for (const c of coords) if (c.dev !== '' && Number.isInteger(c.seq) && c.seq >= 1) stmt.run(c.dev, c.seq)
}

/** 已知含墓碑的包坐标（截断的保留集；快照清单也带这一列） */
export function purgedPacks(db: Db): { dev: string; seq: number }[] {
  const rows = db.prepare(`select device_id, seq from ${DB_TABLES.syncPurgePack} order by device_id, seq`).all() as {
    device_id: string
    seq: number
  }[]
  return rows.map((r) => ({ dev: r.device_id, seq: r.seq }))
}

/** 读本设备的 HLC 水位；从没写过 ⇒ 零 */
export function readClock(db: Db): HlcState {
  const row = db.prepare(`select wall, counter from ${DB_TABLES.syncClock} where id = 1`).get() as
    | { wall: number; counter: number }
    | undefined
  if (!row) return { wall: 0, counter: 0 }
  return { wall: Number(row.wall) || 0, counter: Number(row.counter) || 0 }
}

/** 写本设备的 HLC 水位（单行 upsert） */
export function writeClock(db: Db, state: HlcState): void {
  db.prepare(
    `insert into ${DB_TABLES.syncClock} (id, wall, counter) values (1, ?, ?)
     on conflict(id) do update set wall = excluded.wall, counter = excluded.counter`,
  ).run(state.wall, state.counter)
}

/**
 * **读本设备已写出的最大包序号**；从没写过 ⇒ 0。
 *
 * 引擎每轮新建，必须从这里接上：从 1 起重发会与别人的对象同名覆盖。
 */
export function readOwnSeq(db: Db): number {
  const row = db.prepare(`select own_seq from ${DB_TABLES.syncClock} where id = 1`).get() as
    | { own_seq: number }
    | undefined
  return Number(row?.own_seq) || 0
}

/** 写本设备的包序号水位（单行 upsert，保留 HLC 两列不动） */
export function writeOwnSeq(db: Db, seq: number): void {
  db.prepare(
    `insert into ${DB_TABLES.syncClock} (id, wall, counter, own_seq) values (1, 0, 0, ?)
     on conflict(id) do update set own_seq = excluded.own_seq`,
  ).run(seq)
}

/**
 * **本地有没有同步簿记**（值哈希／游标／序号任一非空）。
 *
 * 用途：远端 meta 存在但本机从没记过它的世代时，判断这份簿记是「新库的空账」
 * 还是「对某个更早远端的缓存」。后者必须作废——否则 push 会把旧 hash 当成
 * 「这些值还在远端」而静默不推。
 */
export function hasBookkeeping(db: Db): boolean {
  const row = db
    .prepare(
      `select
         (select count(*) from ${DB_TABLES.syncCellVersion}) +
         (select count(*) from ${DB_TABLES.syncPackCtx}) +
         (select count(*) from ${DB_TABLES.syncCursors}) +
         (select count(*) from ${DB_TABLES.syncPurged}) +
         coalesce((select own_seq from ${DB_TABLES.syncClock} where id = 1), 0) as n`,
    )
    .get() as { n: number } | undefined
  return (Number(row?.n) || 0) > 0
}

/**
 * **整份作废本地同步簿记**（远端 meta 换世代时调）。
 *
 * 三张表都是远端状态的推导缓存：世代一换，hash/游标/时钟全陈旧，
 * 留着会让 push 把「上次记过」误当成「远端还在」而静默不推。
 *
 * 读面也要跟着回到「全量」：旧脏行指向的块与旧格哈希不再描述任何远端状态，
 * 清掉并置 `dirty_all`，下一次同步才会按当前内容重推一遍。
 */
export function clearBookkeeping(db: Db): void {
  resetDirty(db)
  db.exec(`delete from ${DB_TABLES.syncPackCtx}`)
  db.exec(`delete from ${DB_TABLES.syncClock}`)
  db.exec(`delete from ${DB_TABLES.syncCursors}`)
  // 墓碑由 `resetDirty` 一起清（同一份「换世代就换内容」的口径）
}

/**
 * **写入起始游标**（bootstrap 应用 manifest 后调；与包的 ctx 分开）。
 *
 * 为什么要单独一张表：`sync_pack_ctx` 的一行代表「收到过这个包」，
 * 而 manifest 的 `cur` 不是任何一个包——往那里塞合成行会让合并把一个不存在的包
 * 当成因果证据。`readCursors` 取两边的每设备最大值。
 */
export function writeStartCursors(db: Db, cur: PackCtx): void {
  const stmt = db.prepare(
    `insert into ${DB_TABLES.syncCursors} (device_id, seq) values (?, ?)
     on conflict(device_id) do update set seq = max(seq, excluded.seq)`,
  )
  for (const [dev, seq] of Object.entries(cur)) {
    if (typeof seq === 'number' && Number.isInteger(seq) && seq >= 0) stmt.run(dev, seq)
  }
}

/**
 * **本设备已应用到哪个水位**：每设备取 `max(seq)`（包 ctx ∪ 起始游标）。
 *
 * 这是「我收到了哪些包」的汇总，用来算下一个包的 `cur`（见 `pack.ts` 的 `advanceCtx`）。
 * 它与 `sync_pack_ctx` 的区别：后者记「每个包看到了什么」，这里只记「我看到哪个包了」。
 */
export function readCursors(db: Db): PackCtx {
  const rows = db
    .prepare(
      `select device_id, max(seq) as seq from (
         select device_id, seq from ${DB_TABLES.syncPackCtx}
         union all
         select device_id, seq from ${DB_TABLES.syncCursors}
       ) group by device_id`,
    )
    .all() as { device_id: string; seq: number }[]
  const out: Record<string, number> = {}
  for (const r of rows) out[r.device_id] = r.seq
  return out
}

/* ------------------------------------------------------------ 每格版本 */

/**
 * **每格版本的读写器**（一次开库读全表，之后纯内存 + 写回）。
 *
 * 为什么一次读全表：合并一包要问「这些格的本地版本是什么」很多次，每次走 SQL
 * 会让合并变成 O(格数 × SQL)。表的大小是「本库有多少个格」——1M 块约 6M 格，
 * 那是几十 MB；但**只有被同步碰过的格**才会在这里（首次同步之后逐步补齐），
 * 而且它是可丢的（丢了方向仍正确，只是本地格会被当成更旧）。
 */
export function cellVersionStore(db: Db): {
  get(key: string): CellVersion | undefined
  hashOf(key: string): string | undefined
  set(key: string, v: CellVersion, hash?: string): void
  flush(): void
} {
  const rows = db
    .prepare(`select cell_key, wall, counter, dev, seq, value_hash from ${DB_TABLES.syncCellVersion}`)
    .all() as { cell_key: string; wall: number; counter: number; dev: string; seq: number; value_hash: string | null }[]
  const table = new Map<string, CellVersion>()
  const hashes = new Map<string, string>()
  for (const r of rows) {
    table.set(r.cell_key, { hlc: { wall: r.wall, counter: r.counter, dev: r.dev }, seq: r.seq })
    if (r.value_hash !== null) hashes.set(r.cell_key, r.value_hash)
  }

  const dirty = new Map<string, { v: CellVersion; hash: string | null }>()
  const stmt = db.prepare(
    `insert into ${DB_TABLES.syncCellVersion} (cell_key, wall, counter, dev, seq, value_hash) values (?, ?, ?, ?, ?, ?)
     on conflict(cell_key) do update set wall = excluded.wall, counter = excluded.counter,
       dev = excluded.dev, seq = excluded.seq, value_hash = excluded.value_hash`,
  )
  return {
    get: (key) => table.get(key),
    hashOf: (key) => hashes.get(key),
    set: (key, v, hash) => {
      table.set(key, v)
      // 不带 hash 的版本更新（pull 路径）要保留上次记录的哈希，
      // 否则同步一轮后哈希被清空，push 又会全量重发。
      const nextHash = hash === undefined ? (hashes.get(key) ?? null) : hash
      if (nextHash !== null) hashes.set(key, nextHash)
      dirty.set(key, { v, hash: nextHash })
    },
    /** 一次性写回（调用方在一轮同步结束时调一次，不是每格一次） */
    flush: () => {
      for (const [key, { v, hash }] of dirty) stmt.run(key, v.hlc.wall, v.hlc.counter, v.hlc.dev, v.seq, hash)
      dirty.clear()
    },
  }
}
