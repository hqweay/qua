/**
 * **AI 额度读取（主进程）**：从各官方 CLI / 账户凭据读出真实额度窗口。
 *
 * 这里只做 IO 与协议；形状、映射、归一与文案键都在 `src/core/ai/quota.ts`。
 * 读不到、失败或读取期间换了账户，一律返回 `unavailable` 且 `windows: []`——
 * 渲染层不会拿到任何需要猜的百分比。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  agentConfigDir,
  openCodeDataDir,
  type AgentHostOps,
} from '../../src/core/ai/agents.ts'
import {
  claudeQuotaFromUsage,
  codexAuthAccountHint,
  codexQuotaFromRateLimits,
  codexRoutesSpendNativeQuota,
  makeUnavailableQuota,
  openCodeQuotaFromUsage,
  type QuotaReadRequest,
  type QuotaSnapshot,
  type QuotaUnavailableCode,
} from '../../src/core/ai/quota.ts'
import { buildAgentSpawnSpec, hiddenSpawnOptions } from './agents.ts'
import type { Transport } from '../net/transport.ts'

export interface QuotaReaderDeps {
  ops: AgentHostOps
  http?: Transport
  now?: () => number
}

const CODEX_REQUEST_TIMEOUT_MS = 8_000
const CODEX_STARTUP_TIMEOUT_MS = 12_000
const CLAUDE_INIT_TIMEOUT_MS = 15_000
const CLAUDE_USAGE_TIMEOUT_MS = 12_000
const OPENCODE_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const OPENCODE_TIMEOUT_MS = 6_000
const LINE_CAP = 2 * 1024 * 1024

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function nowIso(deps: QuotaReaderDeps): string {
  return new Date(deps.now ? deps.now() : Date.now()).toISOString()
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function safeCommand(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  if (s === '' || s.length > 1024 || /[\u0000-\u001f\u007f]/.test(s)) return undefined
  return s
}

function safeReadText(ops: AgentHostOps, path: string): string | undefined {
  try {
    if (!ops.exists(path)) return undefined
    const text = ops.readText(path)
    return typeof text === 'string' ? text : undefined
  } catch {
    return undefined
  }
}

type ChannelErrorCode = 'timeout' | 'spawn-failed' | 'process-exited' | 'bad-response'

class LineChannelError extends Error {
  readonly code: ChannelErrorCode
  constructor(code: ChannelErrorCode) {
    super(code)
    this.code = code
  }
}

interface Waiter {
  match: (msg: Record<string, unknown>) => boolean
  resolve: (msg: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface LineChannel {
  send(obj: unknown): void
  next(
    match: (msg: Record<string, unknown>) => boolean,
    timeoutMs: number,
  ): Promise<Record<string, unknown>>
  close(): void
}

function killChildTree(child: ChildProcess, platform: string): void {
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
      /* best effort */
    }
  }
  try {
    child.kill()
  } catch {
    /* best effort */
  }
}

