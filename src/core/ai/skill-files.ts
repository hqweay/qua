/**
 * **文件系统 Agent Skills 的纯解析与扫描**（不碰 `node:fs`）。
 *
 * 主进程提供 `SkillFileFs`（只在固定允许根目录下按安全相对片段读 `SKILL.md`，限制体积，
 * 技能目录可由符号链接/联接挂载但 `SKILL.md` 必须是普通文件），这里负责 frontmatter 解析、
 * 清洗、坏条目记账与数量上限；输出只有 id/name/description/body 等净化字段，不携带任何
 * 本机路径。渲染层收到 IPC 结果后还会经 `sanitizeAgentSkillFileScan` 再洗一遍。
 */
import {
  MAX_FILE_SKILLS,
  MAX_SKILL_BODY_CHARS,
  MAX_SKILL_DESCRIPTION_CHARS,
  MAX_SKILL_NAME_CHARS,
  cleanSkillLine,
  truncateSkillBody,
  type AgentSkill,
  type AgentSkillFileScanResult,
  type AgentSkillFileSource,
  type AgentSkillIssue,
  type AgentSkillIssueCode,
} from './skills.ts'

const FILE_SOURCES: readonly AgentSkillFileSource[] = ['codex', 'opencode', 'claude', 'agents', 'pi', 'omp', 'dsh']
const ISSUE_CODES: readonly AgentSkillIssueCode[] = [
  'missing-name',
  'missing-description',
  'duplicate-name',
  'empty-body',
  'too-many',
  'unreadable',
]
const MAX_ENTRY_NAME_CHARS = 100
const MAX_SKILL_ID_CHARS = 140
/** 扫描阶段只读 frontmatter 头部，不把整份 SKILL.md 正文带进快照 */
export const MAX_SKILL_META_BYTES = 64 * 1024

const CONTROL_GLOBAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

export interface SkillFileEntry {
  name: string
  directory: boolean
  symlink?: boolean
}

export type SkillFileReadResult =
  | { kind: 'ok'; text: string }
  | { kind: 'missing' }
  | { kind: 'unreadable' }

export type SkillFileMetaResult =
  | { kind: 'ok'; text: string; hasBody?: boolean }
  | { kind: 'missing' }
  | { kind: 'unreadable' }

export interface SkillFileRoot {
  source: AgentSkillFileSource
  dir: string
  scope?: 'user' | 'project' | 'system'
  /** Codex 的 `.system` 内置技能目录也纳入扫描（其余点开头目录一律跳过） */
  allowSystem?: boolean
  /** 根目录本身就是一个技能目录（`SKILL.md` 直接位于 dir 根）；缺省扫描 dir 下一层子目录 */
  single?: boolean
  /** 技能名取 frontmatter（缺省）还是目录名（Claude 文件夹型技能）；两者仍会去控制字符并限长 */
  nameFrom?: 'meta' | 'dir'
  /** 技能名前缀（Claude 插件 `plugin:skill` / 同步域 `anthropic-skills:skill`） */
  namePrefix?: string
  /** 进入稳定 id 的相对前缀（多根同 source 防 id 冲突；不得携带绝对路径） */
  idPrefix?: string
  /** 单技能根缺目录名时的回退名（目录名无法从纯核心层稳定推导时由宿主传入） */
  fallbackName?: string
  /** 拒绝占用该保留名（等于或 `<前缀>:` 开头；Claude 本地技能不得冒名 synced 域） */
  reserveNamePrefix?: string
}

/** 主进程宿主能力：所有路径校验、符号链接拒绝、体积上限都在真实实现里兜底 */
export interface SkillFileFs {
  listDir(rootDir: string, relDir: string): readonly SkillFileEntry[]
  /** 按需读取完整 SKILL.md（只在调用技能时用） */
  readSkillFile(rootDir: string, relSkillDir: string): SkillFileReadResult
  /** 扫描阶段只读 frontmatter/头部；缺省回落 readSkillFile（测试与旧宿主） */
  readSkillMeta?(rootDir: string, relSkillDir: string): SkillFileMetaResult
  /** 可选别名：按需读正文（缺省 readSkillFile） */
  readSkillBody?(rootDir: string, relSkillDir: string): SkillFileReadResult
}

