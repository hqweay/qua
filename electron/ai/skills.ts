/**
 * **文件系统 Agent Skills 的主进程宿主**：只读扫描本机约定的技能目录。
 *
 * 安全边界：只扫描固定允许根目录下的一层 `<skill>/SKILL.md`（Codex 额外一层 `.system/<skill>`）；
 * 技能目录本身允许是符号链接/联接（Claude、OpenCode 常见的挂载方式），但相对路径片段拒绝
 * `..`/分隔符/控制字符，`SKILL.md` 必须是根内或技能目录内的普通文件（拒绝文件符号链接）；
 * 单文件限制 512 KiB；扫描阶段只读 frontmatter 头部（最多 64 KiB），正文在调用技能时经
 * `readLocalAgentSkillBody` 按 source + id 重新校验来源/目录后读取；输出经净化，
 * 绝不把本机路径、原始文件名或超大正文回传渲染层。
 */
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  MAX_SKILL_META_BYTES,
  parseSkillFrontmatter,
  parseSkillMarkdown,
  parseSkillMetadata,
  sanitizeAgentSkillFileScan,
  scanSkillFiles,
  skillFileRelativePath,
  type SkillFileEntry,
  type SkillFileFs,
  type SkillFileMetaResult,
  type SkillFileReadResult,
  type SkillFileRoot,
} from '../../src/core/ai/skill-files.ts'
import type { AgentSkillFileScanResult, AgentSkillFileSource } from '../../src/core/ai/skills.ts'

const MAX_SKILL_FILE_BYTES = 512 * 1024
const MAX_SEGMENT_CHARS = 100

export interface SkillScanOptions {
  home?: string
  cwd?: string
  env?: Record<string, string | undefined>
}

function safeSegments(rel: string): string[] | null {
  if (rel === '') return []
  const parts = rel.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return null
    if (part.length > MAX_SEGMENT_CHARS) return null
    if (/[\\/\u0000-\u001f\u007f]/.test(part)) return null
    out.push(part)
  }
  return out
}

function safeEntryName(name: string): boolean {
  if (name === '' || name === '.' || name === '..') return false
  if (name.length > MAX_SEGMENT_CHARS) return false
  if (/[\\/\u0000-\u001f\u007f]/.test(name)) return false
  return name === name.trim()
}

function isInside(rootReal: string, target: string): boolean {
  const rel = relative(rootReal, target)
  if (rel === '') return true
  if (rel === '..' || rel.startsWith(`..${sep}`)) return false
  return !isAbsolute(rel)
}

function realRoot(rootDir: string): string | null {
  try {
    const stat = statSync(rootDir)
    if (!stat.isDirectory()) return null
    return realpathSync(rootDir)
  } catch {
    return null
  }
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === code)
}

type ResolvedSkillFile =
  | { kind: 'ok'; dir: string; file: string; size: number }
  | { kind: 'missing' | 'unreadable' }

function resolveSkillFile(rootDir: string, relSkillDir: string): ResolvedSkillFile {
  const segments = safeSegments(relSkillDir)
  if (segments === null || segments.length === 0) return { kind: 'missing' }
  const rootReal = realRoot(rootDir)
  if (rootReal === null) return { kind: 'missing' }
  const skillDir = resolve(rootReal, ...segments)
  if (!isInside(rootReal, skillDir)) return { kind: 'unreadable' }
  let realSkillDir: string
  try {
    const stat = lstatSync(skillDir)
    const target = stat.isSymbolicLink() ? statSync(skillDir) : stat
    if (!target.isDirectory()) return { kind: 'unreadable' }
    realSkillDir = realpathSync(skillDir)
  } catch (error) {
    return isErrno(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' }
  }
  const file = join(realSkillDir, 'SKILL.md')
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink()) return { kind: 'unreadable' }
    if (stat.size > MAX_SKILL_FILE_BYTES) return { kind: 'unreadable' }
    const realFile = realpathSync(file)
    if (!isInside(realSkillDir, realFile)) return { kind: 'unreadable' }
    return { kind: 'ok', dir: realSkillDir, file: realFile, size: stat.size }
  } catch (error) {
    return isErrno(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' }
  }
}

