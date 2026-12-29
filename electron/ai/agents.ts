/**
 * **CLI Agent 主进程宿主**：解析可执行文件、受控 spawn、打开登录终端。
 *
 * 所有来自渲染层的字符串（手动命令、模型名）先做形状/白名单校验；argv 永远
 * 是固定数组，不拼 shell；笔记/提示通过 stdin 或单个 argv 传给 CLI，不执行。
 * 输出只留在内存里做状态判断，不回传渲染层，也不写日志。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep, win32 as pathWin32 } from 'node:path'
import { spawn } from 'node:child_process'
import {
  agentDefinition,
  type AgentAcpHandle,
  type AgentErrorCode,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../../src/core/ai/agents.ts'
import {
  ACP_CHILD_UPDATE_METHOD, acpChildSessionUpdateEvents, acpChildUpdateEvents, acpChildUpdateParams,
  acpUpdateEvents, releaseAcpToolLinks,
} from '../../src/core/ai/acp.ts'
import { acpInitializeParams, parseAcpHandshake, type AcpProtocolVersion } from '../../src/core/ai/acp-handshake.ts'
import { applyAiSubagentEvent, type AiSubagentInfo } from '../../src/core/ai/subagents.ts'
import type { AiStreamEvent } from '../../src/core/ai/stream.ts'
import {
  AcpCarryoverRegistry, type AcpCarryoverReleaseFilter, type AgentCarryoverContext,
  type AiLateSubagentMessage, type AiLateSubagentReason,
} from '../../src/core/ai/subagent-carryover.ts'
import type { CliAgentId } from '../../src/core/ai/config.ts'
import {
  acpInstanceFingerprint, emptyAcpCapabilities, normalizeAcpInstance, normalizeAcpRegistry, isAcpInstanceId,
  type AcpRegistryInstance,
} from '../../src/core/ai/acp-registry.ts'
import { acpNativeProviderInstance } from '../../src/core/ai/acp-route.ts'
import { probeAcpRegistryInstance, type AcpProbeResult } from '../../src/core/ai/acp-probe.ts'
import { createPausableBudgetTimer, type PausableBudgetTimer } from './budget-timer.ts'

const OUTPUT_CAP = 2 * 1024 * 1024

/** 活跃 CLI run 的可暂停预算表：key 由主进程按窗口 senderId + 渲染层 runId 生成 */
const activeRunBudgets = new Map<string, PausableBudgetTimer>()

/** 主进程与宿主共享的运行关联键（避免跨窗口/多会话碰撞；不含用户内容或密钥） */
export function agentRunBudgetKey(senderId: number, runId: string): string {
  return `${senderId}/${runId}`
}

/** 暂停指定 run 的执行预算；返回幂等的恢复函数，run 尚未登记或已收尾返回 null */
export function pauseAgentRunBudget(budgetKey: string): (() => void) | null {
  const budget = activeRunBudgets.get(budgetKey)
  if (!budget) return null
  const lease = budget.pause()
  let released = false
  return () => {
    if (released) return
    released = true
    lease.release()
  }
}

/**
 * 在等待用户期间冻结指定 run 的执行预算：等待的任一终局（回答/取消/超时/不可用/同步或异步异常）
 * 都经 finally 释放租约并恢复剩余预算；重复/迟到释放与 run 已收尾都安全。
 */
export function pauseAgentRunBudgetDuring<T>(budgetKey: string, wait: () => Promise<T>): Promise<T> {
  const release = pauseAgentRunBudget(budgetKey)
  let pending: Promise<T>
  try {
    pending = wait()
  } catch (err) {
    release?.()
    return Promise.reject(err)
  }
  return release ? pending.finally(release) : pending
}

const DISCOVERY_CACHE_TTL_MS = 60_000
const discoveryCache = new Map<string, { at: number; result: AgentRunResult }>()

function discoveryCacheKey(file: string, args: readonly string[]): string | null {
  if (args[0] === 'models') return `models\0${file}`
  if (args[0] === 'debug' && args[1] === 'models') return `codex-debug-models\0${file}`
  return null
}

const KNOWN_ENTRIES: Record<CliAgentId, readonly string[]> = {
  codex: ['@openai/codex/bin/codex.js'],
  claude: ['@anthropic-ai/claude-code/bin/claude.exe', '@anthropic-ai/claude-code/bin/claude'],
  opencode: ['@opencode/cli/bin/opencode.exe', '@opencode/cli/bin/opencode'],
  'deepseek-harness': ['@deepseek-ai/dsh/lib/bin.js'],
  pi: [],
  'oh-my-pi': [],
}

const CODEX_TARGETS: Record<string, { pkg: string; triple: string }> = {
  'win32-x64': { pkg: '@openai/codex-win32-x64', triple: 'x86_64-pc-windows-msvc' },
  'win32-arm64': { pkg: '@openai/codex-win32-arm64', triple: 'aarch64-pc-windows-msvc' },
  'darwin-x64': { pkg: '@openai/codex-darwin-x64', triple: 'x86_64-apple-darwin' },
  'darwin-arm64': { pkg: '@openai/codex-darwin-arm64', triple: 'aarch64-apple-darwin' },
  'linux-x64': { pkg: '@openai/codex-linux-x64', triple: 'x86_64-unknown-linux-musl' },
  'linux-arm64': { pkg: '@openai/codex-linux-arm64', triple: 'aarch64-unknown-linux-musl' },
}

/**
 * Codex 的 `bin/codex.js` 只是启动器：它会再 `spawn(codex.exe)` 且没有 `windowsHide`，
 * 从 GUI 主进程经 node 包装层拉起时会在 Windows 弹一个真控制台窗口。优先直接解析原生二进制，
 * 绕开这层 JS 包装（原生文件与启动器同包，布局见平台包 `vendor/<triple>/bin`）。
 */
function codexNativeUnderPackageRoot(packageRoot: string, platform: string, arch: string): string | undefined {
  const target = CODEX_TARGETS[`${platform}-${arch}`]
  if (!target) return undefined
  const bin = platform === 'win32' ? 'codex.exe' : 'codex'
  const pkgParts = target.pkg.split('/')
  for (const candidate of [
    join(packageRoot, 'node_modules', ...pkgParts, 'vendor', target.triple, 'bin', bin),
    join(packageRoot, 'vendor', target.triple, 'bin', bin),
  ]) {
    if (isFile(candidate)) return candidate
  }
  return undefined
}

function codexNativeFromWrapper(file: string, platform: string, arch: string): string | undefined {
  const normalized = pathWin32.resolve(file).replace(/\\/g, '/')
  const match = /^(.*\/@openai\/codex)\/bin\/codex\.js$/i.exec(normalized)
  if (!match?.[1]) return undefined
  return codexNativeUnderPackageRoot(match[1], platform, arch)
}

