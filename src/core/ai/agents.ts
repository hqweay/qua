/**
 * **CLI Agent 工具**（Codex / Claude Code / OpenCode / DeepSeek Harness）。
 *
 * 这一层是纯判据：检测编排、官方配置解析（只取状态/模型名，不保留秘密）、
 * 登录动作状态机、与 Qua 模型选择同步、CLI 非交互调用参数。真正的进程/文件
 * 访问通过 `AgentHostOps` 注入（主进程实现，单测用假实现）。
 *
 * 凭据边界：官方工具自己的 config/auth 文件只在本层读必要字段，解析结果
 * 只有布尔/封闭枚举/模型名；任何 token、key、stderr 原文都不出本模块。
 */
import { isCliAgentId, type AiConfig, type AiPrefs } from './config.ts'
import { isMachineMcpUrl } from '../api/addressing.ts'
import { CLI_AGENTS, agentDefinition, type AgentDefinition, type CliAgentId } from './agent-defs.ts'
import { normalizeAcpInstance, type AcpRegistryInstance } from './acp-registry.ts'
import { resolveAcpRoute } from './acp-route.ts'
import { runAcpConversation } from './acp-chat.ts'
import type { AcpPermissionRequest } from './acp-permission.ts'
import { isAiQuotaText, isAiTimeoutText, isTransientAiConnectionText, type AiChatImage, type AiFailure, type AiRunStats } from './provider.ts'
import { isSafeOpenCodeVariant, openCodeVariantFromOptionId, reasoningCapability } from './reasoning.ts'
import { withDegradedTurnContext, withTurnContextToolInstruction } from './prompt-context.ts'
import {
  parseAcpObject,
} from './acp.ts'
import { createCliStreamDecoder, parseCliChatOutput, type AiStreamEvent } from './stream.ts'
import type { AiUsageTokens } from './output-speed.ts'
import type { AgentCarryoverContext } from './subagent-carryover.ts'
import { createNativeCliSessionScanner } from './native-cli.ts'
import {
  nativeSessionProviderInstance,
  nativeSessionSupport,
  nativeSessionWorkspaceScope,
  type AgentNativeSessionOutcome,
  type AgentNativeSessionRequest,
  type NativeSessionSupport,
} from './native-sessions.ts'
import {
  externalMcpSlug,
  normalizeExternalMcpHeaders,
  parseExternalMcpUrl,
  type AgentExternalMcpServer,
} from './mcp-servers.ts'

export { parseCliChatOutput }

export { CLI_AGENTS, agentDefinition }
export type { AgentDefinition }

const AGENT_CONFIG_IDS = Object.fromEntries(
  CLI_AGENTS.map((def, i) => [
    def.id,
    `a9e1${'0'.repeat(26)}${(i + 1).toString(16).padStart(2, '0')}`,
  ]),
) as Record<CliAgentId, string>

export type AgentInstallState = 'ready' | 'missing' | 'error'
export type AgentLoginState = 'logged-in' | 'logged-out' | 'unknown' | 'error'
export type AgentLoginMethod = 'chatgpt' | 'oauth' | 'api-key' | 'browser'

export type AgentErrorCode =
  | 'not-installed'
  | 'spawn-failed'
  | 'timeout'
  | 'bad-output'
  | 'login-failed'
  | 'open-terminal-failed'
  | 'bad-args'
  | 'unauthorized'
  | 'empty-output'
  | 'aborted'

const ERROR_CODES = new Set<string>([
  'not-installed',
  'spawn-failed',
  'timeout',
  'bad-output',
  'login-failed',
  'open-terminal-failed',
  'bad-args',
  'unauthorized',
  'empty-output',
  'aborted',
])

export interface AgentDetection {
  id: CliAgentId
  install: AgentInstallState
  version?: string
  command: string
  path?: string
  login: AgentLoginState
  loginMethod?: AgentLoginMethod
  models: string[]
  defaultModel?: string
  /** OpenCode 逐模型变体表（模型 key → variants[].id；空数组＝模型无变体） */
  modelVariants?: Record<string, string[]>
  configDir?: string
  configFound: boolean
  error?: AgentErrorCode
}

export interface AgentDetectOptions {
  /** 用户点「重新检测」时绕过模型发现缓存 */
  force?: boolean
}

export type AgentLoginResult = {
  ok: boolean
  state: 'waiting' | 'logged-in' | 'failed' | 'not-installed'
  reason?: AgentErrorCode
}

export type AgentActionState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting' }
  | { phase: 'checking' }
  | { phase: 'success' }
  | { phase: 'failed'; reason: AgentErrorCode }

export type AgentActionEvent =
  | { type: 'login-start' }
  | { type: 'login-result'; result: AgentLoginResult }
  | { type: 'detect-start' }
  | { type: 'detection'; detection: AgentDetection }
  | { type: 'failed'; reason: AgentErrorCode }
  | { type: 'reset' }

export interface AgentRunResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error?: 'spawn' | 'timeout' | 'aborted'
  /** 执行预算因等待用户回答/审批而暂停过（安全事实，不含内容） */
  waited?: boolean
  /** 用户等待期间冻结的预算时长（毫秒） */
  waitedMs?: number
}

export interface AgentRunOptions {
  timeoutMs: number
  acpProtocolVersion?: 1 | 2
  input?: string
  signal?: AbortSignal
  /** 仅追加/覆盖本次 spawn 的指定环境变量（不替换基础 PATH 等） */
  env?: Record<string, string>
  /** 本次子进程工作目录（笔记助手改为空临时目录，避免把 Qua 仓库暴露给 CLI 内置工具） */
  cwd?: string
  /** 绕过只读发现命令的短期缓存 */
  force?: boolean
  /** 主进程逐块解出的 stdout 片段（流式解码用；不保证按行） */
  onStdout?: (chunk: string) => void
  /** 宿主运行键：仅用于等待用户期间暂停本次子进程的执行预算（由主进程按窗口+runId 生成，不含内容） */
  budgetKey?: string
  /** 父轮正常完成后保留已知未完成子代理订阅所需的归属元数据（仅主进程构造） */
  carryover?: AgentCarryoverContext
}

/** 交互式 ACP 会话句柄：stdin 分行写 JSON-RPC，stdout 经 opts.onStdout 回传，进程结束 result resolve */
export interface AgentAcpHandle {
  write: (text: string) => void
  close: (outcome?: 'completed') => void
  readonly result: Promise<AgentRunResult>
}

/** 主进程必须提供的最小宿主机能力（单测注入假实现） */
export interface AgentHostOps {
  platform: string
  home: string
  env: Record<string, string | undefined>
  join: (...parts: string[]) => string
  exists: (path: string) => boolean
  readText: (path: string) => string | undefined
  resolveExecutable: (id: CliAgentId, command: string, override?: string) => string | undefined
  run: (file: string, args: readonly string[], opts: AgentRunOptions) => Promise<AgentRunResult>
  /** OpenCode ACP 流式会话（可选；主进程提供，单测可注入假实现） */
  runAcp?: (file: string, args: readonly string[], opts: AgentRunOptions) => AgentAcpHandle
  /** 通用 ACP 实例的独立进程（不共享 OpenCode 常驻池/环境） */
  runAcpIsolated?: (file: string, args: readonly string[], opts: AgentRunOptions) => AgentAcpHandle
  /** 通用 ACP 实例的迟到子代理保留进程（按实例/配置隔离；仅在有 carryover 时使用） */
  runAcpRetained?: (file: string, args: readonly string[], opts: AgentRunOptions) => AgentAcpHandle
  /** 解析用户手动登记的本机命令（主机持有环境/PATH 与安全校验） */
  resolveAcpExecutable?: (command: string) => string | undefined
  /** 写入本次调用专用临时文件（系统临时目录、随机名、权限受限），返回路径；失败可抛错或返回空 */
  writeTempFile?: (content: string, prefix?: string) => string | undefined
  removeTempFile?: (path: string) => void
  /** 写入跨轮稳定的受信提示文件（按内容寻址，不随临时清理删除；供 OpenCode 配置 instructions 引用） */
  writeStablePromptFile?: (dir: string, content: string) => string | undefined
  /** 本次调用专用工作目录里的相对文件（如 Omp 的项目级 MCP 配置）；失败时降级丢弃本次 MCP */
  writeWorkFile?: (dir: string, relativePath: string, content: string) => boolean
  /** 清理本次写进稳定工作目录的临时工作文件（正常结束/失败都调用） */
  removeWorkFile?: (dir: string, relativePath: string) => void
  /** 按 provider 实例+库派生的稳定空工作目录（0700；不得放临时 MCP 配置），缺省不支持持久绑定 */
  ensureSessionDir?: (scope: string) => string | undefined
  /** 创建本次调用专用的空工作目录；失败可抛错或返回空 */
  createTempDir?: (prefix?: string) => string | undefined
  removeTempDir?: (path: string) => void
  openTerminal: (
    id: CliAgentId,
    file: string,
    args: readonly string[],
    env: Record<string, string | undefined>,
  ) => Promise<{ ok: boolean; reason?: AgentErrorCode }>
}

export function agentConfigId(id: CliAgentId): string {
  return AGENT_CONFIG_IDS[id]
}

export function isSafeModelToken(v: string): boolean {
  return /^[A-Za-z0-9~][A-Za-z0-9._:/@+#[\]~-]{0,127}$/.test(v)
}

/** 可安全传给 CLI 的模型参数；空/默认不发 `--model`，非法值拒绝（不拼 shell） */
export function normalizeCliModel(model: string): string | null {
  const m = model.trim()
  if (m === '' || m === 'default') return 'default'
  return isSafeModelToken(m) ? m : null
}

/** ACP `session/set_config_option(model)` 的值；默认/非法不发送 */
function acpModelConfigValue(model: string): string | null {
  const token = normalizeCliModel(model)
  if (token === null || token === 'default') return null
  return token.includes('#') ? token.slice(0, token.indexOf('#')) : token
}

/* ------------------------------------------------------------ 解析（只出安全字段） */

function objectOf(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (text === '') return null
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

export function parseCodexAuth(raw: unknown): { loggedIn: boolean; method?: AgentLoginMethod } {
  const obj = objectOf(raw)
  if (!obj) return { loggedIn: false }
  const tokens = obj.tokens && typeof obj.tokens === 'object' && !Array.isArray(obj.tokens)
    ? (obj.tokens as Record<string, unknown>)
    : null
  const tokenLogin =
    tokens !== null &&
    (nonEmptyString(tokens.access_token) || nonEmptyString(tokens.id_token) || nonEmptyString(tokens.refresh_token))
  const keyLogin = nonEmptyString(obj.OPENAI_API_KEY)
  if (!tokenLogin && !keyLogin) return { loggedIn: false }
  if (keyLogin) return { loggedIn: true, method: 'api-key' }
  const mode = typeof obj.auth_mode === 'string' ? obj.auth_mode.trim().toLowerCase() : ''
  return { loggedIn: true, method: mode === 'chatgpt' || mode.includes('chatgpt') ? 'chatgpt' : 'oauth' }
}

export function parseCodexConfig(raw: unknown): { model?: string } {
  if (typeof raw !== 'string') return {}
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break
    const m = line.match(/^\s*model\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/)
    if (m && isSafeModelToken(m[1]!.trim())) return { model: m[1]!.trim() }
  }
  return {}
}

export function parseClaudeStatus(raw: unknown): { loggedIn: boolean; method?: AgentLoginMethod } {
  const obj = objectOf(raw)
  if (!obj || typeof obj.loggedIn !== 'boolean') return { loggedIn: false }
  if (!obj.loggedIn) return { loggedIn: false }
  const method = typeof obj.authMethod === 'string' ? obj.authMethod.toLowerCase() : ''
  if (method === 'oauth_token' || method === 'oauth') return { loggedIn: true, method: 'oauth' }
  if (method === 'api_key' || method === 'apikey') return { loggedIn: true, method: 'api-key' }
  return { loggedIn: true, method: 'oauth' }
}

function addUniqueModel(models: string[], value: unknown, cap = 2000): void {
  if (typeof value !== 'string') return
  const m = value.trim()
  if (isSafeModelToken(m) && !models.includes(m) && models.length < cap) models.push(m)
}

function orderModelsWithDefault(models: readonly string[], preferred?: string): { models: string[]; defaultModel?: string } {
  const clean: string[] = []
  for (const model of models) addUniqueModel(clean, model)
  const chosen = preferred !== undefined && isSafeModelToken(preferred) ? preferred : undefined
  const ordered: string[] = []
  if (chosen !== undefined) {
    addUniqueModel(ordered, chosen)
    if (!clean.includes(chosen)) {
      // 用户官方配置里写明的默认模型也保留在列表里（可显式选择/回退）
      clean.unshift(chosen)
    }
  }
  for (const model of clean) addUniqueModel(ordered, model)
  return { models: ordered, ...(chosen !== undefined ? { defaultModel: chosen } : ordered.length > 0 ? { defaultModel: ordered[0] } : {}) }
}

export function parseClaudeSettings(raw: unknown): { models: string[] } {
  const obj = objectOf(raw)
  if (!obj) return { models: [] }
  const models: string[] = []
  const add = (v: unknown): void => addUniqueModel(models, v, 32)
  add(obj.model)
  const env = obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)
    ? (obj.env as Record<string, unknown>)
    : null
  if (env) {
    add(env.ANTHROPIC_DEFAULT_OPUS_MODEL)
    add(env.ANTHROPIC_DEFAULT_SONNET_MODEL)
    add(env.ANTHROPIC_DEFAULT_HAIKU_MODEL)
    add(env.ANTHROPIC_SMALL_FAST_MODEL)
  }
  return { models }
}

export function parseOpenCodeAuth(raw: unknown): { loggedIn: boolean; providerCount: number } {
  const obj = objectOf(raw)
  if (!obj) return { loggedIn: false, providerCount: 0 }
  let providerCount = 0
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const entry = value as Record<string, unknown>
      if (nonEmptyString(entry.key) || nonEmptyString(entry.access) || nonEmptyString(entry.refresh) || nonEmptyString(entry.token)) {
        providerCount += 1
      }
    } else if (nonEmptyString(value)) {
      providerCount += 1
    }
  }
  return { loggedIn: providerCount > 0, providerCount }
}

function addVariant(out: string[], raw: unknown): void {
  if (typeof raw !== 'string') return
  const v = raw.trim()
  if (!isSafeOpenCodeVariant(v) || out.includes(v) || out.length >= 24) return
  out.push(v)
}

/** 配置里的 `variants`（对象）或 API 的 `variants`（对象数组）→ 安全变体名列表 */
function readVariantIds(raw: unknown): string[] {
  const out: string[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        addVariant(out, item)
        continue
      }
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const o = item as Record<string, unknown>
      if (o.disabled === true) continue
      if (typeof o.id === 'string') addVariant(out, o.id)
    }
  } else if (raw && typeof raw === 'object') {
    for (const [id, def] of Object.entries(raw as Record<string, unknown>)) {
      if (def && typeof def === 'object' && !Array.isArray(def) && (def as Record<string, unknown>).disabled === true) continue
      addVariant(out, id)
    }
  }
  return out
}

export function parseOpenCodeConfig(raw: unknown): {
  models: string[]
  defaultModel?: string
  modelVariants?: Record<string, string[]>
} {
  const obj = objectOf(raw)
  if (!obj) return { models: [] }
  const models: string[] = []
  const modelVariants: Record<string, string[]> = {}
  const add = (v: unknown): void => addUniqueModel(models, v, 2000)
  add(obj.model)
  for (const bagKey of ['provider', 'providers'] as const) {
    const bag = obj[bagKey]
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) continue
    for (const [providerKey, provider] of Object.entries(bag as Record<string, unknown>)) {
      if (!provider || typeof provider !== 'object' || Array.isArray(provider)) continue
      const list = (provider as Record<string, unknown>).models
      if (!list || typeof list !== 'object' || Array.isArray(list)) continue
      for (const [name, def] of Object.entries(list as Record<string, unknown>)) {
        add(name)
        if (!def || typeof def !== 'object' || Array.isArray(def)) continue
        const variants = readVariantIds((def as Record<string, unknown>).variants)
        const full = `${providerKey}/${name}`
        if (variants.length > 0 && isSafeModelToken(full) && modelVariants[full] === undefined) {
          modelVariants[full] = variants
        }
      }
    }
  }
  const defaultModel = typeof obj.model === 'string' && isSafeModelToken(obj.model.trim()) ? obj.model.trim() : undefined
  return {
    models,
    ...(defaultModel ? { defaultModel } : {}),
    ...(Object.keys(modelVariants).length > 0 ? { modelVariants } : {}),
  }
}

