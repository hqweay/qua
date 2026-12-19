/**
 * `qua.db` 的 SQLite 适配器 —— **主进程唯一的 SQL 落点**。
 *
 * ## 这个文件负责什么、不负责什么
 *
 * | 这里 | 别处 |
 * |---|---|
 * | 建表、迁移、`user_version`、`wal_checkpoint` | 「一个块长成哪几行」→ `src/core/storage/db-rows.ts` |
 * | **通用**行写入（`applyRowWrites`／`replaceContentRows`） | 什么时候写、写哪一批 → 渲染层的 `StoragePort` |
 * | `settings`／`meta`／`op_log` 的读写 | 块语义、查询、渲染（主进程一律不许） |
 *
 * 判据：主进程只认**表名与列名**，不认「块」。渲染层送来的是一批行写入，
 * 这里校验表名/列名白名单后拼 SQL —— 这样「块长什么样」只有一份定义，
 * 而主进程仍然拿不到任何块语义（`arch-check [2+]` 的白名单也照旧成立）。
 *
 * ## 为什么建表与迁移都是「一个事务包住版本号」
 *
 * 实测（Node 26 / SQLite 3.53）：`PRAGMA user_version` **随事务原子回滚**。
 * ⇒ 「建表/改表 ＋ 版本号 +1」可以包在一个事务里：崩在中间只会回到旧版本，不会留下半迁移库。
 * 这条是「主进程开库时迁移」这条选法的最大红利 —— 失败状态天然可判（旧版本＝可只读打开）。
 *
 * ## `op_log` 为什么先建表、后来才接写入
 *
 * 它是**不可逆历史**：没人写过的历史补不回来。所以第一版只建表、只钉幂等断言，
 * 等「所有让库变化的路径都产 op」成立之后才接 —— 否则 append-only 日志里的空洞
 * 与「那段时间什么都没发生」无法区分（**半截历史比没有历史更糟**）。
 *
 * 现在它接了：撤销改走 `diff`、冷启动物化走事务、换库天然跨库不混流 ⇒ 三个缺口都销了。
 * 写入与内容行**同一个事务**（`applyRowWrites`），整份替换那几笔不产 op。
 *
 * ⚠️ 这个文件在主进程里跑：`node:sqlite` 是同步 API，一次批量导入会卡 UI（已知代价）。
 */
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { mkdirSync } from 'node:fs'
import {
  BACKUPS_DIR,
  DB_CONTENT_TABLES,
  DB_SCHEMA_VERSION,
  DB_TABLES,
  META_KEYS,
  judgeDbVersion,
  type DbVersionVerdict,
} from '../../src/core/identity/library.ts'
import {
  DERIVED_PLAN_SQL,
  derivedPlanParams,
  type DerivedPlan,
} from '../../src/core/storage/derived-plans.ts'
import type { OcrCommitRow } from '../../src/core/ocr/gate.ts'
import { DDL, DERIVED_DDL, FTS_DDL, GRAM_DDL } from './schema.ts'
import { MIGRATIONS, type Migration } from './migrations.ts'
import { readMeta, writeMeta } from './meta.ts'
import { dirtyBlockIdsOfWrites, markDirty, markSnapshotDirty, resetDirty, setSnapshotAll } from './dirty.ts'
import { markPurged } from './sync-store.ts'

export type Db = DatabaseSync

export type OpenResult =
  /** 全新目录：建了表，版本号写当前 */
  | { status: 'created'; db: Db; version: number }
  /** 版本正好：直接开 */
  | { status: 'ok'; db: Db; version: number }
  /** 版本偏旧：迁移成功 */
  | { status: 'migrated'; db: Db; version: number }
  /** 版本偏新：**拒绝打开**，不交可写连接、不改它的版本号 */
  | { status: 'too-new'; version: number }
  /** 迁移失败：事务已回滚，主库仍是旧版本（调用方应只读打开并指向快照） */
  | { status: 'migrate-failed'; version: number; error: unknown }
  /** `user_version` 不是合法版本号（负数／小数） */
  | { status: 'corrupt'; version: number }


/** 读 `user_version`（唯一 schema 版本判据） */
export function readUserVersion(db: Db): number {
  const rows = db.prepare('pragma user_version').all() as { user_version: number }[]
  return rows[0]?.user_version ?? 0
}

function setUserVersion(db: Db, v: number): void {
  // PRAGMA 不吃参数绑定 ⇒ 只能是字面量。`v` 来自我们的常量或已校验的整数，不是外部字符串。
  db.exec(`pragma user_version = ${Math.trunc(v)}`)
}

/** 事务包一层：`fn` 抛错就整批回滚（含版本号，实测）。 */
function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec('begin immediate')
  try {
    const out = fn()
    db.exec('commit')
    return out
  } catch (e) {
    try {
      db.exec('rollback')
    } catch {
      /* 已经滚了（例如 SQLite 自己因错误回滚）：不掩盖原始错误 */
    }
    throw e
  }
}

