/**
 * **主题 JavaScript 沙箱**：宿主侧协议 ＋ Worker 源码生成（纯逻辑，零 DOM）。
 *
 * ## 权限边界（两层，缺一不可）
 *
 * 1. **Worker 隔离**：用户 JS 跑在专用 Worker 里，没有 DOM / window / Electron preload /
 *    Node / 文件 / 主进程桥，也没有 AI 密钥（密钥只住主进程钥匙串）；只拿得到
 *    `postMessage` 这一条受控通道。
 * 2. **词法影子 ＋ 无 eval 的 CSP**：Worker 源码把用户脚本包进一个函数，把 `self`、
 *    `globalThis`、`fetch`、`XMLHttpRequest`、`WebSocket`、`importScripts`、`navigator`、
 *    `indexedDB`、`localStorage`、`Function` 等全局名作为参数全传 `undefined`；括号配平
 *    校验（`themeJsIssues`）保证脚本不能闭合包装函数逃进外层作用域；CSP 没有
 *    `'unsafe-eval'`，`eval` / `new Function` / `AsyncFunction` 构造器都被浏览器拒绝。
 *    动态 `import` 关键字在宿主校验里直接拒绝（否则会在模块作用域接触全局）。
 *
 * ## 宿主只认受控消息
 *
 * 用户代码（以及它可能影响的任何消息）发到宿主的一切都按协议校验：
 *   · `tokens` 只收 `--ui-*` 语义 token、值不含 `;{}<>` 与联网/可执行片段；
 *   · `css` 过 `themeCssIssues`（禁 `</style`/`@import`/外链 url/可执行 CSS）；
 *   · 超时（未 ready）、协议违规、运行时异常 → 杀掉 Worker、清掉 JS 覆盖、把错误交给宿主
 *     就地显示；主题的静态 CSS 与默认界面不受影响。
 *
 * ## 清理
 *
 * 切换主题/停用/启动失败都 `terminate()` 旧 Worker 并递增代际号；旧 Worker 的迟到消息
 * 按代际丢弃。宿主 `ThemeSandboxController` 不碰 DOM/Worker 全局，测试用假 Worker 注入。
 */
import { invalidThemeTokens, themeCssIssues } from './css.ts'
import { themeJsIssues } from './js.ts'
import type { ThemeDefinition, ThemeVariant } from './definition.ts'

export const THEME_SANDBOX_TIMEOUT_MS = 1500
export const THEME_SANDBOX_ERROR_MAX = 500

export interface ThemeSandboxContext {
  themeId: string
  variant: ThemeVariant
  mode: 'system' | 'light' | 'dark'
  systemDark: boolean
  resolved: ThemeVariant
  now: number
  locale: string
}

export interface ThemeSandboxPatch {
  tokens: Record<string, string>
  css: string
}

export interface ThemeSandboxError {
  code:
    | 'js-timeout'
    | 'js-worker'
    | 'js-build'
    | 'js-runtime'
    | 'js-protocol'
    | 'js-invalid-token'
    | 'js-invalid-css'
    | 'js-error'
    | string
  detail?: string
}

export type ThemeSandboxStatus = 'idle' | 'starting' | 'ready' | 'error'

export interface ThemeWorkerLike {
  postMessage(message: unknown): void
  terminate(): void
  addEventListener(type: string, listener: (ev: unknown) => void): void
  removeEventListener?(type: string, listener: (ev: unknown) => void): void
}

export interface ThemeSandboxDeps {
  createWorker(source: string): ThemeWorkerLike
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  onPatch(patch: ThemeSandboxPatch): void
  onError(error: ThemeSandboxError): void
  onStatus?(status: ThemeSandboxStatus): void
  timeoutMs?: number
}

export interface ThemeSandboxController {
  start(input: { themeId: string; javaScript: string; context: ThemeSandboxContext }): boolean
  event(name: 'apply' | 'system-change' | 'time', context: ThemeSandboxContext): void
  stop(): void
  status(): ThemeSandboxStatus
  patch(): ThemeSandboxPatch
}

