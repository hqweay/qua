/**
 * **同步的读面：脏块表与按块读簿记**（主进程，`node:sqlite`）。
 *
 * ## 一句话
 *
 * 写路径（`applyRowWrites` 的同一个事务）只记「哪些块变过」；push 读脏块、
 * 用 `sync_cell_version` 的**按块前缀范围**挑出真正变了的格。删除键不靠写路径记录。
 *
 * ## 为什么粒度是块，不是格
 *
 * 一格是「块行 ＋ 属性行 ＋ 地址行 ＋ 露面行 ＋ 落点」的纯函数。要判断「这一格现在
 * 是什么、哪些格消失了」，必须拥有整块的当前状态——所以块是重算的最小单位。
 * 块内再按持久哈希差集过滤，只发变了的格；写路径因此**不需要知道格编码**
 * （那会逼主进程复写 `cellsOfBlock`）。
 *
 * ## 为什么块 id 从行写入里取
 *
 * `applyRowWrites` 是内容写入的唯一入口。四张内容表的键列就指向块：
 * `Block.id`、`BlockProperty.block`、`BlockList.block`、`BlockAlias.block`
 * （⚠️ 地址的 upsert 主键是 `name`，块 id 在 `values.block`）。
 * 派生表 / FTS / meta 不参与。这样任何一条未来新增的写路径只要经过同一个入口，
 * 就不会漏标。
 *
 * ## 水位与并发
 *
 * 同一批写共用一个 `dirty_seq`；take 时记下 `upTo`，ack 只删 `seq <= upTo`。
 * push 期间的新写会得到更大的 seq，于是留在表里、下一轮再发——不会丢。
 *
 * 这些函数都**不开事务**：标脏在行写入的事务里，ack 在簿记写回的事务里。
 */
import type { CellVersion } from '../../core/sync/cells.ts'
import type { RowWrite } from '../../core/storage/db-rows.ts'
import { DB_TABLES } from '../../core/identity/library.ts'
import { parseInitialSnapshotCheckpoint, SNAPSHOT_ALL_SETTING } from '../../core/sync/snapshot-v2.ts'
import type { Db } from './sqlite.ts'

const D = DB_TABLES.syncDirty
const S = DB_TABLES.syncState
const V = DB_TABLES.syncCellVersion
const SD = DB_TABLES.syncSnapshotDirty

/** 同步读面的单行状态 */
export interface DirtyState {
  /** 脏标记水位（最近一次标脏用的序号） */
  dirtySeq: number
  /** 需要一次分页全量 */
  dirtyAll: boolean
  /** 全量断点：`null` 未开始／`''` 已开始尚无页／上一页最后一个块 id／待确认的首拍清单凭据 */
  fullAfter: string | null
  /** 本轮全量开始时的水位（收尾只删 `<= fullStart` 的脏行） */
  fullStart: number
  /** 自上次快照以来推出去的明文包字节数 */
  logBytes: number
}

/** 读单行状态（表在 v22 建好，行由 DDL 的 `insert or ignore` 保证） */
export function readDirtyState(db: Db): DirtyState {
  const row = db.prepare(`select dirty_seq, dirty_all, full_after, full_start, log_bytes from ${S} where id = 1`).get() as
    | { dirty_seq: number; dirty_all: number; full_after: string | null; full_start: number; log_bytes: number }
    | undefined
  if (!row) return { dirtySeq: 0, dirtyAll: false, fullAfter: null, fullStart: 0, logBytes: 0 }
  return {
    dirtySeq: Number(row.dirty_seq) || 0,
    dirtyAll: Number(row.dirty_all) === 1,
    fullAfter: typeof row.full_after === 'string' ? row.full_after : null,
    fullStart: Number(row.full_start) || 0,
    logBytes: Number(row.log_bytes) || 0,
  }
}

