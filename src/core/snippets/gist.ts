/**
 * Gist URL/ID 解析与 Gist 响应解析（纯逻辑，零 DOM / 零网络）。
 *
 * 仅识别 gist.github.com 链接或裸 Gist id；网络请求由主进程用固定 GitHub API 基址发出。
 * 文件映射兼容参考插件：`<name> <id>.css|.js`（无尾随 id 时按 gistId+文件名生成稳定 id）；
 * 也兼容含 qua-snippets 包的 `.json` 文件。所有内容走片段安全校验，导入的脚本不携带信任。
 */
import {
  isSnippetId,
  normalizeSnippetName,
  parseSnippetsBundle,
  snippetIssues,
  SNIPPET_COUNT_MAX,
  SNIPPET_CSS_MAX,
  SNIPPET_JS_MAX,
  type Snippet,
  type SnippetIssue,
  type SnippetType,
} from './snippet.ts'

export const GIST_NEW_URL = 'https://gist.github.com/new'
export const GIST_API_BASE = 'https://api.github.com'
export const GIST_RESPONSE_MAX = 1_200_000
export const GIST_FILE_COUNT_MAX = 200
export const GIST_MANUAL_FILENAME = 'qua-snippets.json'

const GIST_ID_RE = /^[A-Za-z0-9]{8,32}$/
const GIST_URL_RE = /^(?:https?:\/\/)?(?:www\.)?gist\.github\.com\/(?:[A-Za-z0-9-]+\/)?([A-Za-z0-9]{8,32})(?:[/?#].*)?$/

/** 用户输入的 Gist URL 或裸 ID → Gist id；不认识返回 null */
export function parseGistId(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (text === '') return null
  if (GIST_ID_RE.test(text)) return text
  const m = GIST_URL_RE.exec(text)
  return m ? m[1]! : null
}

export function gistApiUrl(id: string): string {
  return `${GIST_API_BASE}/gists/${encodeURIComponent(id)}`
}

function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

function stableGistSnippetId(gistId: string, filename: string): string {
  return `gist-${fnv(`${gistId}:${filename}`)}`
}

function snippetTypeOfFile(filename: string): SnippetType | null {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.css')) return 'css'
  if (lower.endsWith('.js')) return 'js'
  return null
}

/** 解析 `<name> <id>.css|.js` 文件名；无合法尾随 id 时返回 null */
export function parseGistSnippetFileName(filename: string): { name: string; id?: string; type: SnippetType } | null {
  const base = filename.split(/[\\/]/).pop() ?? ''
  const type = snippetTypeOfFile(base)
  if (!type) return null
  const stem = base.slice(0, base.length - (type === 'css' ? 4 : 3)).trim()
  const m = /^(.*?)\s+([a-z0-9][a-z0-9-]{1,63})$/.exec(stem)
  if (m && isSnippetId(m[2])) return { name: m[1]!.trim(), id: m[2], type }
  return { name: stem, type }
}

export interface GistPreviewItem {
  filename: string
  id: string
  name: string
  type: SnippetType
  content: string
  enabled: boolean
  action: 'new' | 'update'
}

export interface GistPreviewSkip {
  filename: string
  reason: 'unsupported' | 'truncated' | 'too-large' | 'invalid' | 'duplicate'
  issues?: SnippetIssue[]
}

export interface GistImportPreview {
  gistId: string
  description: string
  public?: boolean
  updatedAt?: string
  snippets: Snippet[]
  items: GistPreviewItem[]
  skipped: GistPreviewSkip[]
}

export type GistPreviewResult = { ok: true; preview: GistImportPreview } | { ok: false; issues: SnippetIssue[] }

/** 解析 GitHub GET /gists/{id} 的 JSON 文本为导入预览（不写状态、不信任 JS） */
export function parseGistResponse(text: string, gistId: string, existing: readonly Snippet[] = []): GistPreviewResult {
  if (typeof text !== 'string' || text.trim() === '' || text.length > GIST_RESPONSE_MAX) {
    return { ok: false, issues: [{ code: 'gist-too-large' }] }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, issues: [{ code: 'gist-parse' }] }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, issues: [{ code: 'gist-parse' }] }
  const o = value as { description?: unknown; public?: unknown; updated_at?: unknown; files?: unknown }
  if (!o.files || typeof o.files !== 'object' || Array.isArray(o.files)) {
    return { ok: false, issues: [{ code: 'gist-files' }] }
  }
  const existingIds = new Set(existing.map((s) => s.id))
  const entries = Object.entries(o.files as Record<string, unknown>).slice(0, GIST_FILE_COUNT_MAX)
  const snippets: Snippet[] = []
  const items: GistPreviewItem[] = []
  const skipped: GistPreviewSkip[] = []
  const seen = new Set<string>()
  const sorted = entries.slice().sort(([a], [b]) => a.localeCompare(b))
  for (const [filename, rawFile] of sorted) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
      skipped.push({ filename, reason: 'invalid' })
      continue
    }
    const file = rawFile as { content?: unknown; truncated?: unknown; size?: unknown }
    if (file.truncated === true) {
      skipped.push({ filename, reason: 'truncated' })
      continue
    }
    if (typeof file.content !== 'string') {
      skipped.push({ filename, reason: 'invalid' })
      continue
    }
    const content = file.content
    if (content.length > SNIPPET_CSS_MAX && content.length > SNIPPET_JS_MAX) {
      skipped.push({ filename, reason: 'too-large' })
      continue
    }
    const lower = filename.toLowerCase()
    if (lower.endsWith('.json')) {
      const parsed = parseSnippetsBundle(content)
      if (!parsed.ok) {
        skipped.push({ filename, reason: 'invalid', issues: parsed.issues })
        continue
      }
      for (const s of parsed.snippets) {
        let id = s.id
        if (seen.has(id)) id = stableGistSnippetId(gistId, `${filename}:${s.id}`)
        if (seen.has(id)) {
          skipped.push({ filename, reason: 'duplicate' })
          continue
        }
        if (snippets.length >= SNIPPET_COUNT_MAX) break
        seen.add(id)
        const snippet: Snippet = { ...s, id }
        snippets.push(snippet)
        items.push({
          filename: `${filename}#${s.id}`,
          id,
          name: s.name,
          type: s.type,
          content: s.content,
          enabled: s.enabled,
          action: existingIds.has(id) ? 'update' : 'new',
        })
      }
      continue
    }
    const parsedName = parseGistSnippetFileName(filename)
    if (!parsedName) {
      skipped.push({ filename, reason: 'unsupported' })
      continue
    }
    const { type } = parsedName
    if (content.length > (type === 'css' ? SNIPPET_CSS_MAX : SNIPPET_JS_MAX)) {
      skipped.push({ filename, reason: 'too-large' })
      continue
    }
    const baseName = (parsedName.name || parsedName.id || filename).slice(0, 120)
    const name = normalizeSnippetName(baseName)
    const issues = snippetIssues({ type, name, content })
    if (issues.length > 0) {
      skipped.push({ filename, reason: 'invalid', issues })
      continue
    }
    let id = parsedName.id ?? stableGistSnippetId(gistId, filename)
    if (seen.has(id)) id = stableGistSnippetId(gistId, `dup:${filename}`)
    if (seen.has(id)) {
      skipped.push({ filename, reason: 'duplicate' })
      continue
    }
    if (snippets.length >= SNIPPET_COUNT_MAX) {
      skipped.push({ filename, reason: 'too-large' })
      continue
    }
    seen.add(id)
    const snippet: Snippet = { id, name, type, content, enabled: true }
    snippets.push(snippet)
    items.push({
      filename,
      id,
      name,
      type,
      content,
      enabled: true,
      action: existingIds.has(id) ? 'update' : 'new',
    })
  }
  const description = typeof o.description === 'string' ? o.description.slice(0, 500) : ''
  const preview: GistImportPreview = {
    gistId,
    description,
    ...(typeof o.public === 'boolean' ? { public: o.public } : {}),
    ...(typeof o.updated_at === 'string' ? { updatedAt: o.updated_at } : {}),
    snippets,
    items,
    skipped,
  }
  return { ok: true, preview }
}
