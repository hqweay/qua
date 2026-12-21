/**
 * Qua 本机 /mcp 的终端入口：list / call / serve --stdio。只走本机回环上的既有
 * `/mcp`（鉴权、作用域、提案与审批都留在服务端），token 不进 argv，也不打印到输出。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { API_PORT } from './api-server.ts'
import { MCP_DEFAULT_PROTOCOL_VERSION, MCP_PROTOCOL_VERSIONS } from './mcp.ts'

const APP_ID = 'net.leay.qua'
const TOKEN_FILE = 'qua-api.json'
const DEFAULT_ENDPOINT = `http://127.0.0.1:${API_PORT}/mcp`
const CLIENT_INFO_NAME = 'qua-cli'

export const MCP_CLI_USAGE = `Usage:
  qua mcp list [--json] [--user-data-dir=<dir>]
  qua mcp call <tool> <arguments-json|-> [--user-data-dir=<dir>]
  qua mcp serve --stdio [--user-data-dir=<dir>]

Environment:
  QUA_API_TOKEN   Bearer token; defaults to <userData>/qua-api.json
  QUA_MCP_URL     Loopback endpoint; defaults to ${DEFAULT_ENDPOINT}

The token is never read from argv and never printed. Only loopback endpoints are accepted.
`

export class McpCliError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.name = 'McpCliError'
    this.exitCode = exitCode
  }
}

interface JsonRpcEnvelope {
  id?: unknown
  method?: unknown
  params?: unknown
  result?: unknown
  error?: unknown
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isEnvelope = (v: unknown): v is JsonRpcEnvelope => isRecord(v)

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof Error && cause.message !== '' && !error.message.includes(cause.message)) {
      return `${error.message}: ${cause.message}`
    }
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code !== '' && !error.message.includes(code)) {
      return `${error.message} (${code})`
    }
    return error.message
  }
  return String(error)
}

export function resolveUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  override?: string,
): string {
  if (override !== undefined && override !== '') return override
  if (platform === 'win32') {
    const appData = env.APPDATA !== undefined && env.APPDATA !== '' ? env.APPDATA : join(home, 'AppData', 'Roaming')
    return join(appData, APP_ID)
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP_ID)
  const xdg = env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME !== '' ? env.XDG_CONFIG_HOME : join(home, '.config')
  return join(xdg, APP_ID)
}

export function resolveEndpoint(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.QUA_MCP_URL !== undefined && env.QUA_MCP_URL !== '' ? env.QUA_MCP_URL : DEFAULT_ENDPOINT
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new McpCliError('invalid QUA_MCP_URL', 2)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new McpCliError('QUA_MCP_URL must use http or https', 2)
  }
  if (url.username !== '' || url.password !== '') {
    throw new McpCliError('QUA_MCP_URL must not contain credentials; use QUA_API_TOKEN', 2)
  }
  const host = url.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    throw new McpCliError(`Qua MCP CLI only connects to loopback; got host ${url.hostname}`, 2)
  }
  if (url.pathname !== '/mcp') {
    throw new McpCliError('Qua MCP endpoint path must be /mcp', 2)
  }
  if (url.search !== '' || url.hash !== '') {
    throw new McpCliError('Qua MCP endpoint must not include a query or fragment', 2)
  }
  return url.toString()
}

export function resolveToken(options: {
  env: NodeJS.ProcessEnv
  userDataDir: string
  readFile?: (path: string) => string
}): string {
  const envToken = options.env.QUA_API_TOKEN
  if (envToken !== undefined) {
    const trimmed = envToken.trim()
    if (trimmed === '') throw new McpCliError('QUA_API_TOKEN is empty', 2)
    return trimmed
  }
  const file = join(options.userDataDir, TOKEN_FILE)
  const read = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  let text: string
  try {
    text = read(file)
  } catch (e) {
    const code = isRecord(e) ? e.code : undefined
    if (code === 'ENOENT') {
      throw new McpCliError(`Qua API token not found at ${file}. Start Qua or set QUA_API_TOKEN.`, 2)
    }
    throw new McpCliError(`cannot read Qua API token at ${file}: ${errorMessageOf(e)}`, 2)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new McpCliError(`invalid Qua API token file: ${file}`, 2)
  }
  const token = isRecord(parsed) && typeof parsed.token === 'string' ? parsed.token : ''
  if (token.length < 32) throw new McpCliError(`invalid Qua API token file: ${file}`, 2)
  return token
}

function rpcErrorText(error: unknown): string {
  if (isRecord(error)) {
    const code = typeof error.code === 'number' || typeof error.code === 'string' ? error.code : 'error'
    const message = typeof error.message === 'string' ? error.message : JSON.stringify(error)
    return `${code}: ${message}`
  }
  return JSON.stringify(error)
}

function protocolVersionOf(result: unknown): string | null {
  if (!isRecord(result)) return null
  const version = result.protocolVersion
  return typeof version === 'string' && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version) ? version : null
}

function protocolVersionClaimOf(envelope: JsonRpcEnvelope): string | null {
  const params = envelope.params
  const meta = isRecord(params) ? params._meta : undefined
  const version = isRecord(meta) ? meta['io.modelcontextprotocol/protocolVersion'] : undefined
  return typeof version === 'string' && version !== '' ? version : null
}

function responseFor(payloads: readonly unknown[] | null, id: unknown): JsonRpcEnvelope | null {
  if (payloads === null) return null
  for (const entry of payloads) {
    if (isEnvelope(entry) && entry.id === id) return entry
  }
  return null
}

interface RawPostResult {
  payloads: unknown[] | null
}

async function postJsonRpc(options: {
  endpoint: string
  token: string
  body: string
  protocolVersion: string | null
  fetchImpl: typeof fetch
}): Promise<RawPostResult> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
    authorization: `Bearer ${options.token}`,
  }
  if (options.protocolVersion !== null) headers['mcp-protocol-version'] = options.protocolVersion
  let response: Response
  try {
    response = await options.fetchImpl(options.endpoint, {
      method: 'POST',
      headers,
      body: options.body,
      redirect: 'error',
    })
  } catch (e) {
    throw new McpCliError(`cannot reach Qua MCP endpoint at ${options.endpoint}: ${errorMessageOf(e)}`, 1)
  }
  const text = await response.text()
  if (response.status === 202) return { payloads: null }
  if (!response.ok) {
    let code = ''
    let detail = ''
    try {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed) && isRecord(parsed.error)) {
        if (typeof parsed.error.code === 'string') code = parsed.error.code
        if (typeof parsed.error.message === 'string') detail = parsed.error.message
      }
    } catch {
      // HTTP error bodies are not always JSON.
    }
    if (response.status === 401) {
      throw new McpCliError(
        `unauthorized (HTTP 401)${detail === '' ? '' : `: ${detail}`}. Check Qua Settings -> Machine API or QUA_API_TOKEN.`,
        1,
      )
    }
    if (response.status === 403) {
      const label = code === 'forbidden-host' ? 'forbidden-host' : 'forbidden'
      throw new McpCliError(`HTTP 403 ${label}${detail === '' ? '' : `: ${detail}`}`, 1)
    }
    const suffix = detail !== '' ? `: ${detail}` : code !== '' ? `: ${code}` : ''
    throw new McpCliError(`Qua MCP endpoint responded with HTTP ${response.status}${suffix}`, 1)
  }
  if (text.trim() === '') return { payloads: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new McpCliError('Qua MCP endpoint returned invalid JSON', 1)
  }
  return { payloads: Array.isArray(parsed) ? parsed : [parsed] }
}

export class McpHttpClient {
  private readonly endpoint: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly clientName: string
  private nextId = 0
  private protocolVersion: string | null = null

  constructor(options: {
    endpoint: string
    token: string
    fetchImpl?: typeof fetch
    clientName?: string
  }) {
    this.endpoint = options.endpoint
    this.token = options.token
    this.fetchImpl = options.fetchImpl ?? fetch
    this.clientName = options.clientName ?? CLIENT_INFO_NAME
  }

  private async post(message: unknown): Promise<unknown[] | null> {
    const { payloads } = await postJsonRpc({
      endpoint: this.endpoint,
      token: this.token,
      body: JSON.stringify(message),
      protocolVersion: this.protocolVersion,
      fetchImpl: this.fetchImpl,
    })
    for (const entry of payloads ?? []) {
      const version = protocolVersionOf(isEnvelope(entry) ? entry.result : undefined)
      if (version !== null) this.protocolVersion = version
    }
    return payloads
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const id = `qua-cli-${this.nextId++}`
    const payloads = await this.post({ jsonrpc: '2.0', id, method, params })
    const envelope = responseFor(payloads, id)
    if (envelope === null) throw new McpCliError(`Qua MCP endpoint returned no response for ${method}`, 1)
    if (envelope.error !== undefined) {
      throw new McpCliError(`Qua MCP ${method} failed: ${rpcErrorText(envelope.error)}`, 1)
    }
    return envelope.result
  }

  private async notify(method: string, params?: unknown): Promise<void> {
    const payloads = await this.post({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    })
    for (const entry of payloads ?? []) {
      if (isEnvelope(entry) && entry.error !== undefined) {
        throw new McpCliError(`Qua MCP ${method} failed: ${rpcErrorText(entry.error)}`, 1)
      }
    }
  }

  async initialize(): Promise<unknown> {
    const result = await this.request('initialize', {
      protocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: this.clientName, version: '1.0.0' },
    })
    if (!isRecord(result) || typeof result.protocolVersion !== 'string') {
      throw new McpCliError('Qua MCP initialize response is missing protocolVersion', 1)
    }
    this.protocolVersion = result.protocolVersion
    await this.notify('notifications/initialized')
    return result
  }

  async listTools(): Promise<unknown> {
    return this.request('tools/list', {})
  }

  async callTool(tool: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request('tools/call', { name: tool, arguments: args })
  }
}

async function readStream(stream: Readable): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  return Buffer.concat(chunks).toString('utf8')
}

function withoutDuplicateText(result: unknown): unknown {
  if (
    !isRecord(result) ||
    !('structuredContent' in result) ||
    result.structuredContent === undefined ||
    !Array.isArray(result.content)
  ) {
    return result
  }
  const encoded = JSON.stringify(result.structuredContent)
  return {
    ...result,
    content: result.content.filter(
      (part) => !(isRecord(part) && part.type === 'text' && part.text === encoded),
    ),
  }
}

function toolErrorOf(result: unknown): string | null {
  if (!isRecord(result) || result.isError !== true) return null
  const structured = isRecord(result.structuredContent) ? result.structuredContent : null
  const structuredError = structured !== null && isRecord(structured.error) ? structured.error : null
  if (structuredError !== null) return rpcErrorText(structuredError)
  if (Array.isArray(result.content)) {
    for (const part of result.content) {
      if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') continue
      try {
        const parsed = JSON.parse(part.text) as unknown
        if (isRecord(parsed) && isRecord(parsed.error)) return rpcErrorText(parsed.error)
      } catch {
        // Fall through to the generic message.
      }
    }
  }
  return 'tool reported isError'
}

interface ParsedGlobalOptions {
  rest: string[]
  userDataDir?: string
}

function parseGlobalOptions(argv: readonly string[]): ParsedGlobalOptions {
  let userDataDir: string | undefined
  const rest: string[] = []
  for (const arg of argv) {
    if (arg.startsWith('--user-data-dir=')) {
      const value = arg.slice('--user-data-dir='.length)
      if (value === '') throw new McpCliError('--user-data-dir must not be empty', 2)
      userDataDir = value
      continue
    }
    rest.push(arg)
  }
  return { rest, ...(userDataDir !== undefined ? { userDataDir } : {}) }
}

function printTools(result: unknown, asJson: boolean, stdout: (text: string) => void): void {
  if (!isRecord(result) || !Array.isArray(result.tools)) {
    throw new McpCliError('Qua MCP tools/list response is missing tools', 1)
  }
  if (asJson) {
    stdout(`${JSON.stringify(result, null, 2)}\n`)
    return
  }
  for (const tool of result.tools) {
    if (!isRecord(tool) || typeof tool.name !== 'string') continue
    const description = typeof tool.description === 'string' ? tool.description.replace(/\s+/g, ' ').trim() : ''
    stdout(description === '' ? `${tool.name}\n` : `${tool.name}\t${description}\n`)
  }
}

interface CliRuntimeOptions {
  stdout?: (text: string) => void
  stderr?: (text: string) => void
  stdin?: Readable
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  fetchImpl?: typeof fetch
}

function parseSubcommandArgs(
  args: readonly string[],
  allowedFlags: readonly string[],
): { flags: Set<string>; positional: string[]; help: boolean } {
  const flags = new Set<string>()
  const positional: string[] = []
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') return { flags, positional, help: true }
    if (allowedFlags.includes(arg)) {
      flags.add(arg)
      continue
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new McpCliError(`unknown option: ${arg}\n\n${MCP_CLI_USAGE}`, 2)
    }
    positional.push(arg)
  }
  return { flags, positional, help: false }
}

interface ResolvedConnection {
  endpoint: string
  token: string
}

function connectionFor(
  options: CliRuntimeOptions,
  userDataDir?: string,
): ResolvedConnection {
  const env = options.env ?? process.env
  const endpoint = resolveEndpoint(env)
  const dir = resolveUserDataDir(
    env,
    options.platform ?? process.platform,
    options.homeDir ?? homedir(),
    userDataDir,
  )
  const token = resolveToken({ env, userDataDir: dir })
  return { endpoint, token }
}

async function runList(
  args: readonly string[],
  options: CliRuntimeOptions,
  userDataDir?: string,
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
  const parsed = parseSubcommandArgs(args, ['--json'])
  if (parsed.help) {
    stdout(MCP_CLI_USAGE)
    return 0
  }
  if (parsed.positional.length > 0) {
    throw new McpCliError(`list takes no positional arguments: ${parsed.positional[0]}\n\n${MCP_CLI_USAGE}`, 2)
  }
  const { endpoint, token } = connectionFor(options, userDataDir)
  const client = new McpHttpClient({
    endpoint,
    token,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  })
  await client.initialize()
  const result = await client.listTools()
  printTools(result, parsed.flags.has('--json'), stdout)
  return 0
}

async function runCall(
  args: readonly string[],
  options: CliRuntimeOptions,
  userDataDir?: string,
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = options.stderr ?? ((text: string) => process.stderr.write(text))
  const parsed = parseSubcommandArgs(args, [])
  if (parsed.help) {
    stdout(MCP_CLI_USAGE)
    return 0
  }
  const [tool, argumentsArg, ...extra] = parsed.positional
  if (tool === undefined || argumentsArg === undefined || extra.length > 0) {
    throw new McpCliError(
      'call requires <tool> and <arguments-json|->\n\nUse - to read the JSON object from stdin.',
      2,
    )
  }
  const { endpoint, token } = connectionFor(options, userDataDir)
  const raw = argumentsArg === '-' ? await readStream(options.stdin ?? process.stdin) : argumentsArg
  let argsObject: unknown
  try {
    argsObject = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
  } catch {
    throw new McpCliError('arguments must be valid JSON', 2)
  }
  if (!isRecord(argsObject)) throw new McpCliError('arguments must be a JSON object', 2)
  const client = new McpHttpClient({
    endpoint,
    token,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  })
  await client.initialize()
  const result = await client.callTool(tool, argsObject)
  stdout(`${JSON.stringify(withoutDuplicateText(result))}\n`)
  const toolError = toolErrorOf(result)
  if (toolError !== null) {
    stderr(`qua mcp call ${tool}: ${toolError}\n`)
    return 1
  }
  return 0
}

export interface StdioBridgeOptions {
  endpoint: string
  token: string
  input: Readable
  write: (line: string) => void
  writeError?: (line: string) => void
  fetchImpl?: typeof fetch
}

export async function runMcpStdioBridge(options: StdioBridgeOptions): Promise<number> {
  const fetchImpl = options.fetchImpl ?? fetch
  let protocolVersion: string | null = null
  let barrier: Promise<void> = Promise.resolve()
  let pendingBarrier: Promise<void> | null = null
  let transportFailed = false
  const running = new Set<Promise<void>>()

  const writeMessage = (message: unknown): void => {
    options.write(`${JSON.stringify(message)}\n`)
  }
  const writeError = (message: string): void => {
    options.writeError?.(`qua mcp serve: ${message}\n`)
  }
  const track = (task: Promise<void>): void => {
    running.add(task)
    void task.then(
      () => running.delete(task),
      () => running.delete(task),
    )
  }

  const forward = async (line: string, envelope: JsonRpcEnvelope, id: unknown, hasId: boolean): Promise<void> => {
    const version = protocolVersionClaimOf(envelope) ?? protocolVersion
    const method = typeof envelope.method === 'string' ? envelope.method : 'request'
    try {
      const { payloads } = await postJsonRpc({
        endpoint: options.endpoint,
        token: options.token,
        body: line,
        protocolVersion: version,
        fetchImpl,
      })
      for (const entry of payloads ?? []) {
        if (isEnvelope(entry)) {
          const negotiated = protocolVersionOf(entry.result)
          if (negotiated !== null) protocolVersion = negotiated
        }
        writeMessage(entry)
      }
    } catch (e) {
      transportFailed = true
      const message = e instanceof McpCliError ? e.message : errorMessageOf(e)
      writeError(`${method} failed: ${message}`)
      if (hasId) {
        writeMessage({ jsonrpc: '2.0', id, error: { code: -32603, message } })
      }
    }
  }

  const enqueue = (rawLine: string): void => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line.trim() === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      writeError('invalid JSON input (-32700)')
      return
    }
    if (!isRecord(parsed)) {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    const envelope = parsed as JsonRpcEnvelope
    const hasId = 'id' in envelope && envelope.id !== undefined
    const isResponse = hasId && typeof envelope.method !== 'string' && ('result' in envelope || 'error' in envelope)
    if (isResponse) return
    const task = (): Promise<void> => forward(line, envelope, envelope.id, hasId)
    const isHandshake = envelope.method === 'initialize' || envelope.method === 'notifications/initialized'
    if (isHandshake) {
      const next = barrier.then(task, task)
      const settled = next.then(
        () => undefined,
        () => undefined,
      )
      barrier = settled
      pendingBarrier = settled
      track(settled)
      void settled.then(() => {
        if (pendingBarrier === settled) pendingBarrier = null
      })
      return
    }
    const next = pendingBarrier === null ? task() : pendingBarrier.then(task, task)
    track(next)
  }

  const decoder = new StringDecoder('utf8')
  let buffer = ''
  let readFailed = false
  try {
    for await (const chunk of options.input) {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer)
      buffer += text
      for (;;) {
        const index = buffer.indexOf('\n')
        if (index === -1) break
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        enqueue(line)
      }
    }
    buffer += decoder.end()
    if (buffer.length > 0) enqueue(buffer)
  } catch (e) {
    readFailed = true
    writeError(`stdin failed: ${errorMessageOf(e)}`)
  }
  await Promise.allSettled([...running])
  return readFailed || transportFailed ? 1 : 0
}

async function runServe(
  args: readonly string[],
  options: CliRuntimeOptions,
  userDataDir?: string,
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = options.stderr ?? ((text: string) => process.stderr.write(text))
  const parsed = parseSubcommandArgs(args, ['--stdio'])
  if (parsed.help) {
    stdout(MCP_CLI_USAGE)
    return 0
  }
  if (!parsed.flags.has('--stdio')) {
    throw new McpCliError('serve supports only --stdio', 2)
  }
  if (parsed.positional.length > 0) {
    throw new McpCliError(`serve takes no positional arguments: ${parsed.positional[0]}\n\n${MCP_CLI_USAGE}`, 2)
  }
  const { endpoint, token } = connectionFor(options, userDataDir)
  return runMcpStdioBridge({
    endpoint,
    token,
    input: options.stdin ?? process.stdin,
    write: stdout,
    writeError: stderr,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  })
}

export async function runQuaCli(
  argv: readonly string[],
  options: CliRuntimeOptions = {},
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = options.stderr ?? ((text: string) => process.stderr.write(text))
  try {
    const { rest, userDataDir } = parseGlobalOptions(argv)
    if (rest.length === 0) {
      stderr(`qua mcp: missing command\n\n${MCP_CLI_USAGE}`)
      return 2
    }
    if (rest[0] === '--help' || rest[0] === '-h') {
      stdout(MCP_CLI_USAGE)
      return 0
    }
    if (rest[0] !== 'mcp') {
      throw new McpCliError(`unknown command: ${rest[0]}\n\n${MCP_CLI_USAGE}`, 2)
    }
    const command = rest[1]
    if (command === undefined) {
      stderr(`qua mcp: missing command\n\n${MCP_CLI_USAGE}`)
      return 2
    }
    if (command === '--help' || command === '-h') {
      stdout(MCP_CLI_USAGE)
      return 0
    }
    const commandArgs = rest.slice(2)
    if (command === 'list') return await runList(commandArgs, options, userDataDir)
    if (command === 'call') return await runCall(commandArgs, options, userDataDir)
    if (command === 'serve') return await runServe(commandArgs, options, userDataDir)
    throw new McpCliError(`unknown mcp command: ${command}\n\n${MCP_CLI_USAGE}`, 2)
  } catch (e) {
    if (e instanceof McpCliError) {
      stderr(`qua mcp: ${e.message}\n`)
      return e.exitCode
    }
    stderr(`qua mcp: unexpected error: ${errorMessageOf(e)}\n`)
    return 1
  }
}