/**
 * **一批行写入碰到的块 id**（去重；派生表/FTS/meta 不参与）。
 *
 * 单独导出是为了可单测：四张表的键列口径只有这一份，`applyRowWrites` 与测试共用。
 */
export function dirtyBlockIdsOfWrites(writes: readonly RowWrite[]): string[] {
  const ids = new Set<string>()
  for (const w of writes) {
    switch (w.table) {
      case 'Block': {
        const id = w.key.id
        if (typeof id === 'string' && id !== '') ids.add(id)
        break
      }
      case 'BlockProperty':
      case 'BlockList': {
        const block = w.key.block
        if (typeof block === 'string' && block !== '') ids.add(block)
        break
      }
      case 'BlockAlias': {
        // upsert 的主键是 name（块 id 在 values），整块清空的主键是 block
        const block = w.key.block ?? w.values?.block
        if (typeof block === 'string' && block !== '') ids.add(block)
        break
      }
      default:
        break
    }
  }
  return [...ids]
}

/**
 * **标脏**（调用方已在事务里）。同一批共用一个序号；已存在的块只推进它的 seq。
 *
 * `at` 只用于诊断（「这块什么时候最后一次变」），不参与任何判据。
 */
export function markDirty(db: Db, ids: readonly string[], at: number): void {
  if (ids.length === 0) return
  const row = db.prepare(`select dirty_seq from ${S} where id = 1`).get() as { dirty_seq: number } | undefined
  const seq = (Number(row?.dirty_seq) || 0) + 1
  db.prepare(`update ${S} set dirty_seq = ? where id = 1`).run(seq)
  const stmt = db.prepare(
    `insert into ${D} (block_id, seq, at) values (?, ?, ?)
     on conflict(block_id) do update set seq = excluded.seq, at = excluded.at`,
  )
  for (const id of ids) stmt.run(id, seq, at)
}

/**
 * **取这一轮要考察的脏块**（不删；成功写回后 `ackDirty`）。
 *
 * 返回**全部**脏块而不是一页：脏集是「自上次 push 以来的编辑」，量级跟改动走；
 * 渲染层按块读时自己分片（`blocks`/`tree` 的 IPC 有单次上限）。全量开关打开时
 * `ids` 为空——走分页扫描，别把整库 id 一次搬过去。
 */
export function takeDirty(db: Db): { ids: string[]; watermark: number; all: boolean; fullAfter: string | null } {
  const st = readDirtyState(db)
  if (st.dirtyAll) return { ids: [], watermark: st.dirtySeq, all: true, fullAfter: st.fullAfter }
  /**
   * **墓碑 id 不进 push 的考察集**：它们的行已经没了，格差集没有意义；
   * 墓碑本身由 `sync_purged` 的待发集合随包走（`engine.push`）。
   */
  const rows = db
    .prepare(
      `select block_id from ${D} where seq <= ?
       and block_id not in (select block_id from ${DB_TABLES.syncPurged})
       order by seq, block_id`,
    )
    .all(st.dirtySeq) as { block_id: string }[]
  return { ids: rows.map((r) => r.block_id), watermark: st.dirtySeq, all: false, fullAfter: null }
}

/** **确认水位**（调用方已在事务里）：删掉已被成功推送的脏行 */
export function ackDirty(db: Db, upTo: number): void {
  db.prepare(`delete from ${D} where seq <= ?`).run(upTo)
}

export function clearBaseline(db: Db): void {
  db.exec(`delete from ${DB_TABLES.syncBaselineCell}; delete from ${DB_TABLES.syncBaselineBatch};`)
}

/** **置全量开关**（升级、整份替换、远端世代切换） */
export function setDirtyAll(db: Db): void {
  db.prepare(`update ${S} set dirty_all = 1, full_after = null, full_start = 0 where id = 1`).run()
  clearBaseline(db)
}