/** 只答「有没有凭据」；不解析、不返回任何 key/token 值 */
export function parseDshCredentials(raw: unknown): { loggedIn: boolean } {
  if (typeof raw !== 'string') return { loggedIn: false }
  const lines = raw.split(/\r?\n/)
  let section = ''
  for (const line of lines) {
    if (/^\s*(#|$)/.test(line)) continue
    if (!/^\s/.test(line)) {
      const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
      if (!m) {
        section = ''
        continue
      }
      section = m[1]!
      const inline = m[2]!.trim()
      if ((section === 'refs' || section === 'records') && inline !== '' && inline !== '{}' && inline !== '[]') {
        return { loggedIn: true }
      }
      continue
    }
    if (section === 'refs' && /^\s+[A-Za-z0-9_.-]+\s*:\s*\S/.test(line)) return { loggedIn: true }
    if (section === 'records' && /^\s+\S/.test(line)) return { loggedIn: true }
  }
  return { loggedIn: false }
}

export function parseDshSettings(raw: unknown): { model?: string } {
  const selection = parseDshSelection(raw)
  return selection.model ? { model: selection.model } : {}
}

export interface DshSelection {
  provider?: string
  model?: string
  reasoningEffort?: string
}

/** 只读 DSH 配置里的 `agent-default-model` 块（settings 或 cordis patch 同一形状） */
export function parseDshSelection(raw: unknown): DshSelection {
  if (typeof raw !== 'string') return {}
  let inBlock = false
  let blockIndent = -1
  let provider: string | undefined
  let model: string | undefined
  let reasoningEffort: string | undefined
  let fallbackModel: string | undefined
  const clean = (v: string): string | undefined => {
    const s = v.trim().replace(/^["']|["']$/g, '')
    return s !== '' && /^[A-Za-z0-9._:/@+[\]-]+$/.test(s) ? s : undefined
  }
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue
    const indent = line.match(/^\s*/)?.[0].length ?? 0
    if (inBlock && indent <= blockIndent) inBlock = false
    const idMatch = line.match(/^\s*(?:-\s*)?(?:id\s*:\s*["']?agent-default-model["']?|agent-default-model)\s*:?\s*$/)
    if (idMatch) {
      inBlock = true
      blockIndent = indent
      provider = undefined
      model = undefined
      reasoningEffort = undefined
      continue
    }
    const kv = line.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (!kv) continue
    const key = kv[1]!
    const value = clean(kv[2] ?? '')
    if (!value) continue
    if (inBlock) {
      if (key === 'provider') provider = value
      else if (key === 'model') model = value
      else if (key === 'reasoningEffort') reasoningEffort = value
    } else if (key === 'model') {
      fallbackModel = value
    }
  }
  if (model) return { ...(provider ? { provider } : {}), model, ...(reasoningEffort ? { reasoningEffort } : {}) }
  return fallbackModel ? { model: fallbackModel } : {}
}

/** Pi 官方 `auth.json`：只出登录状态与方式，不保留任何密钥/刷新令牌。 */
export function parsePiAuth(raw: unknown): { loggedIn: boolean; method?: AgentLoginMethod } {
  const obj = objectOf(raw)
  if (!obj) return { loggedIn: false }
  let count = 0
  let oauth = false
  for (const value of Object.values(obj)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    const hasSecret = nonEmptyString(entry.key) || nonEmptyString(entry.access)
      || nonEmptyString(entry.refresh) || nonEmptyString(entry.token) || nonEmptyString(entry.access_token)
    if (!hasSecret) continue
    count += 1
    const type = typeof entry.type === 'string' ? entry.type.toLowerCase() : ''
    if (type.includes('oauth') || nonEmptyString(entry.access) || nonEmptyString(entry.refresh)) oauth = true
  }
  if (count === 0) return { loggedIn: false }
  return { loggedIn: true, method: oauth ? 'oauth' : 'api-key' }
}

/** Pi `settings.json` 的默认模型：`defaultProvider` + `defaultModel` 拼成 `provider/model`。 */
export function parsePiSettings(raw: unknown): { defaultModel?: string } {
  const obj = objectOf(raw)
  if (!obj) return {}
  const provider = nonEmptyString(obj.defaultProvider) ? obj.defaultProvider.trim() : ''
  const model = nonEmptyString(obj.defaultModel) ? obj.defaultModel.trim() : ''
  const token = provider !== '' && model !== '' ? `${provider}/${model}` : model
  return token !== '' && isSafeModelToken(token) ? { defaultModel: token } : {}
}

/** Pi `--list-models` 表格输出：第一列 provider、第二列 model，拼成 `provider/model`。 */
export function parsePiModelsOutput(raw: string): string[] {
  const out: string[] = []
  const text = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || /^[-= ]+$/.test(trimmed)) continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 4) continue
    const [provider, model, context, maxOut] = parts
    if (!provider || !model || !context || !maxOut || provider === 'provider' || model === 'model') continue
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(provider) || !isSafeModelToken(model)) continue
    if (!/^(?:[0-9]+(?:\.[0-9]+)?[KMBT]?|-)$/.test(context) || !/^(?:[0-9]+(?:\.[0-9]+)?[KMBT]?|-)$/.test(maxOut)) continue
    const token = `${provider}/${model}`
    if (!isSafeModelToken(token)) continue
    addUniqueModel(out, token, 2000)
  }
  return out
}

/** Oh My Pi `omp models --json`：只取 chat 模型的 `selector`（`provider/id`），其他元数据丢弃。 */
export function parseOmpModelsJson(raw: unknown): string[] {
  const text = typeof raw === 'string' ? raw : ''
  const obj = objectOf(text)
  if (!obj || !Array.isArray(obj.models)) return []
  const out: string[] = []
  for (const item of obj.models) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    if (typeof o.kind === 'string' && o.kind !== 'chat') continue
    const provider = nonEmptyString(o.provider) ? o.provider.trim() : ''
    const id = nonEmptyString(o.id) ? o.id.trim() : ''
    const fallback = provider !== '' && id !== '' ? `${provider}/${id}` : ''
    const selector = nonEmptyString(o.selector) ? o.selector.trim() : fallback
    if (selector === '' || !isSafeModelToken(selector)) continue
    addUniqueModel(out, selector, 2000)
  }
  return out
}

/** Oh My Pi `config.yml` 的 `modelRoles.default`（行内 map 或块状 YAML 都接受）。 */
export function parseOmpDefaultModel(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined
  const clean = (v: string): string | undefined => {
    const s = v.trim().replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '').trim()
    return s !== '' && isSafeModelToken(s) ? s : undefined
  }
  const inline = raw.match(/^\s*modelRoles\s*:\s*\{([^}]*)\}/m)
  if (inline) {
    const kv = inline[1]!.match(/(?:^|,)\s*default\s*:\s*([^,}]+)/)
    if (kv) return clean(kv[1]!)
  }
  let inRoles = false
  let rolesIndent = -1
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue
    const indent = line.match(/^\s*/)?.[0].length ?? 0
    if (inRoles && indent <= rolesIndent) inRoles = false
    if (/^\s*modelRoles\s*:\s*$/.test(line)) {
      inRoles = true
      rolesIndent = indent
      continue
    }
    if (inRoles) {
      const kv = line.match(/^\s+default\s*:\s*(.+)$/)
      if (kv) return clean(kv[1]!)
    }
  }
  return undefined
}

export function parseCodexModels(raw: unknown): string[] {
  const obj = objectOf(raw)
  if (!obj || !Array.isArray(obj.models)) return []
  const listed: { id: string; rank: number }[] = []
  const hidden: { id: string; rank: number }[] = []
  obj.models.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return
    const m = entry as Record<string, unknown>
    const id = [m.slug, m.model, m.id].find((v): v is string => typeof v === 'string')
    if (!id || !isSafeModelToken(id.trim())) return
    const rank = typeof m.priority === 'number' && Number.isFinite(m.priority) ? m.priority : index
    if (m.visibility === 'hide') hidden.push({ id: id.trim(), rank })
    else listed.push({ id: id.trim(), rank })
  })
  const source = listed.length > 0 ? listed : hidden
  source.sort((a, b) => a.rank - b.rank)
  const out: string[] = []
  for (const item of source) addUniqueModel(out, item.id)
  return out
}

export function parseOpenCodeModelsOutput(raw: string): string[] {
  const out: string[] = []
  for (const line of raw.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const m = line.trim()
    if (m === '' || /\s/.test(m)) continue
    addUniqueModel(out, m)
  }
  return out
}

/**
 * 解析本机 OpenCode 的 `/api/model`（`opencode api GET /api/model`）：
 * 只取模型 id 与 variants[].id，provider settings / key / headers 一律丢弃。
 */
export function parseOpenCodeApiModels(raw: unknown): { models: string[]; modelVariants: Record<string, string[]> } {
  if (typeof raw !== 'string') return { models: [], modelVariants: {} }
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/^\uFEFF/, '').trim()
  if (clean === '') return { models: [], modelVariants: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(clean)
  } catch {
    parsed = objectOf(clean)
  }
  const bag = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  const list = bag && Array.isArray(bag.data) ? bag.data : null
  if (!list) return { models: [], modelVariants: {} }
  const models: string[] = []
  const modelVariants: Record<string, string[]> = {}
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    const providerID = typeof o.providerID === 'string' ? o.providerID.trim() : ''
    const id = typeof o.id === 'string' ? o.id.trim() : typeof o.modelID === 'string' ? o.modelID.trim() : ''
    if (providerID === '' || id === '') continue
    const token = `${providerID}/${id}`
    if (!isSafeModelToken(token)) continue
    addUniqueModel(models, token, 2000)
    if (modelVariants[token] === undefined) modelVariants[token] = readVariantIds(o.variants)
  }
  return { models, modelVariants }
}

export function parseVersionText(raw: string): string | undefined {
  const line = raw.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map((s) => s.trim()).find((s) => s !== '')
  if (!line) return undefined
  const clean = line.slice(0, 80)
  return /^[0-9A-Za-z._+()@/ -]+$/.test(clean) ? clean : undefined
}

/* ------------------------------------------------------------ 模型目录（只读本机官方来源） */

type ClaudeManifestModel = { id: string; minVersion?: string }

/** 与 T3 Code 内置 model-manifest.json 的 Claude Code 目录同步；按本机版本裁剪。 */
const CLAUDE_MODEL_MANIFEST: readonly ClaudeManifestModel[] = [
  { id: 'claude-opus-5-5', minVersion: '2.1.280' },
  { id: 'claude-sonnet-5-5', minVersion: '2.1.284' },
  { id: 'claude-fable-5-2', minVersion: '2.1.321' },
  { id: 'claude-fable-5-1', minVersion: '2.1.257' },
  { id: 'claude-fable-5', minVersion: '2.1.169' },
  { id: 'claude-opus-5', minVersion: '2.1.219' },
  { id: 'claude-opus-4-8', minVersion: '2.1.154' },
  { id: 'claude-opus-4-7', minVersion: '2.1.111' },
  { id: 'claude-opus-4-6' },
  { id: 'claude-opus-4-5' },
  { id: 'claude-sonnet-5' },
  { id: 'claude-sonnet-4-6' },
  { id: 'claude-haiku-5-5', minVersion: '2.1.293' },
  { id: 'claude-haiku-4-5' },
]

function semverOf(text: string | undefined): [number, number, number] | null {
  const m = text?.match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function semverAtLeast(version: [number, number, number] | null, min: string): boolean {
  if (version === null) return false
  const m = semverOf(min)
  if (!m) return true
  if (version[0] !== m[0]) return version[0] > m[0]
  if (version[1] !== m[1]) return version[1] > m[1]
  return version[2] >= m[2]
}

function claudeManifestModels(versionText: string | undefined): string[] {
  const version = semverOf(versionText)
  const out: string[] = []
  for (const entry of CLAUDE_MODEL_MANIFEST) {
    if (entry.minVersion !== undefined && !semverAtLeast(version, entry.minVersion)) continue
    addUniqueModel(out, entry.id)
  }
  return out
}

function dshPackageRoots(file: string, ops: AgentHostOps): string[] {
  const roots: string[] = []
  const normalized = file.replace(/\\/g, '/')
  if (normalized.endsWith('/lib/bin.js')) roots.push(file.slice(0, file.length - '/lib/bin.js'.length))
  const marker = normalized.indexOf('/@deepseek-ai/dsh/')
  if (marker > 0) roots.push(file.slice(0, marker + '/@deepseek-ai/dsh'.length))
  const env = ops.env
  for (const candidate of [
    nonEmptyString(env.APPDATA) ? ops.join(env.APPDATA.trim(), 'npm', 'node_modules', '@deepseek-ai', 'dsh') : '',
    nonEmptyString(env.LOCALAPPDATA) ? ops.join(env.LOCALAPPDATA.trim(), 'npm', 'node_modules', '@deepseek-ai', 'dsh') : '',
    ops.join(ops.home, 'AppData', 'Roaming', 'npm', 'node_modules', '@deepseek-ai', 'dsh'),
  ]) {
    if (candidate !== '') roots.push(candidate)
  }
  return [...new Set(roots.filter((r) => r !== ''))]
}

function parseDshOfficialModels(raw: string | undefined): string[] {
  if (raw === undefined) return []
  const block = raw.match(/const\s+DEFAULT_MODELS\s*=\s*\[([\s\S]*?)\];/)
  if (!block) return []
  const out: string[] = []
  for (const m of block[1]!.matchAll(/\bid\s*:\s*["']([^"']+)["']/g)) addUniqueModel(out, m[1])
  return out
}

function parsePiAiProviderModels(raw: string | undefined): string[] {
  if (raw === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const out: string[] = []
  const visit = (value: unknown, hint: string): void => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, hint)
      return
    }
    const o = value as Record<string, unknown>
    if (o.type === 'chat' || hint.startsWith('chat:')) {
      const id = typeof o.id === 'string' ? o.id : hint.startsWith('chat:') ? hint.slice(5) : ''
      if (id !== '') addUniqueModel(out, id)
    }
    for (const [key, child] of Object.entries(o)) {
      if (child && typeof child === 'object') visit(child, key)
    }
  }
  visit(parsed, '')
  return out
}

function parseDshPiAiProviders(raw: string | undefined): string[] {
  if (raw === undefined) return []
  const out: string[] = []
  let inPi = false
  let piIndent = -1
  let inProviders = false
  let providersIndent = -1
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue
    const indent = line.match(/^\s*/)?.[0].length ?? 0
    if (inPi && indent <= piIndent && /^\s*-\s*id\s*:/.test(line)) {
      inPi = false
      inProviders = false
    }
    const idLine = line.match(/^\s*(?:-\s*)?id\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/)
    if (idLine) {
      inPi = idLine[1] === 'llm-pi-ai'
      piIndent = indent
      inProviders = false
      continue
    }
    if (!inPi) continue
    if (/^\s*providers\s*:\s*$/.test(line)) {
      inProviders = true
      providersIndent = indent
      continue
    }
    if (inProviders) {
      if (indent <= providersIndent) {
        inProviders = false
        continue
      }
      if (indent !== providersIndent + 2) continue
      const kv = line.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(?:#.*)?$/)
      if (kv) {
        const key = kv[1]!
        if (!out.includes(key)) out.push(key)
      }
    }
  }
  return out
}

/* ------------------------------------------------------------ 检测 */

function sanitizeText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (s === '' || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) return undefined
  return s
}

function sanitizeModels(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) addUniqueModel(out, item, 2000)
  return out
}

function sanitizeDefaultModel(v: unknown, models: readonly string[]): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.trim()
  if (!isSafeModelToken(m)) return undefined
  return models.includes(m) ? m : undefined
}

function sanitizeModelVariants(v: unknown, models: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  const allowed = new Set(models)
  let entries = 0
  for (const [model, value] of Object.entries(v as Record<string, unknown>)) {
    if (entries >= 2000) break
    if (!isSafeModelToken(model) || !allowed.has(model) || !Array.isArray(value)) continue
    const variants: string[] = []
    for (const raw of value) addVariant(variants, raw)
    out[model] = variants
    entries += 1
  }
  return out
}

export function sanitizeAgentDetection(raw: unknown): AgentDetection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (!isCliAgentId(o.id)) return null
  const def = agentDefinition(o.id)
  const install: AgentInstallState =
    o.install === 'ready' || o.install === 'missing' || o.install === 'error' ? o.install : 'error'
  const login: AgentLoginState =
    o.login === 'logged-in' || o.login === 'logged-out' || o.login === 'unknown' || o.login === 'error'
      ? o.login
      : 'unknown'
  const loginMethod =
    o.loginMethod === 'chatgpt' || o.loginMethod === 'oauth' || o.loginMethod === 'api-key' || o.loginMethod === 'browser'
      ? o.loginMethod
      : undefined
  const error = typeof o.error === 'string' && ERROR_CODES.has(o.error) ? (o.error as AgentErrorCode) : undefined
  const models = sanitizeModels(o.models)
  const defaultModel = sanitizeDefaultModel(o.defaultModel, models)
  const modelVariants = sanitizeModelVariants(o.modelVariants, models)
  return {
    id: o.id,
    install,
    ...(sanitizeText(o.version, 80) ? { version: sanitizeText(o.version, 80)! } : {}),
    command: sanitizeText(o.command, 256) ?? def.command,
    ...(sanitizeText(o.path, 1024) ? { path: sanitizeText(o.path, 1024)! } : {}),
    login,
    ...(loginMethod ? { loginMethod } : {}),
    models,
    ...(defaultModel ? { defaultModel } : {}),
    ...(Object.keys(modelVariants).length > 0 ? { modelVariants } : {}),
    ...(sanitizeText(o.configDir, 1024) ? { configDir: sanitizeText(o.configDir, 1024)! } : {}),
    configFound: o.configFound === true,
    ...(error ? { error } : {}),
  }
}

