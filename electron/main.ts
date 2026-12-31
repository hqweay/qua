/**
 * Electron 主进程。
 *
 * 承****：主进程**不含业务逻辑**。它只做五件壳的事：
 *   ① 定名字与数据目录（`net.leay.qua` / 六个子目录）
 *   ② 建窗口（含尺寸/位置记忆）
 *   ③ 装 macOS 规范的中文应用菜单
 *   ④ 生命周期（`whenReady` / `activate` / `window-all-closed`）
 *   ⑤ 给内核留一条 MessageChannel 端口通道（`attachKernel`：内核进程与渲染进程的握手入口）
 *
 * 编辑器、命令表、绑定表、localStorage 持久化**全在 renderer（`../src/`）里**，
 * 这个文件一行都不碰它们——它连 `src/` 里的任何东西都没 import。
 */
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  shell,
  type MenuItemConstructorOptions,
  webContents,
} from 'electron'
import { createHttpTransports } from './net/transport.ts'
import { fetchLinkTitle } from './link-title.ts'
import { guardVideoGuests, registerVideo } from './video.ts'
import { registerWidget } from './widget.ts'
import { WIDGET_SCHEME } from '../src/core/widget/widget.ts'
import { checkExternalUrl } from '../src/core/relations/link.ts'
import { fetchLinkFavicon } from './link-favicon.ts'
import { contextSelectionHasContent, textMenuTemplate } from './context-menu.ts'
import { parseChromeTheme, stepPageZoom, TITLEBAR_H, TITLEBAR_OVERLAY_COLOR } from './window-chrome.ts'
import { API_PORT, createApiServer, type ApiServer } from './api-server.ts'
import { createApiTokenStore, type ApiTokenStore } from './api-token.ts'
import { MachineGateway } from './machine-gateway.ts'
import { installCliCommand } from './cli-install.ts'
import { APP_ID, resolveQuaDataRoot } from './data-paths.ts'
import { machineMcpUrl } from '../src/core/api/addressing.ts'
import { LanServer } from './lan-server.ts'
import { listSystemFonts } from './fonts.ts'
import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { stat as statAsync } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path'
// 文案字典与 renderer **共用同一份**（`src/core/msg.ts` 是零依赖叶子）。菜单是用户可见文案，
import { setLocale, t } from '../src/core/infra/msg'
import { BLOCK_LINK_SCHEME, parseBlockLink } from '../src/core/identity/block-link.ts'
import {
  APP_SCHEME,
  ASSET_SCHEME,
  EXTERNAL_SCHEME,
  THUMB_SCHEME,
  assetKindOf,
  isAssetHash,
} from '../src/core/infra/assets.ts'
import {
  listExternalRoots,
  pickExternalMedia,
  probeSources,
  registerExternalFile,
  remapExternalRootViaDialog,
  resolveExternalFile,
  withTimeout,
} from './external/roots.ts'
import { isAssetRefValue } from '../src/core/model/model.ts'
import { createCoverService } from './external/covers.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { isErrorFamily, isErrorWhere } from '../src/core/infra/diag-events.ts'
import { libraryDir, loadRegistry } from './library/registry.ts'
import {
  aiRunOutcomeOf,
  createRecorder,
  type AiRunAgent,
  type AiRunSurface,
} from './diagnostics/recorder.ts'
import { LibraryManager, type OpenFailure } from './library/windows.ts'
import { focusMainWindowOrRetry } from './library/launch.ts'
import { KernelRegistry } from './kernel-registry.ts'
import { installQuickNote } from './quick-note.ts'
import { createBossKeyController } from './boss-key.ts'
import { createPluginStore } from './plugins.ts'
import { createPluginMarket } from './market.ts'
import { PLUGIN_SCHEME } from '../src/core/plugin/panel.ts'
import { createBackgroundResident, residentTrayMenuTemplate } from './background-resident.ts'
import { trayIconCandidates, trayIconRepresentations } from './tray-icon.ts'
import { createUpdater, type Updater, type UpdaterStatus } from './updates/index.ts'
import { chat as aiChat, hasSecret as aiHasSecret, probe as aiProbe, readSecretForMain, setSecret as aiSetSecret } from './ai/service.ts'
import { readQuota as readAiQuota } from './ai/quota.ts'
import { readLocalAgentSkillBody, scanLocalAgentSkills } from './ai/skills.ts'
import { createWebToolkit, probeMcpServer, type WebToolkit } from './ai/web.ts'
import { normalizeWebPrefs, type AiWebPrefs } from '../src/core/ai/web.ts'
import {
  externalMcpForScope, normalizeExternalMcpServer, normalizeExternalMcpServersPrefs,
  toAgentExternalMcpServers, type AgentExternalMcpServer,
} from '../src/core/ai/mcp-servers.ts'
import { detectAgents as detectCliAgents, loginAgent as loginCliAgent, runAcpAgentChat, runAgentChat } from '../src/core/ai/agents.ts'
import { nativeSessionProviderInstance, normalizeAgentNativeSessionRequest, type AgentNativeSessionRequest } from '../src/core/ai/native-sessions.ts'
import { normalizeAiLateSubagentMessage, type AgentCarryoverContext } from '../src/core/ai/subagent-carryover.ts'
import { acpInstanceFingerprint, emptyAcpCapabilities, isAcpInstanceId, normalizeAcpInstance } from '../src/core/ai/acp-registry.ts'
import type { AcpProbeResult } from '../src/core/ai/acp-probe.ts'
import { loadAcpCatalog } from './ai/acp-catalog.ts'
import { AI_STREAM_CHANNEL, finishAiStream } from './ai/stream-delivery.ts'
import { acpRouteIdentity } from '../src/core/ai/acp-route.ts'
import { askAcpPermission, type AcpPermissionRequest } from '../src/core/ai/acp-permission.ts'
import { agentDefinition } from '../src/core/ai/agent-defs.ts'
import { isAiHttpProtocol, isCliAgentId, type AiHttpProtocol, type CliAgentId } from '../src/core/ai/config.ts'
import { agentRunBudgetKey, createAgentHostOps, disposeOpenCodeAcpPool, onAcpLateSubagent, pauseAgentRunBudgetDuring, probeAcpAgent, releaseAcpCarryovers, resolveRegisteredAcpInstance, syncAcpRegistry } from './ai/agents.ts'
import type { McpScope } from './mcp.ts'
import { createQuestionBroker, QUESTION_TIMEOUT_DEFAULT_MS } from './ai/question-broker.ts'
import { createDelegationService, type DelegatedTaskCaller, type DelegationService } from './ai/delegation.ts'
import type { DelegatedTaskOwnerCaller, DelegatedTaskTarget } from '../src/core/ai/delegation.ts'
import { runDelegatedChildTask } from './ai/delegation-child.ts'
import { createTokenUsageStore, type TokenUsageStore } from './ai/token-usage.ts'
import { buildTokenUsageRecord, type AiUsageTokens, type TokenUsageProvider } from '../src/core/ai/token-usage.ts'
import type { AiQuestionOutcome, AiQuestionRequest } from '../src/core/ai/question.ts'
import type { AiPlan } from '../src/core/ai/plan.ts'
import { ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES, ASSISTANT_ATTACHMENT_MAX_BYTES, assistantImageMime, attachmentKindOf } from '../src/core/ai/assistant-attachments.ts'
import { sanitizeAiStreamEventForIpc, type AiStreamEvent } from '../src/core/ai/stream.ts'
import type { AiRunStats } from '../src/core/ai/provider.ts'
import { initCrypto } from './sync/envelope.ts'
const BOOT_T0 = Date.now()

/**
 * 资产协议必须在 `app.ready` **之前**登记特权（登记晚了不生效，且没有报错）。
 *
 * `stream: true`：大图靠流式读取，不把整份字节先读进主进程内存。
 * `secure: true`：它和 `https:` 同级 —— 页面是 `file://`/`localhost` 的安全上下文，
 * 一条非 secure 的自定义协议会被混合内容规则拦掉。
 * `corsEnabled: true`：**阅读器用 `fetch` 取书**（不是 `<img>`）。缺这一条，
 * pdf.js 连请求都发不出去，报 `Unexpected server response (0)`，而协议处理器一次都不会被调用。
 *
 * `qua-app://` 同型：PDF 引擎的 cmaps／standard_fonts／wasm 也是 `fetch` 取的，
 * 桌面版页面在 `file://` 下不能 fetch 本地文件。
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    scheme: EXTERNAL_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    scheme: PLUGIN_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: false, stream: true, corsEnabled: true },
  },
  {
    scheme: WIDGET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    scheme: THUMB_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
])

/** dev：脚本 `scripts/dev.mjs` 把 vite 的地址塞进来；prod：加载 `dist/index.html` */
const DEV_URL = process.env.KB_DEV_SERVER_URL ?? null

/* ------------------------------------------------------------ 名字与数据目录 */

/** 显示名（菜单、设置·关于）——走字典，不硬编码；菜单档位先按系统语言定，renderer 之后可用 IPC 改 */
setLocale(/^zh\b/i.test(app.getLocale()) ? 'zh' : 'en')
const APP_NAME = t('app.name')
/** 英文名：`app.setName()` 用这个（**不进任何文件路径**） */
const APP_SLUG = 'qua'


// ⚠️ 必须在任何 `getPath('userData')` 之前调用
app.setName(APP_SLUG)

/**
 * ⚠️ **必须显式指定 userData**：Electron 默认拿 `productName` 当目录名，
 * 而我们的 `productName` 是中文「相」⇒ 不管的话数据会落在
 * `~/Library/Application Support/相/`（**中文路径**：脚本、日志、备份工具到处是坑）。
 *
 * 例外：命令行显式给了 `--user-data-dir=` 就不覆盖——这是**用户/自检脚本的显式选择**，
 * 壳不该把它悄悄改回去（`checks/electron-smoke.mjs` 就靠它把数据关在仓内，
 * 因为本仓沙箱不允许写 `$HOME/Library/Application Support`）。
 */
const argvUserDataDir = process.argv.find((a) => a.startsWith('--user-data-dir='))
const USER_DATA = argvUserDataDir
  ? argvUserDataDir.slice('--user-data-dir='.length)
  : join(app.getPath('appData'), APP_ID)

app.setPath('userData', USER_DATA)
// 打出来：排障时第一个要问的就是「数据到底落在哪」（也方便自检脚本核对）
console.log(`[shell] userData = ${USER_DATA}${argvUserDataDir ? '（命令行 --user-data-dir 覆盖）' : ''}`)

/** 数据目录布局（承上级定的形状，全英文小写）；`logs` 之外 v1 只占位，见目录内 README */
const DATA_DIRS = ['kb', 'logs', 'cache', 'plugins', 'backups', 'tmp'] as const

// ⚠️ 建目录失败**不能让 app 起不来**（只读盘、权限异常、沙箱……）：能用的功能照样用，
// 只是没有持久化。所以这里是 warn 而不是 throw —— 起不来比存不下严重得多。
try {
  for (const d of DATA_DIRS) mkdirSync(join(USER_DATA, d), { recursive: true })
  // 日志与崩溃转储收进数据目录（默认散在 ~/Library/Logs 下，和「一个目录装走全部状态」冲突）
  app.setPath('logs', join(USER_DATA, 'logs'))
  app.setPath('crashDumps', join(USER_DATA, 'logs', 'crashes'))
} catch (e) {
  console.warn(`[shell] 数据目录建不出来（继续跑，本次不会有持久化）：${USER_DATA} — ${e instanceof Error ? e.message : String(e)}`)
}

// 目录用途说明：**只在缺失时写**，绝不覆盖用户改过的内容
for (const rel of ['README.md', 'kb/README.md']) {
  const dest = join(USER_DATA, rel)
  if (existsSync(dest)) continue
  try {
    writeFileSync(dest, readFileSync(join(app.getAppPath(), 'electron', 'userdata', rel), 'utf8'))
  } catch (e) {
    console.warn(`[shell] 数据目录说明写不进去（不影响使用）：${rel} — ${e instanceof Error ? e.message : String(e)}`)
  }
}

/* ------------------------------------------------------------ 窗口尺寸/位置记忆 */

interface WinState {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

const DEFAULT_STATE: WinState = { width: 1180, height: 820 }

const statePath = (): string => join(USER_DATA, 'window-state.json')

function readState(): WinState {
  try {
    const raw = JSON.parse(readFileSync(statePath(), 'utf8')) as Partial<WinState>
    if (typeof raw?.width !== 'number' || typeof raw?.height !== 'number') return DEFAULT_STATE
    // 只挡住明显荒谬的值；**不在这里做「窗口是否还在某块屏上」的智能判断**（多屏拔线场景留给后续）
    return {
      x: typeof raw.x === 'number' ? raw.x : undefined,
      y: typeof raw.y === 'number' ? raw.y : undefined,
      width: Math.max(720, Math.round(raw.width)),
      height: Math.max(480, Math.round(raw.height)),
      maximized: raw.maximized === true,
    }
  } catch {
    return DEFAULT_STATE // 首次启动 / 文件坏了：都不是错误
  }
}

let stateTimer: NodeJS.Timeout | null = null

function scheduleWriteState(win: BrowserWindow): void {
  if (stateTimer) clearTimeout(stateTimer)
  stateTimer = setTimeout(() => {
    stateTimer = null
    if (win.isDestroyed()) return
    const b = win.getNormalBounds() // 最大化/全屏时记的是「还原后」的尺寸，不是屏幕尺寸
    const next: WinState = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: win.isMaximized(),
    }
    try {
      writeFileSync(statePath(), JSON.stringify(next, null, 2))
    } catch (e) {
      console.warn('[shell] 窗口状态写盘失败（不影响使用）', e)
    }
  }, 400)
}

/** 本机接口服务（whenReady 里启）：token 与运行态住主进程，设置面经 IPC 看/轮换。 */
let apiTokenStore: ApiTokenStore | null = null
let apiServer: ApiServer | null = null
let apiBoundPort: number | null = null
let lanServer: LanServer | null = null
interface AiMcpTokenEntry {
  scope: McpScope
  senderId: number
  runId: string
  proposal?: boolean
  libraryId?: string
  sessionId?: string
  /** 本轮低权限数据上下文（只经只读 MCP 工具返回，不进系统提示） */
  turnContext?: string
  controller?: AbortController
  streamOnEvent?: (event: AiStreamEvent) => void
  /** 仅显式允许委派的助手请求持有；子运行 token 永不携带 */
  delegation?: { target: DelegatedTaskTarget }
}
/** 每个 CLI Agent run 的临时 MCP token（只认 `/mcp`，run 结束即删；不暴露网页工具） */
const aiMcpTokens = new Map<string, AiMcpTokenEntry>()

function safeDelegationKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (text === '' || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) return null
  return text
}
/** 渲染层同步来的当前网页搜索/抓取配置（全局 API token 的 MCP 调用用） */
let aiWebPrefs: AiWebPrefs | undefined
function questionTimeoutFromEnv(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw)
  if (!Number.isFinite(value)) return QUESTION_TIMEOUT_DEFAULT_MS
  return Math.max(250, Math.min(600_000, Math.floor(value)))
}
const questionBroker = createQuestionBroker({
  timeoutMs: questionTimeoutFromEnv(process.env.QUA_QUESTION_TIMEOUT_MS),
  sendQuestion: (senderId, payload) => {
    const wc = webContents.fromId(senderId)
    if (!wc || wc.isDestroyed()) return false
    try {
      wc.send('qua:ai/question', payload)
      return true
    } catch {
      return false
    }
  },
  sendResolved: (senderId, payload) => {
    const wc = webContents.fromId(senderId)
    if (!wc || wc.isDestroyed()) return
    try {
      wc.send('qua:ai/question-resolved', payload)
    } catch {
      /* 窗口关闭中 */
    }
  },
})
function askMcpQuestion(token: string | undefined, request: AiQuestionRequest): Promise<AiQuestionOutcome> {
  const entry = token !== undefined && token !== '' ? aiMcpTokens.get(token) : undefined
  if (!entry) {
    return Promise.resolve({
      status: 'unavailable',
      message: 'qua_ask_user is only available from an active Qua assistant chat',
    })
  }
  return pauseAgentRunBudgetDuring(
    agentRunBudgetKey(entry.senderId, entry.runId),
    () => questionBroker.ask({ senderId: entry.senderId, token: token ?? '', runId: entry.runId, request }),
  )
}
ipcMain.on('qua:ai/question-result', (e, id: unknown, raw: unknown) => {
  if (typeof id !== 'string' || id === '') return
  questionBroker.respond(e.sender.id, id, raw)
})
/* ------------------------------------------------------------ 壳信息（不是业务：只是版本/平台/路径） */

ipcMain.handle('kb:shell/info', () => ({
  name: APP_NAME,
  slug: APP_SLUG,
  appId: APP_ID,
  appVersion: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  v8: process.versions.v8,
  platform: process.platform,
  arch: process.arch,
  isDev: Boolean(DEV_URL),
  /** 让自检/排障能**一眼看到数据到底落在哪**（本项是「不许出现中文路径」的直接证据） */
  userData: app.getPath('userData'),
  logs: app.getPath('logs'),
  locale: app.getLocale(),
  dataDirs: DATA_DIRS,
}))

/** renderer 定档后告知：菜单文案走同一档（renderer 重载不会重跑主进程，所以要主动重建） */
ipcMain.on('kb:locale/set', (_e, locale: unknown) => {
  if (locale !== 'zh' && locale !== 'en') return
  setLocale(locale)
  Menu.setApplicationMenu(buildMenu())
})

/**
 * 顶栏 token 回送给原生控件条。不设 `color` / `symbolColor` 时，Windows 会在右边缘
 * 画一条自己的灰带，把网页顶栏割成两截；颜色在网页侧现读，壳里不另存调色板。
 *
 * 同一份载荷还带主题档位，同步到 `nativeTheme.themeSource`：Windows/Linux 上
 * Electron 画的原生菜单（正文选区右键菜单等）按它选亮暗，不同步会与应用暗色主题分叉。
 * 档位是原样的 `system`／`light`／`dark`，所以 `system` 仍跟随系统外观。
 */
ipcMain.on('qua:window-chrome', (e, payload: unknown) => {
  if (!payload || typeof payload !== 'object') return
  const { color, symbolColor, theme } = payload as { color?: unknown; symbolColor?: unknown; theme?: unknown }
  const themeSource = parseChromeTheme(theme)
  if (themeSource) nativeTheme.themeSource = themeSource
  const cssColor = /^(?:#[\da-f]{3,8}|rgba?\([^)]*\))$/i
  if (typeof color !== 'string' || typeof symbolColor !== 'string') return
  if (!cssColor.test(color) || !cssColor.test(symbolColor)) return
  if (process.platform === 'darwin') return
  // 顶栏在页面缩放下由渲染侧反向补偿、保持基准物理高；控件条高度因此固定不变。
  BrowserWindow.fromWebContents(e.sender)?.setTitleBarOverlay({
    height: TITLEBAR_H,
    color: TITLEBAR_OVERLAY_COLOR,
    symbolColor,
  })
})

/* ------------------------------------------------------------ 老板键（全局隐藏/恢复） */

/**
 * 老板键住壳的原因：`globalShortcut` 只能在主进程注册、必须在 app ready 之后；
 * 渲染层只给 canonical 键形，主进程负责注册/换键失败回执（不静默）与隐藏/恢复窗口。
 * 偏好持久化在设备态 `prefs.bossKey`，启动与改键时由设置面经 IPC 同步过来。
 */
const bossKey = createBossKeyController({
  shortcuts: {
    register: (accelerator, onTrigger) => globalShortcut.register(accelerator, onTrigger),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
  },
  windows: () => BrowserWindow.getAllWindows(),
  platform: process.platform,
})
ipcMain.handle('qua:boss-key/set', (_e, key: unknown) => bossKey.apply(key))

/* ------------------------------------------------------------ 后台常驻（系统托盘） */

/**
 * 托盘与隐藏只住壳：设备偏好由 renderer 经 `qua:background/set` 同步过来，
 * 这里只持有运行期状态（启用 = 托盘已创建成功）。托盘不可用一律回 `unavailable`，
 * 关窗仍走原关闭握手，绝不隐藏出无法恢复的窗口。
 */
/** 托盘只收小图标：源图按平台 DPI 档缩出多份 representation，避免 256/512 大图被系统硬缩放。 */
function scaleTrayIcon(source: Electron.NativeImage): Electron.NativeImage {
  if (source.isEmpty()) return source
  const out = nativeImage.createEmpty()
  for (const rep of trayIconRepresentations(process.platform)) {
    try {
      const resized = source.resize({ width: rep.size, height: rep.size, quality: 'best' })
      if (resized.isEmpty()) continue
      const size = resized.getSize()
      out.addRepresentation({
        scaleFactor: rep.scaleFactor,
        width: size.width,
        height: size.height,
        buffer: resized.toPNG(),
      })
    } catch {
      // 单个缩放档失败不拖垮整个托盘，其它档仍在
    }
  }
  return out.isEmpty() ? source : out
}

async function loadTrayIcon(): Promise<Electron.NativeImage> {
  for (const p of trayIconCandidates({
    platform: process.platform,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  })) {
    if (!existsSync(p)) continue
    const img = nativeImage.createFromPath(p)
    if (img.isEmpty()) continue
    const sized = scaleTrayIcon(img)
    if (!sized.isEmpty()) return sized
  }
  try {
    const icon = await app.getFileIcon(process.execPath, { size: 'normal' })
    if (!icon.isEmpty()) {
      const sized = scaleTrayIcon(icon)
      if (!sized.isEmpty()) return sized
    }
  } catch {
    // 取 exe 图标失败时按不可用处理（由控制器保持关闭）
  }
  return nativeImage.createEmpty()
}

const resident = createBackgroundResident({
  createTray: async (actions) => {
    let tray: Tray | null = null
    try {
      const icon = await loadTrayIcon()
      if (icon.isEmpty()) return null
      tray = new Tray(icon)
      tray.setToolTip(APP_NAME)
      tray.setContextMenu(
        Menu.buildFromTemplate(
          residentTrayMenuTemplate({ show: t('tray.show'), quit: t('tray.quit') }, actions),
        ),
      )
      tray.on('click', actions.show)
      const handle = tray
      return {
        isDestroyed: () => handle.isDestroyed(),
        destroy: () => {
          if (!handle.isDestroyed()) handle.destroy()
        },
      }
    } catch (e) {
      console.warn('[tray] background resident tray unavailable', e)
      try {
        if (tray && !tray.isDestroyed()) tray.destroy()
      } catch {
        // 创建失败后的清理失败不覆盖 unavailable 回执
      }
      return null
    }
  },
  windows: () => BrowserWindow.getAllWindows(),
  show: () => revealApp(),
  quit: () => app.quit(),
})
ipcMain.handle('qua:background/set', (_e, enabled: unknown) => resident.apply(enabled))

/* ------------------------------------------------------------ 窗口 */

/**
 * 库根：`~/Documents/Qua/`。测试用 `--qua-data-dir=` 覆盖，
 * 与 `--user-data-dir=` **分开**——后者是 Electron 的 app 数据（缓存/日志），
 * 前者是**用户的库**。混成一个的话自检脚本会把测试库写进用户文档目录。
 *
 * ⚠️ **但给了 `--user-data-dir=` 时，库根必须跟着它走**（除非显式再给 `--qua-data-dir=`）。
 *    理由：`--user-data-dir` 是「这次运行与用户的真实数据隔离」的显式声明（自检脚本全靠它），
 *    而库根是**用户数据里最重要的那一份**。不跟着走的话，跑一次冒烟就会在
 *    `~/Documents/Qua` 里建出库来——实测真踩到过（第一次接多库时把测试库写进了用户文档目录）。
 */
const argvDataDir = process.argv.find((a) => a.startsWith('--qua-data-dir='))
const QUA_DATA_ROOT = resolveQuaDataRoot({
  ...(argvDataDir !== undefined ? { dataDir: argvDataDir.slice('--qua-data-dir='.length) } : {}),
  ...(argvUserDataDir !== undefined ? { explicitUserDataDir: USER_DATA } : {}),
  userDataDir: USER_DATA,
  documentsDir: app.getPath('documents'),
})
console.log(
  `[shell] qua data root = ${QUA_DATA_ROOT}` +
    `${argvDataDir ? '（命令行 --qua-data-dir 覆盖）' : argvUserDataDir ? '（跟随 --user-data-dir，与用户库隔离）' : ''}`,
)

const REGISTRY_IO = { file: join(QUA_DATA_ROOT, 'app.json'), reposDir: join(QUA_DATA_ROOT, 'repos') }

/** 主题插件约定目录：`<数据根>/themes/<plugin-id>/`（manifest.json + theme.css + 可选 theme.js）。 */
/** 插件（含主题）：`<数据根>/plugins/<插件 id>/`，各自的数据在 `plugin-data/<库 id>/<插件 id>.json` */
const pluginStore = createPluginStore(QUA_DATA_ROOT, (url, init) => http.net(url, init))

/**
 * **恢复启动参数**：`--restore-backup=<快照绝对路径>`（可重复，按出现顺序逐个恢复）。
 *
 * 为什么恢复只能是启动参数，而不是应用里的一颗按钮：
 * 一个打开的库 ＝ 活连接 ＋ 内存模型 ＋ 若干窗口。在活着的会话上换 `qua.db`
 * 等于换引擎的同时换轮胎（连接握着旧 inode、模型会把旧内容写回、WAL 页混进新库，
 * 三者都不报错）。启动这一刻还没有连接、没有模型、没有窗口。
 *
 * 快照的**选择**在应用外（Finder 里看 `backups/`），这条参数只负责「把它放回去」。
 * 恢复前会自动拍一份 `before-restore` 快照——恢复也是破坏性动作。
 */
const argvRestore = process.argv
  .filter((a) => a.startsWith('--restore-backup='))
  .map((a) => a.slice('--restore-backup='.length))
  .filter((p) => p.length > 0)

/**
 * **诊断飞行记录器**：常开、只记形状、永不记内容。
 *
 * 为什么在主进程建：主进程能同时看见「主进程自己的异常」与「渲染进程崩了」
 * （`render-process-gone` 是 `webContents` 的事件，渲染层自己看不到它）。
 *
 * 落盘在 `<userData>/diagnostics/`（**不在任何库里**）：库目录是用户的数据，
 * 拷贝/备份/发给别人都会带走它；诊断数据是这台机器的运行痕迹，不该混进去。
 *
 * ⚠️ 这里**只记形状**（事件种类、封闭枚举、计数、时长）。错误 message、路径、
 *    页面名、笔记正文一律不落盘——判据与负向断言在 `electron/diagnostics/recorder.ts`
 *    的文件头与 `tests/diagnostics.test.ts`。
 */
const diag = createRecorder({ dir: join(USER_DATA, 'diagnostics') })

/**
 * **隔离模式**：命令行显式给了数据目录（`--user-data-dir`／`--qua-data-dir`）。
 * 自检脚本全靠它把测试库关在与用户数据隔离的地方——这类运行必须无人值守。
 * 现在真实用户与自检走同一条首启路径：无库就建帮助库，不再弹原生选库对话框。
 */
const ISOLATED = argvUserDataDir !== undefined || argvDataDir !== undefined
/**
 * 隔离运行（自检脚本）把老板键控制器挂到主进程 globalThis：无头环境注入不了系统级热键，
 * 冒烟靠它直接触发同一份 toggle 验窗口可见性翻转；普通用户运行不挂。
 */
if (ISOLATED) {
  ;(globalThis as typeof globalThis & { __quaBossKey?: ReturnType<typeof createBossKeyController> }).__quaBossKey =
    bossKey
  ;(globalThis as typeof globalThis & { __quaResident?: ReturnType<typeof createBackgroundResident> }).__quaResident =
    resident
}
/**
 * 建一扇库窗口。`libraryId` 交给 renderer 走 `qua.libraryInfo()` 取（不从 URL 传：
 * URL 会被用户/插件看见，而库身份该由主进程按 sender 路由）。
 *
 * `blockId` 是**导航目标**，不是库身份：新窗从 URL query 读它，渲染层 boot 完自己
 * 调 `openBlock`；已开窗口走 IPC 推（见 `LibraryManager.open`，未就绪时先存着）。
 */
function createWindow(_libraryId?: string, title?: string, blockId?: string): BrowserWindow {
  const st = readState()

  /**
   * 系统标题栏交给网页顶栏接管。
   *
   * · macOS：`hidden` 只撤掉那条标题栏，红黄绿仍是**原生控件**浮在内容左上角；
   *   `trafficLightPosition` 把它按到我们 42px 顶栏的竖中线上。不用 `frame: false`
   *   加自绘按钮：那会丢掉原生的最大化/全屏语义与无障碍，还要自己处理悬停态。
   * · 其它平台：`hidden` 会连最小化/最大化/关闭一起去掉 ⇒ 必须用
   *   `titleBarOverlay` 把它们找回来，高度与网页顶栏同高；右侧安全区由 CSS 让出。
   */
  const windowChrome =
    process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 16, y: 15 } }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { height: TITLEBAR_H, color: TITLEBAR_OVERLAY_COLOR },
        }

  const w = new BrowserWindow({
    ...windowChrome,
    /**
     * ⚠️ **`width/height` 是内容区尺寸，而 `getNormalBounds()` 返回整窗尺寸**。
     *    有系统标题栏时两者差一条标题栏（macOS 曾实测 23px）：落盘用后者、
     *    建窗给前者 ⇒ 每重启一次高度就少一条（看起来像「窗口记不住大小」）。
     *    标题栏隐藏后 macOS 上两者相等，但**校正仍要留**：它保证读与写
     *    永远说同一套坐标，将来平台或标题栏样式再换也不会漂。
     * ⇒ 建完窗立刻用 `setBounds` 校正成**整窗**口径。
     */
    x: st.x,
    y: st.y,
    width: st.width,
    height: st.height,
    minWidth: 720,
    minHeight: 480,
    title: title ?? APP_NAME,
    show: false,
    // 首帧底色由 shell 给（与 token 的 surface 同色）；控件条颜色随后由渲染层回送。
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1d22' : '#ffffff',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      // —— 壳安全三件套：默认值也对，但**显式写出来**，改的人必须是有意的 ——
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      // 视频块的播放容器；能装什么由 `guardVideoGuests` 锁死
      webviewTag: true,
    },
  })

  /**
   * **把尺寸校正成整窗口径**（与 `getNormalBounds()` 同一套坐标）。
   *
   * 构造参数里的 `width/height` 是**内容区**，而 `getNormalBounds()` 是**整窗** ——
   * 有标题栏时不校正就是「写下去 700、读回来 677」，每重启少一条（macOS 曾实测 23px）。
   * 现在标题栏隐藏了，两者在 macOS 上相等，这条仍是**口径保证**而非补偿量。
   * ⚠️ `setBounds` 是整体替换：位置也要一起给，否则会被重置。
   */
  const b0 = w.getBounds()
  w.setBounds({
    x: typeof st.x === 'number' ? st.x : b0.x,
    y: typeof st.y === 'number' ? st.y : b0.y,
    width: st.width,
    height: st.height,
  })

  // 下载中新建的窗口也得接上系统进度条：进度是**应用级**的，窗口只是承载者
  const downloading = updater.progress()
  if (downloading !== null) w.setProgressBar(downloading)

  if (DEV_URL) {
    void w.loadURL(blockId ? `${DEV_URL}?block=${encodeURIComponent(blockId)}` : DEV_URL)
  } else {
    void w.loadFile(join(__dirname, '..', 'dist', 'index.html'), blockId ? { query: { block: blockId } } : {})
  }

  // 「先藏后显」：等首帧画完再显示，避免白屏一闪。
  //
  // ⚠️ 但**只挂 `ready-to-show` 是不够的**：实测在拿不到真实 window server 的环境里
  // （本仓沙箱就是：GPU 进程起不来、窗口始终 `isVisible() === false`），
  // `ready-to-show` **一次都不触发** ⇒ 窗口永远不显示，而 `minimize()` 之类的角色动作
  // 也会因为「窗口不可见」静默失效。所以补一条**定时兜底**，并把走的是哪条路打出来。
  let shown = false
  const showWindow = (why: string): void => {
    if (shown || w.isDestroyed()) return
    shown = true
    if (st.maximized) w.maximize()
    w.show()
    if (why !== 'ready-to-show') console.warn(`[shell] 窗口靠兜底显示（${why}）：ready-to-show 没来`)
  }
  w.once('ready-to-show', () => showWindow('ready-to-show'))
  // 这个标签只进 console.warn（开发者日志），所以用 ASCII —— 别让它变成「用户文案」的漏网之鱼
  const showFallback = setTimeout(() => showWindow('2s-fallback'), 2000)
  w.on('closed', () => clearTimeout(showFallback))

  w.on('resize', () => scheduleWriteState(w))
  w.on('move', () => scheduleWriteState(w))
  w.on('close', () => {
    if (stateTimer) clearTimeout(stateTimer)
    scheduleWriteState(w)
  })

  guardVideoGuests(w.webContents)

  // —— 壳级硬化：这个 app 只有**一个**页面，任何导航/开新窗都不是它该做的事 ——
  w.webContents.setWindowOpenHandler(({ url }) => {
    // 外链交给系统浏览器，绝不在 app 里开新窗（否则就是一个没有菜单的裸 Chromium）
    const chk = checkExternalUrl(url)
    if (chk.ok) void shell.openExternal(chk.url)
    return { action: 'deny' }
  })
  /**
   * **正文里的文本选区 → 系统原生右键菜单**。
   *
   * 为什么是原生而不是自绘：选区这一层问的是「这段字怎么办」——复制、剪切、
   * 查询、朗读、系统服务都由平台已经实现好了，自绘一份只会和划选气泡**重复**
   * （气泡回答的是「这段字变什么样」，那是格式，不是剪贴板）。
   * 原生菜单里的「拷贝／剪切」走 Chromium 的编辑命令 ⇒ renderer 上我们已有的
   * `copy`/`cut` 监听照常触发（行内原子投影、会话账都在那一层，实测已验）。
   *
   * ⚠️ **判据住在 renderer**：它只在「落点不在任何受管面上」时才让事件冒到主进程
   *    （`preventDefault` 会完全抑制这个事件，实测已验）——所以这里不需要猜
   *    「这一次是哪种区」，主进程只负责「文本框里给编辑菜单，其余不干预」。
   */
  w.webContents.on('context-menu', (_e, params) => {
    /**
     * 表单控件里的**文本输入**（`formControlType` 是 Electron 给的具体类型名，
     * 不是 HTML 标签名）：`input-text`／`text-area`／搜索框等都算。
     * 选择器、按钮、复选框不算——它们没有「一段字」可复制。
     */
    const isTextInput =
      params.isEditable &&
      (params.formControlType === 'input-text' ||
        params.formControlType === 'input-search' ||
        params.formControlType === 'input-password' ||
        params.formControlType === 'input-email' ||
        params.formControlType === 'input-url' ||
        params.formControlType === 'input-number' ||
        params.formControlType === 'text-area')
    const hasSelection = contextSelectionHasContent(params.selectionText, {
      platform: process.platform,
      isEditable: params.isEditable,
      mediaType: params.mediaType,
      canCopy: params.editFlags.canCopy,
    })
    // renderer 只有可编辑正文文字/插入点会让空选区事件到这里；其它空白在 renderer
    // 已被截住并走块菜单。空插入点无可用粘贴项时，模板为空，不开空菜单。
    const template = textMenuTemplate(
      {
        isTextInput,
        isEditable: params.isEditable,
        hasSelection,
        canPaste: params.editFlags.canPaste,
        platform: process.platform,
      },
      (id) => t(id as Parameters<typeof t>[0]),
    ) as MenuItemConstructorOptions[]
    if (template.length === 0) return
    Menu.buildFromTemplate(template).popup({
      // 带上 frame，macOS 的系统级条目（服务／查询／朗读／写作工具）才会启用
      frame: w.webContents.mainFrame,
    })
  })
  w.webContents.on('will-navigate', (e, url) => {
    const devOk = DEV_URL && url.startsWith(DEV_URL)
    const fileOk = !DEV_URL && url.startsWith('file://')
    if (!devOk && !fileOk) {
      e.preventDefault()
      const chk = checkExternalUrl(url)
      if (chk.ok) void shell.openExternal(chk.url)
    }
  })

  // 不依赖菜单的 devtools 开关：发布形态也保留——用户要能自己打开控制台排查。
  // 菜单里另有 role=toggleDevTools（各平台默认快捷键同样生效）。
  w.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') w.webContents.toggleDevTools()
  })

  // 渲染进程崩了：这是「白屏但什么都没说」的唯一线索
  watchRendererCrash(w)

  return w
}

