/**
 * **旧库形状 → 当前形状**的数据迁移表（一次性；不做长期兼容）。
 *
 * 形状变了就升版本；这一版值不值得写迁移由开发者判断——要迁移就在这张表加一步，
 * 把旧数据搬到当前形状（不写双读/兼容分支，之后读写只认当前形状）。
 * 迁移代码是 beta 期的兼容负担：**发布正式版时可整体删去**，平时确认不再支持某个旧版本
 * 也可把对应步骤连同只服务它的 DDL／测试整步删掉，`sqlite.ts` 的建库/开库路径不必动。
 *
 * 口径：`up` 只做 DDL／数据搬运，**不碰版本号**；版本号由 `openLibraryDb` 在同一事务里抬。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  DB_CONTENT_TABLES,
  DB_TABLES,
  META_KEYS,
} from '../../core/identity/library.ts'
import { normalizeAlias } from '../../core/identity/address-key.ts'
import { ordKeysForSiblings } from '../../core/storage/ord-keys.ts'
import { LIBRARY_ROOT_ID } from '../../core/library/library.ts'
import { entryParentsToDocs, folderBodyId } from '../../core/migrations/library-folders.ts'
import { derivedId } from '../../core/model/ids.ts'
import { ordBetween } from '../../core/model/order.ts'
import { mergeLegacyRefFlavor } from '../../core/migrations/ref-flavor-legacy.ts'
import { migrateContentHash } from '../../core/migrations/sync-content-hash.ts'
import { BASE_DDL, CAND_DDL, CONTENT_DDL, DDL, DERIVED_DDL, FTS_DDL, GRAM_DDL, SYNC_BASELINE_DDL } from './schema.ts'
import { writeMeta } from './meta.ts'

type Db = DatabaseSync

export interface Migration {
  to: number
  up: (db: Db) => void
}

export function contentTableBeforeMigration(version: number): string {
  return version === 1 ? 'workspace' : DB_TABLES.block
}

/**
 * 迁移表。
 *
 * **v1 → v2：丢掉整份 blob，建内容表**。这不是「旧数据迁移」，是**作废旧形状**：
 * 旧版本按「升一版即作废重 seed」的纪律走，但**也不许把用户的库变成打不开**——
 * 库的身份（`library.json`／`meta.library_id`）留着，只把内容清空，渲染层读到 `empty`
 * 就重新 seed。⇒ 用户看到的是「这个库重新变成空的」，而不是「这个库打不开了」。
 *
 * ⚠️ **之后的步骤按「能搬就搬」判**：形状能由旧数据完整推出时（v19 的 `left`→`ord`）
 * 一律保内容，只有「旧值读出来会静默变成另一个意思」才作废（如旧查询条件）。
 */