function openLineChannel(
  file: string,
  args: readonly string[],
  deps: QuotaReaderDeps,
  envExtra?: Record<string, string>,
): { ok: true; channel: LineChannel } | { ok: false; code: QuotaUnavailableCode } {
  const platform = deps.ops.platform
  const baseEnv = { ...deps.ops.env, ...(envExtra ?? {}) }
  const spec = buildAgentSpawnSpec(file, args, baseEnv, platform)
  if ('error' in spec) return { ok: false, code: 'spawn-failed' }
  let child: ChildProcess
  try {
    child = spawn(spec.exe, spec.argv, hiddenSpawnOptions(spec.env, true))
  } catch {
    return { ok: false, code: 'spawn-failed' }
  }
  let closed = false
  let failure: LineChannelError | null = null
  let buffer = ''
  const decoder = new StringDecoder('utf8')
  const waiters: Waiter[] = []

  const settleAll = (err: LineChannelError): void => {
    failure ??= err
    closed = true
    while (waiters.length > 0) {
      const w = waiters.shift()!
      clearTimeout(w.timer)
      w.reject(err)
    }
  }
  const close = (): void => {
    if (closed) {
      killChildTree(child, platform)
      return
    }
    closed = true
    failure ??= new LineChannelError('process-exited')
    while (waiters.length > 0) {
      const w = waiters.shift()!
      clearTimeout(w.timer)
      w.reject(failure)
    }
    killChildTree(child, platform)
  }
  const feedLine = (line: string): void => {
    const text = line.trim()
    if (text === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    if (!isObject(parsed)) return
    const index = waiters.findIndex((w) => {
      try {
        return w.match(parsed)
      } catch {
        return false
      }
    })
    if (index < 0) return
    const waiter = waiters.splice(index, 1)[0]!
    clearTimeout(waiter.timer)
    waiter.resolve(parsed)
  }
  const feedText = (text: string): void => {
    buffer += text
    if (buffer.length > LINE_CAP) {
      settleAll(new LineChannelError('bad-response'))
      killChildTree(child, platform)
      return
    }
    let nl = buffer.indexOf('\n')
    while (nl >= 0) {
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      feedLine(line)
      nl = buffer.indexOf('\n')
    }
  }
  child.stdout?.on('data', (chunk: Buffer | string) => {
    if (closed) return
    if (typeof chunk === 'string') feedText(chunk)
    else feedText(decoder.write(chunk))
  })
  child.stderr?.on('data', () => {
    /* drain; raw stderr never reaches the renderer */
  })
  child.once('error', () => {
    settleAll(new LineChannelError('spawn-failed'))
  })
  child.once('exit', () => {
    if (closed) return
    const rest = decoder.end()
    if (rest !== '') feedText(rest)
    settleAll(new LineChannelError('process-exited'))
  })
  // Keep event loop from being pinned by a child that ignores stdin close after close().
  child.stdin?.on('error', () => undefined)

  const channel: LineChannel = {
    send(obj) {
      if (closed) return
      try {
        child.stdin?.write(`${JSON.stringify(obj)}\n`)
      } catch {
        settleAll(new LineChannelError('process-exited'))
      }
    },
    next(match, timeoutMs) {
      if (closed) return Promise.reject(failure ?? new LineChannelError('process-exited'))
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const waiter: Waiter = {
          match,
          resolve,
          reject,
          timer: setTimeout(() => {
            const at = waiters.indexOf(waiter)
            if (at >= 0) waiters.splice(at, 1)
            reject(new LineChannelError('timeout'))
          }, timeoutMs),
        }
        waiters.push(waiter)
      })
    },
    close,
  }
  return { ok: true, channel }
}

function codeOfLineError(err: unknown): QuotaUnavailableCode {
  if (err instanceof LineChannelError) {
    switch (err.code) {
      case 'timeout':
        return 'timeout'
      case 'spawn-failed':
        return 'spawn-failed'
      case 'process-exited':
        return 'process-exited'
      case 'bad-response':
        return 'bad-response'
    }
  }
  return 'unexpected'
}

async function waitSend(
  channel: LineChannel,
  obj: unknown,
  match: (msg: Record<string, unknown>) => boolean,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const wait = channel.next(match, timeoutMs)
  channel.send(obj)
  return await wait
}

/* ------------------------------------------------------------ Codex */

interface CodexAccountReadResult {
  account?: Record<string, unknown>
  requiresOpenaiAuth?: boolean
  workspaceRouting?: Record<string, unknown>
  [key: string]: unknown
}