/* ------------------------------------------------------------ 应用菜单（中文，macOS 规范） */

async function installCliFromMenu(): Promise<void> {
  const result = await installCliCommand({
    packaged: app.isPackaged,
    resourcesDir: dirname(app.getAppPath()),
  })
  if (!result.ok) {
    if (result.cancelled === true) return
    await dialog.showMessageBox({ type: 'error', message: t('cli.install.failed', { detail: result.error }) })
    return
  }
  await dialog.showMessageBox({ type: 'info', message: t('cli.install.ok', { path: result.path }) })
}

function buildMenu(): Menu {
  const zoom = (direction: 'in' | 'out'): MenuItemConstructorOptions['click'] => (_item, win) => {
    const contents = webContents.getFocusedWebContents() ?? (win instanceof BrowserWindow ? win.webContents : null)
    if (contents) stepPageZoom(contents, direction)
  }
  const zoomItems: MenuItemConstructorOptions[] = [
    { role: 'resetZoom', label: t('menu.item.actualSize') },
    { label: t('menu.item.zoomIn'), accelerator: 'CommandOrControl+Plus', click: zoom('in') },
    { label: t('menu.item.zoomIn'), accelerator: 'CommandOrControl+=', click: zoom('in'), visible: false },
    { label: t('menu.item.zoomOut'), accelerator: 'CommandOrControl+-', click: zoom('out') },
  ]
  /** 刷新只在 dev 出现；DevTools 两项形态都保留（用户排查入口）。 */
  const devItems: MenuItemConstructorOptions[] = DEV_URL
    ? [
        {
          label: t('menu.bar.view'),
          submenu: [
            { role: 'reload', label: t('menu.item.reload') },
            { role: 'forceReload', label: t('menu.item.forceReload') },
            { role: 'toggleDevTools', label: t('menu.item.devTools') },
            { type: 'separator' },
            ...zoomItems,
            { type: 'separator' },
            { role: 'togglefullscreen', label: t('menu.item.fullscreen') },
          ],
        },
      ]
    : [
        {
          label: t('menu.bar.view'),
          submenu: [
            ...zoomItems,
            { type: 'separator' },
            { role: 'toggleDevTools', label: t('menu.item.devTools') },
            { type: 'separator' },
            { role: 'togglefullscreen', label: t('menu.item.fullscreen') },
          ],
        },
      ]

  const template: MenuItemConstructorOptions[] = [
    {
      label: t('app.name'),
      submenu: [
        {
          // 平台习惯里的「关于」只做**入口**：内容（版本、来源、更新）只有设置·关于一份。
          // 不用 `role: 'about'` 的原生面板——那是第二份内容，且只有桌面有。
          id: 'app-about',
          label: t('menu.item.about', { app: t('app.name') }),
          click: () => {
            const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
            w?.webContents.send('qua:open-settings', 'about')
          },
        },
        ...(app.isPackaged
          ? [
              {
                id: 'app-install-cli',
                label: t('menu.item.installCli'),
                click: () => {
                  void installCliFromMenu()
                },
              },
            ]
          : []),
        { type: 'separator' },
        { role: 'services', label: t('menu.item.services') },
        { type: 'separator' },
        { role: 'hide', label: t('menu.item.hide', { app: t('app.name') }) },
        { role: 'hideOthers', label: t('menu.item.hideOthers') },
        { role: 'unhide', label: t('menu.item.showAll') },
        { type: 'separator' },
        { role: 'quit', label: t('menu.item.quit', { app: t('app.name') }) },
      ],
    },
    {
      // 关闭窗口走原生 role；加速键让到 ⇧⌘W，把 ⌘W 留给渲染层的「关闭当前页签」
      label: t('menu.bar.file'),
      submenu: [{ role: 'close', label: t('menu.item.closeWindow'), accelerator: 'CommandOrControl+Shift+W' }],
    },
    {
      label: t('menu.bar.edit'),
      submenu: [
        // ⚠️ **不放 `{ role: 'undo' }` / `{ role: 'redo' }`**：
        //    macOS 的快捷键是 NSMenu 先于 web contents 处理的，留着 role 就等于让 ⌘Z 走原生文本撤销栈，
        //    而那个栈不懂块结构（拆块/缩进/原子都会被打散）。⌘Z / ⇧⌘Z 现在由 renderer 的
        //    绑定表 → `core.history/undo|redo` → `view.ts` 的模型快照栈接管。
        //    代价（诚实登记）：菜单栏「编辑」里不再显示撤销/重做两项。
        { role: 'cut', label: t('menu.item.cut') },
        { role: 'copy', label: t('menu.item.copy') },
        { role: 'paste', label: t('menu.item.paste') },
        { role: 'pasteAndMatchStyle', label: t('menu.item.pasteAndMatchStyle') },
        { role: 'delete', label: t('menu.item.delete') },
        { role: 'selectAll', label: t('menu.item.selectAll') },
      ],
    },
    ...devItems,
    {
      label: t('menu.bar.window'),
      submenu: [
        { role: 'minimize', label: t('menu.item.minimize') },
        { role: 'zoom', label: t('menu.item.zoom') },
        { type: 'separator' },
        { role: 'front', label: t('menu.item.front') },
      ],
    },
  ]

  return Menu.buildFromTemplate(template)
}

/* ------------------------------------------------------------ 生命周期 */

/**
 * **出站 HTTP 的唯一安装点**：`fetch` 与 `net.fetch` 各一条，trace／夹具只在这里装一次。
 * `QUA_HTTP_TRACE`（`1`／`full`）与 `QUA_HTTP_FIXTURES`（JSON 文件）的说明在 `net/transport.ts`。
 */
const http = createHttpTransports({
  fetch: (input, init) => fetch(input, init),
  net: (input, init) => net.fetch(String(input), init),
})

/** 插件市集的 GitHub 请求与缓存（渲染层 CSP 连不到外网；地址与白名单只在主进程里拼） */
const pluginMarket = createPluginMarket({
  root: QUA_DATA_ROOT,
  net: (url, init) => http.net(url, init),
  userAgent: `qua/${app.getVersion()}`,
})

/**
 * 库管理器：一库一窗、会话、IPC 路由。
 *
 * 为什么在 `whenReady` 之前建：`installIpc()` 必须在任何窗口加载之前装好
 * （renderer 一加载就会问 `qua:library/info`）。
 */
let activeLibraryId: string | null = null

const kernel = new KernelRegistry({
  userDataDir: USER_DATA,
  restoreFiles: argvRestore,
  onRestoreErrors: (errors) => {
    dialog.showErrorBox(t('library.restoreFailedTitle'), errors.join('\n'))
  },
  activeLibrary: () => activeLibraryId,
  resolveInit: (libraryId) => {
    const loaded = loadRegistry(REGISTRY_IO)
    const entry = loaded.registry.libraries.find((l) => l.id === libraryId)
    if (!entry) return null
    const dir = libraryDir(REGISTRY_IO, entry)
    return {
      id: libraryId,
      dir,
      name: entry.name,
      deviceId: loaded.registry.deviceId,
    }
  },
  onHostExit: (libraryId, reason) => {
    lanServer?.notifyHostExit(libraryId, reason)
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      try {
        win.webContents.send('qua:library/unavailable', { id: libraryId, reason })
      } catch {
        // 窗口正在关闭
      }
    }
  },
})

function ensureLanServer(): LanServer | null {
  if (lanServer) return lanServer
  try {
    lanServer = new LanServer({
      distDir: join(__dirname, '../dist'),
      configFile: join(app.getPath('userData'), 'lan-access.json'),
      hosts: {
        libraries: () => loadRegistry(REGISTRY_IO).registry.libraries.map((l) => ({ id: l.id, name: l.name })),
        activeLibraryId: () => activeLibraryId,
        attach: (libraryId, clientId, onMessage) => kernel.attachRemoteClient(libraryId, clientId, onMessage),
        locateAsset: (libraryId, hash) => kernel.locateAssetFor(libraryId, hash),
      },
    })
  } catch (e) {
    console.warn('[main] LAN server init failed', e)
    return null
  }
  return lanServer
}

const manager = new LibraryManager({
  io: REGISTRY_IO,
  createWindow: (libraryId, title, blockId) => createWindow(libraryId, title, blockId),
  readBounds: readState,
  writeBounds: (w) => scheduleWriteState(w),
  userDataDir: app.getPath('userData'),
  http: http.fetch,
  hideOnClose: (win) => resident.hideOnLastWindowClose(win),
  kernel,
  onActive: (id) => {
    activeLibraryId = id
  },
})

manager.installIpc()

