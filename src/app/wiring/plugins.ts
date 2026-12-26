/**
 * **插件运行时**：读包 → 启停 → 把插件登记的命令、菜单接进应用 → 逐条判它的请求。
 *
 * 权限只在 `handle` 一处判：后台脚本与面板的每个请求都走它，按 `plugin.json` 声明的权限放行。
 * 读写笔记走与外部工具同一套机器接口（白名单、参数校验、全库视角都现成），这里不另造一份。
 *
 * 启用许可按**整个包的指纹**记：任何一个文件变了就回到「待确认」，不会悄悄跑起换过的代码。
 */
import { apiCommandOp } from '../../core/api/contract.ts'
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import { bindingIdOf, isBindingRowHidden, setBindingRowPrefs, setPluginBindings, surfaceRowList, type Binding, type SurfaceRowView } from '../../core/infra/bindings.ts'
import { t } from '../../core/infra/msg.ts'
import type { App, CommandDecl, Handler } from '../../core/infra/ports.ts'
import { moveRowOrder, withRowHidden, withRowOrder } from '../../core/infra/row-prefs.ts'
import type { MarketPlanResult, MarketSearchState, MarketUpdate, MarketUpdateState, PluginAdminApi, PluginInstallPlan, PluginInstallResult, PluginItem, PluginLogEntry, PluginLogLevel, PluginRowItem, PluginRowKind } from '../../core/plugin/api.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import { openFloatingPanel, type FloatingPanelHandle } from '../../ui/overlay/plugin-float.ts'
import type { ThemeDefinition } from '../../core/theme/definition.ts'
import { isMarketRepo, diffPermissions, parseRepoInput, releaseIssue, versionNewer, type MarketRelease, type MarketRepo } from '../../core/plugin/market.ts'
import { isPluginSource, parsePluginManifest, pluginText, resolvePlugins, settingValues, type BrokenPlugin, type LoadedPlugin, type PluginRawEntry, type PluginSource } from '../../core/plugin/manifest.ts'
import { checkPluginFiles, readPluginZip, type PluginZipFile } from '../../core/plugin/zip-package.ts'
import { panelUrl, pluginIconRef } from '../../core/plugin/panel.ts'
import { buildPluginWorkerSource, parsePluginMessage, type PluginCall, type PluginContribution, type PluginEvent } from '../../core/plugin/sandbox.ts'
import type { Prefs } from '../../core/storage/prefs.ts'
import { panelTheme } from './panel-theme.ts'

export interface PluginHostBridge {
  pluginsList?(): Promise<unknown>
  pluginsInstall?(files: unknown, replace: boolean, dev: boolean, source?: unknown): Promise<unknown>
  onPluginsChanged?(cb: () => void): void
  pluginsRemove?(key: string): Promise<unknown>
  pluginsReveal?(): Promise<unknown>
  pluginsDataGet?(key: string): Promise<unknown>
  pluginsDataSet?(key: string, name: string, value: unknown): Promise<unknown>
  pluginsFetch?(key: string, url: string, init: unknown): Promise<unknown>
  /** 市集：topic 搜索、仓库详情、下载并校验资产（都住主进程；这里只转发） */
  marketSearch?(force: boolean): Promise<unknown>
  marketDetail?(input: string, force: boolean): Promise<unknown>
  marketDownload?(input: string): Promise<unknown>
}

/**
 * **装了哪些插件**：主题页（要它带来的主题）和运行时共用一份。
 *
 * 与运行时分开是因为时机：主题要在第一次画界面之前就位，否则每次打开都先闪一下默认主题；
 * 而运行时要等命令表和机器接口都就绪。
 */
export interface PluginCatalog {
  plugins: readonly LoadedPlugin[]
  broken: readonly BrokenPlugin[]
  loading: boolean
  /** 第一次读完 */
  ready: Promise<void>
  reload(): Promise<void>
  /** 装着就能用的主题。带脚本的插件要启用了才算 */
  themes(): readonly ThemeDefinition[]
  subscribe(cb: () => void): void
}

/** 有没有要运行的东西；只带主题的插件没有，装上就能用，不需要开关 */
export const pluginRuns = (p: LoadedPlugin): boolean => p.js !== undefined || p.manifest.panels.length > 0
const allowedIn = (prefs: Prefs, p: LoadedPlugin): boolean => {
  const known = prefs.pluginsEnabled[p.key]
  return known !== undefined && (p.dev || known === p.digest)
}

