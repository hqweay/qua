/**
 * 通用 ACP 能力探测：最小 transport 接口 + 一次 initialize / session/new。
 *
 * 安全边界：initialize 的 clientCapabilities 为空（不向 Agent 开放 Qua 的文件读写
 * 或终端通道）；session/new 的 mcpServers 为空（不注入任何工具服务）；不发送
 * prompt；遇到权限请求一律回 cancelled，不自动放行。进程只由调用方传入的句柄启动。
 */
import {
  acpErrorText,
  acpRequest,
  parseAcpObject,
  parseAcpLine,
} from './acp.ts'
import {
  applyAcpSessionCapabilities,
  emptyAcpCapabilities,
  sanitizeAcpCapabilities,
  type AcpCapabilities,
} from './acp-registry.ts'
import { acpInitializeParams, parseAcpHandshake, type AcpProtocolVersion } from './acp-handshake.ts'

export interface AcpProbeResponse {
  result?: unknown
  error?: unknown
}

/** 后续通用 ACP transport 只需实现这一个请求面 */
export interface AcpProbeConnection {
  request(method: string, params?: Record<string, unknown>): Promise<AcpProbeResponse>
  close(): void
  /** Spawn-backed connections resolve after the child has actually exited. */
  waitForClose?(): Promise<void>
}

export interface AcpProbeResult {
  ok: boolean
  /** 失败发生在哪一步；ok 时为 done */
  phase: 'initialize' | 'session' | 'done'
  error: string
  capabilities: AcpCapabilities
  authStatus?: AcpAuthStatus
}

export interface AcpAuthStatus {
  state: 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown'
  accounts: string[]
}

export interface AcpProbeOptions {
  /** session/new 用的工作目录（调用方给空临时目录，不暴露仓库） */
  cwd: string
  /** 只探 initialize 时关掉会话建立（默认建立，用于读取模式/模型） */
  sessionSetup?: boolean
  /** 仅用户明确选择 agent 类型时提供；凭证由 Agent 自己通过 ACP 流程收集 */
  authMethodId?: string
  /** 默认请求 ACP v2；可为特定兼容 Agent 明确钉 v1。 */
  protocolVersion?: AcpProtocolVersion
}

/** ACP v1 defaults an omitted auth type to Agent-managed; other types use other client flows. */
export function isAcpAgentAuthMethod(raw: unknown): boolean {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false
  const type = (raw as Record<string, unknown>).type
  return type === undefined || type === 'agent'
}

function authStatusIsAdvertised(raw: unknown, version: AcpProtocolVersion): boolean {
  const result = parseAcpObject(raw)
  const caps = parseAcpObject(version === 1 ? result?.agentCapabilities : result?.capabilities)
  return parseAcpObject(parseAcpObject(caps?.auth)?.status) !== null
}

function authStatusState(raw: unknown): AcpAuthStatus['state'] {
  return raw === 'authenticated' || raw === 'unauthenticated' || raw === 'not_required' ? raw : 'unknown'
}

function validAuthLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const label = raw.trim()
  return label !== '' && label.length <= 100 && !/[\u0000-\u001f\u007f-\u009f]/.test(label) ? label : null
}

function uniqueAuthLabels(values: unknown[], project: (raw: unknown) => unknown): string[] {
  const accounts: string[] = []
  for (const value of values) {
    const label = validAuthLabel(project(value))
    if (label === null || accounts.includes(label)) continue
    accounts.push(label)
    if (accounts.length >= 16) break
  }
  return accounts
}

function parseAuthStatus(raw: unknown): AcpAuthStatus {
  const result = parseAcpObject(raw)
  const state = authStatusState(result?.state)
  if (!result || (result.accounts !== undefined && !Array.isArray(result.accounts))) {
    return { state: 'unknown', accounts: [] }
  }
  const accounts = uniqueAuthLabels(Array.isArray(result.accounts) ? result.accounts : [], (account) => parseAcpObject(account)?.label)
  return { state, accounts }
}

function sanitizeAuthStatus(raw: unknown): AcpAuthStatus | undefined {
  const result = parseAcpObject(raw)
  if (!result) return undefined
  const state = authStatusState(result.state)
  if (!Array.isArray(result.accounts)) return { state: 'unknown', accounts: [] }
  const accounts = uniqueAuthLabels(result.accounts, (label) => label)
  return { state, accounts }
}

function isAuthRequired(raw: unknown): boolean {
  const error = parseAcpObject(raw)
  return error?.code === -32000 && (typeof error.message !== 'string' || error.message.trim().toLowerCase() !== 'connection closed')
}

async function readAuthStatus(connection: AcpProbeConnection): Promise<AcpAuthStatus> {
  try {
    const response = await connection.request('auth/status', {})
    return response.error === undefined ? parseAuthStatus(response.result) : { state: 'unknown', accounts: [] }
  } catch {
    return { state: 'unknown', accounts: [] }
  }
}