/** 快捷录入：库宿主独立于窗口；小窗是当前库的客户端，装主页面 `?capture=1` */
const quickNote = installQuickNote({
  libraryId: () => {
    if (activeLibraryId) return activeLibraryId
    const reg = loadRegistry(REGISTRY_IO).registry
    return reg.lastOpenedId ?? reg.libraries[0]?.id ?? null
  },
  ensureLibrary: (id) => manager.ensureHost(id),
  bindWindow: (w, id) => manager.bindClient(w, id),
  preload: join(__dirname, 'preload.cjs'),
  load: (w, pinned) => {
    if (DEV_URL) {
      const url = new URL(DEV_URL)
      url.searchParams.set('capture', '1')
      url.searchParams.set('pinned', pinned ? '1' : '0')
      void w.loadURL(url.toString())
    } else {
      void w.loadFile(join(__dirname, '..', 'dist', 'index.html'), { query: { capture: '1', pinned: pinned ? '1' : '0' } })
    }
  },
})

/** 封面服务：库内按 hash、库外按当前文件版本；缓存住 userData/covers。 */
const coverService = createCoverService({ locateOwned: (hash) => kernel.locateAsset(hash) })

/** 选一个本机文件登记成外部引用（渲染层只拿 rootId+相对路径，不拿绝对路径）。 */
ipcMain.handle('qua:external/pick', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  return pickExternalMedia(win ?? null)
})

/** 已有一条路径（拖入/自动化）时只做登记；主进程仍校验路径、根与类型。 */
ipcMain.handle('qua:external/register', async (_e, path: unknown) => {
  if (typeof path !== 'string' || path === '') return { status: 'error', code: 'io' }
  return registerExternalFile(path)
})

/**
 * 批量探外部引用此刻的状态。渲染层只提交可见项；主进程再挡一次数量与形状——
 * 一次探测请求最多 40 项，超出的忽略（不是拒绝整批：一批里混进一个坏引用，
 * 不该让其它 39 个引用一起停在「未知」）。
 */
ipcMain.handle('qua:external/probe', async (_e, refs: unknown) => {
  if (!Array.isArray(refs)) return []
  const batch = refs.slice(0, 40).map((r) => (isAssetRefValue(r) ? r : null))
  const valid = batch.filter((r) => r !== null)
  const results = await probeSources(valid)
  // 回信与请求**逐项对齐**：渲染层按 index 认领；过滤会让后面的结果整体错位。
  let next = 0
  return batch.map((r) => (r === null ? { state: 'missing' as const } : results[next++]!))
})

/** 设备上登记的根与状态（管理面用；绝对路径只回给本机渲染层）。 */
ipcMain.handle('qua:external/roots', async () => listExternalRoots())

/** 重新定位一个根：弹目录选择；根 id 不变，相对引用一起恢复。 */
ipcMain.handle('qua:external/remap', async (e, rootId: unknown) => {
  if (typeof rootId !== 'string' || rootId === '') return { status: 'error', code: 'io' }
  const win = BrowserWindow.fromWebContents(e.sender)
  return remapExternalRootViaDialog(win ?? null, rootId)
})

/* ------------------------------------------------------------ 插件 */

ipcMain.handle('qua:plugins/list', () => pluginStore.list())
ipcMain.handle('qua:plugins/install', (_e, files: unknown, replace: unknown, dev: unknown, source: unknown) => pluginStore.install(files, replace, dev, source))
ipcMain.handle('qua:plugins/remove', (_e, key: unknown) => pluginStore.remove(key))
ipcMain.handle('qua:market/search', (_e, force: unknown) => pluginMarket.search(force === true))
ipcMain.handle('qua:market/detail', (_e, input: unknown, force: unknown) => pluginMarket.detail(typeof input === 'string' ? input : '', force === true))
ipcMain.handle('qua:market/download', (_e, input: unknown) => pluginMarket.download(typeof input === 'string' ? input : ''))
ipcMain.handle('qua:plugins/reveal', async () => {
  await pluginStore.list()
  return { ok: (await shell.openPath(pluginStore.dir)) === '' }
})
const pluginLibrary = (e: Electron.IpcMainInvokeEvent): string => manager.libraryOfSender(e.sender.id) ?? 'none'
ipcMain.handle('qua:plugins/data-get', (e, key: unknown) => pluginStore.dataGet(pluginLibrary(e), key))
ipcMain.handle('qua:plugins/data-set', (e, key: unknown, name: unknown, value: unknown) => pluginStore.dataSet(pluginLibrary(e), key, name, value))
ipcMain.handle('qua:plugins/fetch', (_e, key: unknown, url: unknown, init: unknown) => pluginStore.fetch(key, url, init))

/* ------------------------------------------------------------ 块链接：外部 deep link */

/** 只在桌面壳里有意义；web 单库留着地址形状但不注册协议。 */
app.setAsDefaultProtocolClient(BLOCK_LINK_SCHEME)

/** macOS 的 URL 走 `open-url`，且必须在 ready 之前挂上。 */
if (process.platform === 'darwin') {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleBlockLink(url)
  })
}

/** `open-url` 可能落在 crypto 初始化／开库之前；先存着，等 whenReady 里开完库再处理。 */
let pendingLinkBeforeReady: string | undefined
let bootReady = false

/** Windows/Linux 的冷启动 URL 在 argv 里（进程已经起来时走 `second-instance`）。 */
function initialBlockLink(): string | undefined {
  return pendingLinkBeforeReady ?? process.argv.find((a) => a.startsWith(`${BLOCK_LINK_SCHEME}://`))
}

async function handleBlockLink(raw: string): Promise<void> {
  if (!bootReady) {
    pendingLinkBeforeReady = raw
    return
  }
  const parsed = parseBlockLink(raw)
  if (parsed.status !== 'ok') {
    void dialog.showMessageBox({ type: 'warning', message: t('ui.deepLink.badUrl') })
    return
  }
  const localId = await manager.findByLogicalId(parsed.link.logicalLibraryId)
  if (!localId) {
    void dialog.showMessageBox({ type: 'warning', message: t('ui.deepLink.libraryMissing') })
    return
  }
  const r = await manager.open(localId, parsed.link.blockId)
  if (r.status === 'failed') failBox(r.failure)
}

/* ------------------------------------------------------------ 库卡管理动作 */

ipcMain.handle('qua:library/rename', (_e, id: unknown, name: unknown) => {
  if (typeof id !== 'string' || typeof name !== 'string') return { status: 'failed', reason: 'bad-args' }
  return manager.rename(id, name)
})

ipcMain.handle('qua:library/reveal', async (_e, id: unknown) => {
  if (typeof id !== 'string') return { status: 'failed', reason: 'bad-args' }
  return manager.reveal(id)
})

ipcMain.handle('qua:library/remove', async (_e, id: unknown) => {
  if (typeof id !== 'string') return { status: 'failed', reason: 'bad-args' }
  const r = await manager.remove(id)
  // 移除最后一个库后不能只剩空桌面：按首启口径再建一个帮助库
  if (r.status === 'ok' && manager.registry.registry.libraries.length === 0) {
    const created = await manager.create(HELP_LIBRARY_ID, t('library.helpName'))
    if (created.status === 'failed') failBox(created.failure)
  }
  return r
})

/** 「加入已有库…」：选目录 → 按 manifest 登记并打开（与移除互逆，路径/身份仍在目录里） */
ipcMain.handle('qua:library/pick-open', async () => {
  const r = await dialog.showOpenDialog({
    title: t('ui.library.pickTitle'),
    buttonLabel: t('ui.library.pickButton'),
    properties: ['openDirectory'],
  })
  if (r.canceled || r.filePaths.length === 0) return { status: 'canceled' }
  const opened = await manager.openAt(r.filePaths[0]!)
  if (opened.status === 'ok') return { status: 'ok' }
  failBox(opened.failure)
  return { status: 'failed' }
})

/** 「新建库…」：只给名字，固定根下建 `repos/<名字 slug>-<id 尾缀>`；外部目录走「加入已有库…」 */
ipcMain.handle('qua:library/create-new', async (_e, name: unknown) => {
  if (typeof name !== 'string') return { status: 'failed', reason: 'bad-args' }
  const trimmed = name.trim()
  if (trimmed === '') return { status: 'failed', reason: 'bad-name' }
  const created = await manager.create(libraryId(), trimmed)
  if (created.status === 'ok') return { status: 'ok' }
  failBox(created.failure)
  return { status: 'failed' }
})

/**
 * 更新：**运行期自动检查 ＋ 关于页手动检查**。主进程定时器每 4 小时广播一次状态；
 * 顶栏红点提示没看过的新版本，点开走已有的原生更新框；关于页仍可拉取/手动检查。
 */
const updater: Updater = createUpdater({
  userData: USER_DATA,
  prepareToQuit: () => manager.prepareQuit(),
  http: http.net,
  /** 系统进度条：macOS 在 Dock 图标下、Windows 在任务栏按钮上 */
  onProgress: (progress) => {
    for (const win of BrowserWindow.getAllWindows()) win.setProgressBar(progress === null ? -1 : progress)
  },
})

/* ------------------------------------------------------------ 运行期更新检查 */

/**
 * 运行期检查是**主进程的定时器**，不是每个窗口各跑一份：
 * 多库会开多窗；渲染层的 `setInterval` 在后台会被节流，且窗口之间会重复发请求。
 *
 * 节奏：首查延迟 20 秒（避开启动高峰），之后 4 小时一次，带 ±10% 抖动。
 * 打开关于页仍然可以走 5 小时缓存，不必等这个定时器。自检可用环境变量把间隔缩短。
 */
const UPDATE_FIRST_DELAY_MS = updateEnvMs('QUA_UPDATE_FIRST_MS', 20_000)
const UPDATE_INTERVAL_MS = updateEnvMs('QUA_UPDATE_INTERVAL_MS', 4 * 60 * 60 * 1000)
/** 睡眠唤醒后至少隔这么久才补查，别让一次唤醒立刻打网络 */
const UPDATE_RESUME_STALE_MS = 60 * 60 * 1000

function updateEnvMs(name: string, fallback: number): number {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

let updatesAuto = false
let updateTimer: NodeJS.Timeout | null = null
let lastUpdateCheckAt = 0

function updateNextDelay(): number {
  const jitter = UPDATE_INTERVAL_MS * 0.1
  return Math.max(0, Math.round(UPDATE_INTERVAL_MS - jitter + Math.random() * jitter * 2))
}

function broadcastUpdateStatus(status: UpdaterStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('qua:updates/changed', status)
  }
}

function scheduleUpdateCheck(delayMs: number, force: boolean): void {
  if (updateTimer !== null) clearTimeout(updateTimer)
  updateTimer = setTimeout(() => {
    updateTimer = null
    void runBackgroundUpdate(force)
  }, delayMs)
}

async function runBackgroundUpdate(force: boolean): Promise<void> {
  if (!updatesAuto) return
  try {
    const status = await updater.refresh(force)
    lastUpdateCheckAt = Date.now()
    broadcastUpdateStatus(status)
  } catch (e) {
    // 更新检查失败必须不影响使用；下一次周期再试
    console.warn('[updates] background check failed', e instanceof Error ? e.message : String(e))
  } finally {
    if (updatesAuto) scheduleUpdateCheck(updateNextDelay(), true)
  }
}

function setBackgroundUpdates(enabled: boolean): void {
  if (enabled === updatesAuto) {
    // 已开但定时器被清掉（例如刚启动）时补上；已有关卡就保持原节奏
    if (enabled && updateTimer === null) scheduleUpdateCheck(UPDATE_FIRST_DELAY_MS, false)
    return
  }
  updatesAuto = enabled
  if (!enabled) {
    if (updateTimer !== null) clearTimeout(updateTimer)
    updateTimer = null
    return
  }
  scheduleUpdateCheck(UPDATE_FIRST_DELAY_MS, false)
}

powerMonitor.on('resume', () => {
  if (!updatesAuto) return
  if (Date.now() - lastUpdateCheckAt < UPDATE_RESUME_STALE_MS) return
  scheduleUpdateCheck(1_000, true)
})

/**
 * 「关于」页的两条通道：拉状态（静默）与主动检查（弹框）。
 * 都只回一份可克隆的事实，渲染层不认识更新器内部。
 * 后台检查发现新版本时广播 `qua:updates/changed`；顶栏红点与关于页共用同一份事实。
 */
ipcMain.handle('qua:updates/status', (_e, force: unknown) => updater.refresh(force === true))
ipcMain.handle('qua:updates/check', async () => {
  const status = await updater.checkNow()
  broadcastUpdateStatus(status)
  return status
})
ipcMain.handle('qua:updates/set-auto', (_e, enabled: unknown) => {
  setBackgroundUpdates(enabled === true)
  return { status: 'ok' }
})

/* ------------------------------------------------------------ 本机接口（设置面） */

/**
 * 设置面两条：看（端点＋token＋运行态）与轮换。
 * token 住主进程设备态文件；这里是唯一出口——渲染层拿到才显示，不落渲染层存储。
 */
const apiSettingsInfo = (senderId: number, token: string | null) => {
  const libraryId = manager.libraryOfSender(senderId)
  return {
    port: apiBoundPort ?? API_PORT,
    running: apiBoundPort !== null,
    token,
    ...(libraryId !== null ? { libraryId } : {}),
  }
}
ipcMain.handle('qua:api/info', (e) => apiSettingsInfo(e.sender.id, apiTokenStore?.token() ?? null))
ipcMain.handle('qua:api/rotate', (e) => apiSettingsInfo(e.sender.id, apiTokenStore?.rotate() ?? null))
ipcMain.handle('qua:lan/info', () => ensureLanServer()?.info() ?? null)
ipcMain.handle('qua:app/fonts', async () => listSystemFonts())
ipcMain.handle('qua:lan/set-enabled', async (_e, enabled: unknown) => {
  if (typeof enabled !== 'boolean') return null
  const server = ensureLanServer()
  return server ? await server.setEnabled(enabled) : null
})

/* ------------------------------------------------------------ AI（模型调用） */

/**
 * **模型调用面**（三条）：探针、对话、密钥的写/查。
 *
 * 为什么全在主进程：CSP 的 `connect-src 'self'` 让渲染层的 `fetch` 到不了外部端点。
 * 密钥从这里进钥匙串、只在本进程的栈里活过一次请求，**从不回渲染层**——
 * 渲染层拿到的是「连接正常」或一句失败原因。
 *
 * 配置本身（端点／模型／场景）住渲染层的设备偏好：它不含密钥，画表单要用。
 */
const aiDeps = { userDataDir: app.getPath('userData'), http: http.fetch }

const tokenUsageStore: TokenUsageStore = createTokenUsageStore({
  storePath: join(app.getPath('userData'), 'ai-token-usage.json'),
  onPersistError: (error) => {
    console.warn('[main] token usage persist failed', error)
  },
})

function tokenUsageProviderOf(opts: { acpInstanceId?: string; agent?: CliAgentId }): TokenUsageProvider {
  if (opts.acpInstanceId !== undefined) return 'acp'
  if (opts.agent === 'opencode') return 'opencode'
  if (opts.agent !== undefined) return opts.agent
  return 'http'
}

