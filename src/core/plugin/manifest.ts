/**
 * **插件包的形状**（纯函数，零 I/O）。
 *
 * 一个插件＝一个文件夹（思源同款布局）：
 *   · `plugin.json` —— 身份、要的权限、面板与设置项的声明；
 *   · `index.js`    —— 后台脚本，跑在隔离 Worker 里（`sandbox.ts`）；只带主题或面板时可以没有；
 *   · 主题的 CSS    —— 只有样式没有代码，不用授权，装上就能在主题页选用；
 *   · 面板的 HTML／JS／CSS —— 跑在各自的隔离页面里（桌面壳的 `qua-plugin:` 协议）。
 *
 * 声明与代码分开的理由：启用之前就要能回答「它能做什么」。权限、面板、设置项写在 JSON 里，
 * 不必先运行它的代码才知道。
 */
import { themeCssIssues } from '../theme/css.ts'
import { isThemeVariant, type ThemeDefinition, type ThemeVariant } from '../theme/definition.ts'
import { scanJsSource } from './js-scan.ts'

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/
export const PLUGIN_JS_MAX = 2_000_000
export const PLUGIN_API_VERSION = 1
export const PLUGIN_FILES_MAX = 400
export const PLUGIN_BYTES_MAX = 30 * 1024 * 1024
export const PLUGIN_DEV_MARK = '.dev'

/** `read` 读笔记；`write` 改笔记；`network` 访问 `hosts` 里写明的网址 */
export type PluginPermission = 'read' | 'write' | 'network'
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = ['read', 'write', 'network']

/** 一份文案：一种语言，或中英各一 */
export type PluginText = string | { zh?: string; en?: string }

export interface PluginPanel {
  id: string
  title: PluginText
  icon: string
  /** 包里的 HTML 文件 */
  file: string
}

/** 包里的一套主题 */
export interface PluginTheme {
  id: string
  name: PluginText
  variant: ThemeVariant
  /** 包里的 CSS 文件 */
  file: string
}

export type PluginSetting =
  | { key: string; type: 'toggle'; title: PluginText; hint?: PluginText; default: boolean }
  | { key: string; type: 'text'; title: PluginText; hint?: PluginText; default: string }
  | { key: string; type: 'number'; title: PluginText; hint?: PluginText; default: number }
  | { key: string; type: 'select'; title: PluginText; hint?: PluginText; default: string; options: readonly { value: string; label: PluginText }[] }

export interface PluginManifest {
  id: string
  name: PluginText
  version: string
  description?: PluginText
  author?: string
  icon: string
  permissions: readonly PluginPermission[]
  /** `network` 能访问的来源，例 `https://api.example.com` */
  hosts: readonly string[]
  panels: readonly PluginPanel[]
  settings: readonly PluginSetting[]
  themes: readonly PluginTheme[]
}

export type PluginIssue =
  | 'manifest-missing'
  | 'manifest-json'
  | 'id'
  | 'name'
  | 'version'
  | 'api'
  | 'permissions'
  | 'hosts'
  | 'panels'
  | 'settings'
  | 'themes'
  | 'theme-css'
  | 'js-missing'
  | 'js-too-long'
  | 'js-syntax'
  | 'js-import'
  | 'duplicate'
  | 'read'
  | 'file-name'
  | 'too-many-files'
  | 'too-large'
  | 'file-missing'

/** 宿主列出的一份原始包 */
export interface PluginRawEntry {
  /** 文件夹名 */
  key: string
  manifestText?: string
  jsText?: string
  /** 声明为主题的 CSS：文件 → 内容 */
  css?: Record<string, string>
  /** 作者正在改的（文件夹里有 `.dev`）：启用之后文件变了直接生效，不用再确认 */
  dev?: boolean
  /** 全部文件内容的指纹：任何一个文件变了它就变，启用许可按它记 */
  digest: string
  /** 包内全部文件名（不含被忽略的隐藏文件与 node_modules）；有它才能验声明文件真的在 */
  files?: readonly string[]
  /** 从市集装的：来源（文件夹里的 `.source.json`）；手工装或本地目录没有 */
  source?: PluginSource
  readError?: string
}

export interface LoadedPlugin {
  key: string
  manifest: PluginManifest
  /** 没有后台脚本（只带主题或面板） */
  js?: string
  themes: readonly ThemeDefinition[]
  dev: boolean
  digest: string
  /** 从市集装的：来源。升级只认同一个仓库，异源同名要先当「替换」确认 */
  source?: PluginSource
}

/** 安装出处。点文件 `.source.json` 与磁盘同处插件目录；点开头 ⇒ 不进整包指纹、不被面板协议提供 */
export const PLUGIN_SOURCE_FILE = '.source.json'