/** 把一行行 stdout 喂给 JSON-RPC 客户端；由传输层调用 `feed` */
export interface AcpLineConnection extends AcpProbeConnection {
  feed(chunk: string): void
}

/** 由任意可写/可关闭句柄构造最小 JSON-RPC 客户端（复用现有 acp.ts 纯编解码） */
export function acpLineConnection(handle: {
  write(text: string): void
  close(): void
  waitForClose?: () => Promise<void>
}): AcpLineConnection {
  let closed = false
  let nextId = 1
  let lineBuf = ''
  const pending = new Map<number, (msg: Record<string, unknown>) => void>()

  const close = (): void => {
    if (closed) return
    closed = true
    for (const [id, settle] of pending) {
      settle({ jsonrpc: '2.0', id, error: { code: -32000, message: 'connection closed' } })
    }
    pending.clear()
    try {
      handle.close()
    } catch {
      /* ignore */
    }
  }

  const processLine = (raw: string): void => {
    const msg = parseAcpLine(raw)
    if (!msg || msg.jsonrpc !== '2.0') return
    const method = typeof msg.method === 'string' ? msg.method : ''
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : undefined
    if (method === '') {
      if (typeof id !== 'number') return
      const hasResult = Object.hasOwn(msg, 'result')
      const hasError = Object.hasOwn(msg, 'error')
      if (hasResult === hasError) return
      const settle = pending.get(id)
      if (!settle) return
      pending.delete(id)
      settle(msg)
      return
    }
    if (id === undefined) return
    if (method === 'session/request_permission') {
      // 探测阶段不执行工具，权限请求一律取消（即使参数里带 allow 选项）
      handle.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { outcome: { outcome: 'cancelled' } },
      })}\n`)
      return
    }
    handle.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Method not found' },
    })}\n`)
  }

  return {
    feed(chunk: string) {
      if (closed || chunk === '') return
      lineBuf += chunk
      for (;;) {
        const nl = lineBuf.indexOf('\n')
        if (nl < 0) break
        const line = lineBuf.slice(0, nl).replace(/\r$/, '')
        lineBuf = lineBuf.slice(nl + 1)
        if (line.trim() !== '') processLine(line)
      }
    },
    request(method, params) {
      return new Promise((resolve) => {
        if (closed) {
          resolve({ error: { code: -32000, message: 'connection closed' } })
          return
        }
        const id = nextId
        nextId += 1
        pending.set(id, (msg) => resolve({
          ...(msg.result !== undefined ? { result: msg.result } : {}),
          ...(msg.error !== undefined ? { error: msg.error } : {}),
        }))
        try {
          handle.write(`${JSON.stringify(acpRequest(id, method, params))}\n`)
        } catch {
          pending.delete(id)
          resolve({ error: { code: -32000, message: 'write failed' } })
        }
      })
    },
    close,
    ...(handle.waitForClose ? { waitForClose: () => handle.waitForClose?.() ?? Promise.resolve() } : {}),
  }
}

/** 适配 ACP 进程句柄：stdout 分片 → feed；进程退出 → 关闭等待中的请求 */
export function acpHandleConnection(handle: {
  write(text: string): void
  close(): void
  readonly result?: Promise<unknown>
  waitForClose?: () => Promise<void>
}): AcpLineConnection {
  const connection = acpLineConnection(handle)
  if (handle.result !== undefined) {
    const onDone = (): void => {
      // 进程退出后再读最后一截缓冲，随后让未决请求失败
      connection.feed('\n')
      connection.close()
    }
    void handle.result.then(onDone, onDone)
  }
  return connection
}

/**
 * 按真实协议响应产出能力报告：先 initialize，再（可选）session/new。
 * 任一步失败都保留此前真实读到的能力，不伪造可用。
 */