const delegationService: DelegationService = createDelegationService({
  storePath: join(app.getPath('userData'), 'delegated-tasks.json'),
  onTaskUsage: (task, target, usage, completedAt) => {
    const record = buildTokenUsageRecord({
      id: `delegated:${task.id}`,
      libraryId: task.owner.libraryId,
      sessionId: task.childSessionId,
      runId: `delegated-${task.id}`,
      parentSessionId: task.owner.sessionId,
      parentRunId: task.parentRunId,
      origin: 'delegated',
      provider: tokenUsageProviderOf({
        ...(target.acpInstanceId !== undefined ? { acpInstanceId: target.acpInstanceId } : {}),
        ...(target.agent !== undefined && isCliAgentId(target.agent) ? { agent: target.agent } : {}),
      }),
      ...(target.model !== '' ? { model: target.model } : {}),
      timestampMs: completedAt,
      ...(usage !== undefined ? { usage } : {}),
    })
    if (record) tokenUsageStore.record(record)
  },
  runTask: (task, context) => runDelegatedChildTask({
    apiPort: apiBoundPort ?? API_PORT,
    mintChildToken: (input) => {
      if (apiBoundPort === null || !apiTokenStore) return null
      const token = randomBytes(24).toString('hex')
      aiMcpTokens.set(token, {
        scope: input.scope,
        senderId: input.senderId,
        runId: input.runId,
        libraryId: input.libraryId,
        sessionId: input.sessionId,
      })
      return token
    },
    releaseChildToken: (token) => {
      aiMcpTokens.delete(token)
      questionBroker.settle(entry => entry.token === token, 'stopped')
    },
    resolveAcpInstance: resolveRegisteredAcpInstance,
    runAcpAgentChat,
    runAgentChat,
    budgetKeyFor: (senderId, runId) => senderId > 0 ? agentRunBudgetKey(senderId, runId) : undefined,
    createOps: () => createAgentHostOps({ sessionRoot: join(app.getPath('userData'), 'assistant-workspaces') }),
  }, task, context),
  sendNotification: (senderId, payload) => {
    const wc = webContents.fromId(senderId)
    if (!wc || wc.isDestroyed()) return false
    try {
      wc.send('qua:ai/delegation', payload)
      return true
    } catch {
      return false
    }
  },
  onPersistError: (error) => {
    console.warn('[main] delegated task persist failed', error)
  },
})

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() === 'window') {
    contents.on('zoom-changed', (event, direction) => {
      event.preventDefault()
      stepPageZoom(contents, direction)
    })
  }
  contents.once('destroyed', () => {
    delegationService.releaseSender(contents.id)
  })
})

function delegationOwnerOf(e: Electron.IpcMainInvokeEvent, raw: unknown): DelegatedTaskOwnerCaller | null {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const sessionId = r ? safeDelegationKey(r.sessionId) : null
  const libraryId = r ? safeDelegationKey(r.libraryId) : null
  if (sessionId === null || libraryId === null) return null
  if (manager.libraryOfSender(e.sender.id) !== libraryId) return null
  return { senderId: e.sender.id, sessionId, libraryId }
}

ipcMain.handle('qua:ai/delegation/bind', (e, raw: unknown) => {
  const caller = delegationOwnerOf(e, raw)
  if (!caller) return { ok: false, reason: 'bad-args' }
  const delivered = delegationService.deliverPending(caller)
  return { ok: true, delivered }
})

ipcMain.handle('qua:ai/delegation/accept', async (e, raw: unknown) => {
  const caller = delegationOwnerOf(e, raw)
  if (!caller) return { ok: false, error: { code: 'bad-args', message: 'invalid delegation owner' } }
  return delegationService.acceptDelivery(caller, raw)
})

ipcMain.handle('qua:ai/delegation/reject', async (e, raw: unknown) => {
  const caller = delegationOwnerOf(e, raw)
  if (!caller) return { ok: false, error: { code: 'bad-args', message: 'invalid delegation owner' } }
  return delegationService.rejectDelivery(caller, raw)
})

ipcMain.handle('qua:ai/delegation/list', async (e, raw: unknown) => {
  const caller = delegationOwnerOf(e, raw)
  if (!caller) return { ok: false, error: { code: 'bad-args', message: 'invalid delegation owner' } }
  return delegationService.listTasks(caller)
})

ipcMain.handle('qua:ai/delegation/cancel', async (e, raw: unknown) => {
  const caller = delegationOwnerOf(e, raw)
  if (!caller) return { ok: false, error: { code: 'bad-args', message: 'invalid delegation owner' } }
  return delegationService.cancelTask(caller, raw)
})

ipcMain.handle('qua:ai/delegation/disable', (e, raw: unknown) => {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const libraryId = r ? safeDelegationKey(r.libraryId) : null
  if (libraryId === null || manager.libraryOfSender(e.sender.id) !== libraryId) {
    return { ok: false, reason: 'bad-args' }
  }
  delegationService.disableDeliveries(libraryId, 'delegation-off')
  for (const hit of aiMcpTokens.values()) {
    if (hit.libraryId === libraryId) delete hit.delegation
  }
  return { ok: true }
})

ipcMain.handle('qua:ai/usage/list', (e, raw: unknown) => {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const libraryId = r ? safeDelegationKey(r.libraryId) : null
  if (libraryId === null || manager.libraryOfSender(e.sender.id) !== libraryId) {
    return { ok: false, reason: 'bad-args', records: [] }
  }
  return { ok: true, records: tokenUsageStore.list(libraryId) }
})

ipcMain.handle('qua:ai/usage/clear', (e, raw: unknown) => {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const libraryId = r ? safeDelegationKey(r.libraryId) : null
  if (libraryId === null || manager.libraryOfSender(e.sender.id) !== libraryId) {
    return { ok: false, reason: 'bad-args', removed: 0 }
  }
  return { ok: true, removed: tokenUsageStore.clear(libraryId) }
})

ipcMain.handle('qua:ai/probe', (_e, cfg: unknown) => {
  const c = cfg && typeof cfg === 'object' ? (cfg as Record<string, unknown>) : null
  if (!c || typeof c.id !== 'string' || typeof c.baseUrl !== 'string'
    || (c.protocol !== undefined && !isAiHttpProtocol(c.protocol))) return { ok: false, reason: 'bad-args' }
  return aiProbe(aiDeps, {
    id: c.id,
    baseUrl: c.baseUrl,
    ...(typeof c.model === 'string' ? { model: c.model } : {}),
    ...(c.protocol !== undefined ? { protocol: c.protocol } : {}),
  })
})

const aiRuns = new Map<string, AbortController>()
ipcMain.on('qua:ai/cancel', (e, id: unknown) => {
  if (typeof id === 'string') aiRuns.get(agentRunBudgetKey(e.sender.id, id))?.abort()
})

const carryoverOwnersAttached = new Set<number>()
const CARRYOVER_RELEASE_REASONS = new Set([
  'process-exited', 'cancelled', 'stopped', 'library-changed', 'session-deleted', 'released', 'app-exit', 'superseded',
])

/** 渲染层只提交库/会话；实例、原轮、窗口归属由主进程从已验证请求与 sender 推出 */
function carryoverRequestFrom(raw: unknown): { libraryId: string; conversationId: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const clean = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    if (trimmed === '' || trimmed.length > 200 || trimmed !== value) return null
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
    return trimmed
  }
  const libraryId = clean(o.libraryId)
  const conversationId = clean(o.conversationId)
  return libraryId && conversationId ? { libraryId, conversationId } : null
}

/** 用户停止/删除/换库/窗口退出时释放该窗口名下 carryover 订阅 */
ipcMain.on('qua:ai/subagent-release', (e, raw: unknown) => {
  const owner = String(e.sender.id)
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const reason = typeof r.reason === 'string' && CARRYOVER_RELEASE_REASONS.has(r.reason)
    ? r.reason as 'process-exited' | 'cancelled' | 'stopped' | 'library-changed' | 'session-deleted' | 'released' | 'app-exit' | 'superseded'
    : 'released'
  const filter: { owner: string; conversationId?: string; turnId?: string } = { owner }
  if (!r.all && typeof r.conversationId === 'string' && r.conversationId !== '' && r.conversationId.length <= 200) {
    filter.conversationId = r.conversationId
  }
  if (!r.all && typeof r.runId === 'string' && r.runId !== '' && r.runId.length <= 200) {
    filter.turnId = r.runId
  }
  if (!r.all && filter.conversationId === undefined && filter.turnId === undefined) return
  releaseAcpCarryovers(filter, reason)
})

/** 迟到子代理事件只发回发起原轮的窗口；不可解析/越界事件丢弃 */
onAcpLateSubagent((message) => {
  const owner = message.owner
  if (typeof owner !== 'string' || !/^[0-9]{1,12}$/.test(owner)) return
  const senderId = Number(owner)
  if (!Number.isSafeInteger(senderId) || senderId <= 0) return
  const sender = webContents.fromId(senderId)
  if (!sender || sender.isDestroyed()) return
  const safe = normalizeAiLateSubagentMessage(message)
  if (!safe) return
  try {
    sender.send('qua:ai/subagent-late', safe)
  } catch {
    /* 窗口关闭中不再推迟到事件 */
  }
})
const CHAT_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/
const CHAT_IMAGE_DATA_URL_MAX = Math.ceil(ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES / 3) * 4 + 128

function agentOverridesFrom(raw: unknown): Partial<Record<CliAgentId, { command: string }>> {
  const out: Partial<Record<CliAgentId, { command: string }>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isCliAgentId(id) || typeof value !== 'string') continue
    const command = value.trim()
    if (command === '' || command.length > 1024 || /[\u0000-\u001f\u007f]/.test(command)) continue
    out[id] = { command }
  }
  return out
}

const agentDetectInFlight = new Map<string, Promise<unknown>>()
const agentDetectCache = new Map<string, { at: number; value: unknown }>()
const AGENT_DETECT_CACHE_MS = 5000

function chatImagesFrom(raw: unknown): { mime: string; dataUrl: string }[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 5) return null
  const out: { mime: string; dataUrl: string }[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const o = item as Record<string, unknown>
    if (typeof o.mime !== 'string' || typeof o.dataUrl !== 'string') return null
    if (!CHAT_IMAGE_DATA_URL.test(o.dataUrl) || o.dataUrl.length > CHAT_IMAGE_DATA_URL_MAX) return null
    if (!o.dataUrl.startsWith(`data:${o.mime};base64,`)) return null
    out.push({ mime: o.mime, dataUrl: o.dataUrl })
  }
  return out
}

/**
 * 技能扫描/正文读取的信任边界：项目级 cwd 只能从主进程按 sender 绑定的当前库目录推导
 * （与 Agent 会话按库隔离的工作目录同一受信来源），渲染层不能传路径；切库/旧库请求拒绝。
 */
function skillContextFor(senderId: number, raw: unknown): { libraryId: string; cwd: string } | null {
  const current = manager.libraryOfSender(senderId) ?? ''
  let requested: string | undefined
  if (raw !== undefined) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const value = (raw as Record<string, unknown>).libraryId
    if (value !== undefined) {
      if (typeof value !== 'string' || value.length > 256) return null
      requested = value
    }
  }
  if (requested !== undefined && requested !== current) return null
  if (current === '') return { libraryId: '', cwd: '' }
  const dir = manager.libraryDirOfSender(senderId)
  if (!dir) return null
  return { libraryId: current, cwd: dir }
}

/** 本机技能目录只读扫描：只回净化后的技能元数据与坏条目问题，不带路径/正文 */
ipcMain.handle('qua:ai/skills/scan', (e, raw: unknown) => {
  const context = skillContextFor(e.sender.id, raw)
  if (!context) return { skills: [], issues: [] }
  return scanLocalAgentSkills({ cwd: context.cwd })
})
/** 按需读取本机技能正文：只认 source + 已扫描到的 id，主进程校验来源/路径 */
ipcMain.handle('qua:ai/skills/read', (e, raw: unknown) => {
  const context = skillContextFor(e.sender.id, raw)
  if (!context) return { ok: false, error: 'bad-args' }
  return readLocalAgentSkillBody(raw, { cwd: context.cwd })
})

ipcMain.handle('qua:ai/attachment-read-path', (_e, rawPath: unknown) => {
  if (typeof rawPath !== 'string') return { ok: false, error: 'bad-args' }
  const path = rawPath.trim()
  if (path === '' || path.length > 4096 || /[\u0000-\u001f\u007f]/.test(path) || !isAbsolute(path)) {
    return { ok: false, error: 'bad-args' }
  }
  const name = basename(path)
  const kind = attachmentKindOf(name)
  if (!kind) return { ok: false, error: 'unsupported', name }
  let size: number
  try {
    const st = statSync(path)
    if (!st.isFile()) return { ok: false, error: 'unreadable', name }
    size = st.size
  } catch {
    return { ok: false, error: 'unreadable', name }
  }
  const max = kind === 'image' ? ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES : ASSISTANT_ATTACHMENT_MAX_BYTES
  if (size > max) return { ok: false, error: 'too-large', name, size, max }
  try {
    const bytes = readFileSync(path)
    if (bytes.byteLength > max) return { ok: false, error: 'too-large', name, size: bytes.byteLength, max }
    const mime = kind === 'image' ? assistantImageMime(name) ?? undefined : undefined
    return {
      ok: true,
      name,
      size: bytes.byteLength,
      ...(mime ? { mime } : {}),
      base64: bytes.toString('base64'),
    }
  } catch {
    return { ok: false, error: 'unreadable', name }
  }
})

ipcMain.handle('qua:ai/quota/read', async (_e, raw: unknown) => {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!r || typeof r.configId !== 'string' || r.configId.length > 256) {
    return { checkedAt: new Date().toISOString(), windows: [], unavailable: { reason: 'probeFailed', code: 'unexpected' } }
  }
  const agent = typeof r.agent === 'string' ? (isCliAgentId(r.agent) ? r.agent : 'unsupported') : undefined
  const command = typeof r.command === 'string' ? r.command : undefined
  try {
    return await readAiQuota({ ops: createAgentHostOps(), http: http.fetch, now: Date.now }, {
      configId: r.configId,
      ...(agent !== undefined ? { agent } : {}),
      ...(command !== undefined ? { command } : {}),
    })
  } catch {
    return { checkedAt: new Date().toISOString(), windows: [], unavailable: { reason: 'probeFailed', code: 'unexpected' } }
  }
})

ipcMain.handle('qua:ai/agents/detect', async (_e, rawOverrides: unknown, rawForce: unknown) => {
  const overrides = agentOverridesFrom(rawOverrides)
  const force = rawForce === true
  const key = JSON.stringify(Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b)))
  const now = Date.now()
  const cached = agentDetectCache.get(key)
  if (!force && cached !== undefined && now - cached.at < AGENT_DETECT_CACHE_MS) {
    return cached.value
  }
  const inflight = agentDetectInFlight.get(key)
  if (inflight !== undefined) return inflight
  const task = detectCliAgents(overrides, createAgentHostOps(), force ? { force: true } : undefined)
    .then((value) => {
      if (agentDetectCache.size >= 16) {
        const oldest = agentDetectCache.keys().next().value
        if (oldest !== undefined) agentDetectCache.delete(oldest)
      }
      agentDetectCache.set(key, { at: Date.now(), value })
      return value
    })
    .catch(() => [])
  const tracked = task.finally(() => {
    if (agentDetectInFlight.get(key) === tracked) agentDetectInFlight.delete(key)
  })
  agentDetectInFlight.set(key, tracked)
  return tracked
})

ipcMain.handle('qua:ai/acp/registry', async (_e, raw: unknown) => syncAcpRegistry(raw))

ipcMain.handle('qua:ai/acp/catalog', () => loadAcpCatalog(aiDeps.http))