export function createPluginCatalog(bridge: PluginHostBridge, prefs: () => Prefs): PluginCatalog {
  const listeners: (() => void)[] = []
  const catalog: PluginCatalog = {
    plugins: [],
    broken: [],
    loading: true,
    ready: Promise.resolve(),
    async reload() {
      const raw = (await bridge.pluginsList?.().catch(() => [])) as PluginRawEntry[] | undefined
      Object.assign(catalog, resolvePlugins(raw ?? [], locale()), { loading: false })
      for (const cb of listeners) cb()
    },
    themes: () => catalog.plugins.filter((p) => !pluginRuns(p) || allowedIn(prefs(), p)).flatMap((p) => p.themes),
    subscribe: (cb) => void listeners.push(cb),
  }
  catalog.ready = catalog.reload()
  // 文件夹里有动静就重读：自己在改的插件当场换上新代码，别的停下来等确认
  bridge.onPluginsChanged?.(() => void catalog.reload())
  return catalog
}

export interface PluginDeps {
  bridge: PluginHostBridge
  catalog: PluginCatalog
  prefs: () => Prefs
  scheduleDeviceSave: () => void
  /** 登记一条命令；返回撤销登记 */
  register: (decl: CommandDecl, handler: Handler) => () => void
  /** 插件的命令、面板变了：重算可配键位、重画槽（命令小卡与面板都在槽里） */
  changed: () => void
  /** 机器接口；`action` 相同的多次写并成一步撤销 */
  api: (command: string, args: Record<string, unknown>, action: string) => Promise<{ ok: boolean; result?: unknown; error?: { message?: string } }>
  finishAction: (action: string) => void
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  open: (id: string, where: 'center' | 'side' | 'tab') => void
  openPanel: (plugin: string, panel: string, surface?: 'slot' | 'floating') => void
  /** 一次命令作用在哪几块（与内置块命令同一份判据） */
  targets: (args: Record<string, unknown>, app: App) => string[]
  activePage: () => string
  template: () => Promise<readonly { path: string; text: string }[]>
  /** 全局 Esc 分层：浮窗关闭不另挂 document 监听 */
  layers: Layers
}

export interface PluginPanelView {
  title: string
  icon: string
  body: HTMLElement
}

export interface PluginsController {
  api: PluginAdminApi
  /** 槽里的一张面板；`slot` 是这一格的稳定身份，同一格重画时拿回同一个页面 */
  panel(plugin: string, panel: string, slot: string): PluginPanelView
  /** 槽里已经不在的面板收掉 */
  prunePanels(live: ReadonlySet<string>): void
  panels(): readonly { plugin: string; panel: string; title: string; icon: string }[]
  /** 在浮窗里打开一个面板：同一面板已开着就聚焦，不重建页面 */
  openFloating(plugin: string, panel: string): void
  emit(event: Extract<PluginEvent, 'page' | 'change' | 'theme'>, detail?: unknown): void
}

interface Running {
  plugin: LoadedPlugin
  worker: Worker | null
  state: 'starting' | 'on' | 'error'
  error?: string
  undo: (() => void)[]
  bindings: Binding[]
  /** 有过写入、还没收成一步撤销的动作 */
  wrote: Set<string>
}

interface Panel {
  plugin: string
  id: string
  body: HTMLElement
  frame: HTMLIFrameElement | null
  digest: string
}

