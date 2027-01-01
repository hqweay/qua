/**
 * 渲染层的 `StoragePort` 实现 —— 把**行写入**交给主进程（Electron 的库）。
 *
 * ## 为什么这层是「薄得只剩一次转发」
 *
 * `StoragePort` 的契约是「这批改动落盘了没有」，而落盘归主进程（`node:sqlite` 必须在主进程）。
 * 读不走这里：桌面读面是 `LibraryClient`（`library-client.ts`）的具名查询——
 * 按 root／按 id／按计划装工作集，没有「一次读走整库」的口子。
 * 上层（装配层/命令）一行都不用知道「库在哪」——这正是端口存在的原因。
 *
 * ## 为什么编码在这一侧（渲染层）而不是主进程
 *
 * 「一个块长成哪几行」是**块语义**，而主进程不许有块语义（它只认表名与列名，见
 * `electron/library/sqlite.ts` 的白名单）。⇒ 编码住 `core/storage/db-rows.ts`，
 * 主进程只做通用 SQL。两边共享的只有**表名**（`core/library.ts` 的 `DB_TABLES`）。
 */
import type { CommitBatch, SaveResult, StoragePort } from './port.ts'
import { createSerialQueue } from './queue.ts'
import type { RowWrite } from './db-rows.ts'
import type { ReviewedResult, ReviewedWrite } from './library-reads.ts'
import type { AiHttpProtocol } from '../ai/config.ts'
import type { SyncHashRequest } from '../sync/ipc-ports.ts'

export function sendReviewed(
  send: NonNullable<LibraryBridge['saveReviewed']>,
  request: ReviewedWrite,
): ReviewedResult {
  for (const checkOnly of [false, true]) {
    try {
      const reply = send(request, checkOnly)
      if (reply?.status === 'committed' && reply.key === request.key) return reply
      if (!checkOnly && (reply?.status === 'conflict' || reply?.status === 'failed')) return reply
    } catch {
      // 丢回执只查同一提交，绝不再发一次写请求。
    }
  }
  return { status: 'unknown' }
}