async function readCodexQuota(deps: QuotaReaderDeps, command?: string): Promise<QuotaSnapshot> {
  const checkedAt = nowIso(deps)
  const file = deps.ops.resolveExecutable('codex', 'codex', command)
  if (!file) return makeUnavailableQuota(checkedAt, 'probeFailed', 'not-installed')
  const authPath = deps.ops.join(agentConfigDir('codex', deps.ops), 'auth.json')
  const beforeHint = codexAuthAccountHint(safeReadText(deps.ops, authPath))
  const opened = openLineChannel(file, ['app-server'], deps)
  if (!opened.ok) return makeUnavailableQuota(checkedAt, 'probeFailed', opened.code)
  const channel = opened.channel
  try {
    const initMsg = await waitSend(
      channel,
      {
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'qua', title: 'Qua', version: '0.0.0' },
          capabilities: { experimentalApi: true },
        },
      },
      (msg) => msg.id === 1,
      CODEX_STARTUP_TIMEOUT_MS,
    )
    if ('error' in initMsg) return makeUnavailableQuota(checkedAt, 'probeFailed', 'bad-response')
    channel.send({ method: 'initialized', params: null })

    const accountMsg = await waitSend(
      channel,
      { id: 2, method: 'account/read', params: {} },
      (msg) => msg.id === 2,
      CODEX_REQUEST_TIMEOUT_MS,
    )
    if ('error' in accountMsg || !isObject(accountMsg.result)) {
      return makeUnavailableQuota(checkedAt, 'probeFailed', 'bad-response')
    }
    const accountResult = accountMsg.result as CodexAccountReadResult
    const account = isObject(accountResult.account) ? accountResult.account : null
    if (!account && accountResult.requiresOpenaiAuth === true) {
      return makeUnavailableQuota(checkedAt, 'not-logged-in', 'no-credentials')
    }

    let configResult: unknown
    try {
      const configMsg = await waitSend(
        channel,
        { id: 3, method: 'config/read', params: { includeLayers: false } },
        (msg) => msg.id === 3,
        CODEX_REQUEST_TIMEOUT_MS,
      )
      if ('error' in configMsg) {
        return makeUnavailableQuota(checkedAt, 'probeFailed', 'config-request')
      }
      configResult = configMsg.result
    } catch (err) {
      const code = codeOfLineError(err)
      return makeUnavailableQuota(
        checkedAt,
        'probeFailed',
        code === 'timeout' ? 'timeout' : 'config-request',
      )
    }
    const configObj = isObject(configResult) ? configResult.config : undefined
    if (!codexRoutesSpendNativeQuota(accountResult, configObj)) {
      const code: QuotaUnavailableCode =
        account?.type === 'apiKey' ? 'codex-api-key' : 'codex-custom-route'
      return makeUnavailableQuota(checkedAt, 'unsupported', code)
    }

    const limitsMsg = await waitSend(
      channel,
      { id: 4, method: 'account/rateLimits/read', params: null },
      (msg) => msg.id === 4,
      CODEX_REQUEST_TIMEOUT_MS,
    )
    if ('error' in limitsMsg || !('result' in limitsMsg)) {
      return makeUnavailableQuota(checkedAt, 'probeFailed', 'bad-response')
    }
    const afterHint = codexAuthAccountHint(safeReadText(deps.ops, authPath))
    if (beforeHint !== afterHint) return makeUnavailableQuota(checkedAt, 'account-changed')

    const email =
      account?.type === 'chatgpt' && typeof account.email === 'string' ? account.email : undefined
    const routing = isObject(accountResult.workspaceRouting) ? accountResult.workspaceRouting : null
    const workspaceId =
      typeof routing?.chatgptAccountId === 'string' ? routing.chatgptAccountId : undefined
    const fingerprint = beforeHint ? sha256Hex(`codex:${beforeHint}`) : undefined
    return codexQuotaFromRateLimits({
      checkedAt,
      response: limitsMsg.result,
      account: {
        ...(email ? { email } : {}),
        ...(typeof account?.planType === 'string' ? { planType: account.planType } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(fingerprint ? { credentialFingerprint: fingerprint } : {}),
      },
    })
  } catch (err) {
    return makeUnavailableQuota(checkedAt, 'probeFailed', codeOfLineError(err))
  } finally {
    channel.close()
  }
}

/* ------------------------------------------------------------ Claude */

function claudeAccountConfigPath(ops: AgentHostOps, configDir: string): string {
  const configured = ops.env.CLAUDE_CONFIG_DIR?.trim()
  return configured ? ops.join(configDir, '.claude.json') : ops.join(ops.home, '.claude.json')
}

