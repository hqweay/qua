/**
 * Qua 本机 /mcp 的终端入口：list / call / serve --stdio。
 *
 * App 在跑（或有显式 `QUA_API_TOKEN` / `QUA_MCP_URL`）走既有本机 HTTP `/mcp`（鉴权、作用域、
 * 提案与审批都留在服务端）；否则走无窗模式：同一份 `MachineGateway` + 共享库宿主 socket
 * （见 `electron/headless-machine.ts`），不启动桌面 App也能用核心工具。token 不进 argv，不打印。
 */
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { API_PORT } from './api-server.ts'
import { LIBRARY_QUERY_PARAM, parseMachineLibraryQuery } from '../src/core/api/addressing.ts'
import { resolveUserDataDir } from './data-paths.ts'
import { HeadlessError, openHeadlessMachine, type HeadlessMachine } from './headless-machine.ts'
import { checkPluginDir, PLUGIN_ISSUE_TEXT } from './plugin-check.ts'
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  processMcpPayload,
  type McpDeps,
} from './mcp.ts'

export { resolveUserDataDir }

const TOKEN_FILE = 'qua-api.json'
const DEFAULT_ENDPOINT = `http://127.0.0.1:${API_PORT}/mcp`
const CLIENT_INFO_NAME = 'qua-cli'