const START_MS = 5000
const FLOAT_SLOT_PREFIX = 'float:'
const floatingSlotOf = (plugin: string, panel: string): string => `${FLOAT_SLOT_PREFIX}${plugin}:${panel}`
const locale = (): 'zh' | 'en' => (document.documentElement.lang.startsWith('zh') ? 'zh' : 'en')
const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export function setupPlugins(deps: PluginDeps): PluginsController {
  const running = new Map<string, Running>()
  const panels = new Map<string, Panel>()
  let floating: { slot: string; handle: FloatingPanelHandle } | null = null
  const listeners = new Set<() => void>()
  const { catalog } = deps
  let runs = 0

  const notify = (): void => {
    for (const cb of [...listeners]) cb()
  }
  const LOGS_MAX = 60
  const logs = new Map<string, PluginLogEntry[]>()
  let logNotify = 0
  const pushLog = (key: string, source: PluginLogEntry['source'], level: PluginLogLevel, text: string): void => {
    let list = logs.get(key)
    if (!list) logs.set(key, (list = []))
    list.push({ source, level, text: text.slice(0, 1000) })
    if (list.length > LOGS_MAX) list.splice(0, list.length - LOGS_MAX)
    if (listeners.size === 0 || logNotify !== 0) return
    logNotify = window.setTimeout(() => {
      logNotify = 0
      notify()
    }, 250)
  }
  const syncBindings = (): void => {
    const rows = [...running.values()].flatMap((r) => r.bindings)
    // 右键菜单里所有插件共用一层「插件」：对这一块有任何一条**没被用户藏掉**的可用才出现
    const whens = [
      ...new Set(
        rows
          .filter((b) => b.kind === 'menu' && b.command !== undefined && !isBindingRowHidden('menu', bindingIdOf(b)))
          .map((b) => b.when ?? '')
          .filter((w) => w !== ''),
      ),
    ]
    if (whens.length > 0) {
      rows.push({ submenu: 'blockPlugin/', kind: 'menu', when: whens.join(' || '), group: 'block/5-more', order: 15, layer: 'plugin', label: t('menu.cat.plugin'), icon: 'lucide:puzzle', actsOn: 'block' })
    }
    setPluginBindings(rows)
    deps.changed()
    notify()
  }

  const pluginKeyOfRow = (command: string | undefined): string => {
    if (command === undefined || !command.startsWith('plugin.')) return ''
    const rest = command.slice('plugin.'.length)
    const at = rest.indexOf('/')
    return at > 0 ? rest.slice(0, at) : ''
  }

  const pluginRowsOf = (kind: PluginRowKind): Array<{ row: SurfaceRowView; plugin: string }> =>
    surfaceRowList(kind).flatMap((row) => {
      const b = row.binding
      if (b.layer !== 'plugin' || b.command === undefined) return []
      const plugin = pluginKeyOfRow(b.command)
      return plugin === '' ? [] : [{ row, plugin }]
    })

  /* ------------------------------------------------------------ 请求 */

  /** 插件能做什么只有这里说了算。抛出的错误原样回给插件 */
  async function handle(plugin: LoadedPlugin, call: PluginCall, run: string, from: Panel | null): Promise<unknown> {
    const m = plugin.manifest
    const need = (p: 'read' | 'write' | 'network'): void => {
      if (!m.permissions.includes(p)) throw new Error(`permission "${p}" is not declared in plugin.json`)
    }
    switch (call.method) {
      case 'api': {
        const op = apiCommandOp(call.command)
        if (!op) throw new Error(`unknown api: ${call.command}`)
        need(op.capability === 'read' ? 'read' : 'write')
        const live = running.get(plugin.key)
        const action = `plugin:${m.id}:${run === '' ? `x${++runs}` : run}`
        const r = await deps.api(call.command, call.args, action)
        if (!r.ok) throw new Error(r.error?.message ?? 'failed')
        if (op.capability !== 'read') {
          // 一次点击里的多次修改等它做完再收；定时器、面板里的零散修改各自一步
          if (run !== '' && live) live.wrote.add(run)
          else deps.finishAction(action)
        }
        return r.result
      }
      case 'data.get':
        return ((await deps.bridge.pluginsDataGet?.(plugin.key)) as Record<string, unknown> | undefined)?.[call.key]
      case 'data.keys':
        return Object.keys(((await deps.bridge.pluginsDataGet?.(plugin.key)) as Record<string, unknown> | undefined) ?? {})
      case 'data.set': {
        const r = await deps.bridge.pluginsDataSet?.(plugin.key, call.key, call.value)
        if (!isRecord(r) || r.ok !== true) throw new Error('save failed')
        return undefined
      }
      case 'settings':
        return settingValues(m, deps.prefs().pluginSettings[plugin.key])
      case 'fetch': {
        need('network')
        const r = await deps.bridge.pluginsFetch?.(plugin.key, call.url, call.init)
        if (!isRecord(r) || typeof r.error === 'string') throw new Error(isRecord(r) ? String(r.error) : 'network')
        return r
      }
      case 'toast':
        deps.toast(call.text, call.kind)
        return undefined
      case 'open':
        deps.open(call.id, call.where)
        return undefined
      case 'panel':
        if (m.panels.some((p) => p.id === call.id)) deps.openPanel(plugin.key, call.id, call.surface)
        return undefined
      case 'post':
        // 后台脚本发给所有面板；面板发给后台与别的面板
        if (from) running.get(plugin.key)?.worker?.postMessage({ type: 'event', name: 'message', detail: call.message })
        for (const p of panels.values()) {
          if (p.plugin === plugin.key && p !== from) p.frame?.contentWindow?.postMessage({ type: 'event', name: 'message', detail: call.message }, '*')
        }
        return undefined
    }
  }

  const answer = (plugin: LoadedPlugin, raw: { seq: number; run: string; call: PluginCall }, reply: (m: unknown) => void, from: Panel | null): void => {
    handle(plugin, raw.call, raw.run, from).then(
      (value) => reply({ type: 'reply', seq: raw.seq, ok: true, value }),
      (e: unknown) => reply({ type: 'reply', seq: raw.seq, ok: false, error: e instanceof Error ? e.message : String(e) }),
    )
  }

  /* ------------------------------------------------------------ 登记 */

  function contribute(r: Running, item: PluginContribution): void {
    const { key, manifest } = r.plugin
    const icon = pluginIconRef(key, item.icon ?? manifest.icon)
    const name = `plugin.${key}/${item.kind === 'command' ? item.id : `${item.kind}-${item.id}`}`
    const decl: CommandDecl = {
      name,
      title: item.title,
      capability: 'plugin',
      undoable: false,
      version: manifest.version,
      category: t('menu.cat.plugin'),
      pluginOwner: { id: key, name: pluginText(manifest.name, locale()) },
      keywords: [key, pluginText(manifest.name, 'zh'), pluginText(manifest.name, 'en')],
      ...(item.kind === 'command' && !item.hidden ? { tile: { icon } } : { hidden: true }),
      ...(item.kind === 'menu' ? { actsOn: 'block' as const } : {}),
    }
    const handler: Handler = (args, app) => {
      if (!r.worker) return false
      const context = { blockIds: deps.targets(args, app), pageId: deps.activePage() }
      r.worker.postMessage({ type: 'run', key: `${item.kind}:${item.id}`, run: `r${++runs}`, context })
      return true
    }
    r.undo.push(deps.register(decl, handler))
    if (item.kind === 'command' && item.key !== undefined) {
      r.bindings.push({ command: name, kind: 'keymap', key: item.key, layer: 'plugin' })
    }
    if (item.kind === 'menu') {
      const when = item.on === 'page' ? 'blockMenuTarget && blockHasPageRole' : item.on === 'tag' ? 'blockMenuTarget && blockHasTagRole' : 'blockMenuTarget'
      r.bindings.push({ command: name, kind: 'menu', when, group: `blockPlugin/${key}`, layer: 'plugin', label: item.title, icon, actsOn: 'block' })
    }
    if (item.kind === 'slash') {
      r.bindings.push({ command: name, kind: 'slash', when: 'editorTextFocus', group: 'slash/9-plugin', layer: 'plugin', label: item.title, keywords: [...(item.keywords ?? []), key], icon })
    }
    if (r.state === 'on') syncBindings()
  }

  /* ------------------------------------------------------------ 启停 */

  function stop(key: string): void {
    const r = running.get(key)
    if (!r) return
    running.delete(key)
    r.worker?.terminate()
    for (const f of r.undo) f()
  }

  function fail(r: Running, error: string): void {
    r.worker?.terminate()
    r.worker = null
    r.state = 'error'
    r.error = error
    pushLog(r.plugin.key, 'worker', 'error', error)
    for (const f of r.undo.splice(0)) f()
    r.bindings = []
    syncBindings()
  }

  function start(plugin: LoadedPlugin): void {
    stop(plugin.key)
    if (!pluginRuns(plugin)) return
    const r: Running = { plugin, worker: null, state: 'starting', undo: [], bindings: [], wrote: new Set() }
    running.set(plugin.key, r)
    logs.delete(plugin.key)
    // 只有面板：没有要在后台跑的东西
    if (plugin.js === undefined) {
      r.state = 'on'
      return
    }
    let url = ''
    try {
      const boot = { id: plugin.manifest.id, version: plugin.manifest.version, locale: document.documentElement.lang }
      url = createBlobUrl(new Blob([buildPluginWorkerSource(plugin.js, boot)], { type: 'text/javascript' }))
      r.worker = new Worker(url)
    } catch (e) {
      return fail(r, e instanceof Error ? e.message : String(e))
    }
    const timer = window.setTimeout(() => {
      if (r.state === 'starting') fail(r, 'timeout')
    }, START_MS)
    r.worker.addEventListener('error', (ev) => {
      if (running.get(plugin.key) === r) fail(r, ev.message || 'load failed')
    })
    r.worker.addEventListener('message', (ev: MessageEvent<unknown>) => {
      if (running.get(plugin.key) !== r || !r.worker) return
      const m = parsePluginMessage(ev.data)
      if (!m) return console.warn(`[plugin ${plugin.key}] ignored message`, ev.data)
      if (m.type === 'log') return pushLog(plugin.key, 'worker', m.level, m.text)
      if (m.type === 'ready') {
        window.clearTimeout(timer)
        revokeBlobUrl(url)
        r.state = 'on'
        if (plugin.manifest.permissions.includes('read')) r.worker.postMessage({ type: 'event', name: 'page', detail: deps.activePage() })
        return syncBindings()
      }
      if (m.type === 'contribute') return contribute(r, m.item)
      if (m.type === 'call') return answer(plugin, m, (x) => r.worker?.postMessage(x), null)
      if (m.type === 'size') return
      if (m.type === 'dismiss' || m.type === 'shown') return
      if (m.type === 'done') {
        if (r.wrote.delete(m.run)) deps.finishAction(`plugin:${plugin.manifest.id}:${m.run}`)
        return
      }
      // 启动时的错误＝这个插件跑不起来；运行中的错误只影响那一次动作
      if (r.state === 'starting') return fail(r, m.message)
      pushLog(plugin.key, 'worker', 'error', m.message)
      console.error(`[plugin ${plugin.key}]`, m.message)
      deps.toast(t('ui.plugin.actionFailed', { name: pluginText(plugin.manifest.name, locale()), reason: m.message }), 'warn')
    })
  }

  const allowed = (p: LoadedPlugin): boolean => allowedIn(deps.prefs(), p)

  /** 装着的插件变了：该停的停，该起的起，没变的不动 */
  function sync(): void {
    const { plugins } = catalog
    for (const key of [...running.keys()]) {
      const p = catalog.plugins.find((x) => x.key === key)
      if (!p || !allowed(p) || running.get(key)!.plugin.digest !== p.digest) stop(key)
    }
    for (const p of plugins) if (allowed(p) && !running.has(p.key)) start(p)
    refreshPanels()
    syncBindings()
  }
  const load = catalog.reload

  /* ------------------------------------------------------------ 面板 */

  const themeMessage = (): unknown => ({ type: 'theme', ...panelTheme() })

  window.addEventListener('message', (ev) => {
    for (const [slot, p] of panels) {
      if (!p.frame || ev.source !== p.frame.contentWindow) continue
      const plugin = catalog.plugins.find((x) => x.key === p.plugin)
      const m = parsePluginMessage(ev.data)
      if (!plugin || !m) return
      const reply = (x: unknown): void => p.frame?.contentWindow?.postMessage(x, '*')
      if (m.type === 'log') {
        pushLog(p.plugin, 'panel', m.level, m.text)
        return
      }
      if (m.type === 'ready') {
        reply(themeMessage())
        if (plugin.manifest.permissions.includes('read')) reply({ type: 'event', name: 'page', detail: deps.activePage() })
      }
      else if (m.type === 'shown') {
        p.frame.dataset.ready = '1'
      }
      else if (m.type === 'dismiss') {
        // 只有浮窗响应面板里的 Esc；侧槽卡留在原地，不因按 Esc 被关掉
        if (floating?.slot === slot) floating.handle.close()
      }
      else if (m.type === 'call') answer(plugin, m, reply, p)
      else if (m.type === 'size') p.frame.style.setProperty('--plugin-panel-h', String(m.height))
      else if (m.type === 'error') console.error(`[plugin ${p.plugin}/${p.id}]`, m.message)
      return
    }
  })

  // 拖卡片、拖块经过面板时，事件会被里面的网页收走：拖的时候让它不接指针
  const shield = (on: boolean) => (): void => {
    if (on) document.body.dataset.pluginShield = '1'
    else delete document.body.dataset.pluginShield
  }
  window.addEventListener('dragstart', shield(true), true)
  for (const end of ['dragend', 'drop']) window.addEventListener(end, shield(false), true)

  /** 启用着就放页面，没启用就说一句；包没变时页面原地不动 */
  function fill(p: Panel): void {
    const plugin = catalog.plugins.find((x) => x.key === p.plugin)
    const decl = plugin?.manifest.panels.find((x) => x.id === p.id)
    const live = plugin && decl && allowed(plugin)
    const digest = live ? plugin.digest : ''
    if (p.digest === digest && p.body.childElementCount > 0) return
    p.digest = digest
    p.frame = null
    if (!live) {
      const hint = document.createElement('p')
      hint.className = 'plugin-panel-off'
      hint.textContent = t(plugin ? 'ui.plugin.panelOff' : 'ui.plugin.panelGone')
      p.body.replaceChildren(hint)
      return
    }
    const frame = document.createElement('iframe')
    frame.className = 'plugin-panel-frame'
    frame.setAttribute('sandbox', 'allow-scripts allow-forms')
    frame.title = pluginText(decl.title, locale())
    frame.src = panelUrl(plugin.key, decl.file, plugin.digest, { id: plugin.manifest.id, version: plugin.manifest.version, locale: document.documentElement.lang })
    p.frame = frame
    p.body.replaceChildren(frame)
    // 兜底：面板桥没能发 shown（页面被拦或脚本极旧）时也让它露出来
    window.setTimeout(() => {
      if (p.frame === frame) frame.dataset.ready = '1'
    }, 1200)
  }
  function refreshPanels(): void {
    for (const p of panels.values()) fill(p)
  }

  /* ------------------------------------------------------------ 管理 */

  /** 装已经读进来的文件（新建插件的模板、zip 解包之后）：整包判据走 `checkPluginFiles`，不另写一份 */
  async function installFiles(files: readonly PluginZipFile[], replace: boolean, dev = false, source?: PluginSource): Promise<PluginInstallResult> {
    const checked = checkPluginFiles(files)
    if (!checked.ok) return { ok: false, reason: checked.reason }
    const r = await deps.bridge.pluginsInstall?.(files.filter((f) => !/(^|\/)(\.|node_modules\/)/.test(f.path)), replace, dev, source)
    if (!isRecord(r) || r.ok !== true) return { ok: false, reason: isRecord(r) && typeof r.reason === 'string' ? r.reason : 'io' }
    await load()
    return { ok: true, id: String(r.id) }
  }

  /** zip 字节 → 预算／解包／校验 → 宿主落盘。手动选的 zip 与市集下载的字节都走这一条 */
  async function installZip(zip: Uint8Array, replace: boolean, source?: PluginSource): Promise<PluginInstallResult> {
    const read = await readPluginZip(zip)
    if (!read.ok) return { ok: false, reason: read.reason }
    return installFiles(read.files, replace, false, source)
  }

  /* ------------------------------------------------------------ 市集（GitHub） */

  type MarketFailureLike = { ok: false; reason: string; retryAt?: number }
  type MarketDetailOk = { ok: true; repo: MarketRepo; release: MarketRelease | null; manifestText?: string; stale?: boolean }

  const marketSearch = async (force = false): Promise<MarketSearchState> => {
    if (!deps.bridge.marketSearch) return { status: 'error', repos: [], error: 'offline' }
    let raw: unknown
    try {
      raw = await deps.bridge.marketSearch(force)
    } catch {
      raw = null
    }
    if (!isRecord(raw) || raw.ok !== true || !Array.isArray(raw.repos)) {
      return { status: 'error', repos: [], error: isRecord(raw) && typeof raw.reason === 'string' ? raw.reason : 'network' }
    }
    const repos = (raw.repos as unknown[]).filter(isMarketRepo)
    return {
      status: 'ready',
      repos,
      ...(typeof raw.fetchedAt === 'number' ? { fetchedAt: raw.fetchedAt } : {}),
      ...(raw.stale === true ? { stale: true } : {}),
    }
  }

  const fetchDetail = async (input: string, force = false): Promise<MarketDetailOk | MarketFailureLike> => {
    if (!deps.bridge.marketDetail) return { ok: false, reason: 'offline' }
    let raw: unknown
    try {
      raw = await deps.bridge.marketDetail(input, force)
    } catch {
      raw = null
    }
    if (!isRecord(raw) || raw.ok !== true || !isMarketRepo(raw.repo) || (raw.release !== null && !isRecord(raw.release))) {
      return { ok: false, reason: isRecord(raw) && typeof raw.reason === 'string' ? raw.reason : 'network' }
    }
    return {
      ok: true,
      repo: raw.repo,
      release: (raw.release as MarketRelease | null) ?? null,
      ...(typeof raw.manifestText === 'string' ? { manifestText: raw.manifestText } : {}),
      ...(raw.stale === true ? { stale: true } : {}),
    }
  }

  /** 只算「装什么、要什么权限、会不会替换」，不下载也不落盘 */
  const marketPlan = async (input: string): Promise<MarketPlanResult> => {
    if (parseRepoInput(input) === null) return { ok: false, reason: 'bad-repo' }
    const d = await fetchDetail(input, false)
    if (!d.ok) return d
    if (d.release === null) return { ok: false, reason: 'no-release' }
    const release = d.release
    const issue = releaseIssue(release)
    if (issue !== null) return { ok: false, reason: issue }
    const m = parsePluginManifest(d.manifestText)
    // 约定：tag `v<version>` 与发布版 plugin.json 的 version 一致，否则更新永远对不上
    if (m.ok && m.manifest.version !== release.version) return { ok: false, reason: 'version-mismatch' }
    const manifest = m.ok ? m.manifest : undefined
    const manifestIssue = m.ok ? undefined : d.manifestText === undefined ? 'manifest-missing' : (m.issues[0] ?? 'manifest-json')
    const key = manifest?.id
    const live = key !== undefined ? catalog.plugins.find((p) => p.key === key || p.manifest.id === key) : undefined
    const broken = key !== undefined ? catalog.broken.find((b) => b.key === key) : undefined
    const installed: PluginInstallPlan['installed'] = live
      ? { key: live.key, version: live.manifest.version, ...(live.source !== undefined ? { source: live.source } : {}) }
      : broken
        ? { key: broken.key, version: '' }
        : undefined
    const sameSource = installed?.source?.kind === 'github' && installed.source.repoId === d.repo.repoId
    const diff = live && manifest ? diffPermissions(live.manifest, manifest) : undefined
    return {
      ok: true,
      plan: {
        repo: d.repo,
        release: { ...release, asset: release.asset! },
        ...(manifest !== undefined ? { manifest } : {}),
        ...(manifestIssue !== undefined ? { manifestIssue } : {}),
        ...(installed !== undefined ? { installed } : {}),
        sameSource,
        ...(diff !== undefined ? { diff } : {}),
      },
    }
  }

  /** 用户确认之后才下载：sha256 与计划里的对不上就停下（发布内容可能在两次之间换了） */
  const marketInstall = async (plan: PluginInstallPlan): Promise<PluginInstallResult> => {
    if (!isRecord(plan) || !isMarketRepo(plan.repo) || !isRecord(plan.release) || !isRecord(plan.release.asset)) return { ok: false, reason: 'bad-repo' }
    const asset = plan.release.asset
    if (typeof asset.sha256 !== 'string') return { ok: false, reason: 'no-digest' }
    if (!deps.bridge.marketDownload) return { ok: false, reason: 'offline' }
    let raw: unknown
    try {
      raw = await deps.bridge.marketDownload(`${plan.repo.owner}/${plan.repo.name}`)
    } catch {
      raw = null
    }
    if (!isRecord(raw) || raw.ok !== true) return { ok: false, reason: isRecord(raw) && typeof raw.reason === 'string' ? raw.reason : 'network' }
    if (!isPluginSource(raw.source) || raw.source.sha256 !== asset.sha256 || raw.source.repoId !== plan.repo.repoId) return { ok: false, reason: 'changed' }
    const bytes = raw.bytes instanceof Uint8Array ? raw.bytes : raw.bytes instanceof ArrayBuffer ? new Uint8Array(raw.bytes) : null
    if (bytes === null) return { ok: false, reason: 'zip' }
    const key = plan.manifest?.id
    const existsNow = key !== undefined && [...catalog.plugins, ...catalog.broken].some((x) => x.key === key)
    // 确认框说的是「全新安装」，但在途时同名插件冒出来了：不静默覆盖，让用户重新点一次看清替换确认
    if (existsNow && plan.installed === undefined) return { ok: false, reason: 'exists' }
    return installZip(bytes, plan.installed !== undefined, raw.source)
  }

  /** 只查已装且带出处的插件；逐个走主进程缓存（6h），不并发打 GitHub */
  const marketCheckUpdates = async (force = false): Promise<MarketUpdateState> => {
    if (!deps.bridge.marketDetail) return { status: 'idle', updates: {} }
    const updates: Record<string, MarketUpdate> = {}
    let failed: string | undefined
    for (const p of catalog.plugins) {
      const src = p.source
      if (src === undefined || src.kind !== 'github') continue
      const d = await fetchDetail(src.repo, force)
      if (!d.ok) {
        if (d.reason !== 'no-repo' && d.reason !== 'no-release') failed = failed ?? d.reason
        continue
      }
      if (d.release === null || releaseIssue(d.release) !== null) continue
      const release = d.release
      if (!versionNewer(release.version, p.manifest.version)) continue
      const m = parsePluginManifest(d.manifestText)
      // 发布版声明的 id 对不上：不是这个插件的更新（例如仓库改成发另一个包）
      if (m.ok && m.manifest.id !== p.key) continue
      const diff = m.ok ? diffPermissions(p.manifest, m.manifest) : undefined
      updates[p.key] = {
        key: p.key,
        repo: d.repo,
        version: release.version,
        tag: release.tag,
        ...(release.notes !== undefined ? { notes: release.notes } : {}),
        ...(m.ok ? { manifest: m.manifest } : {}),
        ...(diff !== undefined ? { diff } : {}),
      }
    }
    return { status: 'ready', updates, ...(failed !== undefined ? { error: failed } : {}) }
  }

  const api: PluginAdminApi = {
    snapshot: () => ({
      loading: catalog.loading,
      broken: catalog.broken,
      plugins: catalog.plugins.map((p): PluginItem => {
        const r = running.get(p.key)
        const known = deps.prefs().pluginsEnabled[p.key]
        return {
          key: p.key,
          manifest: p.manifest,
          runs: pluginRuns(p),
          dev: p.dev,
          state: r ? r.state : known !== undefined && !allowed(p) ? 'changed' : 'off',
          ...(r?.error !== undefined ? { error: r.error } : {}),
          settings: settingValues(p.manifest, deps.prefs().pluginSettings[p.key]),
          ...(p.source !== undefined ? { source: p.source } : {}),
        }
      }),
    }),
    market: { search: marketSearch, plan: marketPlan, install: marketInstall, checkUpdates: marketCheckUpdates },
    async install(zip, replace = false) {
      return installZip(zip, replace)
    },
    async create() {
      const taken = new Set([...catalog.plugins, ...catalog.broken].map((p) => p.key))
      let n = 1
      const idOf = (): string => (n === 1 ? 'my-plugin' : `my-plugin-${n}`)
      while (taken.has(idOf())) n++
      const name = `${t('ui.plugin.newName')}${n === 1 ? '' : ` ${n}`}`
      const files = (await deps.template()).map((f) => {
        const text = f.path === 'plugin.json' ? `${JSON.stringify({ ...(JSON.parse(f.text) as object), id: idOf(), name }, null, 2)}\n` : f.text
        return { path: f.path, data: new TextEncoder().encode(text) }
      })
      const r = await installFiles(files, false, true)
      // 自己建的，建它就是为了用：直接打开
      if (r.ok) api.setEnabled(r.id, true)
      return r
    },
    setEnabled(key, on) {
      const p = catalog.plugins.find((x) => x.key === key)
      if (!p) return
      if (on) {
        deps.prefs().pluginsEnabled[key] = p.digest
        start(p)
      } else {
        delete deps.prefs().pluginsEnabled[key]
        stop(key)
      }
      deps.scheduleDeviceSave()
      refreshPanels()
      syncBindings()
    },
    async uninstall(key) {
      stop(key)
      const r = await deps.bridge.pluginsRemove?.(key)
      const ok = isRecord(r) && r.ok === true
      if (ok) {
        delete deps.prefs().pluginsEnabled[key]
        delete deps.prefs().pluginSettings[key]
        logs.delete(key)
        deps.scheduleDeviceSave()
      }
      await load()
      return ok
    },
    setSetting(key, name, value) {
      const all = deps.prefs().pluginSettings
      all[key] = { ...all[key], [name]: value }
      deps.scheduleDeviceSave()
      const p = catalog.plugins.find((x) => x.key === key)
      if (p) send(p.key, 'settings', settingValues(p.manifest, all[key]))
    },
    rows(): readonly PluginRowItem[] {
      return (['slash', 'menu'] as const).flatMap((kind) =>
        pluginRowsOf(kind).map(({ row, plugin }): PluginRowItem => ({
          id: row.id,
          kind,
          plugin,
          title: row.binding.label ?? row.binding.command ?? '',
          group: row.binding.group ?? '',
          hidden: row.hidden,
        })),
      )
    },
    setRowHidden(kind, id, hidden) {
      if (!pluginRowsOf(kind).some(({ row }) => row.id === id)) return
      const p = deps.prefs()
      p.bindingRowPrefs = withRowHidden(p.bindingRowPrefs, kind, id, hidden)
      setBindingRowPrefs(p.bindingRowPrefs)
      deps.scheduleDeviceSave()
      syncBindings()
    },
    moveRow(kind, id, delta) {
      const rows = pluginRowsOf(kind).map(({ row }) => ({ id: row.id, group: row.binding.group ?? '' }))
      const order = moveRowOrder(rows, id, delta)
      if (order === null) return
      const p = deps.prefs()
      p.bindingRowPrefs = withRowOrder(p.bindingRowPrefs, kind, order)
      setBindingRowPrefs(p.bindingRowPrefs)
      deps.scheduleDeviceSave()
      notify()
    },
    logs: (key) => logs.get(key) ?? [],
    reload: load,
    async reveal() {
      const r = await deps.bridge.pluginsReveal?.()
      return isRecord(r) && r.ok === true
    },
    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }

  function send(key: string, name: PluginEvent, detail: unknown): void {
    running.get(key)?.worker?.postMessage({ type: 'event', name, detail })
    for (const p of panels.values()) if (p.plugin === key) p.frame?.contentWindow?.postMessage({ type: 'event', name, detail }, '*')
  }

  catalog.subscribe(sync)
  if (!catalog.loading) sync()

  function panelOf(plugin: string, id: string, slot: string): PluginPanelView {
    let p = panels.get(slot)
    if (!p) {
      const body = document.createElement('div')
      body.className = 'plugin-panel'
      p = { plugin, id, body, frame: null, digest: '-' }
      panels.set(slot, p)
    }
    fill(p)
    const found = catalog.plugins.find((x) => x.key === plugin)
    const decl = found?.manifest.panels.find((x) => x.id === id)
    return { title: decl ? pluginText(decl.title, locale()) : plugin, icon: decl ? pluginIconRef(plugin, decl.icon) : 'lucide:puzzle', body: p.body }
  }

  function openFloating(plugin: string, id: string): void {
    const slot = floatingSlotOf(plugin, id)
    if (floating?.slot === slot) {
      floating.handle.focus()
      return
    }
    const previous = floating
    floating = null
    previous?.handle.close()
    deps.layers.closeMenu()
    deps.layers.closePopover()
    const view = panelOf(plugin, id, slot)
    const handle = openFloatingPanel({
      title: view.title,
      icon: view.icon,
      body: view.body,
      layers: deps.layers,
      closeLabel: t('ui.plugin.closePanel'),
      onClose: () => {
        panels.delete(slot)
        if (floating?.handle === handle) floating = null
      },
    })
    floating = { slot, handle }
  }

  return {
    api,
    panel: panelOf,
    prunePanels(live) {
      for (const k of [...panels.keys()]) if (!live.has(k) && !k.startsWith(FLOAT_SLOT_PREFIX)) panels.delete(k)
    },
    panels: () =>
      catalog.plugins.filter(allowed).flatMap((p) => p.manifest.panels.map((x) => ({ plugin: p.key, panel: x.id, title: pluginText(x.title, locale()), icon: pluginIconRef(p.key, x.icon) }))),
    openFloating,
    emit(event, detail) {
      if (event === 'theme') {
        const m = themeMessage()
        for (const p of panels.values()) p.frame?.contentWindow?.postMessage(m, '*')
        return
      }
      // 「打开了哪一页」「哪些块变了」本身就是笔记信息：没要读权限的插件收不到
      for (const r of running.values()) if (r.state === 'on' && r.plugin.manifest.permissions.includes('read')) send(r.plugin.key, event, detail)
    },
  }
}