/**
 * 给整库拍一份快照：`VACUUM INTO '<库目录>/backups/<epoch毫秒>-<label>.db'`。
 *
 * 文件名带 epoch 毫秒（防撞——SQLite 语义是目标文件已存在即报错）与用途标签
 * （出事时一眼知道这份快照是从哪一步拍下来的）。
 *
 * 失败**抛出**而不是吞掉：快照是那一步的回退面，要不要继续由调用方决定
 * （迁移：从不再丢内容的那一版起必须中止；用户显式的「恢复空库」：中止）。
 * `label` 只由我们的代码给，不接受外部字符串；这里仍不收 `/`，避免写到目录外。
 */
export function snapshotLibrary(db: Db, libraryDir: string, label: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(label)) throw new Error(`bad snapshot label: ${label}`)
  const dir = join(libraryDir, BACKUPS_DIR)
  mkdirSync(dir, { recursive: true })
  // VACUUM INTO 不吃参数绑定 ⇒ 只能拼字面量；路径里唯一要逃的字符是单引号（翻倍）
  const target = join(dir, `${Date.now()}-${label}.db`).replace(/'/g, "''")
  db.exec(`vacuum into '${target}'`)
  return target
}

/**
 * 迁移前的快照：`backups/<epoch毫秒>-before-migrate-v<旧版本>.db`。
 *
 * 为什么在这个时机：迁移是「把库改写成新形状」的唯一批量入口，快照就是它的回退面。
 *
 * ## 从哪一版起「失败必须中止」
 *
 * 判据是**这一步迁移会不会动不能再 seed 的真实内容**：
 *   · v1–v8 的迁移都是「旧形状作废、渲染层重新 seed」——没有不可再生数据，
 *     快照失败只记 warn，不挡打开库的路径；
 *   · **v8 → v9 是第一次只加表的迁移**（全文索引是派生表）。从这一版起，
 *     迁移动的是用户不能再重新长出来的内容，快照从习惯变成唯一回退面
 *     ⇒ 快照失败必须中止：半迁移库比「这次没打开」严重得多。
 *
 * 用 `fromVersion >= 8` 而不是只认 `to === 9`：将来 v10 若也是保内容迁移，
 * 它会自然继承这条纪律；判据落在「从哪一版开始不再丢内容」，不是某一版号。
 */
function snapshotBeforeMigrate(db: Db, file: string, fromVersion: number): void {
  try {
    snapshotLibrary(db, dirname(file), `before-migrate-v${fromVersion}`)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (fromVersion >= 8) {
      throw new Error(`snapshot before migration failed (v${fromVersion}): ${message}`)
    }
    console.warn(`[library] snapshot before migration failed, continuing: ${message}`)
  }
}

/**
 * 打开一个库文件。
 *
 * 顺序是判据的一部分：**先读版本，再决定要不要建/迁**。
 * 建表与迁移都在事务里，所以「崩在中间」的落点是确定的（旧版本、旧数据）。
 */
export function openLibraryDb(
  file: string,
  opts: { migrations?: Migration[]; target?: number } = {},
): OpenResult {
  const target = opts.target ?? DB_SCHEMA_VERSION
  const migrations = opts.migrations ?? MIGRATIONS

  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  // WAL：单写者＋读不挡写。`busy_timeout` 给多进程（编辑器 + 自检脚本）留余量。
  db.exec('pragma journal_mode=wal')
  db.exec('pragma busy_timeout=5000')
  db.exec('pragma foreign_keys=on')

  const found = readUserVersion(db)
  const verdict: DbVersionVerdict = judgeDbVersion(found, target)

  if (verdict.status === 'too-new') {
    // **不许改它的版本号**：更新版会据此判「已经迁移过了」
    db.close()
    return { status: 'too-new', version: found }
  }
  if (verdict.status === 'corrupt') {
    db.close()
    return { status: 'corrupt', version: found }
  }

  if (verdict.status === 'fresh') {
    try {
      inTransaction(db, () => {
        db.exec(DDL)
        // 新库按目标版本建：只有 v9 及之后才有全文索引表
        if (target >= 9) {
          db.exec(FTS_DDL)
          // 新库也要一个明确的「索引还没建」状态：读路径据此走扫描，而不是相信空索引
          writeMeta(db, META_KEYS.ftsState, 'pending')
          writeMeta(db, META_KEYS.ftsRowidSeq, '0')
        }
        // 派生层同理：空表不等于「库里什么都没有」，重建完成前状态必须是 pending
        if (target >= 12) {
          db.exec(DERIVED_DDL)
          writeMeta(db, META_KEYS.derivedState, 'pending')
        }
        // 子串索引（trigram）：与全文索引同一批重建，状态共用 `fts_state`
        if (target >= 15) db.exec(GRAM_DDL)
        setUserVersion(db, target)
      })
    } catch (e) {
      db.close()
      return { status: 'migrate-failed', version: found, error: e }
    }
    return { status: 'created', db, version: target }
  }

  if (verdict.status === 'ok') return { status: 'ok', db, version: found }

  // 偏旧：**先拍快照再动库**（快照必须在迁移事务之外——VACUUM 不能在事务里跑），
  // 然后按 `to` 升序跑（支持跨多版），每一步一个事务还是整段一个事务？
  // ⇒ **整段一个**：半迁移的库比慢一点严重得多，而 SQLite 的 DDL 事务是原子的。
  try {
    snapshotBeforeMigrate(db, file, found)
  } catch (e) {
    // 快照失败＝没有回退面：从「保内容迁移」起不再继续（承 `snapshotBeforeMigrate` 的纪律）
    db.close()
    return { status: 'migrate-failed', version: found, error: e }
  }
  try {
    inTransaction(db, () => {
      const steps = migrations.filter((m) => m.to > found && m.to <= target).sort((a, b) => a.to - b.to)
      /**
       * **每一步都得在**：缺一步就说明这个库是从一个我们没有迁移路径的版本升上来的。
       * 不报错而直接跳过，结果是「版本号升了、表没建」——一个看起来能打开、
       * 但每次读写都撞 `no such table` 的库。宁可在这里判失败（调用方据此提示重建）。
       */
      for (let to = found + 1; to <= target; to++) {
        const step = steps.find((m) => m.to === to)
        if (!step) throw new Error(`no migration step to schema v${to} (found v${found}, target v${target})`)
        step.up(db)
      }
      // 版本号**在同一个事务里**抬到最后：崩在中间只会回到 found
      setUserVersion(db, target)
    })
  } catch (e) {
    db.close()
    return { status: 'migrate-failed', version: found, error: e }
  }
  return { status: 'migrated', db, version: target }
}