export interface ParsedSkillMarkdown {
  name: string
  description: string
  body: string
  truncated: boolean
  totalChars: number
  hasFrontmatter: boolean
}

function unescapeDoubleQuoted(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

function foldBlockLines(lines: readonly string[]): string {
  const out: string[] = []
  let pendingBlank = false
  for (const line of lines) {
    const text = line.trim()
    if (text === '') {
      if (out.length > 0) pendingBlank = true
      continue
    }
    if (out.length === 0) out.push(text)
    else if (pendingBlank) {
      out.push(`\n${text}`)
      pendingBlank = false
    } else out.push(` ${text}`)
  }
  return out.join('')
}

function blockScalarValue(style: '|' | '>', chomp: string, continuation: readonly string[]): string {
  const nonEmpty = continuation.filter((line) => line.trim() !== '')
  const indent = nonEmpty.length > 0
    ? Math.min(...nonEmpty.map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0))
    : 0
  const stripped = continuation.map((line) => line.slice(Math.min(indent, line.length)))
  let value = style === '>' ? foldBlockLines(stripped) : stripped.join('\n')
  if (!chomp.includes('-')) value = `${value.replace(/\n+$/, '')}\n`
  return value
}

/** 极简 YAML frontmatter 读取：只认顶层 `name` / `description`，支持引号与 | / > 块标量 */
export function parseSkillFrontmatter(raw: string): {
  name?: string
  description?: string
  body: string
  hasFrontmatter: boolean
} {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let front = ''
  let body = text
  let hasFrontmatter = false
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (match) {
    hasFrontmatter = true
    front = match[1] ?? ''
    body = text.slice(match[0].length)
  }
  let name: string | undefined
  let description: string | undefined
  const lines = front.split('\n')
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) {
      index += 1
      continue
    }
    const head = /^([A-Za-z0-9_.-]+)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (!head) {
      index += 1
      continue
    }
    const key = head[1]!.toLowerCase()
    const headValue = head[2]!.trim()
    const continuation: string[] = []
    index += 1
    while (index < lines.length) {
      const next = lines[index]!
      if (/^[A-Za-z0-9_.-]+[ \t]*:/.test(next)) break
      if (/^[ \t]+\S/.test(next) || next.trim() === '') {
        continuation.push(next)
        index += 1
        continue
      }
      break
    }
    let value = ''
    const block = /^([|>])([+-]?)[0-9]?$/.exec(headValue)
    if (block) {
      value = blockScalarValue(block[1] as '|' | '>', block[2] ?? '', continuation)
    } else if (headValue.length >= 2 && headValue.startsWith('"') && headValue.endsWith('"')) {
      value = unescapeDoubleQuoted(headValue.slice(1, -1))
    } else if (headValue.length >= 2 && headValue.startsWith("'") && headValue.endsWith("'")) {
      value = headValue.slice(1, -1).replace(/''/g, "'")
    } else {
      const parts = [headValue, ...continuation.map((part) => part.trim())].filter((part) => part !== '')
      value = parts.join(' ')
    }
    if (key === 'name' && name === undefined) name = value
    else if (key === 'description' && description === undefined) description = value
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    body,
    hasFrontmatter,
  }
}

export interface ParsedSkillMetadata {
  name: string
  description: string
  hasBody: boolean
  hasFrontmatter: boolean
}

/** 扫描阶段解析技能元数据：只认 frontmatter 的名称/描述，不保留正文 */
export function parseSkillMetadata(
  raw: string,
  fallbackName: string,
  hasBodyOverride?: boolean,
): ParsedSkillMetadata {
  const parsed = parseSkillFrontmatter(raw)
  const name = cleanSkillLine(parsed.name ?? '', MAX_SKILL_NAME_CHARS)
    || cleanSkillLine(fallbackName, MAX_SKILL_NAME_CHARS)
  const description = cleanSkillLine(parsed.description ?? '', MAX_SKILL_DESCRIPTION_CHARS)
  const bodyText = parsed.body.replace(CONTROL_GLOBAL, '').replace(/\r\n?/g, '\n').trim()
  return {
    name,
    description,
    hasBody: hasBodyOverride ?? bodyText !== '',
    hasFrontmatter: parsed.hasFrontmatter,
  }
}

