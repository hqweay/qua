/**
 * 通用 ACP Agent 实例注册与能力解析（纯数据，零 IO）。
 *
 * 实例只来自用户在设置页手动填写的本机受信程序：不写默认启用，不从笔记内容/
 * 远程配置生成，命令与参数分开存放（调用方 shell:false，不拼 shell）。能力字段
 * 一律从真实 `initialize` / `session/new` 响应读取，未声明的能力显示为不支持，
 * 不按 Agent 名字猜。
 */
import type { MsgId } from '../infra/msg.ts'

export const ACP_REGISTRY_MAX_INSTANCES = 64
export const ACP_REGISTRY_MAX_ARGS = 32
export const ACP_REGISTRY_MAX_COMMAND = 1024
export const ACP_REGISTRY_MAX_ARG = 256
export const ACP_REGISTRY_MAX_NAME = 80

export interface AcpRegistryInstance {
  /** 稳定 id；改名/改命令不改 id */
  id: string
  /** 用户起的显示名 */
  name: string
  /** 本机可执行文件绝对路径或命令名（解析后仍 shell:false） */
  command: string
  /** 逐项参数；不经 shell 分词 */
  args: string[]
  /** 必须由用户明确打开；缺省/非法一律 false */
  enabled: boolean
  /** 关闭时连同外部 MCP 一并不传，仍可发送用户选择的上下文。 */
  tools?: 'none'
  protocolVersion?: 1
}

/** 设置页「添加」时的起点：只填模板，仍要用户确认路径并手动启用 */
export interface AcpNativePreset {
  key: string
  name: string
  command: string
  args: readonly string[]
  desc?: MsgId
  experimental?: boolean
  tools?: AcpRegistryInstance['tools']
  bridgeSource?: string
}

export const ACP_NATIVE_PRESETS: readonly AcpNativePreset[] = [
  {
    key: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    desc: 'ui.ai.acp.presets.opencode',
  },
  {
    key: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    args: ['--acp'],
    desc: 'ui.ai.acp.presets.gemini',
  },
  {
    key: 'qwen',
    name: 'Qwen Code',
    command: 'qwen',
    args: ['--acp'],
    desc: 'ui.ai.acp.presets.qwen',
  },
  { key: 'copilot', name: 'GitHub Copilot', command: 'copilot', args: ['--acp', '--stdio'], experimental: true },
  { key: 'kimi', name: 'Kimi Code', command: 'kimi', args: ['acp'] },
  {
    key: 'kiro',
    name: 'Kiro CLI',
    command: 'kiro-cli',
    args: ['acp', '--agent-engine', 'v3'],
  },
  { key: 'antigravity', name: 'Google Antigravity', command: 'agy', args: ['acp'] },
  { key: 'fx', name: 'Vercel fx', command: 'fx', args: ['acp'] },
  { key: 'cursor', name: 'Cursor Agent', command: 'cursor-agent', args: ['acp'] },
  { key: 'goose', name: 'Goose', command: 'goose', args: ['acp'] },
  { key: 'hermes', name: 'Hermes Agent', command: 'hermes', args: ['acp'] },
  { key: 'augment', name: 'Augment Code', command: 'auggie', args: ['--acp'] },
  { key: 'droid', name: 'Factory Droid', command: 'droid', args: ['exec', '--output-format', 'acp'] },
  { key: 'kilo', name: 'Kilo Code', command: 'kilo', args: ['acp'] },
  { key: 'mimo', name: 'MiMo Code', command: 'mimo', args: ['acp'] },
  { key: 'minimax', name: 'MiniMax Code', command: 'mcode', args: ['acp'] },
  { key: 'muse', name: 'Muse Code', command: 'muse', args: ['acp'], experimental: true },
  { key: 'grok-cli', name: 'Grok Build CLI', command: 'grok', args: ['agent', 'stdio'] },
  { key: 'prime', name: 'Prime Agent', command: 'prime-agent', args: ['--mode', 'acp'] },
  { key: 'ante', name: 'Ante', command: 'ante', args: ['acp'] },
  { key: 'autohand', name: 'Autohand', command: 'autohand', args: ['--acp'] },
  { key: 'cline', name: 'Cline', command: 'cline', args: ['--acp'] },
  { key: 'codebuddy', name: 'CodeBuddy Code', command: 'codebuddy', args: ['--acp'] },
  { key: 'devin', name: 'Devin', command: 'devin', args: ['acp'] },
  { key: 'mistral-vibe', name: 'Mistral Vibe', command: 'vibe-acp', args: [] },
  { key: 'qoder', name: 'Qoder CLI', command: 'qoder', args: ['--acp'] },
  { key: 'trae-cli', name: 'TRAE CLI', command: 'traecli', args: ['acp', 'serve'] },
  { key: 'crush', name: 'Charm Crush', command: 'crush', args: ['acp'] },
  { key: 'reasonix', name: 'Reasonix', command: 'reasonix', args: ['acp'] },
  { key: 'command-code', name: 'Command Code', command: 'command-code', args: ['acp'] },
  {
    key: 'zcode-bridge',
    name: 'ZCode',
    command: 'zcode-acp-server',
    args: [],
    tools: 'none',
    experimental: true,
    bridgeSource: 'https://github.com/william0wang/zcode-acp',
  },
  { key: 'rovo', name: 'Rovo Dev', command: 'rovo', args: ['acp'], tools: 'none', experimental: true },
  { key: 'openclaw', name: 'OpenClaw', command: 'openclaw', args: ['acp'], tools: 'none' },
  {
    key: 'amp-bridge',
    name: 'Amp',
    command: 'amp-acp',
    args: [],
    tools: 'none',
    bridgeSource: 'https://github.com/tao12345666333/amp-acp',
  },
]