export function sanitizeAgentDetections(raw: unknown): AgentDetection[] {
  if (!Array.isArray(raw)) return []
  const out: AgentDetection[] = []
  for (const item of raw) {
    const det = sanitizeAgentDetection(item)
    if (det && !out.some((d) => d.id === det.id)) out.push(det)
  }
  return out
}

export function agentConfigDir(id: CliAgentId, ops: AgentHostOps): string {
  const env = ops.env
  if (id === 'codex') return nonEmptyString(env.CODEX_HOME) ? env.CODEX_HOME.trim() : ops.join(ops.home, '.codex')
  if (id === 'claude') {
    return nonEmptyString(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR.trim() : ops.join(ops.home, '.claude')
  }
  if (id === 'opencode') {
    return nonEmptyString(env.XDG_CONFIG_HOME)
      ? ops.join(env.XDG_CONFIG_HOME.trim(), 'opencode')
      : ops.join(ops.home, '.config', 'opencode')
  }
  if (id === 'pi') {
    return nonEmptyString(env.PI_CODING_AGENT_DIR)
      ? env.PI_CODING_AGENT_DIR.trim()
      : ops.join(ops.home, '.pi', 'agent')
  }
  if (id === 'oh-my-pi') {
    return nonEmptyString(env.PI_CODING_AGENT_DIR)
      ? env.PI_CODING_AGENT_DIR.trim()
      : ops.join(ops.home, '.omp', 'agent')
  }
  return nonEmptyString(env.DSH_HOME) ? env.DSH_HOME.trim() : ops.join(ops.home, '.dsh')
}

export function openCodeDataDir(ops: AgentHostOps): string {
  const env = ops.env
  if (nonEmptyString(env.XDG_DATA_HOME)) return ops.join(env.XDG_DATA_HOME.trim(), 'opencode')
  return ops.join(ops.home, '.local', 'share', 'opencode')
}

function safeRead(ops: AgentHostOps, path: string): string | undefined {
  try {
    return ops.readText(path)
  } catch {
    return undefined
  }
}

function safeExists(ops: AgentHostOps, path: string): boolean {
  try {
    return ops.exists(path)
  } catch {
    return false
  }
}

interface AgentDetectContext {
  id: CliAgentId
  def: AgentDefinition
  ops: AgentHostOps
  file: string
  version: string | undefined
  configDir: string
  ready: AgentDetection
  runOpts: (timeoutMs: number) => AgentRunOptions
}

async function detectCodex(ctx: AgentDetectContext): Promise<AgentDetection> {
  const { ops, file, configDir, ready, runOpts } = ctx
  const authPath = ops.join(configDir, 'auth.json')
  const cfgPath = ops.join(configDir, 'config.toml')
  const cachePath = ops.join(configDir, 'models_cache.json')
  const authFound = safeExists(ops, authPath)
  const cfgFound = safeExists(ops, cfgPath)
  const auth = parseCodexAuth(authFound ? safeRead(ops, authPath) : undefined)
  const cfg = parseCodexConfig(cfgFound ? safeRead(ops, cfgPath) : undefined)
  let discovered = parseCodexModels(safeRead(ops, cachePath))
  if (discovered.length === 0) {
    const modelsRes = await ops.run(file, ['debug', 'models'], runOpts(15000))
    if (modelsRes.ok || modelsRes.stdout !== '') discovered = parseCodexModels(modelsRes.stdout)
  }
  const ordered = orderModelsWithDefault(discovered, cfg.model)
  return {
    ...ready,
    configFound: authFound || cfgFound,
    login: auth.loggedIn ? 'logged-in' : 'logged-out',
    ...(auth.method ? { loginMethod: auth.method } : {}),
    models: ordered.models,
    ...(ordered.defaultModel ? { defaultModel: ordered.defaultModel } : {}),
  }
}

async function detectClaude(ctx: AgentDetectContext): Promise<AgentDetection> {
  const { ops, file, version, configDir, ready, runOpts } = ctx
  const settingsPath = ops.join(configDir, 'settings.json')
  const settingsFound = safeExists(ops, settingsPath)
  const localModels = parseClaudeSettings(settingsFound ? safeRead(ops, settingsPath) : undefined).models
  const manifestModels = claudeManifestModels(version)
  const models = orderModelsWithDefault([...localModels, ...manifestModels], localModels[0])
  const status = await ops.run(file, ['auth', 'status'], runOpts(6000))
  if (status.error === 'timeout') return { ...ready, login: 'error', configFound: settingsFound, models: models.models, ...(models.defaultModel ? { defaultModel: models.defaultModel } : {}), error: 'timeout' }
  if (status.error === 'spawn') return { ...ready, login: 'error', configFound: settingsFound, models: models.models, ...(models.defaultModel ? { defaultModel: models.defaultModel } : {}), error: 'spawn-failed' }
  if (status.error === 'aborted') return { ...ready, login: 'error', configFound: settingsFound, models: models.models, ...(models.defaultModel ? { defaultModel: models.defaultModel } : {}), error: 'aborted' }
  const parsed = parseClaudeStatus(status.stdout)
  const any = objectOf(status.stdout)
  if (!any) return { ...ready, login: 'error', configFound: settingsFound, models: models.models, ...(models.defaultModel ? { defaultModel: models.defaultModel } : {}), error: 'bad-output' }
  return {
    ...ready,
    configFound: settingsFound,
    login: parsed.loggedIn ? 'logged-in' : 'logged-out',
    ...(parsed.method ? { loginMethod: parsed.method } : {}),
    models: models.models,
    ...(models.defaultModel ? { defaultModel: models.defaultModel } : {}),
  }
}

async function detectOpenCode(ctx: AgentDetectContext): Promise<AgentDetection> {
  const { ops, file, configDir, ready, runOpts } = ctx
  const cfgPath = ops.join(configDir, 'opencode.json')
  const authPath = ops.join(openCodeDataDir(ops), 'auth.json')
  const cfgFound = safeExists(ops, cfgPath)
  const authFound = safeExists(ops, authPath)
  const cfg = parseOpenCodeConfig(cfgFound ? safeRead(ops, cfgPath) : undefined)
  const auth = parseOpenCodeAuth(authFound ? safeRead(ops, authPath) : undefined)
  // `/api/model` 带逐模型 variants（与 T3 Code 读 OpenCode provider list 同源）；只取 id+variants
  const apiRes = await ops.run(file, ['api', 'GET', '/api/model'], runOpts(15000))
  const api = parseOpenCodeApiModels(apiRes.stdout)
  let discovered = api.models
  if (discovered.length === 0) {
    const modelsRes = await ops.run(file, ['models'], runOpts(15000))
    discovered = modelsRes.stdout === '' && !modelsRes.ok
      ? []
      : parseOpenCodeModelsOutput(modelsRes.stdout)
  }
  const configuredModels = discovered.length > 0
    ? cfg.models.filter(model => !discovered.some(item => item === model || item.endsWith(`/${model}`)))
    : cfg.models
  const ordered = orderModelsWithDefault([...discovered, ...configuredModels], cfg.defaultModel)
  const modelVariants: Record<string, string[]> = {}
  for (const model of ordered.models) {
    const fromApi = api.modelVariants[model]
    const fromCfg = cfg.modelVariants?.[model]
    const list = fromApi ?? fromCfg
    if (list !== undefined) modelVariants[model] = [...list]
  }
  return {
    ...ready,
    configFound: cfgFound || authFound,
    login: auth.loggedIn ? 'logged-in' : 'logged-out',
    ...(auth.loggedIn ? { loginMethod: 'oauth' as const } : {}),
    models: ordered.models,
    ...(ordered.defaultModel ? { defaultModel: ordered.defaultModel } : {}),
    ...(Object.keys(modelVariants).length > 0 ? { modelVariants } : {}),
  }
}

async function detectDeepSeekHarness(ctx: AgentDetectContext): Promise<AgentDetection> {
  const { ops, file, configDir, ready } = ctx
  const credPath = ops.join(configDir, '.credentials.yaml')
  const settingsPathImported = ops.join(configDir, 'settings.yaml.imported')
  const settingsPathAlt = ops.join(configDir, 'settings.yaml')
  const profilePatchPath = ops.join(configDir, 'profiles', 'headless', 'cordis.patch.yml')
  const credFound = safeExists(ops, credPath)
  const settingsFound = safeExists(ops, settingsPathImported) || safeExists(ops, settingsPathAlt)
  const cred = parseDshCredentials(credFound ? safeRead(ops, credPath) : undefined)
  const settingsRaw = safeExists(ops, settingsPathImported)
    ? safeRead(ops, settingsPathImported)
    : safeExists(ops, settingsPathAlt)
      ? safeRead(ops, settingsPathAlt)
      : undefined
  const profilePatchRaw = safeRead(ops, profilePatchPath)
  const settingsSel = parseDshSelection(settingsRaw)
  const patchSel = parseDshSelection(profilePatchRaw)
  const selection: DshSelection = patchSel.model ? patchSel : settingsSel
  const provider = selection.provider ?? 'deepseek-official'
  const catalog: string[] = []
  let officialIds: string[] = []
  const piProviders = parseDshPiAiProviders(profilePatchRaw)
  for (const root of dshPackageRoots(file, ops)) {
    const officialJs = safeRead(ops, ops.join(root, 'node_modules', '@deepseek-ai', 'dsh-llm-deepseek', 'lib', 'index.js'))
    const parsedOfficial = parseDshOfficialModels(officialJs)
    if (parsedOfficial.length > 0) officialIds = parsedOfficial
    for (const piProvider of piProviders) {
      const data = safeRead(ops, ops.join(root, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data', `${piProvider}.json`))
      for (const model of parsePiAiProviderModels(data)) addUniqueModel(catalog, `${piProvider}/${model}`)
    }
    if (officialIds.length > 0 || catalog.length > 0) break
  }
  for (const model of officialIds) addUniqueModel(catalog, `deepseek-official/${model}`)
  const configured = selection.model ? `${provider}/${selection.model}` : undefined
  const modelsWithConfigured = [...catalog]
  if (configured !== undefined) addUniqueModel(modelsWithConfigured, configured)
  const preferred = configured !== undefined && catalog.includes(configured)
    ? configured
    : catalog[0] ?? configured
  const ordered = orderModelsWithDefault(modelsWithConfigured, preferred)
  return {
    ...ready,
    configFound: credFound || settingsFound,
    login: cred.loggedIn ? 'logged-in' : 'logged-out',
    ...(cred.loggedIn ? { loginMethod: 'browser' as const } : {}),
    models: ordered.models,
    ...(ordered.defaultModel ? { defaultModel: ordered.defaultModel } : {}),
  }
}

async function detectPi(ctx: AgentDetectContext): Promise<AgentDetection> {
  const { ops, file, configDir, ready, runOpts } = ctx
  const authPath = ops.join(configDir, 'auth.json')
  const modelsPath = ops.join(configDir, 'models.json')
  const settingsPath = ops.join(configDir, 'settings.json')
  const authFound = safeExists(ops, authPath)
  const modelsFound = safeExists(ops, modelsPath)
  const settingsFound = safeExists(ops, settingsPath)
  const auth = parsePiAuth(authFound ? safeRead(ops, authPath) : undefined)
  const settings = parsePiSettings(settingsFound ? safeRead(ops, settingsPath) : undefined)
  const listRes = await ops.run(file, ['--list-models'], runOpts(20000))
  const configFound = authFound || modelsFound || settingsFound
  if (listRes.error === 'timeout' || listRes.error === 'spawn' || listRes.error === 'aborted') {
    const err = listRes.error === 'timeout' ? 'timeout' : listRes.error === 'spawn' ? 'spawn-failed' : 'aborted'
    return { ...ready, login: 'error', configFound, error: err }
  }
  const models = parsePiModelsOutput(listRes.stdout)
  const loggedIn = auth.loggedIn || models.length > 0
  const method = auth.method ?? (loggedIn ? 'api-key' : undefined)
  const ordered = orderModelsWithDefault(models, settings.defaultModel)
  return {
    ...ready,
    configFound,
    login: loggedIn ? 'logged-in' : 'logged-out',
    ...(method ? { loginMethod: method } : {}),
    models: ordered.models,
    ...(ordered.defaultModel ? { defaultModel: ordered.defaultModel } : {}),
  }
}

async function detectOhMyPi(ctx: AgentDetectContext): Promise<AgentDetection> {
  const { ops, file, configDir, ready, runOpts } = ctx
  const cfgPath = ops.join(configDir, 'config.yml')
  const modelsPath = ops.join(configDir, 'models.yml')
  const mcpPath = ops.join(configDir, 'mcp.json')
  const configFound = safeExists(ops, cfgPath) || safeExists(ops, modelsPath) || safeExists(ops, mcpPath)
  const defaultModel = parseOmpDefaultModel(safeRead(ops, cfgPath))
  const listRes = await ops.run(file, ['models', '--json'], runOpts(20000))
  if (listRes.error === 'timeout' || listRes.error === 'spawn' || listRes.error === 'aborted') {
    const err = listRes.error === 'timeout' ? 'timeout' : listRes.error === 'spawn' ? 'spawn-failed' : 'aborted'
    return { ...ready, login: 'error', configFound, error: err }
  }
  const models = parseOmpModelsJson(listRes.stdout)
  const loggedIn = models.length > 0
  const ordered = orderModelsWithDefault(models, defaultModel)
  return {
    ...ready,
    configFound,
    login: loggedIn ? 'logged-in' : 'logged-out',
    models: ordered.models,
    ...(ordered.defaultModel ? { defaultModel: ordered.defaultModel } : {}),
  }
}

interface AgentAdapter {
  detect: (ctx: AgentDetectContext) => Promise<AgentDetection>
  chat: (ctx: AgentChatContext) => AgentChatPlan
  reasoningArgs: (reasoning: string | undefined) => string[]
}

const AGENT_ADAPTERS: Record<CliAgentId, AgentAdapter> = {
  codex: { detect: detectCodex, chat: codexChatPlan, reasoningArgs: codexReasoningArgs },
  claude: { detect: detectClaude, chat: claudeChatPlan, reasoningArgs: claudeReasoningArgs },
  opencode: { detect: detectOpenCode, chat: openCodeChatPlan, reasoningArgs: noReasoningArgs },
  'deepseek-harness': {
    detect: detectDeepSeekHarness,
    chat: deepSeekHarnessChatPlan,
    reasoningArgs: noReasoningArgs,
  },
  pi: { detect: detectPi, chat: piChatPlan, reasoningArgs: piReasoningArgs },
  'oh-my-pi': { detect: detectOhMyPi, chat: ohMyPiChatPlan, reasoningArgs: ohMyPiReasoningArgs },
}

export async function detectAgent(
  id: CliAgentId,
  pref: { command?: string } | undefined,
  ops: AgentHostOps,
  detectOptions?: AgentDetectOptions,
): Promise<AgentDetection> {
  const force = detectOptions?.force === true
  const runOpts = (timeoutMs: number): AgentRunOptions => ({ timeoutMs, ...(force ? { force: true } : {}) })
  const def = agentDefinition(id)
  const override = pref?.command?.trim()
  const command = sanitizeText(override, 256) ?? def.command
  const configDir = agentConfigDir(id, ops)
  const base: AgentDetection = {
    id,
    install: 'missing',
    command,
    login: 'unknown',
    models: [],
    configDir,
    configFound: false,
  }

  const file = ops.resolveExecutable(id, def.command, override || undefined)
  if (!file) return base
  const safePath = sanitizeText(file, 1024)

  const versionRes = await ops.run(file, ['--version'], runOpts(5000))
  if (versionRes.error === 'timeout') return { ...base, path: safePath, install: 'error', error: 'timeout' }
  if (versionRes.error === 'spawn') return { ...base, path: safePath, install: 'error', error: 'spawn-failed' }
  if (versionRes.error === 'aborted') return { ...base, path: safePath, install: 'error', error: 'aborted' }
  const version = parseVersionText(versionRes.stdout) ?? parseVersionText(versionRes.stderr)
  if (!versionRes.ok && version === undefined) {
    return { ...base, path: safePath, install: 'error', error: 'spawn-failed' }
  }

  const ready: AgentDetection = {
    ...base,
    install: 'ready',
    ...(version ? { version } : {}),
    ...(safePath ? { path: safePath } : {}),
  }

  return AGENT_ADAPTERS[id].detect({
    id,
    def,
    ops,
    file,
    version,
    configDir,
    ready,
    runOpts,
  })
}

export async function detectAgents(
  prefs: Partial<Record<CliAgentId, { command?: string }>> | undefined,
  ops: AgentHostOps,
  options?: AgentDetectOptions,
): Promise<AgentDetection[]> {
  return Promise.all(CLI_AGENTS.map((def) => detectAgent(def.id, prefs?.[def.id], ops, options)))
}

export function agentDetectionUsable(det: AgentDetection | undefined): boolean {
  return det !== undefined && det.install === 'ready' && det.login === 'logged-in'
}

export function sanitizeAgentLoginResult(raw: unknown): AgentLoginResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, state: 'failed', reason: 'login-failed' }
  }
  const o = raw as Record<string, unknown>
  const state =
    o.state === 'waiting' || o.state === 'logged-in' || o.state === 'failed' || o.state === 'not-installed'
      ? o.state
      : 'failed'
  const reason = typeof o.reason === 'string' && ERROR_CODES.has(o.reason) ? (o.reason as AgentErrorCode) : undefined
  const ok = o.ok === true && state !== 'failed' && state !== 'not-installed'
  return { ok, state, ...(reason ? { reason } : {}) }
}

