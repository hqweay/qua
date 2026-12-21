/**
 * 主题插件体系契约测试：插件包 schema/校验、坏包隔离与重复 id、启停/卸载/重新加载、
 * 注册进主题切换目录、CSS/JS 安全策略、JS Worker 沙箱权限边界与清理、
 * 浏览器宿主存储、桌面约定目录宿主 IO、设备偏好与库状态分家。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isThemeId,
  isThemeJsTrusted,
  themeJsFingerprint,
  type ThemeDefinition,
} from '../src/core/theme/definition.ts'
import { BUILTIN_THEMES, DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from '../src/core/theme/builtin.ts'
import {
  installInputOf,
  parseThemePluginBundle,
  parseThemePluginEntry,
  resolveThemePluginEntries,
  serializeThemePluginBundle,
  serializeThemePluginManifest,
  validateThemePluginManifest,
  type ThemePluginHost,
  type ThemePluginInstallInput,
  type ThemePluginManifest,
  type ThemePluginRawEntry,
} from '../src/core/theme/plugin.ts'
import { buildThemeWorkerSource, createThemeSandbox, parseSandboxMessage, SHADOWED_WORKER_GLOBALS, jsPatchStyleText, type ThemeWorkerLike } from '../src/core/theme/sandbox.ts'
import { themeCssIssues, themeTokenValueOk, invalidThemeTokens } from '../src/core/theme/css.ts'
import { scanJsSource, themeJsIssues } from '../src/core/theme/js.ts'
import { effectiveThemeSelection, resolveActiveTheme, resolvedVariantOf } from '../src/core/theme/resolve.ts'
import { themeIssueText, themeOptionsOf } from '../src/core/infra/theme.ts'
import { createDeviceStore, createLocalStorageAdapter, DEFAULT_PREFS, LIBRARY_STATE_KEY, normalizePrefs, type LibrarySettingsPort } from '../src/core/infra/workspace.ts'
import { createBrowserThemePluginHost, createDesktopThemePluginHost, THEME_PLUGIN_STORAGE_KEY } from '../src/app/wiring/theme-plugin-host.ts'
import { setupThemes } from '../src/app/wiring/themes.ts'
import { createThemePluginStore } from '../electron/theme-plugins.ts'
import { installMemoryLocalStorage, resetMemoryLocalStorage } from './storage/test-local-storage.ts'

const manifest = (over: Partial<ThemePluginManifest> = {}): ThemePluginManifest => ({
  schema: 1,
  id: 'my-theme',
  name: 'My Theme',
  variant: 'light',
  ...over,
})

const bundle = (over: { manifest?: Partial<ThemePluginManifest>; css?: unknown; js?: unknown } = {}): string =>
  JSON.stringify({
    kind: 'qua-theme-plugin',
    schema: 1,
    manifest: manifest(over.manifest ?? {}),
    css: over.css === undefined ? ':root { --ui-accent: #336699; }' : over.css,
    ...(over.js !== undefined ? { js: over.js } : {}),
  })

/* ------------------------------------------------------------ manifest / bundle / files */

test('plugin manifest：校验字段、保留内置 id、版本与可选元数据', () => {
  const ok = validateThemePluginManifest(manifest({ version: '1.2.3', description: ' desc ', author: ' me ' }))
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.deepEqual(ok.manifest, {
      schema: 1,
      id: 'my-theme',
      name: 'My Theme',
      variant: 'light',
      version: '1.2.3',
      description: 'desc',
      author: 'me',
    })
  }
  const codes = (v: unknown) => {
    const r = validateThemePluginManifest(v)
    return r.ok ? [] : r.issues.map((i) => i.code)
  }
  assert.deepEqual(codes(null), ['not-object'])
  assert.ok(codes({ ...manifest(), schema: 2 }).includes('schema'))
  assert.ok(codes({ ...manifest(), id: 'Bad ID' }).includes('id'))
  assert.ok(codes({ ...manifest(), id: DEFAULT_LIGHT_THEME_ID }).includes('id-reserved'))
  assert.ok(codes({ ...manifest(), name: '  ' }).includes('name'))
  assert.ok(codes({ ...manifest(), name: 'x'.repeat(81) }).includes('name-too-long'))
  assert.ok(codes({ ...manifest(), variant: 'blue' }).includes('variant'))
  assert.ok(codes({ ...manifest(), version: '' }).includes('version'))
  assert.ok(codes({ ...manifest(), description: 7 }).includes('description'))
  assert.ok(codes({ ...manifest(), author: 'x'.repeat(81) }).includes('author-too-long'))
})

test('plugin bundle：解析/序列化往返；kind/schema/manifest 与 CSS/JS 安全校验', () => {
  const text = serializeThemePluginBundle({
    manifest: manifest({ version: '1.0.0', description: 'Ocean' }),
    css: ':root { --ui-accent: rgb(1, 2, 3); }',
    js: 'theme.setToken("--ui-a", "red")',
  })
  const parsed = parseThemePluginBundle(text)
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.plugin.manifest.id, 'my-theme')
    assert.equal(parsed.plugin.hasJs, true)
    assert.equal(parsed.plugin.definition.variant, 'light')
    assert.equal(parsed.plugin.definition.css, ':root { --ui-accent: rgb(1, 2, 3); }')
    const input = installInputOf(parsed.plugin)
    assert.equal(input.id, 'my-theme')
    assert.equal(JSON.parse(input.manifestText).name, 'My Theme')
    assert.equal(input.cssText, parsed.plugin.definition.css)
    assert.equal(input.jsText, 'theme.setToken("--ui-a", "red")')
    assert.equal(serializeThemePluginManifest(parsed.plugin.manifest), input.manifestText)
  }
  const codes = (t: string) => {
    const r = parseThemePluginBundle(t)
    return r.ok ? [] : r.issues.map((i) => i.code)
  }
  assert.deepEqual(codes('not json'), ['plugin-parse'])
  assert.deepEqual(codes('[]'), ['not-object'])
  assert.ok(codes(JSON.stringify({ kind: 'other', schema: 1, manifest: manifest(), css: '' })).includes('bundle-kind'))
  assert.ok(codes(JSON.stringify({ kind: 'qua-theme-plugin', schema: 2, manifest: manifest(), css: '' })).includes('bundle-schema'))
  assert.ok(codes(JSON.stringify({ kind: 'qua-theme-plugin', schema: 1, css: '' })).includes('manifest-missing'))
  assert.ok(codes(bundle({ manifest: { id: DEFAULT_DARK_THEME_ID } })).includes('id-reserved'))
  assert.ok(codes(bundle({ css: '</style>' })).includes('css-style-close'))
  assert.ok(codes(bundle({ css: '@import url(x);' })).includes('css-at-import'))
  assert.ok(codes(bundle({ js: 'import("x")' })).includes('js-import'))
  assert.ok(codes(bundle({ css: 42 })).includes('css-not-string'))
  assert.ok(codes(bundle({ js: 42 })).includes('js-not-string'))
  assert.equal(parseThemePluginBundle('x'.repeat(400_001)).ok, false)
  // 省略 css/js 视为空主题，不报错
  const minimal = parseThemePluginBundle(JSON.stringify({ kind: 'qua-theme-plugin', schema: 1, manifest: manifest() }))
  assert.equal(minimal.ok, true)
  if (minimal.ok) assert.equal(minimal.plugin.hasJs, false)
})

