/**
 * **外部 MCP 服务器的设备态配置**（纯判据：形状、校验、归一、CLI 注入时的安全命名）。
 *
 * 边界：
 *   - 只支持 Streamable HTTP / SSE URL（stdio 命令等于任意本机代码执行，本轮明确不支持）；
 *   - 静态 headers 会上车 CLI 注入（校验后夹进 env/临时配置，不进 argv 日志）；敏感 token
 *     不进这份偏好——按服务器 id 存系统钥匙串（现有 aiSetSecret/aiHasSecret），这里只留
 *     `auth: 'bearer'` 这个「有没有配 bearer」的标记；
 *   - 外部服务器工具不走 Qua MCP 的审批通道，所以只在自动档（scope=write 且非需同意提案档）
 *     时注入 CLI；read / 无 scope 一律不注入（最小安全控制，见 externalMcpForScope）。
 */
import { parseStrictHttpUrl } from '../infra/url.ts'

export const EXTERNAL_MCP_MAX_SERVERS = 32
export const EXTERNAL_MCP_MAX_HEADERS = 16
export const EXTERNAL_MCP_URL_MAX = 2048
export const EXTERNAL_MCP_NAME_MAX = 64

export const EXTERNAL_MCP_TRANSPORTS = ['http', 'sse'] as const
export type ExternalMcpTransport = (typeof EXTERNAL_MCP_TRANSPORTS)[number]

export interface ExternalMcpHeader {
  name: string
  value: string
}

export interface ExternalMcpServer {
  /** 32 位十六进制（同时作为系统钥匙串里 token 的条目 id） */
  id: string
  name: string
  transport: ExternalMcpTransport
  url: string
  headers?: ExternalMcpHeader[]
  /** 配了 bearer token（值在系统钥匙串，不在这里）；缺省 = 不带鉴权 */
  auth?: 'bearer'
  /** 缺省视为启用，显式 false 才停用 */
  enabled?: boolean
}

export type ExternalMcpIssueField = 'id' | 'name' | 'transport' | 'url' | 'headers'
export type ExternalMcpIssueCode =
  | 'required'
  | 'badId'
  | 'badName'
  | 'duplicate'
  | 'badTransport'
  | 'badUrl'
  | 'tooLong'
  | 'badHeader'
  | 'tooMany'

export interface ExternalMcpIssue {
  field: ExternalMcpIssueField
  code: ExternalMcpIssueCode
}

export function isExternalMcpServerId(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
}

export function sameExternalMcpServer(a: ExternalMcpServer, b: ExternalMcpServer): boolean {
  return a.id === b.id
    && a.name === b.name
    && a.transport === b.transport
    && a.url === b.url
    && a.auth === b.auth
    && isExternalMcpEnabled(a) === isExternalMcpEnabled(b)
    && (a.headers ?? []).length === (b.headers ?? []).length
    && (a.headers ?? []).every((header, index) => {
      const other = b.headers?.[index]
      return header.name === other?.name && header.value === other.value
    })
}

/** 严格解析外部 MCP URL：只收 http(s)、无 userinfo/query/fragment/空白/控制字符/反斜杠 */
export function parseExternalMcpUrl(raw: string): URL | null {
  const s = raw.trim()
  if (s === '' || s.length > EXTERNAL_MCP_URL_MAX) return null
  return parseStrictHttpUrl(s)
}

function validExternalMcpToken(value: string): boolean {
  return value.length > 0 && value.length <= 4096 && !/[\s\u0000-\u001f\u007f]/.test(value)
}

/** 已保存的令牌属于原站点，改地址时只允许同源沿用。 */
export function externalMcpTokenAction(
  saved: ExternalMcpServer | null,
  url: string,
  token: string,
  remove: boolean,
): 'set' | 'clear' | 'keep' | 'none' | 'invalid' | 'different-origin' {
  if (token !== '') return validExternalMcpToken(token) ? 'set' : 'invalid'
  if (saved?.auth !== 'bearer') return 'none'
  if (remove) return 'clear'
  const origin = parseExternalMcpUrl(saved.url)?.origin
  return origin && origin === parseExternalMcpUrl(url)?.origin ? 'keep' : 'different-origin'
}

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/
const RESERVED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'host',
  'content-length',
  'cookie',
  'set-cookie',
  'connection',
  'transfer-encoding',
  'upgrade',
])

export function normalizeHeaderName(name: string): string {
  return name.trim().toLowerCase()
}

export function normalizeExternalMcpHeaders(raw: unknown): {
  headers?: ExternalMcpHeader[]
  issues: ExternalMcpIssue[]
} {
  if (raw === undefined || raw === null) return { issues: [] }
  if (!Array.isArray(raw)) return { issues: [{ field: 'headers', code: 'badHeader' }] }
  if (raw.length > EXTERNAL_MCP_MAX_HEADERS) return { issues: [{ field: 'headers', code: 'tooMany' }] }
  const out: ExternalMcpHeader[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    const value = typeof o.value === 'string' ? o.value.trim() : ''
    if (name === '' && value === '') continue
    if (!HEADER_NAME.test(name) || RESERVED_HEADERS.has(normalizeHeaderName(name))) {
      return { issues: [{ field: 'headers', code: 'badHeader' }] }
    }
    if (value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      return { issues: [{ field: 'headers', code: 'badHeader' }] }
    }
    const key = normalizeHeaderName(name)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name, value })
  }
  return { ...(out.length > 0 ? { headers: out } : {}), issues: [] }
}

