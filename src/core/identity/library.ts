/**
 * 库的身份与注册表 —— **纯函数层**（零 DOM、零 Node、零存储）。
 *
 * 为什么单独一份而不是塞进 `storage/`：这一层要同时被**两个进程**读
 *   · 主进程：读/写 `app.json`、判 `library.json`、开库前算版本；
 *   · 渲染层：显示库名、判「这一屏是不是一个库」。
 * 放进 `storage/` 就等于主进程要 import 一个带存储实现的文件；放在 `core/` 顶层且**零依赖**，
 * 主进程才能只拿类型与判据（见 arch 断言的主进程准入白名单）。
 *
 * 三条形状口径：
 *   ① **库 id 是目录名**：32 位小写 hex，形状坏掉＝库打不开，所以生成端必须有单测；
 *   ② `library.json.id` 是**权威**，目录名只是默认值；三者不一致时不许静默择一；
 *   ③ 库的 schema 版本**只有一个判据**（`PRAGMA user_version`），偏大拒绝、偏小迁移。
 */

/* ------------------------------------------------------------ 形状常量（改一个＝旧库打不开） */

/** 库目录里内容真相的文件名。**不许改**：改了就是「所有已有库都找不到自己的数据」。 */
export const DB_FILE = 'qua.db'
/** 库目录的身份标记。它的职责只是「这目录像不像一个库」，不判数据能不能读。 */
export const MANIFEST_FILE = 'library.json'
/** 资产字节的目录（内容寻址：`<hash 前 2 位>/<hash>.<ext>`；元信息在 `qua.db` 的 `assets` 表）。 */
export const ASSETS_DIR = 'assets'
/** 迁移前快照。放在库目录里，因为「拷贝目录＝完整备份」要求它跟着走。 */
export const BACKUPS_DIR = 'backups'

/** `library.json.kind` 的固定值。别人的目录绝不能往里撒 `qua.db`。 */
export const LIBRARY_KIND = 'qua-library'
/** `library.json.format` 的当前值。它偏大＝这个库比我们新。 */
export const LIBRARY_FORMAT = 1

/** 帮助库可改名，示例内容的身份只认这个本地库 id。 */
export const HELP_LIBRARY_ID = '00000000000000000000000000000001'

