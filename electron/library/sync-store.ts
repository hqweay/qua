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
 * ⇒ 它们不进 `DB_CONTENT_TABLES`：换库／重 seed 时跟着清，不需要迁移。
 */
import type { PackCtx } from '../../src/core/sync/merge.ts'
import type { HlcState } from '../../src/core/sync/hlc.ts'
import type { Db } from './sqlite.ts'
import { DB_TABLES } from '../../src/core/identity/library.ts'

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
 * **造一个 `ctxOf` 查询器**（`merge.ts` 要的形状）。
 *
 * 一次开库读全表，之后纯内存查：合并一次要问很多次「这个 carrier 的 ctx 是什么」，
 * 每问一次走 SQL 会让合并变成 O(格数 × SQL)。
 *
 * 全表有多大：一行一个包，几十字节。一年重度编辑按每天 100 个包算 ≈ 3.6 万行 ≈ 几 MB。
 * 真到了要剪枝的规模，判据是「它引用的格值都已被快照覆盖」（见协议档 §8.2）。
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
        table.set(`${r.device_id}:${r.seq}`, parsed as PackCtx)
      }
    } catch {
      // 坏行当「没看到」：保守方向（多报冲突，不静默丢）
    }
  }
  return (dev, seq) => table.get(`${dev}:${seq}`)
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
 * **本设备已应用到哪个水位**：每设备取 `max(seq)`。
 *
 * 这是「我收到了哪些包」的汇总，用来算下一个包的 `cur`（见 `pack.ts` 的 `advanceCtx`）。
 * 它与 `sync_pack_ctx` 的区别：后者记「每个包看到了什么」，这里只记「我看到哪个包了」。
 */
export function readCursors(db: Db): PackCtx {
  const rows = db
    .prepare(`select device_id, max(seq) as seq from ${DB_TABLES.syncPackCtx} group by device_id`)
    .all() as { device_id: string; seq: number }[]
  const out: Record<string, number> = {}
  for (const r of rows) out[r.device_id] = r.seq
  return out
}