/* ------------------------------------------------------------ 内容行（v2） */

/**
 * 读**整份内容行**：四张表各 `select *`。
 *
 * 为什么整份读：当前运行模型是「整片森林在内存」，装载必须一次拿全；
 * 而**写**是增量的（见 `applyRowWrites`）——读全、写增量，是本层的全部取舍。
 * 编码（行 → 块）归渲染层：主进程不认识块语义（白名单只放 `core/library.ts` 与纯类型）。
 */
export function readContentRows(db: Db): {
  blocks: Record<string, unknown>[]
  props: Record<string, unknown>[]
  aliases: Record<string, unknown>[]
  lists: Record<string, unknown>[]
  /**
   * `块 id ＋ 来源` ↔ FTS rowid 的派生映射。
   *
   * 它与内容行一起读：渲染层要拿它决定「这次编辑该删/写哪个 rowid」。
   * 只读不写（写入走 `RowWrite`），所以它不影响「内容表整份读」的口径。
   */
  ftsMap: { block_id: string; source: string; fts_rowid: number }[]
  meta: Record<string, string>
} {
  const rows = (table: string): Record<string, unknown>[] =>
    db.prepare(`select * from ${table}`).all() as Record<string, unknown>[]
  const meta: Record<string, string> = {}
  for (const r of rows(DB_TABLES.meta) as { key: string; value: string }[]) meta[r.key] = r.value
  // 旧目标版本的测试库可能还没有 v9 的表；读面按「没有就是空」处理，不炸
  const hasFts = Boolean(
    (db.prepare("select 1 as ok from sqlite_master where type='table' and name = ?").all(DB_TABLES.blockFtsMap) as unknown[])[0],
  )
  return {
    blocks: rows(DB_TABLES.block),
    props: rows(DB_TABLES.property),
    aliases: rows(DB_TABLES.alias),
    lists: rows(DB_TABLES.list),
    ftsMap: hasFts ? (rows(DB_TABLES.blockFtsMap) as { block_id: string; source: string; fts_rowid: number }[]) : [],
    meta,
  }
}

/* ------------------------------------------------------------ 全文检索（v9） */

export interface FtsHit {
  blockId: string
  /** 这一行命中来自哪个来源；跨来源的多词命中无法归到单一来源，省略 */
  source?: string
  /** BM25 越小越相关；只用于排序，不是稳定分数 */
  score: number
}

/**
 * 一条 FTS 查询 —— **主进程仍是通用 SQL**：它只认表名与列名，不认识块语义。
 *
 * `match` 由渲染层编译（`core/search/query.ts`），这里只把它当参数绑定。
 * 返回的 `block_id` ＋ `source` 交给渲染层映射成块（路径、片段、是否软删都由它判）——
 * 主进程不读 `Block.deleted`，也不拼「哪些块算内容」。
 *
 * `source` 过滤可选：不给就所有来源一起排名。来源行互相独立，过滤只是 join 条件
 * 多一个等值，不需要第二种查询形状。
 *
 * 为什么查询多一次 join：`BlockFTSMap` 是稳定 rowid 的唯一来源，
 * 100k 量级这次 join 可忽略；拿 `Block.rowid` 当身份会在 VACUUM 后错位。
 */