const CONTROL = /[\u0000-\u001f\u007f]/

function cleanText(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim()
  if (value === '' || value.length > max || CONTROL.test(value)) return undefined
  return value
}

export function isAcpInstanceId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw)
}

/** 切换工具权限也必须释放旧进程，避免复用上一会话的工具。 */
export function acpInstanceFingerprint(instance: Pick<AcpRegistryInstance, 'command' | 'args' | 'tools' | 'protocolVersion'>): string {
  return JSON.stringify([instance.command, ...instance.args, ...(instance.tools === 'none' ? [null] : []), ...(instance.protocolVersion === 1 ? [1] : [])])
}

/** 单条实例归一；非法返回 undefined（不猜半个） */
export function normalizeAcpInstance(raw: unknown): AcpRegistryInstance | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  if (!isAcpInstanceId(o.id)) return undefined
  const name = cleanText(o.name, ACP_REGISTRY_MAX_NAME)
  const command = cleanText(o.command, ACP_REGISTRY_MAX_COMMAND)
  if (name === undefined || command === undefined) return undefined
  const rawArgs = o.args === undefined ? [] : o.args
  if (!Array.isArray(rawArgs) || rawArgs.length > ACP_REGISTRY_MAX_ARGS) return undefined
  const args: string[] = []
  for (const item of rawArgs) {
    if (typeof item !== 'string' || cleanText(item, ACP_REGISTRY_MAX_ARG) !== item) return undefined
    args.push(item)
  }
  if (o.tools !== undefined && o.tools !== 'none') return undefined
  if (o.protocolVersion !== undefined && o.protocolVersion !== 1) return undefined
  return {
    id: o.id, name, command, args, enabled: o.enabled === true,
    ...(o.tools === 'none' ? { tools: 'none' } : {}),
    ...(o.protocolVersion === 1 ? { protocolVersion: 1 } : {}),
  }
}

/** 多条实例归一：按 id 去重、限条数；默认全部未启用 */
export function normalizeAcpRegistry(raw: unknown): AcpRegistryInstance[] {
  if (!Array.isArray(raw)) return []
  const out: AcpRegistryInstance[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= ACP_REGISTRY_MAX_INSTANCES) break
    const instance = normalizeAcpInstance(item)
    if (!instance || seen.has(instance.id)) continue
    seen.add(instance.id)
    out.push(instance)
  }
  return out
}