/** 主进程那一侧的最小面（`electron/preload.ts` 暴露的同名方法） */
export interface LibraryBridge {
  saveReviewed?(request: ReviewedWrite, checkOnly: boolean): ReviewedResult
  /**
   * 壳的平台（同步常量，只在 Electron 里有）：顶栏按它给原生窗口控件让位。
   * 可选是因为测试可以只造一张瘦桥（web 宿主根本没有 `window.qua`）。
   */
  platform?: string
  /** 壳的架构（只读常量）：关于页的版本行要它 */
  arch?: string
  /** 外部块链接落到这扇窗时，主进程推来的块 id（已开窗走这条，新窗走 URL query） */
  onOpenBlock?(cb: (blockId: string) => void): void
  /** 这个库的逻辑 id（导出串用；权威在桶 meta，这里只读） */
  libraryLogicalId?(): Promise<unknown>
  /** 订阅已挂好：主进程把欠着的块 id 投过来（冷启动那几秒不丢链接） */
  deepLinkReady?(): void
  onFlush?(cb: () => boolean | Promise<boolean>): void
  /** 更新（设置·关于）：静默拉状态 / 用户主动检查（后者弹原生框） */
  updatesStatus?: (force: boolean) => Promise<unknown>
  updatesCheck?: () => Promise<unknown>
  /** 运行期自动检查的开关（设备偏好）；主进程据此启停定时器 */
  updatesSetAuto?: (enabled: boolean) => Promise<unknown>
  /** 老板键（设备偏好）：主进程注册/换键 globalShortcut；回执 `{ok, reason?}` */
  bossKeySet?: (key: string) => Promise<unknown>
  /** 快捷录入小窗：换全局呼出键（回执同老板键）／打开／关闭／置顶／关闭收尾请求 */
  quickNoteSetKey?: (key: string) => Promise<unknown>
  quickNoteOpen?: () => void
  quickNoteClose?: () => void
  quickNotePin?: (pinned: boolean) => void
  quickNoteTheme?: (theme: unknown) => void
  onQuickNoteCloseRequest?: (cb: () => void) => void
  onQuickNoteTheme?: (cb: (theme: unknown) => void) => void
  /** 后台常驻（设备偏好）：主进程建/收系统托盘；回执 `{ok, enabled}` 或 `{ok:false, reason}` */
  backgroundSet?: (enabled: boolean) => Promise<unknown>
  /** 插件：包文件、各自的数据、代发网络请求 */
  pluginsList?(): Promise<unknown>
  pluginsInstall?(files: unknown, replace: boolean, dev: boolean, source?: unknown): Promise<unknown>
  onPluginsChanged?(cb: () => void): void
  pluginsRemove?(key: string): Promise<unknown>
  pluginsReveal?(): Promise<unknown>
  pluginsDataGet?(key: string): Promise<unknown>
  pluginsDataSet?(key: string, name: string, value: unknown): Promise<unknown>
  pluginsFetch?(key: string, url: string, init: unknown): Promise<unknown>
  /** 插件市集（只桌面壳有）：topic 搜索、仓库详情（Release＋发布版 plugin.json）、下载并校验资产 */
  marketSearch?(force: boolean): Promise<unknown>
  marketDetail?(input: string, force: boolean): Promise<unknown>
  marketDownload?(input: string): Promise<unknown>
  /** 后台发现新版本时推送状态；返回取消订阅 */
  onUpdatesChanged?: (cb: (status: unknown) => void) => (() => void) | void
  /** 壳的「关于」菜单与更新框的「查看更新说明」：打开设置·关于（`expandNotes` 顺带展开说明） */
  onOpenSettings?(cb: (section: string, expandNotes: boolean) => void): void
  archiveLink?(url: string): Promise<import('../ai/web.ts').WebFetchOutcome>
  /** 取网页标题：桌面壳出站 HTTP 解析 `<title>`（仅显式动作；web 宿主没有这一格） */
  fetchLinkTitle?(url: string): Promise<unknown>
  videoInfo?(url: string): Promise<unknown>
  videoLoggedIn?(site: string): Promise<unknown>
  videoLogin?(site: string): Promise<unknown>
  videoLogout?(site: string): Promise<unknown>
  /** 取链接站点图标：桌面壳出站 HTTP，回受控 data URL 或封闭失败码 */
  fetchLinkFavicon?(url: string): Promise<unknown>
  /** macOS 浏览器私有带标题链接格式原样回传（macOS Edge 等；标准 text/html 看不到） */
  clipboardLinkExtras?(): Promise<unknown>
  /** 诊断报告：只含封闭事件的文本，用户手动贴进反馈渠道 */
  diagReport?(): Promise<unknown>
  /** 渲染层错误只送封闭枚举；主进程再校验一次才落盘 */
  diagError?(where: string, family: string): void
  /** 本机接口（设置面）：端点/运行态/令牌（令牌住主进程设备态，渲染层只过桥显示） */
  apiInfo?(): Promise<unknown>
  apiRotateToken?(): Promise<unknown>
  /** 局域网访问（设置面）：开关与配对信息（只有桌面壳有） */
  lanInfo?(): Promise<unknown>
  fontsList?(): Promise<unknown>
  lanSetEnabled?(enabled: boolean): Promise<unknown>
  libraryInfo(): Promise<unknown>
  /** 本机库注册表（只读）；库卡列条目、标当前库 */
  libraryList?(): Promise<unknown>
  /** 切库：聚焦已开的库窗口或开新窗（一库一窗） */
  openLibrary?(id: string): Promise<unknown>
  openExampleLibrary?(): Promise<unknown>
  /** 库卡管理：改名（只改注册表显示名，不动库内容） */
  renameLibrary?(id: string, name: string): Promise<unknown>
  /** 在文件管理器里打开这个库的目录 */
  openLibraryFolder?(id: string): Promise<unknown>
  /** 从注册表移除（不删目录）；当前窗会被关掉 */
  removeLibrary?(id: string): Promise<unknown>
  /** 新建库：只给名字，建在固定数据根的 `repos/<名字 slug>-<id 尾缀>` 下 */
  newLibrary?(name: string): Promise<unknown>
  /** 选一个已有库目录并登记/打开（「加入已有库…」） */
  pickOpenLibrary?(): Promise<unknown>
  /** 落一批行写入（增量或整份替换；编码归渲染层） */
  save(
    writes: unknown[],
    opts?: {
      replace?: boolean
      derived?: boolean
      plans?: readonly unknown[]
      snapshotRoots?: readonly string[]
      snapshotAll?: boolean
      purged?: readonly string[]
      /** OCR 完成标记：与这一批 FTS 行同事务（形状由 core 定，主进程只校验） */
      ocr?: readonly { hash: string; text: string; rev: number }[]
    },
  ): Promise<unknown>