/**
 * `qua.db` 的 schema 版本（`PRAGMA user_version`）。
 *
 * 这是**库的唯一 schema 版本**。`library.json.format` 判「是不是库」、
 * `app.json.version` 判「注册表怎么读」、`WORKSPACE_VERSION` 是当前过渡期的载荷版本 ——
 * 三者都不判「这份数据能不能读」，只有这一格判。
 *
 * 为什么是 8：v1 是过渡形状——`workspace` 表里一整份库 JSON，每次编辑整份覆盖写
 * （写成本随库体量线性增长）。v2 把块拆成 `Block`／`BlockProperty`／`BlockAlias`／`BlockList`
 * 四张表，一次编辑只写它动过的那几块的行。v3 是**日志即状态**：`op_log` 的 op 形状改成
 * 完整、可重放的格写入（`block.exist` 三态、genesis 带 `created`/内容），
 * 旧的 op 历史按「升版作废」的纪律丢掉。v4 让**资产元信息回到库里**
 * （`assets` 表；`assets/` 目录只留字节），并且启动不再扫目录 —— 那一步的重建
 * 是一次性的 `reindex()`。
 * v5 是**查询条件**的形状变了：`{todo}` 原子退场（三态改由属性条件表达），
 * 库里存的 `_query` 带着它就读不出来了。条件住在内容里 ⇒ 只能连内容一起作废重 seed。
 * v6 是 `{journal:日期}` 范围原子退场，改由 `{up:{all:[role,_date]}}` 表达；
 * v7 是挂载区从三态收到两态（linked 退场）；
 * v8 是 `QuerySpec.scope` 退场——旧 `scope` 会被新读路径静默忽略、从「这一块之下」
 * 悄悄变成整库，所以同样整份作废重 seed。
 * v9 是**全文检索的派生表**（`BlockFTS`／`BlockFTSMap`）：只加表、不搬内容，
 * 索引由渲染层在开库后按分词器全量重建。它也是**第一次不丢内容的迁移**——
 * 从这一版起，迁移前的快照失败必须中止迁移（迁移动的是不能再 seed 的真实内容）。
 * v10 给索引行加了**来源维度**（正文／地址／标签／属性／链接各一行）：两张派生表
 * 整个作废重建，内容一行不碰，状态落回 `pending`——派生数据丢得起，重建即可。
 * v11 给 `Block.kind` 加**部分索引**：工作集首帧要查字段定义（`kind is not null`），
 * 没有索引时是 1M 全表扫；只加索引、不动内容，是一次可回退的纯增益迁移。
 * v12 把**派生层放回 SQLite**：`BlockIndex`（root／path／hidden）与 `BlockRelation`
 * （引用／标签／归属／属性边）两张派生表，外加属性值索引。只加表／索引、不动内容；
 * 两张表都可由内容全量重建，状态落 `derived_state='pending'`，重建完成前读路径不许相信它们。
 * v13 给关系行加 `count`；v14 让位置行进入增量维护（派生两表整表作废回 `pending`）。
 * v15 加**子串索引** `BlockGram`（trigram FTS，rowid 与正文索引行相同）：只加表、
 * 不动内容；它的行由索引重建铺底，所以同样把 `fts_state` 打回 `pending`。
 * v16 给地址加**归一化键** `norm`（见 `address-key.ts`）：一次回填、一条索引，
 * 让「这个名字归谁」从「启动读全表」变成一次点查。
 * v17 派生两表整表作废：关系行的增量维护曾在「祖先链不完整的可见源块」上 prune
 * 却不 upsert（边永久丢失），源块清除后行也可能残留（角标多算）。内容不动，
 * 清空 `BlockIndex`／`BlockRelation` 落回 `pending`，由流式重建按内容重铺。
 * v18 检索文档多两路来源（锚文本／文件名）：索引行形状没变，但旧库里没有这两行。
 * 只作废派生索引（清 FTS／子串／映射，落回 `pending`），内容一个字节不动。
 * v19 兄弟序从 `left` 指针改成 `ord` 值（值搬运，不丢内容）。
 * v20 加**同步簿记**两张表（`sync_pack_ctx`／`sync_clock`）：只加表、不动内容。
 * 它们由远端包与本地时钟推导、可丢（丢了只会多报冲突），所以不参与内容迁移。
 * v21 给同步簿记补两列：`sync_clock.own_seq`（本设备已写出的最大包序号）与
 * `sync_cell_version.value_hash`（每格当前值的哈希）。它们让「引擎每轮新建后 seq 回到 1」
 * 与「重启后全量重发」两个静默错误不再发生：两者都是同步层自己的状态，可丢，
 * 丢了只退化成旧行为（重发/同名覆盖），不丢内容。
 * v22 加**同步读面**两张表（`sync_dirty`／`sync_state`）：写入侧在同事务里记「哪些块脏了」，
 * push 只读脏块、不再遍历整库；`sync_state.dirty_all` 是「需要一次分页全量」的开关
 * （升级库与整份替换都置 1）。两张表都是同步层的推导物：可丢、不进内容表；
 * 丢了最坏退化成「一次全量重发」，不丢内容。
 * v23 加快照增量两张小表：`sync_snapshot_dirty`（自上次成功快照以来变过的顶层 root）
 * 与 `sync_cursors`（bootstrap 从 manifest 的 `cur` 起，不重放被覆盖的旧包）。
 * 两张都是同步层推导物，可丢（丢了只退化成一次全量快照/重放），不丢内容。
 * v24 给 `sync_cell_version` 加 `(dev, seq)` 索引：包的**因果上下文**改成按 carrier
 * 惰性取（`ctxsOf`），剪枝包游标也按同一坐标问「有没有活格版本引用它」。
 * 只加索引、不动内容；索引由内容重建，可丢。
 * v25 加 **purge 墓碑两张表**（`sync_purged`／`sync_purge_pack`）：彻底删除成为库级事实，
 * 随包与快照清单传播；两张都是同步层推导物（丢了只退化成「对端留鬼影」的下线，
 * 不影响内容行）。只加表、不搬内容。
 * v26 给 `assets` 加 **OCR 两列**（`ocr_text`／`ocr_rev`）：图内文字是资产的派生来源，
 * 生命周期同资产行；`ocr_rev` 与当前不符 ＝ 待补算。索引面多一路来源（`ocr`），
 * 所以同时清空派生索引、状态落回 `pending`（与 v18 同一条做法）。内容不动。
 * v28 内容 JSON 的 `RefRun` 扩展互斥风味 `'tag'`（显式行内标签）：旧行只含 `'#'`/缺席，
 * 语义不变且无需改写；只抬版本（迁移步保留全部内容，不碰派生表）。
 * v29 内容 JSON 的 `RefRun` 再扩展互斥风味 `'obj'`（`##` 默认 Enter 的显式实例胶囊引用）：
 * 旧行内容仍合法、零改写；只抬版本，内容与派生表不动。
 * v30 删掉 `op_log`：它是零生产读者的只写历史，无限增长且每次落盘多一次写放大。
 * 新库不再建表；旧库由迁移删表并清 `meta.seq`；内容与派生表不动。
 * v31 历史 `flavor:'#'` 显式合并（标签类/普通目标 → `tag`，实例目标 → `obj`）；
 * 内容行改写，派生/检索表打回 `pending`。
 * v32 露面（`BlockList.list`）值域加 `doc`／`folder`（资料库的文档与文件夹）：旧行零改写，只抬版本，
 * 好让旧版本拒绝打开，而不是读成坏块。
 * v33 资料库只剩文档一种：`folder` 露面并进 `doc`（补一段空正文）；位置表 `_docTree` 的上级
 * 由「上级那一行」改指「上级那一篇」，同一篇放在几处时下面的东西才一致。
 * v34 闪卡：正文多 `card` run 与 `cloze` 格，属性多 `_reviews`／`_cards`。旧内容零改写；抬版只为
 * 让旧程序拒绝打开（它会把不认识的 run 判成坏数据）。
 * v35 图片遮挡：属性多 `_masks`／`_quiz`。旧内容零改写，只抬版本。
 * v36 一块多卡：属性多 `_asks`，`_quiz` 多一格 `each`。旧内容零改写，只抬版本。
 * v37 整块底色：属性多 `_fill`。旧内容零改写，只抬版本。
 * v38 露面统一为引用块：旧显式露面行（`_embed` 属性 ＋ `core/view-embed` 类型）搬成
 *     正文 ref run ＋ `_look`；派生/检索表打回 pending。
 * v40 条件候选索引：新增派生表 `BlockCand`（字符集合与拼音集合，rowid 与 `BlockFTS` 同址）；
 *     旧库没有这一表 ⇒ 清空检索派生表并打回 pending，重建后按新分词器铺底。
 * v41 同步正文格按 runs 记账，仅转换仍与旧账相符的正文。首拍待确认的格单独暂存，重启后仍能补发编辑。
 *
 * **不做旧数据兼容**：是否写迁移由开发者按数据代价判断；写了的话 `judgeDbVersion` 判到
 * `migrate` 时按 `MIGRATIONS` 搬到当前形状，之后读写只认当前形状、不留双读分支；
 * 迁移步骤集中隔离，发布正式版时可整体删去。
 * `user_version` 只增不减。
 */