test('plugin 文件条目：缺 manifest/坏 JSON/过大/读失败；空白 JS 视作无 JS', () => {
  const entry = (over: Partial<ThemePluginRawEntry> = {}): ThemePluginRawEntry => ({
    sourceKey: 'my-theme',
    origin: 'folder',
    label: 'my-theme',
    manifestText: serializeThemePluginManifest(manifest()),
    cssText: ':root { --ui-accent: red; }',
    ...over,
  })
  const codes = (e: ThemePluginRawEntry) => {
    const r = parseThemePluginEntry(e)
    return r.ok ? [] : r.issues.map((i) => i.code)
  }
  assert.deepEqual(codes(entry({ manifestText: undefined })), ['manifest-missing'])
  assert.deepEqual(codes(entry({ manifestText: '{' })), ['manifest-json'])
  assert.ok(codes(entry({ manifestText: 'x'.repeat(16_001) })).includes('manifest-too-large'))
  assert.deepEqual(codes(entry({ readError: 'io' })), ['plugin-read'])
  assert.ok(codes(entry({ cssText: '.x { background: url(https://e/x.png); }' })).includes('css-external-url'))
  assert.ok(codes(entry({ jsText: 'while (true) {' })).includes('js-unbalanced'))
  const ok = parseThemePluginEntry(entry({ jsText: '   \n' }))
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.plugin.hasJs, false)
})

test('插件列表解析：重复 id 稳定地隔离成 broken；坏包不拖垮其它有效插件', () => {
  const a: ThemePluginRawEntry = {
    sourceKey: 'a-folder',
    origin: 'folder',
    label: 'a-folder',
    manifestText: serializeThemePluginManifest(manifest({ id: 'same-id', name: 'A' })),
    cssText: '',
  }
  const b: ThemePluginRawEntry = {
    sourceKey: 'b-folder',
    origin: 'folder',
    label: 'b-folder',
    manifestText: serializeThemePluginManifest(manifest({ id: 'same-id', name: 'B' })),
    cssText: '',
  }
  const bad: ThemePluginRawEntry = {
    sourceKey: 'c-bad',
    origin: 'folder',
    label: 'c-bad',
    manifestText: '{"schema":1,"id":"bad-id","name":"Broken","variant":"nope"}',
  }
  const good: ThemePluginRawEntry = {
    sourceKey: 'd-good',
    origin: 'browser',
    label: 'd-good',
    manifestText: serializeThemePluginManifest(manifest({ id: 'good-id', name: 'Good', variant: 'dark' })),
    cssText: ':root { --ui-accent: blue; }',
  }
  const res = resolveThemePluginEntries([bad, b, good, a])
  assert.deepEqual(res.plugins.map((p) => p.manifest.id), ['same-id', 'good-id'])
  assert.equal(res.plugins.find((p) => p.manifest.id === 'same-id')?.manifest.name, 'A', '重复 id 按 sourceKey 稳定保留第一个')
  assert.deepEqual(res.broken.map((p) => p.sourceKey), ['b-folder', 'c-bad'])
  const dup = res.broken.find((p) => p.sourceKey === 'b-folder')
  assert.deepEqual(dup?.issues.map((i) => i.code), ['plugin-duplicate'])
  const brokenBad = res.broken.find((p) => p.sourceKey === 'c-bad')
  assert.equal(brokenBad?.name, 'Broken')
  assert.equal(brokenBad?.id, 'bad-id')
  assert.ok(brokenBad?.issues.some((i) => i.code === 'variant'))
})

/* ------------------------------------------------------------ CSS / JS 校验与沙箱 */

test('CSS 校验：拒绝 </style>、@import、外链 url、可执行 CSS、裸转义与不配平；data: 与字符串转义放行', () => {
  assert.deepEqual(themeCssIssues(':root { --ui-accent: red; }'), [])
  assert.deepEqual(themeCssIssues('.x { background: url(data:image/png;base64,AAAA); }'), [])
  const codes = (css: string) => themeCssIssues(css).map((i) => i.code)
  assert.ok(codes('</style><script>').includes('css-style-close'))
  assert.ok(codes('@import url(x.css);').includes('css-at-import'))
  assert.ok(codes('.x { background: url(https://example.com/a.png); }').includes('css-external-url'))
  assert.ok(codes('.x { width: expression(alert(1)); }').includes('css-expression'))
  assert.ok(codes('.x { behavior: url(x); }').includes('css-behavior'))
  assert.ok(codes('.x { background: javascript:alert(1); }').includes('css-script-url'))
  assert.ok(codes('.x { background: \\75rl(https://example.com/a.png); }').includes('css-escape'))
  assert.deepEqual(codes('.x::after { content: "\\2713"; }'), [], '字符串里的内容转义仍允许')
  assert.ok(codes('.x { color: red;').includes('css-unbalanced'))
  assert.ok(codes('.x { content: "}"; }').length === 0, '字符串里的花括号不算结构')
  assert.ok(codes(`/* ${'a'.repeat(200_001)} */`).includes('css-too-long'))
})