  /**
   * **同步**（钥匙与一次同步）。全部在主进程——密钥不进渲染层。
   *
   * 返回值形状由主进程定（`SyncStatus`／`UnlockResult`／…）；
   * 这里是 `unknown`，渲染层用 `sync-bridge.ts` 折成它认识的那份。
   */
  syncStatus?(): Promise<unknown>
  /** 把库身份与桶对齐（桶里的 meta 是权威） */
  syncEnsureMeta?(): Promise<unknown>
  syncCreateKey?(): Promise<unknown>
  syncUnlock?(code: string): Promise<unknown>
  /** 加入已有库：探钥（只读，不写状态）／写状态／join-pending 标记 */
  syncProbeKey?(raw: string): Promise<unknown>
  syncAdoptKey?(raw: string): Promise<unknown>
  syncMarkJoinPending?(): Promise<unknown>
  syncClearJoinPending?(): Promise<unknown>
  syncExportKey?(): Promise<unknown>
  /** 同步存到哪（非密钥值 ＋ 哪几种有密钥） */
  syncTargetGet?(): Promise<unknown>
  /** 保存一种存储并改用它（密钥进钥匙串、非密钥进库设置） */
  syncTargetSet?(kind: string, values: unknown): Promise<unknown>
  syncAutoSet?(on: boolean): Promise<unknown>
  syncPickFolder?(): Promise<unknown>
  /** 试一下在用的存储 */
  syncTestConnector?(): Promise<unknown>
  /**
   * **AI 调用**（主进程发请求；CSP 的 `connect-src 'self'` 让渲染层到不了外部端点）。
   * 密钥从钥匙串进主进程、**不回渲染层**：这里只回「连接正常」或失败原因。
   */
  aiProbe?(cfg: { id: string; baseUrl: string; model?: string; protocol?: AiHttpProtocol }): Promise<unknown>
  /** 读取 CLI Agent 的实际额度（主进程读官方 CLI/凭据；只回窗口与失败码） */
  aiQuotaRead?(req: { configId: string; agent?: string; command?: string }): Promise<unknown>
  aiCancel?(runId: string): void
  /** 释放主进程保留的迟到子代理 carryover（停止/删除/换库/退出） */
  aiReleaseSubagents?(req: { conversationId?: string; runId?: string; all?: boolean; reason?: string }): void
  /** 订阅父轮结束后才到达的子代理 carryover 事件 */
  onAiSubagentLate?(cb: (payload: unknown) => void): (() => void) | void
  aiChat?(req: {
    runId?: string
    configId: string
    baseUrl: string
    protocol?: AiHttpProtocol
    model: string
    user: string
    system?: string
    context?: string
    json?: boolean
    temperature?: number
    /** 思考档位 option id；缺省/空串不发送扩展参数 */
    reasoning?: string
    /** 原生 Agent 模式意图（仅真实声明可选的模式） */
    mode?: string
    /** 本次 run 的 MCP 作用域；HTTP 提供商忽略 */
    mcpScope?: 'none' | 'read' | 'write'
    /** 需同意档：本轮写工具产出提案（草稿），结束时由用户审阅后应用 */
    proposal?: boolean
    images?: { mime: string; dataUrl: string }[]
    /** 显式请求增量流（需同时带 runId） */
    stream?: boolean
    /** 原生提供方续接请求（只带库/旧绑定/续接成功后的当前增量） */
    nativeSession?: unknown
    /** 迟到子代理 carryover 归属（仅库 + 对话 id；实例/原轮由主进程推导） */
    carryover?: unknown
    /** CLI Agent 后端；有值时主进程直接走已登录的官方 CLI，不走 HTTP */
    agent?: string
    command?: string
    /** 通用 ACP 实例 id；主进程按受信注册表解析命令，不信任请求里的命令参数 */
    acpInstanceId?: string
    web?: unknown
    externalMcp?: unknown
    /** 父助手会话所属库与会话 id（只随助手请求传递；委派归属与恢复用） */
    libraryId?: string
    assistantSessionId?: string
    /** 显式允许委派工具：只在助手的显式请求上置 true，全局 MCP/普通笔记内容永不携带 */
    delegation?: boolean
    /** 子对话续接归属（仅用于 Token 用量归属，不影响权限或委派） */
    parentSessionId?: string
    parentTaskId?: string
  }): Promise<unknown>
  /** 订阅主进程增量流事件；返回取消订阅函数 */
  onAiStream?(cb: (payload: unknown) => void): (() => void) | void
  /** 助手会话委派任务完成唤醒通知（只发给发起任务的会话所在窗口） */
  onAiDelegation?(cb: (payload: unknown) => void): (() => void) | void
  /** 绑定当前活动助手会话，领取重启/断线后的未送达委派完成通知 */
  aiDelegationBind?(info: { sessionId: string; libraryId: string }): Promise<unknown>
  /** 父会话真正接收唤醒（模型调用开始）后的确认；按 deliveryId 幂等 */
  aiDelegationAccept?(info: {
    deliveryId: string
    taskIds: readonly string[]
    sessionId: string
    libraryId: string
  }): Promise<unknown>
  /** 父会话拒绝/放弃唤醒；retryable 原因回 pending，其余 disposed */
  aiDelegationReject?(info: {
    deliveryId: string
    sessionId: string
    libraryId: string
    reason: string
  }): Promise<unknown>
  /** 读取原会话的委派任务状态/结果（复用主进程任务记录，不复制子会话历史） */
  aiDelegationList?(info: { sessionId: string; libraryId: string }): Promise<unknown>
  /** 停止自己会话运行中的委派任务（复用主进程取消能力） */
  aiDelegationCancel?(info: { taskId: string; sessionId: string; libraryId: string }): Promise<unknown>
  /** 用户关闭委派开关：处置该库未送达唤醒 */
  aiDelegationDisable?(info: { libraryId: string }): Promise<unknown>
  /** 读取当前库的 Token 用量统计元数据（按库隔离；不含正文/凭据） */
  aiUsageList?(info: { libraryId: string }): Promise<unknown>
  /** 清空当前库的 Token 用量统计元数据 */
  aiUsageClear?(info: { libraryId: string }): Promise<unknown>
  /** 读取本地附件路径（只回 base64/受控错误，不把任意路径读面直接交渲染层） */
  attachmentReadPath?(path: string): Promise<unknown>
  /** 扫描本机约定技能目录（只回净化后的 id/name/description 元数据，不回路径与正文） */
  aiScanSkills?(info?: { libraryId?: string }): Promise<unknown>
  /** 按需读取本机技能正文（按 source + id 校验来源/路径；只回净化后的正文与截断声明） */
  aiReadSkillBody?(req: { source: string; id: string; libraryId?: string }): Promise<unknown>
  /** 壳的库绑定变化（同窗口重绑时由主进程推；当前库 id 是壳的事实） */
  onLibraryChanged?(cb: (info: { id: string }) => void): (() => void) | void
  /** 同步网页工具配置给主进程（整份替换；不含密钥） */
  aiWebConfig?(cfg: unknown): void
  /** 设置页测试网页搜索 */
  aiWebTest?(req: { web?: unknown; query?: string }): Promise<unknown>
  /** 设置页探测外部 MCP 服务器 */
  aiMcpProbe?(server: unknown): Promise<unknown>
  /** 检测本机 CLI Agent（只返回状态/版本/模型名，不返回任何凭据）；force 绕过模型发现缓存 */
  aiAgentsDetect?(overrides?: Record<string, string>, force?: boolean): Promise<unknown>
  /** 探测已启用的通用 ACP 实例能力（只发 initialize + 空 session/new，不回传凭据） */
  aiAcpProbe?(instance: unknown): Promise<unknown>
  aiAcpAuthenticate?(instance: unknown, methodId: string): Promise<unknown>
  aiAcpCatalog?(): Promise<import('../ai/acp-catalog.ts').AcpCatalogResult>
  /** 把用户手动配置的 ACP 实例表同步给主进程（聊天只按 id 解析，不信任请求里的命令） */
  aiAcpRegistrySync?(instances: unknown): Promise<unknown>
  /** 打开各 CLI Agent 的官方登录流程（固定 argv，不经 shell） */
  aiAgentLogin?(id: string, command?: string): Promise<unknown>
  onAiQuestionRequest?(cb: (request: { id: string; runId: string; questions: unknown }) => void): (() => void) | void
  onAiQuestionResolved?(cb: (event: { id: string; status: 'cancelled' | 'expired'; reason?: string }) => void): (() => void) | void
  respondAiQuestion?(id: string, response: unknown): void
  aiSetSecret?(configId: string, secret: string): Promise<unknown>
  aiHasSecret?(configId: string): Promise<unknown>
  syncAssets?(referenced: string[]): Promise<unknown>
  syncReady?(): Promise<unknown>
  syncMarkSynced?(at: number): Promise<unknown>
  /** 引擎的六个端口（字节走 ArrayBuffer） */
  syncSeal?(kind: string, epoch: number, dev: string | null, seq: number | null, plain: ArrayBuffer): Promise<unknown>
  syncOpen?(kind: string, epoch: number, dev: string | null, seq: number | null, bytes: ArrayBuffer): Promise<unknown>
  syncStorePut?(name: string, bytes: ArrayBuffer): Promise<unknown>
  syncStoreGet?(name: string): Promise<unknown>
  /** `startAfter` 是游标列举（名字严格大于它）；翻页归主进程 */
  syncStoreList?(prefix: string, startAfter?: string): Promise<unknown>
  /** 只列直接子段（`delimiter='/'`）：设备枚举 */
  syncStoreListPrefixes?(prefix: string): Promise<unknown>
  /** 列名字与写入时刻（分片 GC 的对象年龄） */
  syncStoreListWithTime?(prefix: string): Promise<unknown>
  syncStoreDelete?(name: string): Promise<unknown>
  /** 批量删（截断；主进程按 1000/请求分批） */
  syncStoreDeleteMany?(names: string[]): Promise<unknown>
  syncBookLoad?(): Promise<unknown>
  /** 一批 carrier 的包游标（合并前按包取） */
  syncBookCtxs?(pairs: { dev: string; seq: number }[]): Promise<unknown>
  /** 一棵（或多棵）子树的 id（含已软删的后代）：远端 purge 级联用 */
  syncSubtreeIds?(ids: string[]): Promise<unknown>
  syncBookFlush?(delta: unknown): Promise<unknown>
  /** 快照恢复待办（fork 出来的新库第一轮同步读它，成功清它） */
  syncRestorePending?(): Promise<unknown>
  syncClearRestorePending?(): Promise<unknown>
  /** 从一份远端快照恢复 = fork 一个新库（当前库不动） */
  syncForkSnapshot?(snapshotName: string, name: string): Promise<unknown>
  /** 同步读面：脏块／全量开始／按块哈希／按包版本／孤儿哈希 */
  syncChangesTake?(): Promise<unknown>
  syncBeginFull?(): Promise<unknown>
  syncHashes?(ids: SyncHashRequest): Promise<unknown>
  syncVersions?(keys: string[]): Promise<unknown>
  syncStateHashes?(): Promise<unknown>
  syncOrphanHashes?(): Promise<unknown>
  /** 同步读面：一批块的行＋解析过的落点父（push 按脏块批读） */
  syncBlocks?(ids: readonly string[]): Promise<unknown>
  /** 同步读面：全库结构序（父先于子；首同步/快照分页） */
  syncOrder?(): Promise<unknown>
  /** 同步读面：结构序里每个顶层 root 的区间（快照按 root 分页） */
  syncRoots?(): Promise<unknown>

