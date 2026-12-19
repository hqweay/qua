/**
 * **主题插件包 schema 与解析**（纯逻辑，零 DOM / 零 I/O）。
 *
 * 一个主题插件包 = `manifest.json` + `theme.css` + 可选 `theme.js`；
 * 也支持把三份文件打成一个可分发的 JSON 包（`.qua-theme.json`，kind = `qua-theme-plugin`）：
 *
 * ```json
 * {
 *   "kind": "qua-theme-plugin",
 *   "schema": 1,
 *   "manifest": { "schema": 1, "id": "my-theme", "name": "My Theme", "variant": "light" },
 *   "css": ":root { --ui-accent: …; }",
 *   "js": "optional sandboxed script"
 * }
 * ```
 *
 * 校验沿用 CSS/JS 安全策略（`css.ts` / `js.ts`）：危险 CSS 与能逃逸/联网的 JS 在装载前就拒绝；
 * 坏包只形成一条 `broken` 记录（带 issues 与来源键），不会拖垮其它插件或内置主题。
 * 宿主只负责把原始文件文本按 `ThemePluginRawEntry` 读出来/写进约定目录，不解读 manifest。
 */
import { isBuiltinThemeId } from './builtin.ts'
import { themeCssIssues } from './css.ts'
import { themeJsIssues } from './js.ts'
import {
  isThemeId,
  isThemeVariant,
  normalizeThemeName,
  type ThemeDefinition,
  type ThemeIssue,
  type ThemeVariant,
} from './definition.ts'

export const PLUGIN_MANIFEST_SCHEMA = 1 as const
export const PLUGIN_BUNDLE_KIND = 'qua-theme-plugin' as const
export const PLUGIN_MANIFEST_MAX = 16_000
export const PLUGIN_BUNDLE_MAX = 400_000
export const PLUGIN_NAME_MAX = 80
export const PLUGIN_VERSION_MAX = 40
export const PLUGIN_DESCRIPTION_MAX = 500
export const PLUGIN_AUTHOR_MAX = 80

export interface ThemePluginManifest {
  schema: typeof PLUGIN_MANIFEST_SCHEMA
  id: string
  name: string
  variant: ThemeVariant
  version?: string
  description?: string
  author?: string
}

/** 宿主列出的一条原始插件包；坏包/读取失败也带一条，供界面列出并可删除 */
export interface ThemePluginRawEntry {
  /** 宿主存储键：桌面是插件目录名，浏览器是包 id */
  sourceKey: string
  /** 来源：桌面约定目录（`folder`）或浏览器本机存储（`browser`） */
  origin: 'folder' | 'browser'
  /** 给坏包展示的来源标签（目录名/文件名） */
  label: string
  manifestText?: string
  cssText?: string
  jsText?: string
  /** 宿主读取失败原因（如 manifest 过大/IO 错）；valid 包不会有 */
  readError?: string
}

/** `host.install` 的入参：已通过 core 校验的规范文件文本 */
export interface ThemePluginInstallInput {
  id: string
  manifestText: string
  cssText: string
  jsText?: string
}

/** 宿主插件存储端口（桌面走主进程约定目录，浏览器走本机 StoragePort） */
export interface ThemePluginHost {
  readonly kind: 'desktop' | 'browser'
  list(): Promise<ThemePluginRawEntry[]>
  install(input: ThemePluginInstallInput): Promise<{ ok: true } | { ok: false; reason: string }>
  remove(sourceKey: string): Promise<{ ok: boolean; reason?: string }>
  reveal?(): Promise<{ ok: boolean; reason?: string }>
}

export interface ParsedThemePlugin {
  manifest: ThemePluginManifest
  definition: ThemeDefinition
  hasJs: boolean
}

export type ThemePluginParseResult =
  | { ok: true; plugin: ParsedThemePlugin }
  | { ok: false; issues: ThemeIssue[] }

export interface LoadedThemePlugin {
  sourceKey: string
  origin: 'folder' | 'browser'
  label: string
  manifest: ThemePluginManifest
  definition: ThemeDefinition
  hasJs: boolean
}