test('token 校验：只收 --ui-* 且值不能闭合声明/引外链；JS 词法校验括号与 import', () => {
  assert.equal(invalidThemeTokens({ '--ui-accent': 'rgb(1, 2, 3)' }), null)
  assert.equal(invalidThemeTokens({ '--c-red': '#f00' }), 'token name --c-red')
  assert.ok(invalidThemeTokens({ '--ui-accent': 'red; } body{display:none' })?.includes('token value'))
  assert.ok(invalidThemeTokens({ '--ui-accent': 'url(https://x)' })?.includes('token value'))
  assert.equal(themeTokenValueOk('</style>'), false)

  assert.deepEqual(themeJsIssues('theme.setToken("--ui-a", "red")'), [])
  assert.deepEqual(themeJsIssues('const t = `a${1 + 2}b`; const r = /}/; // }\n/* { */'), [])
  assert.ok(themeJsIssues('const t = `abc').some((i) => i.code === 'js-unbalanced'))
  assert.ok(themeJsIssues('} ; fetch("https://evil"); (function(){').some((i) => i.code === 'js-unbalanced'))
  assert.ok(themeJsIssues('import("x")').some((i) => i.code === 'js-import'))
  assert.ok(themeJsIssues('const x = import.meta').some((i) => i.code === 'js-import'))
  assert.equal(scanJsSource("const x = obj.import; const s = 'import('").hasImport, false)
  assert.ok(themeJsIssues('let x = 1; x++ /}/;').some((i) => i.code === 'js-unbalanced'))
  assert.ok(themeJsIssues('obj.return /}/;').some((i) => i.code === 'js-unbalanced'))
  assert.ok(themeJsIssues('const of = 2; of /}/;').some((i) => i.code === 'js-unbalanced'))
})

test('sandbox 源码：影子表覆盖网络/全局/存储/构造函数；非法脚本直接拒绝生成', () => {
  for (const name of ['self', 'globalThis', 'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'indexedDB', 'navigator', 'location', 'Function', 'postMessage', 'require', 'process', 'electron', 'localStorage', 'document', 'window']) {
    assert.ok(SHADOWED_WORKER_GLOBALS.includes(name), `影子表缺 ${name}`)
  }
  assert.throws(() => buildThemeWorkerSource('} ; fetch("x")'))
  assert.throws(() => buildThemeWorkerSource('import("x")'))
  const source = buildThemeWorkerSource('theme.setToken("--ui-accent", "red")')
  assert.ok(source.includes('function __user(theme, self, globalThis'))
})

function runWorker(source: string) {
  const listeners: Record<string, ((ev: unknown) => void)[]> = {}
  const messages: unknown[] = []
  const self = {
    postMessage: (m: unknown) => messages.push(m),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      ;(listeners[type] ||= []).push(fn)
    },
    removeEventListener: () => {},
  }
  const context = vm.createContext(
    {
      self,
      addEventListener: (type: string, fn: (ev: unknown) => void) => self.addEventListener(type, fn),
      console,
      Date,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      queueMicrotask,
      structuredClone,
      TextEncoder,
      TextDecoder,
      URL,
    },
    { codeGeneration: { strings: false, wasm: false } },
  )
  vm.runInContext(source, context)
  const dispatch = (data: unknown): void => {
    for (const fn of listeners.message ?? []) fn({ data })
  }
  return { messages, dispatch }
}

test('sandbox 边界：用户脚本拿不到全局/网络/DOM/Node/构造函数；受控 API 正常 postMessage', () => {
  const userScript = `
    const probes = {
      self: typeof self, globalThis: typeof globalThis, window: typeof window, document: typeof document,
      fetch: typeof fetch, XMLHttpRequest: typeof XMLHttpRequest, WebSocket: typeof WebSocket,
      importScripts: typeof importScripts, indexedDB: typeof indexedDB, navigator: typeof navigator,
      location: typeof location, process: typeof process, require: typeof require, electron: typeof electron,
      localStorage: typeof localStorage, Function: typeof Function, postMessage: typeof postMessage,
      addEventListener: typeof addEventListener
    };
    const allUndefined = Object.keys(probes).every((k) => probes[k] === 'undefined');
    theme.setToken('--ui-probe', allUndefined ? 'ok' : JSON.stringify(probes));
    let ctor = 'allowed';
    try { (function(){}).constructor('return self')(); } catch (e) { ctor = 'blocked'; }
    theme.setToken('--ui-ctor', ctor);
    let viaPost = 'allowed';
    try { __post.constructor('return self')(); } catch (e) { viaPost = 'blocked'; }
    theme.setToken('--ui-postctor', viaPost);
    theme.setCss(':root { --ui-bg: red; }');
    theme.on('apply', (ctx) => theme.setToken('--ui-variant', ctx.variant));
    theme.on('time', (ctx) => theme.setToken('--ui-time', String(ctx.now)));
  `
  const w = runWorker(buildThemeWorkerSource(userScript))
  w.dispatch({
    type: 'init',
    context: { themeId: 'my-theme', variant: 'dark', mode: 'system', systemDark: true, resolved: 'dark', now: 123, locale: 'zh-CN' },
  })
  const tokens: Record<string, string> = {}
  let css = ''
  for (const raw of w.messages) {
    const p = parseSandboxMessage(raw)
    if (!p.ok) continue
    if (p.kind === 'tokens') Object.assign(tokens, p.tokens)
    if (p.kind === 'css') css = p.css
  }
  assert.equal(tokens['--ui-probe'], 'ok')
  assert.equal(tokens['--ui-ctor'], 'blocked')
  assert.equal(tokens['--ui-postctor'], 'blocked')
  assert.equal(tokens['--ui-variant'], 'dark')
  assert.equal(css, ':root { --ui-bg: red; }')
  assert.ok(w.messages.some((m) => (m as { type?: string }).type === 'ready'))
  w.dispatch({ type: 'event', name: 'time', context: { themeId: 'my-theme', variant: 'dark', mode: 'system', systemDark: true, resolved: 'dark', now: 456, locale: 'zh-CN' } })
  const last = w.messages
    .map((m) => parseSandboxMessage(m))
    .filter((p): p is Extract<ReturnType<typeof parseSandboxMessage>, { ok: true; kind: 'tokens' }> => p.ok && p.kind === 'tokens')
    .reduce<Record<string, string>>((acc, p) => ({ ...acc, ...p.tokens }), {})
  assert.equal(last['--ui-time'], '456')
})

