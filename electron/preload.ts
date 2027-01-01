/**
 * preload：**最小面**——壳不暴露业务。
 *
 * 暴露给页面的只有三样：
 *   - `kb.shellInfo()`      —— 壳的版本/平台/数据目录（**不是业务**）
 *   - `kb.kernel.attach()`  —— 拿一条通向内核的通道（port 中转形状）
 *   - `qua.*`               —— 库／存储／设置／资产／关闭握手（多库面）
 *
 * ⚠️ **不暴露 `ipcRenderer` 本体**，也不暴露任何 `require`：页面拿不到 Node。
 * `contextIsolation:true` + `nodeIntegration:false` + `sandbox:true` ⇒ 这个文件里能用的
 * 只有 `contextBridge` / `ipcRenderer` 两个 import，`node:fs` 之类连 import 都会失败。
 *
 * ## 为什么 `qua.*` 的方法全是「普通函数」
 *
 * 同一个坑（见 `docs/ELECTRON-备忘.md`）：`contextBridge.exposeInMainWorld` 只搬运**自有属性**，
 * 原型上的方法不会被带过去。所以这里每一个方法都是箭头函数，返回值是可结构化克隆的普通对象。
 *
 * ## 为什么渲染层不告诉主进程「我是哪个库」
 *
 * 主进程按 `event.sender.id` 路由（`electron/library/windows.ts`）。渲染层手里的库 id
 * 可能是过期的（库被移除／窗口切库），而 `sender.id` 是 Electron 给的事实。
 * ⇒ 这里所有方法都**不带库 id 参数**。
 */
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { AiHttpProtocol } from '../src/core/ai/config.ts'
import type { SyncHashRequest } from '../src/core/sync/ipc-ports.ts'
import { AI_STREAM_CHANNEL, createAiStreamDelivery } from './ai/stream-delivery.ts'
import { chromePayloadKey, pageZoomCssVars, parseChromeTheme, TITLEBAR_OVERLAY_COLOR } from './window-chrome.ts'

/** 页面侧能看到的通道面（方法都是普通函数 ⇒ `contextBridge` 能搬） */
export interface KernelLink {
  post(message: unknown): void
  onMessage(cb: (data: unknown) => void): void
  close(): void
}

function wrap(port: MessagePort): KernelLink {
  const cbs: ((data: unknown) => void)[] = []
  port.onmessage = (ev) => {
    for (const cb of cbs) cb(ev.data)
  }
  return {
    post: (message: unknown) => port.postMessage(message),
    onMessage: (cb: (data: unknown) => void) => {
      cbs.push(cb)
    },
    close: () => port.close(),
  }
}

/** 一次 attach 一个等待者；先到先得。没人认领的端口当场关掉，不留悬空通道。 */
const waiters: ((link: KernelLink) => void)[] = []

ipcRenderer.on('kb:kernel/port', (event) => {
  const port = event.ports[0]
  if (!port) return
  port.start()
  const waiter = waiters.shift()
  if (waiter) waiter(wrap(port))
  else port.close()
})

const kernel = {
  /**
   * 请求一条库宿主通道：主进程只创建 MessageChannel 并把两端交给窗口与对应库宿主，
   * 消息不经过主进程解释。每次 attach 都是一条独立通道。
   */
  attach(): Promise<KernelLink> {
    return new Promise<KernelLink>((resolve) => {
      waiters.push(resolve)
      ipcRenderer.send('kb:kernel/attach')
    })
  },
}

/* ------------------------------------------------------------ 库面 */

const streamDelivery = createAiStreamDelivery()
ipcRenderer.on(AI_STREAM_CHANNEL, (_event, payload: unknown) => streamDelivery.receive(payload))