/** 解析一份 SKILL.md：名称缺省回退目录名；正文按上限截断并声明总量 */
export function parseSkillMarkdown(raw: string, fallbackName: string): ParsedSkillMarkdown {
  const parsed = parseSkillFrontmatter(raw)
  const name = cleanSkillLine(parsed.name ?? '', MAX_SKILL_NAME_CHARS)
    || cleanSkillLine(fallbackName, MAX_SKILL_NAME_CHARS)
  const description = cleanSkillLine(parsed.description ?? '', MAX_SKILL_DESCRIPTION_CHARS)
  const body = parsed.body.replace(CONTROL_GLOBAL, '').replace(/\r\n?/g, '\n').trim()
  const truncated = truncateSkillBody(body)
  return {
    name,
    description,
    body: truncated.body,
    truncated: truncated.truncated,
    totalChars: truncated.totalChars,
    hasFrontmatter: parsed.hasFrontmatter,
  }
}

function safeEntryName(name: unknown): name is string {
  if (typeof name !== 'string') return false
  if (name === '' || name === '.' || name === '..') return false
  if (name.length > MAX_ENTRY_NAME_CHARS) return false
  if (/[\\/\u0000-\u001f\u007f]/.test(name)) return false
  return name === name.trim()
}

function isFileSource(v: unknown): v is AgentSkillFileSource {
  return typeof v === 'string' && (FILE_SOURCES as readonly string[]).includes(v)
}