/* ------------------------------------------------------------ 能力解析 */

export interface AcpAuthMethodInfo {
  id: string
  name: string
  description: string
  type: string
  envVars: string[]
}

export interface AcpModeInfo {
  id: string
  name: string
  description: string
}

export type AcpSessionModelState = {
  mechanism: 'config'
  available: { id: string; name: string }[]
  currentModelId: string
  configId: string
} | {
  mechanism: 'legacy'
  available: { id: string; name: string }[]
  currentModelId: string
}

export interface AcpCapabilities {
  protocolVersion: number
  agent: { name: string; version: string } | null
  authMethods: AcpAuthMethodInfo[]
  sessions: {
    /** `agentCapabilities.loadSession`：可按 id 续接已有会话 */
    load: boolean
    /** `agentCapabilities.sessionCapabilities.resume` */
    resume: boolean
    /** `agentCapabilities.sessionCapabilities.list` */
    list: boolean
  }
  /** ACP 原生工具调用通道始终可用；MCP 只按实际声明的 transport */
  tools: {
    acpToolCalls: true
    mcpStdio: boolean
    mcpHttp: boolean
    mcpSse: boolean
  }
  prompt: {
    image: boolean
    audio: boolean
    embeddedContext: boolean
  }
  modes: {
    available: AcpModeInfo[]
    currentId: string
    canSelect: boolean
  }
  models: {
    currentId: string
    available: { id: string; name: string }[]
  } | null
  reasoningLevels?: string[]
}

function objectOf(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function nonEmpty(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function advertised(raw: unknown): boolean {
  return raw === true || objectOf(raw) !== null
}

function listed(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is Record<string, unknown> => objectOf(item) !== null)
}

export function emptyAcpCapabilities(): AcpCapabilities {
  return {
    protocolVersion: 0,
    agent: null,
    authMethods: [],
    sessions: { load: false, resume: false, list: false },
    tools: { acpToolCalls: true, mcpStdio: true, mcpHttp: false, mcpSse: false },
    prompt: { image: false, audio: false, embeddedContext: false },
    modes: { available: [], currentId: '', canSelect: false },
    models: null,
  }
}

function isEnvName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value)
}

function parseAuthMethods(raw: unknown, version: number): AcpAuthMethodInfo[] {
  const methods = new Map<string, AcpAuthMethodInfo | null>()
  for (const method of listed(raw)) {
    const rawId = version === 2 ? method.methodId : method.id
    const id = nonEmpty(rawId)
    if (!id || id !== rawId || id.length > 120 || /[\u0000-\u001f\u007f]/.test(id)) continue
    // 重名方法没有唯一的登录目标，不能凭顺序选中其中一个。
    if (methods.has(id)) {
      methods.set(id, null)
      continue
    }
    const name = nonEmpty(method.name)
    const type = version === 1 && method.type === undefined ? 'agent' : nonEmpty(method.type)
    if (!type || (method.type !== undefined && type !== method.type) || (!name && version === 2)) continue
    const names = listed(method.vars).map(item => nonEmpty(item.name))
      .filter(isEnvName)
    methods.set(id, {
      id, name: name || id, type,
      description: nonEmpty(method.description),
      envVars: [...new Set(names)],
    })
  }
  return [...methods.values()].filter((method): method is AcpAuthMethodInfo => method !== null)
}

function parseConfigOptions(raw: unknown): Record<string, unknown>[] {
  return listed(raw)
}

function findSelectConfig(configs: Record<string, unknown>[], category: string): Record<string, unknown> | null {
  for (const config of configs) {
    if (nonEmpty(config.category).toLowerCase() !== category) continue
    const type = nonEmpty(config.type)
    if (type === '' || type === 'select') return config
  }
  return null
}