const qua = {
  /**
   * 壳的平台（**同步只读常量**）：网页顶栏要靠它决定给原生窗口控件让哪一侧、让多少。
   * 不用 `userAgent` 猜：那是渲染层能被改写的字符串，这里是壳给的事实。
   * 沙箱 preload 里 `process` 是受限的多面对象，取不到时退成 unknown（不让加载失败）。
   */
  platform: typeof process === 'undefined' ? 'unknown' : process.platform,
  /** 壳的架构（只读常量）：关于页的版本行要它 */
  arch: typeof process === 'undefined' ? 'unknown' : process.arch,

  /**
   * 更新（设置·关于）：静默拉一份状态 / 用户主动检查（后者会弹原生框）。
   * 返回的是可克隆的事实，页面不认识更新器内部。
   */
  updatesStatus: (force: boolean): Promise<unknown> => ipcRenderer.invoke('qua:updates/status', force),
  updatesCheck: (): Promise<unknown> => ipcRenderer.invoke('qua:updates/check'),
  updatesSetAuto: (enabled: boolean): Promise<unknown> => ipcRenderer.invoke('qua:updates/set-auto', enabled),
  /** 老板键（设置·快捷键）：尺寸与校验归主进程，注册失败会如实回 `{ok:false}` */
  bossKeySet: (key: string): Promise<unknown> => ipcRenderer.invoke('qua:boss-key/set', key),
  /** 快捷录入小窗：换呼出键／打开／关闭与置顶（收尾归窗口自己，壳只接结果） */
  quickNoteSetKey: (key: string): Promise<unknown> => ipcRenderer.invoke('qua:quick-note/set-key', key),
  quickNoteOpen: (): void => ipcRenderer.send('qua:quick-note/open'),
  quickNoteClose: (): void => ipcRenderer.send('qua:quick-note/close'),
  quickNotePin: (pinned: boolean): void => ipcRenderer.send('qua:quick-note/pin', pinned),
  quickNoteTheme: (theme: unknown): void => ipcRenderer.send('qua:quick-note/theme', theme),
  onQuickNoteCloseRequest: (cb: () => void): void => void ipcRenderer.on('qua:quick-note/close-request', () => cb()),
  onQuickNoteTheme: (cb: (theme: unknown) => void): void => void ipcRenderer.on('qua:quick-note/theme', (_e, theme: unknown) => cb(theme)),
  /** 插件：包文件、各自的数据、代发网络请求（权限在渲染层判，网址名单在主进程判） */
  pluginsList: (): Promise<unknown> => ipcRenderer.invoke('qua:plugins/list'),
  pluginsInstall: (files: unknown, replace: boolean, dev: boolean, source?: unknown): Promise<unknown> => ipcRenderer.invoke('qua:plugins/install', files, replace, dev, source),
  onPluginsChanged: (cb: () => void): void => void ipcRenderer.on('qua:plugins/changed', () => cb()),
  pluginsRemove: (key: string): Promise<unknown> => ipcRenderer.invoke('qua:plugins/remove', key),
  pluginsReveal: (): Promise<unknown> => ipcRenderer.invoke('qua:plugins/reveal'),
  pluginsDataGet: (key: string): Promise<unknown> => ipcRenderer.invoke('qua:plugins/data-get', key),
  pluginsDataSet: (key: string, name: string, value: unknown): Promise<unknown> => ipcRenderer.invoke('qua:plugins/data-set', key, name, value),
  pluginsFetch: (key: string, url: string, init: unknown): Promise<unknown> => ipcRenderer.invoke('qua:plugins/fetch', key, url, init),
  /** 插件市集：只传仓库串或刷新开关；GitHub 地址、白名单与 sha256 校验全在主进程 */
  marketSearch: (force: boolean): Promise<unknown> => ipcRenderer.invoke('qua:market/search', force),
  marketDetail: (input: string, force: boolean): Promise<unknown> => ipcRenderer.invoke('qua:market/detail', input, force),
  marketDownload: (input: string): Promise<unknown> => ipcRenderer.invoke('qua:market/download', input),
  /** 后台常驻（设置·界面）：设备偏好经主进程建/收系统托盘，回执 `{ok, enabled}` 或 `{ok:false, reason}` */
  backgroundSet: (enabled: boolean): Promise<unknown> => ipcRenderer.invoke('qua:background/set', enabled),
  onUpdatesChanged: (cb: (status: unknown) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, status: unknown): void => cb(status)
    ipcRenderer.on('qua:updates/changed', listener)
    return () => ipcRenderer.removeListener('qua:updates/changed', listener)
  },
  /**
   * 壳的「关于」菜单项与更新框的「查看更新说明」：只做入口，打开设置·关于。
   * 关于的内容只有一份——不再有第二套原生面板；`expandNotes` 表示进去就把说明展开。
   */
  onOpenSettings: (cb: (section: string, expandNotes: boolean) => void): void => {
    ipcRenderer.on('qua:open-settings', (_e, section, expandNotes) => cb(String(section), expandNotes === true))
  },

  /** 外部块链接：已开窗口由主进程推块 id；新窗从 URL query 自己读 */
  onOpenBlock: (cb: (blockId: string) => void): void => {
    ipcRenderer.on('qua:open-block', (_e, blockId) => {
      if (typeof blockId === 'string' && blockId !== '') cb(blockId)
    })
  },
  /** 导出串里的逻辑库 id（权威在桶 meta；主进程惰性生成后缓存） */
  libraryLogicalId: (): Promise<unknown> => ipcRenderer.invoke('qua:library/logical-id'),
  /** 订阅已挂好：主进程把欠着的块 id 投过来（冷启动那几秒不丢链接） */
  deepLinkReady: (): void => ipcRenderer.send('qua:deep-link-ready'),
  /** 这个窗口订阅的是哪个库（没有库 ⇒ `status:'no-library'`，走欢迎页） */
  libraryInfo: (): Promise<unknown> => ipcRenderer.invoke('qua:library/info'),
  /** 同窗口库绑定变化：主进程按 sender 推出，更新后重新扫技能目录并作废旧请求 */
  onLibraryChanged: (cb: (info: { id: string }) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, raw: unknown): void => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const id = (raw as Record<string, unknown>).id
      if (typeof id === 'string' && id !== '') cb({ id })
    }
    ipcRenderer.on('qua:library/changed', listener)
    return () => ipcRenderer.removeListener('qua:library/changed', listener)
  },
  libraryList: (): Promise<unknown> => ipcRenderer.invoke('qua:library/list'),
  openLibrary: (id: string): Promise<unknown> => ipcRenderer.invoke('qua:library/open', id),
  openExampleLibrary: (): Promise<unknown> => ipcRenderer.invoke('qua:library/open-example'),
  renameLibrary: (id: string, name: string): Promise<unknown> => ipcRenderer.invoke('qua:library/rename', id, name),
  openLibraryFolder: (id: string): Promise<unknown> => ipcRenderer.invoke('qua:library/reveal', id),
  removeLibrary: (id: string): Promise<unknown> => ipcRenderer.invoke('qua:library/remove', id),
  newLibrary: (name: string): Promise<unknown> => ipcRenderer.invoke('qua:library/create-new', name),
  pickOpenLibrary: (): Promise<unknown> => ipcRenderer.invoke('qua:library/pick-open'),
  /** 在指定目录建库（外部库；不传落默认根的 `repos/<名字 slug>-<id 尾缀>`）。目录必须为空或不存在的子路径 */
  createLibrary: (id: string, name: string, dir?: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/create', id, name, dir),
  /** 打开一个目录下的库（目录里必须有 `library.json`）；没登记过就登记为外部库 */
  openLibraryAt: (dir: string): Promise<unknown> => ipcRenderer.invoke('qua:library/open-at', dir),
  /** 整库快照到 `<库目录>/backups/`；渲染层的显式清库动作把它当回退面 */
  backupLibrary: (label?: string): Promise<unknown> => ipcRenderer.invoke('qua:library/backup', label ?? 'manual'),
  /** 用户主动取一份诊断报告：主进程组装纯形状文本，页面只负责写剪贴板 */
  diagReport: (): Promise<unknown> => ipcRenderer.invoke('qua:diag/report'),
  /** 渲染层只送封闭枚举里的错误族；message 与堆栈不过桥 */
  diagError: (where: string, family: string): void => ipcRenderer.send('qua:diag/error', where, family),

  /** 取网页标题（显式动作）：渲染层只给 http(s) 地址，主进程读正文解析 title */
  /** 网站视频：真地址、标题、封面；登录只在播放容器自己的会话里 */
  videoInfo: (url: string): Promise<unknown> => ipcRenderer.invoke('qua:video/info', url),
  videoLoggedIn: (site: string): Promise<unknown> => ipcRenderer.invoke('qua:video/logged-in', site),
  videoLogin: (site: string): Promise<unknown> => ipcRenderer.invoke('qua:video/login', site),
  videoLogout: (site: string): Promise<unknown> => ipcRenderer.invoke('qua:video/logout', site),
  archiveLink: (url: string) => ipcRenderer.invoke('qua:link/archive', url),
  fetchLinkTitle: (url: string): Promise<unknown> => ipcRenderer.invoke('qua:link/fetch-title', url),
  fetchLinkFavicon: (url: string): Promise<unknown> => ipcRenderer.invoke('qua:link/fetch-favicon', url),
  /** macOS 浏览器私有带标题链接格式（macOS Edge 的 titled-hyperlink / link-preview） */
  clipboardLinkExtras: (): Promise<unknown> => ipcRenderer.invoke('qua:clipboard/link-extras'),

  /** 本机接口（设置面）：端点/运行态/令牌的看与轮换（令牌住主进程，这里只过桥） */
  apiInfo: (): Promise<unknown> => ipcRenderer.invoke('qua:api/info'),
  apiRotateToken: (): Promise<unknown> => ipcRenderer.invoke('qua:api/rotate'),
  fontsList: (): Promise<unknown> => ipcRenderer.invoke('qua:app/fonts'),
  lanInfo: (): Promise<unknown> => ipcRenderer.invoke('qua:lan/info'),
  lanSetEnabled: (enabled: boolean): Promise<unknown> => ipcRenderer.invoke('qua:lan/set-enabled', enabled),

  // 索引规划已异步完成。最后的短事务与内存发布之间不能再放行一次编辑。
  saveReviewed: (request: unknown, checkOnly: boolean): unknown =>
    ipcRenderer.sendSync('qua:storage/reviewed', request, checkOnly),

  /** 落一批行写入（增量或整份替换；编码归渲染层） */
  save: (
    writes: unknown[],
    opts?: {
      replace?: boolean
      derived?: boolean
      plans?: readonly unknown[]
      snapshotRoots?: readonly string[]
      snapshotAll?: boolean
      purged?: readonly string[]
    },
  ): Promise<unknown> =>
    ipcRenderer.invoke('qua:storage/save', writes, opts ?? {}),

  /**
   * **工作集读面**（具名查询：主进程只执行 SQL，不认块语义）。
   * `doc` 收「要装哪几个视图根」，`blocks` 收一批块自己的行（不带子树），
   * `catalog` 只回槽要显示的全局身份摘要。
   */
  doc: (roots: readonly string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/doc', roots),
  /** 一窗 Doc（DFS 前缀）＋下一页游标：巨大 Doc 的分段装载；`after` 是第一窗传 null */
  docWindow: (root: string, after: string | null, limit: number): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/doc-window', root, after, limit),
  blocks: (ids: readonly string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/blocks', ids),
  /**
   * **同步读面**：一批块的行＋解析过的落点父（`sync_parent`），以及全库结构序。
   * 引擎按脏块批读、首同步/快照按结构序分页——两个具名查询，主进程只执行 SQL。
   */
  syncBlocks: (ids: readonly string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/sync-blocks', ids),
  syncOrder: (): Promise<unknown> => ipcRenderer.invoke('qua:library/sync-order'),
  syncRoots: (): Promise<unknown> => ipcRenderer.invoke('qua:library/sync-roots'),
  /** 一页候选 id（按文档序的 keyset：`after` 是上一页最后一条的 path）；主进程只执行 */
  candidates: (plan: unknown, after: string | null, limit: number): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/candidates', plan, after, limit),
  /** 用户写的 SQL：只读进程执行，只看得到公开的那几张表 */
  sql: (sql: string, self: string | null, today: string, values: Record<string, string | number | null>): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/sql', sql, self, today, values),
  /** HTML 块：代码页 / 本地文件页由主进程提供稳定地址；网址直接 iframe */
  htmlPut: (blockId: string, html: string): Promise<unknown> => ipcRenderer.invoke('qua:widget/put', blockId, html),
  htmlFile: (blockId: string, path: string, head: string): Promise<unknown> => ipcRenderer.invoke('qua:widget/file', blockId, path, head),
  htmlPickFile: (): Promise<unknown> => ipcRenderer.invoke('qua:widget/pick'),
  htmlFetch: (url: string, init: unknown): Promise<unknown> => ipcRenderer.invoke('qua:widget/fetch', url, init),
  htmlClipboardRead: (): Promise<unknown> => ipcRenderer.invoke('qua:widget/clipboard-read'),
  htmlClipboardWrite: (text: string): Promise<unknown> => ipcRenderer.invoke('qua:widget/clipboard-write', text),
  /** 候选装载：块＋祖先链（可选一层子级） */
  tree: (ids: readonly string[], withChildren: boolean): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/tree', ids, withChildren),
  catalog: (): Promise<unknown> => ipcRenderer.invoke('qua:library/catalog'),
  /** 按名点查归属（参数是归一化键；创建路径的防重判据） */
  aliasTargets: (names: readonly string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/alias-targets', names),
  /** 全局身份块（页/标签/定义/回收站根）：catalog 的块对象面 */
  identity: (): Promise<unknown> => ipcRenderer.invoke('qua:library/identity'),
  /** FTS 映射按块查（增量索引用） */
  ftsMap: (ids: readonly string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/fts-map', ids),
  /** 依赖方查询（正文引用/标签成员/属性值三路分类） */
  dependents: (targetId: string): Promise<unknown> => ipcRenderer.invoke('qua:library/dependents', targetId),
  /** 哪些活块里写着这个 id（合并页面时改指针用） */
  mentions: (targetId: string): Promise<unknown> => ipcRenderer.invoke('qua:library/mentions', targetId),
  /** 顶层根清单（派生表流式重建用） */
  roots: (): Promise<unknown> => ipcRenderer.invoke('qua:library/roots'),
  /** 入向关系按目标批查（引用角标的全库计数；派生表未 ready 时 rows 空＋ready:false） */
  relations: (ids: readonly string[], notesInSubtrees?: boolean): Promise<unknown> => ipcRenderer.invoke('qua:library/relations', ids, notesInSubtrees),
  /** 派生位置行按块批查（增量维护：存量前缀／父前缀／前兄弟的存量段） */
  indexRows: (ids: readonly string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/index-rows', ids),
  /** 一个落点的库后继（`parent` 下 `left = ?` 的那一行；`left` 为 null ＝ 层首） */
  indexFollowing: (parent: string | null, left: string | null): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/index-following', parent, left),
  /** 一层的全部子块行（按库里的先序；整层重编号用） */
  indexChildren: (parent: string | null): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/index-children', parent),
  /** 这一层在 `[from, before)` 里有没有人（铸新段前的唯一性判据；`before` 为 null ＝ 层尾） */
  indexRankTaken: (from: string, before: string | null, prefix: string, exceptId: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:library/index-rank-taken', from, before, prefix, exceptId),

  /** 全文检索（match 由渲染层编译；主进程只做参数绑定与 bm25 排序） */
  search: (match: string | string[][], limit: number, offset = 0): Promise<unknown> =>
    ipcRenderer.invoke('qua:search/query', match, limit, offset),

  /** 每库设置（窗口 bounds／槽布局／折叠态） */
  getSetting: (key: string): Promise<unknown> => ipcRenderer.invoke('qua:settings/get', key),
  setSetting: (key: string, value: string, changes?: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:settings/set', key, value, ...(changes === undefined ? [] : [changes])),

  /**
   * **AI 调用**（三条）：探针、对话、密钥的写/查。
   *
   * 为什么全在主进程：CSP 的 `connect-src 'self'` 让渲染层的 `fetch` 到不了外部端点；
   * 而密钥只从钥匙串进本进程的栈、**从不回渲染层**——这里只回「连接正常」或失败原因。
   */
  aiProbe: (cfg: { id: string; baseUrl: string; model?: string; protocol?: AiHttpProtocol }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/probe', cfg),
  aiCancel: (runId: string) => ipcRenderer.send('qua:ai/cancel', runId),
  aiReleaseSubagents: (req: { conversationId?: string; runId?: string; all?: boolean; reason?: string }): void => {
    ipcRenderer.send('qua:ai/subagent-release', req)
  },
  /** 主进程在父轮结束后推来的子代理 carryover 事件（按库/对话/原轮归属） */
  onAiSubagentLate: (cb: (payload: unknown) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, raw: unknown): void => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      cb(raw)
    }
    ipcRenderer.on('qua:ai/subagent-late', listener)
    return () => ipcRenderer.removeListener('qua:ai/subagent-late', listener)
  },
  /** 主进程按 `qua:ai/stream` 推来的增量事件（仅含 runId 与事件本体；渲染层再按 runId 归属会话） */
  onAiStream: (cb: (payload: unknown) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, raw: unknown): void => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const r = raw as Record<string, unknown>
      if (typeof r.runId !== 'string' || r.runId === '') return
      cb({ runId: r.runId, event: r.event })
    }
    ipcRenderer.on(AI_STREAM_CHANNEL, listener)
    return () => ipcRenderer.removeListener(AI_STREAM_CHANNEL, listener)
  },
  aiChat: (req: {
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
    reasoning?: string
    mode?: string
    /** 本次 run 的 MCP 作用域；HTTP 提供商忽略 */
    mcpScope?: 'none' | 'read' | 'write'
    /** 需同意档：本轮写工具产出提案（草稿），结束时由用户审阅后应用 */
    proposal?: boolean
    images?: { mime: string; dataUrl: string }[]
    /** 显式请求增量流：主进程通过 `qua:ai/stream` 回推同一 runId 的事件 */
    stream?: boolean
    /** 原生提供方续接请求（只带库/旧绑定/续接成功后的当前增量） */
    nativeSession?: unknown
    /** 迟到子代理 carryover 归属（库 + 对话 id；实例/原轮由主进程推导） */
    carryover?: unknown
    /** CLI Agent 后端；有值时主进程直接走已登录的官方 CLI，不走 HTTP */
    agent?: string
    command?: string
    acpInstanceId?: string
    web?: unknown
    externalMcp?: unknown
    libraryId?: string
    assistantSessionId?: string
    delegation?: boolean
  }): Promise<unknown> => req?.stream === true
    ? streamDelivery.invoke(ticket => ipcRenderer.invoke('qua:ai/chat', req, ticket))
    : ipcRenderer.invoke('qua:ai/chat', req),
  onAiDelegation: (cb: (payload: unknown) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, raw: unknown): void => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      cb(raw)
    }
    ipcRenderer.on('qua:ai/delegation', listener)
    return () => ipcRenderer.removeListener('qua:ai/delegation', listener)
  },
  aiDelegationBind: (info: { sessionId: string; libraryId: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/delegation/bind', info),
  aiDelegationAccept: (info: {
    deliveryId: string
    taskIds: readonly string[]
    sessionId: string
    libraryId: string
  }): Promise<unknown> => ipcRenderer.invoke('qua:ai/delegation/accept', info),
  aiDelegationReject: (info: {
    deliveryId: string
    sessionId: string
    libraryId: string
    reason: string
  }): Promise<unknown> => ipcRenderer.invoke('qua:ai/delegation/reject', info),
  aiDelegationList: (info: { sessionId: string; libraryId: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/delegation/list', info),
  aiDelegationCancel: (info: { taskId: string; sessionId: string; libraryId: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/delegation/cancel', info),
  aiDelegationDisable: (info: { libraryId: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/delegation/disable', info),
  aiUsageList: (info: { libraryId: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/usage/list', info),
  aiUsageClear: (info: { libraryId: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/usage/clear', info),
  attachmentReadPath: (path: string): Promise<unknown> => ipcRenderer.invoke('qua:ai/attachment-read-path', path),
  /** 扫描本机约定技能目录（只回净化后的 id/name/description 元数据，不回路径与正文） */
  aiScanSkills: (info?: { libraryId?: string }): Promise<unknown> => ipcRenderer.invoke('qua:ai/skills/scan', info),
  /** 按需读取本机技能正文（只传 source + 已扫描到的 id 与当前库归属，不回传路径） */
  aiReadSkillBody: (req: { source: string; id: string; libraryId?: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/skills/read', req),
  /** 主进程 qua_ask_user 提问卡（绑定发起它的 runId）；渲染层按 runId 归属会话并原样回响应 */
  onAiQuestionRequest: (cb: (request: { id: string; runId: string; questions: unknown }) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, raw: unknown): void => {
      if (!raw || typeof raw !== 'object') return
      const r = raw as Record<string, unknown>
      if (typeof r.id !== 'string' || r.id === '' || typeof r.runId !== 'string' || !Array.isArray(r.questions)) return
      cb({ id: r.id, runId: r.runId, questions: r.questions })
    }
    ipcRenderer.on('qua:ai/question', listener)
    return () => ipcRenderer.removeListener('qua:ai/question', listener)
  },
  /** 主进程侧超时/取消后通知把仍 pending 的卡片落为终态（不误收迟到答案） */
  onAiQuestionResolved: (cb: (event: { id: string; status: 'cancelled' | 'expired'; reason?: string }) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, raw: unknown): void => {
      if (!raw || typeof raw !== 'object') return
      const r = raw as Record<string, unknown>
      if (typeof r.id !== 'string' || r.id === '') return
      if (r.status !== 'cancelled' && r.status !== 'expired') return
      cb({ id: r.id, status: r.status, ...(typeof r.reason === 'string' && r.reason !== '' ? { reason: r.reason } : {}) })
    }
    ipcRenderer.on('qua:ai/question-resolved', listener)
    return () => ipcRenderer.removeListener('qua:ai/question-resolved', listener)
  },
  respondAiQuestion: (id: string, response: unknown): void => {
    ipcRenderer.send('qua:ai/question-result', id, response)
  },
  /** 同步网页工具配置给主进程（整份替换；不含密钥） */
  aiWebConfig: (cfg: unknown): void => {
    ipcRenderer.send('qua:ai/web-config', cfg)
  },
  /** 设置页测试网页搜索 */
  aiWebTest: (req: { web?: unknown; query?: string }): Promise<unknown> => ipcRenderer.invoke('qua:web/test', req),
  /** 设置页探测外部 MCP 服务器 */
  aiMcpProbe: (server: unknown): Promise<unknown> => ipcRenderer.invoke('qua:ai/mcp-probe', server),
  /** 检测本机 CLI Agent（只返回状态/版本/模型名，不返回任何凭据）；force 绕过模型发现缓存 */
  aiAgentsDetect: (overrides?: Record<string, string>, force?: boolean): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/agents/detect', overrides ?? {}, force === true),
  /** 读取 CLI Agent 的实际额度（只回额度窗口/账户标签/失败码；不含凭据） */
  aiQuotaRead: (req: { configId: string; agent?: string; command?: string }): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/quota/read', req),
  /** 探测已启用的通用 ACP 实例能力（只发 initialize + 空 session/new，不回传凭据） */
  aiAcpProbe: (instance: unknown): Promise<unknown> => ipcRenderer.invoke('qua:ai/acp/probe', instance),
  aiAcpAuthenticate: (instance: unknown, methodId: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/acp/authenticate', instance, methodId),
  aiAcpCatalog: (): Promise<import('../src/core/ai/acp-catalog.ts').AcpCatalogResult> => ipcRenderer.invoke('qua:ai/acp/catalog'),
  aiAcpRegistrySync: (instances: unknown): Promise<unknown> => ipcRenderer.invoke('qua:ai/acp/registry', instances),
  /** 打开各 CLI Agent 的官方登录流程（固定 argv，不经 shell） */
  aiAgentLogin: (id: string, command?: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/agents/login', { id, ...(command !== undefined ? { command } : {}) }),
  /** 写／清一条配置的密钥（空串＝清空）；值只往钥匙串去 */
  aiSetSecret: (configId: string, secret: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:ai/set-secret', configId, secret),
  /** 这条配置有没有密钥（表单只显示「有／没有」，不回显值） */
  aiHasSecret: (configId: string): Promise<unknown> => ipcRenderer.invoke('qua:ai/has-secret', configId),

  /**
   * **同步**（钥匙与一次同步）。
   *
   * 为什么全在主进程：密钥不进渲染层（这是同步的一条安全边界）。
   * 渲染层只说「生成 / 解锁 / 同步」，拿回来的是**状态与错误码**，不是密钥本身。
   * 唯一的例外是 `recoveryCode`：用户必须看到它一次才能保存——那是一次性展示，
   * 拿到之后渲染层只用来显示，不参与任何加解密。
   */
  syncStatus: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/status'),
  /** 把库身份与桶对齐（桶是权威；失败不阻断同步） */
  syncEnsureMeta: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/ensure-meta'),
  syncCreateKey: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/create-key'),
  syncUnlock: (code: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/unlock', code),
  /** 加入已有库：先探钥（只读），再写入本机 key state */
  syncProbeKey: (raw: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/probe-key', raw),
  syncAdoptKey: (raw: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/adopt-key', raw),
  syncMarkJoinPending: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/mark-join-pending'),
  syncClearJoinPending: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/clear-join-pending'),
  syncExportKey: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/export-key'),
  /** 同步存到哪：在用哪种、每种填过什么、哪几种有密钥（密钥本身不出主进程） */
  syncTargetGet: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/target-get'),
  /** 保存一种存储并改用它（密钥进钥匙串，非密钥进库设置） */
  syncTargetSet: (kind: string, values: unknown): Promise<unknown> => ipcRenderer.invoke('qua:sync/target-set', kind, values),
  /** 自动同步的开关 */
  syncAutoSet: (on: boolean): Promise<unknown> => ipcRenderer.invoke('qua:sync/auto-set', on),
  /** 选同步文件夹（系统对话框） */
  syncPickFolder: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/pick-folder'),
  /** 试一下在用的存储，顺带看里面有没有已存在的库 */
  syncTestConnector: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/test-connector'),

  /** 跑一轮资产同步（主进程持有字节与存储；referenced 由渲染层从格算） */
  syncAssets: (referenced: string[]): Promise<unknown> => ipcRenderer.invoke('qua:sync/assets', referenced),

  /** 能不能同步（渲染层跑引擎之前问一次） */
  syncReady: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/ready'),
  /** 跑完一轮之后报一次（只为让「上次同步」有值） */
  syncMarkSynced: (at: number): Promise<unknown> => ipcRenderer.invoke('qua:sync/mark-synced', at),

  /**
   * **引擎的六个端口**（渲染层跑协议，主进程给能力）。
   *
   * 字节一律用 `ArrayBuffer`：结构化克隆搬 buffer，搬 view 会丢偏移。
   */
  syncSeal: (kind: string, epoch: number, dev: string | null, seq: number | null, plain: ArrayBuffer): Promise<unknown> =>
    ipcRenderer.invoke('qua:sync/seal', kind, epoch, dev, seq, plain),
  syncOpen: (kind: string, epoch: number, dev: string | null, seq: number | null, bytes: ArrayBuffer): Promise<unknown> =>
    ipcRenderer.invoke('qua:sync/open', kind, epoch, dev, seq, bytes),
  syncStorePut: (name: string, bytes: ArrayBuffer): Promise<unknown> => ipcRenderer.invoke('qua:sync/store-put', name, bytes),
  syncStoreGet: (name: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/store-get', name),
  syncStoreList: (prefix: string, startAfter?: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:sync/store-list', prefix, startAfter),
  syncStoreListPrefixes: (prefix: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/store-list-prefixes', prefix),
  syncStoreListWithTime: (prefix: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/store-list-with-time', prefix),
  syncStoreDelete: (name: string): Promise<unknown> => ipcRenderer.invoke('qua:sync/store-delete', name),
  syncStoreDeleteMany: (names: string[]): Promise<unknown> => ipcRenderer.invoke('qua:sync/store-delete-many', names),
  syncBookLoad: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/book-load'),
  syncBookCtxs: (pairs: { dev: string; seq: number }[]): Promise<unknown> => ipcRenderer.invoke('qua:sync/book-ctxs', pairs),
  syncSubtreeIds: (ids: string[]): Promise<unknown> => ipcRenderer.invoke('qua:sync/subtree-ids', ids),
  syncBookFlush: (delta: unknown): Promise<unknown> => ipcRenderer.invoke('qua:sync/book-flush', delta),
  /** 快照恢复待办：fork 出来的新库第一轮同步读它（`bootstrap({ name })` 后清） */
  syncRestorePending: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/restore-pending'),
  syncClearRestorePending: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/clear-restore-pending'),
  /** 恢复即 fork：从一份远端快照造一个新库（主进程建目录、复制钥匙与连接器） */
  syncForkSnapshot: (snapshotName: string, name: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:sync/fork-snapshot', snapshotName, name),
  syncSnapshotState: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/snapshot-state'),
  /** 同步读面：脏块／全量开始／按块哈希／按包版本／孤儿哈希 */
  syncChangesTake: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/changes-take'),
  syncBeginFull: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/begin-full'),
  syncHashes: (ids: SyncHashRequest): Promise<unknown> => ipcRenderer.invoke('qua:sync/hashes', ids),
  syncVersions: (keys: string[]): Promise<unknown> => ipcRenderer.invoke('qua:sync/versions', keys),
  syncStateHashes: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/state-hashes'),
  syncOrphanHashes: (): Promise<unknown> => ipcRenderer.invoke('qua:sync/orphan-hashes'),

  /** 资产（内容寻址；字节走 ArrayBuffer；地址由主进程的 `qua-asset://` 协议接住） */
  assetIndex: (): Promise<unknown> => ipcRenderer.invoke('qua:assets/index'),
  /** 读一份资产的字节（同步上传要它）；按 hash，不按路径 */
  assetRead: (hash: string): Promise<unknown> => ipcRenderer.invoke('qua:assets/read', hash),
  /** 按 hash 落一份字节（同步下载要它）；字节与 hash 不符会被拒 */
  assetPutByHash: (hash: string, bytes: ArrayBuffer, mime: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:assets/put-by-hash', hash, bytes, mime),
  assetPut: (bytes: ArrayBuffer, mime: string, dims?: { w?: number; h?: number }): Promise<unknown> =>
    ipcRenderer.invoke('qua:assets/put', bytes, mime, dims ?? {}),
  /** 本机文件的磁盘路径（拖放/选文件）：大文件走它流式落库，字节不进渲染层内存；没有路径 ⇒ 空串 */
  assetPathForFile: (file: File): string => webUtils.getPathForFile(file),
  /** 按路径流式落一份字节进库（主进程读文件；渲染层只给地址） */
  assetPutPath: (path: string): Promise<unknown> => ipcRenderer.invoke('qua:assets/put-path', path),
  /** 删除库内资产（字节＋行＋随行派生记录；只由无引用清理调用） */
  assetDelete: (hashes: string[]): Promise<unknown> => ipcRenderer.invoke('qua:assets/delete', hashes),
  /** 来源互转与打开（路径解析全在主进程；渲染层只给来源描述） */
  assetCopyIntoLibrary: (ref: unknown): Promise<unknown> => ipcRenderer.invoke('qua:assets/copy-into-library', ref),
  assetOpenSource: (src: unknown): Promise<unknown> => ipcRenderer.invoke('qua:assets/open-source', src),
  assetExportSource: (src: unknown, name: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:assets/export-source', src, name),
  assetReferenceFromHash: (hash: string, name: string): Promise<unknown> =>
    ipcRenderer.invoke('qua:assets/reference-from-hash', hash, name),
  /** 选一个本机文件登记成外部引用；只回 `{rootId, 相对路径, mime, size, mtime}` */
  externalPickMedia: (): Promise<unknown> => ipcRenderer.invoke('qua:external/pick'),
  /** 已知路径（拖入/自动化）登记成外部引用；路径由主进程校验，渲染层不读它 */
  externalRegisterPath: (path: string): Promise<unknown> => ipcRenderer.invoke('qua:external/register', path),
  /** 一批外部引用此刻的状态（渲染层只探可见项） */
  externalProbe: (refs: unknown[]): Promise<unknown> => ipcRenderer.invoke('qua:external/probe', refs),
  /** 设备上登记的根与状态（设置面用；path 只在设置/详情里显示） */
  externalRoots: (): Promise<unknown> => ipcRenderer.invoke('qua:external/roots'),
  /** 重新定位一个根（弹目录选择；根 id 不变） */
  externalRemap: (rootId: string): Promise<unknown> => ipcRenderer.invoke('qua:external/remap', rootId),
  /** OCR：缺口游标一页（只回行头）／单 hash 状态／批量文本／引用方候选反查 */
  assetOcrGap: (q: { rev: number; afterAt?: number; afterHash?: string; limit: number }): Promise<unknown> =>
    ipcRenderer.invoke('qua:assets/ocr-gap', q),
  assetOcrState: (hash: string): Promise<unknown> => ipcRenderer.invoke('qua:assets/ocr-state', hash),
  assetOcrTexts: (hashes: string[]): Promise<unknown> => ipcRenderer.invoke('qua:assets/ocr-texts', hashes),
  assetRefBlocks: (hashes: string[]): Promise<unknown> => ipcRenderer.invoke('qua:library/asset-ref-blocks', hashes),

  /**
   * 关闭握手：主进程发 `qua:flush`，这里把待落盘的那批发出去再回 ack。
   *
   * 为什么要有这条：渲染层的落盘是 250ms 防抖，关窗那一刻可能还有一笔没发出去。
   * 不握手就是「关掉重开少最后一句」。
   */
  onFlush: (cb: () => boolean | Promise<boolean>): void => {
    ipcRenderer.on('qua:flush', (_event, requestId: unknown) => {
      void (async () => {
        let ok = false
        try {
          ok = (await cb()) === true
        } catch {
          ok = false
        }
        ipcRenderer.send('qua:flush/ack', { requestId, ok })
      })()
    })
    ipcRenderer.send('qua:flush/ready')
  },
}

/* ------------------------------------------------------------ 原生控件条与原生菜单主题 */

/**
 * Windows/Linux 的窗口控件条由系统绘制。不显式给它颜色，右边缘就会出现一条
 * 系统灰，与网页顶栏不是同一张纸。这里从 body / #topbar 现读解析后的 token 色，
 * 换主题时 MutationObserver 会再送一次；颜色只走 IPC，不暴露给页面。
 *
 * 同一份载荷顺带送主题档位：原生菜单（含正文选区右键菜单）由 Electron/系统按
 * `nativeTheme` 选亮暗，主进程靠档位把菜单切到与页面同一档。
 */
/**
 * 页面缩放（Ctrl +/-/0、菜单 role、滚轮）同时作用于内容和操作界面。
 * 仅窗口顶栏和路径栏需要反向补偿，保持与系统控件一致的物理高度。
 * ⚠️ 必须用精确的 webFrame.getZoomFactor()，不能从 env(titlebar-area-height) 反推：
 * env 会按 CSS 像素取整，导致非整数缩放档（如 175%）顶栏尺寸与位置发生变化。
 */
function syncPageZoom(): void {
  const root = document.documentElement
  if (!root) return
  const zoom = pageZoomCssVars(webFrame.getZoomFactor())
  root.style.setProperty('--qua-page-zoom', zoom.zoom)
  root.style.setProperty('--qua-page-zoom-inv', zoom.inverse)
}
let lastChromeKey = ''
function sendChromeColors(): void {
  const body = document.body
  if (!body) return
  const topbar = document.getElementById('topbar')
  const color = TITLEBAR_OVERLAY_COLOR
  const symbolColor = getComputedStyle(topbar ?? body).color
  if (!symbolColor) return
  const theme = parseChromeTheme(body.dataset.theme ?? body.dataset.themeMode)
  const key = chromePayloadKey(color, symbolColor, theme)
  if (key === lastChromeKey) return
  lastChromeKey = key
  ipcRenderer.send('qua:window-chrome', theme ? { color, symbolColor, theme } : { color, symbolColor })
}
function watchChromeColors(): void {
  syncPageZoom()
  sendChromeColors()
  const body = document.body
  if (!body) return
  new MutationObserver(sendChromeColors).observe(body, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-theme-mode', 'style'],
  })
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', sendChromeColors)
  // 页面缩放会改变布局视口大小（触发 window resize）；同步反向补偿变量
  window.addEventListener('resize', syncPageZoom)
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', watchChromeColors, { once: true })
} else {
  watchChromeColors()
}

contextBridge.exposeInMainWorld('kb', {
  shellInfo: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('kb:shell/info'),
  /** 界面语言：把 renderer 选定的档位告诉主进程，菜单文案随之重建 */
  setLocale: (locale: string): void => {
    ipcRenderer.send('kb:locale/set', locale)
  },
  kernel,
})

contextBridge.exposeInMainWorld('qua', qua)