export function searchFts(db: Db, match: string, limit: number, offset = 0, source?: string): FtsHit[] {
  const n = Math.max(0, Math.min(200, Math.trunc(limit)))
  const off = Math.max(0, Math.trunc(offset))
  if (n === 0 || match.trim() === '') return []
  const rows = db
    .prepare(
      `select m.block_id as blockId, m.source as source, bm25(${DB_TABLES.blockFts}) as score
         from ${DB_TABLES.blockFts}
         join ${DB_TABLES.blockFtsMap} m on m.fts_rowid = ${DB_TABLES.blockFts}.rowid
        where ${DB_TABLES.blockFts} match ? ${source !== undefined ? 'and m.source = ?' : ''}
        order by rank
        limit ? offset ?`,
    )
    .all(...(source !== undefined ? [match, source, n, off] : [match, n, off])) as unknown as FtsHit[]
  return rows
}

/**
 * 检索计划的主进程形状：OR 组，每组是一串要同时成立的 `MATCH` 表达式。
 *
 * 它只是**数据**：表达式由渲染层编译，主进程把它们绑定进固定 SQL，不认识块语义。
 * 但它是来自渲染层的输入，必须在进 SQL 前校验形状与规模（表达式数量有上限）。
 */
export function isSearchPlan(value: unknown): value is string[][] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) return false
  let count = 0
  for (const group of value) {
    if (!Array.isArray(group) || group.length === 0 || group.length > 32) return false
    for (const term of group) {
      if (typeof term !== 'string' || term.trim() === '' || term.length > 4096) return false
      count += 1
    }
  }
  return count <= 32
}

/**
 * 块级检索：**每个词各自命中某一行**，而不是要求所有词落在同一行。
 *
 * 为什么不能把计划拼成一条 `MATCH`：FTS5 的 `MATCH` 以行为单位。正文「今天天气很好」
 * 与属性「类型：游玩」在同一块里是两行；`天气 游玩` 拼成一条表达式会要求同一行里
 * 两个字都有，于是这一块静默搜不到。这里按组求交：
 *   · 先对组内每个表达式求命中块集合，`intersect` 出**同时命中的所有词**的块（无 top-N 截断）；
 *   · 再对候选块逐词取最好的 bm25，求和作为这一组的分数（跨来源时无法归到单一来源行）。
 * 组与组之间是 OR：取每块最好的那一组。
 *
 * 单表达式组走 `searchFts`（保留来源与原生排序）；只有真正需要跨行 AND 时才走交集路径。
 */
export function searchFtsPlan(
  db: Db,
  groups: readonly (readonly string[])[],
  limit: number,
  offset = 0,
): FtsHit[] {
  const n = Math.max(0, Math.min(200, Math.trunc(limit)))
  const off = Math.max(0, Math.trunc(offset))
  if (n === 0 || !isSearchPlan(groups)) return []
  const plan = groups as string[][]
  // 单组单表达式：行级语义与块级语义相同，保留来源与 `order by rank`
  if (plan.length === 1 && plan[0]!.length === 1) return searchFts(db, plan[0]![0]!, n, off)

  const merged = new Map<string, { score: number; source?: string }>()
  const keep = (blockId: string, score: number, source?: string): void => {
    const cur = merged.get(blockId)
    if (!cur || score < cur.score) {
      const nextSource = source ?? cur?.source
      merged.set(blockId, { score, ...(nextSource !== undefined ? { source: nextSource } : {}) })
      return
    }
    if (cur.source === undefined && source !== undefined) cur.source = source
  }

  const fts = DB_TABLES.blockFts
  const map = DB_TABLES.blockFtsMap
  // 单表达式组的 top-N 足够：它后面的块不可能进入合并后的前 N（每块至少被更好的 N 块压着）
  const top = Math.min(200, n + off)
  for (const group of plan) {
    const terms = group.filter((x) => x.trim() !== '')
    if (terms.length === 0) continue
    if (terms.length === 1) {
      for (const hit of searchFts(db, terms[0]!, top, 0)) keep(hit.blockId, hit.score, hit.source)
      continue
    }

    /**
     * 每个词单独取「块 → 最好的一行 bm25」，再在内存里按块求交。
     *
     * 为什么不写成 SQL 的 `intersect` + CTE 再取分：`bm25()` 只能在**直接带 `MATCH` 的
     * 查询**里求值，套进 CTE 再聚合会报「unable to use function bm25 in the requested
     * context」。逐词取全量、内存求交是同一语义，且少一遍候选表扫描；代价是一次
     * 常见词会带回它的全部命中行（100k 量级实测仍在可接受范围）。
     */
    const termScores = (term: string): Map<string, { score: number; source?: string }> => {
      const rows = db
        .prepare(
          `select m.block_id as blockId, m.source as source, bm25(${fts}) as score
             from ${fts} join ${map} m on m.fts_rowid = ${fts}.rowid
            where ${fts} match ?`,
        )
        .all(term) as unknown as { blockId: string; source: string; score: number }[]
      const out = new Map<string, { score: number; source?: string }>()
      for (const row of rows) {
        const cur = out.get(row.blockId)
        if (!cur || row.score < cur.score) out.set(row.blockId, { score: row.score, source: row.source })
      }
      return out
    }

    const maps = terms.map(termScores)
    let smallest = maps[0]!
    for (const m of maps) if (m.size < smallest.size) smallest = m
    if (smallest.size === 0) continue
    for (const [blockId, base] of smallest) {
      let score = base.score
      let ok = true
      for (const m of maps) {
        if (m === smallest) continue
        const hit = m.get(blockId)
        if (!hit) {
          ok = false
          break
        }
        score += hit.score
      }
      // 跨来源的多词命中不归因到某一个来源行：渲染层按同一份投影现算「经由」
      if (ok) keep(blockId, score)
    }
  }

  return [...merged.entries()]
    .sort((a, b) => a[1].score - b[1].score)
    .slice(off, off + n)
    .map(([blockId, x]) => ({
      blockId,
      score: x.score,
      ...(x.source !== undefined ? { source: x.source } : {}),
    }))
}

