/**
 * 代码片段（CSS / JS）的模型、校验、归一与导入导出（纯逻辑，零 DOM / 零 I/O）。
 *
 * 数据口径：片段是**设备态**的本机配置（与主题插件同一条边界），不是库块、不随 S3 同步。
 * 两类片段沿用主题插件的安全边界：
 *   · CSS 走 `themeCssIssues`（禁 `</style`、`@import`、外链 `url()`、可执行 CSS 等）；
 *   · JS 走 `themeJsIssues` + 隔离 Worker 沙箱（`sandbox.ts`），只允许受控 token/CSS 输出，
 *     且必须在本机显式信任（按片段 id + 内容指纹记录）。
 */
import { themeCssIssues } from '../theme/css.ts'
import { themeJsFingerprint } from '../theme/definition.ts'
import type { ThemeIssue } from '../theme/issues.ts'
import { themeJsIssues } from '../theme/js.ts'

export type SnippetType = 'css' | 'js'

export interface Snippet {
  id: string
  name: string
  type: SnippetType
  content: string
  enabled: boolean
}

export type SnippetIssueCode =
  | ThemeIssue['code']
  | 'snippet-type'
  | 'snippet-id'
  | 'snippet-name'
  | 'snippet-name-too-long'
  | 'snippet-content'
  | 'snippet-enabled'
  | 'snippet-duplicate'
  | 'snippet-count'
  | 'bundle-parse'
  | 'bundle-kind'
  | 'bundle-schema'
  | 'bundle-snippets'

export interface SnippetIssue {
  code: SnippetIssueCode
  detail?: string
}

export const SNIPPET_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/
export const SNIPPET_NAME_MAX = 120
export const SNIPPET_COUNT_MAX = 200
export const SNIPPET_CSS_MAX = 200_000
export const SNIPPET_JS_MAX = 100_000
export const SNIPPET_BUNDLE_KIND = 'qua-snippets' as const
export const SNIPPET_BUNDLE_SCHEMA = 1 as const
export const SNIPPET_BUNDLE_MAX = 2_000_000

export interface SnippetTypeEnabled {
  css: boolean
  js: boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export function isSnippetType(v: unknown): v is SnippetType {
  return v === 'css' || v === 'js'
}

export function isSnippetId(v: unknown): v is string {
  return typeof v === 'string' && SNIPPET_ID_RE.test(v)
}

export function normalizeSnippetName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

/** 片段显示名：名称为空时回退内容前 200 字符（与源码片段管理器的显示口径一致） */
export function snippetTitle(snippet: Pick<Snippet, 'name' | 'content'>): string {
  const name = normalizeSnippetName(snippet.name)
  return name !== '' ? name : snippet.content.trim().slice(0, 200)
}

/** 生成一个不与现有 id 冲突的片段 id（时间 + 随机后缀，满足 `SNIPPET_ID_RE`） */
export function newSnippetId(
  existing: Iterable<string>,
  now: number = Date.now(),
  rand: () => number = Math.random,
): string {
  const used = existing instanceof Set ? existing : new Set(existing)
  const stamp = Math.max(0, Math.trunc(now)).toString(36)
  for (let i = 0; i < 32; i++) {
    const n = Math.floor(Math.abs(rand()) * 0x7fffffff).toString(36).padStart(6, '0').slice(0, 6)
    const id = `snip-${stamp}-${n}`
    if (!used.has(id) && SNIPPET_ID_RE.test(id)) return id
  }
  let n = used.size + 1
  while (used.has(`snip-${stamp}-${n}`)) n++
  return `snip-${stamp}-${n}`
}

/** 片段内容与字段校验：CSS / JS 沿用主题安全校验（空数组 ＝ 可保存） */
export function snippetIssues(input: { type?: unknown; name?: unknown; content?: unknown }): SnippetIssue[] {
  const issues: SnippetIssue[] = []
  if (!isSnippetType(input.type)) {
    issues.push({ code: 'snippet-type', detail: String(input.type) })
  }
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') issues.push({ code: 'snippet-name' })
    else {
      const name = normalizeSnippetName(input.name)
      if (name.length > SNIPPET_NAME_MAX) issues.push({ code: 'snippet-name-too-long', detail: String(name.length) })
    }
  }
  if (typeof input.content !== 'string') {
    issues.push({ code: 'snippet-content' })
    return issues
  }
  if (!isSnippetType(input.type)) return issues
  const contentIssues = input.type === 'css' ? themeCssIssues(input.content) : themeJsIssues(input.content)
  for (const issue of contentIssues) issues.push(issue)
  return dedupeIssues(issues)
}

