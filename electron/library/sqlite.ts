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
import { normalizeAlias } from '../../src/core/identity/address-key.ts'
import { ordKeysForSiblings } from '../../src/core/storage/ord-keys.ts'

export type Db = DatabaseSync

/** 一步迁移：把库从 `to - 1` 抬到 `to`。`up` 里只做 DDL／数据搬运，**不碰版本号**。 */
export interface Migration {
  to: number
  up: (db: Db) => void
}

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
const CONTENT_DDL = `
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
const FTS_DDL = `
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
const GRAM_DDL = `
create virtual table if not exists ${DB_TABLES.blockGram} using fts5(
  body,
  content='',
  contentless_delete=1,
  tokenize='trigram'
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
const DERIVED_DDL = `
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

create index if not exists idx_BlockProperty_name_value on ${DB_TABLES.property}(name, value);
`

/**
 * 库级表（`settings`／`meta`／`op_log`）—— 与内容表分开：它们**换库不换形状**，
 * 从 v1 起就在这里（`workspace` 那张临时表才是 v1 的产物）。
 */
const BASE_DDL = `
create table if not exists ${DB_TABLES.settings} (
  key text primary key,
  value text not null
);
create table if not exists ${DB_TABLES.meta} (
  key text primary key,
  value text not null
);
-- Change stream (append-only history). PK(device_id, seq) makes a resend idempotent
-- by construction: the same (device, seq) can only ever be one row.
-- Written in the SAME transaction as the content rows (see applyRowWrites): a batch
-- is one user action, so a half-batch would leave the log claiming something the
-- tables do not show. Full replacements (seed / switching libraries) do not write
-- here — they say "the library is now this", not "someone did something".
create table if not exists ${DB_TABLES.opLog} (
  device_id text not null,
  seq integer not null,
  at integer not null,
  op_json text not null,
  primary key (device_id, seq)
);
create index if not exists idx_op_log_at on ${DB_TABLES.opLog}(at);
-- Asset metadata: one row per blob. The bytes live in the library's assets/ dir
-- (a library must stay copyable as a directory; hundreds of MB of binaries in one
-- SQLite file turn every sync into a whole-file conflict). Keeping bytes out of here
-- also gives us: files only ever grow, rows are written after the file lands, so
-- "every row has a file" always holds -- a DB rollback only ever leaves orphans,
-- never a broken reference.
create table if not exists ${DB_TABLES.assets} (
  hash text primary key,
  mime text not null,
  size integer not null,
  w integer,
  h integer,
  added_at integer not null
);
`

/**
 * 新建库的建表脚本。
 *
 * ⚠️ **不含 v1 的 `workspace` 表**：那是「一整份库 JSON 塞一行」的过渡形状。
 * 新建的库直接是 v2 —— 一个库里只有一种形状，迁移路径才不必同时应付两种。
 */
const DDL = `${BASE_DDL}${CONTENT_DDL}`

/**
 * 迁移表。
 *
 * **v1 → v2：丢掉整份 blob，建内容表**。这不是「旧数据迁移」，是**作废旧形状**：
 * 原型不做映射/兼容分支（`WORKSPACE_VERSION` 那套「升一版即作废重 seed」的纪律同样适用），
 * 但**也不许把用户的库变成打不开**——库的身份（`library.json`／`meta.library_id`）留着，
 * 只把内容清空，渲染层读到 `empty` 就重新 seed。
 *
 * ⇒ 用户看到的是「这个库重新变成空的」，而不是「这个库打不开了」。
 */
export const MIGRATIONS: Migration[] = [
  {
    to: 2,
    up: (db) => {
      db.exec(`drop table if exists workspace`)
      db.exec(CONTENT_DDL)
    },
  },
  {
    to: 3,
    up: (db) => {
      /**
       * **日志即状态**：旧 `op_log` 里的 op 不完整（新块的正文/属性/出生时刻
       * 从来没写进去、`block.delete` 一个词两个意思）⇒ 那份历史不可重放。
       * 按原型纪律：丢掉旧内容与旧日志，渲染层重新 seed；不写搬数据的迁移。
       */
      for (const t of DB_CONTENT_TABLES) db.exec(`drop table if exists ${t}`)
      db.exec(`drop table if exists ${DB_TABLES.opLog}`)
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
    },
  },
  {
    to: 4,
    up: (db) => {
      /**
       * **资产元信息回到家（库）里**：只建表，不动内容。
       *
       * 旧形状把 `{mime,size,w,h}` 写在每份字节旁边的 `.json` 侧车里 —— 那是第二个
       * store，与正文没有事务关系。新形状一行一份字节，正文（同在这个库里）才是它的读者。
       *
       * 为什么这一步**不**像 v2/v3 那样丢内容：内容形状没变（`AssetRun` 的地址仍然是
       * hash），变的只是元信息住哪。旧资产由 `reindex()` 从目录重建行
       * （`electron/library/assets.ts`）—— 那正是「导入／修复」那条通用入口，
       * 顺手把它真跑一遍，等于免费验收。
       */
      db.exec(BASE_DDL)
    },
  },
  {
    to: 5,
    up: (db) => {
      /**
       * **查询条件换了形状**：`{todo}` 原子退场，三态改由属性条件表达
       * （`{prop:{id, eq:false|true}}` / `{exists:false}`）。
       *
       * 条件住在块的 `_query` 里，是**内容**，不是一张能单独改的表 ⇒ 旧条件读不出来时
       * 只会静默不命中（看起来像「这次真的没有结果」）。所以按原型纪律丢掉内容重 seed，
       * 不写「把 `{todo}` 翻译成 `{prop}`」的迁移分支。
       */
      for (const t of DB_CONTENT_TABLES) db.exec(`drop table if exists ${t}`)
      db.exec(`drop table if exists ${DB_TABLES.opLog}`)
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
    },
  },
  {
    to: 6,
    up: (db) => {
      /**
       * **查询条件换了形状**：`{journal:日期}` 范围原子退场，「在某一天下面」改由
       * `{up:{all:[{role:'journal'},{prop:{_date,eq}}]}}` 表达。
       *
       * 条件住在块的 `_query` 与设备的 `_mounts` 里，是**内容** ⇒ 旧条件读不出来时
       * 只会静默不命中（看起来像「这次真的没有结果」）。按原型纪律丢掉内容重 seed，
       * 不写「把旧原子翻译成新形状」的迁移分支。
       */
      for (const t of DB_CONTENT_TABLES) db.exec(`drop table if exists ${t}`)
      db.exec(`drop table if exists ${DB_TABLES.opLog}`)
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
    },
  },
  {
    to: 7,
    up: (db) => {
      /**
       * **挂载区只拥有本地查询**：`_mounts` 的 `kind` 从三态（derived／local／linked）
       * 收到两态（derived／local）。旧 linked 栏不是合法形状；留着会让整格 `_mounts`
       * 读不出来（连 local 栏一起静默消失）。按原型纪律丢掉内容重 seed，
       * 不写「把 linked 转成本地」的迁移分支。
       */
      for (const t of DB_CONTENT_TABLES) db.exec(`drop table if exists ${t}`)
      db.exec(`drop table if exists ${DB_TABLES.opLog}`)
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
    },
  },
  {
    to: 8,
    up: (db) => {
      /**
       * **查询范围收进方向轴**：`QuerySpec.scope` 退场，旧 `_query` 里的
       * `scope:'subtree'` 会被新读路径静默忽略 ⇒ 结果从「这一块之下」变成整库。
       * 条件住在内容里，不能只改一张表；按原型纪律丢掉内容重 seed。
       */
      for (const t of DB_CONTENT_TABLES) db.exec(`drop table if exists ${t}`)
      db.exec(`drop table if exists ${DB_TABLES.opLog}`)
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
    },
  },
  {
    to: 9,
    up: (db) => {
      /**
       * **全文检索只加表，不动内容**：这是第一次「不丢内容」的迁移。
       *
       * 索引由渲染层在开库后建（它才有 `plainText` 与分词器；主进程不认识块语义）。
       * `fts_state='pending'` 是给读路径的降级信号：建好之前搜索走扫描，
       * 而不是让用户看到「搜不到」（空索引与「真的没有」必须可区分）。
       */
      db.exec(FTS_DDL)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
    },
  },
  {
    to: 10,
    up: (db) => {
      /**
       * **索引行加了来源维度**（正文／地址／标签／属性／链接各一行）——只动派生表：
       * 两张索引表整个作废重建，内容表一行不碰，状态落回 `pending`，
       * 渲染层开库后按当前分词器全量重铺。索引丢得起，内容丢不起。
       */
      db.exec(`drop table if exists ${DB_TABLES.blockFts}`)
      db.exec(`drop table if exists ${DB_TABLES.blockFtsMap}`)
      db.exec(FTS_DDL)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
    },
  },
  {
    to: 11,
    up: (db) => {
      /**
       * **工作集目录的字段定义查询**：`kind is not null` 在 1M 行上是全表扫（实测约 0.1s；
       * 首帧 catalog 的大头）。只加部分索引、不动内容——可回退的纯增益迁移，
       * 也是 v9/v10 之后第三条「保内容」的迁移。
       */
      db.exec(`create index if not exists idx_Block_kind on ${DB_TABLES.block}(kind) where kind is not null`)
    },
  },
  {
    to: 12,
    up: (db) => {
      /**
       * **派生层回到 SQLite**：`BlockIndex`（root／path／hidden）与 `BlockRelation`
       * （引用／标签／归属／属性边）＋属性值索引。只加表/索引、不动内容。
       *
       * 表体由内容全量重建（渲染层认识块语义，主进程不认识），所以这里只落
       * `derived_state='pending'`：重建完成前读路径不许相信这两张表。
       */
      db.exec(DERIVED_DDL)
      writeMeta(db, META_KEYS.derivedState, 'pending')
    },
  },
  {
    to: 13,
    up: (db) => {
      /**
       * **关系行带上出现次数**：引用角标的全库总数要逐处计数（同一源块里的
       * 多次提及各算一处），而这条计数本来就在边提取的产出里——落一列，
       * 让「N 处引用」不再需要为每个目标回扫内容。派生表可整体重建，
       * 这一列跟着重建/维护批次走，不会成为第二份真相。
       */
      // 跨版迁移链（v7→v13）在 v12 步建表时已带这一列 ⇒ 按 pragma 判存在再加
      const cols = (db.prepare(`pragma table_info(${DB_TABLES.blockRelation})`).all() as { name: string }[]).map(
        (c) => c.name,
      )
      if (!cols.includes('count')) {
        db.exec(`alter table ${DB_TABLES.blockRelation} add column count integer`)
      }
    },
  },
  {
    to: 14,
    up: (db) => {
      /**
       * **位置行进入增量维护**：从这一版起 `BlockIndex` 的 root/path/hidden 跟着每次
       * 结构写更新，与 `BlockRelation` 同时进入「重建铺底＋增量跟随」。
       *
       * 旧库里的 `BlockIndex` 是上一次重建时刻的快照（之后的插入/移动/软删都没跟上），
       * 而那些改动不产生任何迁移可复算的痕迹 ⇒ 只能整表作废、打回 `pending`，让流式重建
       * 按内容重铺一轮。**清表而不是只改状态**：流式重建只 upsert，残留的旧行（例如
       * 早已清除的块）它不会删——「作废」必须是空的起点。
       *
       * 两张派生表共用一个状态键：它们的可信边界本来就同源（同一趟重建、同一批维护），
       * 拆成两个键只会让读侧多一处两表不同步的可能。
       */
      db.exec(`delete from ${DB_TABLES.blockIndex}`)
      db.exec(`delete from ${DB_TABLES.blockRelation}`)
      writeMeta(db, META_KEYS.derivedState, 'pending')
    },
  },
  {
    to: 15,
    up: (db) => {
      /**
       * **子串索引**（trigram）加入索引面。只加表、不动内容。
       *
       * 为什么连 `fts_state` 一起打回 `pending`：这张表的 rowid 与正文索引行**共享**，
       * 而老库里的正文行已经在盘上、却没有对应的子串行——两份索引不再同步，
       * 读路径不能相信它。索引是派生数据：清空重铺一轮（流式重建现在会把两张表
       * 一起写），内容一个字节不动。**清表而不是只改状态**：残留的旧行/旧 rowid
       * 会让新分配的 rowid 撞 `fts_rowid` 的 UNIQUE。
       */
      db.exec(GRAM_DDL)
      db.exec(`delete from ${DB_TABLES.blockFts}`)
      db.exec(`delete from ${DB_TABLES.blockFtsMap}`)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
    },
  },
  {
    to: 16,
    up: (db) => {
      /**
       * **地址的归一化键落成列**：`norm`（`normalizeAlias(name)`）。
       *
       * 为什么要它：名字的「同名」判据一直是归一化后的键（分段 trim、丢空段、大小写折叠），
       * 而落盘只有原样拼写。以前启动把整张地址表搬进内存、在 JS 里归一化建表；那条路
       * 的读成本随库线性长（大方量库上是启动的大头）。键落成列 + 索引之后，「这个名字归谁」
       * 是一次点查，不再需要全表。
       *
       * 原样拼写仍然是主键与显示来源（`_aliases` 只在表里住这一份，不能改写成归一化值：
       * 页/标签的显示名读的就是它）。
       *
       * 回填走一次性 UPDATE：2M 行实测约 2.1s，只在升级后第一次开库付一次。
       * 归一化函数是两进程共读的零依赖叶子，与渲染层建内存表用的是同一份实现
       * （自写一份 SQL 版 lower/trim 会在分段与大小写上分叉，正是这个键要防的事）。
       */
      const cols = (db.prepare(`pragma table_info(${DB_TABLES.alias})`).all() as { name: string }[]).map((c) => c.name)
      if (!cols.includes('norm')) db.exec(`alter table ${DB_TABLES.alias} add column norm text`)
      // 迁移用的临时函数：只在这条连接上注册，回填完就不再需要（索引建在普通列上）
      db.function('norm_alias', { deterministic: true }, (v: unknown) => (typeof v === 'string' ? normalizeAlias(v) : null))
      db.exec(`update ${DB_TABLES.alias} set norm = norm_alias(name) where norm is null`)
      db.exec(`create index if not exists idx_BlockAlias_norm on ${DB_TABLES.alias}(norm)`)
    },
  },
  {
    to: 17,
    up: (db) => {
      /**
       * **派生两表整表作废**：关系行的增量维护曾对「祖先链不完整」的可见源块
       * prune 而不 upsert —— 部分装载下新建／编辑的块，出向边清掉就再也补不回来
       * （反链栏在内存里看得到，引用角标读表却少数）；反向地，源块被清除后
       * 行若没跟上，角标又会多算已不可见的引用。
       *
       * 两类残留都不是「下次编辑会自愈」的形状：丢失的边没有触发者，多出的行没有删者。
       * 派生数据由内容全量重算 ⇒ 与 v14 同一条做法：清空两表、打回 `pending`，
       * 让流式重建按内容重铺一轮。**清表而不是只改状态**：流式重建只 upsert，
       * 多出来的旧行它不会删。
       */
      db.exec(`delete from ${DB_TABLES.blockIndex}`)
      db.exec(`delete from ${DB_TABLES.blockRelation}`)
      writeMeta(db, META_KEYS.derivedState, 'pending')
    },
  },
  {
    to: 18,
    up: (db) => {
      /**
       * **检索文档多两路来源**（锚文本／文件名）。表形状没变，旧索引却缺这两行；
       * 只改 `FTS_SOURCES` 不会让存量库重建——`fts_state='ready'` 会被继续相信，
       * 用户升级后仍然搜不到锚文本。
       *
       * 与 v10／v15 同一条做法：清空三张派生表（含子串索引，它的 rowid 与正文行
       * 同址）、rowid 水位归零、状态落回 `pending`。内容与派生层状态一个字节不动。
       */
      db.exec(`delete from ${DB_TABLES.blockFts}`)
      db.exec(`delete from ${DB_TABLES.blockGram}`)
      db.exec(`delete from ${DB_TABLES.blockFtsMap}`)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
    },
  },
  {
    to: 19,
    up: (db) => {
      /**
       * **兄弟序从 `left` 指针改成 `ord` 值**：`Block` 少一列、多一列。
       *
       * 这一刀**不丢内容**：`left` 链已经完整编码了每一层的顺序，折成 `ord` 是纯值搬运，
       * 与 v4/v9/v10/v16 同类（升级不该吞掉用户的块）。做法是先按旧的读法求出每层顺序，
       * 再重建 `Block`（去掉 `left`、加 `ord`），其余列与子表原样。
       *
       * 只有**派生层**作废：`BlockIndex.path` / `BlockRelation` / FTS 全是从内容重算的，
       * 旧行的 path 按旧序物化，不能与新 `ord` 共存 ⇒ 清空并打回 `pending`，由重建重铺。
       * `op_log` 也丢掉：里面的 op 仍带 `prev` 语义，留着会让历史与新落盘形状对不上。
       */
      const o = DB_TABLES.block
      const old = db.prepare(`select * from ${o}`).all() as {
        id: string
        content: string
        annos: string | null
        parent: string | null
        left: string | null
        created: number
        modified: number
        deleted: number | null
        display: string | null
        kind: string | null
        date: string | null
        query: string | null
        type: string | null
      }[]
      const ord = ordsFromLeftChains(old)
      db.exec(`alter table ${o} rename to ${o}_v18`)
      db.exec(DDL)
      const cols = ['id', 'content', 'annos', 'parent', 'ord', 'created', 'modified', 'deleted', 'display', 'kind', 'date', 'query', 'type']
      const insert = db.prepare(
        `insert into ${o} (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`,
      )
      for (const r of old) {
        insert.run(
          r.id,
          r.content,
          r.annos,
          r.parent,
          ord.get(r.id) ?? null,
          r.created,
          r.modified,
          r.deleted,
          r.display,
          r.kind,
          r.date,
          r.query,
          r.type,
        )
      }
      db.exec(`drop table ${o}_v18`)
      db.exec(`drop table if exists ${DB_TABLES.opLog}`)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run(META_KEYS.seq)
      db.exec(`delete from ${DB_TABLES.blockFts}`)
      db.exec(`delete from ${DB_TABLES.blockGram}`)
      db.exec(`delete from ${DB_TABLES.blockFtsMap}`)
      db.exec(`delete from ${DB_TABLES.blockIndex}`)
      db.exec(`delete from ${DB_TABLES.blockRelation}`)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
      writeMeta(db, META_KEYS.derivedState, 'pending')
    },
  },
]

/**
 * 把 v18 的「前兄弟指针」折成 `ord` 值。
 *
 * 顺序规则必须**逐字复刻旧的装载读法**（`left` 链 → `children` 的 `chainOrder`）：
 * 链头按 id 升序、悬空/自指/分叉的第二个也当链头、走不到的按 id 补在末尾。
 * 不能用 `created` 之类的时间序替代——链头之间本来就没有位置信息，旧界面看到的就是 id 序；
 * 换一种序会让升级后的库「顺序变了」，那是另一种损坏。
 */
function ordsFromLeftChains(
  rows: readonly { id: string; parent: string | null; left: string | null }[],
): Map<string, string> {
  const groups = new Map<string, { id: string; left: string | null }[]>()
  for (const r of rows) {
    const key = r.parent ?? '\u0000root'
    const list = groups.get(key)
    if (list) list.push(r)
    else groups.set(key, [r])
  }
  const out = new Map<string, string>()
  for (const list of groups.values()) {
    const known = new Set(list.map((r) => r.id))
    const next = new Map<string, string>()
    const heads: string[] = []
    for (const r of list) {
      if (r.left === null || !known.has(r.left) || r.left === r.id || next.has(r.left)) heads.push(r.id)
      else next.set(r.left, r.id)
    }
    heads.sort()
    const ordered: string[] = []
    const seen = new Set<string>()
    const walk = (start: string): void => {
      let cur: string | undefined = start
      while (cur !== undefined && !seen.has(cur)) {
        seen.add(cur)
        ordered.push(cur)
        cur = next.get(cur)
      }
    }
    for (const h of heads) walk(h)
    for (const id of [...known].sort()) if (!seen.has(id)) walk(id)
    const keys = ordKeysForSiblings(ordered.length)
    for (let i = 0; i < ordered.length; i++) out.set(ordered[i]!, keys[i]!)
  }
  return out
}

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
  /** 这一行命中来自哪个来源（正文／地址／标签／属性／链接；行按来源独立） */
  source: string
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

function runWrite(db: Db, w: RowWrite): number {
  const r = stmtOf(db, sqlOf(w)).run(...argsOf(w))
  const n = Number(r.changes)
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
    deviceId?: string
    oplog?: readonly { at: number; opJson: string }[]
    plans?: readonly DerivedPlan[]
  } = {},
): number {
  const plans = opts.plans ?? []
  if (writes.length === 0 && plans.length === 0) return 0
  let changed = 0
  inTransaction(db, () => {
    for (const w of writes) changed += runWrite(db, w)
    changed += applyDerivedPlans(db, plans)
    /**
     * **变更流与行写入同一个事务**：分开写会在崩溃时重号（幂等失效）或跳号
     * （对端水位出现空洞）。`appendLocalOps` 自己**不开**事务（它假定已在事务里），
     * 所以这里不能把两层事务套起来。
     */
    const oplog = opts.oplog ?? []
    if (oplog.length > 0 && opts.deviceId) appendLocalOpsInner(db, opts.deviceId, oplog)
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

export function readMeta(db: Db, key: string): string | undefined {
  const rows = db.prepare('select value from meta where key = ?').all(key) as { value: string }[]
  return rows[0]?.value
}

export function writeMeta(db: Db, key: string, value: string): void {
  db.prepare('insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(
    key,
    value,
  )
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