/**
 * 一条行写入。形状与 `core/storage/db-rows.ts` 的 `RowWrite` 同构（主进程只认形状，不认语义）。
 *
 * 三种操作，`update` 与 `upsert` 的区别是**语义**不是风格：
 *   · `upsert` —— 这一行可能还不存在（新块、新属性），缺的列必须有默认值或由调用方给全；
 *   · `update` —— 这一行**必须已经存在**（改一个已存在块的正文／一格属性）。
 *     为什么需要它：`insert … on conflict do update` 在 SQLite 里会**先校验 NOT NULL**
 *     （实测：对已存在的行做部分列的 upsert 也会撞 `NOT NULL constraint failed`），
 *     所以「只改一列」不能走 upsert。走 update 的好处是它**匹配不到行就报错**——
 *     「改一个盘上没有的块」是 bug，不该静默变成「插入一行只有这一列的块」。
 *   · `delete` —— 只给一部分主键 ＝ 删这一组的全部行。
 */
export interface RowWrite {
  table: 'Block' | 'BlockProperty' | 'BlockAlias' | 'BlockList' | 'meta' | 'BlockFTS' | 'BlockFTSMap' | 'BlockGram'
    | 'BlockIndex' | 'BlockRelation' | 'BlockDateRef'
  /**
   * `upsert` 这一行可能还不存在（新块、新属性），缺的列必须有默认值或由调用方给全；
   * `update` 这一行**必须已经存在**（改一个已存在块的正文／一格属性）。
   * `insert` 只给 FTS 用：contentless 表要**显式 rowid**（分配归渲染层的 `BlockFTSMap`），
   * 通用 upsert 的列合并语义在这里没有意义。`clear` 是整表清空（重建索引的第一步）。
   */
  op: 'upsert' | 'update' | 'delete' | 'insert' | 'clear'
  key: Record<string, string | number | null>
  values?: Record<string, string | number | null>
}

/** 主进程只允许写这几张表（渲染层送来的表名是**数据**，不能拿它拼任意 SQL） */
const WRITABLE = new Set<string>([
  'Block',
  'BlockProperty',
  'BlockAlias',
  'BlockList',
  'meta',
  'BlockFTS',
  'BlockFTSMap',
  'BlockGram',
  'BlockIndex',
  'BlockRelation',
  'BlockDateRef',
])

/**
 * 列名白名单：只允许出现 DDL 里真实存在的列。
 *
 * 为什么要它：表名／列名会被拼进 SQL（SQLite 不吃参数绑定），而它们来自渲染层。
 * 不校验就等于把「拼 SQL」的入口交给了对面；校验之后最坏情况只是「写错一格」。
 */
const COLUMNS: Record<string, ReadonlySet<string>> = {
  Block: new Set(['id', 'content', 'annos', 'parent', 'ord', 'created', 'modified', 'deleted', 'display', 'kind', 'date', 'query', 'type']),
  BlockProperty: new Set(['block', 'name', 'pos', 'multi', 'value']),
  BlockAlias: new Set(['block', 'pos', 'name', 'norm']),
  BlockList: new Set(['block', 'list']),
  meta: new Set(['key', 'value']),
  BlockFTS: new Set(['rowid', 'seg', 'chars', 'pinyin']),
  BlockFTSMap: new Set(['block_id', 'source', 'fts_rowid']),
  BlockGram: new Set(['rowid', 'body']),
  BlockIndex: new Set(['block', 'root', 'path', 'hidden']),
  BlockRelation: new Set(['from_id', 'to_id', 'kind', 'from_root', 'count']),
  BlockDateRef: new Set(['from_id', 'date']),
}