export async function probeAcpCapabilities(
  connection: AcpProbeConnection,
  options: AcpProbeOptions,
): Promise<AcpProbeResult> {
  let capabilities = emptyAcpCapabilities()
  try {
    if (options.authMethodId !== undefined && options.sessionSetup === false) {
      return { ok: false, phase: 'session', error: 'auth-requires-session', capabilities }
    }
    const requestedVersion = options.protocolVersion ?? 2
    const init = await connection.request('initialize', acpInitializeParams(requestedVersion, true))
    if (init.error !== undefined) {
      return { ok: false, phase: 'initialize', error: acpErrorText(init.error), capabilities }
    }
    const handshake = parseAcpHandshake(init.result, requestedVersion)
    if (!handshake.ok) {
      return { ok: false, phase: 'initialize', error: handshake.error, capabilities }
    }
    capabilities = handshake.caps
    const negotiatedVersion = handshake.version
    if (options.sessionSetup === false) return { ok: true, phase: 'done', error: '', capabilities }
    if (options.authMethodId !== undefined) {
      const requestedId = options.authMethodId
      const advertised = capabilities.authMethods.find(method => method.id === requestedId && isAcpAgentAuthMethod(method))
      if (typeof requestedId !== 'string' || requestedId.trim() === '' || advertised === undefined) {
        return { ok: false, phase: 'session', error: 'auth-method-unavailable', capabilities }
      }
      const auth = await connection.request(negotiatedVersion === 2 ? 'auth/login' : 'authenticate', { methodId: requestedId })
      if (auth.error !== undefined) {
        return { ok: false, phase: 'session', error: 'auth-failed', capabilities }
      }
      if (!parseAcpObject(auth.result)) {
        return { ok: false, phase: 'session', error: 'bad-auth-response', capabilities }
      }
    }
    const authStatus = authStatusIsAdvertised(init.result, negotiatedVersion)
      ? await readAuthStatus(connection) : undefined
    if (authStatus?.state === 'unauthenticated') {
      return { ok: false, phase: 'session', error: 'auth_required', capabilities, authStatus }
    }
    const session = await connection.request('session/new', {
      cwd: options.cwd,
      mcpServers: [],
    })
    if (session.error !== undefined) {
      return {
        ok: false,
        phase: 'session',
        error: isAuthRequired(session.error) ? 'auth_required' : acpErrorText(session.error),
        capabilities,
        ...(authStatus ? { authStatus } : {}),
      }
    }
    const sessionResult = parseAcpObject(session.result)
    if (!sessionResult || typeof sessionResult.sessionId !== 'string' || sessionResult.sessionId.trim() === '') {
      return { ok: false, phase: 'session', error: 'bad-session-response', capabilities, ...(authStatus ? { authStatus } : {}) }
    }
    capabilities = applyAcpSessionCapabilities(capabilities, session.result)
    return { ok: true, phase: 'done', error: '', capabilities, ...(authStatus ? { authStatus } : {}) }
  } finally {
    connection.close()
    await connection.waitForClose?.()
  }
}

/** 从 `onStdout` 接线的进程句柄跑完整探测（供主进程 IPC 调用） */
export async function probeAcpHandle(
  run: (onStdout: (chunk: string) => void) => {
    write(text: string): void
    close(): void
    readonly result?: Promise<unknown>
    waitForClose?: () => Promise<void>
  },
  options: AcpProbeOptions,
): Promise<AcpProbeResult> {
  let connection: AcpLineConnection | null = null
  const handle = run((chunk) => connection?.feed(chunk))
  connection = acpHandleConnection(handle)
  return probeAcpCapabilities(connection, options)
}

/** 渲染层收到的探针结果归一：阶段/错误文案限长，能力按已知形状重建 */
export function sanitizeAcpProbeResult(raw: unknown): AcpProbeResult {
  const o = parseAcpObject(raw)
  if (!o) {
    return { ok: false, phase: 'initialize', error: 'bad-output', capabilities: emptyAcpCapabilities() }
  }
  const phase = o.phase === 'initialize' || o.phase === 'session' || o.phase === 'done'
    ? o.phase
    : 'initialize'
  const ok = o.ok === true && phase === 'done'
  const rawError = typeof o.error === 'string' ? o.error.trim() : ''
  const error = rawError.slice(0, 300)
  const authStatus = sanitizeAuthStatus(o.authStatus)
  return {
    ok,
    phase,
    error: ok ? '' : (error || (phase === 'initialize' ? 'bad-output' : 'probe-failed')),
    capabilities: sanitizeAcpCapabilities(o.capabilities),
    ...(authStatus ? { authStatus } : {}),
  }
}

export interface AcpProbeSpawnOptions {
  timeoutMs: number
  cwd: string
  onStdout: (chunk: string) => void
}

export interface AcpProbeHandle {
  write(text: string): void
  close(): void
  readonly result?: Promise<unknown>
}

export type AcpProbeSpawn = (
  file: string,
  args: readonly string[],
  opts: AcpProbeSpawnOptions,
) => AcpProbeHandle

/** 可注入的探测入口：命令已由调用方解析为本机受信可执行文件，argv 不拼 shell */
export async function probeAcpRegistryInstance(
  spawn: AcpProbeSpawn | undefined,
  file: string,
  args: readonly string[],
  options: AcpProbeOptions & { timeoutMs?: number },
): Promise<AcpProbeResult> {
  if (!spawn) {
    return { ok: false, phase: 'initialize', error: 'spawn', capabilities: emptyAcpCapabilities() }
  }
  try {
    return await probeAcpHandle(
      (onStdout) => spawn(file, args, {
        timeoutMs: options.timeoutMs ?? 8000,
        cwd: options.cwd,
        onStdout,
      }),
      options,
    )
  } catch {
    return { ok: false, phase: 'initialize', error: 'spawn', capabilities: emptyAcpCapabilities() }
  }
}
