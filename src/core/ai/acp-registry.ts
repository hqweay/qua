/**
 * 通用 ACP Agent 实例注册与能力解析（纯数据，零 IO）。
 *
 * 实例只来自用户在设置页手动填写的本机受信程序：不写默认启用，不从笔记内容/
 * 远程配置生成，命令与参数分开存放（调用方 shell:false，不拼 shell）。能力字段
 * 一律从真实 `initialize` / `session/new` 响应读取，未声明的能力显示为不支持，
 * 不按 Agent 名字猜。
 */
import type { MsgId } from '../infra/msg.ts'

export const ACP_REGISTRY_MAX_INSTANCES = 16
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
}

/** 设置页「添加」时的起点：只填模板，仍要用户确认路径并手动启用 */
export interface AcpNativePreset {
  key: string
  name: string
  command: string
  args: readonly string[]
  desc: MsgId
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
    args: ['--experimental-acp'],
    desc: 'ui.ai.acp.presets.gemini',
  },
  {
    key: 'qwen',
    name: 'Qwen Code',
    command: 'qwen',
    args: ['--experimental-acp'],
    desc: 'ui.ai.acp.presets.qwen',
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

/** 实例能力指纹：命令或参数一改，旧探测能力即视为失效 */
export function acpInstanceFingerprint(instance: Pick<AcpRegistryInstance, 'command' | 'args'>): string {
  return JSON.stringify([instance.command, ...instance.args])
}

/** 单条实例归一；非法返回 undefined（不猜半个） */
export function normalizeAcpInstance(raw: unknown): AcpRegistryInstance | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  if (!isAcpInstanceId(o.id)) return undefined
  const name = cleanText(o.name, ACP_REGISTRY_MAX_NAME)
  const command = cleanText(o.command, ACP_REGISTRY_MAX_COMMAND)
  if (name === undefined || command === undefined) return undefined
  const args: string[] = []
  if (Array.isArray(o.args)) {
    for (const item of o.args) {
      if (args.length >= ACP_REGISTRY_MAX_ARGS) break
      const arg = cleanText(item, ACP_REGISTRY_MAX_ARG)
      if (arg !== undefined) args.push(arg)
    }
  }
  return { id: o.id, name, command, args, enabled: o.enabled === true }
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
    mcpStdio: true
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

function parseAuthMethods(raw: unknown): AcpAuthMethodInfo[] {
  const out: AcpAuthMethodInfo[] = []
  for (const method of listed(raw)) {
    const id = nonEmpty(method.id)
    if (id === '') continue
    const name = nonEmpty(method.name) || id
    const type = nonEmpty(method.type) || 'agent'
    const envVars: string[] = []
    for (const v of listed(method.vars)) {
      const envName = nonEmpty(v.name)
      if (envName !== '' && !envVars.includes(envName)) envVars.push(envName)
    }
    out.push({
      id,
      name,
      description: nonEmpty(method.description),
      type,
      envVars,
    })
  }
  return out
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

function selectChoices(raw: unknown): { id: string; name: string; description: string }[] {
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

/** 从 initialize 结果读取协议能力（不读 Agent 名字猜能力） */
export function parseAcpInitializeCapabilities(raw: unknown): AcpCapabilities {
  const caps = emptyAcpCapabilities()
  const result = objectOf(raw)
  if (!result) return caps
  const protocolVersion = typeof result.protocolVersion === 'number' && Number.isFinite(result.protocolVersion)
    ? Math.trunc(result.protocolVersion)
    : 0
  caps.protocolVersion = protocolVersion
  const info = objectOf(result.agentInfo)
  if (info) {
    const name = nonEmpty(info.name)
    const version = nonEmpty(info.version)
    if (name !== '' || version !== '') caps.agent = { name, version }
  }
  caps.authMethods = parseAuthMethods(result.authMethods)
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
  }
  const session = objectOf(rawSession)
  if (!session) return caps
  const configs = parseConfigOptions(session.configOptions)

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
      const available = selectChoices(modeConfig.options)
      caps.modes = {
        available,
        currentId: nonEmpty(modeConfig.currentValue),
        canSelect: available.length > 0,
      }
    }
  }

  // 模型：configOptions 里 category=model 的 select（兼容 options 分组）
  const modelConfig = findSelectConfig(configs, 'model')
  if (modelConfig) {
    const available = selectChoices(modelConfig.options).map((choice) => ({ id: choice.id, name: choice.name }))
    caps.models = { currentId: nonEmpty(modelConfig.currentValue), available }
  }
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
    const id = nonEmpty(method.id).slice(0, 120)
    if (id === '') continue
    out.authMethods.push({
      id,
      name: (nonEmpty(method.name) || id).slice(0, 120),
      description: nonEmpty(method.description).slice(0, 300),
      type: (nonEmpty(method.type) || 'agent').slice(0, 40),
      envVars: Array.isArray(method.envVars)
        ? method.envVars.filter((v): v is string => typeof v === 'string' && v !== '').slice(0, 16).map((v) => v.slice(0, 128))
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
      mcpStdio: true,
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
  return out
}