export const DB_SCHEMA_VERSION = 41

/**
 * **库同步协议的 schema**（包与快照 manifest 的 `schema` 字段）。
 *
 * 与 DB schema 分开：库结构没变但同步格域／值域变化（`l:` 库编排格；行内 `flavor:'tag'`／`'obj'`）
 * 也要 bump，这样新客户端能拒绝比自己新的远端包／清单，而不是静默丢掉不认识的格。
 */
export const SYNC_SCHEMA_VERSION = 36

/**
 * **派生路径的编码版本**（落 `meta.derived_path_version`）。
 *
 * 重建与增量维护共用一套段编码；口径变了（最近一次：顶层根的段从「每根各自从段 1
 * 开始」改成「按文档序整层唯一」），存量 `BlockIndex.path` 整体作废——即使
 * `derived_state` 还是 `ready`，也不能按 `path` 分页/取窗。启动时版本不符 ⇒ 重建一次。
 *
 * v2：早期增量维护会跳过「父块未装进工作集」的同步落点，存量表可能缺行而仍写着
 * `ready`。v2 让这些库在升级后重建一次；之后的漏行由写入侧 `incomplete` 标 pending 兜底。
 *
 * 为什么不塞进 `DB_SCHEMA_VERSION`：这张表是派生数据、能由内容重算，不是内容形状迁移
 * （清状态重建一次即可）；把重建挂到内容迁移上会让开库变成一次同步大计算。
 */
export const DERIVED_PATH_VERSION = '2'

/** `meta` 表里被代码解释的键（其余键归将来，不在这里登记）。 */
export const META_KEYS = {
  /** 库的身份：必须与 `library.json.id` 一致（不一致＝这个目录是副本） */
  libraryId: 'library_id',
  /** 这台机器在这个库中心的停点（块 id）。本机事实：落点在本库 meta（随库隔离），不随同步 */
  activeId: 'active_id',
  /** 上一次落盘时刻（墙钟毫秒）。只给人看（诊断面／「改到哪了」） */
  savedAt: 'saved_at',
  /**
   * 全文索引的构建状态：`pending`／`building`／`ready`。
   *
   * 它是**派生表的状态**，不是内容：丢了／坏了都能全量重建。
   * 查询只在 `ready` 时走 FTS，否则降级扫描（用户不会因为索引没建完就搜不到东西）。
   */
  ftsState: 'fts_state',
  /** 下一个可分配的 FTS rowid（单调递增；不复用 `Block.rowid`） */
  ftsRowidSeq: 'fts_rowid_seq',
  /** 建索引时用的分词器版本；与当前版本不一致 ⇒ 旧索引作废、全量重建 */
  ftsTokenizer: 'fts_tokenizer',
  /**
   * 派生层（`BlockIndex`／`BlockRelation`）的构建状态：`pending`／`ready`。
   *
   * 与 `fts_state` 同一条纪律：它描述的是**派生表能不能信**，不是内容。
   * 建库／整份替换／迁移都落 `pending`；全量重建与内容写在同一事务里落 `ready`。
   * 之后的位置行／关系边随内容写增量维护，不再靠「过期」兜底——
   * 读路径只在 `ready` 时消费它们（另有 `derivedPathVersion` 管段编码口径）。
   */
  derivedState: 'derived_state',
  /**
   * **派生路径的编码版本**：与 `DERIVED_PATH_VERSION` 不符 ⇒ 已铺好的 `path` 不可信
   * （段编码/顶层段分配口径变过），启动时整库重建一次。
   *
   * 它比 `derived_state` 窄：状态回答「表铺过没有」，版本回答「铺出来的 path 还按不按
   * 现在的口径排」。候选流按 `path > cursor` 翻页，只有两者都成立才不会跳行。
   */
  derivedPathVersion: 'derived_path_version',
} as const

/**
 * 内容表的**名字**（主进程建表与通用 SQL 用；编码语义在 `core/storage/db-rows.ts`）。
 *
 * 为什么表名住这里：主进程要建表、要按表名拼 SQL，而它**不许 import 块语义**
 * （白名单只放零依赖的 `core/library.ts` 与纯类型的 core）。表名是「库的形状」，
 * 与 `DB_FILE`／`MANIFEST_FILE` 同一类事实，所以和它们放一处。
 */