function sortedEntries(entries: readonly SkillFileEntry[]): SkillFileEntry[] {
  // 目录项可由宿主标记为符号链接/联接（Claude、OpenCode 常用这种方式挂载技能目录）；
  // 宿主只在目标确实是目录时置 directory=true，坏链接/指向文件的链接不进入扫描
  return entries
    .filter((entry) => entry && entry.directory === true)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** 扫描允许根目录下的一层 `SKILL.md`（Codex 额外认 `.system/<skill>`） */
export function scanSkillFiles(fs: SkillFileFs, roots: readonly SkillFileRoot[]): AgentSkillFileScanResult {
  const skills: AgentSkill[] = []
  const issues: AgentSkillIssue[] = []
  const seen = new Set<string>()
  const usedNames = new Set<string>()
  let count = 0

  const listSafe = (rootDir: string, relDir: string): SkillFileEntry[] => {
    try {
      return sortedEntries(fs.listDir(rootDir, relDir))
    } catch {
      return []
    }
  }

  const readMeta = (rootDir: string, relSkillDir: string): SkillFileMetaResult => {
    try {
      if (fs.readSkillMeta) return fs.readSkillMeta(rootDir, relSkillDir)
      const read = fs.readSkillFile(rootDir, relSkillDir)
      if (read.kind !== 'ok') return read
      return { kind: 'ok', text: read.text }
    } catch {
      return { kind: 'unreadable' }
    }
  }

  const scanOne = (root: SkillFileRoot, relDir: string, fallbackName: string): void => {
    const idRel = root.idPrefix
      ? (relDir === '' ? root.idPrefix : `${root.idPrefix}/${relDir}`)
      : (relDir === '' ? fallbackName : relDir)
    const id = `${root.source}:${idRel}`
    if (idRel === '' || id.length > MAX_SKILL_ID_CHARS) return
    const read = readMeta(root.dir, relDir)
    if (read.kind === 'missing') return
    if (read.kind === 'unreadable') {
      if (!seen.has(id)) {
        seen.add(id)
        issues.push({
          blockId: '',
          id,
          source: root.source,
          name: cleanSkillLine(fallbackName, MAX_SKILL_NAME_CHARS),
          code: 'unreadable',
        })
      }
      return
    }
    if (seen.has(id)) return
    const parsed = parseSkillMetadata(read.text, fallbackName, read.hasBody)
    const baseName = root.nameFrom === 'dir'
      ? cleanSkillLine(fallbackName, MAX_SKILL_NAME_CHARS)
      : parsed.name
    if (root.reserveNamePrefix) {
      const reserved = root.reserveNamePrefix.toLowerCase()
      const blocked = [fallbackName, parsed.name, baseName]
        .filter((item) => item !== '')
        .some((item) => {
          const low = item.toLowerCase()
          return low === reserved || low.startsWith(`${reserved}:`)
        })
      if (blocked) return
    }
    const prefix = root.namePrefix ? cleanSkillLine(root.namePrefix, MAX_SKILL_NAME_CHARS) : ''
    const name = prefix === '' ? baseName : cleanSkillLine(`${prefix}:${baseName}`, MAX_SKILL_NAME_CHARS)
    const nameKey = `${root.source}\0${name.toLowerCase()}`
    const entryIssues: AgentSkillIssue[] = []
    if (name === '') entryIssues.push({ blockId: '', id, source: root.source, name: '', code: 'missing-name' })
    if (parsed.description === '') {
      entryIssues.push({ blockId: '', id, source: root.source, name, code: 'missing-description' })
    }
    if (!parsed.hasBody) {
      entryIssues.push({ blockId: '', id, source: root.source, name, code: 'empty-body' })
    }
    seen.add(id)
    if (entryIssues.length > 0) {
      issues.push(...entryIssues)
      return
    }
    if (name !== '' && usedNames.has(nameKey)) return
    if (count >= MAX_FILE_SKILLS) {
      issues.push({ blockId: '', id, source: root.source, name, code: 'too-many' })
      return
    }
    if (name !== '') usedNames.add(nameKey)
    count += 1
    skills.push({
      id,
      kind: 'file',
      source: root.source,
      name,
      description: parsed.description,
      enabled: true,
      declaredEnabled: true,
    })
  }

  for (const root of roots) {
    if (!root || !isFileSource(root.source) || typeof root.dir !== 'string' || root.dir === '') continue
    if (root.single === true) {
      const fallback = root.fallbackName
        ?? root.dir.split(/[\\/]/).filter(Boolean).pop()
        ?? ''
      if (!safeEntryName(fallback)) continue
      scanOne(root, '', fallback)
      continue
    }
    for (const entry of listSafe(root.dir, '')) {
      if (!safeEntryName(entry.name)) continue
      if (entry.name.startsWith('.')) {
        if (root.source === 'codex' && root.allowSystem === true && root.scope !== 'system' && entry.name === '.system') {
          for (const child of listSafe(root.dir, '.system')) {
            if (!safeEntryName(child.name) || child.name.startsWith('.')) continue
            scanOne(root, `.system/${child.name}`, child.name)
          }
        }
        continue
      }
      scanOne(root, entry.name, entry.name)
    }
  }
  return { skills, issues }
}

function safeSkillId(raw: unknown, source: AgentSkillFileSource): string | null {
  if (typeof raw !== 'string') return null
  const id = raw.trim()
  if (id === '' || id.length > MAX_SKILL_ID_CHARS) return null
  if (!id.startsWith(`${source}:`)) return null
  if (/[\\\u0000-\u001f\u007f]/.test(id)) return null
  const rel = id.slice(source.length + 1)
  if (rel.trim() === '' || rel.startsWith('/') || rel.endsWith('/')) return null
  const segments = rel.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment !== segment.trim())) {
    return null
  }
  return id
}

/** 技能 id → 安全相对片段（`<source>:<rel>`）；格式/来源/路径不合法返回 null */
export function skillFileRelativePath(source: AgentSkillFileSource, raw: unknown): string | null {
  if (!isFileSource(source)) return null
  if (typeof raw !== 'string') return null
  const id = raw.trim()
  if (id === '' || id.length > MAX_SKILL_ID_CHARS) return null
  if (!id.startsWith(`${source}:`)) return null
  if (/[\\\u0000-\u001f\u007f]/.test(id)) return null
  const rel = id.slice(source.length + 1)
  if (rel.trim() === '' || rel.startsWith('/') || rel.endsWith('/')) return null
  const segments = rel.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment !== segment.trim())) {
    return null
  }
  return rel
}

