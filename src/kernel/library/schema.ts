/**
 * `qua.db` 的**表形状**：建表 SQL 的唯一来源。
 *
 * 为什么从 `sqlite.ts` 拆出来：迁移表（`migrations.ts`）要在新版本打开时执行 DDL，
 * 而 `sqlite.ts` 又要 import 迁移表——把「形状」放成零依赖叶子，两边都只向下依赖它。
 * 这里只有 SQL；执行、事务、版本号在 `sqlite.ts`。
 */
import { DB_TABLES } from '../../core/identity/library.ts'

/**
 * 内容表的 DDL —— **v2 起的形状**：块拆成行，写成本只与「这次动过几块」有关。
 *
 * 列的分工与「为什么这么分」在 `src/core/storage/db-rows.ts`（编码层）；这里只有 SQL。
 *
 * 三条口径：
 *   · **`parent`／`ord` 不设外键**：写入顺序按 op 流来，子块可能先于父块落行
 *     （`insert` 一棵子树时 op 是逐块报的）。设了外键就会把「顺序」变成一个必须满足的前提，
 *     而那个前提在并发/重放里不成立 —— 真出现悬空指针时，读路径按「当顶层」兜底，不报错也不丢块。
 *   · **子表也不设外键**：删一块时由写入端显式删它的属性/地址/露面行（`db-rows.ts` 的
 *     `blockWrites`），比 `on delete cascade` 更容易在测试里数清楚「这次写了几行」。
 *   · **`pos` 进主键**：属性与地址都是有序的，`pos` 是顺序本身；不放进主键就只能靠 `rowid`，
 *     而 `rowid` 的顺序不是语义。
 */
export const CONTENT_DDL = `
create table if not exists ${DB_TABLES.block} (
  id text primary key,
  content text not null,
  annos text,
  parent text,
  ord text,
  created integer not null,
  modified integer not null,
  deleted integer,
  display text,
  kind text,
  date text,
  query text,
  type text
);
create index if not exists idx_Block_parent_ord on ${DB_TABLES.block}(parent, ord);
create index if not exists idx_Block_date on ${DB_TABLES.block}(date);
create index if not exists idx_Block_deleted on ${DB_TABLES.block}(deleted) where deleted is not null;
create index if not exists idx_Block_kind on ${DB_TABLES.block}(kind) where kind is not null;

create table if not exists ${DB_TABLES.property} (
  block text not null,
  name text not null,
  pos integer not null,
  multi integer not null default 0,
  value text,
  primary key (block, name, pos)
);

create table if not exists ${DB_TABLES.alias} (
  name text primary key,
  block text not null,
  pos integer not null,
  norm text
);
create index if not exists idx_BlockAlias_block on ${DB_TABLES.alias}(block);
create index if not exists idx_BlockAlias_norm on ${DB_TABLES.alias}(norm);

create table if not exists ${DB_TABLES.list} (
  block text not null,
  list text not null,
  primary key (block, list)
);
create index if not exists idx_BlockList_list on ${DB_TABLES.list}(list);
`

/**
 * 全文索引的 DDL —— **派生表**，只在 v9 及之后存在（v10 起映射行带来源）。
 *
 * 为什么单列一份、不并进 `CONTENT_DDL`：历史上每次 `CONTENT_DDL` 都代表当时的内容形状，
 * 把它往前面的迁移里加表会让「旧版本的库长什么样」失真。v9 之后新库与迁移都从这里建。
 *
 * 三列各司其职（详见 `core/search/tokenizer.ts`）：`seg` 词级、`chars` 逐字／子串、
 * `pinyin` 音节。`content=''` ＋ `contentless_delete=1`：
 *   · 不存正文列（100k 实测比 external content 省 41MB）；
 *   · 删除／更新直接按 rowid（SQLite ≥ 3.43；本仓 node:sqlite 3.53 实测可用）。
 *
 * `BlockFTSMap` 把 `块 id ＋ 来源` 映射到一个**稳定整数**：一块的可搜文本不止正文
 * （地址／标签／属性值／链接各一行），来源进主键才能一行一行独立维护；
 * `fts_rowid` 仍然全局唯一。不用 `Block.rowid` 当身份：隐式 rowid 在 VACUUM 下可能变。
 */