export function acpSelectChoices(raw: unknown): { id: string; name: string; description: string }[] {
  const out: { id: string; name: string; description: string }[] = []
  const seen = new Set<string>()
  const visit = (items: unknown): void => {
    for (const item of listed(items)) {
      // 分组形式：{ groupId, name, options: [...] }
      if (Array.isArray(item.options)) {
        visit(item.options)
        continue
      }
      const value = nonEmpty(item.value)
      if (value === '' || seen.has(value)) continue
      seen.add(value)
      out.push({ id: value, name: nonEmpty(item.name) || value, description: nonEmpty(item.description) })
    }
  }
  visit(raw)
  return out
}

/** 菜单展示与 session/set_model / set_config_option 共用同一份可选模型集合。 */
export function parseAcpSessionModelState(rawSession: unknown): AcpSessionModelState | null {
  const session = objectOf(rawSession)
  if (!session) return null
  for (const option of listed(session.configOptions)) {
    const category = nonEmpty(option.category).toLowerCase()
    const type = nonEmpty(option.type)
    if (type !== '' && type !== 'select') continue
    const configId = nonEmpty(option.id) || nonEmpty(option.configId)
    // OpenCode 曾只发 id=model；兼容这个确切旧形状，不把任意无 category 的 select 当模型。
    if (category !== 'model' && !(category === '' && configId === 'model')) continue
    if (configId === '') continue
    const available = acpSelectChoices(option.options).map(({ id, name }) => ({ id, name }))
    if (available.length === 0) continue
    const current = nonEmpty(option.currentValue)
    return {
      mechanism: 'config',
      available,
      currentModelId: available.some((model) => model.id === current) ? current : '',
      configId,
    }
  }
  const models = objectOf(session.models)
  if (!models) return null
  const legacyOptions = listed(models.availableModels).map((item) => ({
    ...item,
    value: nonEmpty(item.modelId) || nonEmpty(item.id) || nonEmpty(item.value),
  }))
  const available = acpSelectChoices(legacyOptions).map(({ id, name }) => ({ id, name }))
  if (available.length === 0) return null
  const current = nonEmpty(models.currentModelId)
  return {
    mechanism: 'legacy',
    available,
    currentModelId: available.some((model) => model.id === current) ? current : '',
  }
}

const REASONING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const REASONING_CONFIG_KEYS = new Set(['effort', 'reasoning', 'reasoningeffort', 'thoughtlevel', 'thinking'])

function reasoningConfigKey(raw: unknown): string {
  return nonEmpty(raw).toLowerCase().replace(/[-_\s]/g, '')
}

export interface AcpReasoningConfig {
  configId: string
  values: string[]
}

/** Only explicit reasoning selects participate; groups and values are normalized once here. */
export function acpReasoningConfig(configOptionsRaw: unknown): AcpReasoningConfig | null {
  for (const config of listed(configOptionsRaw)) {
    const type = nonEmpty(config.type).toLowerCase()
    if (type !== '' && type !== 'select') continue
    const configId = nonEmpty(config.id) || nonEmpty(config.configId)
    if (configId === '') continue
    const category = nonEmpty(config.category)
    const key = reasoningConfigKey(category !== '' ? category : configId)
    if (!REASONING_CONFIG_KEYS.has(key)) continue
    const values = acpSelectChoices(config.options).map((choice) => choice.id)
    if (values.length > 0) return { configId, values }
  }
  return null
}