function dedupeIssues(issues: SnippetIssue[]): SnippetIssue[] {
  const seen = new Set<string>()
  const out: SnippetIssue[] = []
  for (const issue of issues) {
    const key = `${issue.code}\u0000${issue.detail ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(issue)
  }
  return out
}

/** 匹配片段（标题或内容，不区分大小写）；`type` 为空表示全部类型 */
export function filterSnippets(
  snippets: readonly Snippet[],
  opts: { type?: SnippetType | null; query?: string } = {},
): Snippet[] {
  const q = (opts.query ?? '').trim().toLowerCase()
  return snippets.filter((s) => {
    if (opts.type && s.type !== opts.type) return false
    if (q === '') return true
    return s.name.toLowerCase().includes(q) || s.content.toLowerCase().includes(q)
  })
}

/** 持久化归一：只收形状合法的片段（坏条目丢弃，不猜），按 id 去重、有界 */
export function normalizeSnippets(raw: unknown): Snippet[] {
  if (!Array.isArray(raw)) return []
  const out: Snippet[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (!isSnippetId(item.id) || seen.has(item.id)) continue
    if (!isSnippetType(item.type) || typeof item.content !== 'string') continue
    const max = item.type === 'css' ? SNIPPET_CSS_MAX : SNIPPET_JS_MAX
    if (item.content.length > max) continue
    const name = typeof item.name === 'string' ? normalizeSnippetName(item.name) : ''
    if (name.length > SNIPPET_NAME_MAX) continue
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') continue
    seen.add(item.id)
    out.push({
      id: item.id,
      name,
      type: item.type,
      content: item.content,
      enabled: item.enabled !== false,
    })
    if (out.length >= SNIPPET_COUNT_MAX) break
  }
  return out
}

export function normalizeSnippetTypeEnabled(raw: unknown): SnippetTypeEnabled {
  const o = isRecord(raw) ? raw : {}
  return { css: o.css !== false, js: o.js !== false }
}

export function normalizeSnippetTrust(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isRecord(raw)) return out
  for (const [id, fp] of Object.entries(raw)) {
    if (isSnippetId(id) && typeof fp === 'string' && fp !== '') out[id] = fp
    if (Object.keys(out).length >= SNIPPET_COUNT_MAX) break
  }
  return out
}

export function snippetJsFingerprint(content: string): string {
  return themeJsFingerprint(content)
}

export function isSnippetJsTrusted(
  snippet: Pick<Snippet, 'id' | 'type' | 'content'>,
  trust: Record<string, string>,
): boolean {
  if (snippet.type !== 'js') return false
  const fp = snippetJsFingerprint(snippet.content)
  return fp !== '' && trust[snippet.id] === fp
}

/** 导出全部片段为可分享的 JSON 包（只含片段数据，不含本机信任/启用偏好） */
export function serializeSnippetsBundle(snippets: readonly Snippet[]): string {
  return JSON.stringify(
    {
      kind: SNIPPET_BUNDLE_KIND,
      schema: SNIPPET_BUNDLE_SCHEMA,
      snippets: snippets.map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        content: s.content,
        enabled: s.enabled,
      })),
    },
    null,
    2,
  )
}

export type SnippetsBundleParseResult =
  | { ok: true; snippets: Snippet[] }
  | { ok: false; issues: SnippetIssue[] }

/** 解析片段 JSON 包：kind/schema/逐条字段与安全检查；不写宿主状态 */
export function parseSnippetsBundle(text: string): SnippetsBundleParseResult {
  if (typeof text !== 'string' || text.trim() === '' || text.length > SNIPPET_BUNDLE_MAX) {
    return { ok: false, issues: [{ code: 'bundle-parse' }] }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, issues: [{ code: 'bundle-parse' }] }
  }
  if (!isRecord(value)) return { ok: false, issues: [{ code: 'bundle-parse' }] }
  if (value.kind !== SNIPPET_BUNDLE_KIND) return { ok: false, issues: [{ code: 'bundle-kind' }] }
  if (value.schema !== SNIPPET_BUNDLE_SCHEMA) {
    return { ok: false, issues: [{ code: 'bundle-schema', detail: String(value.schema) }] }
  }
  if (!Array.isArray(value.snippets)) return { ok: false, issues: [{ code: 'bundle-snippets' }] }
  if (value.snippets.length > SNIPPET_COUNT_MAX) {
    return { ok: false, issues: [{ code: 'snippet-count', detail: String(value.snippets.length) }] }
  }
  const out: Snippet[] = []
  const seen = new Set<string>()
  const issues: SnippetIssue[] = []
  value.snippets.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push({ code: 'snippet-content', detail: `#${index}` })
      return
    }
    if (!isSnippetId(item.id)) {
      issues.push({ code: 'snippet-id', detail: `#${index}` })
      return
    }
    if (seen.has(item.id)) {
      issues.push({ code: 'snippet-duplicate', detail: item.id })
      return
    }
    const list = snippetIssues({ type: item.type, name: item.name, content: item.content })
    if (item.name !== undefined && typeof item.name !== 'string') issues.push({ code: 'snippet-name', detail: `#${index}` })
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
      issues.push({ code: 'snippet-enabled', detail: `#${index}` })
    }
    if (list.length > 0) {
      for (const issue of list) issues.push({ ...issue, detail: issue.detail ?? `#${index}` })
      return
    }
    seen.add(item.id)
    out.push({
      id: item.id,
      name: typeof item.name === 'string' ? normalizeSnippetName(item.name) : '',
      type: item.type as SnippetType,
      content: item.content as string,
      enabled: item.enabled !== false,
    })
  })
  if (issues.length > 0) return { ok: false, issues: dedupeIssues(issues) }
  return { ok: true, snippets: out }
}