/**
 * 用户脚本函数里要影子掉的全局名（全部传 `undefined`）。
 * 这些是 Worker 里可能存在、能接触全局/网络/存储/模块加载/构造函数的名字。
 */
export const SHADOWED_WORKER_GLOBALS: readonly string[] = [
  'self',
  'globalThis',
  'window',
  'document',
  'parent',
  'top',
  'opener',
  'frames',
  'navigator',
  'location',
  'fetch',
  'XMLHttpRequest',
  'XMLHttpRequestUpload',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
  'MessageChannel',
  'WebTransport',
  'RTCPeerConnection',
  'RTCDataChannel',
  'Function',
  'postMessage',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'close',
  'require',
  'process',
  'module',
  'exports',
  'electron',
  'localStorage',
  'sessionStorage',
  'Deno',
  'Bun',
  'Buffer',
  'global',
  '__dirname',
  '__filename',
  'Image',
  'ImageBitmap',
  'OffscreenCanvas',
  'WebAssembly',
  'SharedArrayBuffer',
  'Atomics',
  'FileReader',
  'FileReaderSync',
  'createImageBitmap',
]

const shadowParams = (): string => SHADOWED_WORKER_GLOBALS.join(', ')

/**
 * 生成 Worker 脚本。
 *
 * ⚠️ 用户代码被拼进 `function __user(theme, ...shadowed) { ... }` 的函数体；在拼接之前
 *    必须已经通过 `themeJsIssues`（括号自包含、无 import）——否则多余的 `}` 能逃出
 *    包装函数、让后续代码落进外层作用域。这里再校验一次，违反直接抛（调用方不得绕过）。
 */
export function buildThemeWorkerSource(javaScript: string): string {
  const issues = themeJsIssues(javaScript)
  if (issues.length > 0) {
    throw new Error(`theme sandbox: invalid user script (${issues[0]!.code})`)
  }
  return `(function () {
  'use strict';
  var __listeners = Object.create(null);
  var __ctx = {};
  function __err(e) {
    try { return e && e.message !== undefined ? String(e.message) : String(e); } catch (_) { return 'error'; }
  }
  function __post(m) {
    try { self.postMessage(m); } catch (e) {}
  }
  function __ctxCopy() {
    return {
      themeId: __ctx.themeId || '',
      variant: __ctx.variant || 'light',
      mode: __ctx.mode || 'system',
      systemDark: __ctx.systemDark === true,
      resolved: __ctx.resolved || 'light',
      now: typeof __ctx.now === 'number' ? __ctx.now : Date.now(),
      locale: __ctx.locale || ''
    };
  }
  function __emit(name, ctx) {
    if (ctx) __ctx = ctx;
    var list = __listeners[name];
    if (!list || list.length === 0) return;
    var c = __ctxCopy();
    var snapshot = list.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try { snapshot[i](c); } catch (e) { __post({ type: 'error', message: __err(e) }); }
    }
  }
  var __api = Object.freeze({
    getContext: function () { return __ctxCopy(); },
    setToken: function (name, value) {
      var t = {};
      t[String(name)] = String(value);
      __post({ type: 'tokens', tokens: t });
    },
    setTokens: function (tokens) { __post({ type: 'tokens', tokens: tokens }); },
    setCss: function (css) { __post({ type: 'css', css: String(css) }); },
    on: function (name, fn) {
      if (typeof fn !== 'function') return function () {};
      var k = String(name);
      var list = __listeners[k] || (__listeners[k] = []);
      list.push(fn);
      return function () {
        var i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      };
    }
  });
  var snippet = __api;
  function __user(theme, ${shadowParams()}) {
    'use strict';
${javaScript}
  }
  addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'init') {
      __ctx = msg.context || {};
      var result;
      try {
        result = __user(__api);
      } catch (e) {
        __post({ type: 'error', message: __err(e) });
        return;
      }
      try {
        if (result && typeof result === 'object') {
          if (result.tokens !== undefined) __api.setTokens(result.tokens);
          if (typeof result.css === 'string') __api.setCss(result.css);
        }
      } catch (e) {
        __post({ type: 'error', message: __err(e) });
        return;
      }
      __post({ type: 'ready' });
      __emit('apply', __ctx);
    } else if (msg.type === 'event') {
      if (msg.context && typeof msg.context === 'object') __ctx = msg.context;
      __emit(String(msg.name || ''), __ctx);
    }
  });
  addEventListener('unhandledrejection', function (ev) {
    __post({ type: 'error', message: __err(ev && ev.reason) });
  });
})();
`
}