function failedAcpCheck(error: string): AcpProbeResult {
  return { ok: false, phase: 'initialize', error, capabilities: emptyAcpCapabilities() }
}

async function checkRegisteredAcp(raw: unknown, methodId?: string): Promise<AcpProbeResult> {
  const request = normalizeAcpInstance(raw)
  if (!request?.enabled) return failedAcpCheck('disabled')
  const current = resolveRegisteredAcpInstance(request.id)
  if (!current || acpInstanceFingerprint(current) !== acpInstanceFingerprint(request)) {
    return failedAcpCheck('disabled')
  }
  return probeAcpAgent(current, methodId).catch(() => failedAcpCheck('probe-failed'))
}

ipcMain.handle('qua:ai/acp/probe', (_e, raw: unknown) => checkRegisteredAcp(raw))
ipcMain.handle('qua:ai/acp/authenticate', (_e, raw: unknown, methodId: unknown) => {
  if (typeof methodId !== 'string' || !methodId.trim() || methodId.length > 256) return failedAcpCheck('bad-args')
  return checkRegisteredAcp(raw, methodId)
})

ipcMain.handle('qua:ai/agents/login', async (_e, req: unknown) => {
  const r = req && typeof req === 'object' ? (req as Record<string, unknown>) : null
  if (!r || typeof r.id !== 'string' || !isCliAgentId(r.id)) {
    return { ok: false, state: 'failed', reason: 'bad-args' }
  }
  if (r.command !== undefined && (typeof r.command !== 'string' || r.command.length > 1024 || /[\u0000-\u001f\u007f]/.test(r.command))) {
    return { ok: false, state: 'failed', reason: 'bad-args' }
  }
  try {
    return await loginCliAgent(r.id, typeof r.command === 'string' ? r.command : undefined, createAgentHostOps())
  } catch {
    return { ok: false, state: 'failed', reason: 'login-failed' }
  }
})

ipcMain.handle('qua:ai/chat', (e, req: unknown, streamTicket?: unknown) => {
  const startedAt = Date.now()
  const r = req && typeof req === 'object' ? (req as Record<string, unknown>) : null
  const rawAgentField = r === null ? undefined : r.agent
  const acpRequested = r !== null && typeof r.acpInstanceId === 'string'
  const surface: AiRunSurface = typeof rawAgentField === 'string' || acpRequested ? 'cli' : 'http'
  const runAgent: AiRunAgent = typeof rawAgentField === 'string' && isCliAgentId(rawAgentField)
    ? rawAgentField
    : acpRequested ? 'acp' : 'none'
  let stats: AiRunStats = { attempts: 0 }
  const onStats = (next: AiRunStats): void => {
    stats = {
      attempts: typeof next.attempts === 'number' && Number.isFinite(next.attempts)
        ? Math.max(0, Math.trunc(next.attempts))
        : stats.attempts,
      ...(next.waited === true ? { waited: true } : {}),
      ...(typeof next.waitedMs === 'number' && Number.isFinite(next.waitedMs) && next.waitedMs > 0
        ? { waitedMs: next.waitedMs }
        : {}),
      ...(next.timeoutPhase !== undefined ? { timeoutPhase: next.timeoutPhase } : {}),
    }
  }
  const recordRun = (outcome: string): void => {
    const waitedMs = typeof stats.waitedMs === 'number' && Number.isFinite(stats.waitedMs) ? stats.waitedMs : 0
    diag.aiRun({
      surface,
      agent: runAgent,
      outcome: aiRunOutcomeOf(outcome),
      attempts: stats.attempts,
      ms: Date.now() - startedAt,
      ...(stats.waited === true ? { waited: true } : {}),
      ...(waitedMs > 0 ? { waitedMs } : {}),
      ...(stats.timeoutPhase !== undefined ? { timeoutPhase: stats.timeoutPhase } : {}),
    })
    diag.flush()
  }
  const badArgs = (): { ok: false; reason: 'bad-args' } => {
    recordRun('bad-args')
    return { ok: false, reason: 'bad-args' }
  }
  if (
    !r ||
    typeof r.configId !== 'string' ||
    typeof r.baseUrl !== 'string' ||
    typeof r.model !== 'string' ||
    typeof r.user !== 'string' ||
    (r.protocol !== undefined && !isAiHttpProtocol(r.protocol)) ||
    (r.reasoning !== undefined && typeof r.reasoning !== 'string') ||
    (r.context !== undefined && typeof r.context !== 'string') ||
    (r.stream !== undefined && typeof r.stream !== 'boolean') ||
    (r.proposal !== undefined && typeof r.proposal !== 'boolean')
  ) {
    return badArgs()
  }
  const libraryId = r.libraryId === undefined ? null : safeDelegationKey(r.libraryId)
  if (r.libraryId !== undefined && libraryId === null) return badArgs()
  const assistantSessionId = r.assistantSessionId === undefined
    ? null
    : safeDelegationKey(r.assistantSessionId)
  if (r.assistantSessionId !== undefined && assistantSessionId === null) return badArgs()
  const parentSessionId = r.parentSessionId === undefined
    ? null
    : safeDelegationKey(r.parentSessionId)
  if (r.parentSessionId !== undefined && parentSessionId === null) return badArgs()
  const parentTaskId = r.parentTaskId === undefined
    ? null
    : safeDelegationKey(r.parentTaskId)
  if (r.parentTaskId !== undefined && parentTaskId === null) return badArgs()
  if (r.delegation !== undefined && typeof r.delegation !== 'boolean') return badArgs()
  const agent = r.agent === undefined ? undefined : isCliAgentId(r.agent) ? r.agent : null
  if (agent === null) return badArgs()
  const acpInstanceId = r.acpInstanceId === undefined
    ? undefined
    : isAcpInstanceId(r.acpInstanceId) ? r.acpInstanceId : null
  if (acpInstanceId === null) return badArgs()
  if (acpInstanceId !== undefined && (agent !== undefined || r.command !== undefined || r.args !== undefined)) {
    return badArgs()
  }
  // 只按实例 id 从主进程受信表解析；禁用/缺失直接失败，不落到 OpenCode 或 HTTP
  const acpInstance = acpInstanceId === undefined ? null : resolveRegisteredAcpInstance(acpInstanceId)
  if (acpInstanceId !== undefined && acpInstance === null) {
    recordRun('no-config')
    return { ok: false, reason: 'no-config' }
  }
  const rawMode = r.mode === undefined ? undefined : typeof r.mode === 'string' ? r.mode.trim() : null
  if (rawMode === null || (rawMode !== undefined && (rawMode.length > 128 || /[\u0000-\u001f\u007f]/.test(rawMode)))) {
    return badArgs()
  }
  const mode = rawMode === '' ? undefined : rawMode
  if (mode !== undefined && acpInstance === null) return badArgs()
  const localAgent = agent !== undefined || acpInstance !== null
  if (
    r.command !== undefined &&
    (typeof r.command !== 'string' || r.command.length > 1024 || /[\u0000-\u001f\u007f]/.test(r.command))
  ) {
    return badArgs()
  }
  let nativeSession: AgentNativeSessionRequest | undefined
  if (r.nativeSession !== undefined) {
    if (!localAgent) return badArgs()
    const normalized = normalizeAgentNativeSessionRequest(r.nativeSession)
    if (normalized === null) return badArgs()
    nativeSession = normalized
  }
  const images = chatImagesFrom(r.images)
  if (images === null) return badArgs()
  let carryoverRequest: { libraryId: string; conversationId: string } | undefined
  if (r.carryover !== undefined) {
    const parsed = carryoverRequestFrom(r.carryover)
    if (parsed === null) return badArgs()
    carryoverRequest = parsed
  }
  const senderId = e.sender.id
  if (libraryId !== null && manager.libraryOfSender(senderId) !== libraryId) return badArgs()
  const rawRunId = typeof r.runId === 'string' && r.runId.length <= 200 && !/[\u0000-\u001f\u007f]/.test(r.runId)
    ? r.runId : ''
  if (r.stream === true && (rawRunId === '' || typeof r.runId !== 'string')) return badArgs()
  if (carryoverRequest !== undefined && rawRunId === '') return badArgs()
  const key = rawRunId !== '' ? agentRunBudgetKey(senderId, rawRunId) : null
  if (key && aiRuns.has(key)) return badArgs()
  const controller = new AbortController()
  let mcpToken: string | null = null
  const releaseMcpToken = (): void => {
    const token = mcpToken
    if (token === null) return
    mcpToken = null
    aiMcpTokens.delete(token)
    questionBroker.settle(entry => entry.token === token, 'stopped')
  }
  const stop = () => {
    controller.abort()
    releaseMcpToken()
    questionBroker.settle(entry => entry.senderId === senderId, 'stopped')
  }
  if (key) {
    aiRuns.set(key, controller)
    e.sender.once('destroyed', stop)
  }
  const apiPortForRun = apiBoundPort
  // 作用域仅显式请求时生效；缺省/未知一律不注入，避免材料问答等路径意外拿到工具
  const mcpScope: McpScope | null =
    localAgent && acpInstance?.tools !== 'none' && (r.mcpScope === 'read' || r.mcpScope === 'write')
      && apiPortForRun !== null && apiTokenStore
      ? r.mcpScope
      : null
  const runMcpToken = mcpScope === null ? null : randomBytes(24).toString('hex')
  const webPrefs = normalizeWebPrefs(r.web)
  if (webPrefs !== undefined) aiWebPrefs = webPrefs
  const delegationTarget: DelegatedTaskTarget | null =
    r.delegation === true && mcpScope !== null && libraryId !== null && assistantSessionId !== null && localAgent
      ? {
          configId: r.configId,
          baseUrl: r.baseUrl,
          model: r.model,
          ...(agent !== undefined ? { agent } : {}),
          ...(typeof r.command === 'string' && r.command !== '' ? { command: r.command } : {}),
          ...(acpInstanceId !== undefined ? { acpInstanceId } : {}),
          ...(typeof r.reasoning === 'string' && r.reasoning !== '' ? { reasoning: r.reasoning } : {}),
          ...(mode !== undefined ? { mode } : {}),
          scope: mcpScope,
          proposal: r.proposal === true,
        }
      : null
  if (runMcpToken !== null && mcpScope !== null) {
    mcpToken = runMcpToken
    aiMcpTokens.set(runMcpToken, {
      scope: mcpScope,
      senderId,
      runId: rawRunId,
      controller,
      ...(r.proposal === true ? { proposal: true } : {}),
      ...(libraryId !== null ? { libraryId } : {}),
      ...(assistantSessionId !== null ? { sessionId: assistantSessionId } : {}),
      ...(typeof r.context === 'string' && r.context !== '' ? { turnContext: r.context } : {}),
      ...(delegationTarget !== null ? { delegation: { target: delegationTarget } } : {}),
    })
  }
  if (r.delegation === true && libraryId !== null && assistantSessionId !== null) {
    delegationService.deliverPending({ senderId, sessionId: assistantSessionId, libraryId })
  }
  // 外部 MCP 只在自动档注入：外部工具的动作立即发生、不能进本轮提案草稿，需同意档不注入
  let externalMcp: AgentExternalMcpServer[] = []
  if (localAgent && mcpScope === 'write' && r.proposal !== true) {
    const servers = normalizeExternalMcpServersPrefs(r.externalMcp) ?? []
    externalMcp = toAgentExternalMcpServers(
      externalMcpForScope(mcpScope, servers),
      (server) => readSecretSafeForMain(server.id),
    )
  }
  const redact = (text: string): string => runMcpToken === null ? text : text.split(runMcpToken).join('***')
  const acpCarryoverIdentity = acpInstance !== null ? acpRouteIdentity(acpInstance) : null
  const carryoverProviderInstance = agent === 'opencode' && typeof r.configId === 'string'
    ? nativeSessionProviderInstance(agent, r.configId)
    : null
  const carryover: AgentCarryoverContext | undefined =
    carryoverRequest !== undefined && r.stream === true
      ? acpCarryoverIdentity !== null
        ? {
            ...carryoverRequest,
            turnId: rawRunId,
            provider: acpCarryoverIdentity.provider,
            providerInstance: acpCarryoverIdentity.providerInstance,
            owner: String(senderId),
            redact,
          }
        : agent === 'opencode' && carryoverProviderInstance !== null
          ? {
              ...carryoverRequest,
              turnId: rawRunId,
              provider: 'opencode-acp',
              providerInstance: carryoverProviderInstance,
              owner: String(senderId),
              redact,
            }
          : undefined
      : undefined
  if (carryover !== undefined && !carryoverOwnersAttached.has(senderId)) {
    carryoverOwnersAttached.add(senderId)
    e.sender.once('destroyed', () => {
      carryoverOwnersAttached.delete(senderId)
      releaseAcpCarryovers({ owner: String(senderId) }, 'library-changed')
    })
  }
  const streamOnEvent = r.stream === true && rawRunId !== ''
    ? (event: AiStreamEvent): void => {
      const sender = e.sender
      if (sender.isDestroyed()) return
      const safe = sanitizeAiStreamEventForIpc(event, redact)
      try {
        sender.send(AI_STREAM_CHANNEL, { runId: rawRunId, event: safe })
      } catch {
        /* 窗口关闭中不再推流 */
      }
    }
    : undefined
  if (runMcpToken !== null && streamOnEvent && parentSessionId === null && parentTaskId === null) {
    const entry = aiMcpTokens.get(runMcpToken)
    if (entry) entry.streamOnEvent = streamOnEvent
  }
  const permissionAgent = acpInstance?.name ?? (agent === 'opencode' ? agentDefinition(agent).name : null)
  const requestPermission: AcpPermissionRequest | undefined = permissionAgent && key && streamOnEvent
    && parentSessionId === null && parentTaskId === null
    ? async (title, signal) => {
        const active = () => !signal.aborted && !controller.signal.aborted && aiRuns.get(key) === controller
        if (!active()) return false
        const approved = await askAcpPermission(permissionAgent, redact(title), request =>
          pauseAgentRunBudgetDuring(key, () => questionBroker.ask({
            senderId, runId: rawRunId, token: 'acp:' + key, request,
            signal: AbortSignal.any([signal, controller.signal]),
          })))
        return approved && active()
      }
    : undefined
  let task: Promise<unknown>
  try {
    task = acpInstance
      ? runAcpAgentChat(
          {
            instance: acpInstance,
            ...(requestPermission ? { requestPermission } : {}),
            ...(images.length ? { images } : {}),
            model: r.model,
            user: r.user,
            ...(typeof r.system === 'string' ? { system: r.system } : {}),
            ...(typeof r.context === 'string' && r.context !== '' ? { context: r.context } : {}),
            ...(typeof r.reasoning === 'string' && r.reasoning !== '' ? { reasoning: r.reasoning } : {}),
            ...(mode !== undefined ? { mode } : {}),
            ...(nativeSession !== undefined ? { nativeSession } : {}),
            ...(runMcpToken && apiPortForRun !== null ? { mcp: { url: machineMcpUrl(apiPortForRun, libraryId), token: runMcpToken } } : {}),
            ...(externalMcp.length > 0 ? { externalMcp } : {}),
            ...(carryover !== undefined ? { carryover } : {}),
            ...(key !== null ? { budgetKey: key } : {}),
            signal: controller.signal,
            ...(streamOnEvent ? { onEvent: streamOnEvent } : {}),
            onStats,
          },
          createAgentHostOps({ sessionRoot: join(app.getPath('userData'), 'assistant-workspaces') }),
        )
      : agent
      ? runAgentChat(
          {
            agent,
            ...(requestPermission ? { requestPermission } : {}),
            ...(images.length ? { images } : {}),
            configId: r.configId,
            ...(typeof r.command === 'string' && r.command !== '' ? { command: r.command } : {}),
            model: r.model,
            user: r.user,
            ...(typeof r.system === 'string' ? { system: r.system } : {}),
            ...(typeof r.context === 'string' && r.context !== '' ? { context: r.context } : {}),
            ...(typeof r.reasoning === 'string' && r.reasoning !== '' ? { reasoning: r.reasoning } : {}),
            ...(runMcpToken && apiPortForRun !== null ? { mcp: { url: machineMcpUrl(apiPortForRun, libraryId), token: runMcpToken } } : {}),
            ...(externalMcp.length > 0 ? { externalMcp } : {}),
            ...(nativeSession !== undefined ? { nativeSession } : {}),
            ...(carryover !== undefined ? { carryover } : {}),
            ...(key !== null ? { budgetKey: key } : {}),
            signal: controller.signal,
            ...(streamOnEvent ? { onEvent: streamOnEvent } : {}),
            onStats,
          },
          createAgentHostOps({ sessionRoot: join(app.getPath('userData'), 'assistant-workspaces') }),
        )
      : aiChat(
          aiDeps,
          {
            configId: r.configId,
            baseUrl: r.baseUrl,
            protocol: r.protocol === undefined ? 'chat-completions' : r.protocol as AiHttpProtocol,
            model: r.model,
            user: r.user,
            ...(images.length ? { images } : {}),
            ...(typeof r.system === 'string' ? { system: r.system } : {}),
            ...(typeof r.context === 'string' && r.context !== '' ? { context: r.context } : {}),
            ...(r.json === true ? { json: true } : {}),
            ...(typeof r.temperature === 'number' ? { temperature: r.temperature } : {}),
            ...(typeof r.reasoning === 'string' && r.reasoning !== '' ? { reasoning: r.reasoning } : {}),
            onStats,
          },
          controller.signal,
          streamOnEvent,
        )
  } catch (err) {
    releaseMcpToken()
    if (key) {
      aiRuns.delete(key)
      e.sender.removeListener('destroyed', stop)
    }
    recordRun('other')
    throw err
  }
  return task
    .then(
      (result) => {
        const ok = result !== null && typeof result === 'object' && (result as { ok?: unknown }).ok === true
        const reason = result !== null && typeof result === 'object' ? (result as { reason?: unknown }).reason : undefined
        recordRun(ok ? 'ok' : typeof reason === 'string' ? reason : 'other')
        if (ok && libraryId !== null && assistantSessionId !== null && rawRunId !== '') {
          const isChildTurn = parentSessionId !== null && parentSessionId !== assistantSessionId
          const matchedTask = isChildTurn && parentTaskId !== null
            ? delegationService.tasks().find(task =>
                task.id === parentTaskId
                && task.owner.libraryId === libraryId
                && task.owner.sessionId === parentSessionId)
            : undefined
          const usage = (result as { usage?: AiUsageTokens }).usage
          const rec = buildTokenUsageRecord({
            id: `run:${rawRunId}`,
            libraryId,
            sessionId: assistantSessionId,
            runId: rawRunId,
            ...(isChildTurn ? { parentSessionId } : {}),
            ...(matchedTask?.parentRunId ? { parentRunId: matchedTask.parentRunId } : {}),
            origin: isChildTurn || nativeSession?.previous !== undefined ? 'continuation' : 'main',
            provider: tokenUsageProviderOf({
              ...(acpInstanceId !== undefined ? { acpInstanceId } : {}),
              ...(agent !== undefined ? { agent } : {}),
            }),
            ...(typeof r.model === 'string' && r.model.trim() !== '' ? { model: r.model.trim() } : {}),
            timestampMs: Date.now(),
            ...(usage !== undefined ? { usage } : {}),
          })
          if (rec) tokenUsageStore.record(rec)
        }
        return streamOnEvent
          ? finishAiStream(streamTicket, result, marker => e.sender.send(AI_STREAM_CHANNEL, marker))
          : result
      },
      (err: unknown) => {
        recordRun('other')
        throw err
      },
    )
    .finally(() => {
      releaseMcpToken()
      if (key) {
        aiRuns.delete(key)
        e.sender.removeListener('destroyed', stop)
      }
    })
})