export const FTS_DDL = `
create virtual table if not exists ${DB_TABLES.blockFts} using fts5(
  seg,
  chars,
  pinyin,
  content='',
  contentless_delete=1
);
create table if not exists ${DB_TABLES.blockFtsMap} (
  block_id text not null,
  source text not null,
  fts_rowid integer not null unique,
  primary key (block_id, source)
);
`

/**
 * 子串索引的 DDL —— **v15 起的一张派生表**（只加表、不搬内容）。
 *
 * `tokenize='trigram'` 是 SQLite 内置的分词器：它把正文拆成三字滑窗，于是
 * `MATCH '"某个串"'` 就是**子串命中**（`LIKE '%…%'` 的语义，可以走索引）。
 * 词的召回（jieba／拼音）在 `BlockGram` 里不参与——那是 `BlockFTS` 的事，
 * 这张表只回答「库里有没有这一串」。
 *
 * **rowid 与 `BlockFTS` 的正文行相同**：同一批写入、同一批清除，块 → 正文行 rowid
 * 的映射（`BlockFTSMap.source='content'`）就是这张表的地址，不再存第二张映射。
 * 两字以下不能查（trigram 的固有形状），那一档读路径退回整库扫描。
 */
export const GRAM_DDL = `
create virtual table if not exists ${DB_TABLES.blockGram} using fts5(
  body,
  content='',
  contentless_delete=1,
  tokenize='trigram'
);
`

/**
 * 查询条件候选索引的 DDL —— **v39 起的一张派生表**。
 *
 * 与 `BlockFTS` 共用同一批 `BlockFTSMap` rowid：每段来源文本一行，列存**去重字符集合**
 * 与**去重拼音字母/bigram 集合**的 opaque token（见 `core/search/tokenizer.ts`）。
 * 它只服务 `{search}` 条件的候选收窄：查询词的所有字符或拼音字母集齐同处一行，
 * 即该词的任一字面/拼音/漏字命中必然落在候选里；判定仍归 matcher。
 * 独立成表而不是塞进 `BlockFTS` 列：不改变全局搜索的 BM25 文档长度与召回口径。
 */
export const CAND_DDL = `
create virtual table if not exists ${DB_TABLES.blockCand} using fts5(
  cand_chars,
  cand_pinyin,
  content='',
  contentless_delete=1
);
`

/**
 * 派生层的 DDL —— **v12 起的两张派生表 ＋ 属性值索引**（只加表/索引，不搬内容）。
 *
 * 为什么单列一份、不并进 `CONTENT_DDL`：同 `FTS_DDL` 的理由——`CONTENT_DDL` 代表
 * 内容形状，派生表只在 v12 及之后存在。旧目标版本的测试库／历史迁移因此保持各自形状。
 *
 * 三处形状口径：
 *   · `BlockIndex.path` 由 `parent`/`ord` 物化（定长段、段间 `/`），前缀查询＝子树、
 *     字典序＝先序；`root` 是顶层祖先（自己也可能是根）；`hidden=1` 表示自己或祖先被软删。
 *   · `BlockRelation` 按 `(from_id, to_id, kind)` 去重：它回答「谁指向谁」，不存计数与
 *     属性 id（那些仍从内容行算）。`from_root` 让反链按来源根聚合，不必回查 `BlockIndex`。
 *   · 两张表都可由内容全量重建（口径在 `core/storage/derived-rows.ts`），所以不设外键：
 *     写入顺序由重建/维护批次决定，悬空边与悬空块在派生层是**可重建的中间态**。
 */