/* ------------------------------------------------------------ 登录动作 */

export function agentLoginArgs(id: CliAgentId): readonly string[] {
  return agentDefinition(id).loginArgs
}

export async function loginAgent(
  id: CliAgentId,
  command: string | undefined,
  ops: AgentHostOps,
): Promise<AgentLoginResult> {
  const def = agentDefinition(id)
  const override = command?.trim() || undefined
  const file = ops.resolveExecutable(id, def.command, override)
  if (!file) return { ok: false, state: 'not-installed', reason: 'not-installed' }
  const opened = await ops
    .openTerminal(id, file, agentLoginArgs(id), ops.env)
    .catch(() => ({ ok: false, reason: 'open-terminal-failed' as const }))
  if (!opened.ok) return { ok: false, state: 'failed', reason: opened.reason ?? 'open-terminal-failed' }
  return { ok: true, state: 'waiting' }
}

export function reduceAgentAction(state: AgentActionState, event: AgentActionEvent): AgentActionState {
  switch (event.type) {
    case 'reset':
      return { phase: 'idle' }
    case 'login-start':
      return { phase: 'starting' }
    case 'login-result':
      if (!event.result.ok) {
        return {
          phase: 'failed',
          reason: event.result.reason ?? (event.result.state === 'not-installed' ? 'not-installed' : 'login-failed'),
        }
      }
      return event.result.state === 'logged-in' ? { phase: 'success' } : { phase: 'waiting' }
    case 'detect-start':
      if (state.phase === 'starting') return state
      return { phase: 'checking' }
    case 'failed':
      return { phase: 'failed', reason: event.reason }
    case 'detection':
      if (agentDetectionUsable(event.detection)) return { phase: 'success' }
      if (state.phase === 'waiting') return state
      if (state.phase === 'checking') {
        if (event.detection.install === 'error' || event.detection.login === 'error') {
          return { phase: 'failed', reason: event.detection.error ?? 'spawn-failed' }
        }
        return { phase: 'idle' }
      }
      if (state.phase === 'success') return { phase: 'idle' }
      return state
  }
}

/* ------------------------------------------------------------ 与 Qua 模型选择同步 */

/**
 * CLI Agent 在本次会话里按实时检测结果生成模型配置：
 * 只有「已安装 + 已登录」才出现；登出/卸载/未装立即移除，不保留假可用。
 */
export function syncAgentConfigs(ai: AiPrefs, detections: readonly AgentDetection[]): AiPrefs {
  const byId = new Map<CliAgentId, AgentDetection>()
  for (const det of detections) {
    if (det && isCliAgentId(det.id)) byId.set(det.id, det)
  }
  const nonAgent = ai.configs.filter((c) => c.agent === undefined)
  const existing = new Map<CliAgentId, AiConfig>()
  for (const cfg of ai.configs) {
    if (cfg.agent !== undefined) existing.set(cfg.agent, cfg)
  }
  const agentConfigs: AiConfig[] = []
  for (const def of CLI_AGENTS) {
    const det = byId.get(def.id)
    if (!det || !agentDetectionUsable(det)) continue
    const models = det.models.length > 0 ? det.models : ['default']
    const prev = existing.get(def.id)
    const preferred = det.defaultModel !== undefined && models.includes(det.defaultModel) ? det.defaultModel : undefined
    const defaultModel = prev && models.includes(prev.defaultModel)
      ? prev.defaultModel
      : preferred ?? models[0]!
    const modelVariants: Record<string, string[]> = {}
    if (det.modelVariants !== undefined) {
      for (const model of models) {
        const variants = det.modelVariants[model]
        if (Array.isArray(variants)) modelVariants[model] = [...variants]
      }
    }
    agentConfigs.push({
      id: agentConfigId(def.id),
      name: def.name,
      baseUrl: `${def.name} CLI`,
      models,
      defaultModel,
      agent: def.id,
      ...(Object.keys(modelVariants).length > 0 ? { modelVariants } : {}),
    })
  }
  return { ...ai, configs: [...nonAgent, ...agentConfigs] }
}

/* ------------------------------------------------------------ CLI 作为对话后端 */

export interface AgentMcpConfig {
  url: string
  token: string
}

export interface AgentChatOptions {
  /** 受信系统指令（不拼进用户原文，也不放上下文数据） */
  system?: string
  reasoning?: string
  mcp?: AgentMcpConfig
  /** 启用且权限允许的外部 MCP 服务器（主进程已校验/解析 token；token 仍只进 env） */
  externalMcp?: readonly AgentExternalMcpServer[]
  /** 宿主现有环境（只读，用于合并 OpenCode 已有 OPENCODE_CONFIG_CONTENT 等） */
  baseEnv?: Record<string, string | undefined>
  /** 原生 CLI 会话：经 runAgentChat 校验 scope 后传入，普通/探测调用不带 */
  nativeCli?: { mode: 'create' } | { mode: 'resume'; nativeId: string }
}

export interface AgentChatPlan {
  args: readonly string[]
  promptViaStdin: boolean
  /** 附加到子进程 env 的键（token 不进 argv） */
  env?: Record<string, string>
  /** DeepSeek Harness 每次调用写入临时 `--patch` 文件的内容（不含 token） */
  mcpPatch?: string
  /** Claude Code 每次调用写入临时 `--mcp-config` 文件的内容与前缀（不含 token，路径不进 plan.args） */
  mcpConfig?: { prefix: string; content: string }
  /** Pi 每次调用写入临时扩展并通过 `-e builtin:mcp -e <path>` 注册本次 MCP（不含 token） */
  mcpExtension?: { prefix: string; content: string }
  /** Omp 每次调用写入工作目录的项目级配置文件（如 `.omp/mcp.json`；token 只以 env 引用出现） */
  workFiles?: readonly { path: string; content: string }[]
}

const MCP_TOKEN_ENV = 'QUA_API_TOKEN'

/** MCP 临时配置写失败而剥离 MCP 时补进文本提示的降级说明（不含 URL/token）。 */
export const AGENT_MCP_UNAVAILABLE_NOTE =
  'Qua MCP tools are unavailable in this session because MCP setup failed; do not claim to use them, and tell the user that note tools are unavailable.'

/** MCP 参数只接受实际可用的 URL/token；坏值静默丢弃，聊天本身不被拖垮 */
function sanitizeMcp(mcp: AgentMcpConfig | undefined): AgentMcpConfig | null {
  if (!mcp) return null
  const url = typeof mcp.url === 'string' ? mcp.url.trim() : ''
  const token = typeof mcp.token === 'string' ? mcp.token : ''
  if (!url || !token || token.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(token)) return null
  if (/["'\\]/.test(url) || !isMachineMcpUrl(url)) return null
  return { url, token }
}

const MAX_EXTERNAL_MCP = 8

interface SanitizedExternalMcp {
  name: string
  slug: string
  transport: 'http' | 'sse'
  url: string
  headers: { name: string; value: string }[]
  token?: string
}

/** 外部服务器再过一次形状校验：坏 URL/头部/token 整条丢弃，不静默降级成匿名访问 */
function sanitizeExternalMcp(list: readonly AgentExternalMcpServer[] | undefined): SanitizedExternalMcp[] {
  if (!Array.isArray(list) || list.length === 0) return []
  const used = new Set<string>(['qua'])
  const out: SanitizedExternalMcp[] = []
  for (let i = 0; i < list.length && out.length < MAX_EXTERNAL_MCP; i++) {
    const item = list[i]
    if (!item || typeof item !== 'object') continue
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (name === '' || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) continue
    const transport = item.transport === 'sse' ? 'sse' : item.transport === 'http' ? 'http' : null
    if (transport === null) continue
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    if (url === '' || /["'\\]/.test(url) || parseExternalMcpUrl(url) === null) continue
    const headerResult = normalizeExternalMcpHeaders(item.headers)
    if (headerResult.issues.length > 0) continue
    let token: string | undefined
    if (item.token !== undefined) {
      if (typeof item.token !== 'string' || item.token === '' || item.token.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(item.token)) continue
      token = item.token
    }
    out.push({
      name,
      slug: externalMcpSlug(name, i, used),
      transport,
      url,
      headers: headerResult.headers ? [...headerResult.headers] : [],
      ...(token !== undefined ? { token } : {}),
    })
  }
  return out
}

function externalTokenEnv(index: number): string {
  return `QUA_EXT_MCP_${index}_TOKEN`
}

function externalHeaderEnv(index: number, headerIndex: number): string {
  return `QUA_EXT_MCP_${index}_HDR_${headerIndex}`
}

function addExternalEnv(env: Record<string, string>, servers: readonly SanitizedExternalMcp[]): void {
  servers.forEach((server, index) => {
    if (server.token !== undefined) env[externalTokenEnv(index)] = server.token
    server.headers.forEach((header, headerIndex) => {
      env[externalHeaderEnv(index, headerIndex)] = header.value
    })
  })
}

function externalHeadersForClaude(server: SanitizedExternalMcp, index: number): Record<string, string> {
  const headers: Record<string, string> = {}
  server.headers.forEach((header, headerIndex) => {
    headers[header.name] = `\${${externalHeaderEnv(index, headerIndex)}}`
  })
  if (server.token !== undefined) headers.Authorization = `Bearer \${${externalTokenEnv(index)}}`
  return headers
}

function externalHeadersForOpenCode(server: SanitizedExternalMcp, index: number): Record<string, string> {
  const headers: Record<string, string> = {}
  server.headers.forEach((header, headerIndex) => {
    headers[header.name] = `{env:${externalHeaderEnv(index, headerIndex)}}`
  })
  if (server.token !== undefined) headers.Authorization = `Bearer {env:${externalTokenEnv(index)}}`
  return headers
}

function dshMcpClientItem(options: {
  id: string
  serverName: string
  transport: string
  url: string
  headers: { name: string; expression: string }[]
}): string[] {
  const lines = [
    `    - id: ${options.id}`,
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    `        serverName: ${options.serverName}`,
    `        transport: ${options.transport}`,
    `        url: ${JSON.stringify(options.url)}`,
  ]
  if (options.headers.length > 0) {
    lines.push('        headers:')
    for (const header of options.headers) lines.push(`          ${header.name}: ${header.expression}`)
  }
  return lines
}

function dshExternalMcpItems(servers: readonly SanitizedExternalMcp[]): string[] {
  const lines: string[] = []
  servers.forEach((server, index) => {
    const headers: { name: string; expression: string }[] = []
    server.headers.forEach((header, headerIndex) => {
      headers.push({
        name: header.name,
        expression: `!!js '\`\${process.env.${externalHeaderEnv(index, headerIndex)}}\`'`,
      })
    })
    if (server.token !== undefined) {
      headers.push({
        name: 'Authorization',
        expression: `!!js '\`Bearer \${process.env.${externalTokenEnv(index)}}\`'`,
      })
    }
    lines.push(
      ...dshMcpClientItem({
        id: `ext-mcp-${server.slug}`,
        serverName: server.slug,
        transport: server.transport === 'sse' ? 'sse' : 'streamable-http',
        url: server.url,
        headers,
      }),
    )
  })
  return lines
}

/**
 * DeepSeek Harness 的 `--patch` 覆盖文件：只插入一个 MCP client 条目到本次调用，
 * 不碰用户 `$DSH_HOME`。token 走 env + `!!js` 引用，不落盘、不进 argv。
 */
export function dshMcpPatch(mcp: AgentMcpConfig | undefined): string | null {
  const clean = sanitizeMcp(mcp)
  if (!clean) return null
  return [
    '- insert:',
    ...dshMcpClientItem({
      id: 'qua-mcp',
      serverName: 'qua',
      transport: 'streamable-http',
      url: clean.url,
      headers: [{ name: 'Authorization', expression: `!!js '\`Bearer \${process.env.${MCP_TOKEN_ENV}}\`'` }],
    }),
    '',
  ].join('\n')
}

function openCodeMcpEntry(mcp: AgentMcpConfig): Record<string, unknown> {
  return {
    type: 'remote',
    url: mcp.url,
    headers: { Authorization: `Bearer {env:${MCP_TOKEN_ENV}}` },
    oauth: false,
    disabled: false,
    codemode: false,
  }
}

function openCodeExternalEntry(server: SanitizedExternalMcp, index: number): Record<string, unknown> {
  const headers = externalHeadersForOpenCode(server, index)
  return {
    type: 'remote',
    url: server.url,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    oauth: false,
    disabled: false,
    codemode: false,
  }
}

const CLAUDE_DISALLOWED_BUILTIN_TOOLS = [
  'WebSearch',
  'WebFetch',
  'Bash',
  'PowerShell',
  'REPL',
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Glob',
  'Grep',
  'LS',
  'Task',
  'TodoWrite',
  'AskUserQuestion',
  'Skill',
] as const

/**
 * OpenCode 的内置工具一律显式 deny：`--auto` 只放行未显式拒绝的工具，
 * MCP 工具由通配 allow 继续可用。覆盖 v2 权限动作名与旧版工具名。
 */
const OPENCODE_DENIED_PERMISSIONS: Readonly<Record<string, 'deny'>> = {
  read: 'deny',
  edit: 'deny',
  write: 'deny',
  patch: 'deny',
  multi_edit: 'deny',
  notebooks: 'deny',
  shell: 'deny',
  bash: 'deny',
  glob: 'deny',
  grep: 'deny',
  list: 'deny',
  task: 'deny',
  webfetch: 'deny',
  websearch: 'deny',
  skill: 'deny',
  subagent: 'deny',
  browser: 'deny',
  external_directory: 'deny',
  question: 'deny',
  doom_loop: 'deny',
  todo: 'deny',
  todowrite: 'deny',
  todoread: 'deny',
  codemode: 'deny',
  image: 'deny',
  video: 'deny',
  artifact: 'deny',
  machine: 'deny',
  cross: 'deny',
  session: 'deny',
  cancel: 'deny',
  wait: 'deny',
  cd: 'deny',
  env: 'deny',
  classify: 'deny',
  automation: 'deny',
  input: 'deny',
  lsp: 'deny',
}

function openCodePermissions(existing: unknown): Record<string, unknown> {
  if (typeof existing === 'string' && existing !== '') {
    return { '*': existing, ...OPENCODE_DENIED_PERMISSIONS }
  }
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    return { ...(existing as Record<string, unknown>), ...OPENCODE_DENIED_PERMISSIONS }
  }
  return { ...OPENCODE_DENIED_PERMISSIONS }
}

/** 保留已有 OPENCODE_CONFIG_CONTENT 的字段与 MCP servers，叠加 Qua/外部服务器并强制禁用内置工具；非 JSON 对象安全忽略 */
function mergeOpenCodeConfig(existing: string | undefined, incoming: Record<string, unknown>): string {
  let base: Record<string, unknown> = {}
  if (typeof existing === 'string' && existing.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(existing)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>
      }
    } catch {
      /* 非法 JSON：退回只含本次注入的配置 */
    }
  }
  const mcpBag = base.mcp && typeof base.mcp === 'object' && !Array.isArray(base.mcp)
    ? { ...(base.mcp as Record<string, unknown>) }
    : {}
  const servers = mcpBag.servers && typeof mcpBag.servers === 'object' && !Array.isArray(mcpBag.servers)
    ? { ...(mcpBag.servers as Record<string, unknown>) }
    : {}
  for (const [name, entry] of Object.entries(incoming)) servers[name] = entry
  return JSON.stringify({
    ...base,
    mcp: { ...mcpBag, servers },
    permission: openCodePermissions(base.permission),
  })
}

/** OpenCode 的变体随 `--model provider/model#variant` 传入；未知/非法档位不附加。 */
function openCodeModelArg(modelToken: string, reasoning: string | undefined): string {
  if (modelToken === 'default' || reasoning === undefined || reasoning === '') return modelToken
  if (!modelToken.includes('/') || modelToken.includes('#')) return modelToken
  const variant = openCodeVariantFromOptionId(reasoning)
  return variant === null ? modelToken : `${modelToken}#${variant}`
}

/** OpenCode ACP 常驻工作进程的基础环境：固定权限映射（内置工具 deny、其余 allow），不绑定模型或每次运行的 MCP。 */
export function openCodeAcpWorkerEnv(baseEnv: Record<string, string | undefined>): Record<string, string> {
  let config: Record<string, unknown> = {}
  const raw = baseEnv.OPENCODE_CONFIG_CONTENT
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = parseAcpObject(JSON.parse(raw))
      if (parsed) config = { ...parsed }
    } catch {
      /* 非法 JSON 退回只含本次权限配置 */
    }
  }
  const perm = parseAcpObject(config.permission)
  const nextPerm: Record<string, unknown> = perm ? { ...perm } : {}
  if (nextPerm['*'] !== 'deny') nextPerm['*'] = 'allow'
  config.permission = nextPerm
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }
}