/** 本地账户/配置身份的稳定哈希（只留在主进程；不发送原文）。 */
function claudeLocalIdentity(ops: AgentHostOps): string {
  const configDir = agentConfigDir('claude', ops)
  const settingsRaw = safeReadText(ops, ops.join(configDir, 'settings.json'))
  let env: Record<string, string> = {}
  if (settingsRaw) {
    try {
      const parsed: unknown = JSON.parse(settingsRaw)
      if (isObject(parsed) && isObject(parsed.env)) {
        for (const key of [
          'ANTHROPIC_AUTH_TOKEN',
          'ANTHROPIC_API_KEY',
          'ANTHROPIC_BASE_URL',
          'CLAUDE_CODE_OAUTH_TOKEN',
        ]) {
          const value = parsed.env[key]
          if (typeof value === 'string' && value.trim() !== '') env[key] = value.trim()
        }
      }
    } catch {
      env = {}
    }
  }
  const accountRaw = safeReadText(ops, claudeAccountConfigPath(ops, configDir))
  let org: string | undefined
  let accountUuid: string | undefined
  if (accountRaw) {
    try {
      const parsed: unknown = JSON.parse(accountRaw)
      const oauth = isObject(parsed) && isObject(parsed.oauthAccount) ? parsed.oauthAccount : null
      if (oauth) {
        if (typeof oauth.organizationUuid === 'string') org = oauth.organizationUuid.trim()
        if (typeof oauth.accountUuid === 'string') accountUuid = oauth.accountUuid.trim()
        else if (typeof oauth.accountUuid === 'number') accountUuid = String(oauth.accountUuid)
      }
    } catch {
      /* account file may be partially written; identity stays empty */
    }
  }
  const credentialsRaw = safeReadText(ops, ops.join(configDir, '.credentials.json'))
  const canonical = JSON.stringify({
    org: org ?? null,
    account: accountUuid ?? null,
    env: Object.fromEntries(
      Object.entries(env)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, sha256Hex(value)]),
    ),
    credentials: credentialsRaw ? sha256Hex(credentialsRaw) : null,
  })
  return sha256Hex(canonical)
}

function claudeInitFingerprint(localIdentity: string, initAccount: Record<string, unknown> | undefined): string {
  return sha256Hex(
    JSON.stringify({
      local: localIdentity,
      email: typeof initAccount?.email === 'string' ? initAccount.email.trim().toLowerCase() : null,
      subscriptionType:
        typeof initAccount?.subscriptionType === 'string' ? initAccount.subscriptionType : null,
      tokenSource: typeof initAccount?.tokenSource === 'string' ? initAccount.tokenSource : null,
      apiProvider: typeof initAccount?.apiProvider === 'string' ? initAccount.apiProvider : null,
      apiKeySource: typeof initAccount?.apiKeySource === 'string' ? initAccount.apiKeySource : null,
    }),
  )
}

function classifyClaudeControlError(text: string): QuotaUnavailableCode {
  const lower = text.toLowerCase()
  if (/time.?out|timed out/.test(lower)) return 'timeout'
  if (/sign|login|log in|auth|token|unauthor|credential/.test(lower)) return 'auth'
  return 'bad-response'
}

interface ControlResult {
  ok: boolean
  response?: Record<string, unknown>
  errorText?: string
}

async function controlRequest(
  channel: LineChannel,
  requestId: string,
  request: Record<string, unknown>,
  timeoutMs: number,
): Promise<ControlResult> {
  const wait = channel.next((msg) => {
    const response = isObject(msg.response) ? msg.response : null
    return msg.type === 'control_response' && response?.request_id === requestId
  }, timeoutMs)
  channel.send({ type: 'control_request', request_id: requestId, request })
  const msg = await wait
  const response = isObject(msg.response) ? msg.response : null
  if (!response) return { ok: false, errorText: '' }
  if (response.subtype !== 'success') {
    return {
      ok: false,
      errorText: typeof response.error === 'string' ? response.error.slice(0, 300) : '',
    }
  }
  return { ok: true, response: isObject(response.response) ? response.response : undefined }
}

