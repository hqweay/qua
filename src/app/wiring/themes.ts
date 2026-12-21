/**
 * **主题装配**：主题插件注册/启停/卸载/重新加载、外观解析与运行态（CSS 注入 ＋ 沙箱 JS）。
 *
 * 分层口径：
 *   · 插件包 schema/校验（`core/theme/plugin.ts`）、CSS/JS 安全策略、沙箱协议、选择解析都在 core；
 *   · 宿主 IO 两套实现见 `theme-plugin-host.ts`（桌面约定目录 / 浏览器本机存储）——
 *     本文件只消费注入的 `ThemePluginHost`，不认识 IPC/localStorage；
 *   · 本文件在装配层把已启用插件注册进主题目录、改设备偏好、把校验通过的 CSS/token 写进
 *     `<style>`（`textContent`，不经 HTML 解析）并起停 Worker。
 *
 * 回退与清理：
 *   · 坏包隔离进 `broken`（只显示错误与卸载入口），不影响内置预设和其它插件；
 *   · 选中插件缺失/停用/损坏/变体不符 → 回退该变体默认内置主题并带回原因；
 *   · JS 仅在编辑后的插件在本机显式信任（代码指纹）后运行；异常/超时/切换/停用会终止 Worker
 *     并清掉 JS 覆盖，静态主题 CSS 与默认界面不受影响。
 */
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import { darkQuery, themeOptionsOf } from '../../core/infra/theme.ts'
import {
  isThemeJsTrusted,
  themeJsFingerprint,
  type ThemeDefinition,
  type ThemeIssue,
} from '../../core/theme/definition.ts'
import {
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
  isBuiltinThemeId,
} from '../../core/theme/builtin.ts'
import {
  installInputOf,
  parseThemePluginBundle,
  resolveThemePluginEntries,
  type BrokenThemePlugin,
  type LoadedThemePlugin,
  type ThemePluginHost,
} from '../../core/theme/plugin.ts'
import type {
  BrokenThemePluginItem,
  ThemeAppearance,
  ThemeImportOutcome,
  ThemePluginApi,
  ThemePluginItem,
  ThemePluginSnapshot,
  ThemeRuntimeError,
  ThemeRuntimeState,
} from '../../core/theme/plugin-api.ts'
import { effectiveThemeSelection, resolveActiveTheme, type ThemeFallbackReason } from '../../core/theme/resolve.ts'
import {
  createThemeSandbox,
  jsPatchStyleText,
  themeHasJs,
  type ThemeSandboxContext,
  type ThemeSandboxController,
  type ThemeSandboxError,
  type ThemeSandboxPatch,
  type ThemeSandboxStatus,
  type ThemeWorkerLike,
} from '../../core/theme/sandbox.ts'
import { themeCssIssues } from '../../core/theme/css.ts'
import type { Prefs } from '../../core/storage/prefs.ts'

export type { ThemeAppearance } from '../../core/theme/plugin-api.ts'

export interface ThemeWiringDeps {
  prefs: () => Prefs
  pluginHost: ThemePluginHost
  scheduleDeviceSave: () => void
  /** 主题/偏好/插件集合变化后重画：applyChrome ＋ 调试面等（装配层给；避免本文件反向依赖 chrome） */
  afterChange: () => void
  locale: () => string
  now?: () => number
  createWorker?: (source: string) => ThemeWorkerLike
  scheduleInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
  timeoutMs?: number
}

export interface ThemesController {
  api: ThemePluginApi
  appearance(): ThemeAppearance
  apply(appearance: ThemeAppearance): void
  reload(): Promise<boolean>
  ready(): Promise<boolean>
  dispose(): void
}

const STATIC_STYLE_ID = 'qua-theme-css'
const JS_STYLE_ID = 'qua-theme-js-css'
const TICK_MS = 60_000

function browserWorker(source: string): ThemeWorkerLike {
  const url = createBlobUrl(new Blob([source], { type: 'text/javascript' }))
  let worker: Worker
  try {
    worker = new Worker(url)
  } catch (err) {
    revokeBlobUrl(url)
    throw err
  }
  let revoked = false
  const revoke = (): void => {
    if (revoked) return
    revoked = true
    revokeBlobUrl(url)
  }
  return {
    postMessage: (m) => worker.postMessage(m),
    terminate: () => {
      worker.terminate()
      revoke()
    },
    addEventListener: (type, listener) => worker.addEventListener(type, listener as EventListener),
    removeEventListener: (type, listener) => worker.removeEventListener(type, listener as EventListener),
  }
}