/** 从 initialize 结果读取协议能力（不读 Agent 名字猜能力） */
export function parseAcpInitializeCapabilities(raw: unknown): AcpCapabilities {
  const caps = emptyAcpCapabilities()
  const result = objectOf(raw)
  if (!result) return caps
  const protocolVersion = typeof result.protocolVersion === 'number' && Number.isFinite(result.protocolVersion)
    ? Math.trunc(result.protocolVersion)
    : 0
  caps.protocolVersion = protocolVersion
  const info = objectOf(protocolVersion === 2 ? result.info : result.agentInfo)
  if (info) {
    const name = nonEmpty(info.name)
    const version = nonEmpty(info.version)
    if (name !== '' || version !== '') caps.agent = { name, version }
  }
  caps.authMethods = parseAuthMethods(result.authMethods, protocolVersion)
  if (protocolVersion === 2) {
    // v2 的 resume/list 是基线方法，MCP 传输则必须逐一声明。
    caps.sessions.resume = true
    caps.sessions.list = true
    caps.tools.mcpStdio = false
    const capabilities = objectOf(result.capabilities)
    const session = objectOf(capabilities?.session)
    if (session) {
      const mcp = objectOf(session.mcp)
      caps.tools.mcpStdio = objectOf(mcp?.stdio) !== null
      caps.tools.mcpHttp = objectOf(mcp?.http) !== null
      const prompt = objectOf(session.prompt)
      if (prompt) {
        caps.prompt.image = objectOf(prompt.image) !== null
        caps.prompt.audio = objectOf(prompt.audio) !== null
        caps.prompt.embeddedContext = objectOf(prompt.embeddedContext) !== null
      }
    }
    return caps
  }
  const agentCaps = objectOf(result.agentCapabilities)
  if (agentCaps) {
    caps.sessions.load = agentCaps.loadSession === true
    const sessionCaps = objectOf(agentCaps.sessionCapabilities)
    if (sessionCaps) {
      caps.sessions.resume = advertised(sessionCaps.resume)
      caps.sessions.list = advertised(sessionCaps.list)
    }
    const mcpCaps = objectOf(agentCaps.mcpCapabilities)
    if (mcpCaps) {
      caps.tools.mcpHttp = mcpCaps.http === true
      caps.tools.mcpSse = mcpCaps.sse === true
    }
    const prompt = objectOf(agentCaps.promptCapabilities)
    if (prompt) {
      caps.prompt.image = prompt.image === true
      caps.prompt.audio = prompt.audio === true
      caps.prompt.embeddedContext = prompt.embeddedContext === true
    }
  }
  return caps
}

/** 从 session/new 结果补上模式与模型（只有 Agent 实际返回的才显示） */
export function applyAcpSessionCapabilities(base: AcpCapabilities, rawSession: unknown): AcpCapabilities {
  const caps: AcpCapabilities = {
    ...base,
    authMethods: [...base.authMethods],
    sessions: { ...base.sessions },
    tools: { ...base.tools },
    prompt: { ...base.prompt },
    modes: { ...base.modes, available: [...base.modes.available] },
    models: base.models ? { currentId: base.models.currentId, available: [...base.models.available] } : null,
    ...(base.reasoningLevels !== undefined ? { reasoningLevels: [...base.reasoningLevels] } : {}),
  }
  const session = objectOf(rawSession)
  if (!session) return caps
  delete caps.reasoningLevels
  const configs = parseConfigOptions(session.configOptions)

  const reasoningConfig = acpReasoningConfig(configs)
  if (reasoningConfig) {
    const levels = reasoningConfig.values.filter((level) => REASONING_LEVELS.has(level))
    if (levels.length > 0) caps.reasoningLevels = levels
  }

  // 模式：优先旧字段 modes，其次 configOptions 里 category=mode 的 select
  const modes = objectOf(session.modes)
  if (modes) {
    const available: AcpModeInfo[] = []
    const seen = new Set<string>()
    for (const item of listed(modes.availableModes)) {
      const id = nonEmpty(item.id)
      if (id === '' || seen.has(id)) continue
      seen.add(id)
      available.push({ id, name: nonEmpty(item.name) || id, description: nonEmpty(item.description) })
    }
    caps.modes = {
      available,
      currentId: nonEmpty(modes.currentModeId),
      canSelect: available.length > 0,
    }
  } else {
    const modeConfig = findSelectConfig(configs, 'mode')
    if (modeConfig) {
      const available = acpSelectChoices(modeConfig.options)
      caps.modes = {
        available,
        currentId: nonEmpty(modeConfig.currentValue),
        canSelect: available.length > 0,
      }
    }
  }

  const modelState = parseAcpSessionModelState(session)
  caps.models = modelState
    ? { currentId: modelState.currentModelId, available: modelState.available }
    : null
  return caps
}