async function readClaudeQuota(deps: QuotaReaderDeps, command?: string): Promise<QuotaSnapshot> {
  const checkedAt = nowIso(deps)
  const file = deps.ops.resolveExecutable('claude', 'claude', command)
  if (!file) return makeUnavailableQuota(checkedAt, 'probeFailed', 'not-installed')
  const beforeLocal = claudeLocalIdentity(deps.ops)
  let tempDir: string | undefined
  let channel: LineChannel | undefined
  try {
    tempDir = mkdtempSync(join(tmpdir(), 'qua-claude-quota-'))
    const settingsPath = join(tempDir, 'settings.json')
    const mcpPath = join(tempDir, 'mcp.json')
    writeFileSync(settingsPath, JSON.stringify({ disableAllHooks: true }), { encoding: 'utf8', mode: 0o600 })
    writeFileSync(mcpPath, JSON.stringify({ mcpServers: {} }), { encoding: 'utf8', mode: 0o600 })
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--setting-sources',
      'user,project,local',
      '--settings',
      settingsPath,
      '--strict-mcp-config',
      '--mcp-config',
      mcpPath,
    ]
    const opened = openLineChannel(file, args, deps, {
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_AUTO_CONNECT_IDE: '0',
      CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
    })
    if (!opened.ok) return makeUnavailableQuota(checkedAt, 'probeFailed', opened.code)
    channel = opened.channel

    const init = await controlRequest(
      channel,
      'qua-init',
      { subtype: 'initialize', params: {} },
      CLAUDE_INIT_TIMEOUT_MS,
    )
    if (!init.ok) {
      return makeUnavailableQuota(
        checkedAt,
        'probeFailed',
        classifyClaudeControlError(init.errorText ?? ''),
      )
    }
    const initAccount = isObject(init.response?.account) ? init.response.account : undefined

    const usage = await controlRequest(
      channel,
      'qua-usage',
      { subtype: 'get_usage', params: {} },
      CLAUDE_USAGE_TIMEOUT_MS,
    )
    if (!usage.ok) {
      return makeUnavailableQuota(
        checkedAt,
        'probeFailed',
        classifyClaudeControlError(usage.errorText ?? ''),
      )
    }
    const afterLocal = claudeLocalIdentity(deps.ops)
    if (beforeLocal !== afterLocal) return makeUnavailableQuota(checkedAt, 'account-changed')
    return claudeQuotaFromUsage({
      checkedAt,
      usage: usage.response,
      account: initAccount,
      credentialFingerprint: claudeInitFingerprint(beforeLocal, initAccount),
    })
  } catch (err) {
    return makeUnavailableQuota(checkedAt, 'probeFailed', codeOfLineError(err))
  } finally {
    channel?.close()
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
  }
}

/* ------------------------------------------------------------ OpenCode Go */

function isTimeoutLike(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = 'name' in err ? String((err as { name?: unknown }).name) : ''
  const message = 'message' in err ? String((err as { message?: unknown }).message) : ''
  return name === 'TimeoutError' || name === 'AbortError' || /timed?\s*out|timeout/i.test(message)
}

function safeCredentialKey(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const key = raw.trim()
  if (key === '' || key.length > 1024 || /[\u0000-\u001f\u007f]/.test(key)) return undefined
  return key
}

function parseStoredCredentialValue(raw: unknown): string | undefined {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (!isObject(parsed) || parsed.type !== 'key') return undefined
  const server = isObject(parsed.metadata) ? parsed.metadata.server : undefined
  if (typeof server === 'string') {
    try {
      const url = new URL(server)
      if (`${url.origin}${url.pathname.replace(/\/+$/, '')}` !== 'https://opencode.ai/console') {
        return undefined
      }
    } catch {
      return undefined
    }
  }
  return safeCredentialKey(parsed.key)
}

async function readStoredOpenCodeKeys(ops: AgentHostOps, env: Record<string, string | undefined>): Promise<string[]> {
  if (env.OPENCODE_AUTH_CONTENT?.trim()) return []
  const dbName = (env.OPENCODE_DB ?? 'opencode.db').trim() || 'opencode.db'
  if (dbName === ':memory:') return []
  const dir = openCodeDataDir(ops)
  const databasePath = isAbsolute(dbName) ? dbName : join(dir, dbName)
  if (!existsSync(databasePath)) return []
  const keys: string[] = []
  try {
    // Dynamic import keeps older runtimes (without node:sqlite) on the auth.json/env fallback.
    const mod = (await import('node:sqlite')) as unknown as {
      DatabaseSync?: new (
        path: string,
        options?: { readOnly?: boolean },
      ) => {
        exec(sql: string): void
        prepare(sql: string): { get(id: string): Record<string, unknown> | undefined }
        close(): void
      }
    }
    const DatabaseSync = mod.DatabaseSync
    if (typeof DatabaseSync !== 'function') return []
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 100')
      const query = db.prepare(
        `SELECT value FROM credential
         WHERE integration_id = ? AND active IS NOT 0
         ORDER BY active DESC, time_created DESC, id DESC LIMIT 1`,
      )
      for (const integration of ['opencode', 'opencode-go']) {
        const row = query.get(integration)
        const key = parseStoredCredentialValue(row?.value)
        if (key && !keys.includes(key)) keys.push(key)
      }
    } finally {
      db.close()
    }
  } catch {
    /* credential DB unreadable: fall back to auth.json/env */
  }
  return keys
}