/**
 * ACP 模式单次运行的进程环境：保留基础配置但剥离本次运行的模型与
 * `qua`/外部 MCP 声明（它们在 session 级通过 `set_config_option` / `session/new.mcpServers` 注入，
 * 令牌不会滞留到常驻进程环境里）；内置工具禁用清单与 allow 权限保持不变。
 */
function openCodeAcpEnv(
  planEnv: Record<string, string> | undefined,
  mcp: AgentMcpConfig | undefined,
  externalMcp: readonly AgentExternalMcpServer[] | undefined,
): Record<string, string> | undefined {
  const baseEnv: Record<string, string> = { ...(planEnv ?? {}) }
  for (const key of Object.keys(baseEnv)) {
    if (key === MCP_TOKEN_ENV || key.startsWith('QUA_EXT_MCP_')) delete baseEnv[key]
  }
  let config: Record<string, unknown> = {}
  const raw = baseEnv.OPENCODE_CONFIG_CONTENT
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = parseAcpObject(JSON.parse(raw))
      if (parsed) config = { ...parsed }
    } catch {
      /* 非法 JSON 退回仅本次注入的配置 */
    }
  }
  const injected = new Set<string>()
  if (sanitizeMcp(mcp)) injected.add('qua')
  for (const server of sanitizeExternalMcp(externalMcp)) injected.add(server.slug)
  const mcpBag = parseAcpObject(config.mcp)
  if (mcpBag) {
    const servers = parseAcpObject(mcpBag.servers)
    if (servers) {
      const nextServers: Record<string, unknown> = { ...servers }
      for (const slug of injected) delete nextServers[slug]
      config.mcp = { ...mcpBag, servers: nextServers }
    }
  }
  const perm = parseAcpObject(config.permission)
  const nextPerm: Record<string, unknown> = perm ? { ...perm } : {}
  if (nextPerm['*'] !== 'deny') nextPerm['*'] = 'allow'
  config.permission = nextPerm
  baseEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
  return baseEnv
}

/** 单次运行的 MCP 服务器清单（ACP `session/new.mcpServers`）：每会话独立，令牌只随本次会话参数走。 */
function acpMcpServers(req: Pick<AgentChatRequest, 'mcp' | 'externalMcp'>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const mcp = sanitizeMcp(req.mcp)
  if (mcp) {
    out.push({
      name: 'qua',
      type: 'http',
      url: mcp.url,
      headers: [{ name: 'Authorization', value: `Bearer ${mcp.token}` }],
    })
  }
  for (const server of sanitizeExternalMcp(req.externalMcp)) {
    const headers = server.headers.map(header => ({ name: header.name, value: header.value }))
    if (server.token !== undefined) headers.push({ name: 'Authorization', value: `Bearer ${server.token}` })
    out.push({
      name: server.slug,
      type: server.transport === 'sse' ? 'sse' : 'http',
      url: server.url,
      ...(headers.length > 0 ? { headers } : {}),
    })
  }
  return out
}

/** 用能力表做白名单：未知/不支持/空档一律不发送 */
function cliReasoningOption(agent: CliAgentId, reasoning: string | undefined) {
  if (reasoning === undefined || reasoning === '') return undefined
  return reasoningCapability('', '', agent).options.find((o) => o.id === reasoning)
}

function thinkingFlagArgs(agent: CliAgentId, reasoning: string | undefined): string[] {
  const value = cliReasoningOption(agent, reasoning)?.fields['--thinking']
  return typeof value === 'string' ? ['--thinking', value] : []
}

function codexReasoningArgs(reasoning: string | undefined): string[] {
  const value = cliReasoningOption('codex', reasoning)?.fields.model_reasoning_effort
  return typeof value === 'string' ? ['-c', `model_reasoning_effort=${value}`] : []
}

function claudeReasoningArgs(reasoning: string | undefined): string[] {
  const value = cliReasoningOption('claude', reasoning)?.fields['--effort']
  return typeof value === 'string' ? ['--effort', value] : []
}

function noReasoningArgs(): string[] {
  return []
}

function piReasoningArgs(reasoning: string | undefined): string[] {
  return thinkingFlagArgs('pi', reasoning)
}

function ohMyPiReasoningArgs(reasoning: string | undefined): string[] {
  return thinkingFlagArgs('oh-my-pi', reasoning)
}

function dshReasoningEffort(reasoning: string | undefined): string | undefined {
  if (reasoning === undefined || reasoning === '') return undefined
  const option = reasoningCapability('', '', 'deepseek-harness').options.find((o) => o.id === reasoning)
  const value = option?.fields.reasoningEffort
  return typeof value === 'string' ? value : undefined
}

function dshModelSelection(token: string): { provider: string; model: string } | null {
  if (token === 'default') return null
  const slash = token.indexOf('/')
  const provider = slash > 0 ? token.slice(0, slash) : 'deepseek-official'
  const model = slash > 0 ? token.slice(slash + 1) : token
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(provider)) return null
  if (!isSafeModelToken(model)) return null
  return { provider, model }
}

/**
 * DSH headless 默认禁用托管凭据库（见官方文档）；Qua 复用本机 DSH 已保存的登录，
 * 通过本次临时覆盖层恢复官方凭据读取，不改变用户 profile，也不把 token 读进 Qua。
 */
const DSH_HEADLESS_CREDENTIALS_PATCH = [
  '- id: credentials',
  '  disabled: false',
  '- id: authorization',
  '  disabled: false',
  '- id: deepseek-account',
  '  disabled: false',
  '',
].join('\n')

/** 笔记助手不需要联网/终端/文件/子代理工具：禁用 DSH 的内置工具插件，只留 MCP 注入的工具面 */
const DSH_ASSISTANT_ISOLATION_PATCH = [
  'tool-web',
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'tool-fs',
  'tool-fs-search',
  'tool-subagent',
  'tool-subagent-fork',
  'tool-subagent-control',
  'tool-subagent-list-agents',
  'tool-workflow',
  'tool-skill',
  'tool-goal',
  'tool-todo',
  'tool-working-directory',
  'agent-instructions',
  'web',
  'web-search-deepseek',
  'web-deepseek-api',
  'web-fetch-http',
]
  .flatMap((id) => [`- id: ${id}`, '  disabled: true'])
  .join('\n') + '\n'

/** DSH 每次调用合成一个 `--patch`：凭据恢复、禁用无关工具、模型/思考默认值与可选 MCP 客户端都从临时覆盖层进入 */
function dshInvocationPatch(
  mcp: AgentMcpConfig | null,
  modelToken: string,
  reasoning: string | undefined,
  external: readonly SanitizedExternalMcp[],
  promptText?: string,
): string {
  const selection = dshModelSelection(modelToken)
  const effort = dshReasoningEffort(reasoning)
  const modelPatch = selection
    ? [
        '- id: agent-default-model',
        '  config:',
        `    provider: ${JSON.stringify(selection.provider)}`,
        `    model: ${JSON.stringify(selection.model)}`,
        ...(effort ? [`    reasoningEffort: ${effort}`] : []),
        '',
      ].join('\n')
    : ''
  const items: string[] = []
  if (mcp) {
    items.push(
      ...dshMcpClientItem({
        id: 'qua-mcp',
        serverName: 'qua',
        transport: 'streamable-http',
        url: mcp.url,
        headers: [{ name: 'Authorization', expression: `!!js '\`Bearer \${process.env.${MCP_TOKEN_ENV}}\`'` }],
      }),
    )
  }
  items.push(...dshExternalMcpItems(external))
  const mcpPatch = items.length > 0 ? ['- insert:', ...items, ''].join('\n') : ''
  const systemPatch = promptText !== undefined && promptText.trim() !== ''
    ? ['- id: system-prompt', '  config:', `    personaSuffix: ${JSON.stringify(promptText)}`, ''].join('\n')
    : ''
  return `${DSH_HEADLESS_CREDENTIALS_PATCH}${DSH_ASSISTANT_ISOLATION_PATCH}${systemPatch}${modelPatch}${mcpPatch}`
}

export function agentChatArgs(
  agent: CliAgentId,
  model: string,
  opts?: AgentChatOptions,
): AgentChatPlan | null {
  const modelToken = normalizeCliModel(model)
  if (modelToken === null) return null
  const modelArgs = modelToken === 'default' ? [] : ['--model', modelToken]
  const mcp = sanitizeMcp(opts?.mcp)
  const external = sanitizeExternalMcp(opts?.externalMcp)
  const envBag: Record<string, string> = {}
  if (mcp) envBag[MCP_TOKEN_ENV] = mcp.token
  addExternalEnv(envBag, external)
  const env: Record<string, string> | undefined = Object.keys(envBag).length > 0 ? envBag : undefined
  return AGENT_ADAPTERS[agent].chat({
    modelToken,
    modelArgs,
    options: opts,
    mcp,
    external,
    env,
    reasoningArgs: AGENT_ADAPTERS[agent].reasoningArgs(opts?.reasoning),
  })

}

interface AgentChatContext {
  modelToken: string
  modelArgs: string[]
  options: AgentChatOptions | undefined
  mcp: AgentMcpConfig | null
  external: readonly SanitizedExternalMcp[]
  env: Record<string, string> | undefined
  reasoningArgs: string[]
}

function codexChatPlan(ctx: AgentChatContext): AgentChatPlan {
  const { mcp, external, env, reasoningArgs, modelArgs, options } = ctx
  const native = options?.nativeCli
  const codexArgs: string[] = ['-c', 'web_search=disabled']
  const developerInstructions = options?.system ?? ''
  if (developerInstructions !== '') {
    codexArgs.push('-c', `developer_instructions=${JSON.stringify(developerInstructions)}`)
  }
  if (mcp) {
    // 逐键 -c 不出现引号：Windows 走 .cmd 包装时也不会撞上 cmd 引号拒绝
    codexArgs.push(
      '-c', `mcp_servers.qua.url=${mcp.url}`,
      '-c', `mcp_servers.qua.bearer_token_env_var=${MCP_TOKEN_ENV}`,
      '-c', 'mcp_servers.qua.tool_timeout_sec=900',
    )
  }
  external.forEach((server, index) => {
    codexArgs.push('-c', `mcp_servers.${server.slug}.url=${server.url}`)
    if (server.token !== undefined) {
      codexArgs.push('-c', `mcp_servers.${server.slug}.bearer_token_env_var=${externalTokenEnv(index)}`)
    }
    server.headers.forEach((header, headerIndex) => {
      codexArgs.push(
        '-c',
        `mcp_servers.${server.slug}.env_http_headers.${header.name}=${externalHeaderEnv(index, headerIndex)}`,
      )
    })
  })
  codexArgs.push(...reasoningArgs)
  return {
    // `codex exec resume --help` 不接受 --sandbox；用官方 config 字段显式钉住 read-only，
    // 不依赖恢复线程时隐式保留权限（protocol/config_types.rs SandboxMode）。
    args: native?.mode === 'resume'
      ? ['exec', 'resume', '-c', 'sandbox_mode=read-only', '--skip-git-repo-check', '--json', ...codexArgs, ...modelArgs, native.nativeId, '-']
      : ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json', ...codexArgs, ...modelArgs, '-'],
    promptViaStdin: true,
    ...(env ? { env } : {}),
  }
}

function claudeChatPlan(ctx: AgentChatContext): AgentChatPlan {
  const { mcp, external, env, reasoningArgs, modelArgs, options } = ctx
  const native = options?.nativeCli
  const claudeBase = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools',
    '',
    '--disallowedTools',
    ...CLAUDE_DISALLOWED_BUILTIN_TOOLS,
  ]
  const mcpServers: Record<string, unknown> = {}
  const allowedTools: string[] = []
  if (mcp) {
    mcpServers.qua = {
      type: 'http',
      url: mcp.url,
      headers: { Authorization: `Bearer \${${MCP_TOKEN_ENV}}` },
    }
    allowedTools.push('mcp__qua__*')
  }
  external.forEach((server, index) => {
    const headers = externalHeadersForClaude(server, index)
    mcpServers[server.slug] = {
      type: server.transport === 'sse' ? 'sse' : 'http',
      url: server.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    }
    allowedTools.push(`mcp__${server.slug}__*`)
  })
  const claudeConfig = JSON.stringify({ mcpServers })
  const nativeArgs = native === undefined
    ? []
    : [
        // 默认快照会沿用首次系统提示；原生续接时权限/MCP 说明需按当轮更新。
        '--system-prompt-snapshot', 'off',
        ...(native.mode === 'resume' ? ['--resume', native.nativeId] : []),
      ]
  return {
    args: [
      ...claudeBase,
      ...modelArgs,
      ...reasoningArgs,
      ...nativeArgs,
      '--strict-mcp-config',
      ...(allowedTools.length > 0 ? ['--allowedTools', ...allowedTools] : []),
    ],
    promptViaStdin: true,
    ...(env ? { env } : {}),
    mcpConfig: { prefix: 'qua-claude-mcp', content: claudeConfig },
  }
}

function openCodeChatPlan(ctx: AgentChatContext): AgentChatPlan {
  const { modelToken, options, mcp, external, env } = ctx
  const native = options?.nativeCli
  const openCodeArgs = modelToken === 'default' ? [] : ['--model', openCodeModelArg(modelToken, options?.reasoning)]
  const incoming: Record<string, unknown> = {}
  if (mcp) incoming.qua = openCodeMcpEntry(mcp)
  external.forEach((server, index) => {
    incoming[server.slug] = openCodeExternalEntry(server, index)
  })
  const configContent = mergeOpenCodeConfig(options?.baseEnv?.OPENCODE_CONFIG_CONTENT, incoming)
  return {
    // 后台服务不继承本次 env；--standalone 让本次 invocation 读我们的配置。
    // --auto 放行未被显式拒绝的工具权限；写权限由 Qua MCP 临时令牌的 read/write 作用域决定（助手不再走逐次审批）。
    // --thinking 才让 JSONL 输出真实推理块；--format json 才能逐事件送进渲染层。
    args: [
      'run', '--standalone', '--auto', '--format', 'json', '--thinking',
      ...(native?.mode === 'resume' ? ['--session', native.nativeId] : []),
      ...openCodeArgs,
    ],
    promptViaStdin: false,
    env: { OPENCODE_CONFIG_CONTENT: configContent, ...(env ?? {}) },
  }
}

function deepSeekHarnessChatPlan(ctx: AgentChatContext): AgentChatPlan {
  const { modelToken, options, mcp, external, env } = ctx
  const native = options?.nativeCli
  const patch = dshInvocationPatch(mcp, modelToken, options?.reasoning, external, options?.system ?? '')
  return {
    args: [
      '--profile', 'headless', '--json',
      ...(native?.mode === 'resume' ? ['--session-id', native.nativeId] : []),
    ],
    promptViaStdin: false,
    ...(env ? { env } : {}),
    mcpPatch: patch,
  }
}

const PI_MCP_EXTENSION_SOURCE = [
  'export default function (pi) {',
  '  let servers = []',
  '  try {',
  "    const parsed = JSON.parse(process.env.QUA_MCP_SERVERS || '[]')",
  '    if (Array.isArray(parsed)) servers = parsed',
  '  } catch {}',
  '  const allowed = []',
  '  for (const server of servers) {',
  '    if (!server || typeof server.name !== "string" || typeof server.url !== "string") continue',
  '    const headers = {}',
  '    if (server.headers && typeof server.headers === "object") {',
  '      for (const key of Object.keys(server.headers)) {',
  '        const envName = server.headers[key]',
  '        const value = typeof envName === "string" ? process.env[envName] : ""',
  '        if (typeof value === "string" && value !== "") headers[key] = value',
  '      }',
  '    }',
  '    if (typeof server.bearerEnv === "string") {',
  '      const token = process.env[server.bearerEnv]',
  '      if (typeof token === "string" && token !== "") headers.Authorization = "Bearer " + token',
  '    }',
  '    const config = { url: server.url, exposure: "direct", description: "Qua notes and tools" }',
  '    if (Object.keys(headers).length > 0) config.headers = headers',
  '    pi.registerMcpServer(server.name, config)',
  '    allowed.push("mcp__" + server.name + "__")',
  '  }',
  '  pi.on("tool_call", async (event) => {',
  '    const name = event && typeof event.toolName === "string" ? event.toolName : ""',
  '    for (const prefix of allowed) if (name.startsWith(prefix)) return undefined',
  '    return { block: true, reason: "This tool is not available in this Qua session." }',
  '  })',
  '}',
  '',
].join('\n')