/** 校验一条候选服务器（字段级问题；不去重、不读存储） */
export function validateExternalMcpServer(
  candidate: Partial<ExternalMcpServer>,
  others: readonly ExternalMcpServer[] = [],
): ExternalMcpIssue[] {
  const issues: ExternalMcpIssue[] = []
  if (!isExternalMcpServerId(candidate.id)) issues.push({ field: 'id', code: 'badId' })
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
  if (name === '') issues.push({ field: 'name', code: 'required' })
  else if (name.length > EXTERNAL_MCP_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) {
    issues.push({ field: 'name', code: 'badName' })
  } else if (others.some((o) => o.id !== candidate.id && o.name.trim().toLowerCase() === name.toLowerCase())) {
    issues.push({ field: 'name', code: 'duplicate' })
  }
  const transport = candidate.transport ?? 'http'
  if (transport !== 'http' && transport !== 'sse') issues.push({ field: 'transport', code: 'badTransport' })
  const url = typeof candidate.url === 'string' ? candidate.url.trim() : ''
  if (url === '') issues.push({ field: 'url', code: 'required' })
  else if (url.length > EXTERNAL_MCP_URL_MAX) issues.push({ field: 'url', code: 'tooLong' })
  else if (parseExternalMcpUrl(url) === null) issues.push({ field: 'url', code: 'badUrl' })
  const headerResult = normalizeExternalMcpHeaders(candidate.headers)
  issues.push(...headerResult.issues)
  return issues
}

/** 归一单条服务器；非法返回 null（不猜半个） */
export function normalizeExternalMcpServer(raw: unknown): ExternalMcpServer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (!isExternalMcpServerId(o.id)) return null
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (name === '' || name.length > EXTERNAL_MCP_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return null
  const transport: ExternalMcpTransport = o.transport === 'sse' ? 'sse' : 'http'
  if (o.transport !== undefined && o.transport !== 'http' && o.transport !== 'sse') return null
  const url = typeof o.url === 'string' ? o.url.trim() : ''
  if (parseExternalMcpUrl(url) === null) return null
  const headerResult = normalizeExternalMcpHeaders(o.headers)
  if (headerResult.issues.length > 0) return null
  const auth = o.auth === 'bearer' ? ('bearer' as const) : undefined
  return {
    id: o.id,
    name,
    transport,
    url,
    ...(headerResult.headers ? { headers: headerResult.headers } : {}),
    ...(auth ? { auth } : {}),
    ...(o.enabled === false ? { enabled: false } : {}),
  }
}

/** 归一设备偏好里的整个外部 MCP 列表：丢坏条目、按 id/名称去重、有界 */
export function normalizeExternalMcpServersPrefs(raw: unknown): ExternalMcpServer[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: ExternalMcpServer[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const item of raw) {
    if (out.length >= EXTERNAL_MCP_MAX_SERVERS) break
    const server = normalizeExternalMcpServer(item)
    if (!server || ids.has(server.id)) continue
    const nameKey = server.name.toLowerCase()
    if (names.has(nameKey)) continue
    ids.add(server.id)
    names.add(nameKey)
    out.push(server)
  }
  return out.length > 0 ? out : undefined
}

export function isExternalMcpEnabled(server: Pick<ExternalMcpServer, 'enabled'>): boolean {
  return server.enabled !== false
}

export function enabledExternalMcpServers(
  servers: readonly ExternalMcpServer[] | undefined,
): ExternalMcpServer[] {
  return (servers ?? []).filter(isExternalMcpEnabled)
}

export type ExternalMcpScope = 'none' | 'read' | 'write' | null | undefined

/**
 * 最小安全控制：外部 MCP 工具不经 Qua 的逐次审批，只在自动档（write 且非提案档）注入；
 * 本函数挡 read/无 scope，提案档由调用方（主进程 AIChat）另挡；外部工具不会被悄悄放出去。
 */
export function externalMcpForScope(
  scope: ExternalMcpScope,
  servers: readonly ExternalMcpServer[] | undefined,
): ExternalMcpServer[] {
  if (scope !== 'write') return []
  return enabledExternalMcpServers(servers)
}

/** 本轮调用传给 CLI 的外部服务器（token/headers 由主进程解析；token 不进 argv/临时文件原文） */
export interface AgentExternalMcpServer {
  name: string
  transport: ExternalMcpTransport
  url: string
  headers?: readonly ExternalMcpHeader[]
  token?: string
}

/** CLI 配置键 / 工具前缀用的安全 slug（小写字母数字下划线，避开保留名 qua） */
export function externalMcpSlug(
  name: string,
  index: number,
  used: Set<string> = new Set(),
): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20)
  let slug = `ext_${base === '' ? 'server' : base}`
  if (slug === 'qua') slug = 'ext_qua'
  let candidate = slug
  let n = index
  while (used.has(candidate)) {
    candidate = `${slug}_${n}`
    n += 1
  }
  used.add(candidate)
  return candidate
}

/** 主进程把偏好里的服务器（无 token）变成可注入的 Agent 列表（坏值静默丢弃） */
export function toAgentExternalMcpServers(
  servers: readonly ExternalMcpServer[],
  tokenOf: (server: ExternalMcpServer) => string | null | undefined,
): AgentExternalMcpServer[] {
  const out: AgentExternalMcpServer[] = []
  for (const server of servers) {
    const url = parseExternalMcpUrl(server.url) === null ? null : server.url.trim()
    if (url === null) continue
    const headers = normalizeExternalMcpHeaders(server.headers).headers
    let token: string | undefined
    if (server.auth === 'bearer') {
      const raw = tokenOf(server)
      if (typeof raw !== 'string' || !validExternalMcpToken(raw)) continue
      token = raw
    }
    out.push({
      name: server.name,
      transport: server.transport,
      url,
      ...(headers ? { headers } : {}),
      ...(token !== undefined ? { token } : {}),
    })
  }
  return out
}