export const DB_TABLES = {
  /** 块：一行一块（`content`／`annos` ＋ 落库编码的 `parent`／`ord`） */
  block: 'Block',
  /** 属性：一格一行（有序字符串列表拆成多行 ＋ `pos`） */
  property: 'BlockProperty',
  /** 地址：一块 0..N 行，`pos` 有序，首个是主名 */
  alias: 'BlockAlias',
  /** 露面：一块 0..N 行（page／tag），PK 保证不重复 */
  list: 'BlockList',
  /** 库级两格（`active_id`／`saved_at`）＋ 身份与序号水位 */
  meta: 'meta',
  /** 每库设置（窗口 bounds／槽布局／折叠态这类视图状态） */
  settings: 'settings',
  /**
   * **同步簿记：每个收到的远端包一行游标向量**（`PK(device_id, seq)`）。
   *
   * 为什么必须落库而不是放内存：合并判「谁被谁看到」要读它（`merge.ts` 的 `ctxOf`），
   * 而合并发生在**每次开库之后**——只在内存里的话，重启后所有历史包都变成「没看到」，
   * 于是每个顺序编辑都被误报成冲突。
   *
   * 为什么是**一行一个包**而不是一格一个向量：每格存因果向量是 O(格数 × 设备数)，
   * 1M 块会爆；包级是唯一可行的中间点（同一包里所有格共享同一个 `cur`，
   * 前提是「收到远端包先 flush 本地包」这条纪律）。
   *
   * 为什么它不是内容表：它由远端包推导，**可丢**（丢了只会多报冲突，不会丢数据），
   * 所以不进 `DB_CONTENT_TABLES`，换库时跟着清。
   */
  syncPackCtx: 'sync_pack_ctx',
  /**
   * **同步簿记：本设备的 HLC 水位**（单行）。
   *
   * 不塞进 `meta`：`meta` 的键是「库的形状」类事实（`library_id`／`seq`／索引状态），
   * 而 HLC 是**同步层的时钟状态**，寿命与同步同长。放一起会让「换同步后端」时
   * 分不清哪些键该重置。
   */
  syncClock: 'sync_clock',
  /**
   * **同步簿记：每格的最后应用版本**（`cell_key` 主键）。
   *
   * 模型不存 HLC（`props._tags` 只是值），而合并要判「本地这一格 vs 远端那一格谁新」。
   * ⇒ 版本只能由同步层自己记：每次应用一个格，记下它的版本。
   *
   * 不记的后果很具体：本地格没有版本 ⇒ 只能当成「与远端同版本」⇒ 要么本地永远赢
   * （远端改动进不来），要么按到达顺序随机。这不是可选的一格。
   *
   * 可丢（丢了只会让远端改动被当成更新，方向正确）；所以它不进内容表。
   */
  syncCellVersion: 'sync_cell_version',
  /** 首拍在途批次和格不进入正式簿记，确认或切换远端后清空。 */
  syncBaselineBatch: 'sync_baseline_batch',
  syncBaselineCell: 'sync_baseline_cell',
  /**
   * **同步读面：自上次 push 以来变过的块**（`block_id` 主键）。
   *
   * 一行一块，`seq` 是全局标记序（同一批写共用一个）。push 读它决定「这一轮考察谁」，
   * 成功写回时按水位删。它是同步层的推导物：丢了最坏退化成一次全量重发。
   *
   * 为什么粒度是块不是格：格是块行＋属性＋地址＋露面＋落点的纯函数，块脏了整块重算，
   * 块内再靠 `sync_cell_version` 的哈希差集挑出真正变了的格——写路径不需要知道格编码。
   */
  syncDirty: 'sync_dirty',
  /**
   * **同步读面的单行状态**：脏标记水位、全量开关与游标、自上次快照以来的包字节数。
   *
   * `dirty_all=1` ⇒ 需要一次分页全量（升级库、整份替换、远端世代切换）。
   * `full_after` 存全量分页位置或待确认的首拍断点。
   */
  syncState: 'sync_state',
  /**
   * **快照增量：自上次成功快照以来变过的顶层 root**（`root_id` 主键）。
   *
   * 与 `sync_dirty` 分开：后者按 push 的 ack 清，前者只有快照成功后才清。
   * 快照按 root 复用页；一个 root 一行，N 次编辑也只占一行。
   */
  syncSnapshotDirty: 'sync_snapshot_dirty',
  /**
   * **起始游标**：bootstrap 从 manifest 的 `cur` 起，不重放被快照覆盖的旧包。
   *
   * 与 `sync_pack_ctx` 分开：后者是「每个包看到了什么」，这里是「我已经看到到哪」；
   * 合成包行会把一个不存在的包塞进因果表，反而污染合并。
   */
  syncCursors: 'sync_cursors',
  /**
   * **purge 墓碑**（`block_id` 主键）：彻底删除的 id 集合，只增、永不复活。
   *
   * 为什么它是库级事实而不是本地动作：`exist` 是 LWW 寄存器，后来的 `present` 会翻案；
   * 而 purge 必须不可翻案。它也不能由「所有 `exist{purged}` op」反推——撤销一次插入
   * 也产同一种 op，但那个 id 可重做。写入源只有**明确的 purge 意图**（`purgeTrash`
   * 与远端包里的 `purged`）。`pushed=0` ＝ 还没随包发出去。
   */
  syncPurged: 'sync_purged',
  /**
   * **含墓碑的包坐标**（`PK(device_id, seq)`）：截断时这些包永不删除。
   *
   * 为什么需要记：截断按 429 的要求**不读包体**（只信快照年龄），所以不能现场查
   * 「这个包有没有 purged」。而离线设备补墓碑靠的正是 purge 包；快照清单也带这一列，
   * 于是读清单的设备与写过包的设备都不会误删它。
   */
  syncPurgePack: 'sync_purge_pack',
  /**
   * 资产元信息：一行一份字节（`hash` 是主键，也是正文里引用的地址）。
   *
   * 为什么是**库级**表（不放内容表那一组）：内容表在「换库／重 seed」时整份清掉，
   * 而资产行描述的是**盘上的字节**，不该被一次内容替换连坐。
   */
  assets: 'assets',
  /**
   * 全文索引（FTS5 contentless）：派生表，不是第二真相。除全局搜索三列外，还带
   * 两列查询条件候选 token（字符集合／拼音字母集合）。
   *
   * 内容重建得出来，索引就重建得出来。
   * `contentless_delete=1` 让删除／更新可以直接按 rowid 做（不需要回读旧 token）。
   */
  blockFts: 'BlockFTS',
  /** 块 id ↔ 稳定 FTS rowid（不用 `Block.rowid`：隐式 rowid 在 VACUUM 下可能变） */
  blockFtsMap: 'BlockFTSMap',
  /** 查询条件候选索引（字符集合／拼音集合；rowid 与 `BlockFTS` 同址，见 `CAND_DDL`） */
  blockCand: 'BlockCand',
  /**
   * **子串索引**（FTS5 trigram，contentless）：正文投影的三字滑窗，回答
   * 「库里有没有这个串」。派生表，不是第二真相。
   *
   * rowid **与 `BlockFTS` 的正文行相同**：两块索引由同一批写入、同一批清除，于是
   * 「块 → 正文行 rowid」这一格映射（`BlockFTSMap` 的 content 行）同时也就是子串索引
   * 的地址，不必再存第二张映射表。
   */
  blockGram: 'BlockGram',
  /**
   * 派生位置表（`block` 主键 → `root`／`path`／`hidden`）：派生表，不是第二真相。
   *
   * `root`／`path` 由 `parent`／`ord` 物化（SQL 排序、子树前缀、分页都要它），
   * `hidden` 由「自己或祖先被软删」派生。可从内容全量重建，重建口径在
   * `core/storage/derived-rows.ts`。
   */
  blockIndex: 'BlockIndex',
  /**
   * 派生的关系边（`from_id`／`to_id`／`kind`／`from_root`）：派生表，不是第二真相。
   *
   * 边的语义只有一份（`core/relations/relations.ts`）；这张表只是把它放进 SQL，
   * 供反链／标签成员／属性引用按 kind 查，不再在渲染层重建全库 `Index`。
   */
  blockRelation: 'BlockRelation',
  /**
   * 派生的日期引用（`from_id` → `date`）：派生表，不是第二真相。
   *
   * 只收「指向该天确定性 id」的 `RefRun.date`（判据在 `core/identity/journal.ts`）。
   * 日记流成员＝写过的天 ∪ 被引用但还没物化的天；这张表让后者在全库索引上回答，
   * 不必扫装载进来的工作集，也不必解析整份 `Block.content`。
   */
  blockDateRef: 'BlockDateRef',
} as const