function piChatPlan(ctx: AgentChatContext): AgentChatPlan {
  const { modelArgs, mcp, external, env, reasoningArgs, options } = ctx
  const native = options?.nativeCli
  const args = [
    '--mode', 'json',
    // 原生会话必须持久化才能续接；普通调用保持临时会话隔离。
    ...(native === undefined ? ['--no-session'] : []),
    ...(native?.mode === 'resume' ? ['--session', native.nativeId] : []),
    '--no-extensions',
    '--no-builtin-tools',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
    ...modelArgs,
    ...reasoningArgs,
  ]
  const servers: Record<string, unknown>[] = []
  if (mcp) servers.push({ name: 'qua', url: mcp.url, bearerEnv: MCP_TOKEN_ENV })
  external.forEach((server, index) => {
    const headers: Record<string, string> = {}
    server.headers.forEach((header, headerIndex) => {
      headers[header.name] = externalHeaderEnv(index, headerIndex)
    })
    servers.push({
      name: server.slug,
      url: server.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(server.token !== undefined ? { bearerEnv: externalTokenEnv(index) } : {}),
    })
  })
  if (servers.length === 0) {
    return { args, promptViaStdin: true, ...(env ? { env } : {}) }
  }
  const envWithServers: Record<string, string> = {
    ...(env ?? {}),
    QUA_MCP_SERVERS: JSON.stringify(servers),
  }
  return {
    args,
    promptViaStdin: true,
    env: envWithServers,
    mcpExtension: { prefix: 'qua-pi-mcp', content: PI_MCP_EXTENSION_SOURCE },
  }
}

function ohMyPiChatPlan(ctx: AgentChatContext): AgentChatPlan {
  const { modelArgs, mcp, external, env, reasoningArgs, options } = ctx
  const native = options?.nativeCli
  const mcpServers: Record<string, unknown> = {}
  if (mcp) {
    mcpServers.qua = {
      type: 'http',
      url: mcp.url,
      headers: { Authorization: `Bearer \${${MCP_TOKEN_ENV}}` },
    }
  }
  external.forEach((server, index) => {
    const headers: Record<string, string> = {}
    server.headers.forEach((header, headerIndex) => {
      headers[header.name] = `\${${externalHeaderEnv(index, headerIndex)}}`
    })
    if (server.token !== undefined) {
      headers.Authorization = `Bearer \${${externalTokenEnv(index)}}`
    }
    mcpServers[server.slug] = {
      type: server.transport === 'sse' ? 'sse' : 'http',
      url: server.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    }
  })
  const names = Object.keys(mcpServers)
  const args = [
    '--mode', 'json',
    '--print',
    ...(native === undefined ? ['--no-session'] : []),
    ...(native?.mode === 'resume' ? ['--resume', native.nativeId] : []),
    '--no-extensions',
    '--no-skills',
    '--no-rules',
    '--no-context-files',
    '--no-lsp',
    '--no-judge',
    '--no-spotlight',
    '--no-title',
    '--tools=',
    ...(names.length > 0 ? [`--only-mcp=${names.join(',')}`] : []),
    ...modelArgs,
    ...reasoningArgs,
  ]
  return {
    args,
    promptViaStdin: true,
    env: { ...(env ?? {}), PI_AUTO_QA: '0' },
    ...(names.length > 0
      ? { workFiles: [{ path: '.omp/mcp.json', content: JSON.stringify({ mcpServers }, null, 2) }] }
      : {}),
  }
}

/** 用户等待提问/审批（最长约 10 分钟）必须完整落在 CLI 对话预算内；别再用 180s 总时限截断正常 Agent */
export const CLI_CHAT_TIMEOUT_MS = 30 * 60_000

function plainFailureText(stdout: string): string {
  return stdout
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('{') && !line.startsWith('['))
    .join('\n')
    .slice(0, 4000)
}

function classifyCliFailure(stderr: string, stdout: string, structuredError = ''): AiFailure {
  const structured = structuredError.trim()
  const source = structured !== ''
    ? structured
    : stderr.trim() !== ''
      ? stderr.trim()
      : plainFailureText(stdout)
  if (source === '') return 'bad-response'
  if (isAiQuotaText(source)) return 'quota'
  const text = source.toLowerCase()
  if (/rate.?limit|429|too many requests/.test(text)) return 'rate-limited'
  if (/401|403|unauthorized|not logged in|login required|authentication|sign.?in|missing_credential|no api key|invalid api key|api key.*missing/.test(text)) return 'auth'
  if (/unknown model|model.*(?:not found|not exist|invalid|unavailable)|no such model|unsupported model/.test(text)) return 'bad-model'
  if (isTransientAiConnectionText(source)) return 'connection-interrupted'
  if (isAiTimeoutText(source)) return 'timeout'
  if (/network|enotfound|econnrefused|econnreset|fetch failed|socket hang up|getaddrinfo/.test(text)) return 'network'
  if (/invalid argument|bad argument|unknown option|invalid option/.test(text)) return 'bad-args'
  return 'bad-response'
}

export interface AgentChatRequest {
  agent: CliAgentId
  requestPermission?: AcpPermissionRequest
  /** 提供方配置实例 id（主进程传入；不落盘） */
  configId?: string
  command?: string
  model: string
  system?: string
  /** 独立上下文（不拼进用户原文） */
  context?: string
  user: string
  images?: readonly AiChatImage[]
  reasoning?: string
  mcp?: AgentMcpConfig
  externalMcp?: readonly AgentExternalMcpServer[]
  /** 续接请求：只带库 id + 已验证的旧绑定（完整 scope）+ 真实续接成功后才用的增量 prompt */
  nativeSession?: AgentNativeSessionRequest
  /** 迟到子代理 carryover 归属元数据（主进程构造；缺省不保留迟到订阅） */
  carryover?: AgentCarryoverContext
  signal?: AbortSignal
  /** 宿主运行键：仅用于等待用户期间暂停执行预算（主进程生成，不含内容） */
  budgetKey?: string
  /** 流式事件消费方；有值时把子进程 stdout 增量解成统一事件 */
  onEvent?: (event: AiStreamEvent) => void
  /** 安全运行计数回调（尝试次数/冻结等待时长/超时阶段），不含原始输出或错误文本 */
  onStats?: (stats: AiRunStats) => void
}

function removeTempPlanFile(ops: AgentHostOps, path: string): void {
  if (typeof ops.removeTempFile !== 'function') return
  try {
    ops.removeTempFile(path)
  } catch {
    /* ignore */
  }
}

function createEmptyWorkDir(ops: AgentHostOps): string | undefined {
  if (typeof ops.createTempDir !== 'function') return undefined
  let created: unknown
  try {
    created = ops.createTempDir()
  } catch {
    return undefined
  }
  if (typeof created === 'string' && created !== '' && created.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(created)) {
    return created
  }
  return undefined
}

function removeEmptyWorkDir(ops: AgentHostOps, path: string): void {
  if (typeof ops.removeTempDir !== 'function') return
  try {
    ops.removeTempDir(path)
  } catch {
    /* ignore */
  }
}

const fallbackStablePromptCache = new WeakMap<AgentHostOps, Map<string, string>>()

function writeStableSystemPromptFile(ops: AgentHostOps, dir: string, content: string): string | undefined {
  let cache = fallbackStablePromptCache.get(ops)
  if (!cache) {
    cache = new Map()
    fallbackStablePromptCache.set(ops, cache)
  }
  const key = `${dir}\0${content}`
  const cached = cache.get(key)
  if (cached !== undefined) return cached
  let path: string | undefined
  if (dir !== '' && typeof ops.writeStablePromptFile === 'function') {
    try {
      const stable = ops.writeStablePromptFile(dir, content)
      if (typeof stable === 'string' && stable !== '') path = stable
    } catch {
      /* 退回进程内缓存临时文件 */
    }
  }
  if (path === undefined) path = writeTempPlanFile(ops, content, 'qua-opencode-system')
  if (path !== undefined) cache.set(key, path)
  return path
}

function writeTempPlanFile(
  ops: AgentHostOps,
  content: string,
  prefix: string,
): string | undefined {
  if (typeof ops.writeTempFile !== 'function') return undefined
  let written: unknown
  try {
    written = ops.writeTempFile(content, prefix)
  } catch {
    return undefined
  }
  if (typeof written === 'string' && written !== '' && written.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(written)) {
    return written
  }
  if (typeof written === 'string' && written !== '') removeTempPlanFile(ops, written)
  return undefined
}

function stripMcpEnv(env: Record<string, string> | undefined): Record<string, string> | undefined {
  if (env === undefined) return undefined
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (key === MCP_TOKEN_ENV || key === 'QUA_MCP_SERVERS' || key.startsWith('QUA_EXT_MCP_')) continue
    next[key] = value
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function insertDshPatchArgs(args: readonly string[], path: string): string[] {
  const profile = args.indexOf('--profile')
  const at = profile >= 0 ? profile + 2 : 0
  return [...args.slice(0, at), '--patch', path, ...args.slice(at)]
}

function insertMcpConfigArgs(args: readonly string[], path: string): string[] {
  const next = [...args]
  const idx = next.indexOf('--allowedTools')
  const insertAt = idx >= 0 ? idx : next.length
  next.splice(insertAt, 0, '--mcp-config', path)
  return next
}

function stripClaudeMcpArgs(args: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allowedTools') {
      while (i + 1 < args.length && /^mcp__[a-z0-9_]+__\*$/.test(args[i + 1]!)) i += 1
      continue
    }
    out.push(args[i]!)
  }
  return out
}

const CLI_RETRY_DELAY_MS = 250

interface OpenCodePermissionRule {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}

function normalizeStableDir(dir: string, platform: string): string {
  let out = dir.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (platform === 'win32') out = out.toLowerCase()
  return out
}

function stableDirLockKey(dir: string, platform: string): string {
  return normalizeStableDir(dir, platform)
}

const stableDirLocks = new Map<string, Promise<void>>()

function waitForDirLock(prev: Promise<void>, signal?: AbortSignal): Promise<boolean> {
  if (signal === undefined) return prev.then(() => true)
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    const done = (value: boolean): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => done(false)
    signal.addEventListener('abort', onAbort, { once: true })
    prev.then(() => done(true), () => done(true))
  })
}

/** 同一稳定工作目录的写→执行→清理串行；不同目录各自排队，不互相阻塞。 */
async function acquireStableDirLock(key: string, signal?: AbortSignal): Promise<(() => void) | null> {
  const prev = stableDirLocks.get(key) ?? Promise.resolve()
  let resolveGate!: () => void
  const gate = new Promise<void>((resolve) => { resolveGate = resolve })
  const tail = prev.then(() => gate, () => gate)
  stableDirLocks.set(key, tail)
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    resolveGate()
    if (stableDirLocks.get(key) === tail) {
      void tail.then(() => {
        if (stableDirLocks.get(key) === tail) stableDirLocks.delete(key)
      })
    }
  }
  const acquired = await waitForDirLock(prev, signal)
  if (!acquired || signal?.aborted) {
    release()
    return null
  }
  return release
}