function writeStyle(id: string, css: string): void {
  if (typeof document === 'undefined') return
  const root = document.head ?? document.documentElement
  if (!root) return
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (css === '') {
    if (el) el.textContent = ''
    return
  }
  if (!el) {
    el = document.createElement('style')
    el.id = id
    el.setAttribute('data-qua-theme-style', '1')
    root.append(el)
  }
  if (el.textContent !== css) el.textContent = css
}

const sameErr = (a?: ThemeRuntimeError, b?: ThemeRuntimeError): boolean =>
  a?.code === b?.code && a?.detail === b?.detail

function sameRuntime(a: ThemeRuntimeState, b: ThemeRuntimeState): boolean {
  return (
    a.activeThemeId === b.activeThemeId &&
    a.variant === b.variant &&
    a.source === b.source &&
    a.fallback === b.fallback &&
    a.jsStatus === b.jsStatus &&
    sameErr(a.cssError, b.cssError) &&
    sameErr(a.jsError, b.jsError)
  )
}

function errorText(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err)
  } catch {
    return 'error'
  }
}

type PluginRegistry = { plugins: LoadedThemePlugin[]; broken: BrokenThemePlugin[] }

export function setupThemes(deps: ThemeWiringDeps): ThemesController {
  const now = deps.now ?? (() => Date.now())
  const locale = deps.locale
  const listeners = new Set<() => void>()
  let registry: PluginRegistry = { plugins: [], broken: [] }
  let loading = false
  let loadError: ThemeIssue | undefined
  let loadSeq = 0

  let runtime: ThemeRuntimeState = {
    activeThemeId: '',
    variant: 'light',
    source: 'builtin',
    jsStatus: 'off',
  }
  let sandboxPhase: ThemeSandboxStatus = 'idle'
  let attemptedKey: string | null = null
  let lastJsError: ThemeRuntimeError | null = null
  let lastContext: ThemeSandboxContext | null = null
  let timeHandle: unknown = null

  const notify = (): void => {
    for (const cb of [...listeners]) {
      try {
        cb()
      } catch {
        // 订阅者自己的异常不能反向打断主题应用
      }
    }
  }

  const setRuntime = (next: ThemeRuntimeState): void => {
    if (sameRuntime(runtime, next)) return
    runtime = next
    notify()
  }

  const writeJsStyle = (text: string): void => {
    writeStyle(JS_STYLE_ID, text)
  }

  const stopTimer = (): void => {
    if (timeHandle !== null) {
      if (deps.clearInterval) deps.clearInterval(timeHandle)
      else if (typeof clearInterval === 'function') clearInterval(timeHandle as number)
      timeHandle = null
    }
  }

  const startTimer = (): void => {
    if (timeHandle !== null) return
    const fn = (): void => {
      if (!lastContext) return
      const ctx: ThemeSandboxContext = { ...lastContext, now: now() }
      lastContext = ctx
      sandbox.event('time', ctx)
    }
    if (deps.scheduleInterval) timeHandle = deps.scheduleInterval(fn, TICK_MS)
    else if (typeof setInterval === 'function') timeHandle = setInterval(fn, TICK_MS) as unknown
  }

  const sandbox: ThemeSandboxController = createThemeSandbox({
    createWorker: deps.createWorker ?? browserWorker,
    setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown,
    clearTimeout: (handle) => clearTimeout(handle as number),
    ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
    onPatch: (patch: ThemeSandboxPatch) => {
      writeJsStyle(jsPatchStyleText(patch))
    },
    onStatus: (status) => {
      sandboxPhase = status
      if (status === 'starting') {
        setRuntime({ ...runtime, jsStatus: 'starting' })
      } else if (status === 'ready') {
        lastJsError = null
        const { jsError: _drop, ...rest } = runtime
        setRuntime({ ...rest, jsStatus: 'ready' })
      } else if (status === 'error') {
        setRuntime({ ...runtime, jsStatus: 'error' })
      }
    },
    onError: (err: ThemeSandboxError) => {
      stopTimer()
      lastJsError = { code: err.code, ...(err.detail !== undefined ? { detail: err.detail } : {}) }
      sandboxPhase = 'error'
      writeJsStyle('')
      setRuntime({ ...runtime, jsStatus: 'error', jsError: lastJsError })
    },
  })

  /** 让下一次 apply 重新尝试启动当前主题的 JS（改信任/重载/重新应用时显式重试；错误后 resize 不自动重试） */
  const resetJsAttempt = (): void => {
    stopTimer()
    sandbox.stop()
    attemptedKey = null
    lastJsError = null
    sandboxPhase = 'idle'
    lastContext = null
  }

  const enabledPlugins = (): LoadedThemePlugin[] => {
    const disabled = deps.prefs().themePluginsDisabled
    return registry.plugins.filter((p) => disabled[p.manifest.id] !== true)
  }

  const enabledThemes = (): ThemeDefinition[] => enabledPlugins().map((p) => p.definition)

  function computeAppearance(): ThemeAppearance {
    const prefs = deps.prefs()
    const selection = effectiveThemeSelection(prefs)
    const resolved = resolveActiveTheme(selection, darkQuery.matches, enabledThemes())
    let fallback: ThemeFallbackReason | undefined = resolved.fallback
    if (fallback === 'missing') {
      const selected = resolved.variant === 'light' ? selection.lightTheme : selection.darkTheme
      if (prefs.themePluginsDisabled[selected] === true) fallback = 'disabled'
      else if (registry.broken.some((b) => b.id === selected)) fallback = 'invalid'
    }
    return {
      themeId: resolved.themeId,
      variant: resolved.variant,
      source: resolved.source,
      ...(fallback !== undefined ? { fallback } : {}),
      ...(resolved.definition !== undefined ? { definition: resolved.definition } : {}),
    }
  }

  const contextOf = (appearance: ThemeAppearance): ThemeSandboxContext => ({
    themeId: appearance.themeId,
    variant: appearance.variant,
    mode: deps.prefs().theme,
    systemDark: darkQuery.matches,
    resolved: appearance.variant,
    now: now(),
    locale: locale(),
  })

  function apply(appearance: ThemeAppearance): void {
    const prefs = deps.prefs()
    const def = appearance.source === 'plugin' ? appearance.definition : undefined

    // ① 静态主题 CSS（只有插件主题有；内置预设走 tokens.css 的 data-theme-preset）
    let cssError: ThemeRuntimeError | undefined
    let staticCss = ''
    if (def) {
      const issues = themeCssIssues(def.css)
      if (issues.length > 0) {
        cssError = { code: issues[0]!.code, ...(issues[0]!.detail !== undefined ? { detail: issues[0]!.detail } : {}) }
      } else {
        staticCss = def.css
      }
    }
    writeStyle(STATIC_STYLE_ID, staticCss)

    const base: ThemeRuntimeState = {
      activeThemeId: appearance.themeId,
      variant: appearance.variant,
      source: appearance.source,
      ...(appearance.fallback !== undefined ? { fallback: appearance.fallback } : {}),
      ...(cssError !== undefined ? { cssError } : {}),
      jsStatus: 'off',
    }

    const js = def?.js ?? ''
    const hasJs = def !== undefined && themeHasJs(def)
    const trusted = def !== undefined && hasJs && isThemeJsTrusted(def, prefs.themeJsTrust)
    if (!trusted) {
      if (attemptedKey !== null) {
        stopTimer()
        sandbox.stop()
        attemptedKey = null
        lastJsError = null
        lastContext = null
        sandboxPhase = 'idle'
      }
      writeJsStyle('')
      setRuntime({ ...base, jsStatus: hasJs ? 'untrusted' : 'off' })
      return
    }

    const fp = themeJsFingerprint(js)
    const key = `${def.id}\u0000${fp}`
    const ctx = contextOf(appearance)
    if (key !== attemptedKey) {
      stopTimer()
      sandbox.stop()
      attemptedKey = key
      lastJsError = null
      sandboxPhase = 'idle'
      lastContext = ctx
      setRuntime({ ...base, jsStatus: 'starting' })
      const ok = sandbox.start({ themeId: def.id, javaScript: js, context: ctx })
      if (ok) {
        startTimer()
      } else if (sandbox.status() !== 'error') {
        lastJsError = { code: 'js-worker' }
        setRuntime({ ...runtime, jsStatus: 'error', jsError: lastJsError })
      }
      return
    }

    // 同一主题/同一段 JS 仍跑着：只在上下文变化时发事件（resize 等高频重画不打扰 Worker）
    const prev = lastContext
    lastContext = ctx
    if (prev && (prev.mode !== ctx.mode || prev.systemDark !== ctx.systemDark || prev.variant !== ctx.variant)) {
      if (prev.systemDark !== ctx.systemDark) sandbox.event('system-change', ctx)
      sandbox.event('apply', ctx)
    }
    const status: ThemeRuntimeState['jsStatus'] =
      sandboxPhase === 'error' ? 'error' : sandboxPhase === 'ready' ? 'ready' : 'starting'
    setRuntime({
      ...base,
      jsStatus: status,
      ...(status === 'error' && lastJsError !== null ? { jsError: lastJsError } : {}),
    })
  }

  async function reload(): Promise<boolean> {
    const seq = ++loadSeq
    loading = true
    loadError = undefined
    notify()
    let entries
    try {
      entries = await deps.pluginHost.list()
    } catch (err) {
      if (seq !== loadSeq) return false
      loading = false
      loadError = { code: 'plugin-read', detail: errorText(err) }
      notify()
      return false
    }
    if (seq !== loadSeq) return false
    registry = resolveThemePluginEntries(entries)
    loading = false
    loadError = undefined
    deps.afterChange()
    notify()
    return true
  }

  const trigger = (): void => {
    deps.afterChange()
    notify()
  }

  const clearPrefsForPlugin = (ids: Iterable<string>): boolean => {
    const prefs = deps.prefs()
    let changed = false
    for (const id of ids) {
      if (id === '') continue
      if (prefs.themePluginsDisabled[id] === true) {
        delete prefs.themePluginsDisabled[id]
        changed = true
      }
      if (id in prefs.themeJsTrust) {
        delete prefs.themeJsTrust[id]
        changed = true
      }
      if (prefs.lightTheme === id) {
        prefs.lightTheme = DEFAULT_LIGHT_THEME_ID
        changed = true
      }
      if (prefs.darkTheme === id) {
        prefs.darkTheme = DEFAULT_DARK_THEME_ID
        changed = true
      }
    }
    return changed
  }

  const api: ThemePluginApi = {
    snapshot(): ThemePluginSnapshot {
      const prefs = deps.prefs()
      const themes = enabledThemes()
      const selectedIds = new Set([prefs.lightTheme, prefs.darkTheme])
      const plugins: ThemePluginItem[] = registry.plugins
        .slice()
        .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name) || a.manifest.id.localeCompare(b.manifest.id))
        .map((p) => {
          const id = p.manifest.id
          const enabled = prefs.themePluginsDisabled[id] !== true
          return {
            id,
            name: p.manifest.name,
            variant: p.manifest.variant,
            ...(p.manifest.version !== undefined ? { version: p.manifest.version } : {}),
            ...(p.manifest.description !== undefined ? { description: p.manifest.description } : {}),
            ...(p.manifest.author !== undefined ? { author: p.manifest.author } : {}),
            sourceKey: p.sourceKey,
            origin: p.origin,
            hasJs: p.hasJs,
            enabled,
            selected: enabled && selectedIds.has(id),
            jsTrusted: p.hasJs && isThemeJsTrusted(p.definition, prefs.themeJsTrust),
          }
        })
      const broken: BrokenThemePluginItem[] = registry.broken.map((b) => ({
        sourceKey: b.sourceKey,
        origin: b.origin,
        label: b.label,
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.id !== undefined ? { id: b.id } : {}),
        issues: b.issues,
      }))
      const selection = effectiveThemeSelection(prefs)
      return {
        hostKind: deps.pluginHost.kind,
        loading,
        ...(loadError !== undefined ? { loadError } : {}),
        mode: prefs.theme,
        lightTheme: selection.lightTheme,
        darkTheme: selection.darkTheme,
        libraryTheme: { ...prefs.libraryTheme },
        themeCustomized: { ...prefs.themeCustomized },
        lightOptions: themeOptionsOf('light', themes),
        darkOptions: themeOptionsOf('dark', themes),
        plugins,
        broken,
        active: runtime,
        jsTrust: { ...prefs.themeJsTrust },
        pluginsDisabled: { ...prefs.themePluginsDisabled },
      }
    },

    async importPluginFile(text: string): Promise<ThemeImportOutcome> {
      const parsed = parseThemePluginBundle(text)
      if (!parsed.ok) return { ok: false, issues: parsed.issues }
      const plugin = parsed.plugin
      const id = plugin.manifest.id
      if (isBuiltinThemeId(id)) return { ok: false, issues: [{ code: 'id-reserved' }] }
      if (registry.plugins.some((p) => p.manifest.id === id)) {
        return { ok: false, issues: [{ code: 'plugin-duplicate' }] }
      }
      if (registry.broken.some((b) => b.id === id || b.sourceKey === id)) {
        return { ok: false, issues: [{ code: 'plugin-duplicate' }] }
      }
      let installed
      try {
        installed = await deps.pluginHost.install(installInputOf(plugin))
      } catch (err) {
        return { ok: false, issues: [{ code: 'plugin-install-failed', detail: errorText(err) }] }
      }
      if (!installed.ok) {
        return {
          ok: false,
          issues: [
            {
              code: installed.reason === 'exists' ? 'plugin-duplicate' : 'plugin-install-failed',
              ...(installed.reason === 'exists' ? {} : { detail: installed.reason }),
            },
          ],
        }
      }
      await reload()
      trigger()
      return { ok: true, id, name: plugin.manifest.name }
    },

    async reload() {
      return reload()
    },

    async uninstall(idOrSourceKey: string): Promise<boolean> {
      const item = registry.plugins.find((p) => p.manifest.id === idOrSourceKey || p.sourceKey === idOrSourceKey)
      const bad = item ? undefined : registry.broken.find((b) => b.sourceKey === idOrSourceKey || b.id === idOrSourceKey)
      const sourceKey = item?.sourceKey ?? bad?.sourceKey
      if (sourceKey === undefined) return false
      let removed
      try {
        removed = await deps.pluginHost.remove(sourceKey)
      } catch {
        return false
      }
      if (!removed.ok) return false
      const ids = new Set<string>([sourceKey, idOrSourceKey])
      if (item) ids.add(item.manifest.id)
      if (bad?.id) ids.add(bad.id)
      const changed = clearPrefsForPlugin(ids)
      if (runtime.activeThemeId !== '' && ids.has(runtime.activeThemeId)) resetJsAttempt()
      registry = {
        plugins: registry.plugins.filter((p) => p.sourceKey !== sourceKey),
        broken: registry.broken.filter((b) => b.sourceKey !== sourceKey),
      }
      if (changed) deps.scheduleDeviceSave()
      await reload()
      trigger()
      return true
    },

    setEnabled(id: string, enabled: boolean): boolean {
      const item = registry.plugins.find((p) => p.manifest.id === id)
      if (!item) return false
      const prefs = deps.prefs()
      let changed = false
      if (enabled) {
        if (prefs.themePluginsDisabled[id] === true) {
          delete prefs.themePluginsDisabled[id]
          changed = true
        }
      } else if (prefs.themePluginsDisabled[id] !== true) {
        prefs.themePluginsDisabled[id] = true
        changed = true
        if (prefs.lightTheme === id) {
          prefs.lightTheme = DEFAULT_LIGHT_THEME_ID
          changed = true
        }
        if (prefs.darkTheme === id) {
          prefs.darkTheme = DEFAULT_DARK_THEME_ID
          changed = true
        }
        if (runtime.activeThemeId === id) resetJsAttempt()
      }
      if (changed) deps.scheduleDeviceSave()
      trigger()
      return true
    },

    setJsTrust(id: string, trusted: boolean): boolean {
      const item = registry.plugins.find((p) => p.manifest.id === id)
      if (!item) return false
      const prefs = deps.prefs()
      let changed = false
      if (trusted) {
        const fp = themeJsFingerprint(item.definition.js)
        if (fp !== '' && prefs.themeJsTrust[id] !== fp) {
          prefs.themeJsTrust[id] = fp
          changed = true
        }
      } else if (id in prefs.themeJsTrust) {
        delete prefs.themeJsTrust[id]
        changed = true
      }
      if (runtime.activeThemeId === id) resetJsAttempt()
      if (changed) deps.scheduleDeviceSave()
      trigger()
      return true
    },

    async reveal(): Promise<boolean> {
      if (!deps.pluginHost.reveal) return false
      try {
        const r = await deps.pluginHost.reveal()
        return r.ok
      } catch {
        return false
      }
    },

    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }

  const initial = reload()
  // 新建插件尚未选中任何槽时，初始加载完成只需回退检查/刷新设置面；不抢用户选择
  void initial.catch(() => {})

  return {
    api,
    appearance: computeAppearance,
    apply,
    reload,
    ready: () => initial,
    dispose() {
      stopTimer()
      sandbox.stop()
      attemptedKey = null
      lastContext = null
      writeJsStyle('')
      writeStyle(STATIC_STYLE_ID, '')
      listeners.clear()
    },
  }
}