export const DERIVED_DDL = `
create table if not exists ${DB_TABLES.blockIndex} (
  block text primary key,
  root text not null,
  path text not null,
  hidden integer
) without rowid;
create index if not exists idx_BlockIndex_path on ${DB_TABLES.blockIndex}(path);
create index if not exists idx_BlockIndex_root on ${DB_TABLES.blockIndex}(root);
create index if not exists idx_BlockIndex_hidden on ${DB_TABLES.blockIndex}(hidden) where hidden is not null;

create table if not exists ${DB_TABLES.blockRelation} (
  from_id text not null,
  to_id text not null,
  kind text not null,
  from_root text not null,
  count integer,
  primary key (from_id, to_id, kind)
) without rowid;
create index if not exists idx_BlockRelation_to on ${DB_TABLES.blockRelation}(to_id, kind);
create index if not exists idx_BlockRelation_from_root on ${DB_TABLES.blockRelation}(from_root);

create table if not exists ${DB_TABLES.blockDateRef} (
  from_id text not null,
  date text not null,
  primary key (from_id, date)
) without rowid;
create index if not exists idx_BlockDateRef_date on ${DB_TABLES.blockDateRef}(date);

create index if not exists idx_BlockProperty_name_value on ${DB_TABLES.property}(name, value);
`

// 一库只在投递首拍期间保留一批。PUT 与本机确认分属两次提交，断线后仍须能找回原格。
export const SYNC_BASELINE_DDL = `
create table if not exists ${DB_TABLES.syncBaselineBatch} (
  token text primary key,
  cells integer not null
);
create table if not exists ${DB_TABLES.syncBaselineCell} (
  cell_key text primary key,
  wall integer not null,
  counter integer not null,
  dev text not null,
  seq integer not null,
  value_hash text not null
) without rowid;
`

/**
 * 库级表（`settings`／`meta`）—— 与内容表分开：它们**换库不换形状**，
 * 从 v1 起就在这里（`workspace` 那张临时表才是 v1 的产物）。
 */