  /**
   * 全文检索查询。`match` 由渲染层编译（含列过滤与 phrase），主进程只把它当参数绑定。
   * 返回 `blockId` ＋ BM25 分数；路径、片段、软删过滤都归渲染层。
   */
  search?(match: string, limit: number, offset?: number): Promise<unknown>

  /**
   * **工作集读面**（可选：web 宿主没有库面，测试也能造瘦桥）。
   *
   * 三个具名查询：`doc(roots)` 回子树＋祖先链，`blocks(ids)` 回一批块自己的行
   * （**不带子树**——引用目标/标签/定义按 id 装一块），`catalog()` 回槽的全局身份摘要。
   * 主进程只执行 `core/storage/library-reads.ts` 的 SQL，不认块语义；
   * 参数只有 id 列表；用户写的 SQL 另走 `sql`，到不了写库的宿主。
   */
  doc?(roots: readonly string[]): Promise<unknown>
  /** 一窗 Doc（DFS 前缀）＋下一页游标：巨大 Doc 的分段装载 */
  docWindow?(root: string, after: string | null, limit: number): Promise<unknown>
  blocks?(ids: readonly string[]): Promise<unknown>
  /** 查询候选 id（计划由 core 编译，主进程只执行 SQL） */
  candidates?(plan: unknown): Promise<unknown>
  /** 用户写的 SQL：不走上面的具名读面，由只读进程执行，只看得到公开的那几张表 */
  sql?(sql: string, self: string | null, today: string, values: Readonly<Record<string, string | number | null>>): Promise<unknown>
  /** HTML 块：代码页/本地文件页由主进程提供地址；网络与剪贴板走主进程 */
  htmlPut?(blockId: string, html: string): Promise<unknown>
  htmlFile?(blockId: string, path: string, head: string): Promise<unknown>
  htmlPickFile?(): Promise<unknown>
  htmlFetch?(url: string, init: unknown): Promise<unknown>
  htmlClipboardRead?(): Promise<unknown>
  htmlClipboardWrite?(text: string): Promise<unknown>
  /** 候选装载：块＋全部祖先链（可选一层子级） */
  tree?(ids: readonly string[], withChildren: boolean): Promise<unknown>
  catalog?(): Promise<unknown>
  /** 全局身份块（页/标签/定义/回收站根） */
  identity?(): Promise<unknown>
  /** FTS 映射按块查（增量索引用） */
  ftsMap?(ids: readonly string[]): Promise<unknown>
  /** 依赖方查询（正文引用/标签成员/属性值三路分类） */
  dependents?(targetId: string): Promise<unknown>
  /** 哪些活块里写着这个 id（合并页面时改指针用） */
  mentions?(targetId: string): Promise<unknown>
  /** 顶层根清单（派生表流式重建用） */
  roots?(): Promise<unknown>
  /** 入向关系按目标批查（引用角标的全库计数；未 ready 时 ready:false） */
  relations?(ids: readonly string[], notesInSubtrees?: boolean): Promise<unknown>