/** 解析并校验宿主收到的原始消息；非法返回 `{ ok:false }` */
type ParsedMessage =
  | { ok: true; kind: 'ready' }
  | { ok: true; kind: 'tokens'; tokens: Record<string, string> }
  | { ok: true; kind: 'css'; css: string }
  | { ok: true; kind: 'error'; message: string }
  | { ok: false; code: string; detail?: string }

export function parseSandboxMessage(raw: unknown): ParsedMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, code: 'js-protocol', detail: 'shape' }
  const m = raw as Record<string, unknown>
  switch (m.type) {
    case 'ready':
      return { ok: true, kind: 'ready' }
    case 'tokens': {
      const bad = invalidThemeTokens(m.tokens)
      if (bad) return { ok: false, code: 'js-invalid-token', detail: bad }
      return { ok: true, kind: 'tokens', tokens: { ...(m.tokens as Record<string, string>) } }
    }
    case 'css': {
      if (typeof m.css !== 'string') return { ok: false, code: 'js-invalid-css', detail: 'type' }
      const issues = themeCssIssues(m.css)
      if (issues.length > 0) return { ok: false, code: 'js-invalid-css', detail: issues[0]!.code }
      return { ok: true, kind: 'css', css: m.css }
    }
    case 'error': {
      const text = typeof m.message === 'string' ? m.message : 'error'
      return { ok: true, kind: 'error', message: text.slice(0, THEME_SANDBOX_ERROR_MAX) }
    }
    default:
      return { ok: false, code: 'js-protocol', detail: String(m.type ?? 'unknown') }
  }
}

const emptyPatch = (): ThemeSandboxPatch => ({ tokens: {}, css: '' })