/** **置「下一次快照必须全量」**（整份替换／世代切换；快照成功后清） */
export function setSnapshotAll(db: Db): void {
  db.prepare(
    `insert into ${DB_TABLES.settings} (key, value) values (?, '1')
     on conflict(key) do update set value = excluded.value`,
  ).run(SNAPSHOT_ALL_SETTING)
}

/** **清脏表并置全量**（整份替换：旧脏行指向的块已经不存在了） */
export function resetDirty(db: Db): void {
  db.prepare(`delete from ${D}`).run()
  db.prepare(`delete from ${V}`).run()
  db.prepare(`delete from ${SD}`).run()
  // 墓碑随远端世代走：换了一份库就是换了一份「谁被彻底删过」
  db.prepare(`delete from ${DB_TABLES.syncPurged}`).run()
  db.prepare(`delete from ${DB_TABLES.syncPurgePack}`).run()
  db.prepare(`update ${S} set log_bytes = 0 where id = 1`).run()
  setDirtyAll(db)
  setSnapshotAll(db)
}

/* ------------------------------------------------------------ 快照增量 root */

/**
 * **标脏顶层 root**（快照增量用；调用方已在行写入的事务里）。
 *
 * 键是 root 不是块：一个 root 里的 N 次编辑也只占一行；快照按 root 复用页。
 * 只有快照成功后清（`clearSnapshotDirty`），push 的 ack 不清它。
 */
export function markSnapshotDirty(db: Db, roots: readonly string[], at: number): void {
  if (roots.length === 0) return
  const stmt = db.prepare(
    `insert into ${SD} (root_id, at) values (?, ?)
     on conflict(root_id) do update set at = excluded.at`,
  )
  for (const id of new Set(roots)) {
    if (id !== '') stmt.run(id, at)
  }
}

/** **取自上次成功快照以来脏的 root**（快照构建器用；成功后清） */
export function takeSnapshotRoots(db: Db): string[] {
  const rows = db.prepare(`select root_id from ${SD} order by root_id`).all() as { root_id: string }[]
  return rows.map((r) => r.root_id).filter((id) => typeof id === 'string' && id !== '')
}

/** **快照成功**：清脏 root＋「必须全量」标志 */
export function clearSnapshotDirty(db: Db): void {
  db.prepare(`delete from ${SD}`).run()
  db.prepare(`delete from ${DB_TABLES.settings} where key = ?`).run(SNAPSHOT_ALL_SETTING)
}

/** **下一次快照是否必须全量**（整份替换/世代切换/升级后） */
export function readSnapshotAll(db: Db): boolean {
  const row = db.prepare(`select value from ${DB_TABLES.settings} where key = ?`).get(SNAPSHOT_ALL_SETTING) as
    | { value: string }
    | undefined
  return row?.value === '1'
}

/** **开始一轮全量**：记下起始水位（收尾只清这之前的脏行），返回它 */
export function beginFull(db: Db): number {
  const st = readDirtyState(db)
  db.prepare(`update ${S} set full_start = ?, full_after = '' where id = 1`).run(st.dirtySeq)
  clearBaseline(db)
  return st.dirtySeq
}

/** **推进全量断点**（调用方已在事务里；不改变开始扫描时的脏水位） */
export function advanceFull(db: Db, after: string | null): void {
  db.prepare(`update ${S} set full_after = ? where id = 1`).run(after)
}

/**
 * **结束全量**（调用方已在事务里）：清掉扫描开始前的脏行、关开关。
 * 扫描期间的新脏行（`seq > full_start`）留着，由增量支补发。
 */
export function finishFull(db: Db): void {
  const st = readDirtyState(db)
  db.prepare(`delete from ${D} where seq <= ?`).run(st.fullStart)
  db.prepare(`update ${S} set dirty_all = 0, full_after = null, full_start = 0 where id = 1`).run()
  clearBaseline(db)
}

/** **写「自上次快照以来的包字节」的绝对值**（引擎在 push/snapshot 的写回里带它；跨引擎实例） */
export function writeLogBytes(db: Db, n: number): void {
  db.prepare(`update ${S} set log_bytes = ? where id = 1`).run(Math.max(0, Math.trunc(n)))
}