function findCodexBinary(
  env: Record<string, string | undefined>,
  platform: string,
  arch: string,
): string | undefined {
  const target = CODEX_TARGETS[`${platform}-${arch}`]
  if (!target) return undefined
  const bin = platform === 'win32' ? 'codex.exe' : 'codex'
  for (const root of npmRoots(env)) {
    const nested = codexNativeUnderPackageRoot(join(root, '@openai', 'codex'), platform, arch)
    if (nested) return nested
    const hoisted = join(root, ...target.pkg.split('/'), 'vendor', target.triple, 'bin', bin)
    if (isFile(hoisted)) return hoisted
  }
  return undefined
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isSafeOverride(v: string): boolean {
  const s = v.trim()
  if (s === '' || s.length > 1024) return false
  return !/[\u0000-\u001f\u007f]/.test(s)
}

function envPath(env: Record<string, string | undefined>): string {
  return env.PATH ?? env.Path ?? env.path ?? ''
}

function pathDirs(env: Record<string, string | undefined>): string[] {
  const dirs = envPath(env).split(delimiter).map((s) => s.trim()).filter(Boolean)
  if (env.APPDATA) dirs.unshift(join(env.APPDATA, 'npm'))
  return [...new Set(dirs)]
}

function findOnPath(name: string, env: Record<string, string | undefined>, platform: string): string | undefined {
  const exts = platform === 'win32' ? (extname(name) !== '' ? [''] : ['.exe', '.cmd', '.ps1', '.bat', '']) : ['']
  for (const dir of pathDirs(env)) {
    for (const ext of exts) {
      const candidate = join(dir, `${name}${ext}`)
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

function npmRoots(env: Record<string, string | undefined>): string[] {
  const roots: string[] = []
  if (env.APPDATA) roots.push(join(env.APPDATA, 'npm', 'node_modules'))
  if (env.LOCALAPPDATA) roots.push(join(env.LOCALAPPDATA, 'npm', 'node_modules'))
  if (env.npm_config_prefix) roots.push(join(env.npm_config_prefix, 'node_modules'))
  return [...new Set(roots)]
}

function findKnownEntry(
  id: CliAgentId,
  env: Record<string, string | undefined>,
  platform: string = process.platform,
  arch: string = process.arch,
): string | undefined {
  if (id === 'codex') {
    const native = findCodexBinary(env, platform, arch)
    if (native) return native
  }
  for (const root of npmRoots(env)) {
    for (const rel of KNOWN_ENTRIES[id]) {
      const candidate = join(root, ...rel.split('/'))
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Windows 的 npm / pnpm / winget 命令大多是 `.cmd`/`.ps1` 启动器：让它们进入
 * `cmd.exe`/`powershell` 包装会多一层控制台风险与引号歧义。读取启动器里指向的
 * 实际 `.exe`/`.js` 目标，解析成可直接 spawn 的入口；解析不到时保持原样。
 */
function unwrapWindowsShim(file: string): string {
  const ext = extname(file).toLowerCase()
  if (ext !== '.cmd' && ext !== '.bat' && ext !== '.ps1') return file
  try {
    if (!isFile(file) || statSync(file).size > 64 * 1024) return file
    const raw = readFileSync(file, 'utf8')
    const dir = dirname(file)
    const found: string[] = []
    for (const pattern of [
      /(?:%dp0%|%~dp0)[\\/]+([^"\r\n]+?\.(?:exe|mjs|cjs|js))(?=["'\s)]|$)/gi,
      /\$(?:basedir|PSScriptRoot)[\\/]+([^"\r\n]+?\.(?:exe|mjs|cjs|js))(?=["'\s)]|$)/gi,
    ]) {
      for (const match of raw.matchAll(pattern)) {
        const rel = match[1]?.trim()
        if (!rel) continue
        // 启动器里的相对路径总用 Windows 分隔符写；按宿主路径规则落回文件系统，跨平台测试与 Windows 运行读的是同一份文件
        const target = resolve(dir, rel.replace(/\\/g, '/'))
        if (isFile(target) && !found.includes(target)) found.push(target)
      }
    }
    const npxCli = found.find((candidate) => basename(candidate).toLowerCase() === 'npx-cli.js')
    if (npxCli) return npxCli
    return found.find((candidate) => candidate.toLowerCase().endsWith('.exe')) ?? found[0] ?? file
  } catch {
    return file
  }
}

function finalizeResolved(
  id: CliAgentId,
  command: string,
  candidate: string,
  env: Record<string, string | undefined>,
  platform: string,
  arch: string,
): string {
  if (platform !== 'win32') return candidate
  const ext = extname(candidate).toLowerCase()
  if (ext !== '.cmd' && ext !== '.bat' && ext !== '.ps1') {
    return codexNativeFromWrapper(candidate, platform, arch) ?? candidate
  }
  const dir = dirname(candidate).toLowerCase()
  const inNpmBin = pathDirs(env).some((entry) => entry.toLowerCase() === dir)
  if (inNpmBin && basename(candidate, extname(candidate)).toLowerCase() === command.toLowerCase()) {
    const known = findKnownEntry(id, env, platform, arch)
    if (known) return known
  }
  const unwrapped = unwrapWindowsShim(candidate)
  return codexNativeFromWrapper(unwrapped, platform, arch) ?? unwrapped
}

/** 解析当前平台的 CLI 入口；导出供测试验证原生入口优先与 Windows 启动器解包 */
export function resolveExecutable(
  id: CliAgentId,
  command: string,
  override: string | undefined,
  env: Record<string, string | undefined>,
  platform: string,
  arch = process.arch,
): string | undefined {
  if (override !== undefined) {
    const value = override.trim()
    if (!isSafeOverride(value)) return undefined
    if (isAbsolute(value) || /[\\/]/.test(value)) {
      return isFile(value) ? finalizeResolved(id, command, value, env, platform, arch) : undefined
    }
    const found = findOnPath(value, env, platform)
    if (found) return finalizeResolved(id, command, found, env, platform, arch)
    return findKnownEntry(id, env, platform, arch)
  }
  const known = findKnownEntry(id, env, platform, arch)
  if (known) return known
  const found = findOnPath(command, env, platform)
  return found ? finalizeResolved(id, command, found, env, platform, arch) : undefined
}

function codexManagedEnv(file: string, env: Record<string, string | undefined>): Record<string, string | undefined> {
  const normalized = file.replace(/\\/g, '/')
  const match = /^(.*\/@openai\/codex)\/(?:node_modules\/@openai\/codex-[^/]+\/)?vendor\/[^/]+\/bin\/codex(?:\.exe)?$/i.exec(normalized)
  if (!match) return env
  const packageRoot = match[1]
  if (!packageRoot) return env
  return {
    ...env,
    ...(env.CODEX_MANAGED_PACKAGE_ROOT ? {} : { CODEX_MANAGED_PACKAGE_ROOT: packageRoot }),
    ...(env.CODEX_MANAGED_BY_NPM || env.CODEX_MANAGED_BY_PNPM || env.CODEX_MANAGED_BY_BUN || env.CODEX_MANAGED_BY_VITE_PLUS
      ? {}
      : { CODEX_MANAGED_BY_NPM: '1' }),
  }
}

function nodeScriptSpec(file: string, args: readonly string[], env: Record<string, string | undefined>): { exe: string; argv: string[]; env: Record<string, string | undefined> } {
  const isElectron = typeof process.versions.electron === 'string'
  return {
    exe: process.execPath,
    argv: [file, ...args],
    env: { ...env, ...(isElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
  }
}

export function buildAgentSpawnSpec(
  file: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  platform: string,
): { exe: string; argv: string[]; env: Record<string, string | undefined> } | { error: 'spawn' | 'bad-args' } {
  const ext = extname(file).toLowerCase()
  const spawnEnv = codexManagedEnv(file, env)
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return nodeScriptSpec(file, args, spawnEnv)
  // Windows 启动器必须由 resolveExecutable 解包为实际 .exe/.js；跑不到目标时不进 cmd/PowerShell 包装
  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat' || ext === '.ps1')) {
    return { error: 'spawn' }
  }
  if (ext === '.ps1') return { error: 'spawn' }
  return { exe: file, argv: [...args], env: spawnEnv }
}

/** 非登录子进程统一使用的隐藏窗口选项；只有用户显式点“登录”才走 openTerminal */
export function hiddenSpawnOptions(
  env: Record<string, string | undefined>,
  hasInput: boolean,
  cwd?: string,
): {
  shell: false
  windowsHide: true
  detached: false
  cwd?: string
  env: NodeJS.ProcessEnv
  stdio: ['pipe' | 'ignore', 'pipe', 'pipe']
  windowsVerbatimArguments: boolean
} {
  return {
    shell: false,
    windowsHide: true,
    detached: false,
    ...(cwd !== undefined ? { cwd } : {}),
    env: { ...process.env, ...env } as NodeJS.ProcessEnv,
    stdio: [hasInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    windowsVerbatimArguments: false,
  }
}

/** 子进程时限只做下限保护；上限由调用方按任务类型给出（发现/对话不同），不在这里硬钳制 */
export function processTimeoutMs(timeoutMs: number): number {
  return Number.isFinite(timeoutMs) ? Math.max(1000, Math.floor(timeoutMs)) : 1000
}

function spawnProcessHandle(
  file: string,
  args: readonly string[],
  opts: AgentRunOptions,
  baseEnv: Record<string, string | undefined>,
  platform: string,
  interactive: boolean,
  hardKillOnClose = false,
): { write: (text: string) => void; close: () => void; result: Promise<AgentRunResult>; waitForClose: () => Promise<void> } {
  const cacheKey = interactive ? null : discoveryCacheKey(file, args)
  if (cacheKey !== null && opts.force !== true) {
    const cached = discoveryCache.get(cacheKey)
    if (cached !== undefined && Date.now() - cached.at < DISCOVERY_CACHE_TTL_MS) {
      return {
        write: () => {},
        close: () => {},
        result: Promise.resolve({ ...cached.result }),
        waitForClose: () => Promise.resolve(),
      }
    }
  }
  let write = (_text: string): void => {}
  let close = (): void => {}
  let resolveProcessExit!: () => void
  const processExit = new Promise<void>((resolve) => { resolveProcessExit = resolve })
  const result = new Promise<AgentRunResult>((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let child: ReturnType<typeof spawn> | null = null
    let budget: PausableBudgetTimer | null = null
    let exitTimer: ReturnType<typeof setTimeout> | null = null
    let stdoutDecoder: StringDecoder | null = null
    const rawBudgetKey = typeof opts.budgetKey === 'string' ? opts.budgetKey : ''
    const budgetKey =
      rawBudgetKey !== '' && rawBudgetKey.length <= 320 && !/[\u0000-\u001f\u007f]/.test(rawBudgetKey)
        ? rawBudgetKey
        : null
    const pushStdout = (text: string): void => {
      if (settled || text === '') return
      if (stdout.length < OUTPUT_CAP) stdout += text.slice(0, OUTPUT_CAP - stdout.length)
      if (opts.onStdout) {
        try {
          opts.onStdout(text)
        } catch {
          /* 渲染层流消费者失败不拖垮子进程收集 */
        }
      }
    }
    const flushStdoutDecoder = (): void => {
      if (!stdoutDecoder) return
      const rest = stdoutDecoder.end()
      stdoutDecoder = null
      pushStdout(rest)
    }
    const finish = (initial: AgentRunResult): void => {
      if (settled) return
      settled = true
      if (child === null) resolveProcessExit()
      if (exitTimer !== null) clearTimeout(exitTimer)
      exitTimer = null
      let result = initial
      if (budget !== null) {
        const active = budget
        budget = null
        const waited = active.wasPaused()
        if (budgetKey !== null && activeRunBudgets.get(budgetKey) === active) activeRunBudgets.delete(budgetKey)
        active.dispose()
        if (waited) {
          result = { ...result, waited: true, waitedMs: Math.max(0, Math.trunc(active.waitedMs())) }
        }
      }
      opts.signal?.removeEventListener('abort', onAbort)
      if (cacheKey !== null && result.ok && !result.error) {
        discoveryCache.set(cacheKey, { at: Date.now(), result: { ...result } })
      }
      resolve(result)
    }
    const killChild = (): void => {
      if (!child) return
      // Windows 下 CLI 常再拉起工具子进程；taskkill /T 尽力清掉进程树，失败仍回退直接 kill
      if (platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
        try {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
            shell: false,
          })
          killer.once('error', () => undefined)
          killer.unref()
        } catch {
          /* ignore */
        }
      }
      try {
        child.kill(hardKillOnClose ? 'SIGKILL' : undefined)
      } catch {
        /* ignore */
      }
    }
    const onAbort = (): void => {
      aborted = true
      killChild()
      finish({ ok: false, code: null, stdout, stderr, error: 'aborted' })
    }
    if (opts.signal?.aborted) {
      finish({ ok: false, code: null, stdout: '', stderr: '', error: 'aborted' })
      return
    }
    const spec = buildAgentSpawnSpec(file, args, opts.env ? { ...baseEnv, ...opts.env } : baseEnv, platform)
    if ('error' in spec) {
      finish({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' })
      return
    }
    try {
      child = spawn(spec.exe, spec.argv, hiddenSpawnOptions(spec.env, interactive || opts.input !== undefined, opts.cwd))
    } catch {
      finish({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' })
      return
    }
    write = (text: string): void => {
      if (settled) return
      try {
        child?.stdin?.write(text)
      } catch {
        /* ignore */
      }
    }
    close = (): void => {
      if (settled) return
      killChild()
    }
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined)
      child.stdin.end(opts.input)
    }
    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return
      if (typeof chunk === 'string') {
        pushStdout(chunk)
        return
      }
      stdoutDecoder ??= new StringDecoder('utf8')
      pushStdout(stdoutDecoder.write(chunk))
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled) return
      if (stderr.length < OUTPUT_CAP) stderr += String(chunk).slice(0, OUTPUT_CAP - stderr.length)
    })
    child.once('error', () => {
      if (settled) return
      if (child?.pid === undefined) resolveProcessExit()
      flushStdoutDecoder()
      finish({
        ok: false,
        code: null,
        stdout,
        stderr,
        error: timedOut ? 'timeout' : aborted ? 'aborted' : 'spawn',
      })
    })
    child.once('exit', (code) => {
      resolveProcessExit()
      if (settled) return
      // 进程已退出但后代仍占着 stdout 管道时不等 close 拖到超时：短暂排空后按退出码收尾
      exitTimer = setTimeout(() => {
        exitTimer = null
        if (settled) return
        flushStdoutDecoder()
        try {
          child?.stdout?.destroy()
        } catch {
          /* ignore */
        }
        try {
          child?.stderr?.destroy()
        } catch {
          /* ignore */
        }
        finish({
          ok: code === 0 && !timedOut && !aborted,
          code,
          stdout,
          stderr,
          ...(timedOut ? { error: 'timeout' as const } : aborted ? { error: 'aborted' as const } : {}),
        })
      }, 500)
      exitTimer.unref?.()
    })
    child.once('close', (code) => {
      resolveProcessExit()
      if (settled) return
      if (exitTimer !== null) {
        clearTimeout(exitTimer)
        exitTimer = null
      }
      flushStdoutDecoder()
      finish({
        ok: code === 0 && !timedOut && !aborted,
        code,
        stdout,
        stderr,
        ...(timedOut ? { error: 'timeout' as const } : aborted ? { error: 'aborted' as const } : {}),
      })
    })
    budget = createPausableBudgetTimer(processTimeoutMs(opts.timeoutMs), () => {
      timedOut = true
      killChild()
      finish({ ok: false, code: null, stdout, stderr, error: 'timeout' })
    })
    if (budgetKey !== null) activeRunBudgets.set(budgetKey, budget)
    opts.signal?.addEventListener('abort', onAbort, { once: true })
  })
  return {
    write: (text: string) => write(text),
    close: () => close(),
    result,
    waitForClose: () => processExit,
  }
}

function runProcess(
  file: string,
  args: readonly string[],
  opts: AgentRunOptions,
  baseEnv: Record<string, string | undefined>,
  platform: string,
): Promise<AgentRunResult> {
  return spawnProcessHandle(file, args, opts, baseEnv, platform, false).result
}

/* ------------------------------------------------------------ OpenCode ACP 常驻工作池 */

type AcpRawHandle = { write: (text: string) => void; close: () => void; result: Promise<AgentRunResult> }

interface AcpWorkerPendingInternal {
  kind: 'internal'
  resolve: (msg: Record<string, unknown>) => void
}
interface AcpWorkerPendingChannel {
  kind: 'channel'
  channel: AcpPoolChannel
  localId: number | string
}
type AcpWorkerPending = AcpWorkerPendingInternal | AcpWorkerPendingChannel

interface AcpPoolChannel {
  worker: AcpWorker | null
  sessionIds: Set<string>
  childSessionIds: Set<string>
  rootSessionId: string | null
  /** 本通道已观察到的子代理（父轮正常完成时用于登记 carryover 目标） */
  subagents: AiSubagentInfo[]
  pendingPermissionIds: Map<string, number | string>
  carryover: AgentCarryoverContext | null
  deliver: (line: string) => void
  settled: boolean
  failOnExit: (result: AgentRunResult) => void
}

type AcpWorkerRetention = 'pool' | 'carryover'

interface AcpPoolScope {
  key: string
  providerInstance: string | null
  retention: AcpWorkerRetention
}

interface AcpWorker {
  file: string
  args: readonly string[]
  scopeKey: string
  providerInstance: string | null
  retention: AcpWorkerRetention
  requestedProtocolVersion: AcpProtocolVersion
  revoked: boolean
  cwd: string
  envKey: string
  raw: AcpRawHandle
  pending: Map<number, AcpWorkerPending>
  nextId: number
  lineBuf: string
  initResult: Record<string, unknown> | null
  state: 'starting' | 'idle' | 'leased' | 'dead'
  reserved: boolean
  channel: AcpPoolChannel | null
  ready: Promise<void>
  disposed: boolean
}

const acpPool: AcpWorker[] = []
const acpCarryoverRegistry = new AcpCarryoverRegistry()
const acpLateListeners = new Set<(message: AiLateSubagentMessage) => void>()

/** 主进程订阅迟到子代理事件（按 owner sender 路由回窗口）；返回取消订阅函数 */
export function onAcpLateSubagent(listener: (message: AiLateSubagentMessage) => void): () => void {
  acpLateListeners.add(listener)
  return () => { acpLateListeners.delete(listener) }
}

function emitAcpLate(messages: readonly AiLateSubagentMessage[]): void {
  if (messages.length === 0) return
  for (const message of messages) {
    for (const listener of [...acpLateListeners]) {
      try {
        listener(message)
      } catch {
        /* 消费失败不影响 ACP 池 */
      }
    }
  }
}

function acpWorkerKey(worker: Pick<AcpWorker, 'scopeKey' | 'file' | 'args' | 'cwd' | 'envKey' | 'requestedProtocolVersion'>): string {
  return createHash('sha256')
    .update(JSON.stringify([worker.scopeKey, worker.file, worker.args, worker.cwd, worker.envKey, worker.requestedProtocolVersion]))
    .digest('hex')
}

/** 释放 carryover 订阅：用户停止/删会话/换库/窗口退出/权限变更；只发 released，不发 wake。 */
export function releaseAcpCarryovers(
  filter: AcpCarryoverReleaseFilter = {},
  reason: AiLateSubagentReason = 'released',
): void {
  emitAcpLate(acpCarryoverRegistry.releaseWhere(filter, reason))
  pruneIdleAcpWorkers()
}

function acpRevokeProviderInstance(providerInstance: string): void {
  releaseAcpCarryovers({ providerInstance }, 'released')
  for (const worker of [...acpPool]) {
    if (worker.providerInstance !== providerInstance) continue
    worker.revoked = true
    if (worker.channel === null && !worker.reserved) acpWorkerDispose(worker)
  }
}

function pruneIdleAcpWorkers(): void {
  for (const worker of [...acpPool]) {
    if (worker.disposed || worker.state !== 'idle' || worker.channel !== null || worker.reserved) continue
    if (worker.retention === 'carryover'
      && (worker.revoked || !acpCarryoverRegistry.hasActive({ workerKey: acpWorkerKey(worker) }))) {
      acpWorkerDispose(worker)
    }
  }
  const idle = acpPool.filter(worker =>
    worker.retention === 'pool' && !worker.revoked
    && !worker.disposed && worker.state === 'idle' && worker.channel === null && !worker.reserved
    && !acpCarryoverRegistry.hasActive({ workerKey: acpWorkerKey(worker) }))
  while (idle.length > 2) {
    const worker = idle.shift()
    if (worker) acpWorkerDispose(worker)
  }
}

function acpTrackSubagents(channel: AcpPoolChannel, events: readonly AiStreamEvent[]): void {
  for (const event of events) {
    if (event.type !== 'subagent') continue
    channel.childSessionIds.add(event.id)
    channel.subagents = applyAiSubagentEvent(channel.subagents, event)
  }
}

function acpTrackChannelNotification(channel: AcpPoolChannel, msg: Record<string, unknown>): void {
  const method = typeof msg.method === 'string' ? msg.method : ''
  if (method === 'session/update') {
    const params = acpRecord(msg.params)
    const sid = params && typeof params.sessionId === 'string' ? params.sessionId : ''
    if (sid === '') return
    if (channel.sessionIds.has(sid)) {
      acpTrackSubagents(channel, acpUpdateEvents(params?.update, () => 'acp-track-tool', sid))
      return
    }
    if (channel.childSessionIds.has(sid)) {
      const child = channel.subagents.find(item => item.id === sid)
      acpTrackSubagents(channel, acpChildSessionUpdateEvents(sid, child?.name, params?.update))
    }
    return
  }
  if (method === ACP_CHILD_UPDATE_METHOD) {
    const child = acpChildUpdateParams(msg.params)
    if (!child || !channel.sessionIds.has(child.rootSessionId)) return
    channel.childSessionIds.add(child.childSessionId)
    acpTrackSubagents(channel, acpChildUpdateEvents(msg.params))
  }
}

function acpReleaseSupersededCarryover(
  channel: AcpPoolChannel,
  worker: AcpWorker,
  rootSessionId: string,
): void {
  if (channel.carryover === null || rootSessionId === '') return
  const released = acpCarryoverRegistry.releaseWhere({
    workerKey: acpWorkerKey(worker),
    rootSessionId,
  }, 'superseded')
  if (released.length > 0) emitAcpLate(released)
}

function acpRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function acpSendRaw(worker: AcpWorker, msg: unknown): void {
  if (worker.disposed || worker.state === 'dead') return
  try {
    worker.raw.write(`${JSON.stringify(msg)}\n`)
  } catch {
    /* 子进程收尾中写入失败不抛 */
  }
}

export type AcpRpcId = number | string

function acpRpcId(value: unknown): AcpRpcId | null {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? value : null
}

function acpRpcIdKey(id: AcpRpcId): string {
  return `${typeof id}:${String(id)}`
}

export function acpClaimPermissionRequest(
  paramsRaw: unknown,
  id: AcpRpcId,
  sessionIds: ReadonlySet<string>,
  childSessionIds: ReadonlySet<string>,
  subagentIds: readonly string[],
  pending: Map<string, AcpRpcId>,
): boolean {
  const params = acpRecord(paramsRaw)
  const sid = params && typeof params.sessionId === 'string' ? params.sessionId.trim() : ''
  if (sid === '' || (!sessionIds.has(sid) && !childSessionIds.has(sid) && !subagentIds.includes(sid))) return false
  const key = acpRpcIdKey(id)
  if (pending.has(key)) return false
  pending.set(key, id)
  return true
}

export function acpTakePermissionReply(msg: Record<string, unknown>, pending: Map<string, AcpRpcId>): boolean {
  const id = acpRpcId(msg.id)
  if (id === null || (!Object.hasOwn(msg, 'result') && !Object.hasOwn(msg, 'error'))) return false
  return pending.delete(acpRpcIdKey(id))
}

export function acpTakePermissionCancel(msg: Record<string, unknown>, pending: Map<string, AcpRpcId>): boolean {
  const requestId = acpRpcId(acpRecord(msg.params)?.requestId)
  return requestId !== null && pending.delete(acpRpcIdKey(requestId))
}

function acpCancelPermission(worker: AcpWorker, channel: AcpPoolChannel): void {
  for (const id of channel.pendingPermissionIds.values()) {
    acpSendRaw(worker, { jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } })
  }
  channel.pendingPermissionIds.clear()
}

function acpWorkerRemove(worker: AcpWorker): void {
  const index = acpPool.indexOf(worker)
  if (index >= 0) acpPool.splice(index, 1)
}

function acpWorkerCall(worker: AcpWorker, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    if (worker.disposed || worker.state === 'dead') {
      resolve({ jsonrpc: '2.0', error: { code: -32000, message: 'process exited' } })
      return
    }
    const id = worker.nextId++
    worker.pending.set(id, { kind: 'internal', resolve })
    acpSendRaw(worker, { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
  })
}

function acpWorkerDispose(worker: AcpWorker): void {
  if (worker.disposed) return
  const workerKey = acpWorkerKey(worker)
  if (worker.channel) acpCancelPermission(worker, worker.channel)
  worker.disposed = true
  if (worker.state !== 'dead') worker.state = 'dead'
  worker.channel = null
  acpWorkerRemove(worker)
  emitAcpLate(acpCarryoverRegistry.releaseWhere({ workerKey }, 'released'))
  for (const [id, entry] of [...worker.pending]) {
    if (entry.kind === 'internal') {
      worker.pending.delete(id)
      entry.resolve({ jsonrpc: '2.0', error: { code: -32000, message: 'process exited' } })
    } else {
      worker.pending.delete(id)
    }
  }
  try {
    worker.raw.close()
  } catch {
    /* ignore */
  }
}

export interface AcpNotificationChannel {
  sessionIds: Set<string>
  /** 本通道根会话已声明的子代理会话 id；仅这些子会话可直推 session/update */
  childSessionIds?: ReadonlySet<string>
  settled: boolean
  deliver: (line: string) => void
}

/**
 * 决定一条 agent→client 的会话通知能否投递给通道：`session/update` 只认本通道
 * 已证实的父会话 sid 或其已声明的子会话 sid；`opencode/session/child_update`
 * 只认 rootSessionId 属于本通道已证实父会话的子会话。未知 sid / 他父会话子事件一律不返回。
 */
export function routeAcpChannelNotification(msg: Record<string, unknown>, channel: AcpNotificationChannel): string | null {
  if (channel.settled) return null
  const method = typeof msg.method === 'string' ? msg.method : ''
  if (method === 'session/update') {
    const params = acpRecord(msg.params)
    const sid = params && typeof params.sessionId === 'string' ? params.sessionId : ''
    if (sid === '') return null
    if (!channel.sessionIds.has(sid) && channel.childSessionIds?.has(sid) !== true) return null
    return `${JSON.stringify(msg)}\n`
  }
  if (method === ACP_CHILD_UPDATE_METHOD) {
    const child = acpChildUpdateParams(msg.params)
    if (!child || !channel.sessionIds.has(child.rootSessionId)) return null
    return `${JSON.stringify(msg)}\n`
  }
  return null
}

function acpWorkerLine(worker: AcpWorker, line: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return
  }
  const msg = acpRecord(parsed)
  if (!msg) return
  const method = typeof msg.method === 'string' ? msg.method : ''
  const id = acpRpcId(msg.id)
  if (method === '') {
    if (typeof id !== 'number') return
    const entry = worker.pending.get(id)
    if (!entry) return
    worker.pending.delete(id)
    if (entry.kind === 'internal') {
      entry.resolve(msg)
      return
    }
    const channel = entry.channel
    const result = acpRecord(msg.result)
    if (result && typeof result.sessionId === 'string' && result.sessionId !== '') {
      channel.sessionIds.add(result.sessionId)
      if (channel.rootSessionId === null) {
        channel.rootSessionId = result.sessionId
        acpReleaseSupersededCarryover(channel, worker, result.sessionId)
      }
    }
    if (!channel.settled) channel.deliver(`${JSON.stringify({ ...msg, id: entry.localId })}\n`)
    return
  }
  if (method === 'session/update' || method === ACP_CHILD_UPDATE_METHOD) {
    const channel = worker.channel
    if (channel && !channel.settled) {
      const forwarded = routeAcpChannelNotification(msg, channel)
      if (forwarded !== null) {
        acpTrackChannelNotification(channel, msg)
        channel.deliver(forwarded)
        return
      }
    }
    const late = acpCarryoverRegistry.handleNotification(acpWorkerKey(worker), msg)
    if (late.length > 0) {
      emitAcpLate(late)
      pruneIdleAcpWorkers()
    }
    return
  }
  if (method === 'session/request_permission') {
    if (id === null) return
    const channel = worker.channel
    const claimed = channel !== null && !channel.settled
      && acpClaimPermissionRequest(
        msg.params,
        id,
        channel.sessionIds,
        channel.childSessionIds,
        channel.subagents.map(item => item.id),
        channel.pendingPermissionIds,
      )
    if (!claimed || !channel) {
      acpSendRaw(worker, { jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } })
      return
    }
    channel.deliver(`${JSON.stringify(msg)}\n`)
    return
  }
  if (method === '$/cancel_request') {
    const channel = worker.channel
    if (!channel || channel.settled || !acpTakePermissionCancel(msg, channel.pendingPermissionIds)) return
    acpSendRaw(worker, { jsonrpc: '2.0', id: acpRecord(msg.params)?.requestId, result: { outcome: { outcome: 'cancelled' } } })
    channel.deliver(`${JSON.stringify(msg)}\n`)
    return
  }
  if (id !== null) {
    acpSendRaw(worker, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
  }
}

function acpWorkerFeed(worker: AcpWorker, chunk: string): void {
  if (worker.disposed || worker.state === 'dead' || chunk === '') return
  worker.lineBuf += chunk
  for (;;) {
    const nl = worker.lineBuf.indexOf('\n')
    if (nl < 0) break
    const line = worker.lineBuf.slice(0, nl).replace(/\r$/, '')
    worker.lineBuf = worker.lineBuf.slice(nl + 1)
    if (line.trim() !== '') acpWorkerLine(worker, line)
  }
}

function acpWorkerExit(worker: AcpWorker, exit: AgentRunResult): void {
  const workerKey = acpWorkerKey(worker)
  const channel = worker.channel
  worker.channel = null
  channel?.pendingPermissionIds.clear()
  worker.state = 'dead'
  worker.disposed = true
  acpWorkerRemove(worker)
  // 进程已死不可伪造终态：只释放订阅并告知渲染层，不补造完成/wake
  emitAcpLate(acpCarryoverRegistry.releaseWhere({ workerKey }, 'process-exited'))
  for (const [id, entry] of [...worker.pending]) {
    worker.pending.delete(id)
    if (entry.kind === 'internal') {
      entry.resolve({ jsonrpc: '2.0', error: { code: -32000, message: exit.stderr.trim() || 'process exited' } })
    }
  }
  if (channel && !channel.settled) channel.failOnExit(exit)
}

function acpWorkerEnvKey(
  retention: AcpWorkerRetention,
  file: string,
  cwd: string,
  envConfig: Record<string, string> | undefined,
  baseEnv: Record<string, string | undefined>,
): string {
  // 运行期指纹只住内存：区分提供方实例+cwd+env/权限，不落盘、不携带明文密钥。
  // 自定义实例不纳入 OpenCode 的 OPENCODE_CONFIG_CONTENT，避免混用其配置/权限/凭据。
  const payload = retention === 'pool'
    ? { file, cwd, env: envConfig ?? {}, baseConfig: baseEnv.OPENCODE_CONFIG_CONTENT ?? null }
    : { file, cwd, env: envConfig ?? {} }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

function spawnAcpWorker(
  file: string,
  args: readonly string[],
  protocolVersion: AcpProtocolVersion,
  envConfig: Record<string, string> | undefined,
  baseEnv: Record<string, string | undefined>,
  platform: string,
  cwd: string,
  scope: AcpPoolScope,
): AcpWorker {
  let worker: AcpWorker | null = null
  const raw = spawnProcessHandle(file, args, {
    timeoutMs: 2_147_483_647,
    ...(envConfig !== undefined ? { env: envConfig } : {}),
    cwd,
    onStdout: (chunk) => {
      if (worker) acpWorkerFeed(worker, chunk)
    },
  }, baseEnv, platform, true)
  const self: AcpWorker = {
    file,
    args: [...args],
    scopeKey: scope.key,
    providerInstance: scope.providerInstance,
    retention: scope.retention,
    requestedProtocolVersion: protocolVersion,
    revoked: false,
    cwd,
    envKey: acpWorkerEnvKey(scope.retention, file, cwd, envConfig, baseEnv),
    raw,
    pending: new Map(),
    nextId: 1,
    lineBuf: '',
    initResult: null,
    state: 'starting',
    reserved: false,
    channel: null,
    ready: Promise.resolve(),
    disposed: false,
  }
  worker = self
  self.ready = (async () => {
    const init = await acpWorkerCall(self, 'initialize', acpInitializeParams(protocolVersion))
    const handshake = init.error !== undefined ? null : parseAcpHandshake(init.result, protocolVersion)
    if (!handshake?.ok) throw new Error('acp initialize failed')
    const initResult = acpRecord(init.result)
    if (!initResult) throw new Error('acp initialize failed')
    self.initResult = initResult
    // 不在这里预建 session/new：那会在默认原生存储里偷偷留下用户没发过的会话。
    if (!self.disposed && self.state === 'starting') self.state = 'idle'
  })().catch((error: unknown) => {
    acpWorkerDispose(self)
    throw error
  })
  self.ready.catch(() => {})
  raw.result.then((exit) => acpWorkerExit(self, exit), () => {
    acpWorkerExit(self, { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' })
  })
  acpPool.push(self)
  return self
}

async function acquireAcpWorker(
  file: string,
  args: readonly string[],
  protocolVersion: AcpProtocolVersion,
  envConfig: Record<string, string> | undefined,
  baseEnv: Record<string, string | undefined>,
  platform: string,
  cwd: string,
  scope: AcpPoolScope,
): Promise<AcpWorker> {
  const envKey = acpWorkerEnvKey(scope.retention, file, cwd, envConfig, baseEnv)
  const wantedKey = acpWorkerKey({ scopeKey: scope.key, file, args, cwd, envKey, requestedProtocolVersion: protocolVersion })
  for (const candidate of acpPool) {
    if (candidate.requestedProtocolVersion !== protocolVersion || acpWorkerKey(candidate) !== wantedKey) continue
    if (candidate.disposed || candidate.revoked || candidate.channel !== null || candidate.reserved) continue
    if (candidate.state !== 'idle' && candidate.state !== 'starting') continue
    candidate.reserved = true
    try {
      await candidate.ready
      if (candidate.disposed || candidate.revoked) throw new Error('acp worker disposed')
      candidate.state = 'leased'
      return candidate
    } catch {
      candidate.reserved = false
      if (!candidate.disposed) acpWorkerDispose(candidate)
    }
  }
  const created = spawnAcpWorker(file, args, protocolVersion, envConfig, baseEnv, platform, cwd, scope)
  created.reserved = true
  try {
    await created.ready
    if (created.disposed || created.revoked) throw new Error('acp worker disposed')
    created.state = 'leased'
    return created
  } catch (error) {
    created.reserved = false
    if (!created.disposed) acpWorkerDispose(created)
    throw error
  }
}

function releaseAcpWorker(worker: AcpWorker): void {
  if (worker.channel) acpCancelPermission(worker, worker.channel)
  worker.channel = null
  worker.reserved = false
  for (const [id, entry] of [...worker.pending]) {
    if (entry.kind === 'channel') worker.pending.delete(id)
  }
  if (worker.disposed || worker.state === 'dead') return
  worker.state = 'idle'
  const key = acpWorkerKey(worker)
  if (worker.revoked || (worker.retention === 'carryover'
    && !acpCarryoverRegistry.hasActive({ workerKey: key }))) {
    acpWorkerDispose(worker)
    return
  }
  if (worker.retention === 'carryover') return
  let idle = 0
  for (const item of [...acpPool]) {
    if (item === worker || item.retention !== 'pool' || item.disposed || item.channel !== null
      || item.reserved || item.state !== 'idle') continue
    idle += 1
  }
  if (idle >= 2 && !acpCarryoverRegistry.hasActive({ workerKey: key })) {
    acpWorkerDispose(worker)
  }
}

function runPooledAcp(
  file: string,
  args: readonly string[],
  opts: AgentRunOptions,
  baseEnv: Record<string, string | undefined>,
  platform: string,
  scope: AcpPoolScope,
): AgentAcpHandle {
  let resolveResult!: (res: AgentRunResult) => void
  const result = new Promise<AgentRunResult>((resolve) => { resolveResult = resolve })
  let settled = false
  let worker: AcpWorker | null = null
  let writeBuf = ''
  const queued: Record<string, unknown>[] = []
  const rawBudgetKey = typeof opts.budgetKey === 'string' ? opts.budgetKey : ''
  const budgetKey = rawBudgetKey !== '' && rawBudgetKey.length <= 320 && !/[\u0000-\u001f\u007f]/.test(rawBudgetKey)
    ? rawBudgetKey
    : null
  const channel: AcpPoolChannel = {
    worker: null,
    sessionIds: new Set(),
    childSessionIds: new Set(),
    rootSessionId: null,
    subagents: [],
    pendingPermissionIds: new Map(),
    carryover: opts.carryover ?? null,
    deliver: (line) => {
      if (settled) return
      try {
        opts.onStdout?.(line)
      } catch {
        /* 消费失败不影响宿主 */
      }
    },
    settled: false,
    failOnExit: (exit) => finish(exit, 'discard'),
  }
  let budget: PausableBudgetTimer | null = null
  const finish = (initial: AgentRunResult, disposition: 'discard' | 'reuse' | 'completed'): void => {
    if (settled) return
    settled = true
    channel.settled = true
    opts.signal?.removeEventListener('abort', onAbort)
    const active = budget
    budget = null
    if (active) {
      const waited = active.wasPaused()
      const waitedMs = Math.max(0, Math.trunc(active.waitedMs()))
      if (budgetKey !== null && activeRunBudgets.get(budgetKey) === active) activeRunBudgets.delete(budgetKey)
      active.dispose()
      if (waited) initial = { ...initial, waited: true, waitedMs }
    }
    resolveResult(initial)
    const current = worker
    worker = null
    channel.worker = null
    if (!current) return
    const rootSessionId = channel.rootSessionId
    if (
      disposition === 'completed' && !opts.signal?.aborted
      && !current.revoked && channel.carryover !== null && rootSessionId !== null
      && channel.subagents.some(item => item.status === 'running')
    ) {
      acpCarryoverRegistry.register({
        workerKey: acpWorkerKey(current),
        target: channel.carryover,
        rootSessionId,
        subagents: channel.subagents,
      })
    }
    if (
      rootSessionId !== null && rootSessionId !== ''
      && !acpCarryoverRegistry.hasActive({ rootSessionId })
    ) {
      releaseAcpToolLinks(rootSessionId)
    }
    if (disposition !== 'discard') {
      releaseAcpWorker(current)
      pruneIdleAcpWorkers()
    } else {
      acpWorkerDispose(current)
    }
  }
  const onAbort = (): void => {
    finish({ ok: false, code: null, stdout: '', stderr: '', error: 'aborted' }, 'discard')
  }
  const processClientMessage = (msg: Record<string, unknown>): void => {
    const method = typeof msg.method === 'string' ? msg.method : ''
    const id = acpRpcId(msg.id)
    if (method === '') {
      const current = worker
      if (!current || current.channel !== channel || channel.settled || !acpTakePermissionReply(msg, channel.pendingPermissionIds)) return
      acpSendRaw(current, msg)
      return
    }
    if (id === null) return
    if (method === 'initialize') {
      if (!worker) {
        queued.push(msg)
        return
      }
      const init = worker.initResult
      if (init) channel.deliver(`${JSON.stringify({ jsonrpc: '2.0', id, result: init })}\n`)
      return
    }
    const current = worker
    if (!current) {
      queued.push(msg)
      return
    }
    preseedSessionId(msg)
    const nextId = current.nextId++
    current.pending.set(nextId, { kind: 'channel', channel, localId: id })
    acpSendRaw(current, { ...msg, id: nextId })
  }
  const write = (text: string): void => {
    if (settled) return
    writeBuf += text
    for (;;) {
      const nl = writeBuf.indexOf('\n')
      if (nl < 0) break
      const line = writeBuf.slice(0, nl).replace(/\r$/, '')
      writeBuf = writeBuf.slice(nl + 1)
      if (line.trim() === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      const msg = acpRecord(parsed)
      if (msg) processClientMessage(msg)
    }
  }
  const preseedSessionId = (msg: Record<string, unknown>): void => {
    const method = typeof msg.method === 'string' ? msg.method : ''
    if (method !== 'session/resume' && method !== 'session/load') return
    const params = acpRecord(msg.params)
    const sid = params && typeof params.sessionId === 'string' ? params.sessionId.trim() : ''
    if (sid === '' || sid.length > 512 || /[\u0000-\u001f\u007f]/.test(sid)) return
    channel.sessionIds.add(sid)
    if (channel.rootSessionId === null) {
      channel.rootSessionId = sid
      const current = worker
      if (current) acpReleaseSupersededCarryover(channel, current, sid)
    }
  }
  const close = (outcome?: 'completed'): void => {
    if (settled) return
    finish({ ok: true, code: 0, stdout: '', stderr: '' }, outcome ?? 'reuse')
  }
  if (opts.signal?.aborted) {
    finish({ ok: false, code: null, stdout: '', stderr: '', error: 'aborted' }, 'discard')
    return { write, close, result }
  }
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  budget = createPausableBudgetTimer(processTimeoutMs(opts.timeoutMs), () => {
    finish({ ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }, 'discard')
  })
  if (budgetKey !== null) activeRunBudgets.set(budgetKey, budget)
  const workerCwd = typeof opts.cwd === 'string' && opts.cwd !== '' ? opts.cwd : tmpdir()
  const protocolVersion = opts.acpProtocolVersion ?? (scope.key === 'opencode' ? 1 : 2)
  void acquireAcpWorker(file, args, protocolVersion, opts.env, baseEnv, platform, workerCwd, scope).then((acquired) => {
    if (settled) {
      if (!acquired.disposed) {
        acquired.reserved = false
        if (acquired.state === 'leased') acquired.state = 'idle'
        releaseAcpWorker(acquired)
      }
      return
    }
    worker = acquired
    channel.worker = acquired
    acquired.channel = channel
    acquired.state = 'leased'
    for (const msg of queued.splice(0)) processClientMessage(msg)
  }, () => {
    finish({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }, 'discard')
  })
  return { write, close, result }
}

export function disposeOpenCodeAcpPool(): void {
  emitAcpLate(acpCarryoverRegistry.releaseWhere({}, 'app-exit'))
  releaseAcpToolLinks()
  for (const worker of [...acpPool]) acpWorkerDispose(worker)
}

function findTerminalCommand(id: CliAgentId, file: string, env: Record<string, string | undefined>): string {
  const ext = extname(file).toLowerCase()
  if (ext !== '.js' && ext !== '.mjs' && ext !== '.cjs') return file
  const def = agentDefinition(id)
  const exts = ['.ps1', '.cmd', '.exe']
  for (const dir of [env.APPDATA ? join(env.APPDATA, 'npm') : '', ...pathDirs(env)]) {
    if (dir === '') continue
    for (const suffix of exts) {
      const candidate = join(dir, `${def.command}${suffix}`)
      if (isFile(candidate)) return candidate
    }
  }
  return file
}

function loginTerminalScript(file: string, args: readonly string[]): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(file) && /['\r\n]/.test(file)) return null
  if (args.some((a) => !/^[A-Za-z0-9_-]+$/.test(a))) return null
  const ext = extname(file).toLowerCase()
  const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    return `& $env:QUA_AGENT_NODE $env:QUA_AGENT_CMD ${args.map(psQuote).join(' ')}`.trim()
  }
  return `& $env:QUA_AGENT_CMD ${args.map(psQuote).join(' ')}`.trim()
}

function shellQuoteSingle(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

function spawnDetachedTerminal(
  exe: string,
  argv: readonly string[],
  env: Record<string, string | undefined>,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    try {
      const child = spawn(exe, [...argv], {
        detached: true,
        shell: false,
        windowsHide: false,
        stdio: 'ignore',
        env: { ...process.env, ...env } as NodeJS.ProcessEnv,
      })
      child.once('error', () => finish(false))
      child.once('spawn', () => {
        child.unref()
        finish(true)
      })
    } catch {
      finish(false)
    }
  })
}

/** 需要 TTY 的登录流程（Pi / Oh My Pi 的交互登录）：在系统终端里启动而不是无终端直接 spawn。 */
async function openInteractiveTerminal(
  file: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  platform: string,
): Promise<{ ok: boolean; reason?: AgentErrorCode }> {
  const ext = extname(file).toLowerCase()
  const terminalNeedsNode = ext === '.js' || ext === '.mjs' || ext === '.cjs'
  const program = terminalNeedsNode ? process.execPath : file
  const argv = terminalNeedsNode ? [file, ...args] : [...args]
  if (platform === 'darwin') {
    const scriptPath = join(tmpdir(), `qua-agent-login-${randomBytes(12).toString('hex')}.command`)
    const command = [program, ...argv].map(shellQuoteSingle).join(' ')
    const script = `#!/bin/sh\n${terminalNeedsNode ? 'export ELECTRON_RUN_AS_NODE=1\n' : ''}exec ${command}\n`
    try {
      writeFileSync(scriptPath, script, { encoding: 'utf8', flag: 'wx', mode: 0o700 })
    } catch {
      return { ok: false, reason: 'open-terminal-failed' }
    }
    const opened = await spawnDetachedTerminal('/usr/bin/open', ['-a', 'Terminal', scriptPath], env)
    if (!opened) {
      try {
        unlinkSync(scriptPath)
      } catch {
        /* ignore */
      }
      return { ok: false, reason: 'open-terminal-failed' }
    }
    const timer = setTimeout(() => {
      try {
        unlinkSync(scriptPath)
      } catch {
        /* ignore */
      }
    }, 30_000)
    timer.unref()
    return { ok: true }
  }
  const candidates: readonly string[][] = [
    ['x-terminal-emulator', '-e', program, ...argv],
    ['gnome-terminal', '--', program, ...argv],
    ['konsole', '-e', program, ...argv],
    ['xfce4-terminal', '-x', program, ...argv],
    ['xterm', '-e', program, ...argv],
  ]
  for (const [exe, ...rest] of candidates) {
    if (!exe) continue
    if (await spawnDetachedTerminal(exe, rest, env)) return { ok: true }
  }
  return { ok: false, reason: 'open-terminal-failed' }
}

function openTerminal(
  id: CliAgentId,
  file: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  platform: string,
): Promise<{ ok: boolean; reason?: AgentErrorCode }> {
  const terminalFile = findTerminalCommand(id, file, env)
  const terminalExt = extname(terminalFile).toLowerCase()
  const terminalNeedsNode = terminalExt === '.js' || terminalExt === '.mjs' || terminalExt === '.cjs'
  if (platform !== 'win32' && agentDefinition(id).loginTerminal === true) {
    return openInteractiveTerminal(terminalFile, args, env, platform)
  }
  if (platform === 'win32' && !terminalNeedsNode) {
    const script = loginTerminalScript(terminalFile, args)
    if (script === null) return Promise.resolve({ ok: false, reason: 'bad-args' })
    return new Promise((resolve) => {
      let settled = false
      const done = (result: { ok: boolean; reason?: AgentErrorCode }): void => {
        if (settled) return
        settled = true
        resolve(result)
      }
      try {
        const child = spawn('powershell.exe', ['-NoExit', '-NoProfile', '-Command', script], {
          detached: true,
          shell: false,
          windowsHide: false,
          stdio: 'ignore',
          env: {
            ...process.env,
            ...env,
            QUA_AGENT_CMD: terminalFile,
            ...(terminalNeedsNode ? { QUA_AGENT_NODE: process.execPath, ELECTRON_RUN_AS_NODE: '1' } : {}),
          },
        })
        child.once('error', () => done({ ok: false, reason: 'open-terminal-failed' }))
        child.once('spawn', () => {
          child.unref()
          done({ ok: true })
        })
      } catch {
        done({ ok: false, reason: 'open-terminal-failed' })
      }
    })
  }
  // 非 Windows 或需要 node 运行的 .js（本地 npm 包装器不存在）：直接分离运行 CLI，
  // 让官方 CLI 自己打开浏览器/设备码流程；不拼接系统 shell。
  return new Promise((resolve) => {
    let settled = false
    const done = (result: { ok: boolean; reason?: AgentErrorCode }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const spec = terminalNeedsNode ? nodeScriptSpec(file, args, env) : { exe: file, argv: [...args], env }
    try {
      const child = spawn(spec.exe, spec.argv, {
        detached: true,
        shell: false,
        windowsHide: false,
        stdio: 'ignore',
        env: { ...process.env, ...spec.env } as NodeJS.ProcessEnv,
      })
      child.once('error', () => done({ ok: false, reason: 'open-terminal-failed' }))
      child.once('spawn', () => {
        child.unref()
        done({ ok: true })
      })
    } catch {
      done({ ok: false, reason: 'open-terminal-failed' })
    }
  })
}

const TEMP_PREFIXES = ['qua-dsh-mcp', 'qua-claude-mcp', 'qua-pi-mcp'] as const
type TempPrefix = (typeof TEMP_PREFIXES)[number]

const TEMP_FILE_RE = /^qua-(?:dsh-mcp-[0-9a-f]{24}\.yml|claude-mcp-[0-9a-f]{24}\.json|pi-mcp-[0-9a-f]{24}\.ts)$/

function resolveTempPrefix(prefix: string | undefined): TempPrefix {
  return prefix !== undefined && (TEMP_PREFIXES as readonly string[]).includes(prefix)
    ? (prefix as TempPrefix)
    : 'qua-dsh-mcp'
}

function writeAgentTempFile(content: string, prefix?: string): string {
  const resolved = resolveTempPrefix(prefix)
  const ext = resolved === 'qua-claude-mcp' ? '.json' : resolved === 'qua-pi-mcp' ? '.ts' : '.yml'
  const path = join(tmpdir(), `${resolved}-${randomBytes(12).toString('hex')}${ext}`)
  // wx 拒绝跟随已存在的同名文件/符号链接；0600 在类 Unix 上只给当前用户读
  writeFileSync(path, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  return path
}

function removeAgentTempFile(path: string): void {
  try {
    const full = resolve(path)
    if (dirname(full) !== resolve(tmpdir()) || !TEMP_FILE_RE.test(basename(full))) return
    unlinkSync(full)
  } catch {
    /* ignore */
  }
}

const TEMP_WORK_DIR_PREFIX = 'qua-agent-work-'

function writeAgentTempDir(): string {
  return mkdtempSync(join(tmpdir(), TEMP_WORK_DIR_PREFIX))
}

function removeAgentTempDir(path: string): void {
  try {
    const full = resolve(path)
    if (dirname(full) !== resolve(tmpdir()) || !basename(full).startsWith(TEMP_WORK_DIR_PREFIX)) return
    if (!statSync(full).isDirectory()) return
    rmSync(full, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

function stableWorkFilePath(dir: string, relativePath: string, sessionRoot: string | undefined): string | null {
  if (relativePath !== '.omp/mcp.json' || sessionRoot === undefined || sessionRoot === '') return null
  const root = resolve(sessionRoot)
  const fullDir = resolve(dir)
  if (dirname(fullDir) !== root) return null
  if (!statSync(fullDir).isDirectory()) return null
  const target = resolve(fullDir, relativePath)
  if (target !== fullDir && !target.startsWith(`${fullDir}${sep}`)) return null
  return target
}

function writeAgentWorkFile(
  dir: string,
  relativePath: string,
  content: string,
  sessionRoot?: string,
): boolean {
  try {
    const fullDir = resolve(dir)
    const tempAllowed = dirname(fullDir) === resolve(tmpdir()) && basename(fullDir).startsWith(TEMP_WORK_DIR_PREFIX)
    const stableTarget = tempAllowed ? null : stableWorkFilePath(fullDir, relativePath, sessionRoot)
    if (!tempAllowed && stableTarget === null) return false
    if (!statSync(fullDir).isDirectory()) return false
    const target = tempAllowed ? resolve(fullDir, relativePath) : stableTarget!
    if (target !== fullDir && !target.startsWith(`${fullDir}${sep}`)) return false
    // 稳定 workspace 只允许临时 OMP MCP 配置，目录 0700、文件 0600，调用结束即删。
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    writeFileSync(target, content, { encoding: 'utf8', mode: 0o600 })
    return true
  } catch {
    return false
  }
}

function removeAgentWorkFile(dir: string, relativePath: string, sessionRoot?: string): void {
  try {
    const fullDir = resolve(dir)
    const tempAllowed = dirname(fullDir) === resolve(tmpdir()) && basename(fullDir).startsWith(TEMP_WORK_DIR_PREFIX)
    const stableTarget = tempAllowed ? null : stableWorkFilePath(fullDir, relativePath, sessionRoot)
    if (!tempAllowed && stableTarget === null) return
    const target = tempAllowed ? resolve(fullDir, relativePath) : stableTarget!
    if (target !== fullDir && !target.startsWith(`${fullDir}${sep}`)) return
    unlinkSync(target)
    if (!tempAllowed) {
      try {
        rmdirSync(dirname(target))
      } catch {
        /* .omp 目录可能非空或已被移除 */
      }
    }
  } catch {
    /* 已不存在或不可删除时不拖垓收尾 */
  }
}

function writeAgentStablePromptFile(dir: string, content: string, sessionRoot?: string): string | undefined {
  try {
    if (sessionRoot === undefined || sessionRoot === '') return undefined
    const root = resolve(sessionRoot)
    const fullDir = resolve(dir)
    if (fullDir !== root && !fullDir.startsWith(`${root}${sep}`)) return undefined
    if (!statSync(fullDir).isDirectory()) return undefined
    const digest = createHash('sha256').update(content).digest('hex').slice(0, 32)
    const target = resolve(fullDir, `.qua-instructions-${digest}.md`)
    if (target !== fullDir && !target.startsWith(`${fullDir}${sep}`)) return undefined
    if (!existsSync(target)) {
      try {
        writeFileSync(target, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (code !== 'EEXIST') return undefined
      }
    }
    return target
  } catch {
    return undefined
  }
}

function ensureAgentSessionDir(scope: string, root?: string): string | undefined {
  try {
    // scope 用换行分隔 provider/实例/库（见 nativeSessionWorkspaceScope），其余控制字符仍拒绝。
    if (typeof scope !== 'string' || scope === '' || scope.length > 1024 || /[\u0000-\u0009\u000B-\u001f\u007f]/.test(scope)) return undefined
    const base = root !== undefined && root !== '' ? resolve(root) : join(homedir(), '.qua', 'assistant-workspaces')
    const digest = createHash('sha256').update(scope).digest('hex').slice(0, 32)
    mkdirSync(base, { recursive: true, mode: 0o700 })
    const dir = join(base, digest)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!statSync(dir).isDirectory()) return undefined
    return dir
  } catch {
    return undefined
  }
}

export function resolveAcpExecutable(
  command: string,
  env: Record<string, string | undefined>,
  platform: string,
): string | undefined {
  const value = command.trim()
  if (!isSafeOverride(value)) return undefined
  let candidate: string | undefined
  if (isAbsolute(value) || /[\\/]/.test(value)) {
    candidate = isFile(value) ? value : undefined
  } else {
    const found = findOnPath(value, env, platform)
    candidate = found === undefined ? undefined : platform === 'win32' ? unwrapWindowsShim(found) : found
  }
  if (candidate === undefined) return undefined
  if (platform === 'win32') {
    const ext = extname(candidate).toLowerCase()
    if (ext === '.cmd' || ext === '.bat' || ext === '.ps1') {
      const unwrapped = unwrapWindowsShim(candidate)
      if (unwrapped === candidate) return undefined
      candidate = unwrapped
    }
  }
  return candidate
}

/** 主进程持有的受信 ACP 实例表：只由渲染层设置保存/启动时同步，聊天请求只传 id */
const acpRegistry = new Map<string, AcpRegistryInstance>()

export function syncAcpRegistry(raw: unknown): { ok: true; count: number } {
  const list = normalizeAcpRegistry(raw)
  const next = new Map<string, AcpRegistryInstance>()
  for (const instance of list) next.set(instance.id, instance)
  for (const [id, previous] of acpRegistry) {
    if (!previous.enabled) continue
    const current = next.get(id)
    const changed = current === undefined || !current.enabled
      || acpInstanceFingerprint(current) !== acpInstanceFingerprint(previous)
    if (!changed) continue
    const providerInstance = acpNativeProviderInstance(previous)
    if (providerInstance !== null) acpRevokeProviderInstance(providerInstance)
  }
  acpRegistry.clear()
  for (const instance of list) acpRegistry.set(instance.id, instance)
  return { ok: true, count: list.length }
}

export function resolveRegisteredAcpInstance(id: unknown): AcpRegistryInstance | null {
  if (!isAcpInstanceId(id)) return null
  const found = acpRegistry.get(id)
  if (!found || !found.enabled) return null
  return { ...found, args: [...found.args] }
}

/**
 * 默认只读探测已启用实例；只有用户明确传入 authMethodId 才执行 Agent 自管认证。
 * 工作目录用空临时目录，避免把 Qua 仓库暴露给被测程序。
 */
export async function probeAcpAgent(raw: unknown, authMethodId?: string): Promise<AcpProbeResult> {
  const fail = (error: string): AcpProbeResult => ({
    ok: false,
    phase: 'initialize',
    error,
    capabilities: emptyAcpCapabilities(),
  })
  const instance = normalizeAcpInstance(raw)
  if (!instance) return fail('bad-args')
  if (!instance.enabled) return fail('disabled')
  const platform = process.platform
  const env = process.env as Record<string, string | undefined>
  const file = resolveAcpExecutable(instance.command, env, platform)
  if (file === undefined) return fail('executable-not-found')
  const cwd = writeAgentTempDir()
  try {
    return await probeAcpRegistryInstance(
      (f, args, opts) => spawnProcessHandle(f, args, {
        timeoutMs: opts.timeoutMs,
        cwd: opts.cwd,
        onStdout: opts.onStdout,
        force: true,
      }, env, platform, true, true),
      file,
      instance.args,
      {
        cwd,
        timeoutMs: authMethodId === undefined ? 8_000 : 120_000,
        protocolVersion: instance.protocolVersion ?? 2,
        ...(authMethodId !== undefined ? { authMethodId } : {}),
      },
    )
  } finally {
    removeAgentTempDir(cwd)
  }
}

export function createAgentHostOps(options?: { sessionRoot?: string }): AgentHostOps {
  const platform = process.platform
  const env = process.env as Record<string, string | undefined>
  const sessionRoot = options?.sessionRoot
  return {
    platform,
    home: homedir(),
    env,
    join: (...parts: string[]) => join(...parts),
    exists: (path: string) => existsSync(path),
    readText: (path: string) => {
      try {
        if (!isFile(path)) return undefined
        if (statSync(path).size > 2 * 1024 * 1024) return undefined
        return readFileSync(path, 'utf8')
      } catch {
        return undefined
      }
    },
    resolveExecutable: (id, command, override) => resolveExecutable(id, command, override, env, platform, process.arch),
    resolveAcpExecutable: (command) => resolveAcpExecutable(command, env, platform),
    run: (file, args, opts) => runProcess(file, args, opts, env, platform),
    runAcp: (file, args, opts) => runPooledAcp(file, args, opts, env, platform, {
      key: 'opencode', providerInstance: null, retention: 'pool',
    }),
    runAcpRetained: (file, args, opts) => {
      const rawProviderInstance = typeof opts.carryover?.providerInstance === 'string'
        ? opts.carryover.providerInstance : ''
      const providerInstance = rawProviderInstance !== '' && rawProviderInstance.length <= 200
        && !/[\u0000-\u001f\u007f]/.test(rawProviderInstance)
        ? rawProviderInstance : null
      return runPooledAcp(file, args, opts, env, platform, {
        key: providerInstance !== null ? `acp-instance:${providerInstance}` : 'acp-instance',
        providerInstance,
        retention: 'carryover',
      })
    },
    runAcpIsolated: (file, args, opts) => spawnProcessHandle(file, args, opts, env, platform, true),
    writeTempFile: (content, prefix) => writeAgentTempFile(content, prefix),
    removeTempFile: (path) => removeAgentTempFile(path),
    writeStablePromptFile: (dir, content) => writeAgentStablePromptFile(dir, content, sessionRoot),
    writeWorkFile: (dir, relativePath, content) => writeAgentWorkFile(dir, relativePath, content, sessionRoot),
    removeWorkFile: (dir, relativePath) => removeAgentWorkFile(dir, relativePath, sessionRoot),
    createTempDir: () => writeAgentTempDir(),
    removeTempDir: (path) => removeAgentTempDir(path),
    ensureSessionDir: (scope) => ensureAgentSessionDir(scope, sessionRoot),
    openTerminal: (id, file, args, extraEnv) => openTerminal(id, file, args, extraEnv ?? env, platform),
  }
}