function sqlOf(w: RowWrite): string {
  if (!WRITABLE.has(w.table)) throw new Error(`row write: unknown table "${w.table}"`)
  const allowed = COLUMNS[w.table]!
  if (w.op === 'clear') return `delete from ${w.table}`
  const keys = Object.keys(w.key)
  const vals = Object.keys(w.values ?? {})
  for (const c of [...keys, ...vals]) if (!allowed.has(c)) throw new Error(`row write: unknown column "${w.table}.${c}"`)
  if (keys.length === 0) throw new Error('row write: empty key')
  /**
   * **地址行必须带归一化键**：它既是「同名」的唯一判据，也是按名点查的索引。
   * 漏写会静默退化成「这个名字谁都不认」⇒ 下一次创建就是第二个同名身份。
   * 这里挡在唯一的写入口上，而不是指望每个调用方记得。
   */
  if (w.table === 'BlockAlias' && w.op !== 'delete' && w.values?.norm === undefined) {
    throw new Error('row write: BlockAlias requires norm (the normalized lookup key)')
  }
  const where = keys.map((c) => `${c} = ?`).join(' and ')
  if (w.op === 'delete') {
    // 只给一部分主键 ＝ 删这块的全部行（`{block}`），给全 ＝ 删那一行
    return `delete from ${w.table} where ${where}`
  }
  if (w.op === 'insert') {
    /**
     * FTS 表的显式 rowid 插入。`rowid` 是隐式列，可以出现在列清单里；
     * contentless 表不接受「只给部分列」的 upsert 语义（它没有正文列可回读），
     * 所以 insert 与 upsert 必须分开。
     */
    const cols = [...new Set([...keys, ...vals])]
    return `insert into ${w.table} (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`
  }
  if (w.op === 'update') {
    if (vals.length === 0) throw new Error(`row write: update ${w.table} with no values`)
    return `update ${w.table} set ${vals.map((c) => `${c} = ?`).join(', ')} where ${where}`
  }
  const cols = [...new Set([...keys, ...vals])]
  const set = cols.filter((c) => !keys.includes(c))
  const insert = `insert into ${w.table} (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`
  const conflict = `on conflict(${keys.join(', ')}) do update set ${set.map((c) => `${c} = excluded.${c}`).join(', ')}`
  return set.length === 0 ? `${insert} on conflict(${keys.join(', ')}) do nothing` : `${insert} ${conflict}`
}

/**
 * 参数顺序必须与 `sqlOf` 拼出来的占位符顺序**逐字对齐**：
 * `update` 是 `set` 在前、`where` 在后；其余是 `where`／`values` 按列名合并的顺序。
 */
function argsOf(w: RowWrite): (string | number | null)[] {
  if (w.op === 'update') {
    const vals = Object.keys(w.values ?? {}).map((c) => w.values![c] ?? null)
    return [...vals, ...Object.keys(w.key).map((c) => w.key[c]!)]
  }
  const cols = [...new Set([...Object.keys(w.key), ...Object.keys(w.values ?? {})])]
  return cols.map((c) => (c in w.key ? w.key[c]! : (w.values?.[c] ?? null)))
}

/**
 * 落一行；`update` 匹配不到行 ⇒ **抛错**。
 *
 * 为什么这里必须抛：`update` 的语义是「改一个已经存在的块」。匹配不到就说明
 * 盘上少了一行而模型里还有它 —— 静默忽略会让「这次改动没落盘」变成一个不报错的洞，
 * 要等到重开之后才发现字没了。
 */
/**
 * **语句缓存**：SQL 文本是有限形状（行写按表/列组合、派生计划三种），
 * 每次 `prepare` 都要重新解析。批量导入 100k 块约几十万次 prepare；
 * 按 DB 对象缓存，关库/换库时随 WeakMap 一起回收。
 */
const stmtCache = new WeakMap<Db, Map<string, ReturnType<Db['prepare']>>>()
function stmtOf(db: Db, sql: string): ReturnType<Db['prepare']> {
  let m = stmtCache.get(db)
  if (!m) {
    m = new Map()
    stmtCache.set(db, m)
  }
  let s = m.get(sql)
  if (!s) {
    s = db.prepare(sql)
    m.set(sql, s)
  }
  return s
}

function runWrite(db: Db, w: RowWrite, reviewed = false): number {
  const r = stmtOf(db, sqlOf(w)).run(...argsOf(w))
  const n = Number(r.changes)
  if (reviewed) {
    if (w.op === 'delete') {
      // 允许空删，但不能留下被触发器跳过的旧行。表名和列名已经过 sqlOf 的白名单。
      const where = Object.keys(w.key).map(c => c + ' = ?').join(' and ')
      if (stmtOf(db, 'select 1 from ' + w.table + ' where ' + where + ' limit 1').get(...argsOf(w))) {
        throw new Error('incomplete reviewed delete')
      }
    } else if (n !== 1) throw new Error('incomplete reviewed row write')
  }
  if (w.op === 'update' && n === 0) {
    throw new Error(`row write: update matched no row in ${w.table} (${JSON.stringify(w.key)})`)
  }
  return n
}