export interface AgentSkillBodyPayload {
  body: string
  truncated?: true
  totalChars?: number
}

/** 按需正文过桥净化：校验来源/id 与请求一致，清洗控制字符并按上限截断声明总量 */
export function sanitizeAgentSkillBodyRead(
  raw: unknown,
  expected: { source: AgentSkillFileSource; id: string },
): AgentSkillBodyPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.ok !== true) return null
  if (o.source !== expected.source || o.id !== expected.id) return null
  if (typeof o.body !== 'string') return null
  const cleaned = o.body.replace(CONTROL_GLOBAL, '').replace(/\r\n?/g, '\n').trim()
  if (cleaned === '') return null
  const declaredTotal = typeof o.totalChars === 'number' && Number.isFinite(o.totalChars) && o.totalChars > 0
    ? Math.floor(o.totalChars)
    : undefined
  if (o.truncated === true && declaredTotal !== undefined) {
    const bounded = cleaned.length <= MAX_SKILL_BODY_CHARS + 200
      ? cleaned
      : truncateSkillBody(cleaned, MAX_SKILL_BODY_CHARS).body
    return { body: bounded, truncated: true as const, totalChars: declaredTotal }
  }
  const full = truncateSkillBody(cleaned)
  const total = declaredTotal ?? full.totalChars
  return {
    body: full.body,
    ...(full.truncated ? { truncated: true as const, totalChars: total } : {}),
  }
}

/** 过桥后的二次净化：扫描结果只留元数据与已知问题码，绝不接收正文/路径/控制字符 */
export function sanitizeAgentSkillFileScan(raw: unknown): AgentSkillFileScanResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { skills: [], issues: [] }
  const bag = raw as Record<string, unknown>
  const skills: AgentSkill[] = []
  const seen = new Set<string>()
  if (Array.isArray(bag.skills)) {
    for (const item of bag.skills.slice(0, MAX_FILE_SKILLS * 2)) {
      if (skills.length >= MAX_FILE_SKILLS) break
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const o = item as Record<string, unknown>
      if (!isFileSource(o.source)) continue
      const source = o.source
      const id = safeSkillId(o.id, source)
      if (!id || seen.has(id)) continue
      const name = cleanSkillLine(typeof o.name === 'string' ? o.name : '', MAX_SKILL_NAME_CHARS)
      const description = cleanSkillLine(typeof o.description === 'string' ? o.description : '', MAX_SKILL_DESCRIPTION_CHARS)
      if (name === '' || description === '') continue
      seen.add(id)
      skills.push({
        id,
        kind: 'file',
        source,
        name,
        description,
        enabled: true,
        declaredEnabled: true,
      })
    }
  }
  const issues: AgentSkillIssue[] = []
  if (Array.isArray(bag.issues)) {
    for (const item of bag.issues.slice(0, 100)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const o = item as Record<string, unknown>
      if (typeof o.code !== 'string' || !(ISSUE_CODES as readonly string[]).includes(o.code)) continue
      const source = isFileSource(o.source) ? o.source : undefined
      if (!source) continue
      const id = typeof o.id === 'string' && o.id.length <= MAX_SKILL_ID_CHARS && !/[\\\u0000-\u001f\u007f]/.test(o.id)
        ? o.id.trim()
        : undefined
      if (id !== undefined && !id.startsWith(`${source}:`)) continue
      const name = cleanSkillLine(typeof o.name === 'string' ? o.name : '', MAX_SKILL_NAME_CHARS)
      issues.push({
        blockId: '',
        name,
        code: o.code as AgentSkillIssueCode,
        source,
        ...(id !== undefined && id !== '' ? { id } : {}),
      })
    }
  }
  return { skills, issues }
}