function readAuthJsonOpenCodeKeys(raw: string | undefined): { go?: string; zen?: string } {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed)) return {}
    const go = isObject(parsed['opencode-go']) ? safeCredentialKey(parsed['opencode-go'].key) : undefined
    const zen = isObject(parsed.opencode) ? safeCredentialKey(parsed.opencode.key) : undefined
    return { ...(go ? { go } : {}), ...(zen ? { zen } : {}) }
  } catch {
    return {}
  }
}

async function openCodeCandidateKeys(deps: QuotaReaderDeps): Promise<string[]> {
  const env = deps.ops.env
  const keys: string[] = []
  const add = (key: string | undefined): void => {
    if (key && !keys.includes(key)) keys.push(key)
  }
  for (const key of await readStoredOpenCodeKeys(deps.ops, env)) add(key)
  const authContent =
    env.OPENCODE_AUTH_CONTENT?.trim() ||
    safeReadText(deps.ops, deps.ops.join(openCodeDataDir(deps.ops), 'auth.json'))
  const authKeys = readAuthJsonOpenCodeKeys(authContent)
  add(authKeys.go)
  add(safeCredentialKey(env.OPENCODE_API_KEY))
  add(authKeys.zen)
  return keys
}

async function readOpenCodeQuota(deps: QuotaReaderDeps): Promise<QuotaSnapshot> {
  const checkedAt = nowIso(deps)
  const keys = await openCodeCandidateKeys(deps)
  if (keys.length === 0) return makeUnavailableQuota(checkedAt, 'unsupported', 'opencode-no-go')
  if (!deps.http) return makeUnavailableQuota(checkedAt, 'probeFailed', 'network')
  let sawForbidden = false
  let lastCode: QuotaUnavailableCode = 'unexpected'
  for (const key of keys) {
    const fingerprint = sha256Hex(`opencode-go\0${key}`)
    let response: Response
    try {
      response = await deps.http(OPENCODE_USAGE_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(OPENCODE_TIMEOUT_MS),
      })
    } catch (err) {
      lastCode = isTimeoutLike(err) ? 'timeout' : 'network'
      continue
    }
    if (response.status === 401 || response.status === 403) {
      if (response.status === 403) sawForbidden = true
      lastCode = response.status === 401 ? 'auth' : 'unexpected'
      continue
    }
    if (response.status < 200 || response.status >= 300) {
      lastCode = 'bad-response'
      continue
    }
    let text: string
    try {
      text = await response.text()
    } catch (err) {
      lastCode = isTimeoutLike(err) ? 'timeout' : 'bad-response'
      continue
    }
    if (text.length > 256 * 1024) return makeUnavailableQuota(checkedAt, 'probeFailed', 'bad-response')
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      return makeUnavailableQuota(checkedAt, 'probeFailed', 'bad-response')
    }
    const snapshot = openCodeQuotaFromUsage({ checkedAt, body, credentialFingerprint: fingerprint })
    // A 200 with unusable data will not improve on another key; report the real failure.
    if (snapshot.windows.length === 0) return snapshot
    return { ...snapshot, account: { label: 'OpenCode Go' } }
  }
  if (sawForbidden) return makeUnavailableQuota(checkedAt, 'unsupported', 'opencode-no-go')
  return makeUnavailableQuota(checkedAt, 'probeFailed', lastCode)
}

/* ------------------------------------------------------------ 路由 */

export async function readQuota(deps: QuotaReaderDeps, req: QuotaReadRequest): Promise<QuotaSnapshot> {
  const checkedAt = nowIso(deps)
  const agent = typeof req.agent === 'string' ? req.agent.trim() : ''
  if (agent === '') return makeUnavailableQuota(checkedAt, 'unsupported', 'http-provider')
  const command = safeCommand(req.command)
  try {
    switch (agent) {
      case 'codex':
        return await readCodexQuota(deps, command)
      case 'claude':
        return await readClaudeQuota(deps, command)
      case 'opencode':
        return await readOpenCodeQuota(deps)
      default:
        return makeUnavailableQuota(checkedAt, 'unsupported', 'agent-unsupported')
    }
  } catch {
    return makeUnavailableQuota(checkedAt, 'probeFailed', 'unexpected')
  }
}