export interface PluginSource {
  kind: 'github'
  /** `owner/repo`，按 GitHub 返回的写法 */
  repo: string
  /** 仓库数字 id：改仓库名不变，判断「同一来源」只认它 */
  repoId: number
  tag: string
  /** Release 资产名（约定 `plugin.zip`） */
  asset: string
  /** 资产的 sha256（Release API `assets[].digest`，去掉 `sha256:` 前缀） */
  sha256: string
}

const SOURCE_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/

export function isPluginSource(v: unknown): v is PluginSource {
  if (!isRecord(v) || v.kind !== 'github') return false
  if (typeof v.repo !== 'string' || !SOURCE_REPO_RE.test(v.repo) || v.repo.endsWith('/.') || v.repo.endsWith('/..')) return false
  if (typeof v.repoId !== 'number' || !Number.isInteger(v.repoId) || v.repoId <= 0) return false
  if (typeof v.tag !== 'string' || v.tag.length === 0 || v.tag.length > 100 || /[\s\u0000-\u001f]/.test(v.tag)) return false
  if (typeof v.asset !== 'string' || v.asset.length === 0 || v.asset.length > 200 || /[\s/\\]/.test(v.asset)) return false
  return typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256)
}
export interface BrokenPlugin {
  key: string
  name: string
  issues: readonly PluginIssue[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isText = (v: unknown): v is PluginText =>
  (typeof v === 'string' && v.trim() !== '' && v.length <= 200) ||
  (isRecord(v) && [v.zh, v.en].some((x) => typeof x === 'string' && x.trim() !== '') && [v.zh, v.en].every((x) => x === undefined || (typeof x === 'string' && x.length <= 200)))
const ICON_IMG_RE = /\.(svg|png|webp|jpe?g|gif)$/i
/** 图标是包内图片时返回包内路径（相对包根）；lucide 名与普通文本（emoji 等）返回 null */
export function pluginIconFile(icon: unknown): string | null {
  return typeof icon === 'string' && ICON_IMG_RE.test(icon) && isPluginFile(icon) ? icon : null
}
/** 插件图标/面板图标的合法形态：`lucide:<name>`，或包内的一张图片 */
export function isPluginIcon(v: unknown): v is string {
  return typeof v === 'string' && (/^lucide:[a-z0-9-]{1,40}$/.test(v) || pluginIconFile(v) !== null)
}
const isLocalId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(v)
/** 包内相对路径：不出包、不碰隐藏文件 */
export const isPluginFile = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 200 && /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(v)

export function pluginText(v: PluginText, locale: 'zh' | 'en'): string {
  if (typeof v === 'string') return v
  return (locale === 'zh' ? (v.zh ?? v.en) : (v.en ?? v.zh)) ?? ''
}

/** 网址来源：只收 https（本机调试另收 http 回环），不带路径 */
function hostOf(v: unknown): string | null {
  if (typeof v !== 'string') return null
  try {
    const u = new URL(v)
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
    return u.pathname === '/' && u.search === '' && u.username === '' ? u.origin : null
  } catch {
    return null
  }
}

function settingOf(v: unknown): PluginSetting | null {
  if (!isRecord(v) || typeof v.key !== 'string' || !/^[A-Za-z][\w-]{0,39}$/.test(v.key) || !isText(v.title)) return null
  const base = { key: v.key, title: v.title, ...(isText(v.hint) ? { hint: v.hint } : {}) }
  if (v.type === 'toggle') return { ...base, type: 'toggle', default: v.default === true }
  if (v.type === 'text') return { ...base, type: 'text', default: typeof v.default === 'string' ? v.default : '' }
  if (v.type === 'number') return { ...base, type: 'number', default: typeof v.default === 'number' ? v.default : 0 }
  if (v.type !== 'select' || !Array.isArray(v.options) || v.options.length === 0) return null
  const options: { value: string; label: PluginText }[] = []
  for (const o of v.options as unknown[]) {
    if (!isRecord(o) || typeof o.value !== 'string' || !isText(o.label)) return null
    options.push({ value: o.value, label: o.label })
  }
  return { ...base, type: 'select', options, default: options.some((o) => o.value === v.default) ? String(v.default) : options[0]!.value }
}

/** 逐条收；一条不合格整格不过（少一个面板比「面板打不开」更难查） */
function listOf<T>(v: unknown, each: (x: unknown) => T | null, keyOf: (x: T) => string): T[] | null {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > 40) return null
  const out: T[] = []
  for (const x of v as unknown[]) {
    const y = each(x)
    if (y === null || out.some((z) => keyOf(z) === keyOf(y))) return null
    out.push(y)
  }
  return out
}

export function parsePluginManifest(text: string | undefined): { ok: true; manifest: PluginManifest } | { ok: false; issues: PluginIssue[]; name?: string } {
  if (text === undefined) return { ok: false, issues: ['manifest-missing'] }
  let raw: unknown
  try {
    // 有的编辑器会在文件开头存一个看不见的 BOM
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, issues: ['manifest-json'] }
  }
  if (!isRecord(raw)) return { ok: false, issues: ['manifest-json'] }
  const issues: PluginIssue[] = []
  if (typeof raw.id !== 'string' || !PLUGIN_ID_RE.test(raw.id)) issues.push('id')
  if (!isText(raw.name)) issues.push('name')
  if (typeof raw.version !== 'string' || !/^[\w.+-]{1,40}$/.test(raw.version)) issues.push('version')
  if (raw.api !== PLUGIN_API_VERSION) issues.push('api')
  const permissions = listOf(raw.permissions, (x) => (PLUGIN_PERMISSIONS as readonly unknown[]).includes(x) ? (x as PluginPermission) : null, (x) => x)
  if (!permissions) issues.push('permissions')
  const hosts = listOf(raw.hosts, hostOf, (x) => x)
  // 要联网却没说连哪儿，或说了网址却没要联网：启用前那句说明就会不真实
  if (!hosts || (permissions && permissions.includes('network') !== hosts.length > 0)) issues.push('hosts')
  const panels = listOf<PluginPanel>(
    raw.panels,
    (x) =>
      isRecord(x) && isLocalId(x.id) && isText(x.title) && isPluginFile(x.file) && x.file.endsWith('.html')
        ? { id: x.id, title: x.title, icon: isPluginIcon(x.icon) ? x.icon : 'lucide:puzzle', file: x.file }
        : null,
    (x) => x.id,
  )
  if (!panels) issues.push('panels')
  const settings = listOf(raw.settings, settingOf, (x) => x.key)
  if (!settings) issues.push('settings')
  const themes = listOf<PluginTheme>(
    raw.themes,
    (x) =>
      isRecord(x) && isLocalId(x.id) && isText(x.name) && isThemeVariant(x.variant) && isPluginFile(x.file) && x.file.endsWith('.css')
        ? { id: x.id, name: x.name, variant: x.variant, file: x.file }
        : null,
    (x) => x.id,
  )
  if (!themes) issues.push('themes')
  if (issues.length > 0) return { ok: false, issues, ...(isText(raw.name) ? { name: pluginText(raw.name, 'zh') } : {}) }
  return {
    ok: true,
    manifest: {
      id: raw.id as string,
      name: raw.name as PluginText,
      version: raw.version as string,
      ...(isText(raw.description) ? { description: raw.description } : {}),
      ...(typeof raw.author === 'string' && raw.author.trim() !== '' ? { author: raw.author.trim().slice(0, 80) } : {}),
      icon: isPluginIcon(raw.icon) ? raw.icon : 'lucide:puzzle',
      permissions: permissions!,
      hosts: hosts!,
      panels: panels!,
      settings: settings!,
      themes: themes!,
    },
  }
}