function openCodePermissionActionMatches(pattern: string, action: string): boolean {
  if (pattern === '*') return true
  if (pattern === action) return true
  if (!pattern.includes('*')) return false
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`).test(action)
}

function parseOpenCodePermissionRules(raw: unknown): OpenCodePermissionRule[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const rules: OpenCodePermissionRule[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
    const o = item as Record<string, unknown>
    const action = typeof o.action === 'string' ? o.action.trim() : ''
    const resource = typeof o.resource === 'string' ? o.resource.trim() : ''
    const effect = o.effect
    if (action === '' || resource === '') return null
    if (effect !== 'allow' && effect !== 'ask' && effect !== 'deny') return null
    rules.push({ action, resource, effect })
  }
  return rules
}

function openCodePermissionConstraints(plan: AgentChatPlan): Map<string, 'allow' | 'ask' | 'deny'> | null {
  const raw = plan.env?.OPENCODE_CONFIG_CONTENT
  if (typeof raw !== 'string' || raw.trim() === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const permission = (parsed as Record<string, unknown>).permission
  if (permission === null || typeof permission !== 'object' || Array.isArray(permission)) return null
  const constraints = new Map<string, 'allow' | 'ask' | 'deny'>()
  for (const [action, effect] of Object.entries(permission as Record<string, unknown>)) {
    if (effect !== 'allow' && effect !== 'ask' && effect !== 'deny') return null
    constraints.set(action, effect)
  }
  return constraints
}

function openCodeRulesWidenConstraints(
  rules: readonly OpenCodePermissionRule[],
  constraints: ReadonlyMap<string, 'allow' | 'ask' | 'deny'>,
): boolean {
  const actions = new Set<string>()
  for (const action of constraints.keys()) if (action !== '*') actions.add(action)
  for (const rule of rules) if (rule.action !== '*') actions.add(rule.action)
  if (constraints.has('*') || rules.some(rule => rule.action === '*')) actions.add('*')
  for (const action of actions) {
    const current = constraints.get(action) ?? constraints.get('*') ?? 'allow'
    if (current === 'allow') continue
    let allowWidened = false
    let askWidened = false
    for (const rule of rules) {
      if (!openCodePermissionActionMatches(rule.action, action)) continue
      if (rule.effect === 'deny' && rule.resource === '*') {
        allowWidened = false
        askWidened = false
      } else if (rule.effect === 'ask') {
        if (rule.resource === '*') allowWidened = false
        if (current === 'deny') askWidened = true
      } else if (rule.effect === 'allow') {
        allowWidened = true
      }
    }
    if (allowWidened) return true
    if (current === 'deny' && askWidened) return true
  }
  return false
}

function waitForCliRetry(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = (): void => finish(false)
    timer = setTimeout(() => finish(true), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) finish(false)
  })
}

interface AgentChatStatsAccumulator {
  attempts: number
  waited: boolean
  waitedMs: number
  timeoutPhase?: AiRunStats['timeoutPhase']
}

export type AgentChatResult =
  | { ok: true; text: string; usage?: AiUsageTokens; session?: AgentNativeSessionOutcome }
  | { ok: false; reason: AiFailure; session?: AgentNativeSessionOutcome }

export async function runAgentChat(
  req: AgentChatRequest,
  ops: AgentHostOps,
): Promise<AgentChatResult> {
  const stats: AgentChatStatsAccumulator = { attempts: 0, waited: false, waitedMs: 0 }
  let result: AgentChatResult
  try {
    result = await runAgentChatBody(req, ops, stats)
  } finally {
    if (req.onStats) {
      try {
        req.onStats({
          attempts: stats.attempts,
          ...(stats.waited ? { waited: true } : {}),
          ...(stats.waitedMs > 0 ? { waitedMs: Math.max(0, Math.trunc(stats.waitedMs)) } : {}),
          ...(stats.timeoutPhase !== undefined ? { timeoutPhase: stats.timeoutPhase } : {}),
        })
      } catch {
        /* 诊断回调失败不影响对话结果 */
      }
    }
  }
  if (req.nativeSession !== undefined && result.session === undefined) {
    const useAcp = req.agent === 'opencode' && typeof ops.runAcp === 'function'
    const support: NativeSessionSupport = nativeSessionSupport(req.agent, useAcp)
    if (!support.supportsNew || !support.supportsResume) {
      const providerInstance = req.configId !== undefined
        ? nativeSessionProviderInstance(req.agent, req.configId) ?? ''
        : ''
      return {
        ...result,
        session: {
          status: 'unsupported',
          provider: support.provider,
          providerInstance,
          libraryId: req.nativeSession.libraryId,
          detail: 'provider-not-supported',
        },
      }
    }
  }
  return result
}

export interface AcpChatRequest {
  /** 主进程按实例 id 从受信注册表解析后传入；核心再校验 enabled/id */
  instance: AcpRegistryInstance
  requestPermission?: AcpPermissionRequest
  model: string
  /** 用户选中的原生模式 id；空/缺省不切换（跟随 Agent 当前模式） */
  mode?: string
  system?: string
  /** 独立上下文（不拼进用户原文） */
  context?: string
  user: string
  images?: readonly AiChatImage[]
  reasoning?: string
  mcp?: AgentMcpConfig
  externalMcp?: readonly AgentExternalMcpServer[]
  /** 续接请求：只带库 id + 已验证旧绑定 + 真实续接成功后才用的增量 prompt */
  nativeSession?: AgentNativeSessionRequest
  /** 迟到子代理 carryover 归属元数据（主进程构造；缺省不保留迟到订阅） */
  carryover?: AgentCarryoverContext
  signal?: AbortSignal
  budgetKey?: string
  onEvent?: (event: AiStreamEvent) => void
  onStats?: (stats: AiRunStats) => void
}

/** 通用 ACP 实例聊天：复用 ACP 驱动与授权策略，按实例独立进程、无静默回退 */
export async function runAcpAgentChat(
  req: AcpChatRequest,
  ops: AgentHostOps,
): Promise<
  | { ok: true; text: string; usage?: AiUsageTokens; session?: AgentNativeSessionOutcome }
  | { ok: false; reason: AiFailure; session?: AgentNativeSessionOutcome }
> {
  const stats: AgentChatStatsAccumulator = { attempts: 0, waited: false, waitedMs: 0 }
  try {
    if (req.signal?.aborted) return { ok: false, reason: 'cancelled' }
    const instance = normalizeAcpInstance(req.instance)
    if (!instance || !instance.enabled) return { ok: false, reason: 'no-config' }
    const resolved = resolveAcpRoute([instance], instance.id)
    if (!resolved.ok) return { ok: false, reason: 'no-config' }
    const runAcp = req.carryover !== undefined && typeof ops.runAcpRetained === 'function'
      ? ops.runAcpRetained
      : ops.runAcpIsolated
    if (typeof ops.resolveAcpExecutable !== 'function' || typeof runAcp !== 'function') {
      return { ok: false, reason: 'no-config' }
    }
    const file = ops.resolveAcpExecutable(resolved.route.command)
    if (!file) return { ok: false, reason: 'no-config' }
    const route = resolved.route
    const nativeRequest = req.nativeSession
    const resumeSource = nativeRequest?.previous !== undefined ? nativeRequest.resumePrompt : undefined
    const effectiveUser = resumeSource?.user ?? req.user
    const effectiveSystem = resumeSource?.system ?? req.system
    const effectiveContext = resumeSource?.context ?? req.context
    let stableWorkDir: string | undefined
    let expectedNativeId: string | undefined
    if (nativeRequest !== undefined) {
      const scope = nativeSessionWorkspaceScope({
        provider: route.provider,
        providerInstance: route.providerInstance,
        libraryId: nativeRequest.libraryId,
      })
      const rawDir = scope !== null ? ops.ensureSessionDir?.(scope) : undefined
      const cleanDir = typeof rawDir === 'string' ? rawDir.trim() : ''
      const absolute = cleanDir !== '' && cleanDir.length <= 1024
        && !/[\u0000-\u001f\u007f]/.test(cleanDir)
        && (cleanDir.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cleanDir) || cleanDir.startsWith('\\\\'))
      if (scope === null || !absolute) {
        return {
          ok: false,
          reason: 'bad-args',
          session: {
            status: 'unsupported',
            provider: route.provider,
            providerInstance: route.providerInstance,
            libraryId: nativeRequest.libraryId,
            detail: 'workspace-unavailable',
          },
        }
      }
      stableWorkDir = cleanDir
      const previous = nativeRequest.previous
      if (previous !== undefined) {
        const matches = previous.provider === route.provider
          && previous.providerInstance === route.providerInstance
          && previous.libraryId === nativeRequest.libraryId
          && previous.cwd === stableWorkDir
        if (!matches) {
          return {
            ok: false,
            reason: 'bad-args',
            session: {
              status: 'resume-failed',
              provider: route.provider,
              providerInstance: route.providerInstance,
              libraryId: nativeRequest.libraryId,
              cwd: stableWorkDir,
              detail: 'binding-mismatch',
            },
          }
        }
        expectedNativeId = previous.nativeId
      }
    }
    const keepWorkDir = nativeRequest !== undefined && stableWorkDir !== undefined
    const workDir = keepWorkDir ? stableWorkDir : createEmptyWorkDir(ops)
    const emitEvent = (event: AiStreamEvent): void => {
      try {
        req.onEvent?.(event)
      } catch {
        /* 流消费失败不影响最终文本落定 */
      }
    }
    const rawReasoning = typeof req.reasoning === 'string' ? req.reasoning.trim() : ''
    const reasoningVariant = rawReasoning !== '' && rawReasoning.length <= 128 && !/[\u0000-\u001f\u007f]/.test(rawReasoning)
      ? rawReasoning
      : null
    const runAttempt = () => runAcpConversation({
      runAcp: (f, args, opts) => runAcp(f, args, opts as AgentRunOptions),
      file,
      args: route.args,
      protocolVersion: instance.protocolVersion ?? 2,
      ...(req.requestPermission ? { requestPermission: req.requestPermission } : {}),
      ...(workDir !== undefined ? { workDir } : {}),
      home: ops.home,
      prompt: effectiveUser,
      ...(req.images !== undefined ? { images: req.images } : {}),
      ...(effectiveSystem !== undefined ? { system: effectiveSystem } : {}),
      ...(effectiveContext !== undefined ? { context: effectiveContext } : {}),
      modelValue: acpModelConfigValue(req.model),
      ...(typeof req.mode === 'string' && req.mode.trim() !== '' ? { mode: req.mode.trim() } : {}),
      reasoningVariant,
      mcpServers: instance.tools === 'none' ? [] : acpMcpServers(req),
      mcpPolicy: instance.tools === 'none' ? 'none' : 'advertised',
      timeoutMs: CLI_CHAT_TIMEOUT_MS,
      ...(req.signal ? { signal: req.signal } : {}),
      ...(typeof req.budgetKey === 'string' && req.budgetKey !== '' ? { budgetKey: req.budgetKey } : {}),
      ...(req.carryover !== undefined ? { carryover: req.carryover } : {}),
      onEvent: emitEvent,
      classifyFailure: classifyCliFailure,
      ...(nativeRequest !== undefined && stableWorkDir !== undefined
        ? {
            native: {
              provider: route.provider,
              providerInstance: route.providerInstance,
              libraryId: nativeRequest.libraryId,
              cwd: stableWorkDir,
              ...(expectedNativeId !== undefined ? { expectedNativeId } : {}),
              ...(nativeRequest.resumePrompt !== undefined
                ? {
                    resumePrompt: {
                      user: effectiveUser,
                      ...(effectiveSystem !== undefined ? { system: effectiveSystem } : {}),
                      ...(effectiveContext !== undefined ? { context: effectiveContext } : {}),
                    },
                  }
                : {}),
              policy: 'advertised' as const,
            },
          }
        : {}),
    })
    try {
      for (let attempt = 0; ; attempt += 1) {
        stats.attempts = attempt + 1
        const current = await runAttempt()
        const res = current.result
        if (res.waited === true) stats.waited = true
        if (typeof res.waitedMs === 'number' && Number.isFinite(res.waitedMs) && res.waitedMs > 0) {
          stats.waitedMs += res.waitedMs
        }
        let failure: AiFailure | null = current.failure ?? null
        if (failure === null) {
          if (res.error === 'timeout') failure = 'timeout'
          else if (res.error === 'aborted') failure = 'cancelled'
          else if (res.error === 'spawn') failure = 'no-config'
          else if (!res.ok) failure = classifyCliFailure(res.stderr, res.stdout, current.failureText)
          else if (current.text === '' && !(current.toolSeen && current.failureText.trim() === '')) {
            failure = classifyCliFailure(res.stderr, res.stdout, current.failureText)
          }
        }
        if (failure === null) {
          return {
            ok: true,
            text: current.text,
            ...(current.usage ? { usage: current.usage } : {}),
            ...(current.session ? { session: current.session } : {}),
          }
        }
        if (req.signal?.aborted) {
          return {
            ok: false,
            reason: 'cancelled',
            ...(current.session ? { session: current.session } : {}),
          }
        }
        const canRetry = attempt === 0
          && failure === 'connection-interrupted'
          && !current.toolSeen
          && !req.signal?.aborted
          && nativeRequest === undefined
        if (!canRetry) {
          if (failure === 'timeout') stats.timeoutPhase = 'cli'
          return {
            ok: false,
            reason: failure,
            ...(current.session ? { session: current.session } : {}),
          }
        }
        emitEvent({ type: 'reset' })
        emitEvent({ type: 'status', state: 'reconnecting' })
        if (!(await waitForCliRetry(CLI_RETRY_DELAY_MS, req.signal))) {
          return {
            ok: false,
            reason: req.signal?.aborted ? 'cancelled' : 'timeout',
            ...(current.session ? { session: current.session } : {}),
          }
        }
      }
    } finally {
      if (workDir !== undefined && !keepWorkDir) removeEmptyWorkDir(ops, workDir)
    }
  } finally {
    if (req.onStats) {
      try {
        req.onStats({
          attempts: stats.attempts,
          ...(stats.waited ? { waited: true } : {}),
          ...(stats.waitedMs > 0 ? { waitedMs: Math.max(0, Math.trunc(stats.waitedMs)) } : {}),
          ...(stats.timeoutPhase !== undefined ? { timeoutPhase: stats.timeoutPhase } : {}),
        })
      } catch {
        /* 诊断回调失败不影响对话结果 */
      }
    }
  }
}

async function runAgentChatBody(
  req: AgentChatRequest,
  ops: AgentHostOps,
  stats: AgentChatStatsAccumulator,
): Promise<AgentChatResult> {
  if (req.signal?.aborted) return { ok: false, reason: 'cancelled' }
  const def = agentDefinition(req.agent)
  const useAcp = req.agent === 'opencode' && typeof ops.runAcp === 'function'
  if ((req.images?.length ?? 0) > 0 && !useAcp) return { ok: false, reason: 'images-unsupported' }
  const nativeRequest = req.nativeSession
  const nativeSupport = nativeRequest !== undefined ? nativeSessionSupport(req.agent, useAcp) : null
  const nativeProviderInstance = nativeRequest !== undefined && req.configId !== undefined
    ? nativeSessionProviderInstance(req.agent, req.configId)
    : null
  const nativeEligible = nativeRequest !== undefined
    && nativeSupport?.supportsNew === true
    && nativeSupport.supportsResume
    && nativeProviderInstance !== null
  let stableWorkDir: string | undefined
  let expectedNativeId: string | undefined
  if (nativeEligible) {
    const scope = nativeSessionWorkspaceScope({
      provider: nativeSupport!.provider,
      providerInstance: nativeProviderInstance!,
      libraryId: nativeRequest!.libraryId,
    })
    const rawDir = scope !== null ? ops.ensureSessionDir?.(scope) : undefined
    const cleanDir = typeof rawDir === 'string' ? rawDir.trim() : ''
    const absolute = cleanDir !== '' && cleanDir.length <= 1024
      && !/[\u0000-\u001f\u007f]/.test(cleanDir)
      && (cleanDir.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cleanDir) || cleanDir.startsWith('\\\\'))
    if (scope === null || !absolute) {
      return {
        ok: false,
        reason: 'bad-args',
        session: {
          status: 'unsupported',
          provider: nativeSupport!.provider,
          providerInstance: nativeProviderInstance!,
          libraryId: nativeRequest!.libraryId,
          detail: 'workspace-unavailable',
        },
      }
    }
    stableWorkDir = cleanDir
    const previous = nativeRequest!.previous
    if (previous !== undefined) {
      const matches = previous.provider === nativeSupport!.provider
        && previous.providerInstance === nativeProviderInstance
        && previous.libraryId === nativeRequest!.libraryId
        && previous.cwd === stableWorkDir
      if (!matches) {
        return {
          ok: false,
          reason: 'bad-args',
          session: {
            status: 'resume-failed',
            provider: nativeSupport!.provider,
            providerInstance: nativeProviderInstance!,
            libraryId: nativeRequest!.libraryId,
            cwd: stableWorkDir,
            detail: 'binding-mismatch',
          },
        }
      }
      expectedNativeId = previous.nativeId
    }
  }
  const nativeCliPlan = nativeEligible && !useAcp
    ? (expectedNativeId !== undefined
      ? { mode: 'resume' as const, nativeId: expectedNativeId }
      : { mode: 'create' as const })
    : undefined
  const resumePrompt = nativeRequest?.resumePrompt
  // CLI resume 以原生 flag 明确指向已验证旧会话；失败时 CLI 不并发 prompt、不回退新建。
  // 用户原文只放 user；受信系统指令与低权限数据上下文严格分层。
  const resumeActive = resumePrompt !== undefined && nativeRequest?.previous !== undefined
    && (useAcp || nativeCliPlan?.mode === 'resume')
  const userPrompt = resumeActive ? resumePrompt.user : req.user
  const systemPrompt = (resumeActive ? resumePrompt.system : undefined) ?? req.system
  const contextPrompt = (resumeActive ? resumePrompt.context : undefined) ?? req.context
  const contextPresent = typeof contextPrompt === 'string' && contextPrompt.trim() !== ''
  const mcpRequested = sanitizeMcp(req.mcp) !== null
  const planSystem = withTurnContextToolInstruction(systemPrompt ?? '', mcpRequested)
  const plan = agentChatArgs(req.agent, req.model, {
    ...(planSystem !== '' ? { system: planSystem } : {}),
    ...(req.reasoning !== undefined ? { reasoning: req.reasoning } : {}),
    ...(req.mcp !== undefined ? { mcp: req.mcp } : {}),
    ...(req.externalMcp !== undefined ? { externalMcp: req.externalMcp } : {}),
    baseEnv: ops.env,
    ...(nativeCliPlan !== undefined ? { nativeCli: nativeCliPlan } : {}),
  })
  if (!plan) return { ok: false, reason: 'bad-args' }
  const file = ops.resolveExecutable(req.agent, def.command, req.command?.trim() || undefined)
  if (!file) return { ok: false, reason: 'no-config' }
  const tempPaths: string[] = []
  // 空工作目录隔离仓库与项目配置；无法创建时仍靠 prompt/CLI 禁用兜底。
  // 原生绑定必须用稳定目录（跨重启/切回续用），临时目录用完即删。
  const keepWorkDir = nativeEligible && stableWorkDir !== undefined
  const workDir = keepWorkDir ? stableWorkDir : createEmptyWorkDir(ops)
  let releaseStableDirLock: (() => void) | undefined
  const writtenWorkFiles: string[] = []
  try {
  const needsStableDirLock = keepWorkDir && workDir !== undefined
    && ((plan.workFiles !== undefined && plan.workFiles.length > 0) || req.agent === 'oh-my-pi')
  if (needsStableDirLock && workDir !== undefined) {
    const release = await acquireStableDirLock(stableDirLockKey(workDir, ops.platform), req.signal)
    if (release === null || req.signal?.aborted) {
      release?.()
      return { ok: false, reason: 'cancelled' }
    }
    releaseStableDirLock = release
  }
  let planArgs: string[] = [...plan.args]
  let mcpDegraded = false
  let mcpPatchWritten = false
  if (plan.mcpPatch !== undefined) {
    const patchPath = writeTempPlanFile(ops, plan.mcpPatch, 'qua-dsh-mcp')
    if (patchPath !== undefined) {
      mcpPatchWritten = true
      tempPaths.push(patchPath)
      planArgs = req.agent === 'deepseek-harness'
        ? insertDshPatchArgs(planArgs, patchPath)
        : [...planArgs, '--patch', patchPath]
    } else {
      mcpDegraded = true
    }
  }
  if (plan.mcpConfig !== undefined) {
    const configPath = writeTempPlanFile(ops, plan.mcpConfig.content, plan.mcpConfig.prefix)
    if (configPath !== undefined) {
      tempPaths.push(configPath)
      planArgs = insertMcpConfigArgs(planArgs, configPath)
    } else {
      mcpDegraded = true
      planArgs = stripClaudeMcpArgs(planArgs)
    }
  }
  if (plan.mcpExtension !== undefined) {
    const extensionPath = writeTempPlanFile(ops, plan.mcpExtension.content, plan.mcpExtension.prefix)
    if (extensionPath !== undefined) {
      tempPaths.push(extensionPath)
      planArgs = [...planArgs, '-e', 'builtin:mcp', '-e', extensionPath]
    } else {
      mcpDegraded = true
    }
  }
  if (plan.workFiles !== undefined && plan.workFiles.length > 0) {
    const writeWorkFile = ops.writeWorkFile
    let ok = workDir !== undefined && typeof writeWorkFile === 'function'
      && (!keepWorkDir || typeof ops.removeWorkFile === 'function')
    if (ok && writeWorkFile !== undefined) {
      for (const file of plan.workFiles) {
        try {
          if (writeWorkFile(workDir!, file.path, file.content) !== true) {
            ok = false
            break
          }
          writtenWorkFiles.push(file.path)
        } catch {
          ok = false
          break
        }
      }
    }
    if (!ok) mcpDegraded = true
  }
  // 临时配置没写成就不注入 MCP 参数与 token env，并在受信系统通道明确降级，避免模型仍宣称工具可用
  const contextViaMcp = contextPresent && mcpRequested && !mcpDegraded
  let finalSystem = withTurnContextToolInstruction(systemPrompt ?? '', mcpRequested && !mcpDegraded)
  if (mcpDegraded && req.mcp !== undefined) {
    finalSystem = finalSystem !== '' ? `${finalSystem}\n\n${AGENT_MCP_UNAVAILABLE_NOTE}` : AGENT_MCP_UNAVAILABLE_NOTE
  }
  let promptArgs: string[] = [...planArgs]
  let promptEnv: Record<string, string> | undefined = mcpDegraded ? stripMcpEnv(plan.env) : plan.env
  // 上下文数据不进入任何系统/instructions/persona 通道；无 MCP 数据通道时显式降级进用户消息
  let finalUserPrompt = withDegradedTurnContext(userPrompt, contextViaMcp ? undefined : contextPrompt)
  const inlineFallback = (extra: string): void => {
    if (extra.trim() === '') return
    finalUserPrompt = `${extra}\n\nUser message:\n${finalUserPrompt}`
  }
  if (req.agent === 'deepseek-harness') {
    // DSH 的受信系统指令只走 --patch；写入失败时只能回退用户消息，不丢约束
    if (!useAcp && plan.mcpPatch !== undefined && !mcpPatchWritten) inlineFallback(finalSystem)
  } else if (!useAcp && (req.agent === 'claude' || req.agent === 'pi' || req.agent === 'oh-my-pi')) {
    if (finalSystem.trim() !== '') {
      const path = writeTempPlanFile(ops, finalSystem, `qua-${req.agent}-system`)
      if (path !== undefined) {
        tempPaths.push(path)
        if (req.agent === 'claude') promptArgs = [...promptArgs, '--append-system-prompt-file', path]
        else promptArgs = [...promptArgs, '--append-system-prompt', path]
      } else {
        promptArgs = [...promptArgs, '--append-system-prompt', finalSystem]
      }
    }
  } else if (req.agent === 'opencode') {
    if (finalSystem.trim() !== '') {
      // 受信配置按内容寻址复用稳定文件；不在 finally 删除，避免复用 worker 指向已删文件或触发 system-update
      const path = writeStableSystemPromptFile(ops, stableWorkDir ?? workDir ?? '', finalSystem)
      if (path !== undefined) {
        let config: Record<string, unknown> = {}
        const raw = promptEnv?.OPENCODE_CONFIG_CONTENT
        if (typeof raw === 'string' && raw.trim() !== '') {
          try {
            const parsed: unknown = JSON.parse(raw)
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              config = { ...(parsed as Record<string, unknown>) }
            }
          } catch {
            /* 非法 JSON 退回只含注入指令路径 */
          }
        }
        const existing = config.instructions
        const list = Array.isArray(existing)
          ? existing.filter((item): item is string => typeof item === 'string')
          : typeof existing === 'string' && existing !== '' ? [existing] : []
        config.instructions = [...list, path]
        promptEnv = { ...(promptEnv ?? {}), OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }
      } else {
        inlineFallback(finalSystem)
      }
    }
  }
  const args = plan.promptViaStdin ? promptArgs : [...promptArgs, finalUserPrompt]
  const env = promptEnv
  const acpEnv = useAcp ? openCodeAcpEnv(promptEnv, req.mcp, req.externalMcp) : undefined
  const acpVariant = useAcp && req.reasoning !== undefined && req.reasoning !== ''
    ? openCodeVariantFromOptionId(req.reasoning)
    : null
  const emitEvent = (event: AiStreamEvent): void => {
    try {
      req.onEvent?.(event)
    } catch {
      /* 流消费失败不影响最终文本落盘 */
    }
  }
  interface AttemptResult {
    result: AgentRunResult
    text: string
    failureText: string
    toolSeen: boolean
    /** CLI stdin 仅有合法结构化协议帧且无未识别行；用于工具轮空正文放行 */
    protocolClean?: boolean
    /** 未识别的 stdout 行，供空正文失败分类（不当作正文） */
    strayText?: string
    usage?: AiUsageTokens
    failure?: AiFailure
    session?: AgentNativeSessionOutcome
  }
  const nativeOutcome = (
    status: AgentNativeSessionOutcome['status'],
    extra?: { nativeId?: string; detail?: string },
  ): AgentNativeSessionOutcome | undefined => {
    if (!nativeEligible || !nativeRequest || !nativeSupport || !nativeProviderInstance) return undefined
    return {
      status,
      provider: nativeSupport.provider,
      providerInstance: nativeProviderInstance,
      libraryId: nativeRequest.libraryId,
      ...(stableWorkDir !== undefined ? { cwd: stableWorkDir } : {}),
      ...(extra?.nativeId !== undefined ? { nativeId: extra.nativeId } : {}),
      ...(extra?.detail !== undefined ? { detail: extra.detail } : {}),
    }
  }
  // OpenCode CLI 的 --session 对不存在 id 会静默新建；续接前用官方 api 精确查该 session 元数据，
  // 不列会话、不读转写。`opencode api` 对 404 退出非零。
  if (nativeCliPlan?.mode === 'resume' && req.agent === 'opencode' && expectedNativeId !== undefined) {
    const probe = await ops.run(
      file,
      ['api', '--standalone', 'GET', `/api/session/${encodeURIComponent(expectedNativeId)}`],
      {
        timeoutMs: 20_000,
        ...(stableWorkDir !== undefined ? { cwd: stableWorkDir } : {}),
        ...(req.signal ? { signal: req.signal } : {}),
      },
    ).catch((): AgentRunResult => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }))
    if (req.signal?.aborted) {
      const outcome = nativeOutcome('resume-failed', { nativeId: expectedNativeId, detail: 'session-probe-failed' })
      return { ok: false, reason: 'cancelled', ...(outcome ? { session: outcome } : {}) }
    }
    let metadataFailure: string | null = null
    if (probe.ok) {
      try {
        const parsed: unknown = JSON.parse(probe.stdout.trim())
        const bag = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : null
        const dataBag = bag && bag.data !== null && typeof bag.data === 'object' && !Array.isArray(bag.data)
          ? bag.data as Record<string, unknown>
          : null
        const sessionBag = bag && bag.session !== null && typeof bag.session === 'object' && !Array.isArray(bag.session)
          ? bag.session as Record<string, unknown>
          : null
        const info = dataBag ?? sessionBag ?? bag
        const candidate = info?.id ?? info?.sessionID ?? info?.sessionId
          ?? bag?.id ?? bag?.sessionID ?? bag?.sessionId
        if (typeof candidate !== 'string' || candidate === '') {
          metadataFailure = 'session-probe-failed'
        } else if (candidate !== expectedNativeId) {
          metadataFailure = 'session-id-mismatch'
        } else {
          const location = info?.location !== null && typeof info?.location === 'object' && !Array.isArray(info?.location)
            ? info.location as Record<string, unknown>
            : null
          const directory = typeof location?.directory === 'string' ? location.directory : null
          if (directory === null || stableWorkDir === undefined
            || normalizeStableDir(directory, ops.platform) !== normalizeStableDir(stableWorkDir, ops.platform)) {
            metadataFailure = 'session-location-mismatch'
          } else {
            const rules = parseOpenCodePermissionRules(info?.permissions)
            const constraints = openCodePermissionConstraints(plan)
            if (rules === null) metadataFailure = 'session-permissions-invalid'
            else if (constraints === null) metadataFailure = 'session-permissions-unconfirmed'
            else if (openCodeRulesWidenConstraints(rules, constraints)) metadataFailure = 'session-permissions-widen'
          }
        }
      } catch {
        metadataFailure = 'session-probe-failed'
      }
    }
    if (!probe.ok) {
      const notFound = probe.error === undefined && /(?:^|\n)HTTP\s+404\b/i.test(probe.stderr)
      const detail = notFound ? 'session-not-found' : 'session-probe-failed'
      const outcome = nativeOutcome('resume-failed', { nativeId: expectedNativeId, detail })
      return {
        ok: false,
        reason: probe.error === 'timeout' ? 'timeout' : probe.error === 'aborted' ? 'cancelled' : 'bad-response',
        ...(outcome ? { session: outcome } : {}),
      }
    }
    if (metadataFailure !== null) {
      const outcome = nativeOutcome('resume-failed', { nativeId: expectedNativeId, detail: metadataFailure })
      return { ok: false, reason: 'bad-response', ...(outcome ? { session: outcome } : {}) }
    }
  }
  const runAcpAttempt = async (): Promise<AttemptResult> => {
    const runAcp = ops.runAcp
    if (!runAcp) {
      return { result: { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }, text: '', failureText: '', toolSeen: false }
    }
    return runAcpConversation({
      runAcp: (file, args, opts) => runAcp(file, args, opts as AgentRunOptions),
      file,
      args: ['acp'],
      provider: 'opencode-acp',
      protocolVersion: 1,
      ...(req.requestPermission ? { requestPermission: req.requestPermission } : {}),
      ...(acpEnv !== undefined ? { env: acpEnv } : {}),
      ...(workDir !== undefined ? { workDir } : {}),
      home: ops.home,
      prompt: finalUserPrompt,
      ...(req.images !== undefined ? { images: req.images } : {}),
      modelValue: acpModelConfigValue(req.model),
      reasoningVariant: acpVariant,
      mcpServers: acpMcpServers(req),
      mcpPolicy: 'legacy',
      timeoutMs: CLI_CHAT_TIMEOUT_MS,
      ...(req.signal ? { signal: req.signal } : {}),
      ...(typeof req.budgetKey === 'string' && req.budgetKey !== '' ? { budgetKey: req.budgetKey } : {}),
      ...(req.carryover !== undefined ? { carryover: req.carryover } : {}),
      onEvent: emitEvent,
      classifyFailure: classifyCliFailure,
      ...(nativeEligible && nativeRequest && nativeSupport && nativeProviderInstance && stableWorkDir !== undefined
        ? {
            native: {
              provider: nativeSupport.provider,
              providerInstance: nativeProviderInstance,
              libraryId: nativeRequest.libraryId,
              cwd: stableWorkDir,
              ...(expectedNativeId !== undefined ? { expectedNativeId } : {}),
              ...(nativeRequest.resumePrompt !== undefined ? { resumePrompt: { user: finalUserPrompt } } : {}),
              policy: 'legacy' as const,
            },
          }
        : {}),
    })
  }
  const runAttempt = async (): Promise<AttemptResult> => {
    if (useAcp) return runAcpAttempt()
    const decoder = createCliStreamDecoder(req.agent)
    const scanner = nativeCliPlan !== undefined ? createNativeCliSessionScanner(req.agent) : undefined
    let receivedChunk = false
    let toolSeen = false
    const consume = (events: AiStreamEvent[]): void => {
      for (const event of events) {
        if (event.type === 'tool' || event.type === 'subagent') toolSeen = true
        if (req.onEvent) emitEvent(event)
      }
    }
    let result: AgentRunResult
    try {
      result = await ops
        .run(file, args, {
          timeoutMs: CLI_CHAT_TIMEOUT_MS,
          ...(plan.promptViaStdin ? { input: finalUserPrompt } : {}),
          ...(env ? { env } : {}),
          ...(workDir !== undefined ? { cwd: workDir } : {}),
          ...(req.signal ? { signal: req.signal } : {}),
          ...(typeof req.budgetKey === 'string' && req.budgetKey !== '' ? { budgetKey: req.budgetKey } : {}),
          onStdout: (chunk: string) => {
            receivedChunk = true
            scanner?.push(chunk)
            consume(decoder.push(chunk))
          },
        })
        .catch((): AgentRunResult => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }))
    } catch {
      result = { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }
    }
    if (!receivedChunk) {
      scanner?.push(result.stdout)
      consume(decoder.push(result.stdout))
    }
    consume(decoder.end())
    const text = decoder.text().slice(0, 200000)
    const failureText = decoder.errorText()
    const strayText = decoder.strayText()
    const base: AttemptResult = {
      result,
      text,
      failureText,
      toolSeen,
      protocolClean: decoder.structuredOnly(),
      ...(strayText !== '' ? { strayText } : {}),
      ...(decoder.usage() ? { usage: decoder.usage() } : {}),
    }
    if (nativeCliPlan === undefined || scanner === undefined) return base
    const scan = scanner.end()
    if (nativeCliPlan.mode === 'resume') {
      const expected = nativeCliPlan.nativeId
      if (scan.conflict || (scan.nativeId !== null && scan.nativeId !== expected)) {
        return {
          ...base,
          failure: 'bad-response',
          ...(nativeOutcome('resume-failed', { nativeId: expected, detail: 'session-id-mismatch' })
            ? { session: nativeOutcome('resume-failed', { nativeId: expected, detail: 'session-id-mismatch' }) }
            : {}),
        }
      }
      if (!result.ok || result.error !== undefined || failureText.trim() !== '') {
        return {
          ...base,
          ...(nativeOutcome('resume-failed', { nativeId: expected, detail: 'resume-command-failed' })
            ? { session: nativeOutcome('resume-failed', { nativeId: expected, detail: 'resume-command-failed' }) }
            : {}),
        }
      }
      if (scan.nativeId !== expected) {
        return {
          ...base,
          failure: 'bad-response',
          ...(nativeOutcome('resume-failed', { nativeId: expected, detail: 'native-id-missing' })
            ? { session: nativeOutcome('resume-failed', { nativeId: expected, detail: 'native-id-missing' }) }
            : {}),
        }
      }
      return {
        ...base,
        ...(nativeOutcome('resumed', { nativeId: expected }) ? { session: nativeOutcome('resumed', { nativeId: expected }) } : {}),
      }
    }
    if (!result.ok || result.error !== undefined || failureText.trim() !== '' || scan.conflict || scan.nativeId === null) {
      const outcome = nativeOutcome('resume-failed', {
        detail: scan.conflict ? 'session-id-mismatch' : 'native-id-missing',
      })
      return {
        ...base,
        ...(result.ok && result.error === undefined && failureText.trim() === '' ? { failure: 'bad-response' as const } : {}),
        ...(result.ok && result.error === undefined && failureText.trim() === '' && outcome ? { session: outcome } : {}),
      }
    }
    return {
      ...base,
      ...(nativeOutcome('created', { nativeId: scan.nativeId }) ? { session: nativeOutcome('created', { nativeId: scan.nativeId }) } : {}),
    }
  }
  for (let attempt = 0; ; attempt += 1) {
      stats.attempts = attempt + 1
      const current = await runAttempt()
      const res = current.result
      if (res.waited === true) stats.waited = true
      if (typeof res.waitedMs === 'number' && Number.isFinite(res.waitedMs) && res.waitedMs > 0) {
        stats.waitedMs += res.waitedMs
      }
      let failure: AiFailure | null = current.failure ?? null
      if (failure === null) {
        if (res.error === 'timeout') failure = 'timeout'
        else if (res.error === 'aborted') failure = 'cancelled'
        else if (res.error === 'spawn') failure = 'no-config'
        else if (!res.ok) failure = classifyCliFailure(res.stderr, res.stdout, current.failureText)
        else if (current.text === '' && !(
          (useAcp && current.toolSeen && current.failureText.trim() === '')
          || (!useAcp && req.agent === 'opencode' && current.toolSeen && current.failureText.trim() === ''
            && res.stderr.trim() === '' && current.protocolClean === true)
        )) {
          const structured = current.failureText.trim() !== ''
            ? current.failureText
            : res.stderr.trim() === '' ? current.strayText ?? '' : ''
          failure = classifyCliFailure(res.stderr, res.stdout, structured)
        }
      }
      if (failure === null) {
        return {
          ok: true,
          text: current.text,
          ...(current.usage ? { usage: current.usage } : {}),
          ...(current.session ? { session: current.session } : {}),
        }
      }
      if (req.signal?.aborted) {
        return {
          ok: false,
          reason: 'cancelled',
          ...(current.session ? { session: current.session } : {}),
        }
      }
      const canRetry = attempt === 0
        && failure === 'connection-interrupted'
        && !current.toolSeen
        && !req.signal?.aborted
        && !nativeEligible
      if (!canRetry) {
        if (failure === 'timeout') stats.timeoutPhase = 'cli'
        return {
          ok: false,
          reason: failure,
          ...(current.session ? { session: current.session } : {}),
        }
      }
      // 丢弃失败尝试的流式预览，明确告知重连；下一次尝试使用全新进程/连接与新解码器
      emitEvent({ type: 'reset' })
      emitEvent({ type: 'status', state: 'reconnecting' })
      if (!(await waitForCliRetry(CLI_RETRY_DELAY_MS, req.signal))) {
        return { ok: false, reason: req.signal?.aborted ? 'cancelled' : 'timeout' }
      }
    }
  } finally {
    try {
      for (const tempPath of tempPaths) removeTempPlanFile(ops, tempPath)
      if (keepWorkDir && workDir !== undefined) {
        for (const relativePath of writtenWorkFiles) {
          try {
            ops.removeWorkFile?.(workDir, relativePath)
          } catch {
            /* 清理失败不阻塞锁释放 */
          }
        }
      }
      if (workDir !== undefined && !keepWorkDir) removeEmptyWorkDir(ops, workDir)
    } finally {
      releaseStableDirLock?.()
    }
  }
}
