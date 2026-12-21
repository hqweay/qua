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
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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
import {
  cleanSkillLine,
  MAX_SKILL_NAME_CHARS,
  type AgentSkillFileScanResult,
  type AgentSkillFileSource,
} from '../../src/core/ai/skills.ts'

const MAX_SKILL_FILE_BYTES = 512 * 1024
const MAX_CONFIG_BYTES = 512 * 1024
const MAX_SEGMENT_CHARS = 100
const MAX_PATH_CHARS = 4096
const ACCOUNT_UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export interface SkillScanOptions {
  home?: string
  cwd?: string
  env?: Record<string, string | undefined>
  platform?: string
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
  if (segments === null) return { kind: 'missing' }
  const rootReal = realRoot(rootDir)
  if (rootReal === null) return { kind: 'missing' }
  const skillDir = resolve(rootReal, ...segments)
  if (!isInside(rootReal, skillDir)) return { kind: 'unreadable' }
  if (segments.length === 0) {
    // 单技能根（根自身含 SKILL.md）：仍要求根内普通文件，拒绝文件符号链接
    const file = join(rootReal, 'SKILL.md')
    try {
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink()) return { kind: 'unreadable' }
      if (stat.size > MAX_SKILL_FILE_BYTES) return { kind: 'unreadable' }
      const realFile = realpathSync(file)
      if (!isInside(rootReal, realFile)) return { kind: 'unreadable' }
      return { kind: 'ok', dir: rootReal, file: realFile, size: stat.size }
    } catch (error) {
      return isErrno(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' }
    }
  }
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

function envText(env: Record<string, string | undefined>, key: string): string | undefined {
  const direct = env[key]
  if (typeof direct === 'string') return direct.trim()
  const lower = key.toLowerCase()
  for (const [name, value] of Object.entries(env)) {
    if (name.toLowerCase() === lower) return typeof value === 'string' ? value.trim() : undefined
  }
  return undefined
}

function envDir(env: Record<string, string | undefined>, key: string): string {
  const raw = envText(env, key) ?? ''
  return raw !== '' && isAbsolute(raw) ? resolve(raw) : ''
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readJsonFile(path: string, rejectSymlink = false): unknown | undefined {
  try {
    const stat = rejectSymlink ? lstatSync(path) : statSync(path)
    if (rejectSymlink && stat.isSymbolicLink()) return undefined
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return undefined
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function realDirectory(path: string): string | null {
  try {
    const stat = statSync(path)
    if (!stat.isDirectory()) return null
    return realpathSync(path)
  } catch {
    return null
  }
}

function realPathOrResolve(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function isRegularFileNoLink(path: string): boolean {
  try {
    const stat = lstatSync(path)
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

function pathExists(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

function safeToken(input: string, max = 40): string {
  const raw = String(input)
  const ascii = raw.replace(/[^A-Za-z0-9._-]/g, '_')
  if (ascii === raw && raw !== '' && raw !== '.' && raw !== '..' && raw === raw.trim() && raw.length <= max) {
    return raw
  }
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, 12)
  const prefix = (ascii.replace(/^\.+/, '_').replace(/[._]+$/g, '') || 'x').slice(0, Math.max(1, max - 13))
  return `${prefix}-${digest}`
}

function stableIdPrefix(kind: 'plugins' | 'synced', parts: readonly string[]): string {
  const tokens = parts.map((part) => safeToken(part, 32))
  const joined = `${kind}/${tokens.join('/')}`
  if (joined.length <= 110) return joined
  return `${kind}/${safeToken(parts.join('/'), 64)}`
}

function safeRelativeParts(base: string, target: string): string[] | null {
  const rel = relative(base, target)
  if (rel === '') return []
  if (isAbsolute(rel)) return null
  const parts = rel.split(sep).filter((part) => part !== '')
  for (const part of parts) {
    if (part === '.' || part === '..' || part.length > MAX_SEGMENT_CHARS) return null
    if (/[\\/\u0000-\u001f\u007f]/.test(part) || part !== part.trim()) return null
  }
  return parts
}

function sortedChildDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => safeEntryName(entry.name) && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function expandTilde(raw: string, home: string): string {
  if (raw === '~') return home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2))
  return raw
}

function repositoryRootOf(dir: string): string | undefined {
  let current = resolve(dir)
  while (true) {
    if (pathExists(join(current, '.git'))) return realPathOrResolve(current)
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

const CLAUDE_SKILL_OVERRIDE_VALUES = new Set(['on', 'name-only', 'user-invocable-only', 'off'])

interface ClaudePluginSettings {
  enabledPlugins: Map<string, boolean>
  syncedSkillsHidden: boolean
}

function claudeSettingsPaths(claudeHome: string, cwd: string, env: Record<string, string | undefined>, platform: string): { path: string; projectPrimary: boolean }[] {
  const files: { path: string; projectPrimary: boolean }[] = [
    { path: join(claudeHome, 'settings.json'), projectPrimary: false },
  ]
  if (cwd !== '') {
    files.push({ path: join(cwd, '.claude', 'settings.json'), projectPrimary: true })
    files.push({ path: join(cwd, '.claude', 'settings.local.json'), projectPrimary: false })
  }
  if (platform === 'win32') {
    const programFiles = envText(env, 'ProgramFiles') ?? ''
    if (programFiles !== '' && isAbsolute(programFiles)) {
      files.push({ path: join(programFiles, 'ClaudeCode', 'managed-settings.json'), projectPrimary: false })
    }
    const programData = envText(env, 'ProgramData') ?? ''
    if (programData !== '' && isAbsolute(programData)) {
      files.push({ path: join(programData, 'ClaudeCode', 'managed-settings.json'), projectPrimary: false })
    }
  } else if (platform === 'darwin') {
    files.push({ path: '/Library/Application Support/ClaudeCode/managed-settings.json', projectPrimary: false })
  } else {
    files.push({ path: '/etc/claude-code/managed-settings.json', projectPrimary: false })
  }
  return files
}

function readClaudePluginSettings(
  claudeHome: string,
  cwd: string,
  env: Record<string, string | undefined>,
  platform: string,
): ClaudePluginSettings {
  const enabledPlugins = new Map<string, boolean>()
  let syncedSkillsHidden = false
  for (const file of claudeSettingsPaths(claudeHome, cwd, env, platform)) {
    const parsed = readJsonFile(file.path)
    if (!isPlainRecord(parsed)) continue
    let invalid = false
    const overrides = parsed.skillOverrides
    if (overrides !== undefined) {
      if (!isPlainRecord(overrides)) invalid = true
      else if (Object.values(overrides).some((value) => typeof value !== 'string' || !CLAUDE_SKILL_OVERRIDE_VALUES.has(value))) invalid = true
    }
    const enabled = parsed.enabledPlugins
    if (enabled !== undefined && !isPlainRecord(enabled)) invalid = true
    if (invalid) continue // 整个设置文件忽略，不应用同文件其它字段
    if (isPlainRecord(enabled)) {
      for (const [key, value] of Object.entries(enabled)) {
        if (typeof value === 'boolean') enabledPlugins.set(key, value)
        else enabledPlugins.delete(key)
      }
    }
    if (parsed.syncClaudeAiSkills === false && !file.projectPrimary) syncedSkillsHidden = true
  }
  return { enabledPlugins, syncedSkillsHidden }
}

interface ClaudeOauthAccount {
  organizationUuid?: string
  accountUuid?: string
}

function readClaudeOauthAccount(
  claudeHome: string,
  hasConfigEnv: boolean,
  home: string,
): ClaudeOauthAccount | undefined {
  const candidates = hasConfigEnv
    ? [join(claudeHome, '.claude.json'), join(home, '.claude.json')]
    : [join(home, '.claude.json'), join(claudeHome, '.claude.json')]
  for (const accountPath of candidates) {
    const parsed = readJsonFile(accountPath)
    if (!isPlainRecord(parsed)) continue
    const account = parsed.oauthAccount
    if (!isPlainRecord(account)) return undefined
    const organization = account.organizationUuid
    const accountUuid = account.accountUuid
    if (organization !== undefined && typeof organization !== 'string') return undefined
    if (accountUuid !== undefined && typeof accountUuid !== 'string') return undefined
    return {
      ...(organization !== undefined ? { organizationUuid: organization } : {}),
      ...(accountUuid !== undefined ? { accountUuid } : {}),
    }
  }
  return undefined
}

function resolveSyncedBucket(
  account: ClaudeOauthAccount | undefined,
  env: Record<string, string | undefined>,
): string | undefined {
  const organization = (envText(env, 'CLAUDE_CODE_ORGANIZATION_UUID') ?? account?.organizationUuid ?? '').trim()
  const token = envText(env, 'CLAUDE_CODE_OAUTH_TOKEN') ?? ''
  let accountId: string | undefined
  if (account !== undefined && token === '') {
    accountId = typeof account.accountUuid === 'string' ? account.accountUuid.trim() : undefined
  } else {
    const envAccount = envText(env, 'CLAUDE_CODE_ACCOUNT_UUID') ?? ''
    accountId = ACCOUNT_UUID_PATTERN.test(envAccount) ? envAccount : 'unbound'
  }
  if (!organization || !accountId) return undefined
  if (!ACCOUNT_UUID_PATTERN.test(organization)) return undefined
  if (accountId !== 'unbound' && !ACCOUNT_UUID_PATTERN.test(accountId)) return undefined
  return `${organization.toLowerCase()}_${accountId.toLowerCase()}`
}

function claudeSyncedSkillRoots(claudeHome: string, bucket: string): SkillFileRoot[] {
  const syncedPath = join(claudeHome, 'skills', 'synced')
  if (!isRegularFileNoLink(join(syncedPath, `.bucket-${bucket}`))) return []
  const homeReal = realDirectory(claudeHome)
  if (homeReal === null) return []
  const syncedReal = realDirectory(syncedPath)
  if (syncedReal === null || !isInside(homeReal, syncedReal)) return []
  const bucketReal = realDirectory(join(syncedReal, bucket))
  if (bucketReal === null || !isInside(syncedReal, bucketReal)) return []
  const bucketToken = safeToken(bucket, 32)
  const roots: SkillFileRoot[] = []
  if (isRegularFileNoLink(join(bucketReal, 'SKILL.md'))) {
    const fallback = basename(bucketReal)
    if (safeEntryName(fallback)) {
      roots.push({
        source: 'claude',
        dir: bucketReal,
        scope: 'user',
        single: true,
        nameFrom: 'dir',
        namePrefix: 'anthropic-skills',
        fallbackName: fallback,
        idPrefix: `synced/${bucketToken}`,
      })
    }
    return roots
  }
  for (const name of sortedChildDirs(bucketReal)) {
    const childReal = realDirectory(join(bucketReal, name))
    if (childReal === null || !isInside(bucketReal, childReal)) continue
    if (!isRegularFileNoLink(join(childReal, 'SKILL.md'))) continue
    roots.push({
      source: 'claude',
      dir: childReal,
      scope: 'user',
      single: true,
      nameFrom: 'dir',
      namePrefix: 'anthropic-skills',
      fallbackName: name,
      idPrefix: `synced/${bucketToken}/${safeToken(name, 32)}`,
    })
  }
  return roots
}

interface InstalledClaudePlugin {
  scope: 'user' | 'project' | 'local' | 'managed'
  installPath: string
  projectPath?: string
}

const PLUGIN_SCOPES = new Set(['user', 'project', 'local', 'managed'])

function parseInstalledPlugins(value: unknown): Record<string, unknown[]> | undefined {
  if (!isPlainRecord(value) || !isPlainRecord(value.plugins)) return undefined
  const out: Record<string, unknown[]> = {}
  for (const [key, entries] of Object.entries(value.plugins)) {
    if (!Array.isArray(entries)) return undefined
    out[key] = entries
  }
  return out
}

function decodeInstalledPlugin(value: unknown): InstalledClaudePlugin | undefined {
  if (!isPlainRecord(value)) return undefined
  const scope = value.scope
  const installPath = value.installPath
  const projectPath = value.projectPath
  if (typeof scope !== 'string' || !PLUGIN_SCOPES.has(scope)) return undefined
  if (typeof installPath !== 'string' || installPath === '') return undefined
  if (installPath.length > MAX_PATH_CHARS || /[\u0000-\u001f\u007f]/.test(installPath)) return undefined
  if (projectPath !== undefined && (typeof projectPath !== 'string' || projectPath === '')) return undefined
  return {
    scope: scope as InstalledClaudePlugin['scope'],
    installPath,
    ...(projectPath !== undefined ? { projectPath } : {}),
  }
}

function resolveConfigPath(raw: string, cwd: string): string | null {
  if (raw === '' || raw.length > MAX_PATH_CHARS || /[\u0000-\u001f\u007f]/.test(raw)) return null
  if (isAbsolute(raw)) return resolve(raw)
  if (cwd === '') return null
  return resolve(cwd, raw)
}

function pluginRecordApplicable(
  record: InstalledClaudePlugin,
  cwd: string,
  workspaceReal: string | undefined,
  workspaceRepo: string | undefined,
): boolean {
  if (record.scope === 'user' || record.scope === 'managed') return true
  if (record.projectPath === undefined || workspaceReal === undefined) return false
  const projectPath = resolveConfigPath(record.projectPath, cwd)
  if (projectPath === null) return false
  if (realPathOrResolve(projectPath) === workspaceReal) return true
  if (workspaceRepo === undefined) return false
  return repositoryRootOf(projectPath) === workspaceRepo
}

interface ClaudePluginManifest {
  name?: string
  skills?: string | string[]
}

function readPluginManifest(installReal: string): ClaudePluginManifest | undefined {
  const raw = readJsonFile(join(installReal, '.claude-plugin', 'plugin.json'), true)
  if (!isPlainRecord(raw)) return undefined
  let name: string | undefined
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name === '') return undefined
    name = raw.name
  }
  let skills: string | string[] | undefined
  if (raw.skills !== undefined) {
    if (typeof raw.skills === 'string') skills = raw.skills
    else if (Array.isArray(raw.skills) && raw.skills.every((item) => typeof item === 'string')) {
      skills = raw.skills as string[]
    } else return undefined
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(skills !== undefined ? { skills } : {}),
  }
}

interface ClaudePluginRootCandidate {
  dirReal: string
  idParts: string[]
}

function pluginRootCandidates(installReal: string, manifest: ClaudePluginManifest | undefined): ClaudePluginRootCandidate[] {
  const candidates: ClaudePluginRootCandidate[] = []
  const seen = new Set<string>()
  const push = (dirReal: string, idParts: string[]): void => {
    if (seen.has(dirReal)) return
    seen.add(dirReal)
    candidates.push({ dirReal, idParts })
  }
  const addDirectory = (target: string, idParts: string[]): void => {
    if (!isInside(installReal, target)) return
    const real = realDirectory(target)
    if (real === null || !isInside(installReal, real)) return
    push(real, idParts)
  }
  const defaultDir = resolve(installReal, 'skills')
  const defaultExists = pathExists(defaultDir)
  if (defaultExists) addDirectory(defaultDir, ['skills'])
  const declaredRaw = manifest?.skills
  const declared = declaredRaw === undefined ? [] : typeof declaredRaw === 'string' ? [declaredRaw] : declaredRaw
  for (const raw of declared) {
    if (typeof raw !== 'string' || raw === '' || raw.length > MAX_PATH_CHARS || /[\u0000-\u001f\u007f]/.test(raw)) continue
    const target = resolve(installReal, raw)
    if (!isInside(installReal, target)) continue
    const parts = safeRelativeParts(installReal, target)
    if (parts === null) continue
    addDirectory(target, parts)
  }
  if (!defaultExists && manifest?.skills === undefined && isRegularFileNoLink(join(installReal, 'SKILL.md'))) {
    push(installReal, [])
  }
  return candidates
}

function claudePluginSkillRoots(
  home: string,
  claudeHome: string,
  cwd: string,
  env: Record<string, string | undefined>,
  settings: ClaudePluginSettings,
): SkillFileRoot[] {
  const cacheDir = envText(env, 'CLAUDE_CODE_PLUGIN_CACHE_DIR') ?? ''
  let pluginsPath = join(claudeHome, 'plugins')
  if (cacheDir !== '') {
    const expanded = expandTilde(cacheDir, home)
    if (!isAbsolute(expanded)) {
      if (cwd === '') return []
      pluginsPath = resolve(cwd, expanded)
    } else pluginsPath = resolve(expanded)
  }
  const installed = parseInstalledPlugins(readJsonFile(join(pluginsPath, 'installed_plugins.json'), true))
  if (installed === undefined) return []
  const workspaceReal = cwd !== '' ? realPathOrResolve(cwd) : undefined
  const workspaceRepo = cwd !== '' ? repositoryRootOf(cwd) : undefined
  const roots: SkillFileRoot[] = []
  for (const key of Object.keys(installed).sort()) {
    if (settings.enabledPlugins.get(key) !== true) continue
    const applicable = (installed[key] ?? [])
      .map(decodeInstalledPlugin)
      .filter((record): record is InstalledClaudePlugin => record !== undefined)
      .filter((record) => pluginRecordApplicable(record, cwd, workspaceReal, workspaceRepo))
    let chosen: { record: InstalledClaudePlugin; installReal: string } | undefined
    for (const record of applicable) {
      const installPath = resolveConfigPath(record.installPath, cwd)
      if (installPath === null || !pathExists(installPath)) continue
      const installReal = realDirectory(installPath)
      if (installReal === null) continue
      chosen = { record, installReal }
      break
    }
    if (!chosen) continue
    const manifest = readPluginManifest(chosen.installReal)
    const rawPrefix = manifest?.name ?? key.split('@')[0] ?? ''
    const prefix = cleanSkillLine(rawPrefix, MAX_SKILL_NAME_CHARS)
    if (prefix === '') continue
    const scope = chosen.record.scope === 'project' || chosen.record.scope === 'local' ? 'project' : 'user'
    const seenSkillDirs = new Set<string>()
    for (const candidate of pluginRootCandidates(chosen.installReal, manifest)) {
      if (isRegularFileNoLink(join(candidate.dirReal, 'SKILL.md'))) {
        if (seenSkillDirs.has(candidate.dirReal)) continue
        const fallback = basename(candidate.dirReal)
        if (!safeEntryName(fallback)) continue
        seenSkillDirs.add(candidate.dirReal)
        roots.push({
          source: 'claude',
          dir: candidate.dirReal,
          scope,
          single: true,
          nameFrom: 'meta',
          namePrefix: prefix,
          fallbackName: fallback,
          idPrefix: stableIdPrefix('plugins', [key, ...(candidate.idParts.length > 0 ? candidate.idParts : ['_root'])]),
        })
        continue
      }
      for (const childName of sortedChildDirs(candidate.dirReal)) {
        const childPath = join(candidate.dirReal, childName)
        const childReal = realDirectory(childPath)
        if (childReal === null || !isInside(chosen.installReal, childReal)) continue
        if (!isRegularFileNoLink(join(childReal, 'SKILL.md'))) continue
        if (seenSkillDirs.has(childReal)) continue
        seenSkillDirs.add(childReal)
        roots.push({
          source: 'claude',
          dir: childReal,
          scope,
          single: true,
          nameFrom: 'dir',
          namePrefix: prefix,
          fallbackName: childName,
          idPrefix: stableIdPrefix('plugins', [key, ...candidate.idParts, childName]),
        })
      }
    }
  }
  return roots
}

function claudeExtraRoots(
  home: string,
  claudeHome: string,
  hasConfigEnv: boolean,
  cwd: string,
  env: Record<string, string | undefined>,
  platform: string,
): SkillFileRoot[] {
  if (home === '') return []
  const settings = readClaudePluginSettings(claudeHome, cwd, env, platform)
  const roots: SkillFileRoot[] = []
  if (!settings.syncedSkillsHidden) {
    const account = readClaudeOauthAccount(claudeHome, hasConfigEnv, home)
    const bucket = resolveSyncedBucket(account, env)
    if (bucket !== undefined) roots.push(...claudeSyncedSkillRoots(claudeHome, bucket))
  }
  roots.push(...claudePluginSkillRoots(home, claudeHome, cwd, env, settings))
  return roots
}

/**
 * 已识别 Agent 可发现的技能目录：Codex（含 `.system`）、OpenCode、Claude、
 * 共享 `.agents/.agent/skills` 与项目 `skills/`、Pi、Oh My Pi、DeepSeek Harness。
 * 项目级根在用户级之前，扫描顺序与后续按 id 读取正文保持一致。
 */
export function localSkillRoots(options: SkillScanOptions = {}): SkillFileRoot[] {
  const home = options.home ?? homedir()
  // 缺省不拿进程 cwd 当项目根：没有可信工作目录时只扫用户级固定根（渲染层不能指定路径）
  const cwd = options.cwd ?? ''
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const roots: SkillFileRoot[] = []
  const seen = new Set<string>()
  const add = (source: AgentSkillFileSource, dir: string, extra: Omit<SkillFileRoot, 'source' | 'dir'> = {}): void => {
    const key = `${source}\0${extra.idPrefix ?? ''}\0${resolve(dir)}`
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
    add('claude', join(resolve(cwd), '.claude', 'skills'), { scope: 'project', reserveNamePrefix: 'anthropic-skills' })
  }
  if (home !== '') {
    const claudeConfigEnv = envDir(env, 'CLAUDE_CONFIG_DIR')
    const claudeHome = claudeConfigEnv || join(home, '.claude')
    add('claude', join(claudeHome, 'skills'), { scope: 'user', reserveNamePrefix: 'anthropic-skills' })
    for (const extra of claudeExtraRoots(home, claudeHome, claudeConfigEnv !== '', cwd, env, platform)) {
      add('claude', extra.dir, {
        ...(extra.scope !== undefined ? { scope: extra.scope } : {}),
        ...(extra.single !== undefined ? { single: extra.single } : {}),
        ...(extra.nameFrom !== undefined ? { nameFrom: extra.nameFrom } : {}),
        ...(extra.namePrefix !== undefined ? { namePrefix: extra.namePrefix } : {}),
        ...(extra.idPrefix !== undefined ? { idPrefix: extra.idPrefix } : {}),
        ...(extra.fallbackName !== undefined ? { fallbackName: extra.fallbackName } : {}),
      })
    }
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
  for (const root of localSkillRoots(options)) {
    if (root.source !== source) continue
    const rootPrefix = root.idPrefix ?? ''
    let rootRel: string
    if (root.single === true) {
      if (rootPrefix === '' || rel !== rootPrefix) continue
      rootRel = ''
    } else if (rootPrefix !== '') {
      if (!rel.startsWith(`${rootPrefix}/`)) continue
      rootRel = rel.slice(rootPrefix.length + 1)
    } else {
      rootRel = rel
    }
    const fallbackName = root.fallbackName
      ?? (rootRel !== '' ? rootRel.split('/').pop() : rel.split('/').pop())
      ?? rel
    const meta = fs.readSkillMeta!(root.dir, rootRel)
    if (meta.kind === 'missing') continue
    if (meta.kind === 'unreadable') return { ok: false, error: 'unreadable' }
    const parsedMeta = parseSkillMetadata(meta.text, fallbackName, meta.hasBody)
    if (parsedMeta.name === '' || parsedMeta.description === '' || !parsedMeta.hasBody) {
      return { ok: false, error: 'unreadable' }
    }
    const read = fs.readSkillBody!(root.dir, rootRel)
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