function readSecretSafeForMain(id: string): string | null {
  try {
    return readSecretForMain(aiDeps, id)
  } catch {
    return null
  }
}
function webToolkitFor(prefs: AiWebPrefs | undefined): WebToolkit {
  return createWebToolkit({ http: aiDeps.http, readSecret: readSecretSafeForMain }, prefs)
}
/** 渲染层在偏好保存/启动时同步网页配置（不含密钥；密钥始终在主进程钥匙串） */
ipcMain.on('qua:ai/web-config', (_e, raw: unknown) => {
  aiWebPrefs = normalizeWebPrefs(raw)
})
/** 设置页「测试搜索」：只回结果或封闭错误，不把 key/原始报文过桥 */
ipcMain.handle('qua:web/test', async (_e, req: unknown) => {
  const r = req && typeof req === 'object' ? (req as Record<string, unknown>) : null
  if (!r) return { ok: false, error: { code: 'bad-args', message: 'bad request' } }
  const prefs = normalizeWebPrefs(r.web) ?? aiWebPrefs
  const query = typeof r.query === 'string' ? r.query : 'Qua'
  return webToolkitFor(prefs).search(query, 3)
})
/** 外部 MCP 只读探测：发一条 initialize，只回封闭状态，不调用工具也不跟重定向 */
ipcMain.handle('qua:ai/mcp-probe', async (_e, raw: unknown) => {
  const server = normalizeExternalMcpServer(raw)
  if (!server) return { ok: false, state: 'bad-response', message: 'invalid server config' }
  let token: string | undefined
  if (server.auth === 'bearer') {
    const value = readSecretSafeForMain(server.id)
    if (value === null || value === '') {
      return { ok: false, state: 'auth', message: 'bearer token is missing' }
    }
    token = value
  }
  return probeMcpServer(
    { http: aiDeps.http },
    {
      transport: server.transport,
      url: server.url,
      ...(server.headers ? { headers: server.headers } : {}),
      ...(token !== undefined ? { token } : {}),
    },
  )
})

/** 写／清一条配置的密钥（空串＝清空）。值只往钥匙串去，不落别处。 */
ipcMain.handle('qua:ai/set-secret', (_e, configId: unknown, secret: unknown) => {
  if (typeof configId !== 'string' || typeof secret !== 'string') return { ok: false }
  return aiSetSecret(aiDeps, configId, secret)
})

/** 这条配置有没有密钥（表单只显示「有／没有」） */
ipcMain.handle('qua:ai/has-secret', (_e, configId: unknown) => {
  if (typeof configId !== 'string') return { ok: false, has: false }
  try {
    return { ok: true, has: aiHasSecret(aiDeps, configId) }
  } catch {
    return { ok: false }
  }
})


registerVideo()
registerWidget()

ipcMain.handle('qua:link/archive', (_e, raw: unknown) =>
  webToolkitFor({ fetch: { ...aiWebPrefs?.fetch, enabled: true, allowPrivate: false } }).fetch(raw),
)

/** 取网页标题（显式动作）：出站走唯一传输缝；失败只回封闭 reason，原始异常与页面字节不过桥 */
ipcMain.handle('qua:link/fetch-title', (_e, raw: unknown) => {
  if (typeof raw !== 'string') return { ok: false, reason: 'bad-url' }
  return fetchLinkTitle(raw, http.fetch)
})

/** 链接站点图标：只回受控 data URL 或封闭失败码，不把原始字节/异常带过桥 */
ipcMain.handle('qua:link/fetch-favicon', (_e, raw: unknown) => {
  if (typeof raw !== 'string') return { ok: false, reason: 'bad-url' }
  return fetchLinkFavicon(raw, http.fetch)
})

/**
 * macOS 浏览器私有剪贴板里的带标题链接（实测 Edge 写入
 * `org.microsoft.titled-hyperlink` / `org.microsoft.link-preview`，标准
 * `public.html` 为空）。按格式后缀识别，兼容复用这两个格式的其它微软应用；
 * 只回这两份原文，不把整块系统剪贴板交给渲染层。
 */
ipcMain.handle('qua:clipboard/link-extras', async () => {
  try {
    const items = await clipboard.read()
    let html = ''
    let preview = ''
    for (const item of items) {
      for (const type of item.types) {
        const kind = type.includes('titled-hyperlink') ? 'html' : type.includes('link-preview') ? 'preview' : ''
        if (kind === '') continue
        const blob = await item.getType(type)
        if (!(blob instanceof Blob) || blob.size > 256 * 1024) continue
        const text = await blob.text()
        if (kind === 'html' && html === '') html = text
        if (kind === 'preview' && preview === '') preview = text
      }
    }
    return html !== '' || preview !== '' ? { html, preview } : null
  } catch {
    return null
  }
})

/** 诊断：桥面不可信，渲染层送来的两个词再过一次封闭枚举才落盘 */
ipcMain.on('qua:diag/error', (_e, where: unknown, family: unknown) => {
  if (!isErrorWhere(where) || !isErrorFamily(family)) return
  diag.errorShape(where, family)
  diag.flush()
})
ipcMain.handle('qua:diag/report', () => diag.report())

/* ------------------------------------------------------------ 选库（首次启动 / 菜单） */

/** 打开/建库失败都弹这一句：给原因，不给「什么都没发生」 */
function failureText(f: OpenFailure): string {
  switch (f.reason) {
    case 'quit-in-progress':
      return ''
    case 'not-a-library':
      return t('library.fail.notALibrary')
    case 'missing':
      return t('library.fail.missing', { dir: f.dir })
    case 'bad-manifest':
      return t('library.fail.badManifest')
    case 'identity-conflict':
      return t('library.fail.identityConflict')
    case 'too-new':
      return t('library.fail.tooNew', { version: String(f.version) })
    case 'corrupt':
      return t('library.fail.corrupt')
    case 'migrate-failed':
      return t('library.fail.migrateFailed', { detail: f.detail })
    case 'path-too-deep':
      return t('library.fail.pathTooDeep')
    case 'io':
      return t('library.fail.io', { detail: f.detail })
  }
}

/** 第一次启动自动建的演示库：固定 id 让自检能核对目录，不靠随机回读 */
const HELP_LIBRARY_ID = '00000000000000000000000000000001'

function failBox(f: OpenFailure): void {
  if (f.reason === 'quit-in-progress') return
  void dialog.showMessageBox({ type: 'error', title: APP_NAME, message: failureText(f) })
}

/**
 * 自定义协议响应的 CORS 头。
 *
 * **不是可选项**：`<img>` 不需要 CORS，但阅读器用 `fetch` 取书——自定义 scheme 的
 * fetch 要「注册时 `corsEnabled`」与「响应带 ACAO」两条同时在场，缺一条连请求都发不出去。
 * `content-range` 不在 safelist 里，必须显式 expose，否则 pdf.js 读不到总长。
 */
const ASSET_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range',
  'access-control-expose-headers': 'content-range, content-length, accept-ranges',
  'accept-ranges': 'bytes',
}

/** 本地文件的一次响应：**异步流式**，Range 按需读，绝不把整份字节读进内存。 */
async function serveLocalFile(
  request: Request,
  path: string,
  mime: string,
  cacheControl: string,
  etag?: string,
  attachment = false,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: ASSET_CORS })
  let size: number
  try {
    size = (await withTimeout(statAsync(path), 8000)).size
  } catch (e) {
    const timeout = e instanceof Error && e.message === 'external root timeout'
    return new Response(null, { status: timeout ? 503 : 404, headers: ASSET_CORS })
  }
  const headers: Record<string, string> = {
    ...ASSET_CORS,
    'content-type': mime,
    'cache-control': cacheControl,
    ...(etag ? { etag } : {}),
    // 不透明文件强制下载语义：行里的 mime 是标签不是指令，存进来的 html 不许在本协议下当页面跑
    ...(attachment ? { 'content-disposition': 'attachment' } : {}),
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: { ...headers, 'content-length': String(size) } })
  }
  const range = request.headers.get('range')
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (!m) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
    const a = m[1] === '' ? null : Number(m[1])
    const b = m[2] === '' ? null : Number(m[2])
    const start = a === null ? Math.max(0, size - (b ?? 0)) : a
    const end = a === null || b === null ? size - 1 : Math.min(b, size - 1)
    if (!Number.isFinite(start) || start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
    }
    const stream = createReadStream(path, { start, end })
    request.signal.addEventListener('abort', () => stream.destroy())
    return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
      status: 206,
      headers: {
        ...headers,
        'content-range': `bytes ${start}-${end}/${size}`,
        'content-length': String(end - start + 1),
      },
    })
  }
  const stream = createReadStream(path)
  request.signal.addEventListener('abort', () => stream.destroy())
  return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
    status: 200,
    headers: { ...headers, 'content-length': String(size) },
  })
}

/**
 * 协议出口的 mime 口径：认得的能力（图/书/视频）按资产行给类型；其余一律
 * octet-stream + attachment——行里的 mime 是标签不是指令，存进来的 html
 * 不许在本协议下被当页面打开（`assetKindOf` 是唯一判据，与身体分派同源）。
 */
function serveMimeOf(mime: string): { mime: string; attachment: boolean } {
  return assetKindOf(mime) !== null
    ? { mime, attachment: false }
    : { mime: 'application/octet-stream', attachment: true }
}

/**
 * `qua-asset://<hash>` → 那份字节。地址就是内容 ⇒ immutable 缓存。
 * Range 206 是阅读器/视频的前提；读写都走异步流，慢盘/网络卷不阻塞主进程。
 */
async function serveAsset(request: Request): Promise<Response> {
  const hash = new URL(request.url).hostname
  if (!isAssetHash(hash)) return new Response(null, { status: 400, headers: ASSET_CORS })
  const hit = await kernel.locateAsset(hash)
  if (!hit) return new Response(null, { status: 404, headers: ASSET_CORS })
  const serve = serveMimeOf(hit.mime)
  return serveLocalFile(request, hit.path, serve.mime, 'public, max-age=31536000, immutable', undefined, serve.attachment)
}

/**
 * `qua-file://<root>/<相对路径>?m=<mime>` → 已授权根内的一份文件。
 *
 * 路径只来自用户选过的文件；处理器每次重新验根内包含。外部文件**可变**⇒
 * 不用 immutable（换成 ETag/no-cache），NAS 上别的客户端改了文件不会被旧缓存盖住。
 */
async function serveExternal(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: ASSET_CORS })
  const url = new URL(request.url)
  const root = url.hostname
  let rel = ''
  try {
    rel = url.pathname
      .split('/')
      .slice(1)
      .map((seg) => decodeURIComponent(seg))
      .join('/')
  } catch {
    return new Response(null, { status: 400, headers: ASSET_CORS })
  }
  const mime = url.searchParams.get('m') ?? ''
  // mime 只是引用快照里的标签：形状不对的整条拒；认不出的类型照常服务但强制下载（见 serveMimeOf）
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mime)) {
    return new Response(null, { status: 400, headers: ASSET_CORS })
  }
  const res = await resolveExternalFile(root, rel)
  if (res.status === 'offline') return new Response(null, { status: 503, headers: ASSET_CORS })
  if (res.status !== 'ok') return new Response(null, { status: 404, headers: ASSET_CORS })
  const serve = serveMimeOf(mime)
  return serveLocalFile(request, res.path, serve.mime, 'no-cache', `"${res.size}-${res.mtime}"`, serve.attachment)
}