  /**
   * 资产面（内容寻址；字节走 ArrayBuffer，主进程写进库目录的 `assets/`）。
   *
   * 只有两格：**写字节**与**一次拿全部元信息**。地址不走 IPC（`qua-asset://<hash>`
   * 由壳的协议处理器接住）—— 少一次往返，也少一处「地址什么时候失效」的状态。
   */
  assetIndex(): Promise<unknown>
  assetPut(bytes: ArrayBuffer, mime: string, dims?: { w?: number; h?: number }): Promise<unknown>
  /** 按本机路径流式落库（大文件）：桌面壳才有；没有 ⇒ 渲染层退回整份字节路 */
  assetPutPath?(path: string): Promise<unknown>
  /** 按 hash 删除库内资产的字节、索引行与随行派生记录（只由「无引用清理」调用） */
  assetDelete?(hashes: readonly string[]): Promise<unknown>
  /** File 对象 → 本机磁盘路径（拖放/选文件）；没有路径（web 粘贴）⇒ 空串 */
  assetPathForFile?(file: File): string
  /** 来源互转与打开（桌面壳才有；路径解析在主进程，渲染层只给来源描述） */
  assetCopyIntoLibrary?(ref: unknown): Promise<unknown>
  assetOpenSource?(src: unknown): Promise<unknown>
  assetExportSource?(src: unknown, name: string): Promise<unknown>
  assetReferenceFromHash?(hash: string, name: string): Promise<unknown>
  /** 桌面选本机文件登记成外部引用；web 无此能力（主进程才拿得到系统路径） */
  externalPickMedia?(): Promise<unknown>
  /** 已知路径登记成外部引用（拖入/自动化）；主进程校验路径 */
  externalRegisterPath?(path: string): Promise<unknown>
  /** 批量探测外部引用此刻的状态（只探传入项；批上限由主进程挡） */
  externalProbe?(refs: readonly unknown[]): Promise<unknown>
  /** 设备上登记的根与它们此刻的状态（path 只给本机面看） */
  externalRoots?(): Promise<unknown>
  /** 重新定位一个根：选一个本机目录，根 id 不变 ⇒ 相对引用一起恢复 */
  externalRemap?(rootId: string): Promise<unknown>
  /**
   * **OCR 的窄读面**（文本不进资产索引：那是开库时整表常驻的内存）。
   *
   * `ocrGap` 是缺格游标的一页（只回行头）、`ocrState` 是单 hash 的持久态、
   * `ocrTexts` 是按 hash 批读文本、`assetRefBlocks` 是「谁引用了这份字节」的候选反查。
   */
  assetOcrGap?(q: { rev: number; afterAt?: number; afterHash?: string; limit: number }): Promise<unknown>
  assetOcrState?(hash: string): Promise<unknown>
  assetOcrTexts?(hashes: readonly string[]): Promise<unknown>
  assetRefBlocks?(hashes: readonly string[]): Promise<unknown>