/** 内容表（**装载时整份读、换库时整份清**的那四张） */
export const DB_CONTENT_TABLES = [DB_TABLES.block, DB_TABLES.property, DB_TABLES.alias, DB_TABLES.list] as const

/* ------------------------------------------------------------ id */

const HEX32 = /^[0-9a-f]{32}$/

/** 48 位时间戳只能**取模**，不能用位与：掩码会被 ToInt32 收成 `-1`（见 `ids.ts` 的同一条教训） */
const TS_MOD = 0x1000000000000

function hex32(now: number, version: number, seq: number): string {
  const ts = Math.floor(now) % TS_MOD
  const rnd = new Uint8Array(8)
  for (let i = 0; i < 8; i++) rnd[i] = Math.floor(Math.random() * 256)
  const pad = (n: number, w: number): string => n.toString(16).padStart(w, '0')
  return (
    pad(ts, 12) +
    pad((version << 12) | seq, 4) +
    pad(0x8000 | (((rnd[0]! << 8) | rnd[1]!) & 0x3fff), 4) +
    Array.from(rnd.slice(2), (b) => pad(b, 2)).join('')
  )
}

let librarySeq = 0
let deviceSeq = 0

/**
 * 一个新的库 id。
 *
 * 为什么**不复用** `uuidv7Hex`：块 id 的判据会跟着块 id 的演化走（118 就是一次演化），
 * 而库 id 是**目录名** —— 它的判据一旦跟着块 id 变，用户库就会在某次重构后「路径失效」。
 * 两个判据同形但**分开**，各自有单测。
 *
 * 同一毫秒连续调用靠 `seq` 区分：目录同名就是两个库撞一个目录。
 */