test('sandbox 顶层 return { tokens, css }；非法消息解析拒绝', () => {
  const w = runWorker(buildThemeWorkerSource(`return { tokens: { '--ui-accent': 'red' }, css: 'body { --ui-ok: red; }' }`))
  w.dispatch({ type: 'init', context: { themeId: 't', variant: 'light', mode: 'light', systemDark: false, resolved: 'light', now: 1, locale: 'en' } })
  const patches = w.messages.map((m) => parseSandboxMessage(m)).filter((p) => p.ok && (p.kind === 'tokens' || p.kind === 'css'))
  assert.ok(patches.length >= 2)
  assert.equal(parseSandboxMessage({ type: 'tokens', tokens: { '--c-red': 'red' } }).ok, false)
  assert.equal(parseSandboxMessage({ type: 'css', css: '</style>' }).ok, false)
  assert.equal(parseSandboxMessage({ type: 'bogus' }).ok, false)
  assert.equal(jsPatchStyleText({ tokens: { '--ui-a': 'red' }, css: '.x{}' }).includes('--ui-a: red;'), true)
})

class FakeWorker implements ThemeWorkerLike {
  posted: unknown[] = []
  terminated = 0
  listeners = new Map<string, ((ev: unknown) => void)[]>()
  postMessage(message: unknown): void {
    this.posted.push(message)
  }
  terminate(): void {
    this.terminated++
  }
  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l !== listener))
  }
  emit(type: string, ev: unknown): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) l(ev)
  }
  send(data: unknown): void {
    this.emit('message', { data })
  }
}

const sandboxContext = { themeId: 't', variant: 'light' as const, mode: 'light' as const, systemDark: false, resolved: 'light' as const, now: 10, locale: 'en' }

test('sandbox 控制器：受控 token/css 合并；超时/异常/非法消息杀 Worker 并清空覆盖；切换忽略旧消息', () => {
  const workers: FakeWorker[] = []
  const timers = new Map<number, () => void>()
  let timerId = 0
  const patches: { tokens: Record<string, string>; css: string }[] = []
  const errors: string[] = []
  let status = ''
  const sb = createThemeSandbox({
    createWorker: () => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    },
    setTimeout: (fn) => {
      const id = ++timerId
      timers.set(id, fn)
      return id
    },
    clearTimeout: (h) => {
      timers.delete(h as number)
    },
    onPatch: (p) => patches.push(p),
    onError: (e) => errors.push(e.code),
    onStatus: (s) => {
      status = s
    },
    timeoutMs: 1000,
  })
  const ok = sb.start({ themeId: 't', javaScript: 'theme.setToken("--ui-a","red")', context: sandboxContext })
  assert.equal(ok, true)
  assert.equal(workers.length, 1)
  assert.deepEqual(workers[0]!.posted[0], { type: 'init', context: sandboxContext })
  workers[0]!.send({ type: 'ready' })
  assert.equal(sb.status(), 'ready')
  assert.equal(status, 'ready')
  workers[0]!.send({ type: 'tokens', tokens: { '--ui-a': 'red' } })
  workers[0]!.send({ type: 'tokens', tokens: { '--ui-b': 'blue' } })
  workers[0]!.send({ type: 'css', css: '.x { color: red; }' })
  assert.deepEqual(sb.patch(), { tokens: { '--ui-a': 'red', '--ui-b': 'blue' }, css: '.x { color: red; }' })
  assert.deepEqual(patches.at(-1), sb.patch())
  sb.event('time', { ...sandboxContext, now: 99 })
  assert.equal((workers[0]!.posted.at(-1) as { type: string; name: string }).name, 'time')

  workers[0]!.send({ type: 'tokens', tokens: { '--c-red': 'red' } })
  assert.equal(errors.at(-1), 'js-invalid-token')
  assert.equal(workers[0]!.terminated, 1)
  assert.equal(sb.status(), 'error')
  assert.deepEqual(sb.patch(), { tokens: {}, css: '' })
  assert.deepEqual(patches.at(-1), { tokens: {}, css: '' })

  sb.start({ themeId: 't', javaScript: 'theme.setToken("--ui-a","red")', context: sandboxContext })
  workers[1]!.send({ type: 'ready' })
  workers[0]!.send({ type: 'tokens', tokens: { '--ui-a': 'stale' } })
  assert.deepEqual(sb.patch(), { tokens: {}, css: '' })

  sb.start({ themeId: 't', javaScript: 'theme.setToken("--ui-a","red")', context: sandboxContext })
  const wTimeout = workers[2]!
  const t = [...timers.entries()].find(([, fn]) => typeof fn === 'function')!
  timers.delete(t[0])
  t[1]()
  assert.equal(errors.at(-1), 'js-timeout')
  assert.equal(wTimeout.terminated, 1)
  assert.equal(sb.status(), 'error')

  sb.start({ themeId: 't', javaScript: 'theme.setToken("--ui-a","red")', context: sandboxContext })
  const w3 = workers[3]!
  w3.send({ type: 'ready' })
  w3.send({ type: 'tokens', tokens: { '--ui-a': 'red' } })
  w3.send({ type: 'error', message: 'boom' })
  assert.equal(errors.at(-1), 'js-runtime')
  assert.equal(w3.terminated, 1)
  assert.deepEqual(sb.patch(), { tokens: {}, css: '' })

  const before = workers.length
  const okBad = sb.start({ themeId: 't', javaScript: 'import("x")', context: sandboxContext })
  assert.equal(okBad, false)
  assert.equal(workers.length, before)
  assert.equal(errors.at(-1), 'js-import')

  sb.start({ themeId: 't', javaScript: 'theme.setToken("--ui-a","red")', context: sandboxContext })
  const w4 = workers.at(-1)!
  w4.send({ type: 'ready' })
  w4.send({ type: 'tokens', tokens: { '--ui-a': 'red' } })
  sb.stop()
  assert.equal(w4.terminated, 1)
  assert.equal(sb.status(), 'idle')
  assert.deepEqual(sb.patch(), { tokens: {}, css: '' })
})

/* ------------------------------------------------------------ 内置预设与选择解析 */