/** 宿主侧沙箱控制器（注入假 Worker/计时器即可单测） */
export function createThemeSandbox(deps: ThemeSandboxDeps): ThemeSandboxController {
  let worker: ThemeWorkerLike | null = null
  let onMessage: ((ev: unknown) => void) | null = null
  let onErrorEv: ((ev: unknown) => void) | null = null
  let timer: unknown = null
  let generation = 0
  let state: ThemeSandboxStatus = 'idle'
  let patchState: ThemeSandboxPatch = emptyPatch()
  let hasPatch = false
  const timeoutMs = deps.timeoutMs ?? THEME_SANDBOX_TIMEOUT_MS

  const setStatus = (next: ThemeSandboxStatus): void => {
    if (state === next) return
    state = next
    deps.onStatus?.(next)
  }

  const emitPatch = (): void => {
    hasPatch = patchState.tokens && Object.keys(patchState.tokens).length > 0 || patchState.css !== ''
    deps.onPatch({ tokens: { ...patchState.tokens }, css: patchState.css })
  }

  const clearTimer = (): void => {
    if (timer !== null) {
      deps.clearTimeout(timer)
      timer = null
    }
  }

  const detach = (w: ThemeWorkerLike | null): void => {
    if (!w) return
    try {
      if (onMessage && w.removeEventListener) w.removeEventListener('message', onMessage)
      if (onErrorEv && w.removeEventListener) w.removeEventListener('error', onErrorEv)
    } catch {
      // 过期 Worker 的 remove 失败不影响清理（马上 terminate）
    }
    try {
      w.terminate()
    } catch {
      // 已死的 Worker terminate 必须是幂等的
    }
  }

  const resetPatch = (): void => {
    const had = hasPatch || Object.keys(patchState.tokens).length > 0 || patchState.css !== ''
    patchState = emptyPatch()
    hasPatch = false
    if (had) deps.onPatch(emptyPatch())
  }

  const cleanup = (): void => {
    generation += 1
    clearTimer()
    const w = worker
    worker = null
    onMessage = null
    onErrorEv = null
    detach(w)
  }

  const fail = (code: string, detail?: string): void => {
    cleanup()
    resetPatch()
    setStatus('error')
    deps.onError({ code, ...(detail !== undefined ? { detail } : {}) })
  }

  const handleMessage = (gen: number, ev: unknown): void => {
    if (gen !== generation || !worker) return
    const data = ev && typeof ev === 'object' && 'data' in ev ? (ev as { data?: unknown }).data : ev
    const parsed = parseSandboxMessage(data)
    if (!parsed.ok) {
      fail(parsed.code, parsed.detail)
      return
    }
    if (parsed.kind === 'ready') {
      if (state === 'starting') {
        clearTimer()
        setStatus('ready')
      }
      return
    }
    if (parsed.kind === 'tokens') {
      const merged = { ...patchState.tokens, ...parsed.tokens }
      if (Object.keys(merged).length > 128) {
        fail('js-invalid-token', 'too many tokens')
        return
      }
      patchState = { tokens: merged, css: patchState.css }
      emitPatch()
      return
    }
    if (parsed.kind === 'css') {
      patchState = { tokens: patchState.tokens, css: parsed.css }
      emitPatch()
      return
    }
    // error
    fail('js-runtime', parsed.message)
  }

  const handleWorkerError = (gen: number, ev: unknown): void => {
    if (gen !== generation) return
    const message =
      ev && typeof ev === 'object' && 'message' in ev && typeof (ev as { message?: unknown }).message === 'string'
        ? (ev as { message: string }).message
        : 'worker error'
    fail(state === 'ready' ? 'js-runtime' : 'js-error', message.slice(0, THEME_SANDBOX_ERROR_MAX))
  }

  return {
    start(input) {
      // 先彻底停掉旧的（切主题/重载 JS 都不共享任何状态）
      cleanup()
      resetPatch()
      const issues = themeJsIssues(input.javaScript)
      if (issues.length > 0) {
        setStatus('error')
        deps.onError({ code: issues[0]!.code })
        return false
      }
      let source: string
      try {
        source = buildThemeWorkerSource(input.javaScript)
      } catch {
        setStatus('error')
        deps.onError({ code: 'js-build' })
        return false
      }
      let w: ThemeWorkerLike
      try {
        w = deps.createWorker(source)
      } catch {
        setStatus('error')
        deps.onError({ code: 'js-worker' })
        return false
      }
      generation += 1
      const gen = generation
      worker = w
      onMessage = (ev) => handleMessage(gen, ev)
      onErrorEv = (ev) => handleWorkerError(gen, ev)
      w.addEventListener('message', onMessage)
      w.addEventListener('error', onErrorEv)
      setStatus('starting')
      timer = deps.setTimeout(() => {
        if (gen === generation && state === 'starting') fail('js-timeout')
      }, timeoutMs)
      try {
        w.postMessage({ type: 'init', context: input.context })
      } catch {
        fail('js-worker', 'post-init')
        return false
      }
      return true
    },

    event(name, context) {
      if (!worker) return
      try {
        worker.postMessage({ type: 'event', name, context })
      } catch {
        fail('js-worker', 'post-event')
      }
    },

    stop() {
      const wasActive = state !== 'idle'
      cleanup()
      resetPatch()
      if (wasActive) setStatus('idle')
    },

    status: () => state,
    patch: () => ({ tokens: { ...patchState.tokens }, css: patchState.css }),
  }
}

/** 当前主题是否声明了可运行 JS（空串/纯空白不算） */
export function themeHasJs(theme: Pick<ThemeDefinition, 'js'> | undefined): boolean {
  return typeof theme?.js === 'string' && theme.js.trim() !== ''
}

/** 宿主注入 JS CSS 时拼的声明文本（token 已在协议层校验；仅作浏览器 style.textContent 用） */
export function jsPatchStyleText(patch: ThemeSandboxPatch): string {
  const lines: string[] = []
  const entries = Object.entries(patch.tokens)
  if (entries.length > 0) {
    lines.push('body {')
    for (const [name, value] of entries) lines.push(`  ${name}: ${value};`)
    lines.push('}')
  }
  if (patch.css !== '') lines.push(patch.css)
  return lines.join('\n')
}

