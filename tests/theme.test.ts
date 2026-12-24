/**
 * 主题：样式的安全校验与减速、选用解析、自己调的主题（进库、收发、坏值归一）、
 * 插件带来的主题、旧主题文件夹的迁移。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPluginStore } from '../electron/plugins.ts'
import { setupThemes } from '../src/app/wiring/themes.ts'
import { zipEntries } from '../src/core/infra/zip.ts'
import { createDeviceStore, createLocalStorageAdapter, DEFAULT_PREFS, LIBRARY_STATE_KEY, normalizePrefs, type LibrarySettingsPort } from '../src/core/infra/workspace.ts'
import { resolvePlugins } from '../src/core/plugin/manifest.ts'
import { BUILTIN_THEMES, DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from '../src/core/theme/builtin.ts'
import { tameThemeCss, themeCssCosts, themeCssIssues, themeTokenValueOk } from '../src/core/theme/css.ts'
import { normalizeCustomThemes, themePackage, themesInFile } from '../src/core/theme/custom.ts'
import type { ThemeDefinition } from '../src/core/theme/definition.ts'
import { effectiveThemeSelection, resolveActiveTheme } from '../src/core/theme/resolve.ts'
import { installMemoryLocalStorage, resetMemoryLocalStorage } from './storage/test-local-storage.ts'

const CSS = ':root { --ui-accent: #336699; }'
const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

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

test('缩略图上的颜色值：不能闭合声明，也不能引外链', () => {
  for (const ok of ['#fff', 'oklch(0.7 0.1 20)', 'var(--ui-text)']) assert.ok(themeTokenValueOk(ok), ok)
  for (const bad of ['', 'red;}', 'url(https://a.com)', '</style>', 3]) assert.equal(themeTokenValueOk(bad), false, String(bad))
})

test('选用：内置和加进来的同一套规则；不在了或亮暗不符就退回默认并说原因', () => {
  for (const v of ['light', 'dark'] as const) assert.ok(BUILTIN_THEMES.filter((t) => t.variant === v).length >= 3)
  const light: ThemeDefinition = { id: 'mine', name: '我的', variant: 'light', css: CSS }
  const pick = (mode: 'system' | 'light' | 'dark', lightTheme: string, darkTheme: string, osDark = false) => {
    const { definition: _d, ...r } = resolveActiveTheme({ mode, lightTheme, darkTheme }, osDark, [light])
    return r
  }
  assert.deepEqual(pick('system', 'paper-light', 'ember-dark'), { themeId: 'paper-light', variant: 'light', source: 'builtin' })
  assert.deepEqual(pick('system', 'paper-light', 'ember-dark', true), { themeId: 'ember-dark', variant: 'dark', source: 'builtin' })
  assert.deepEqual(pick('light', 'mine', 'ember-dark', true), { themeId: 'mine', variant: 'light', source: 'added' })
  assert.deepEqual(pick('light', 'gone', 'ember-dark'), { themeId: DEFAULT_LIGHT_THEME_ID, variant: 'light', source: 'builtin', fallback: 'missing' })
  assert.deepEqual(pick('dark', 'qua-light', 'mine'), { themeId: DEFAULT_DARK_THEME_ID, variant: 'dark', source: 'builtin', fallback: 'variant-mismatch' })
})

test('自己调的主题：存、改、删、导出再导入；删掉正在用的退回默认', async () => {
  const prefs = normalizePrefs({})
  let saves = 0
  let changes = 0
  const { api, appearance } = setupThemes({ prefs: () => prefs, pluginThemes: () => [{ id: 'pack--a', name: '插件的', variant: 'dark', css: CSS, plugin: '某插件' }], save: () => saves++, afterChange: () => changes++ })
  const r = api.save({ name: '  雨 天 ', variant: 'light', css: CSS })
  assert.ok(r.ok)
  assert.equal(r.name, '雨 天')
  assert.deepEqual([saves, changes], [1, 1])
  prefs.lightTheme = r.id
  prefs.theme = 'light'
  prefs.themeCustomized = { light: true, dark: true }
  prefs.libraryTheme = { light: r.id }
  assert.equal(appearance().themeId, r.id)
  assert.deepEqual(api.save({ id: r.id, name: '雨天', variant: 'light', css: ':root{--ui-accent:red}' }), { ok: true, id: r.id, name: '雨天' })
  assert.equal(prefs.customThemes.length, 1, '改是改那一份，不多出一份')
  assert.deepEqual(api.save({ name: '', variant: 'light', css: '@import "x"' }), { ok: false, issues: [{ code: 'name' }, { code: 'css-at-import' }] })
  assert.deepEqual(api.save({ id: 'Not Valid!', name: '坏编号', variant: 'light', css: CSS }), { ok: false, issues: [{ code: 'id' }] })
  assert.equal(prefs.customThemes.length, 1, '非法编号不落盘')
  assert.deepEqual(api.snapshot().themes.map((t) => [t.name, t.plugin]), [['雨天', undefined], ['插件的', '某插件']])

  assert.equal(api.exportFile('pack--a'), null, '别人的插件不从这里转手')
  const zip = api.exportFile(r.id)!
  assert.deepEqual([...zipEntries(zip).keys()], ['plugin.json', 'theme.css'])
  assert.deepEqual(await api.importFile(zip), { names: ['雨天'], issues: [] })
  assert.equal(prefs.customThemes.length, 1, '同一套再导一次不留两份')
  api.remove(r.id)
  assert.deepEqual([prefs.customThemes, prefs.lightTheme, prefs.libraryTheme], [[], DEFAULT_LIGHT_THEME_ID, {}])
  assert.deepEqual((await api.importFile(zip)).names, ['雨天'])
  assert.equal(prefs.customThemes[0]!.css, ':root{--ui-accent:red}')
  assert.deepEqual(await api.importFile(enc('不是主题')), { names: [], issues: [{ code: 'file' }] })
})

test('分享文件：导出的 zip 就是一个能装的主题插件；旧的 .qua-theme.json 还读得进来', async () => {
  const zip = themePackage({ id: 'my-1', name: '雨天', variant: 'light', css: CSS })
  const files = zipEntries(zip)
  const text = (p: string): string => new TextDecoder().decode(files.get(p)!.data)
  const { plugins, broken } = resolvePlugins([{ key: 'my-1', digest: 'd', manifestText: text('plugin.json'), css: { 'theme.css': text('theme.css') } }])
  assert.deepEqual(broken, [])
  assert.deepEqual(plugins[0]!.themes, [{ id: 'my-1', name: '雨天', variant: 'light', css: CSS, plugin: '雨天' }])
  const old = JSON.stringify({ kind: 'qua-theme-plugin', schema: 1, manifest: { schema: 1, id: 'x', name: '旧的', variant: 'dark' }, css: CSS, js: 'theme.setToken()' })
  assert.deepEqual(await themesInFile(enc(old)), { ok: true, themes: [{ name: '旧的', variant: 'dark', css: CSS }] }, '脚本不要了，颜色留下')
  assert.deepEqual(await themesInFile(enc('{}')), { ok: false, issues: [{ code: 'file-no-theme' }] })
})

test('自己调的主题是库的事实，选哪套是本机的事实；坏值丢掉', async () => {
  assert.equal(DEFAULT_PREFS.lightTheme, DEFAULT_LIGHT_THEME_ID)
  assert.equal(normalizePrefs({ darkTheme: 'not an id!' }).darkTheme, DEFAULT_DARK_THEME_ID)
  const good = { id: 'my-1', name: '雨天', variant: 'light' as const, css: CSS }
  assert.deepEqual(normalizeCustomThemes([good, good, { ...good, id: 'my-2', css: '@import "x"' }, { ...good, id: 'my-3', name: ' ' }, null, 3]), [good])

  installMemoryLocalStorage()
  resetMemoryLocalStorage()
  const map = new Map<string, string>()
  const lib: LibrarySettingsPort = { get: async (k) => map.get(k) ?? null, set: async (k, v) => (map.set(k, v), { ok: true }) }
  const dev = createDeviceStore(createLocalStorageAdapter('qua.device-theme-test'), lib)
  assert.equal((await dev.save({ prefs: normalizePrefs({ theme: 'light', lightTheme: 'my-1', customThemes: [good] }), folded: {}, bodyFolded: {} })).ok, true)
  const saved = JSON.parse(map.get(LIBRARY_STATE_KEY)!) as Record<string, unknown>
  assert.deepEqual(saved.customThemes, [good])
  for (const k of ['theme', 'lightTheme', 'darkTheme']) assert.equal(k in saved, false, k)
  assert.deepEqual((await dev.load()).prefs.customThemes, [good])
})

test('插件带来的主题：一个包几套、id 不撞；样式不合格整包拦下；没有脚本也算合格', () => {
  const pack = (themes: unknown, css: Record<string, string>) =>
    resolvePlugins([{ key: 'rain', digest: 'd', manifestText: JSON.stringify({ api: 1, id: 'rain', name: '雨', version: '1', themes }), css }])
  const two = [{ id: 'rain', name: '雨天', variant: 'light', file: 'a.css' }, { id: 'night', name: '雨夜', variant: 'dark', file: 'b.css' }]
  assert.deepEqual(pack(two, { 'a.css': CSS, 'b.css': CSS }).plugins[0]!.themes.map((t) => t.id), ['rain', 'rain--night'])
  assert.deepEqual(pack(two, { 'a.css': CSS, 'b.css': '@import "x"' }).broken[0]!.issues, ['theme-css'])
  assert.deepEqual(pack([{ id: 'x', name: 'x', variant: 'blue', file: 'a.css' }], {}).broken[0]!.issues, ['themes'])
  assert.deepEqual(pack([], {}).broken[0]!.issues, ['js-missing'], '什么都不带还是要有脚本')
})

test('旧的主题文件夹：转成主题插件、id 不变、脚本不带过来、原文件夹改名留着', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-old-theme-'))
  try {
    const put = async (id: string, manifest: string): Promise<void> => {
      await mkdir(join(root, 'themes', id), { recursive: true })
      await writeFile(join(root, 'themes', id, 'manifest.json'), manifest)
      await writeFile(join(root, 'themes', id, 'theme.css'), CSS)
      await writeFile(join(root, 'themes', id, 'theme.js'), 'x')
    }
    await put('warm', JSON.stringify({ schema: 1, id: 'warm', name: '暖', variant: 'light', author: '某人' }))
    await put('bad', '{')
    const store = createPluginStore(root, () => Promise.reject(new Error('no net')))
    const { plugins, broken } = resolvePlugins(await store.list())
    assert.deepEqual(broken, [])
    assert.deepEqual(plugins.map((p) => [p.key, p.manifest.author, p.js, p.themes[0]!.id, p.themes[0]!.css]), [['warm', '某人', undefined, 'warm', CSS]])
    assert.deepEqual((await readdir(root)).sort(), ['plugins', 'themes-old'])
    assert.deepEqual(await readdir(join(root, 'themes-old')), ['bad', 'warm'])
    assert.equal((await store.list()).length, 1, '只转一次')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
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

test('拖慢整页的写法：动画改变量当场摘掉，循环动画与模糊只提示', () => {
  const css = `/* { */ @property --ui-accent{syntax:'<color>';inherits:true;initial-value:#b8651b}
@keyframes hue { from { --ui-accent: #b8651b; opacity: 1 } to { color: red; --ui-accent: #1b65b8 } }
body { --ui-accent: #b8651b; animation: hue 4s linear infinite }`
  const safe = tameThemeCss(css)
  assert.ok(!/@keyframes[^]*--ui-accent: #1b65b8/.test(safe), '动画里的变量必须摘掉')
  assert.ok(safe.includes('opacity: 1') && safe.includes('color: red'), '同一段动画的别的属性要留着')
  assert.ok(safe.includes('body { --ui-accent: #b8651b;'), '动画之外的变量一个不动')
  assert.deepEqual(themeCssIssues(safe), [])
  assert.deepEqual(themeCssCosts(css), ['var-animation', 'endless-animation'])
  assert.deepEqual(themeCssCosts('.dock { backdrop-filter: blur(12px) }'), ['blur'])
  const plain = ':root { --ui-accent: red }'
  assert.equal(tameThemeCss(plain), plain)
  assert.deepEqual(themeCssCosts(plain), [])
})