test('theme：至少三套亮 + 三套暗内置预设；插件注册进度与主题选择解析', () => {
  const light = BUILTIN_THEMES.filter((t) => t.variant === 'light')
  const dark = BUILTIN_THEMES.filter((t) => t.variant === 'dark')
  assert.ok(light.length >= 3)
  assert.ok(dark.length >= 3)
  assert.equal(new Set(BUILTIN_THEMES.map((t) => t.id)).size, BUILTIN_THEMES.length)
  assert.ok(light.some((t) => t.id === DEFAULT_LIGHT_THEME_ID))
  assert.ok(dark.some((t) => t.id === DEFAULT_DARK_THEME_ID))

  const pluginLight: ThemeDefinition = { schema: 1, id: 'plugin-light', name: 'Plugin Light', variant: 'light', css: ':root { --ui-accent: red; }' }
  const pluginDark: ThemeDefinition = { schema: 1, id: 'plugin-dark', name: 'Plugin Dark', variant: 'dark', css: ':root { --ui-accent: blue; }' }
  assert.equal(resolvedVariantOf('system', false), 'light')
  assert.equal(resolvedVariantOf('system', true), 'dark')
  const a = resolveActiveTheme({ mode: 'system', lightTheme: 'paper-light', darkTheme: 'plugin-dark' }, false, [pluginLight, pluginDark])
  assert.equal(a.themeId, 'paper-light')
  assert.equal(a.source, 'builtin')
  assert.equal(a.fallback, undefined)
  const b = resolveActiveTheme({ mode: 'system', lightTheme: 'paper-light', darkTheme: 'plugin-dark' }, true, [pluginLight, pluginDark])
  assert.equal(b.themeId, 'plugin-dark')
  assert.equal(b.source, 'plugin')
  assert.equal(b.definition?.id, 'plugin-dark')
  assert.equal(resolveActiveTheme({ mode: 'light', lightTheme: 'plugin-light', darkTheme: 'ember-dark' }, true, [pluginLight]).themeId, 'plugin-light')
  assert.equal(resolveActiveTheme({ mode: 'dark', lightTheme: 'ocean-light', darkTheme: 'ember-dark' }, false, []).themeId, 'ember-dark')

  const missing = resolveActiveTheme({ mode: 'light', lightTheme: 'plugin-gone', darkTheme: 'qua-dark' }, false, [])
  assert.equal(missing.themeId, DEFAULT_LIGHT_THEME_ID)
  assert.equal(missing.fallback, 'missing')
  const mismatch = resolveActiveTheme({ mode: 'light', lightTheme: 'midnight-dark', darkTheme: 'qua-dark' }, false, [])
  assert.equal(mismatch.fallback, 'variant-mismatch')
  const pluginMismatch = resolveActiveTheme({ mode: 'dark', lightTheme: 'qua-light', darkTheme: 'plugin-light' }, false, [pluginLight])
  assert.equal(pluginMismatch.themeId, DEFAULT_DARK_THEME_ID)
  assert.equal(pluginMismatch.fallback, 'variant-mismatch')

  const opts = themeOptionsOf('light', [pluginLight, pluginDark])
  assert.equal(opts.some((o) => o.id === pluginLight.id && o.source === 'plugin'), true)
  assert.equal(opts.some((o) => o.id === pluginDark.id), false)
  assert.equal(isThemeJsTrusted({ id: 'plugin-light', js: 'a' }, { 'plugin-light': themeJsFingerprint('a') }), true)
  assert.equal(isThemeId('Bad ID'), false)
  // 新增问题码都应有文案（不落到「未知错误」）
  for (const code of ['plugin-duplicate', 'id-reserved', 'manifest-missing', 'plugin-install-failed', 'css-escape']) {
    assert.notEqual(themeIssueText({ code }), themeIssueText({ code: 'unknown' }))
  }
})

/* ------------------------------------------------------------ 宿主实现 */

test('浏览器宿主：本机 StoragePort 持久化安装/列表/卸载；重复 id 拒绝；不写库块', async () => {
  installMemoryLocalStorage()
  resetMemoryLocalStorage()
  const port = createLocalStorageAdapter(THEME_PLUGIN_STORAGE_KEY)
  const host = createBrowserThemePluginHost(port)
  assert.equal(host.kind, 'browser')
  assert.deepEqual(await host.list(), [])
  const input: ThemePluginInstallInput = {
    id: 'web-theme',
    manifestText: serializeThemePluginManifest(manifest({ id: 'web-theme', name: 'Web Theme' })),
    cssText: ':root { --ui-accent: red; }',
    jsText: 'theme.setToken("--ui-a", "red")',
  }
  assert.deepEqual(await host.install(input), { ok: true })
  assert.deepEqual(await host.install(input), { ok: false, reason: 'exists' })
  assert.equal(await host.install({ ...input, id: '../evil' }).then((r) => r.ok), false)
  assert.equal(await host.install({ ...input, id: 'bad-key', manifestText: 'x'.repeat(600_000) }).then((r) => r.ok), false)
  // 换一个适配器实例模拟刷新：数据仍在当前浏览器本机存储
  const host2 = createBrowserThemePluginHost(createLocalStorageAdapter(THEME_PLUGIN_STORAGE_KEY))
  const entries = await host2.list()
  assert.equal(entries.length, 1)
  assert.equal(entries[0]!.origin, 'browser')
  assert.equal(entries[0]!.manifestText, input.manifestText)
  assert.equal(entries[0]!.cssText, input.cssText)
  assert.equal(entries[0]!.jsText, input.jsText)
  assert.deepEqual(await host2.remove('web-theme'), { ok: true })
  assert.deepEqual(await host2.remove('web-theme'), { ok: false, reason: 'not-found' })
  assert.deepEqual(await host2.list(), [])
  assert.equal(createDesktopThemePluginHost({}).kind, 'desktop')
})