export function libraryId(now: number = Date.now()): string {
  librarySeq = (librarySeq + 1) & 0x0fff
  return hex32(now, 7, librarySeq)
}

/** 一个设备 id。与库 id 同形、**独立判据**（理由同上：它落 `app.json`，与库目录无关）。 */
export function deviceId(now: number = Date.now()): string {
  deviceSeq = (deviceSeq + 1) & 0x0fff
  return hex32(now, 7, deviceSeq)
}

let logicalSeq = 0

/**
 * 一个**逻辑库 id**：同一个库在所有机器上的身份。
 *
 * 为什么不能复用 `libraryId()`：那是**本机目录**的身份——新机器用恢复码「加入」
 * 时是另一个目录、另一个 id；只有整目录拷贝才相同。拿它当跨机身份，换台机器就断。
 *
 * 也不复用 `deviceId()`：设备是「谁在写」，库是「写的是哪个」。
 *
 * 它住在本机库设置里，并随同步写进桶内那份加密 meta：加入的机器从桶里**取**
 * 而不是自己生成——否则同一个库会分发到不同身份上。判据独立，因为将来它要进
 * 链接（`qua://<库 id>/<块 id>`），改动面比目录名大。
 */
export function logicalLibraryId(now: number = Date.now()): string {
  logicalSeq = (logicalSeq + 1) & 0x0fff
  return hex32(now, 7, logicalSeq)
}

export function isLibraryId(v: unknown): v is string {
  return typeof v === 'string' && HEX32.test(v)
}

export function isDeviceId(v: unknown): v is string {
  return typeof v === 'string' && HEX32.test(v)
}

/** 逻辑库 id 的判据（与上面两个同形但分开；将来链接参数会按它收） */
export function isLogicalLibraryId(v: unknown): v is string {
  return typeof v === 'string' && HEX32.test(v)
}

/* ------------------------------------------------------------ 目录名与路径容量 */

/**
 * 资产文件名的最长后缀（`extOf` 的投影：webp/avif/epub/webm 都是 4）。
 * 路径容量按它算最坏情况；`extOf` 新增更长后缀时，路径测试会红。
 */
export const ASSET_EXT_MAX_LEN = 4

/** 最深后缀的长度：`/<assets目录>/<2 位桶>/<64 位 hash>.<最长后缀>`（全 ASCII，字符数即字节数） */
export const LIBRARY_PATH_SUFFIX_LEN =
  1 + ASSETS_DIR.length + 1 + 2 + 1 + 64 + 1 + ASSET_EXT_MAX_LEN

/**
 * 「紧」区的宽度：还装得下，但经不起一次「拷进备份文件夹」。
 * 一层包装目录名的典型长度；取错的后果只是提示档位错位（软后果），不会误拦创建。
 */
export const PATH_WRAP_MARGIN = 32

export type PathZone = 'ok' | 'tight' | 'too-deep'

export interface PathAssessment {
  zone: PathZone
  /** 库目录全路径 + 最深资产后缀，按平台单位量（见 measurePathLen） */
  used: number
  limit: number
  margin: number
}

function utf8Len(s: string): number {
  let n = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
  }
  return n
}

/**
 * 路径长度的**平台单位**：Windows 按 UTF-16 码元（与 JS `.length` 同口径，260 上限可直接比），
 * 其余按 UTF-8 字节（macOS/Linux 的 PATH_MAX 口径）。同一个中文字符在两边量出的数不同，
 * 这是两种文件系统的事实，不是换算偏好。
 */
function measurePathLen(path: string, platform: string): number {
  return platform === 'win32' ? path.length : utf8Len(path)
}

function defaultPathLimit(platform: string): number {
  if (platform === 'win32') return 260
  if (platform === 'darwin') return 1024
  return 4096
}

/**
 * 一个库目录**放不放得下最深的那份资产**——路径容量的唯一判据，创建/加入/列表三处共用。
 * 只看目录全长 + 固定后缀：资产是最深的一类文件（快照与 wal 都比它浅），它不爆、其余必不爆。
 * `limitOverride` 只给测试注入别的平台上限，生产不传。
 */
export function assessLibraryPath(dir: string, platform: string, limitOverride?: number): PathAssessment {
  const clean = dir.replace(/[\\/]+$/, '')
  const limit = limitOverride ?? defaultPathLimit(platform)
  const used = measurePathLen(clean, platform) + LIBRARY_PATH_SUFFIX_LEN
  const margin = limit - used
  return { zone: margin < 0 ? 'too-deep' : margin < PATH_WRAP_MARGIN ? 'tight' : 'ok', used, limit, margin }
}

/** 目录名里可读部分的长度上限（**字节**）：中文名 3 字节一字，按字符截断会在字节口径下超界 */
export const LIBRARY_DIR_SLUG_MAX_BYTES = 24

/**
 * 新建库的**目录名**：出生时的人话名 + id 尾缀。
 *
 * 为什么是这个形状：目录名有两位读者——应用要唯一（id 尾缀），人在应用外打开文件夹时要能认出
 * 是哪个库（人话名）。只用 id 是把后一位读者丢了。
 *
 * ⚠️ **改名不改目录**（登记的代价）：slug 只在创建时算一次，之后 `entry.path` 是 placement 的记录。
 *    让改名跟随目录，要动的是「已打开的会话指向哪」整条链，不值得为一个名字付这个价。
 */