/**
 * 后台脚本的准入。
 *
 * 括号必须自包含：代码会被拼进一个把全局名都影子掉的函数里，多一个 `}` 就能逃出去。
 */
export function pluginJsIssues(js: string): PluginIssue[] {
  if (js.length > PLUGIN_JS_MAX) return ['js-too-long']
  const scan = scanJsSource(js)
  return [...(scan.balanced ? [] : (['js-syntax'] as const)), ...(scan.hasImport ? (['js-import'] as const) : [])]
}

/** 主题在全应用里的 id：单主题的插件两个 id 相同，就用那一个 */
const themeIdOf = (plugin: string, theme: string): string => (plugin === theme ? plugin : `${plugin}--${theme}`)

/** 清单声明为图片图标的文件（插件图标＋面板图标）：安装后必须真的在包里 */
export function pluginIconFiles(m: Pick<PluginManifest, 'icon' | 'panels'>): string[] {
  const out: string[] = []
  const add = (icon: string): void => {
    const file = pluginIconFile(icon)
    if (file !== null && !out.includes(file)) out.push(file)
  }
  add(m.icon)
  for (const p of m.panels) add(p.icon)
  return out
}

export function resolvePlugins(entries: readonly PluginRawEntry[], locale: 'zh' | 'en' = 'zh'): { plugins: LoadedPlugin[]; broken: BrokenPlugin[] } {
  const plugins: LoadedPlugin[] = []
  const broken: BrokenPlugin[] = []
  for (const e of [...entries].sort((a, b) => a.key.localeCompare(b.key))) {
    if (e.readError !== undefined) {
      broken.push({ key: e.key, name: e.key, issues: ['read'] })
      continue
    }
    const m = parsePluginManifest(e.manifestText)
    const issues = [...(m.ok ? [] : m.issues), ...(e.jsText === undefined ? [] : pluginJsIssues(e.jsText))]
    if (m.ok && e.jsText === undefined && m.manifest.themes.length + m.manifest.panels.length === 0) issues.push('js-missing')
    if (m.ok && e.files !== undefined) {
      const present = new Set(e.files)
      const declared = [...m.manifest.panels.map((x) => x.file), ...m.manifest.themes.map((x) => x.file), ...pluginIconFiles(m.manifest)]
      if (declared.some((f) => !present.has(f))) issues.push('file-missing')
    }
    const themes = m.ok
      ? m.manifest.themes.map((x): ThemeDefinition => ({ id: themeIdOf(m.manifest.id, x.id), name: pluginText(x.name, locale), variant: x.variant, css: e.css?.[x.file] ?? '', plugin: pluginText(m.manifest.name, locale) }))
      : []
    if (themes.some((x) => x.css.trim() === '' || themeCssIssues(x.css).length > 0)) issues.push('theme-css')
    if (m.ok && plugins.some((p) => p.manifest.id === m.manifest.id)) issues.push('duplicate')
    if (m.ok && issues.length === 0) plugins.push({ key: e.key, manifest: m.manifest, ...(e.jsText !== undefined ? { js: e.jsText } : {}), themes, dev: e.dev === true, digest: e.digest, ...(e.source !== undefined ? { source: e.source } : {}) })
    else broken.push({ key: e.key, name: m.ok ? pluginText(m.manifest.name, 'zh') : (m.name ?? e.key), issues })
  }
  return { plugins, broken }
}