test('桌面存储：约定目录扫描/安装/删除；缺 manifest 与超大文件隔离；非法 key 拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qua-theme-plugins-'))
  try {
    const store = createThemePluginStore(dir)
    assert.deepEqual(await store.list(), [])
    const input: ThemePluginInstallInput = {
      id: 'desk-theme',
      manifestText: serializeThemePluginManifest(manifest({ id: 'desk-theme', name: 'Desk Theme' })),
      cssText: ':root { --ui-accent: blue; }',
      jsText: 'theme.setToken("--ui-a", "blue")',
    }
    assert.deepEqual(await store.install(input), { ok: true })
    assert.deepEqual(await store.install(input), { ok: false, reason: 'exists' })
    assert.equal((await store.install({ ...input, id: '../escape' })).ok, false)
    const entries = await store.list()
    assert.equal(entries.length, 1)
    assert.equal(entries[0]!.sourceKey, 'desk-theme')
    assert.equal(entries[0]!.manifestText, input.manifestText)
    assert.equal(entries[0]!.cssText, input.cssText)
    assert.equal(entries[0]!.jsText, input.jsText)

    // 用户手工丢进目录的坏包：缺 manifest、超大 css、多余文件忽略
    await mkdir(join(dir, 'hand-dropped'))
    await writeFile(join(dir, 'hand-dropped', 'theme.css'), 'body {}', 'utf8')
    await mkdir(join(dir, 'huge'))
    await writeFile(join(dir, 'huge', 'manifest.json'), serializeThemePluginManifest(manifest({ id: 'huge' })), 'utf8')
    await writeFile(join(dir, 'huge', 'theme.css'), 'x'.repeat(512 * 1024 + 1), 'utf8')
    const all = await store.list()
    const missing = all.find((e) => e.sourceKey === 'hand-dropped')
    assert.equal(missing?.manifestText, undefined)
    const huge = all.find((e) => e.sourceKey === 'huge')
    assert.equal(huge?.readError, 'css:too-large')

    assert.deepEqual(await store.remove('desk-theme'), { ok: true })
    assert.deepEqual(await store.remove('desk-theme'), { ok: false, reason: 'not-found' })
    assert.equal((await store.remove('../escape')).ok, false)
    assert.equal((await store.list()).some((e) => e.sourceKey === 'desk-theme'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

/* ------------------------------------------------------------ 控制器（真接线，无 DOM） */

interface MemHostState {
  entries: ThemePluginRawEntry[]
  installs: ThemePluginInstallInput[]
  removes: string[]
  failList: boolean
  failInstall: boolean
  failRemove: boolean
}

class MemHost implements ThemePluginHost {
  readonly kind: 'desktop' | 'browser'
  state: MemHostState = { entries: [], installs: [], removes: [], failList: false, failInstall: false, failRemove: false }
  constructor(kind: 'desktop' | 'browser' = 'desktop') {
    this.kind = kind
  }
  async list(): Promise<ThemePluginRawEntry[]> {
    if (this.state.failList) throw new Error('list failed')
    return structuredClone(this.state.entries)
  }
  async install(input: ThemePluginInstallInput): Promise<{ ok: true } | { ok: false; reason: string }> {
    this.state.installs.push(input)
    if (this.state.failInstall) return { ok: false, reason: 'io' }
    if (this.state.entries.some((e) => e.sourceKey === input.id)) return { ok: false, reason: 'exists' }
    this.state.entries.push({
      sourceKey: input.id,
      origin: this.kind === 'desktop' ? 'folder' : 'browser',
      label: input.id,
      manifestText: input.manifestText,
      cssText: input.cssText,
      ...(input.jsText !== undefined ? { jsText: input.jsText } : {}),
    })
    return { ok: true }
  }
  async remove(sourceKey: string): Promise<{ ok: boolean; reason?: string }> {
    this.state.removes.push(sourceKey)
    if (this.state.failRemove) return { ok: false, reason: 'io' }
    const before = this.state.entries.length
    this.state.entries = this.state.entries.filter((e) => e.sourceKey !== sourceKey)
    return this.state.entries.length < before ? { ok: true } : { ok: false, reason: 'not-found' }
  }
  async reveal(): Promise<{ ok: boolean }> {
    return { ok: true }
  }
}

function pluginEntry(id: string, name: string, variant: 'light' | 'dark', css: string, js?: string, origin: 'folder' | 'browser' = 'folder'): ThemePluginRawEntry {
  return {
    sourceKey: id,
    origin,
    label: id,
    manifestText: serializeThemePluginManifest(manifest({ id, name, variant })),
    cssText: css,
    ...(js !== undefined ? { jsText: js } : {}),
  }
}

test('theme controller：自动载入并注册进切换器；导入/重复 id/坏包隔离/停止清理；启停、重新加载、卸载、回退', async () => {
  const host = new MemHost('desktop')
  host.state.entries = [
    pluginEntry('light-plugin', 'Light Plugin', 'light', ':root { --ui-accent: rgb(1, 2, 3); }'),
    pluginEntry('dark-plugin', 'Dark Plugin', 'dark', ':root { --ui-accent: rgb(4, 5, 6); }', 'theme.setToken("--ui-probe", "ok")'),
    {
      sourceKey: 'broken-folder',
      origin: 'folder',
      label: 'broken-folder',
      manifestText: '{"schema":1,"id":"maybe-bad","name":"Broken","variant":"nope"}',
    },
  ]
  const prefs = normalizePrefs({
    theme: 'light',
    lightTheme: DEFAULT_LIGHT_THEME_ID,
    darkTheme: DEFAULT_DARK_THEME_ID,
  })
  const workers: FakeWorker[] = []
  const deviceSaves: number[] = []
  let ctrl!: ReturnType<typeof setupThemes>
  ctrl = setupThemes({
    prefs: () => prefs,
    pluginHost: host,
    scheduleDeviceSave: () => deviceSaves.push(1),
    afterChange: () => ctrl.apply(ctrl.appearance()),
    locale: () => 'zh-CN',
    now: () => 1000,
    createWorker: () => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    },
    scheduleInterval: () => 1,
    clearInterval: () => {},
  })
  const api = ctrl.api
  assert.equal(await ctrl.ready(), true)
  ctrl.apply(ctrl.appearance())

  // 初始：两个插件注册进亮/暗切换器；坏包隔离进 broken，不挡内置与其它插件
  let snap = api.snapshot()
  assert.equal(snap.hostKind, 'desktop')
  assert.deepEqual(snap.plugins.map((p) => p.id).sort(), ['dark-plugin', 'light-plugin'])
  assert.deepEqual(snap.lightOptions.map((o) => o.id).filter((id) => id === 'light-plugin'), ['light-plugin'])
  assert.ok(snap.lightOptions.some((o) => o.id === DEFAULT_LIGHT_THEME_ID))
  assert.deepEqual(snap.darkOptions.map((o) => o.id).filter((id) => id === 'dark-plugin'), ['dark-plugin'])
  assert.ok(snap.broken.some((b) => b.sourceKey === 'broken-folder' && b.issues.some((i) => i.code === 'variant')))
  assert.equal(snap.active.activeThemeId, DEFAULT_LIGHT_THEME_ID)

  // 选中插件主题：真实解析到插件定义；JS 默认不信任、不起 Worker
  prefs.lightTheme = 'light-plugin'
  prefs.theme = 'light'
  ctrl.apply(ctrl.appearance())
  assert.equal(ctrl.appearance().themeId, 'light-plugin')
  assert.equal(ctrl.appearance().source, 'plugin')
  assert.equal(ctrl.appearance().definition?.css, ':root { --ui-accent: rgb(1, 2, 3); }')
  assert.equal(api.snapshot().plugins.find((p) => p.id === 'light-plugin')?.selected, true)
  assert.equal(api.snapshot().active.cssError, undefined)
  assert.equal(workers.length, 0)

  // 切到带 JS 的暗色插件：untrusted；显式信任后才起 Worker（沙箱输出只受控）
  prefs.theme = 'dark'
  prefs.darkTheme = 'dark-plugin'
  ctrl.apply(ctrl.appearance())
  assert.equal(ctrl.appearance().themeId, 'dark-plugin')
  assert.equal(api.snapshot().active.jsStatus, 'untrusted')
  assert.equal(workers.length, 0)
  assert.equal(api.setJsTrust('dark-plugin', true), true)
  assert.equal(api.snapshot().active.jsStatus, 'starting')
  assert.equal(workers.length, 1)
  workers[0]!.send({ type: 'ready' })
  assert.equal(api.snapshot().active.jsStatus, 'ready')
  assert.equal(prefs.themeJsTrust['dark-plugin'], themeJsFingerprint('theme.setToken("--ui-probe", "ok")'))
  assert.equal(api.setJsTrust('dark-plugin', false), true)
  assert.equal(workers[0]!.terminated, 1, '撤销信任必须终止旧 Worker 并清覆盖')
  assert.equal(api.snapshot().active.jsStatus, 'untrusted')
  assert.deepEqual(prefs.themeJsTrust, {})

  // 重新加载同一插件但 JS 内容变了：旧信任指纹自动失效
  prefs.themeJsTrust['dark-plugin'] = themeJsFingerprint('theme.setToken("--ui-probe", "ok")')
  host.state.entries = host.state.entries.map((e) =>
    e.sourceKey === 'dark-plugin' ? pluginEntry('dark-plugin', 'Dark Plugin', 'dark', ':root { --ui-accent: rgb(4, 5, 6); }', 'theme.setToken("--ui-probe", "v2")') : e,
  )
  assert.equal(await api.reload(), true)
  assert.equal(api.snapshot().plugins.find((p) => p.id === 'dark-plugin')?.jsTrusted, false)
  assert.equal(api.snapshot().active.jsStatus, 'untrusted')
  assert.equal(workers.length, 1, '旧 Worker 未被错误重启')

  // 停用：注册项从切换器移除，选中槽回退默认；启用后重新可选
  assert.equal(api.setEnabled('light-plugin', false), true)
  assert.equal(prefs.themePluginsDisabled['light-plugin'], true)
  assert.equal(prefs.lightTheme, DEFAULT_LIGHT_THEME_ID)
  snap = api.snapshot()
  assert.equal(snap.lightOptions.some((o) => o.id === 'light-plugin'), false)
  assert.equal(snap.plugins.find((p) => p.id === 'light-plugin')?.enabled, false)
  assert.equal(api.setEnabled('light-plugin', true), true)
  assert.equal(api.snapshot().lightOptions.some((o) => o.id === 'light-plugin'), true)
  assert.equal(prefs.lightTheme, DEFAULT_LIGHT_THEME_ID, '重新启用不会偷偷改回选中')
  prefs.theme = 'light'
  prefs.lightTheme = 'light-plugin'
  ctrl.apply(ctrl.appearance())
  assert.equal(ctrl.appearance().themeId, 'light-plugin')

  // 外部停用但仍选中：回退默认并带 disabled 原因
  prefs.themePluginsDisabled['light-plugin'] = true
  ctrl.apply(ctrl.appearance())
  assert.equal(ctrl.appearance().themeId, DEFAULT_LIGHT_THEME_ID)
  assert.equal(ctrl.appearance().fallback, 'disabled')
  delete prefs.themePluginsDisabled['light-plugin']
  ctrl.apply(ctrl.appearance())

  // 导入单文件插件：成功注册进切换器；重复 id 与坏包拒绝且不写宿主；未信任 JS
  const importText = serializeThemePluginBundle({
    manifest: manifest({ id: 'imported-light', name: 'Imported Light', variant: 'light' }),
    css: ':root { --ui-accent: rgb(9, 9, 9); }',
    js: 'theme.setToken("--ui-x", "y")',
  })
  const okImport = await api.importPluginFile(importText)
  assert.equal(okImport.ok, true)
  assert.equal(okImport.name, 'Imported Light')
  assert.ok(api.snapshot().lightOptions.some((o) => o.id === 'imported-light'))
  assert.equal(prefs.themeJsTrust['imported-light'], undefined, '导入不自动信任 JS')
  assert.equal(api.snapshot().plugins.find((p) => p.id === 'imported-light')?.jsTrusted, false)
  const dup = await api.importPluginFile(importText)
  assert.equal(dup.ok, false)
  assert.deepEqual(dup.issues?.map((i) => i.code), ['plugin-duplicate'])
  const beforeInstalls = host.state.installs.length
  const badImport = await api.importPluginFile('{oops')
  assert.equal(badImport.ok, false)
  assert.deepEqual(badImport.issues?.map((i) => i.code), ['plugin-parse'])
  const builtinCollision = await api.importPluginFile(
    serializeThemePluginBundle({ manifest: manifest({ id: DEFAULT_LIGHT_THEME_ID }), css: '' }),
  )
  assert.equal(builtinCollision.ok, false)
  assert.deepEqual(builtinCollision.issues?.map((i) => i.code), ['id-reserved'])
  assert.equal(host.state.installs.length, beforeInstalls, '失败导入不得写入宿主存储')

  // 卸载选中插件：宿主删除 + 槽位回退默认 + 清理信任/停用记录；坏包可卸载
  prefs.lightTheme = 'imported-light'
  ctrl.apply(ctrl.appearance())
  assert.equal(ctrl.appearance().themeId, 'imported-light')
  assert.equal(await api.uninstall('imported-light'), true)
  assert.ok(host.state.removes.includes('imported-light'))
  assert.equal(prefs.lightTheme, DEFAULT_LIGHT_THEME_ID)
  assert.equal(api.snapshot().plugins.some((p) => p.id === 'imported-light'), false)
  assert.equal(api.snapshot().active.activeThemeId, DEFAULT_LIGHT_THEME_ID)
  assert.equal(await api.uninstall('broken-folder'), true)
  assert.equal(api.snapshot().broken.some((b) => b.sourceKey === 'broken-folder'), false)

  // 外部目录把选中的插件删了：回退并带 missing；重新加载失败保留旧列表并报 loadError
  prefs.lightTheme = 'light-plugin'
  ctrl.apply(ctrl.appearance())
  host.state.entries = host.state.entries.filter((e) => e.sourceKey !== 'light-plugin')
  assert.equal(await api.reload(), true)
  assert.equal(ctrl.appearance().themeId, DEFAULT_LIGHT_THEME_ID)
  assert.equal(ctrl.appearance().fallback, 'missing')
  host.state.failList = true
  assert.equal(await api.reload(), false)
  assert.equal(api.snapshot().loadError?.code, 'plugin-read')
  host.state.failList = false

  // 卸载失败保持原状；恢复后卸载成功
  host.state.failRemove = true
  assert.equal(await api.uninstall('dark-plugin'), false)
  assert.equal(api.snapshot().plugins.some((p) => p.id === 'dark-plugin'), true)
  host.state.failRemove = false
  assert.equal(await api.uninstall('dark-plugin'), true)
  assert.equal(api.snapshot().plugins.some((p) => p.id === 'dark-plugin'), false)
  assert.ok(deviceSaves.length > 0)
  ctrl.dispose()
})

/* ------------------------------------------------------------ 设备偏好 vs 库内容 */

test('theme 偏好：缺省/坏值归一；主题槽、JS 信任与插件停用只走设备键，不写进库侧 settings', async () => {
  assert.equal(DEFAULT_PREFS.lightTheme, DEFAULT_LIGHT_THEME_ID)
  assert.equal(DEFAULT_PREFS.darkTheme, DEFAULT_DARK_THEME_ID)
  assert.deepEqual(DEFAULT_PREFS.themeJsTrust, {})
  assert.deepEqual(DEFAULT_PREFS.themePluginsDisabled, {})
  const p = normalizePrefs({
    theme: 'dark',
    lightTheme: 'paper-light',
    darkTheme: 'not an id!',
    themeJsTrust: { 'user-a': 'fp1', 'bad id': 'x', 'user-b': '', 'user-c': 3 as unknown as string },
    themePluginsDisabled: { 'plugin-a': true, 'bad id': true, 'plugin-b': false as unknown as true, 'plugin-c': 1 as unknown as true },
  })
  assert.equal(p.theme, 'dark')
  assert.equal(p.lightTheme, 'paper-light')
  assert.equal(p.darkTheme, DEFAULT_DARK_THEME_ID)
  assert.deepEqual(p.themeJsTrust, { 'user-a': 'fp1' })
  assert.deepEqual(p.themePluginsDisabled, { 'plugin-a': true })

  installMemoryLocalStorage()
  resetMemoryLocalStorage()
  const map = new Map<string, string>()
  const lib: LibrarySettingsPort = {
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => {
      map.set(k, v)
      return { ok: true }
    },
  }
  const dev = createDeviceStore(createLocalStorageAdapter('qua.device-theme-test'), lib)
  const saved = await dev.save({
    prefs: normalizePrefs({
      theme: 'light',
      lightTheme: 'plugin-light',
      darkTheme: 'ember-dark',
      themeJsTrust: { 'plugin-light': 'fp1' },
      themePluginsDisabled: { 'plugin-off': true },
    }),
    folded: {},
    bodyFolded: {},
  })
  assert.equal(saved.ok, true)
  const libRaw = JSON.parse(map.get(LIBRARY_STATE_KEY)!) as Record<string, unknown>
  assert.equal('theme' in libRaw, false, '档位是设备偏好，不进库')
  assert.equal('lightTheme' in libRaw, false, '激活主题选择是设备偏好')
  assert.equal('darkTheme' in libRaw, false)
  assert.equal('themeJsTrust' in libRaw, false, 'JS 本机许可不能随库同步到别的设备')
  assert.equal('themePluginsDisabled' in libRaw, false, '插件停用状态是设备偏好')
  const loaded = await dev.load()
  assert.equal(loaded.prefs.theme, 'light')
  assert.equal(loaded.prefs.lightTheme, 'plugin-light')
  assert.equal(loaded.prefs.darkTheme, 'ember-dark')
  assert.deepEqual(loaded.prefs.themeJsTrust, { 'plugin-light': 'fp1' })
  assert.deepEqual(loaded.prefs.themePluginsDisabled, { 'plugin-off': true })
})

test('库默认主题：设备覆盖 > 库默认 > 内置；本机未显式选择时才跟随库默认', () => {
  const base = normalizePrefs({ libraryTheme: { light: 'paper-light', dark: 'ember-dark' } })
  assert.deepEqual(effectiveThemeSelection(base), { mode: 'system', lightTheme: 'paper-light', darkTheme: 'ember-dark' })

  const override = normalizePrefs({
    ...base,
    themeCustomized: { light: true, dark: false },
    lightTheme: 'ocean-light',
  })
  assert.deepEqual(effectiveThemeSelection(override), { mode: 'system', lightTheme: 'ocean-light', darkTheme: 'ember-dark' })

  const legacyPreset = normalizePrefs({ lightTheme: 'ocean-light', darkTheme: 'ember-dark' })
  assert.deepEqual(legacyPreset.themeCustomized, { light: true, dark: true }, '旧设备字节里选过非默认主题 ⇒ 视为本机覆盖')
  assert.deepEqual(
    effectiveThemeSelection(normalizePrefs({ ...legacyPreset, libraryTheme: { light: 'paper-light' } })),
    { mode: 'system', lightTheme: 'ocean-light', darkTheme: 'ember-dark' },
    '本机已有选择优先于库默认',
  )

  const bad = normalizePrefs({ libraryTheme: { light: 'not a theme id', dark: 'ember-dark' } })
  assert.deepEqual(bad.libraryTheme, { dark: 'ember-dark' }, '库默认只收合法主题 id')
})