export function libraryDirName(name: string, id: string, suffixLen = 6): string {
  let slug = name
    .trim()
    .replace(/[\s/\\:*?"<>|\u0000-\u001f\u007f]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '')
  // 字节截断不切断多字节字符
  let bytes = 0
  let cut = ''
  for (const ch of slug) {
    const b = utf8Len(ch)
    if (bytes + b > LIBRARY_DIR_SLUG_MAX_BYTES) break
    bytes += b
    cut += ch
  }
  slug = cut.replace(/[-.]+$/, '')
  if (slug === '') slug = 'library'
  return `${slug}-${id.slice(-suffixLen)}`
}

/* ------------------------------------------------------------ library.json */

export interface LibraryManifest {
  kind: typeof LIBRARY_KIND
  format: number
  id: string
}

export type ManifestResult =
  | { status: 'ok'; manifest: LibraryManifest }
  /** 这个目录里没有 `library.json` ＝ 它不是 Qua 库（不许往里撒 `qua.db`） */
  | { status: 'missing' }
  /** 有文件但读不懂：别人的 `kind`、偏大的 `format`、坏掉的 `id` */
  | { status: 'corrupt'; reason: 'parse' | 'kind' | 'format' | 'id' }

export function parseManifest(raw: string | null): ManifestResult {
  if (raw === null) return { status: 'missing' }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { status: 'corrupt', reason: 'parse' }
  }
  if (!value || typeof value !== 'object') return { status: 'corrupt', reason: 'parse' }
  const m = value as Partial<LibraryManifest>
  if (m.kind !== LIBRARY_KIND) return { status: 'corrupt', reason: 'kind' }
  if (typeof m.format !== 'number' || !Number.isInteger(m.format) || m.format < 1) {
    return { status: 'corrupt', reason: 'format' }
  }
  if (m.format > LIBRARY_FORMAT) return { status: 'corrupt', reason: 'format' }
  if (!isLibraryId(m.id)) return { status: 'corrupt', reason: 'id' }
  return { status: 'ok', manifest: { kind: LIBRARY_KIND, format: m.format, id: m.id } }
}

export function serializeManifest(id: string): string {
  const manifest: LibraryManifest = { kind: LIBRARY_KIND, format: LIBRARY_FORMAT, id }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/* ------------------------------------------------------------ app.json 注册表 */

/** 一条库记录。`path` 缺省 ＝ 老默认库（派生住在 `repos/<id>`）；有 `path` ＝ 库的实际位置（新建库一律写入） */
export interface LibraryEntry {
  id: string
  name: string
  /** 库目录的绝对路径。老条目可缺省（派生 `repos/<id>`） */
  path?: string
  /**
   * 本机路径深度档：只由主进程在库列表回复里现算再贴上，**不落盘**——
   * 落盘了就是一份会过期的第二答案（路径在注册表外被搬走时它先说谎）。
   */
  pathZone?: PathZone
  lastOpenedAt?: number
}

export interface AppRegistry {
  /** 注册表自己的格式版本（与库的 schema 版本是两件事） */
  version: 1
  /**
   * 设备身份。**每设备一个、住库外**：库可以拷给别人，机器不会。
   * 同步与本地诊断都以它为这台机器的身份。
   */
  deviceId: string
  libraries: LibraryEntry[]
  lastOpenedId?: string
}

export const REGISTRY_VERSION = 1

export type RegistryResult =
  | { status: 'empty' }
  | {
      status: 'ok'
      registry: AppRegistry
      /** 这次生成过 `device_id`（调用方必须写回，否则下次启动又生成一个） */
      generatedDeviceId: boolean
      /** 被摘掉的坏条目数。**必须报出来**：不报就是「用户的库静默消失」 */
      dropped: number
    }
  | { status: 'corrupt'; reason: 'parse' | 'version' | 'device' | 'libraries' }

/**
 * 读注册表。
 *
 * 三条口径：
 *   · `null` ⇒ `empty`（从没写过，不是坏）；
 *   · `device_id` **只在缺失时生成**，坏值直接判 corrupt —— 猜一个会让历史断线；
 *   · 坏条目摘掉但**报数**，同 id 只留第一条（一个 id 只能对应一个会话）。
 */
export function parseRegistry(raw: string | null): RegistryResult {
  if (raw === null) return { status: 'empty' }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { status: 'corrupt', reason: 'parse' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'corrupt', reason: 'parse' }
  const r = value as Partial<AppRegistry> & { version?: unknown }
  if (r.version !== undefined && r.version !== REGISTRY_VERSION) return { status: 'corrupt', reason: 'version' }

  let generatedDeviceId = false
  let dev = r.deviceId
  if (dev === undefined || dev === null || dev === '') {
    dev = deviceId()
    generatedDeviceId = true
  } else if (!isDeviceId(dev)) {
    return { status: 'corrupt', reason: 'device' }
  }

  if (r.libraries !== undefined && !Array.isArray(r.libraries)) return { status: 'corrupt', reason: 'libraries' }

  const seen = new Set<string>()
  const libraries: LibraryEntry[] = []
  let dropped = 0
  for (const item of (r.libraries ?? []) as unknown[]) {
    if (!item || typeof item !== 'object') {
      dropped++
      continue
    }
    const e = item as Partial<LibraryEntry>
    if (!isLibraryId(e.id) || typeof e.name !== 'string') {
      dropped++
      continue
    }
    if (seen.has(e.id)) {
      dropped++
      continue
    }
    seen.add(e.id)
    const entry: LibraryEntry = { id: e.id, name: e.name }
    if (typeof e.path === 'string' && e.path !== '') entry.path = e.path
    if (typeof e.lastOpenedAt === 'number' && Number.isFinite(e.lastOpenedAt)) entry.lastOpenedAt = e.lastOpenedAt
    libraries.push(entry)
  }

  const registry: AppRegistry = { version: REGISTRY_VERSION, deviceId: dev, libraries }
  // `lastOpenedId` 指向不存在的库 ⇒ 清掉：留着只会让每次启动白跑一次「路径失效」
  if (isLibraryId(r.lastOpenedId) && seen.has(r.lastOpenedId)) registry.lastOpenedId = r.lastOpenedId
  return { status: 'ok', registry, generatedDeviceId, dropped }
}

export function serializeRegistry(reg: AppRegistry): string {
  return `${JSON.stringify(reg, null, 2)}\n`
}

/**
 * 库卡把主进程回复当**不可信字节**收：只认 `status:'ok'` 与合法的 id／名字，
 * 坏条目整条丢掉（与注册表的读法同口径），而不是让一张卡长出一堆 `undefined` 行。
 */
export function libraryEntriesOf(raw: unknown): LibraryEntry[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  if (!('status' in raw) || raw.status !== 'ok') return []
  if (!('libraries' in raw) || !Array.isArray(raw.libraries)) return []
  const out: LibraryEntry[] = []
  const seen = new Set<string>()
  for (const item of raw.libraries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    if (!('id' in item) || !isLibraryId(item.id)) continue
    if (!('name' in item) || typeof item.name !== 'string') continue
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const entry: LibraryEntry = { id: item.id, name: item.name }
    if ('path' in item && typeof item.path === 'string' && item.path !== '') entry.path = item.path
    if ('lastOpenedAt' in item && typeof item.lastOpenedAt === 'number' && Number.isFinite(item.lastOpenedAt)) {
      entry.lastOpenedAt = item.lastOpenedAt
    }
    // 只收需要提示的两档；`ok` 不留格（没有信号就是没有信号），坏值当缺席
    if ('pathZone' in item && (item.pathZone === 'tight' || item.pathZone === 'too-deep')) {
      entry.pathZone = item.pathZone
    }
    out.push(entry)
  }
  return out
}

/** 当前库 id：只从 `libraryInfo` 的 ok 回复里取，不拿 `lastOpenedId` 冒充（多窗口下不是同一件事） */
export function currentLibraryIdOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!('status' in raw) || raw.status !== 'ok') return null
  if ('id' in raw && isLibraryId(raw.id)) return raw.id
  return null
}