export function createSkillFileFs(): SkillFileFs {
  const readFull = (rootDir: string, relSkillDir: string): SkillFileReadResult => {
    const resolved = resolveSkillFile(rootDir, relSkillDir)
    if (resolved.kind !== 'ok') return resolved
    try {
      return { kind: 'ok', text: readFileSync(resolved.file, 'utf8') }
    } catch (error) {
      return isErrno(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' }
    }
  }
  return {
    listDir(rootDir: string, relDir: string): readonly SkillFileEntry[] {
      const segments = safeSegments(relDir)
      if (segments === null) return []
      const rootReal = realRoot(rootDir)
      if (rootReal === null) return []
      const target = resolve(rootReal, ...segments)
      if (!isInside(rootReal, target)) return []
      try {
        const stat = lstatSync(target)
        if (!stat.isDirectory() || stat.isSymbolicLink()) return []
        const realTarget = realpathSync(target)
        if (!isInside(rootReal, realTarget)) return []
        const entries = readdirSync(realTarget, { withFileTypes: true })
        const out: SkillFileEntry[] = []
        for (const entry of entries) {
          if (!safeEntryName(entry.name)) continue
          const symlink = entry.isSymbolicLink()
          let directory = entry.isDirectory() && !symlink
          if (symlink) {
            try {
              directory = statSync(join(realTarget, entry.name)).isDirectory()
            } catch {
              directory = false
            }
          }
          out.push({
            name: entry.name,
            directory,
            ...(symlink ? { symlink: true } : {}),
          })
        }
        return out
      } catch {
        return []
      }
    },

    readSkillMeta(rootDir: string, relSkillDir: string): SkillFileMetaResult {
      const resolved = resolveSkillFile(rootDir, relSkillDir)
      if (resolved.kind !== 'ok') return resolved
      try {
        const bytes = Math.min(resolved.size, MAX_SKILL_META_BYTES)
        const buffer = Buffer.alloc(bytes)
        const fd = openSync(resolved.file, 'r')
        let read = 0
        try {
          while (read < bytes) {
            const chunk = readSync(fd, buffer, read, bytes - read, read)
            if (chunk <= 0) break
            read += chunk
          }
        } finally {
          closeSync(fd)
        }
        const text = buffer.subarray(0, read).toString('utf8')
        let hasBody = resolved.size > read
        if (!hasBody) {
          const parsed = parseSkillFrontmatter(text)
          hasBody = parsed.body.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim() !== ''
        }
        return { kind: 'ok', text, hasBody }
      } catch (error) {
        return isErrno(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' }
      }
    },

    readSkillFile: readFull,
    readSkillBody: readFull,
  }
}

function envDir(env: Record<string, string | undefined>, key: string): string {
  const raw = typeof env[key] === 'string' ? env[key]!.trim() : ''
  return raw !== '' && isAbsolute(raw) ? resolve(raw) : ''
}

/**
 * 已识别 Agent 可发现的技能目录：Codex（含 `.system`）、OpenCode、Claude、
 * 共享 `.agents/.agent/skills` 与项目 `skills/`、Pi、Oh My Pi、DeepSeek Harness。
 * 项目级根在用户级之前，扫描顺序与后续按 id 读取正文保持一致。
 */
export function localSkillRoots(options: SkillScanOptions = {}): SkillFileRoot[] {
  const home = options.home ?? homedir()
  const cwd = options.cwd ?? process.cwd()
  const env = options.env ?? process.env
  const roots: SkillFileRoot[] = []
  const seen = new Set<string>()
  const add = (source: AgentSkillFileSource, dir: string, extra: Omit<SkillFileRoot, 'source' | 'dir'> = {}): void => {
    const key = `${source}\0${resolve(dir)}`
    if (seen.has(key)) return
    seen.add(key)
    roots.push({ source, dir: resolve(dir), ...extra })
  }
  if (cwd !== '') {
    add('codex', join(resolve(cwd), '.codex', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    const codexHome = envDir(env, 'CODEX_HOME') || join(home, '.codex')
    add('codex', join(codexHome, 'skills'), { scope: 'user', allowSystem: true })
  }
  if (cwd !== '') {
    add('opencode', join(resolve(cwd), '.opencode', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    const configHome = envDir(env, 'XDG_CONFIG_HOME') || join(home, '.config')
    add('opencode', join(configHome, 'opencode', 'skills'), { scope: 'user' })
  }
  if (cwd !== '') {
    add('claude', join(resolve(cwd), '.claude', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    const claudeHome = envDir(env, 'CLAUDE_CONFIG_DIR') || join(home, '.claude')
    add('claude', join(claudeHome, 'skills'), { scope: 'user' })
  }
  if (cwd !== '') {
    add('agents', join(resolve(cwd), '.agents', 'skills'), { scope: 'project' })
    add('agents', join(resolve(cwd), '.agent', 'skills'), { scope: 'project' })
    add('agents', join(resolve(cwd), 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    add('agents', join(home, '.agents', 'skills'), { scope: 'user' })
  }
  if (cwd !== '') {
    add('pi', join(resolve(cwd), '.pi', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    const piHome = envDir(env, 'PI_CODING_AGENT_DIR') || join(home, '.pi', 'agent')
    add('pi', join(piHome, 'skills'), { scope: 'user' })
  }
  if (cwd !== '') {
    add('omp', join(resolve(cwd), '.omp', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    add('omp', join(home, '.omp', 'agent', 'skills'), { scope: 'user' })
  }
  if (cwd !== '') {
    add('dsh', join(resolve(cwd), '.dsh', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    const dshHome = envDir(env, 'DSH_HOME') || join(home, '.dsh')
    add('dsh', join(dshHome, 'skills'), { scope: 'user' })
  }
  return roots
}

/** 真实扫描入口（IPC 调用）：只回元数据；任何异常都退化为空集合，不把错误原文/路径抛过桥 */
export function scanLocalAgentSkills(options: SkillScanOptions = {}): AgentSkillFileScanResult {
  try {
    return sanitizeAgentSkillFileScan(scanSkillFiles(createSkillFileFs(), localSkillRoots(options)))
  } catch {
    return { skills: [], issues: [] }
  }
}

export type LocalAgentSkillBodyResult =
  | { ok: true; source: AgentSkillFileSource; id: string; body: string; truncated?: true; totalChars?: number }
  | { ok: false; error: 'bad-args' | 'missing' | 'unreadable' }

/**
 * 按需读取文件技能正文：请求只能给 source + 已扫描到的 id；按同一根目录顺序
 * 重新核对元数据与路径，拒绝越界/未知来源/来源与 id 不符，绝不接收任意路径。
 */
export function readLocalAgentSkillBody(
  raw: unknown,
  options: SkillScanOptions = {},
): LocalAgentSkillBodyResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'bad-args' }
  const o = raw as Record<string, unknown>
  const sources: readonly AgentSkillFileSource[] = ['codex', 'opencode', 'claude', 'agents', 'pi', 'omp', 'dsh']
  if (typeof o.source !== 'string' || !(sources as readonly string[]).includes(o.source)) {
    return { ok: false, error: 'bad-args' }
  }
  const source = o.source as AgentSkillFileSource
  if (typeof o.id !== 'string') return { ok: false, error: 'bad-args' }
  const rel = skillFileRelativePath(source, o.id)
  if (rel === null) return { ok: false, error: 'bad-args' }
  const id = `${source}:${rel}`
  const fs = createSkillFileFs()
  const fallbackName = rel.split('/').pop() ?? rel
  for (const root of localSkillRoots(options)) {
    if (root.source !== source) continue
    const meta = fs.readSkillMeta!(root.dir, rel)
    if (meta.kind === 'missing') continue
    if (meta.kind === 'unreadable') return { ok: false, error: 'unreadable' }
    const parsedMeta = parseSkillMetadata(meta.text, fallbackName, meta.hasBody)
    if (parsedMeta.name === '' || parsedMeta.description === '' || !parsedMeta.hasBody) {
      return { ok: false, error: 'unreadable' }
    }
    const read = fs.readSkillBody!(root.dir, rel)
    if (read.kind === 'missing') return { ok: false, error: 'missing' }
    if (read.kind === 'unreadable') return { ok: false, error: 'unreadable' }
    const parsed = parseSkillMarkdown(read.text, fallbackName)
    if (parsed.body.trim() === '') return { ok: false, error: 'unreadable' }
    return {
      ok: true,
      source,
      id,
      body: parsed.body,
      ...(parsed.truncated ? { truncated: true as const, totalChars: parsed.totalChars } : {}),
    }
  }
  return { ok: false, error: 'missing' }
}