export const MCP_CLI_USAGE = `Usage:
  qua mcp list [--json] [--library <id>] [--user-data-dir=<dir>] [--qua-data-dir=<dir>]
  qua mcp call <tool> <arguments-json|-> [--library <id>] [--user-data-dir=<dir>] [--qua-data-dir=<dir>]
  qua mcp serve --stdio [--library <id>] [--user-data-dir=<dir>] [--qua-data-dir=<dir>]
  qua plugin check <plugin-dir> [--json]

Environment:
  QUA_API_TOKEN   Bearer token; defaults to <userData>/qua-api.json (explicit => HTTP mode only)
  QUA_MCP_URL     Loopback endpoint; defaults to ${DEFAULT_ENDPOINT} (explicit => HTTP mode only)

Mode:
  Explicit token/endpoint, or a token file with the local HTTP endpoint listening => local /mcp HTTP.
  Otherwise headless: start/share a library host over a local socket (no desktop App required).
  Headless exposes library tools only (no web/ask/delegation host tools).

Library:
  --library <id>  Target library (same field as ?library=<id>); omitted => app.json lastOpenedId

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


export function resolveEndpoint(env: NodeJS.ProcessEnv = process.env, libraryOverride?: string): string {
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
  if (url.hash !== '') {
    throw new McpCliError('Qua MCP endpoint must not include a fragment', 2)
  }
  const parsed = parseMachineLibraryQuery(url.searchParams)
  if (!parsed.ok) {
    throw new McpCliError(`QUA_MCP_URL: ${parsed.message}`, 2)
  }
  if (libraryOverride !== undefined) {
    if (parsed.library !== undefined && parsed.library !== libraryOverride) {
      throw new McpCliError('--library conflicts with QUA_MCP_URL library query', 2)
    }
    url.searchParams.set(LIBRARY_QUERY_PARAM, libraryOverride)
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
    const suffix = code !== '' && detail !== ''
      ? `: ${code}: ${detail}`
      : code !== ''
        ? `: ${code}`
        : detail !== ''
          ? `: ${detail}`
          : ''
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
  dataDir?: string
  library?: string
}

function parseGlobalOptions(argv: readonly string[]): ParsedGlobalOptions {
  let userDataDir: string | undefined
  let dataDir: string | undefined
  let library: string | undefined
  const rest: string[] = []
  const setLibrary = (value: string): void => {
    if (value === '') throw new McpCliError('--library must not be empty', 2)
    if (library !== undefined) throw new McpCliError('--library must appear once', 2)
    library = value
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg.startsWith('--user-data-dir=')) {
      const value = arg.slice('--user-data-dir='.length)
      if (value === '') throw new McpCliError('--user-data-dir must not be empty', 2)
      userDataDir = value
      continue
    }
    if (arg.startsWith('--qua-data-dir=')) {
      const value = arg.slice('--qua-data-dir='.length)
      if (value === '') throw new McpCliError('--qua-data-dir must not be empty', 2)
      dataDir = value
      continue
    }
    if (arg === '--library') {
      const value = argv[i + 1]
      if (value === undefined || value === '' || value.startsWith('-')) {
        throw new McpCliError('--library requires <id>', 2)
      }
      setLibrary(value)
      i += 1
      continue
    }
    if (arg.startsWith('--library=')) {
      setLibrary(arg.slice('--library='.length))
      continue
    }
    rest.push(arg)
  }
  return {
    rest,
    ...(userDataDir !== undefined ? { userDataDir } : {}),
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(library !== undefined ? { library } : {}),
  }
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

interface ResolvedRuntime {
  mode: 'http' | 'local'
  endpoint: string
  token: string
  userDataDir?: string
  dataDir?: string
}

function endpointReachable(endpoint: string): Promise<boolean> {
  const url = new URL(endpoint)
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
  const port = url.port !== '' ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const socket = connect({ host, port })
  let settled = false
  const finish = (reachable: boolean): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    socket.destroy()
    resolve(reachable)
  }
  const timer = setTimeout(() => finish(false), 300)
  socket.once('connect', () => finish(true))
  socket.once('error', () => finish(false))
  return promise
}

async function resolveRuntime(
  options: CliRuntimeOptions,
  userDataDir: string | undefined,
  dataDir: string | undefined,
  library: string | undefined,
): Promise<ResolvedRuntime> {
  const env = options.env ?? process.env
  const endpoint = resolveEndpoint(env, library)
  const dir = resolveUserDataDir(
    env,
    options.platform ?? process.platform,
    options.homeDir ?? homedir(),
    userDataDir,
  )
  const common = {
    endpoint,
    ...(userDataDir !== undefined ? { userDataDir } : {}),
    ...(dataDir !== undefined ? { dataDir } : {}),
  }
  const explicitHttp =
    env.QUA_API_TOKEN !== undefined || (env.QUA_MCP_URL !== undefined && env.QUA_MCP_URL !== '')
  if (explicitHttp) {
    return { mode: 'http', token: resolveToken({ env, userDataDir: dir }), ...common }
  }
  if (existsSync(join(dir, TOKEN_FILE)) && (await endpointReachable(endpoint))) {
    return { mode: 'http', token: resolveToken({ env, userDataDir: dir }), ...common }
  }
  return { mode: 'local', token: '', ...common }
}

async function openLocalMachine(
  runtime: ResolvedRuntime,
  options: CliRuntimeOptions,
  library: string | undefined,
): Promise<HeadlessMachine> {
  try {
    return await openHeadlessMachine({
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.platform !== undefined ? { platform: options.platform } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(runtime.userDataDir !== undefined ? { userDataDir: runtime.userDataDir } : {}),
      ...(runtime.dataDir !== undefined ? { dataDir: runtime.dataDir } : {}),
      ...(library !== undefined ? { library } : {}),
    })
  } catch (e) {
    if (e instanceof HeadlessError) throw new McpCliError(e.message, 1)
    throw e
  }
}

interface McpToolClient {
  initialize(): Promise<unknown>
  listTools(): Promise<unknown>
  callTool(tool: string, args: Record<string, unknown>): Promise<unknown>
}

class LocalMcpClient implements McpToolClient {
  private nextId = 1
  private readonly deps: McpDeps

  constructor(deps: McpDeps) {
    this.deps = deps
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const id = `qua-cli-local-${this.nextId++}`
    const response = await processMcpPayload({ jsonrpc: '2.0', id, method, params }, this.deps)
    const body = response.body
    const envelope = Array.isArray(body)
      ? body.find((entry) => isEnvelope(entry) && entry.id === id)
      : isEnvelope(body) && body.id === id
        ? body
        : null
    if (envelope === null || envelope === undefined) {
      throw new McpCliError(`Qua local MCP ${method} returned no response`, 1)
    }
    if (envelope.error !== undefined) {
      throw new McpCliError(`Qua MCP ${method} failed: ${rpcErrorText(envelope.error)}`, 1)
    }
    return envelope.result
  }

  async initialize(): Promise<unknown> {
    const result = await this.request('initialize', {
      protocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: CLIENT_INFO_NAME, version: '1.0.0' },
    })
    if (!isRecord(result) || typeof result.protocolVersion !== 'string') {
      throw new McpCliError('Qua MCP initialize response is missing protocolVersion', 1)
    }
    await processMcpPayload({ jsonrpc: '2.0', method: 'notifications/initialized' }, this.deps)
    return result
  }

  listTools(): Promise<unknown> {
    return this.request('tools/list', {})
  }

  callTool(tool: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request('tools/call', { name: tool, arguments: args })
  }
}

async function createToolClient(
  runtime: ResolvedRuntime,
  options: CliRuntimeOptions,
  library: string | undefined,
): Promise<{ client: McpToolClient; close: () => Promise<void> }> {
  if (runtime.mode === 'http') {
    const client = new McpHttpClient({
      endpoint: runtime.endpoint,
      token: runtime.token,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
    return { client, close: async () => undefined }
  }
  const machine = await openLocalMachine(runtime, options, library)
  return { client: new LocalMcpClient(machine.deps), close: () => machine.close() }
}

async function runList(
  args: readonly string[],
  options: CliRuntimeOptions,
  userDataDir?: string,
  dataDir?: string,
  library?: string,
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
  const runtime = await resolveRuntime(options, userDataDir, dataDir, library)
  const { client, close } = await createToolClient(runtime, options, library)
  try {
    await client.initialize()
    const result = await client.listTools()
    printTools(result, parsed.flags.has('--json'), stdout)
    return 0
  } finally {
    await close()
  }
}

async function runCall(
  args: readonly string[],
  options: CliRuntimeOptions,
  userDataDir?: string,
  dataDir?: string,
  library?: string,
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
  const raw = argumentsArg === '-' ? await readStream(options.stdin ?? process.stdin) : argumentsArg
  let argsObject: unknown
  try {
    argsObject = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
  } catch {
    throw new McpCliError('arguments must be valid JSON', 2)
  }
  if (!isRecord(argsObject)) throw new McpCliError('arguments must be a JSON object', 2)
  const runtime = await resolveRuntime(options, userDataDir, dataDir, library)
  const { client, close } = await createToolClient(runtime, options, library)
  try {
    await client.initialize()
    const result = await client.callTool(tool, argsObject)
    stdout(`${JSON.stringify(withoutDuplicateText(result))}\n`)
    const toolError = toolErrorOf(result)
    if (toolError !== null) {
      stderr(`qua mcp call ${tool}: ${toolError}\n`)
      return 1
    }
    return 0
  } finally {
    await close()
  }
}

export interface StdioBridgeOptions {
  endpoint?: string
  token?: string
  /** 无 HTTP 时的进程内 JSON-RPC 入口（无窗模式复用同一 processMcpPayload）；返回本次载荷列表 */
  send?: (line: string, protocolVersion: string | null) => Promise<unknown[] | null>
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
  const send = options.send ?? (async (line: string, version: string | null): Promise<unknown[] | null> => {
    if (options.endpoint === undefined || options.token === undefined) {
      throw new McpCliError('MCP bridge has neither HTTP endpoint nor local sender', 1)
    }
    const { payloads } = await postJsonRpc({
      endpoint: options.endpoint,
      token: options.token,
      body: line,
      protocolVersion: version,
      fetchImpl,
    })
    return payloads
  })

  const forward = async (line: string, envelope: JsonRpcEnvelope, id: unknown, hasId: boolean): Promise<void> => {
    const version = protocolVersionClaimOf(envelope) ?? protocolVersion
    const method = typeof envelope.method === 'string' ? envelope.method : 'request'
    try {
      const payloads = await send(line, version)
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
  dataDir?: string,
  library?: string,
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
  const runtime = await resolveRuntime(options, userDataDir, dataDir, library)
  if (runtime.mode === 'http') {
    return runMcpStdioBridge({
      endpoint: runtime.endpoint,
      token: runtime.token,
      input: options.stdin ?? process.stdin,
      write: stdout,
      writeError: stderr,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
  }
  const machine = await openLocalMachine(runtime, options, library)
  try {
    return await runMcpStdioBridge({
      send: async (line: string): Promise<unknown[] | null> => {
        let parsed: unknown
        try {
          parsed = JSON.parse(line) as unknown
        } catch {
          throw new McpCliError('invalid JSON payload', 1)
        }
        const response = await processMcpPayload(parsed, machine.deps)
        if (response.status === 202 || response.body === undefined) return null
        return Array.isArray(response.body) ? response.body : [response.body]
      },
      input: options.stdin ?? process.stdin,
      write: stdout,
      writeError: stderr,
    })
  } finally {
    await machine.close()
  }
}

async function runPluginCli(
  args: readonly string[],
  options: CliRuntimeOptions,
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
  if (args[0] === '--help' || args[0] === '-h') {
    stdout(MCP_CLI_USAGE)
    return 0
  }
  if (args[0] !== 'check') throw new McpCliError(`unknown plugin command: ${args[0] ?? ''}\n\n${MCP_CLI_USAGE}`, 2)
  const json = args.includes('--json')
  const positional = args.slice(1).filter((a) => a !== '--json')
  if (positional.length !== 1 || positional[0]!.startsWith('-')) {
    throw new McpCliError(`plugin check takes one directory\n\n${MCP_CLI_USAGE}`, 2)
  }
  let result
  try {
    result = await checkPluginDir(positional[0]!)
  } catch (e) {
    throw new McpCliError(`cannot read ${positional[0]}: ${errorMessageOf(e)}`, 1)
  }
  if (json) {
    stdout(`${JSON.stringify({
      ok: result.ok,
      issues: result.issues,
      missingFiles: result.missingFiles,
      ...(result.manifest ? { id: result.manifest.id, version: result.manifest.version } : {}),
    }, null, 2)}\n`)
    return result.ok ? 0 : 1
  }
  if (result.ok && result.manifest) {
    stdout(`plugin check: ok (${result.manifest.id} ${result.manifest.version})\n`)
    return 0
  }
  const lines: string[] = [`plugin check: ${result.issues.length} problem(s)`]
  for (const issue of result.issues) {
    if (issue === 'file-missing' && result.missingFiles.length > 0) continue
    lines.push(`- ${issue}: ${PLUGIN_ISSUE_TEXT[issue]}`)
  }
  for (const f of result.missingFiles) lines.push(`- file-missing: ${f}`)
  stdout(`${lines.join('\n')}\n`)
  return 1
}

export async function runQuaCli(
  argv: readonly string[],
  options: CliRuntimeOptions = {},
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = options.stderr ?? ((text: string) => process.stderr.write(text))
  let prefix = 'qua mcp'
  try {
    const { rest, userDataDir, dataDir, library } = parseGlobalOptions(argv)
    if (rest.length === 0) {
      stderr(`qua mcp: missing command\n\n${MCP_CLI_USAGE}`)
      return 2
    }
    if (rest[0] === '--help' || rest[0] === '-h') {
      stdout(MCP_CLI_USAGE)
      return 0
    }
    if (rest[0] === 'plugin') {
      prefix = 'qua plugin'
      return await runPluginCli(rest.slice(1), options)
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
    if (command === 'list') return await runList(commandArgs, options, userDataDir, dataDir, library)
    if (command === 'call') return await runCall(commandArgs, options, userDataDir, dataDir, library)
    if (command === 'serve') return await runServe(commandArgs, options, userDataDir, dataDir, library)
    throw new McpCliError(`unknown mcp command: ${command}\n\n${MCP_CLI_USAGE}`, 2)
  } catch (e) {
    if (e instanceof McpCliError) {
      stderr(`${prefix}: ${e.message}\n`)
      return e.exitCode
    }
    stderr(`${prefix}: unexpected error: ${errorMessageOf(e)}\n`)
    return 1
  }
}