/* ------------------------------------------------------------ schema 版本判定 */

export type DbVersionVerdict =
  /** 全新的库：建表，版本号写当前 */
  | { status: 'fresh' }
  | { status: 'ok' }
  /** 比我们新：拒绝打开（不猜、不改它的版本号） */
  | { status: 'too-new'; found: number }
  /** 比我们旧：走迁移 */
  | { status: 'migrate'; found: number }
  /** 不是版本号（负数／小数）⇒ 当作坏库 */
  | { status: 'corrupt'; found: number }

/**
 * 「这个库的 schema 版本能不能读」的**唯一判据**。
 *
 * 纯函数、不碰数据库：读 `user_version` 归适配器，判归这里。
 * 为什么要在装载前判：**能在装载前拒绝的版本，必须在装载前拿到** ——
 * `user_version` 是 SQLite 自己读的，不依赖能不能解析 payload。
 */
export function judgeDbVersion(found: number, target: number = DB_SCHEMA_VERSION): DbVersionVerdict {
  if (!Number.isInteger(found) || found < 0) return { status: 'corrupt', found }
  if (found === 0) return { status: 'fresh' }
  if (found > target) return { status: 'too-new', found }
  if (found < target) return { status: 'migrate', found }
  return { status: 'ok' }
}


/** 打开一个库目录失败的结构化原因（内核宿主与壳共用；不依赖块模型） */
export type OpenFailure =
  | { reason: 'quit-in-progress'; dir: string }
  | { reason: 'not-a-library'; dir: string }
  | { reason: 'missing'; dir: string; copies: number }
  | { reason: 'bad-manifest'; dir: string; detail: 'parse' | 'kind' | 'format' | 'id' }
  | { reason: 'identity-conflict'; dir: string; manifestId: string; dirId?: string; metaId?: string }
  | { reason: 'too-new'; dir: string; version: number }
  | { reason: 'corrupt'; dir: string; version: number }
  | { reason: 'migrate-failed'; dir: string; detail: string }
  | { reason: 'path-too-deep'; dir: string }
  | { reason: 'io'; dir: string; detail: string }