export const MIGRATIONS: Migration[] = [
  {
    to: 2,
    up: (db) => {
      db.exec(`drop table if exists ${contentTableBeforeMigration(1)}`)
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
      db.exec('drop table if exists op_log')
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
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
       * （`src/kernel/library/assets.ts`）—— 那正是「导入／修复」那条通用入口，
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
      db.exec('drop table if exists op_log')
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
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
      db.exec('drop table if exists op_log')
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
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
      db.exec('drop table if exists op_log')
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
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
      db.exec('drop table if exists op_log')
      db.exec(DDL)
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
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
      const ord = legacyOrdsFromLeftChains(old)
      db.exec(`alter table ${o} rename to ${o}_v18`)
      /**
       * 旧日志先删；v30 起 `DDL` 已不再建 `op_log`，这一步只清理存量旧表。
       */
      db.exec('drop table if exists op_log')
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
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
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
  {
    to: 20,
    up: (db) => {
      /**
       * **加同步簿记两张表**（`sync_pack_ctx`／`sync_clock`）。
       *
       * 只加表、不动内容，与 v9／v11／v12／v15 同类。两张表都由远端包与本地时钟
       * 推导、**可丢**（丢了只会让顺序编辑被误报成冲突，不会丢数据），所以它们
       * 既不需要回填，也不该在「作废重 seed」时被当成内容一起处理。
       */
      db.exec(DDL)
    },
  },
  {
    to: 21,
    up: (db) => {
      /**
       * **给两张同步表补列**。旧库的 `create table if not exists` 不会加列，
       * 所以这里显式 `alter table`；两列都可丢（丢了退回旧行为），不回填。
       * 先查列是否存在：按 target 造出来的旧库其实已经带新列，重复加会报 duplicate column。
       */
      const hasCol = (table: string, col: string): boolean =>
        (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some((r) => r.name === col)
      if (hasCol(DB_TABLES.syncClock, 'own_seq') === false) {
        db.exec(`alter table ${DB_TABLES.syncClock} add column own_seq integer not null default 0`)
      }
      if (hasCol(DB_TABLES.syncCellVersion, 'value_hash') === false) {
        db.exec(`alter table ${DB_TABLES.syncCellVersion} add column value_hash text`)
      }
    },
  },
  {
    to: 22,
    up: (db) => {
      /**
       * **加同步读面两张表**（`sync_dirty`／`sync_state`）。
       *
       * 只加表、不动内容，与 v9／v11／v12／v15／v20 同类。升级库置 `dirty_all=1`：
       * 下一次同步做一次分页全量，把「升级前就存在、但同步层没见过」的块补上；
       * `sync_cell_version` 里的哈希还在，所以全量读只会**上传真变过的格**。
       */
      db.exec(DDL)
      db.prepare(`update ${DB_TABLES.syncState} set dirty_all = 1, full_after = null where id = 1`).run()
    },
  },
  {
    to: 23,
    up: (db) => {
      /**
       * **加快照增量两张小表**（`sync_snapshot_dirty`／`sync_cursors`）。
       *
       * 只加表、不动内容；两张都是同步层推导物（丢了只退化成一次全量快照/重放）。
       * 升级库的第一份 v2 快照没有本地上一份 manifest，会全量构建——不需要置 `dirty_all`。
       */
      db.exec(BASE_DDL)
    },
  },
  {
    to: 24,
    up: (db) => {
      /**
       * **给 `sync_cell_version` 加 `(dev, seq)` 索引**。
       *
       * 只加索引、不动内容；索引可由表重建，可丢。它服务两条按 carrier 的查法：
       * 合并前惰性取包游标（`ctxsOf`），以及剪枝包游标时问「还有没有活格引用它」。
       */
      db.exec(BASE_DDL)
    },
  },
  {
    to: 25,
    up: (db) => {
      /**
       * **加 purge 墓碑两张表**（`sync_purged`／`sync_purge_pack`）。
       *
       * 只加表、不动内容；两张都是同步层推导物（丢了只退化成「对端留鬼影」，
       * 不影响任何内容行）。升级前已经发生的 purge 无法补发——信息在旧版本写入时
       * 就丢了，这一点如实登记在决策里。
       */
      db.exec(BASE_DDL)
    },
  },
  {
    to: 26,
    up: (db) => {
      /**
       * **资产行多两列**（`ocr_text`／`ocr_rev`）：图内文字是资产的派生来源，
       * 生命周期与资产行同构（删行带走文本）。只加列、不搬内容；`ocr_text` 为空
       * ＝「还没算」，缺格游标由此把整库图片补算一遍。
       *
       * 同时把全文索引打回 `pending`：索引面多了一路来源（`ocr`），存量库的
       * `fts_state='ready'` 会被继续相信，而新来源一行都还没有。做法与 v18 相同
       * （v18 加锚文本／文件名两路来源）：清空派生表、水位归零、状态落回 pending。
       * 内容与资产字节一个字节不动。
       */
      const hasCol = (table: string, col: string): boolean =>
        (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some((r) => r.name === col)
      if (!hasCol(DB_TABLES.assets, 'ocr_text')) {
        db.exec(`alter table ${DB_TABLES.assets} add column ocr_text text`)
      }
      if (!hasCol(DB_TABLES.assets, 'ocr_rev')) {
        db.exec(`alter table ${DB_TABLES.assets} add column ocr_rev integer`)
      }
      db.exec(`delete from ${DB_TABLES.blockFts}`)
      db.exec(`delete from ${DB_TABLES.blockGram}`)
      db.exec(`delete from ${DB_TABLES.blockFtsMap}`)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
    },
  },
  {
    to: 27,
    up: (db) => {
      /**
       * **日期引用派生表**（`BlockDateRef`）：日记流要把「被引用但还没写过的天」
       * 并入候选，不能靠扫工作集（会漏别页的引用）。表可从内容全量重建，
       * 升级库清空派生层并打回 `pending`，启动后由流式重建铺底。
       */
      db.exec(DERIVED_DDL)
      db.exec(`delete from ${DB_TABLES.blockIndex}`)
      db.exec(`delete from ${DB_TABLES.blockRelation}`)
      db.exec(`delete from ${DB_TABLES.blockDateRef}`)
      writeMeta(db, META_KEYS.derivedState, 'pending')
    },
  },
  {
    to: 28,
    up: () => {
      /**
       * **RefRun 扩展互斥可选风味 `'tag'`**（主动 Alt+Enter 的显式行内标签）。
       * 只扩内容 JSON 的合法值域：旧行里的 `flavor:'#'`／缺席原样合法且语义不变，
       * 不搬内容、不动派生表；版本号由开库事务抬到 28（迁移前已拍快照）。
       */
    },
  },
  {
    to: 29,
    up: () => {
      /**
       * **RefRun 再扩展互斥可选风味 `'obj'`**（`##` 默认 Enter 的显式实例胶囊引用）。
       * 同样是内容 JSON 合法值域扩展：旧行内容（含 `'#'`/`'tag'`/缺席）语义不变、零改写，
       * 不搬内容、不动派生表；版本号由开库事务抬到 29（迁移前已拍快照）。
       */
    },
  },
  {
    to: 30,
    up: (db) => {
      /**
       * **删掉 `op_log`**：零生产读者的只写历史（无限增长且每次落盘多一次写放大）。
       * 只删表并清掉它的水位键，内容与派生表原样保留。
       */
      db.exec('drop table if exists op_log')
      db.prepare(`delete from ${DB_TABLES.meta} where key = ?`).run('seq')
    },
  },
  {
    to: 31,
    up: (db) => {
      /**
       * **历史 `flavor:'#'` 显式合并**：标签类/普通目标 → `tag`，实例（有 `_tags` 行）→ `obj`。
       * 内容 JSON 改写需要读目标身份，所以先收两张 id 集再逐行改；关系边与检索行都跟着
       * 风味变，派生表和 FTS 打回 `pending` 重建；同步置 `dirty_all` 让对端也拿到新字节。
       */
      const tagClassIds = new Set(
        (db.prepare(`select block from ${DB_TABLES.list} where list = 'tag'`).all() as { block: string }[]).map(
          (r) => r.block,
        ),
      )
      const instanceIds = new Set(
        (
          db.prepare(`select distinct block from ${DB_TABLES.property} where name = '_tags'`).all() as {
            block: string
          }[]
        ).map((r) => r.block),
      )
      const rows = db.prepare(`select id, content from ${DB_TABLES.block}`).all() as { id: string; content: string }[]
      const update = db.prepare(`update ${DB_TABLES.block} set content = ? where id = ?`)
      for (const row of rows) {
        let content: unknown
        try {
          content = JSON.parse(row.content)
        } catch {
          continue
        }
        const merged = mergeLegacyRefFlavor(content, (id) => {
          if (tagClassIds.has(id)) return 'tag'
          if (instanceIds.has(id)) return 'obj'
          return 'page'
        })
        if (merged !== content) update.run(JSON.stringify(merged), row.id)
      }
      db.exec(`delete from ${DB_TABLES.blockIndex}`)
      db.exec(`delete from ${DB_TABLES.blockRelation}`)
      db.exec(`delete from ${DB_TABLES.blockDateRef}`)
      writeMeta(db, META_KEYS.derivedState, 'pending')
      db.exec(`delete from ${DB_TABLES.blockFts}`)
      db.exec(`delete from ${DB_TABLES.blockGram}`)
      db.exec(`delete from ${DB_TABLES.blockFtsMap}`)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
      db.prepare(`update ${DB_TABLES.syncState} set dirty_all = 1, full_after = null where id = 1`).run()
    },
  },
  {
    to: 32,
    up: () => {
      /**
       * **露面值域加 `doc`／`folder`**（资料库的文档与文件夹）。只扩合法值域：旧行零改写、
       * 派生表不动；版本号由开库事务抬到 32（迁移前已拍快照）。
       */
    },
  },
  {
    to: 33,
    up: (db) => {
      /**
       * **资料库只剩文档一种**：文件夹并进文档，没有正文的补一段空的；位置表的上级改指文档。
       * 一个文件夹都没有的库，派生表与检索不必重建。
       */
      const entries = (
        db.prepare(`select pos, value from ${DB_TABLES.property} where block = ? and name = '_docTree' order by pos`).all(LIBRARY_ROOT_ID) as {
          pos: number
          value: string
        }[]
      ).map((r) => ({ pos: r.pos, item: JSON.parse(r.value) as { id: string; ref: string; parent: string } }))
      const setEntry = db.prepare(`update ${DB_TABLES.property} set value = ? where block = ? and name = '_docTree' and pos = ?`)
      entryParentsToDocs(entries.map((e) => e.item)).forEach((item, i) => {
        if (item !== entries[i]!.item) setEntry.run(JSON.stringify(item), LIBRARY_ROOT_ID, entries[i]!.pos)
      })

      const folders = db
        .prepare(
          `select b.id, b.created, b.modified, exists (select 1 from ${DB_TABLES.block} k where k.parent = b.id) as filled
             from ${DB_TABLES.block} b join ${DB_TABLES.list} l on l.block = b.id where l.list = 'folder'`,
        )
        .all() as { id: string; created: number; modified: number; filled: number }[]
      const setProp = db.prepare(`insert or replace into ${DB_TABLES.property} (block, name, pos, multi, value) values (?, ?, 0, 0, ?)`)
      const addBody = db.prepare(`insert or ignore into ${DB_TABLES.block} (id, content, parent, ord, created, modified) values (?, '[]', ?, ?, ?, ?)`)
      for (const f of folders) {
        db.prepare(`insert or ignore into ${DB_TABLES.list} (block, list) values (?, 'doc')`).run(f.id)
        setProp.run(f.id, '_docMode', 'true')
        if (f.filled) continue
        addBody.run(folderBodyId(f.id), f.id, ordBetween(null, null), f.created, f.modified)
        setProp.run(folderBodyId(f.id), '_style', '"p"')
      }
      db.exec(`delete from ${DB_TABLES.list} where list = 'folder'`)
      if (folders.length > 0) {
        for (const table of [DB_TABLES.blockIndex, DB_TABLES.blockRelation, DB_TABLES.blockDateRef, DB_TABLES.blockFts, DB_TABLES.blockGram, DB_TABLES.blockFtsMap]) {
          db.exec(`delete from ${table}`)
        }
        writeMeta(db, META_KEYS.derivedState, 'pending')
        writeMeta(db, META_KEYS.ftsState, 'pending')
        writeMeta(db, META_KEYS.ftsRowidSeq, '0')
      }
      if (folders.length + entries.length > 0) db.prepare(`update ${DB_TABLES.syncState} set dirty_all = 1, full_after = null where id = 1`).run()
    },
  },
  // 闪卡只新增形状，旧行原样有效
  { to: 34, up: () => {} },
  // 图片遮挡、一块多卡、整块底色同理
  { to: 35, up: () => {} },
  { to: 36, up: () => {} },
  { to: 37, up: () => {} },
  {
    to: 38,
    up: (db) => {
      /** 旧显式露面（`_embed` 属性）→ 引用块：正文 ref run ＋ 位置上的 `_look`。 */
      const rows = db.prepare(`select block, value from ${DB_TABLES.property} where name = '_embed'`).all() as {
        block: string
        value: string
      }[]
      if (rows.length === 0) return
      const exists = db.prepare(`select 1 as hit from ${DB_TABLES.block} where id = ?`)
      const setContent = db.prepare(
        `update ${DB_TABLES.block} set content = ?, type = case when type = 'core/view-embed' then null else type end where id = ?`,
      )
      const delProp = db.prepare(`delete from ${DB_TABLES.property} where block = ? and name = ?`)
      const setProp = db.prepare(
        `insert or replace into ${DB_TABLES.property} (block, name, pos, multi, value) values (?, ?, 0, 0, ?)`,
      )
      for (const row of rows) {
        let raw: unknown
        try {
          raw = JSON.parse(row.value)
        } catch {
          continue
        }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const ref = raw as { block?: unknown; view?: unknown }
        if (typeof ref.block !== 'string' || ref.block === '') continue
        if (!exists.get(row.block)) continue
        const run = { id: derivedId('legacy-embed-ref', row.block), t: 'ref', to: ref.block }
        setContent.run(JSON.stringify([run]), row.block)
        delProp.run(row.block, '_embed')
        delProp.run(row.block, '_views')
        delProp.run(row.block, '_activeView')
        if (typeof ref.view === 'string' && ref.view !== '') setProp.run(row.block, '_look', JSON.stringify(ref.view))
        else delProp.run(row.block, '_look')
      }
      for (const table of [
        DB_TABLES.blockIndex,
        DB_TABLES.blockRelation,
        DB_TABLES.blockDateRef,
        DB_TABLES.blockFts,
        DB_TABLES.blockGram,
        DB_TABLES.blockFtsMap,
      ]) {
        db.exec(`delete from ${table}`)
      }
      writeMeta(db, META_KEYS.derivedState, 'pending')
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
      db.prepare(`update ${DB_TABLES.syncState} set dirty_all = 1, full_after = null where id = 1`).run()
    },
  },
  // v39 是条件原子收口的空位（未曾发布）；形状在 v40 一并落。
  { to: 39, up: () => {} },
  {
    to: 40,
    up: (db) => {
      /**
       * **条件候选索引**：新增 `BlockCand`（字符集合／拼音集合，rowid 与 `BlockFTS` 同址），
       * 供查询条件 `{search}` 直接编译成 FTS 候选，不再退化成全库装载。
       * 旧 FTS 行没有候选行 ⇒ 清空检索派生表并打回 pending，由重建按新 tokenizer 重铺。
       * 内容不动。
       */
      db.exec(CAND_DDL)
      if ((db.prepare(`select 1 as hit from sqlite_master where type = 'table' and name = ?`).get(DB_TABLES.blockCand))) {
        db.exec(`delete from ${DB_TABLES.blockCand}`)
      }
      db.exec(`delete from ${DB_TABLES.blockFts}`)
      db.exec(`delete from ${DB_TABLES.blockGram}`)
      db.exec(`delete from ${DB_TABLES.blockFtsMap}`)
      writeMeta(db, META_KEYS.ftsState, 'pending')
      writeMeta(db, META_KEYS.ftsRowidSeq, '0')
    },
  },
  {
    to: 41,
    up: (db) => {
      db.exec(SYNC_BASELINE_DDL)
      // CROSS JOIN 固定从簿记出发。无同步记录的库无需读正文，属性名中的 #content 也不能算正文格。
      const page = db.prepare(`
        select v.cell_key, v.value_hash, b.content, b.modified
        from ${DB_TABLES.syncCellVersion} v cross join ${DB_TABLES.block} b
          on b.id = substr(v.cell_key, 3, instr(v.cell_key, '#') - 3)
        where v.cell_key > ? and v.cell_key < 'b;' and v.value_hash is not null
          and substr(v.cell_key, instr(v.cell_key, '#')) = '#content'
        order by v.cell_key limit 128`)
      const update = db.prepare(`update ${DB_TABLES.syncCellVersion} set value_hash = ? where cell_key = ? and value_hash = ?`)
      let after = 'b:'
      for (;;) {
        const rows = page.all(after) as { cell_key: string; value_hash: string; content: string; modified: number }[]
        if (!rows.length) break
        for (const row of rows) {
          after = row.cell_key
          const hash = migrateContentHash(row.content, row.modified, row.value_hash)
          if (hash !== null) update.run(hash, row.cell_key, row.value_hash)
        }
      }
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
function legacyOrdsFromLeftChains(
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