export interface PluginCheckFile {
  /** 包内相对路径 */
  path: string
  size: number
  /** 只有 plugin.json / index.js / 主题 CSS 需要文本，其余可不带 */
  text?: string
}

export interface PluginCheckResult {
  ok: boolean
  issues: PluginIssue[]
  manifest?: PluginManifest
  missingFiles: string[]
}

/** 检查一个插件包（纯函数：调用方负责读文件；宿主、CLI、AI 共用这一份判据） */
export function checkPluginPackage(files: readonly PluginCheckFile[]): PluginCheckResult {
  const issues: PluginIssue[] = []
  const paths: string[] = []
  const texts = new Map<string, string>()
  let total = 0
  for (const f of files) {
    if (!isPluginFile(f.path)) issues.push('file-name')
    paths.push(f.path)
    total += f.size
    if (f.text !== undefined) texts.set(f.path, f.text)
  }
  if (files.length > PLUGIN_FILES_MAX) issues.push('too-many-files')
  if (total > PLUGIN_BYTES_MAX) issues.push('too-large')
  const manifestText = texts.get('plugin.json')
  const parsed = parsePluginManifest(manifestText)
  const jsText = texts.get('index.js')
  const css = parsed.ok ? Object.fromEntries(parsed.manifest.themes.map((x) => [x.file, texts.get(x.file) ?? ''])) : {}
  const entry: PluginRawEntry = {
    key: parsed.ok ? parsed.manifest.id : 'plugin',
    digest: '',
    ...(manifestText !== undefined ? { manifestText } : {}),
    ...(jsText !== undefined ? { jsText } : {}),
    css,
    files: paths,
  }
  const { plugins, broken } = resolvePlugins([entry])
  const missingFiles = parsed.ok
    ? [...new Set([...parsed.manifest.panels.map((x) => x.file), ...parsed.manifest.themes.map((x) => x.file), ...pluginIconFiles(parsed.manifest)].filter((f) => !paths.includes(f)))]
    : []
  const found = plugins.length === 1 ? [] : broken[0]?.issues ?? []
  const all: PluginIssue[] = []
  for (const issue of [...issues, ...found]) if (!all.includes(issue)) all.push(issue)
  return {
    ok: all.length === 0 && plugins.length === 1,
    issues: all,
    ...(plugins.length === 1 ? { manifest: plugins[0]!.manifest } : {}),
    missingFiles,
  }
}

/** 设置项的现值：存过的且类型对得上就用，否则用声明的缺省 */
export function settingValues(manifest: PluginManifest, stored: Record<string, unknown> | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const s of manifest.settings) {
    const v = stored?.[s.key]
    const ok = typeof v === typeof s.default && (s.type !== 'select' || s.options.some((o) => o.value === v))
    out[s.key] = ok ? (v as string | number | boolean) : s.default
  }
  return out
}