/**
 * **已清除块的残留哈希**（全量收尾用）：格簿记里有、`Block` 里已经没有的块。
 *
 * 只在一个全量扫描结束时问一次：全量按 `Block` 枚举，枚举不到的是「扫描前就被清除」
 * 的块；它们今天靠全局 `hashedKeys` 对账发属性/元素删除格，分页后要用这条差集补回来。
 * 一次全表扫（`sync_cell_version` 的 `cell_key` 主键），与库大小同阶、但只发生一次。
 */
export function orphanHashes(db: Db): { ids: string[]; rows: { key: string; hash: string }[] } {
  const table = parseInitialSnapshotCheckpoint(readDirtyState(db).fullAfter) ? DB_TABLES.syncBaselineCell : V
  const rows = db
    .prepare(
      `select distinct substr(cell_key, 3, instr(cell_key, '#') - 3) as block_id
       from ${table}
       where cell_key like 'b:%' and instr(cell_key, '#') > 3
         and substr(cell_key, 3, instr(cell_key, '#') - 3) not in (select id from ${DB_TABLES.block})`,
    )
    .all() as { block_id: string }[]
  const ids = rows.map((r) => r.block_id).filter((id) => typeof id === 'string' && id !== '')
  return { ids, rows: hashesOfBlocks(db, ids, table) }
}

/** **库编排格（`l:` 前缀）的值哈希**：push 的跳过与删除判据（全表只有十几行） */
export function stateHashes(db: Db): { key: string; hash: string }[] {
  const rows = db
    .prepare(`select cell_key, value_hash from ${V} where cell_key >= 'l:' and cell_key < 'l;' and value_hash is not null`)
    .all() as { cell_key: string; value_hash: string }[]
  return rows.map((r) => ({ key: r.cell_key, hash: r.value_hash }))
}

/**
 * **一批块在簿记里的值哈希**（`cell_key` 前缀范围；每块一次点查）。
 *
 * 为什么按块：push 只需要「这一轮考察的块」的旧哈希；全表读在 10 万块时是 60 万行、
 * 约 200MB 堆。范围 `[b:<id>#, b:<id>$)` 吃 `cell_key` 主键索引——实测 500 块 1.9ms。
 */
export function hashesOfBlocks(db: Db, ids: readonly string[], table: typeof V | typeof DB_TABLES.syncBaselineCell = V): { key: string; hash: string }[] {
  if (ids.length === 0) return []
  const stmt = db.prepare(
    `select cell_key, value_hash from ${table}
     where cell_key >= ? and cell_key < ? and value_hash is not null`,
  )
  const out: { key: string; hash: string }[] = []
  for (const id of new Set(ids)) {
    if (id === '') continue
    const rows = stmt.all(`b:${id}#`, `b:${id}$`) as { cell_key: string; value_hash: string }[]
    for (const r of rows) out.push({ key: r.cell_key, hash: r.value_hash })
  }
  return out
}

/** **一批格的当前版本**（pull 合并前按包取；`cell_key` 主键点查） */
export function versionsOf(db: Db, keys: readonly string[]): { key: string; v: CellVersion }[] {
  const uniq = [...new Set(keys.filter((k) => typeof k === 'string' && k !== ''))]
  if (uniq.length === 0) return []
  const out: { key: string; v: CellVersion }[] = []
  const stmt = db.prepare(`select cell_key, wall, counter, dev, seq from ${V} where cell_key = ?`)
  for (const key of uniq) {
    const r = stmt.get(key) as { cell_key: string; wall: number; counter: number; dev: string; seq: number } | undefined
    if (r) out.push({ key: r.cell_key, v: { hlc: { wall: r.wall, counter: r.counter, dev: r.dev }, seq: r.seq } })
  }
  return out
}
