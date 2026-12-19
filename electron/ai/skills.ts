/**
 * **文件系统 Agent Skills 的主进程宿主**：只读扫描本机约定的技能目录。
 *
 * 安全边界：只扫描固定允许根目录下的一层 `<skill>/SKILL.md`（Codex 额外一层 `.system/<skill>`）；
 * 技能目录本身允许是符号链接/联接（Claude、OpenCode 常见的挂载方式），但相对路径片段拒绝
 * `..`/分隔符/控制字符，`SKILL.md` 必须是根内或技能目录内的普通文件（拒绝文件符号链接）；
 * 单文件限制 512 KiB；输出经 `scanSkillFiles` + `sanitizeAgentSkillFileScan` 净化，
 * 绝不把本机路径、原始文件名或超大正文回传渲染层。
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  sanitizeAgentSkillFileScan,
  scanSkillFiles,
  type SkillFileEntry,
  type SkillFileFs,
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

export function createSkillFileFs(): SkillFileFs {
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

    readSkillFile(rootDir: string, relSkillDir: string): SkillFileReadResult {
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
        return { kind: 'ok', text: readFileSync(realFile, 'utf8') }
      } catch (error) {
        return isErrno(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' }
      }
    },
  }
}

/** 本机约定技能目录：Codex（含 .system 内置技能）、OpenCode（项目级优先）、Claude（项目级优先） */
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
  if (home !== '') {
    const codexHomeRaw = typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : ''
    const codexHome = codexHomeRaw !== '' && isAbsolute(codexHomeRaw) ? resolve(codexHomeRaw) : join(home, '.codex')
    add('codex', join(codexHome, 'skills'), { scope: 'user', allowSystem: true })
  }
  if (cwd !== '') {
    add('opencode', join(resolve(cwd), '.opencode', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    add('opencode', join(home, '.config', 'opencode', 'skills'), { scope: 'user' })
  }
  if (cwd !== '') {
    add('claude', join(resolve(cwd), '.claude', 'skills'), { scope: 'project' })
  }
  if (home !== '') {
    add('claude', join(home, '.claude', 'skills'), { scope: 'user' })
  }
  return roots
}

/** 真实扫描入口（IPC 调用）：任何异常都退化为空集合，不把错误原文/路径抛过桥 */
export function scanLocalAgentSkills(options: SkillScanOptions = {}): AgentSkillFileScanResult {
  try {
    return sanitizeAgentSkillFileScan(scanSkillFiles(createSkillFileFs(), localSkillRoots(options)))
  } catch {
    return { skills: [], issues: [] }
  }
}