export const BASE_DDL = `
create table if not exists ${DB_TABLES.settings} (
  key text primary key,
  value text not null
);
create table if not exists ${DB_TABLES.meta} (
  key text primary key,
  value text not null
);
-- Asset metadata: one row per blob. The bytes live in the library's assets/ dir
-- (a library must stay copyable as a directory; hundreds of MB of binaries in one
-- SQLite file turn every sync into a whole-file conflict). Keeping bytes out of here
-- also gives us: files only ever grow, rows are written after the file lands, so
-- "every row has a file" always holds -- a DB rollback only ever leaves orphans,
-- never a broken reference.
-- OCR text lives on the asset row (not a second table): its lifetime is the row's,
-- deleting the blob takes the text with it. NULL = not computed yet, '' = computed
-- and genuinely empty, non-NULL text = computed. ocr_rev is the revision of the
-- whole f() pipeline; a mismatch means "stale, recompute".
create table if not exists ${DB_TABLES.assets} (
  hash text primary key,
  mime text not null,
  size integer not null,
  w integer,
  h integer,
  added_at integer not null,
  ocr_text text,
  ocr_rev integer
);
-- Sync bookkeeping: one row per received pack, holding the cursor vector that pack
-- was produced against. Merge asks "had the writer of this cell already seen that
-- one?" and the answer lives here. It is derived from packs and can be dropped --
-- losing it only turns sequential edits into reported conflicts, never data loss --
-- which is why it is not a content table.
create table if not exists ${DB_TABLES.syncPackCtx} (
  device_id text not null,
  seq integer not null,
  ctx_json text not null,
  primary key (device_id, seq)
);
-- Sync bookkeeping: this device's hybrid logical clock watermark. One row. Kept out
-- of meta because meta describes the library's shape, while this is the clock of the
-- sync layer -- the two have different lifetimes.
-- own_seq is the highest pack seq this device has written. A fresh engine must
-- resume from it: restarting from 1 would overwrite the other device's object
-- with the same name. It lives beside the clock because both are single-row
-- sync-layer state with the same lifetime.
create table if not exists ${DB_TABLES.syncClock} (
  id integer primary key check (id = 1),
  wall integer not null,
  counter integer not null,
  own_seq integer not null default 0
);
-- Sync bookkeeping: the last applied version of each cell. The model stores values
-- only (a tag list is just strings), so the sync layer has to remember which version
-- each cell currently is. Without it a local cell has no version to compare against
-- an incoming one, and merge either keeps local forever or picks by arrival order.
-- value_hash is the hash of the cell's current value. push uses it to skip
-- unchanged cells across restarts (the in-memory base dies with the engine).
create table if not exists ${DB_TABLES.syncCellVersion} (
  cell_key text primary key,
  wall integer not null,
  counter integer not null,
  dev text not null,
  seq integer not null,
  value_hash text
);
-- Carrier index: merge asks "which pack produced this cell's version?" for every
-- candidate cell, and pruning pack cursors asks "does any live cell still point at
-- this pack?". Both are (dev, seq) lookups; without this index they scan the whole
-- cell table (millions of rows at 1M blocks).
create index if not exists idx_sync_cell_version_carrier on ${DB_TABLES.syncCellVersion}(dev, seq);
${SYNC_BASELINE_DDL}
-- Sync read face: blocks touched since the last successful push. One row per block;
-- seq is the global mark order shared by one write batch. push reads this instead of
-- walking the whole library. Derived and droppable: losing it costs one full resend.
-- The cell addresses are not recorded here -- they come from the per-block prefix
-- range over sync_cell_version, so the write path never has to know cell encoding.
create table if not exists ${DB_TABLES.syncDirty} (
  block_id text primary key,
  seq integer not null,
  at integer not null
);
create index if not exists idx_sync_dirty_seq on ${DB_TABLES.syncDirty}(seq);
-- Single-row state for the read face: the dirty watermark, the full-scan switch and
-- cursor, and the bytes pushed since the last snapshot. dirty_all=1 asks for one
-- paged full pass (upgraded library, whole-library replace, remote generation change).
-- full_after is the resume point: null before start, '' before the first page,
-- the last block id after a page, or the pending first snapshot's name and digest.
create table if not exists ${DB_TABLES.syncState} (
  id integer primary key check (id = 1),
  dirty_seq integer not null default 0,
  dirty_all integer not null default 0,
  full_after text,
  full_start integer not null default 0,
  log_bytes integer not null default 0
);
insert or ignore into ${DB_TABLES.syncState} (id) values (1);
-- Snapshot increment: the top-level roots touched since the last successful snapshot.
-- One row per root (not per block): a snapshot rebuilds whole roots, and a hundred
-- edits inside one page still cost one row. Cleared only after the manifest lands.
create table if not exists ${DB_TABLES.syncSnapshotDirty} (
  root_id text primary key,
  at integer not null
);
-- Starting cursors: after applying a snapshot, pull must resume at the manifest's
-- cur, not at 0 (otherwise it replays every pack the snapshot already covers).
-- Kept apart from sync_pack_ctx: a synthetic pack row would pollute the causal table.
create table if not exists ${DB_TABLES.syncCursors} (
  device_id text primary key,
  seq integer not null
);
-- Purge tombstones: ids that were permanently deleted. Grow-only and never
-- overridden by any later write (the only semantics that cannot be LWW). Written
-- only for an explicit purge intent (emptying the trash), not for every
-- exist{purged} op -- undoing an insertion produces the same op but its id can be
-- redone. pushed=0 means the tombstone has not been sent in a pack yet.
create table if not exists ${DB_TABLES.syncPurged} (
  block_id text primary key,
  at integer not null,
  pushed integer not null default 0
);
create index if not exists idx_sync_purged_pending on ${DB_TABLES.syncPurged}(pushed) where pushed = 0;
-- Packs that carry tombstones. Truncation never deletes them: an offline device
-- learns purges from these packs, and truncation deliberately does not read pack
-- bodies (it trusts the snapshot's age). Snapshots list the same coordinates, so a
-- device that only reads manifests also knows which packs to keep.
create table if not exists ${DB_TABLES.syncPurgePack} (
  device_id text not null,
  seq integer not null,
  primary key (device_id, seq)
);
`

/**
 * 新建库的建表脚本。
 *
 * ⚠️ **不含 v1 的 `workspace` 表**：那是「一整份库 JSON 塞一行」的过渡形状。
 * 新建的库直接是 v2 —— 一个库里只有一种形状，迁移路径才不必同时应付两种。
 */
export const DDL = `${BASE_DDL}${CONTENT_DDL}`