export function parseAcpCapabilities(initializeResult: unknown, sessionResult?: unknown): AcpCapabilities {
  const base = parseAcpInitializeCapabilities(initializeResult)
  return sessionResult === undefined ? base : applyAcpSessionCapabilities(base, sessionResult)
}

/** 渲染层收到的探针结果也要按形状重建，不接受任意对象直通 DOM */
export function sanitizeAcpCapabilities(raw: unknown): AcpCapabilities {
  const out = emptyAcpCapabilities()
  const o = objectOf(raw)
  if (!o) return out
  if (typeof o.protocolVersion === 'number' && Number.isFinite(o.protocolVersion)) {
    out.protocolVersion = Math.max(0, Math.trunc(o.protocolVersion))
  }
  const agent = objectOf(o.agent)
  if (agent) {
    const name = nonEmpty(agent.name).slice(0, 120)
    const version = nonEmpty(agent.version).slice(0, 120)
    if (name !== '' || version !== '') out.agent = { name, version }
  }
  for (const method of listed(o.authMethods).slice(0, 32)) {
    const id = nonEmpty(method.id)
    if (!id || id.length > 120 || (out.protocolVersion === 2 && !nonEmpty(method.type))) continue
    out.authMethods.push({
      id,
      name: (nonEmpty(method.name) || id).slice(0, 120),
      description: nonEmpty(method.description).slice(0, 300),
      type: (nonEmpty(method.type) || 'agent').slice(0, 40),
      envVars: Array.isArray(method.envVars)
        ? method.envVars.filter(isEnvName).slice(0, 16)
        : [],
    })
  }
  const sessions = objectOf(o.sessions)
  if (sessions) {
    out.sessions = { load: sessions.load === true, resume: sessions.resume === true, list: sessions.list === true }
  }
  const tools = objectOf(o.tools)
  if (tools) {
    out.tools = {
      acpToolCalls: true,
      mcpStdio: out.protocolVersion === 2 ? tools.mcpStdio === true : true,
      mcpHttp: tools.mcpHttp === true,
      mcpSse: tools.mcpSse === true,
    }
  }
  const prompt = objectOf(o.prompt)
  if (prompt) {
    out.prompt = { image: prompt.image === true, audio: prompt.audio === true, embeddedContext: prompt.embeddedContext === true }
  }
  const modes = objectOf(o.modes)
  if (modes) {
    const available: AcpModeInfo[] = []
    for (const item of listed(modes.available).slice(0, 32)) {
      const id = nonEmpty(item.id).slice(0, 120)
      if (id === '') continue
      available.push({ id, name: (nonEmpty(item.name) || id).slice(0, 120), description: nonEmpty(item.description).slice(0, 300) })
    }
    out.modes = {
      available,
      currentId: nonEmpty(modes.currentId).slice(0, 120),
      canSelect: modes.canSelect === true && available.length > 0,
    }
  }
  const models = objectOf(o.models)
  if (models) {
    const available: { id: string; name: string }[] = []
    for (const item of listed(models.available).slice(0, 200)) {
      const id = nonEmpty(item.id).slice(0, 200)
      if (id === '') continue
      available.push({ id, name: (nonEmpty(item.name) || id).slice(0, 200) })
    }
    out.models = { currentId: nonEmpty(models.currentId).slice(0, 200), available }
  }
  if (Array.isArray(o.reasoningLevels)) {
    const levels = [...new Set(o.reasoningLevels
      .filter((level): level is string => typeof level === 'string' && REASONING_LEVELS.has(level)))]
    if (levels.length > 0) out.reasoningLevels = levels.slice(0, REASONING_LEVELS.size)
  }
  return out
}