  /**
   * 库的 `settings` 表（跟库走的视图状态住这里）。回复形状归宿主，这里只当不透明值转发。
   * 这个接口只有桌面宿主会实现（web 宿主根本没有库面），所以是必有格。
   */
  getSetting(key: string): Promise<unknown>
  setSetting(key: string, value: string, changes?: string): Promise<unknown>

  /**
   * 整库快照（主进程 `VACUUM INTO` 到库目录的 `backups/`）。返回快照路径。
   * 渲染层显式清库前调用它；主进程失败会原样报错，让清空中止。
   */
  backupLibrary?(label?: string): Promise<unknown>
}

export const IPC_BACKEND = 'ipc-library'

export function createIpcAdapter(bridge: LibraryBridge): StoragePort {
  /** 单写者：与 localStorage 适配器同一条口径（后一次提交永远排在前一次之后） */
  const queue = createSerialQueue()

  return {
    kind: IPC_BACKEND,
    consumes: 'rows',

    commit(batch: CommitBatch): Promise<SaveResult> {
      const run = async (): Promise<SaveResult> => {
        try {
          const writes: RowWrite[] = batch.writes ?? []
          const r = (await bridge.save(writes, {
            replace: batch.replace === true,
            plans: batch.plans ?? [],
            ...(batch.snapshotRoots !== undefined ? { snapshotRoots: batch.snapshotRoots } : {}),
            ...(batch.snapshotAll === true ? { snapshotAll: true } : {}),
            /**
             * **墓碑必须过桥**：`CommitBatch.purged` 是「这个 id 永久终结」的历史，
             * 落库侧靠它写 `sync_purged`（与行写入同一事务），push 再靠它随包发出去。
             * 漏这一格不会报错——行删了、墓碑没了，对端永远收不到删除（静默分叉）。
             */
            ...(batch.purged !== undefined && batch.purged.length > 0 ? { purged: batch.purged } : {}),
          })) as
            | { ok?: boolean; error?: unknown }
            | null
          if (r && r.ok === true) return { ok: true, savedAt: batch.savedAt }
          // 失败必须如实返回：假装存上了会让用户以为写进去了
          return { ok: false, error: r?.error ?? 'save failed' }
        } catch (error) {
          return { ok: false, error }
        }
      }
      return queue.run(run)
    },

    /**
     * 整库快照：主进程把**当前已落盘的字节** `VACUUM INTO` 到库目录的 `backups/`。
     *
     * 只快照「已经在盘上」的那份 —— 调用方必须先把渲染层的写队列 flush 掉
     * （`StoragePort.backup` 的契约）。失败**抛出**，清空动作据此中止。
     * 没有这个接口的宿主 ⇒ `null`（web 的 localStorage 有它自己的实现）。
     */
    async backup(): Promise<string | null> {
      if (!bridge.backupLibrary) return null
      const r = (await bridge.backupLibrary('before-reset')) as
        | { status?: string; path?: string; error?: unknown }
        | null
      if (r?.status === 'ok' && typeof r.path === 'string') return r.path
      throw new Error(typeof r?.error === 'string' ? r.error : `library backup failed: ${String(r?.status)}`)
    },

    /**
     * 清空。**故意什么都不做**：库的内容只走用户显式的「恢复空库」——
     * 它先拍一份 `backup()` 快照再整份替换，不是一条可以随手调的 `clear()`。
     */
    async clear(): Promise<void> {
      console.warn('[storage] clear() is a no-op on a library-backed workspace')
    },

    async settle(): Promise<void> {
      await queue.settle()
    },
  }
}