export interface BrokenThemePlugin {
  sourceKey: string
  origin: 'folder' | 'browser'
  label: string
  name?: string
  id?: string
  issues: ThemeIssue[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/** manifest 严格校验与规范化（id 保留给内置预设的 id 会由 id-reserved 拒绝） */
export function validateThemePluginManifest(raw: unknown): { ok: true; manifest: ThemePluginManifest } | { ok: false; issues: ThemeIssue[] } {
  if (!isRecord(raw)) return { ok: false, issues: [{ code: 'not-object' }] }
  const issues: ThemeIssue[] = []
  if (raw.schema !== PLUGIN_MANIFEST_SCHEMA) issues.push({ code: 'schema', detail: String(raw.schema) })
  if (!isThemeId(raw.id)) issues.push({ code: 'id' })
  else if (isBuiltinThemeId(raw.id)) issues.push({ code: 'id-reserved' })
  const name = typeof raw.name === 'string' ? normalizeThemeName(raw.name) : ''
  if (typeof raw.name !== 'string' || name === '') issues.push({ code: 'name' })
  else if (name.length > PLUGIN_NAME_MAX) issues.push({ code: 'name-too-long', detail: String(name.length) })
  if (!isThemeVariant(raw.variant)) issues.push({ code: 'variant' })

  let version: string | undefined
  if (raw.version !== undefined) {
    if (typeof raw.version !== 'string') issues.push({ code: 'version' })
    else {
      version = raw.version.trim()
      if (version === '' || version.length > PLUGIN_VERSION_MAX) issues.push({ code: 'version' })
    }
  }
  let description: string | undefined
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') issues.push({ code: 'description' })
    else {
      description = raw.description.trim()
      if (description.length > PLUGIN_DESCRIPTION_MAX) issues.push({ code: 'description-too-long' })
      if (description === '') description = undefined
    }
  }
  let author: string | undefined
  if (raw.author !== undefined) {
    if (typeof raw.author !== 'string') issues.push({ code: 'author' })
    else {
      author = raw.author.trim()
      if (author.length > PLUGIN_AUTHOR_MAX) issues.push({ code: 'author-too-long' })
      if (author === '') author = undefined
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    manifest: {
      schema: PLUGIN_MANIFEST_SCHEMA,
      id: raw.id as string,
      name,
      variant: raw.variant as ThemeVariant,
      ...(version !== undefined ? { version } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(author !== undefined ? { author } : {}),
    },
  }
}

function buildPlugin(manifest: ThemePluginManifest, css: unknown, js: unknown): ThemePluginParseResult {
  const issues: ThemeIssue[] = []
  let cssText = ''
  if (typeof css !== 'string') issues.push({ code: 'css-not-string' })
  else {
    cssText = css
    issues.push(...themeCssIssues(cssText))
  }
  let jsText: string | undefined
  if (js !== undefined && js !== null) {
    if (typeof js !== 'string') issues.push({ code: 'js-not-string' })
    else if (js.trim() !== '') {
      jsText = js
      issues.push(...themeJsIssues(jsText))
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  const definition: ThemeDefinition = {
    schema: 1,
    id: manifest.id,
    name: manifest.name,
    variant: manifest.variant,
    ...(manifest.description !== undefined ? { description: manifest.description } : {}),
    ...(manifest.author !== undefined ? { author: manifest.author } : {}),
    css: cssText,
    ...(jsText !== undefined ? { js: jsText } : {}),
  }
  return { ok: true, plugin: { manifest, definition, hasJs: jsText !== undefined } }
}

/** 解析单个文件包的原始文本（宿主 `list()` 的条目）；坏包返回 issues */
export function parseThemePluginEntry(entry: ThemePluginRawEntry): ThemePluginParseResult {
  if (entry.readError) return { ok: false, issues: [{ code: 'plugin-read', detail: entry.readError }] }
  if (typeof entry.manifestText !== 'string' || entry.manifestText.trim() === '') {
    return { ok: false, issues: [{ code: 'manifest-missing' }] }
  }
  if (entry.manifestText.length > PLUGIN_MANIFEST_MAX) {
    return { ok: false, issues: [{ code: 'manifest-too-large', detail: String(entry.manifestText.length) }] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(entry.manifestText)
  } catch {
    return { ok: false, issues: [{ code: 'manifest-json' }] }
  }
  const manifest = validateThemePluginManifest(raw)
  if (!manifest.ok) return { ok: false, issues: manifest.issues }
  const css = entry.cssText === undefined ? '' : entry.cssText
  return buildPlugin(manifest.manifest, css, entry.jsText)
}

/** 解析单文件分发包 `.qua-theme.json`（kind = `qua-theme-plugin`） */
export function parseThemePluginBundle(text: string): ThemePluginParseResult {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, issues: [{ code: 'plugin-parse' }] }
  if (text.length > PLUGIN_BUNDLE_MAX) {
    return { ok: false, issues: [{ code: 'plugin-parse', detail: 'too-large' }] }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, issues: [{ code: 'plugin-parse' }] }
  }
  if (!isRecord(value)) return { ok: false, issues: [{ code: 'not-object' }] }
  if (value.kind !== PLUGIN_BUNDLE_KIND) return { ok: false, issues: [{ code: 'bundle-kind' }] }
  if (value.schema !== PLUGIN_MANIFEST_SCHEMA) {
    return { ok: false, issues: [{ code: 'bundle-schema', detail: String(value.schema) }] }
  }
  if (value.manifest === undefined || value.manifest === null) {
    return { ok: false, issues: [{ code: 'manifest-missing' }] }
  }
  const manifest = validateThemePluginManifest(value.manifest)
  if (!manifest.ok) return { ok: false, issues: manifest.issues }
  const css = value.css === undefined ? '' : value.css
  const js = value.js
  return buildPlugin(manifest.manifest, css, js)
}

export function serializeThemePluginManifest(manifest: ThemePluginManifest): string {
  return JSON.stringify(manifest, null, 2)
}

export function installInputOf(plugin: ParsedThemePlugin): ThemePluginInstallInput {
  return {
    id: plugin.manifest.id,
    manifestText: serializeThemePluginManifest(plugin.manifest),
    cssText: plugin.definition.css,
    ...(plugin.definition.js !== undefined ? { jsText: plugin.definition.js } : {}),
  }
}

/** 测试/文档辅助：把 manifest/css/js 打成可分发的单文件包文本 */
export function serializeThemePluginBundle(input: {
  manifest: ThemePluginManifest
  css: string
  js?: string
}): string {
  return JSON.stringify(
    {
      kind: PLUGIN_BUNDLE_KIND,
      schema: PLUGIN_MANIFEST_SCHEMA,
      manifest: input.manifest,
      css: input.css,
      ...(input.js !== undefined && input.js !== '' ? { js: input.js } : {}),
    },
    null,
    2,
  )
}

/** 从坏包原始文本里尽量提取可展示的 id/名字（只用于坏包列表与清理；不当作有效定义） */
function candidateOf(entry: ThemePluginRawEntry): { id?: string; name?: string } {
  if (typeof entry.manifestText !== 'string') return {}
  try {
    const raw: unknown = JSON.parse(entry.manifestText)
    if (!isRecord(raw)) return {}
    const id = isThemeId(raw.id) ? raw.id : undefined
    const name = typeof raw.name === 'string' && normalizeThemeName(raw.name) !== '' ? normalizeThemeName(raw.name) : undefined
    return { ...(id !== undefined ? { id } : {}), ...(name !== undefined ? { name } : {}) }
  } catch {
    return {}
  }
}

/**
 * 批量解析宿主列表并处理重复 id：
 *   · 排序稳定（sourceKey → origin → label）；
 *   · 同 id 的第一个（按排序）生效，其余标 `plugin-duplicate` 进 broken；
 *   · 坏包不影响其它条目。
 */
export function resolveThemePluginEntries(entries: readonly ThemePluginRawEntry[]): {
  plugins: LoadedThemePlugin[]
  broken: BrokenThemePlugin[]
} {
  const sorted = [...entries].sort(
    (a, b) =>
      a.sourceKey.localeCompare(b.sourceKey) ||
      a.origin.localeCompare(b.origin) ||
      a.label.localeCompare(b.label),
  )
  const plugins: LoadedThemePlugin[] = []
  const broken: BrokenThemePlugin[] = []
  const used = new Set<string>()
  for (const entry of sorted) {
    const parsed = parseThemePluginEntry(entry)
    const candidate = candidateOf(entry)
    const sourceKey = entry.sourceKey || entry.label || 'unknown'
    const label = entry.label || entry.sourceKey || 'unknown'
    if (parsed.ok) {
      const id = parsed.plugin.manifest.id
      if (used.has(id)) {
        broken.push({
          sourceKey,
          origin: entry.origin,
          label,
          id,
          name: parsed.plugin.manifest.name,
          issues: [{ code: 'plugin-duplicate' }],
        })
        continue
      }
      used.add(id)
      plugins.push({
        sourceKey,
        origin: entry.origin,
        label,
        manifest: parsed.plugin.manifest,
        definition: parsed.plugin.definition,
        hasJs: parsed.plugin.hasJs,
      })
    } else {
      broken.push({
        sourceKey,
        origin: entry.origin,
        label,
        ...(candidate.id !== undefined ? { id: candidate.id } : {}),
        ...(candidate.name !== undefined ? { name: candidate.name } : {}),
        issues: parsed.issues,
      })
    }
  }
  return { plugins, broken }
}