/**
 * 落一批行写入 —— **一个事务**。
 *
 * 为什么必须整批一个事务：一批 op 是一次用户动作；半批落盘＝模型改了、盘上只有一半，
 * 而读回来那份会是一棵缺了父块或顺序错乱的树（不报错）。
 *
 * `plans`（派生写计划）在行**之后**、同一事务里执行：`recomputeHidden` 读的
 * `deleted` 必须是这批已经落盘的值。
 *
 * @returns 真正改到的行数（诊断面与成本断言用它数「打一个字写了几行」）
 */
export function applyRowWrites(
  db: Db,
  writes: readonly RowWrite[],
  opts: {
    review?: { beforeWrite: () => void; afterWrite: () => void }
    deviceId?: string
    oplog?: readonly { at: number; opJson: string }[]
    plans?: readonly DerivedPlan[]
    /** 快照增量：这批 op 碰到的顶层 root（渲染层按前态算好的） */
    snapshotRoots?: readonly string[]
    /** 这一笔之后必须全量快照（整份替换） */
    snapshotAll?: boolean
    /**
     * **这一批要落的 purge 墓碑**（只有明确的 purge 意图：清空回收站 / 远端 `pack.purged`）。
     * 与行写入同一个事务：崩溃不会留下「行删了、墓碑没写」的半状态。
     */
    purged?: readonly string[]
    /**
     * **这一批完成的 OCR 结果**（资产行上的 `ocr_text`／`ocr_rev`）。
     *
     * 必须与它认证的那批 `BlockFTS`／`BlockFTSMap` 行**同一个事务**：两次独立写会留下
     * 「标记 done、索引缺行」的缺口，而游标再也不选它 —— 静默且永久。
     */
    ocr?: readonly OcrCommitRow[]
  } = {},
): number {
  const plans = opts.plans ?? []
  const purged = opts.purged ?? []
  const ocr = opts.ocr ?? []
  if (writes.length === 0 && plans.length === 0 && purged.length === 0 && ocr.length === 0) return 0
  let changed = 0
  inTransaction(db, () => {
    opts.review?.beforeWrite()
    for (const w of writes) changed += runWrite(db, w, !!opts.review)
    changed += applyDerivedPlans(db, plans)
    /**
     * **变更流与行写入同一个事务**：分开写会在崩溃时重号（幂等失效）或跳号
     * （对端水位出现空洞）。`appendLocalOps` 自己**不开**事务（它假定已在事务里），
     * 所以这里不能把两层事务套起来。
     */
    const oplog = opts.oplog ?? []
    if (oplog.length > 0 && opts.deviceId) {
      const start = opts.review ? readSeq(db) : 0
      const written = appendLocalOpsInner(db, opts.deviceId, oplog)
      if (opts.review && (written !== oplog.length || readSeq(db) !== start + written)) {
        throw new Error('incomplete reviewed change log')
      }
    } else if (opts.review) throw new Error('missing reviewed change log')
    /**
     * **同步读面：同一事务记「哪些块变过」**。粒度是块——块内的格由同步层用
     * `sync_cell_version` 的按块前缀差集挑出来，写路径不需要知道格编码。
     * 行写入是内容变化的唯一入口，所以这一句不会被未来的写路径绕过。
     */
    markDirty(db, dirtyBlockIdsOfWrites(writes), Date.now())
    /**
     * **墓碑与行写入同一个事务**（D3）。同时清掉这些块的格版本：行已经没了，
     * 哈希差集不再需要它们。`pushed=0` ＝ 等着随下一个包发出去。
     */
    if (purged.length > 0) markPurged(db, purged, Date.now())
    if (opts.snapshotAll === true) setSnapshotAll(db)
    if (opts.snapshotRoots !== undefined) markSnapshotDirty(db, opts.snapshotRoots, Date.now())
    for (const row of ocr) {
      changed += Number(
        db
          .prepare(`update ${DB_TABLES.assets} set ocr_text = ?, ocr_rev = ? where hash = ?`)
          .run(row.text, row.rev, row.hash).changes,
      )
    }
    opts.review?.afterWrite()
  })
  return changed
}

/**
 * **具名派生写计划**（`core/storage/derived-plans.ts`）的执行：一条一条按序跑。
 *
 * 主进程只做「取 SQL 文本、按序绑定参数」——前缀与 id 是数据，SQL 文本来自 core。
 * 顺序就是调用方给的顺序（移动的旧前缀互不相交；清除先于重写）。
 */
export function applyDerivedPlans(db: Db, plans: readonly DerivedPlan[]): number {
  let changed = 0
  for (const plan of plans) {
    const r = stmtOf(db, DERIVED_PLAN_SQL[plan.p]).run(...derivedPlanParams(plan))
    changed += Number(r.changes)
  }
  return changed
}

/**
 * **整份替换**：清空四张内容表再写进去（种子、换库）。
 *
 * 与 `applyRowWrites` 分开是因为「清空」这件事只该发生在这几个入口：
 * 常规编辑走增量，谁都不许顺手清表（那是一次数据事故，而且看起来只是「慢了一点」）。
 *
 * ⚠️ **替换 ＝ 新 genesis**：同一个事务里也清掉 `op_log`、把 `meta.seq` 归零，
 * 再把这一批 op 写进去。日志永远不混两段历史 —— 否则重放会把「换库前」与
 * 「换库后」的两份事实拼成一份不存在的库。
 */