/** `qua-thumb://<asset|file>/…` → 封面缓存；生成不了就 404，卡片退回类型占位。 */
async function serveThumb(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: ASSET_CORS })
  const url = new URL(request.url)
  const parts = url.pathname
    .split('/')
    .slice(1)
    .map((seg) => decodeURIComponent(seg))
  const host = url.hostname
  const rawVersion = url.searchParams.get('v')
  const vm = rawVersion ? /^(\d+)-(\d+)$/.exec(rawVersion) : null
  const version = vm ? { size: Number(vm[1]), mtime: Number(vm[2]) } : undefined
  const result =
    host === 'asset'
      ? await coverService.owned(parts[0] ?? '')
      : host === 'file'
        ? await coverService.external(parts[0] ?? '', parts.slice(1).join('/'), version)
        : { status: 'missing' as const }
  if (result.status !== 'ok') return new Response(null, { status: 404, headers: ASSET_CORS })
  return new Response(result.bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      ...ASSET_CORS,
      'content-type': 'image/jpeg',
      'cache-control': result.cache,
      etag: result.etag,
      'content-length': String(result.bytes.byteLength),
    },
  })
}

/** PDF 引擎辅助文件的类型（按后缀现算；表外一律 octet-stream，`fetch` 端不靠它判内容） */
const APP_ASSET_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
}

/**
 * `qua-app://pdfjs/<相对路径>` → 随包发布的 PDF 引擎辅助文件。
 *
 * dev 从 `node_modules/pdfjs-dist` 读（Vite 构建不会替我们复制它们），
 * 打包后读 `dist/pdfjs`（`vite.config.ts` 的 `closeBundle` 把三个目录复制进去）。
 * 路径必须落在根内：这是壳里唯一按请求路径读文件的地方。
 */
async function serveApp(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: ASSET_CORS })
  const url = new URL(request.url)
  if (url.hostname !== 'pdfjs') return new Response(null, { status: 404, headers: ASSET_CORS })
  const root = app.isPackaged
    ? join(app.getAppPath(), 'dist', 'pdfjs')
    : join(app.getAppPath(), 'node_modules', 'pdfjs-dist')
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.(\/|\\|$))+/, '')
  const abs = join(root, rel)
  if (abs !== root && !abs.startsWith(root + sep)) return new Response(null, { status: 403, headers: ASSET_CORS })
  try {
    const st = statSync(abs)
    if (!st.isFile()) return new Response(null, { status: 404, headers: ASSET_CORS })
    const ext = abs.slice(abs.lastIndexOf('.'))
    return new Response(readFileSync(abs), {
      status: 200,
      headers: {
        ...ASSET_CORS,
        'content-type': APP_ASSET_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    })
  } catch {
    return new Response(null, { status: 404, headers: ASSET_CORS })
  }
}

/**
 * 执行 `--restore-backup=` 排队的恢复（启动时、开库之前）。
 *
 * 库目录**从快照路径反推**：快照一定住在 `<库目录>/backups/*.db`（`snapshotLibrary`
 * 是唯一写入者）。不额外要求用户再给一个「恢复哪个库」的参数——两个参数能不一致，
 * 而一个路径不会。
 *
 * 失败**不静默**：弹一个原生错误框并跳过这次恢复（库保持原样），然后照常启动。
 * 启动失败比「这次恢复没成」严重得多，所以这里不 throw。
 */


/**
 * 启动落点：`lastOpenedId` 能开就开它；否则开列表里第一个库；
 * 一个库都没有时自动建**帮助库**（固定 id）——第一次启动就有一个可编辑的演示库，
 * 随后靠左槽的库卡切库，不再弹原生选库对话框。
 *
 * 固定 id：自检能对着注册表里该条目的 `path` 核对，不靠随机回读；
 * 老用户在 `app.json` 里已有库时完全不走这里。
 */
let bootLibrariesInFlight: Promise<void> | null = null

async function bootLibraries(): Promise<void> {
  if (bootLibrariesInFlight) return bootLibrariesInFlight
  const attempt = bootLibrariesOnce()
  bootLibrariesInFlight = attempt
  try {
    await attempt
  } finally {
    if (bootLibrariesInFlight === attempt) bootLibrariesInFlight = null
  }
}

async function bootLibrariesOnce(): Promise<void> {
  const loaded = loadRegistry(REGISTRY_IO)
  const last = loaded.registry.lastOpenedId
  let lastFailure: OpenFailure | null = null
  if (last) {
    const r = await manager.open(last)
    if (r.status === 'ok') return
    console.warn('[library] lastOpenedId failed to open, falling back', r.failure)
    lastFailure = r.failure
  }
  const first = loaded.registry.libraries.find((entry) => entry.id !== last)
  if (first) {
    const r = await manager.open(first.id)
    if (r.status === 'ok') return
    console.warn('[library] first library failed to open', r.failure)
    failBox(r.failure)
    return
  }
  if (lastFailure) {
    failBox(lastFailure)
    return
  }
  const r = await manager.create(HELP_LIBRARY_ID, t('library.helpName'))
  if (r.status === 'failed') {
    console.error('[library] failed to create help library', r.failure)
    failBox(r.failure)
  }
}

/**
 * **全局异常的两个兜底**（在主进程与 `whenReady` 之前装）。
 *
 * 为什么要装：打磨期最贵的 bug 形状是「界面没反应但没报错」——主进程抛的错
 * 没人接时 Electron 只会往 stderr 打一行（用户看不到），rejection 更是静默。
 * 装上之后至少有三样：① 诊断文件里有 `error` 事件；② 开发者日志里有原文；
 * ③ 应用**不因此退出**（一个未捕获的异常不该关掉用户正在写的笔记）。
 *
 * ⚠️ 只记族（`familyOf`），**不记 message**——message 里有路径与正文。
 */
process.on('uncaughtException', (e) => {
  diag.error('uncaught', e)
  diag.flush()
  console.error('[main] uncaught exception', e)
})
process.on('unhandledRejection', (e) => {
  diag.error('unhandled', e)
  diag.flush()
  console.error('[main] unhandled rejection', e)
})

/**
 * 渲染进程崩了（`render-process-gone`）。
 *
 * 这个事件只有主进程能看到——渲染层自己崩了就没机会记录了。所以它是
 * 「白屏了但什么都没说」这类报告的唯一线索。
 *
 * `details.reason` 是**外部字符串**（值域随 Electron 版本变）⇒ 映射进封闭枚举，
 * 认不出降级 `unknown`，绝不透传（见 `crashReasonOf`）。
 */
function watchRendererCrash(w: BrowserWindow): void {
  w.webContents.on('render-process-gone', (_e, details) => {
    diag.crash('renderer', details.reason)
    diag.flush()
    console.error('[main] renderer process gone', details.reason)
  })
}

function revealApp(link?: string): void {
  const bossRevealed = bossKey.revealHidden()
  const residentRevealed = resident.restoreHidden()
  if (link) {
    void handleBlockLink(link)
    return
  }
  // 恢复过主窗就保留原焦点顺序；只恢复快记窗时仍需重新开库。
  const windows = manager.liveWindows()
  if ((bossRevealed || residentRevealed) && windows.length > 0) return
  focusMainWindowOrRetry(windows, bootReady, () => { void bootLibraries() })
}

// 单实例：第二次从 Finder 双击只是把已有窗口拉到前面（而不是起第二个 app 抢同一份库）
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, commandLine) => {
    revealApp(commandLine.find((a) => a.startsWith(`${BLOCK_LINK_SCHEME}://`)))
  })

  void app.whenReady().then(async () => {
    /**
     * **同步加密是主进程级前置**：libsodium 的 WASM 在任何 seal/open 之前必须就绪。
     *
     * 原来是各调用点自己等（引擎走 IPC handler、keys 走 unlock/create），而
     * `ensureRemoteMeta` 这类主进程直调信封的路径漏了 —— 启动第一轮同步每轮抛
     * 「crypto not initialized」，还被渲染层吞掉。现在在开窗之前把这份前置做掉，
     * 具体调用点的 await 只是给测试/无壳入口留的防线，不再是唯一保障。
     */
    await initCrypto()
    delegationService.recover()
    diag.launch({ version: app.getVersion(), platform: process.platform, isolated: ISOLATED })
    diag.slow('boot', Date.now() - BOOT_T0)
    if (diag.previousExitUnclean) {
      // 上次没走 orderly exit（崩溃／被 kill／断电）。**只记一条**，不打扰用户：
      // 「上次异常退出」本身不是错误，但它是解释「为什么少了一句话」的上下文。
      console.warn('[main] previous run ended without an orderly exit')
      diag.push({ kind: 'crash', process: 'main', reason: 'abnormal-exit' })
    }
    diag.flush()

    Menu.setApplicationMenu(buildMenu())
    protocol.handle(ASSET_SCHEME, serveAsset)
    protocol.handle(APP_SCHEME, serveApp)
    protocol.handle(EXTERNAL_SCHEME, serveExternal)
    protocol.handle(THUMB_SCHEME, serveThumb)
    protocol.handle(PLUGIN_SCHEME, (request) => pluginStore.serve(new URL(request.url)))
    pluginStore.onChange(() => {
      for (const w of BrowserWindow.getAllWindows()) if (manager.libraryOfSender(w.webContents.id) !== null) w.webContents.send('qua:plugins/changed')
    })
    const lan = ensureLanServer()
    if (lan) await lan.init()
    await bootLibraries()
    bootReady = true
    // 本机接口基座：绑不上（端口被占用）只记一笔、设置面如实说未运行，不挡开窗
    apiTokenStore = createApiTokenStore(join(app.getPath('userData'), 'qua-api.json'))
    const machineGateway = new MachineGateway({
      registry: () => {
        const loaded = loadRegistry(REGISTRY_IO)
        return {
          libraries: loaded.registry.libraries.map((entry) => ({
            id: entry.id,
            dir: libraryDir(REGISTRY_IO, entry),
            name: entry.name,
          })),
          lastOpenedId: loaded.registry.lastOpenedId ?? null,
        }
      },
      hosts: {
        forwardApi: (libraryId, envelope, action) => kernel.forwardApi(libraryId, envelope, action),
        forwardAssetPut: (libraryId, bytes, mime, name) => kernel.forwardAssetPut(libraryId, bytes, mime, name),
      },
    })
    apiServer = createApiServer({
      machine: machineGateway,
      token: () => apiTokenStore!.token(),
      mcpToken: (token) => {
        const hit = aiMcpTokens.get(token)
        if (!hit) return null
        return {
          scope: hit.scope,
          ...(hit.runId !== '' ? { action: hit.runId } : {}),
          ...(hit.proposal === true ? { proposal: true } : {}),
          ...(typeof hit.turnContext === 'string' && hit.turnContext !== '' ? { turnContext: hit.turnContext } : {}),
          ...(hit.libraryId !== undefined ? { libraryId: hit.libraryId } : {}),
          ...(hit.streamOnEvent
            ? {
                updatePlan: (plan: AiPlan | null): boolean => {
                  const active = aiMcpTokens.get(token)
                  const runKey = agentRunBudgetKey(hit.senderId, hit.runId)
                  const controller = hit.controller
                  if (active !== hit || hit.runId === '' || !controller || controller.signal.aborted
                    || aiRuns.get(runKey) !== controller || !hit.streamOnEvent
                    || webContents.fromId(hit.senderId)?.isDestroyed() !== false) return false
                  hit.streamOnEvent({ type: 'plan', plan })
                  return true
                },
              }
            : {}),
        }
      },
      webTools: () => webToolkitFor(aiWebPrefs),
      mcpDelegation: (token) => {
        const hit = aiMcpTokens.get(token)
        if (!hit?.delegation || !hit.sessionId || !hit.libraryId) return null
        const caller: DelegatedTaskCaller = {
          sessionId: hit.sessionId,
          libraryId: hit.libraryId,
          senderId: hit.senderId,
          runId: hit.runId,
          delegation: true,
          target: hit.delegation.target,
        }
        return {
          delegateTask: (args) => delegationService.delegateTask(caller, args),
          taskStatus: (args) => delegationService.taskStatus(caller, args),
          taskCancel: (args) => delegationService.taskCancel(caller, args),
        }
      },
      askMcpQuestion,
      // dev 排障打印入参（审计默认只记指纹不记内容）；正式包关，环境变量可临时打开
      logArgs: () => !app.isPackaged || process.env.QUA_API_LOG_ARGS === '1',
    })
    const listenPort = !app.isPackaged && process.env.QUA_EPHEMERAL_API === '1' ? 0 : API_PORT
    void apiServer
      .listen(listenPort)
      .then((port) => {
        apiBoundPort = port
      })
      .catch((e) => {
        apiBoundPort = null
        console.warn('[main] 本机接口启动失败（设置面会显示未运行）', e)
      })
    const initial = initialBlockLink()
    if (initial) void handleBlockLink(initial)

    app.on('activate', () => revealApp())
  })


  /**
   * 退出前等所有库 settle。
   *
   * ⚠️ 这里是 `preventDefault` 的**第二处**（第一处是每个窗口的 `close`）：
   * 不挡的话 app 会直接退，renderer 那 250ms 防抖里最后一批就丢了。
   * 挡住后先让所有活跃 renderer 预检落盘，任一失败就留在 app；全部成功再关窗与内核。
   */
  let quitState: 'idle' | 'pending' | 'confirmed' = 'idle'
  app.on('before-quit', (e) => {
    if (quitState === 'confirmed') return
    e.preventDefault()
    if (quitState === 'pending') return
    quitState = 'pending'
    void manager.quitAll().then((saved) => {
      if (!saved) {
        quitState = 'idle'
        return
      }
      bossKey.unregister()
      quickNote.unregister()
      resident.dispose()
      delegationService.shutdown()
      void apiServer?.close().catch(() => {})
      // 正常退出：写一条 `exit` 并删 `session-active`（否则下次启动会把它误报成非正常退出）
      diag.orderlyExit()
      void (lanServer?.stop().catch(() => {}) ?? Promise.resolve()).then(() => {
        quitState = 'confirmed'
        app.quit()
      })
    }).catch((err: unknown) => {
      quitState = 'idle'
      console.warn('[app] quit held after library close failed:', err instanceof Error ? err.message : String(err))
    })
  })

  app.on('window-all-closed', () => {
    // 全部窗口关掉后注销全局键：macOS 留在 Dock 时也不留一个按了没反应的快捷键
    bossKey.unregister()
    quickNote.unregister()
    // macOS 惯例是留在 Dock 里（`activate` 再开回来）；其它平台直接退
    if (quitState === 'idle' && process.platform !== 'darwin') app.quit()
  })
  app.on('will-quit', () => {
    disposeOpenCodeAcpPool()
    bossKey.unregister()
    quickNote.unregister()
    resident.dispose()
  })
}