export function replaceContentRows(
  db: Db,
  writes: readonly RowWrite[],
  opts: { deviceId?: string; oplog?: readonly { at: number; opJson: string }[] } = {},
): number {
  let changed = 0
  inTransaction(db, () => {
    for (const t of DB_CONTENT_TABLES) changed += Number(db.prepare(`delete from ${t}`).run().changes)
    changed += applyRowWritesInner(db, writes)
    db.prepare(`delete from ${DB_TABLES.opLog}`).run()
    db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
    /**
     * **整份替换＝新基线**：旧脏行与旧格哈希描述的内容已经不在盘上了。
     * 清脏、清格哈希、置全量——下一次同步按新内容重发（哈希没了 ⇒ 不跳过任何格）。
     */
    resetDirty(db)
    const oplog = opts.oplog ?? []
    if (oplog.length > 0 && opts.deviceId) appendLocalOpsInner(db, opts.deviceId, oplog)
  })
  return changed
}

/** 事务内的行写入（`replaceContentRows` 用；不再开一层事务） */
function applyRowWritesInner(db: Db, writes: readonly RowWrite[]): number {
  let changed = 0
  for (const w of writes) changed += runWrite(db, w)
  return changed
}

/** 内容是不是空的（新建的库／被迁移作废的库 ⇒ 渲染层据此 seed） */
export function hasContent(db: Db): boolean {
  const r = db.prepare(`select exists(select 1 from ${DB_TABLES.block}) as n`).all() as { n: number }[]
  return (r[0]?.n ?? 0) === 1
}

/* ------------------------------------------------------------ settings / meta */

export function readSetting(db: Db, key: string): string | undefined {
  const rows = db.prepare('select value from settings where key = ?').all(key) as { value: string }[]
  return rows[0]?.value
}

export function writeSetting(db: Db, key: string, value: string): void {
  db.prepare(
    'insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value',
  ).run(key, value)
}

/* ------------------------------------------------------------ op_log（A4） */

export interface OpRow {
  deviceId: string
  seq: number
  at: number
  opJson: string
}

/** 读这台设备在这个库上的序号水位（`meta.seq`） */
export function readSeq(db: Db): number {
  const raw = readMeta(db, META_KEYS.seq)
  const n = raw === undefined ? 0 : Number(raw)
  return Number.isInteger(n) && n >= 0 ? n : 0
}

/**
 * 追加一批 op，**并把水位推进**——同一个事务。
 *
 * 为什么必须同一事务：分开写会在崩溃时重号（幂等失效）或跳号（对端水位出现空洞）。
 * `startSeq` 缺省从当前水位接着走；撞主键（重发）时整批不落、水位不动。
 *
 * @returns 真正写进去的行数（重发 ⇒ 0）
 */
export function appendLocalOps(
  db: Db,
  deviceId: string,
  ops: { at: number; opJson: string }[],
  opts: { startSeq?: number } = {},
): number {
  if (ops.length === 0) return 0
  let written = 0
  inTransaction(db, () => {
    written = appendLocalOpsInner(db, deviceId, ops, opts)
  })
  return written
}

/**
 * **事务内**追加一批 op 并推进水位（调用方负责已在事务里）。
 *
 * 为什么单拆出来：生产路径是「行写入 ＋ 变更流**同一个事务**」（`applyRowWrites`），
 * 而 `appendLocalOps` 自己会开事务 —— 套起来就是嵌套事务（`begin` 会报错）。
 * 两条路共用这一份写入逻辑，水位口径只有一处。
 */
function appendLocalOpsInner(
  db: Db,
  deviceId: string,
  ops: readonly { at: number; opJson: string }[],
  opts: { startSeq?: number } = {},
): number {
  let written = 0
  let seq = opts.startSeq ?? readSeq(db)
  for (const op of ops) {
    seq += 1
    // `insert or ignore`：同 (device_id, seq) 已存在 ＝ 这次是重发，跳过而不是炸掉整批
    const r = db
      .prepare('insert or ignore into op_log (device_id, seq, at, op_json) values (?, ?, ?, ?)')
      .run(deviceId, seq, op.at, op.opJson)
    if (Number(r.changes) > 0) written++
  }
  // 水位**只在真写了之后**推进（重发时 `seq` 的增量是白算的，不推进就对了）
  if (written > 0) writeMeta(db, META_KEYS.seq, String(readSeq(db) + written))
  return written
}

/** 单条追加（幂等断言用；生产路径走 `appendLocalOps`） */
export function appendOp(db: Db, row: OpRow): void {
  db.prepare('insert or ignore into op_log (device_id, seq, at, op_json) values (?, ?, ?, ?)').run(
    row.deviceId,
    row.seq,
    row.at,
    row.opJson,
  )
}
