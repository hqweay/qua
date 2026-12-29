/**
 * 通用 ACP 单次会话驱动：initialize → session/new|resume|load → 可选模型/思考设置 → prompt。
 *
 * 从原有 OpenCode ACP 试次抽出，OpenCode 与用户注册的其他 ACP 实例共用同一份
 * JSON-RPC 事件映射、子代理过滤、回放隔离、权限策略与收尾；实例身份/命令由调用方
 * 解析，本模块不读配置也不拼 shell。
 */
import {
  ACP_CHILD_UPDATE_METHOD,
  acpChildSessionUpdateEvents,
  acpChildUpdateEvents,
  acpChildUpdateParams,
  acpErrorText,
  acpReasoningConfigOption,
  acpRequest,
  acpUpdateEvents,
  parseAcpLine,
  parseAcpObject,
  releaseAcpToolLinks,
} from './acp.ts'
import { parseAcpSessionModelState, type AcpCapabilities } from './acp-registry.ts'
import { acpInitializeParams, parseAcpHandshake } from './acp-handshake.ts'
import { createAcpPermissions, type AcpPermissionRequest } from './acp-permission.ts'
import { createAcpV2Turn } from './acp-v2-turn.ts'
import { acpCommandInvocation, parseAcpCommands, type AcpCommand } from './acp-commands.ts'
export { parseAcpSessionModelState } from './acp-registry.ts'
import { acpNativeContinuation } from './acp-route.ts'
import type { AgentNativeSessionOutcome } from './native-sessions.ts'
import { withDegradedTurnContext, withTurnContextToolInstruction } from './prompt-context.ts'
import type { AgentCarryoverContext } from './subagent-carryover.ts'
import type { AiChatImage, AiFailure } from './provider.ts'
import { ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES, ASSISTANT_ATTACHMENT_MAX_FILES } from './assistant-attachments.ts'
import type { AiStreamEvent } from './stream.ts'
import {
  aiUsageFromExtra,
  normalizeAcpContextUpdate,
  normalizeAcpPromptUsage,
  type AiUsageTokens,
  type TokenUsageContextSnapshot,
} from './token-usage.ts'

export interface AcpProcessResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error?: 'spawn' | 'timeout' | 'aborted'
  waited?: boolean
  waitedMs?: number
}

export interface AcpChatHandle {
  write: (text: string) => void
  close: (outcome?: 'completed') => void
  readonly result: Promise<AcpProcessResult>
}

export interface AcpChatRunOptions {
  timeoutMs: number
  acpProtocolVersion?: 1 | 2
  env?: Record<string, string>
  cwd?: string
  signal?: AbortSignal
  budgetKey?: string
  carryover?: AgentCarryoverContext
  onStdout?: (chunk: string) => void
}

export interface AcpConversationResult {
  result: AcpProcessResult
  text: string
  failureText: string
  toolSeen: boolean
  usage?: AiUsageTokens
  failure?: AiFailure
  session?: AgentNativeSessionOutcome
}

export interface AcpNativeConversation {
  provider: string
  providerInstance: string
  libraryId: string
  /** 稳定工作目录（已由调用方校验/创建） */
  cwd: string
  /** 已验证旧绑定的 nativeId；存在表示本轮必须续接，不允许静默新建 */
  expectedNativeId?: string
  /** 真实续接成功后的增量输入；未续接不使用 */
  resumePrompt?: { system?: string; user: string; context?: string }
  /**
   * legacy：OpenCode 已知支持 resume/load（维持先 resume 失败再 load）；
   * advertised：自定义 ACP 仅按 initialize 真实能力决定可发送的续接方法，均不支持则显式 unsupported。
   */
  policy: 'legacy' | 'advertised'
}

export interface AcpSessionModeState {
  mechanism: 'legacy' | 'config'
  modeIds: string[]
  currentModeId: string
  configId?: string
}

function nonEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function flattenChoiceIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    if (Array.isArray(obj.options)) {
      for (const nested of flattenChoiceIds(obj.options)) if (!out.includes(nested)) out.push(nested)
      continue
    }
    const id = nonEmpty(obj.value) || nonEmpty(obj.id)
    if (id !== '' && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * 从真实 session/new（或后续恢复）结果读出声明的模式及写法：
 * 老式 modes.availableModes 走 session/set_mode，configOptions(category=mode) 走 session/set_config_option。
 * 衔接点：原生续接分支恢复会话后应把恢复响应作为 rawSession 交给这里，再调用同一应用流程。
 */
export function parseAcpSessionModeState(rawSession: unknown): AcpSessionModeState | null {
  const session = parseAcpObject(rawSession)
  if (!session) return null
  const modes = parseAcpObject(session.modes)
  if (modes) {
    const modeIds = flattenChoiceIds(modes.availableModes)
    if (modeIds.length === 0) return null
    return {
      mechanism: 'legacy',
      modeIds,
      currentModeId: nonEmpty(modes.currentModeId),
    }
  }
  const configs = Array.isArray(session.configOptions) ? session.configOptions : []
  for (const item of configs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const opt = item as Record<string, unknown>
    if (nonEmpty(opt.category).toLowerCase() !== 'mode') continue
    const type = nonEmpty(opt.type)
    if (type !== '' && type !== 'select') continue
    const configId = nonEmpty(opt.id) || nonEmpty(opt.configId)
    const modeIds = flattenChoiceIds(opt.options)
    if (configId === '' || modeIds.length === 0) continue
    return {
      mechanism: 'config',
      modeIds,
      currentModeId: nonEmpty(opt.currentValue),
      configId,
    }
  }
  return null
}

export interface AcpConversationInput {
  runAcp: (file: string, args: readonly string[], opts: AcpChatRunOptions) => AcpChatHandle
  file: string
  args: readonly string[]
  provider?: 'opencode-acp' | 'acp'
  protocolVersion?: 1 | 2
  requestPermission?: AcpPermissionRequest
  env?: Record<string, string>
  /** 空临时目录等隔离工作目录；缺省回落到 home */
  workDir?: string
  home: string
  /** 用户原文；系统与上下文走独立通道，不拼进这里 */
  prompt: string
  images?: readonly AiChatImage[]
  /** 独立系统指令（按 ACP 声明能力选择 systemPrompt / embeddedContext / 回退内联） */
  system?: string
  /** 独立上下文数据（历史/引用/笔记/交接等；不拼进用户原文） */
  context?: string
  /** 非 null 时发 session/set_config_option(model)；非法/默认模型由调用方折算为 null */
  modelValue: string | null
  /** 非空时在 session/new（或后续恢复）后、prompt 前应用所选原生模式并确认响应 */
  mode?: string | null
  /** 非 null 时按真实 configOptions 匹配 effort 档位；未声明则不发送 */
  reasoningVariant: string | null
  mcpServers: Record<string, unknown>[]
  /** generic ACP is capability-negotiated; OpenCode retains its existing session MCP contract. */
  mcpPolicy?: 'legacy' | 'advertised' | 'none'
  timeoutMs: number
  signal?: AbortSignal
  budgetKey?: string
  /** 传入原生续接请求；缺省保持原有临时会话行为 */
  native?: AcpNativeConversation
  carryover?: AgentCarryoverContext
  onEvent?: (event: AiStreamEvent) => void
  classifyFailure: (stderr: string, stdout: string, structuredError?: string) => AiFailure
}

type AcpSessionSetupMethod = 'session/new' | 'session/resume' | 'session/load'
type AcpCommandState =
  | { phase: 'setup'; method: AcpSessionSetupMethod; version: 1 | 2; early: Map<string, AcpCommand[]> }
  | { phase: 'ready'; version: 1 | 2; commands: AcpCommand[] | null }

const ACP_IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/
const ACP_IMAGE_DATA_URL_MAX = Math.ceil(ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES / 3) * 4 + 128

function acpImagePayload(images: readonly AiChatImage[] | undefined): Record<string, unknown>[] | null {
  if ((images?.length ?? 0) > ASSISTANT_ATTACHMENT_MAX_FILES) return null
  const blocks: Record<string, unknown>[] = []
  for (const image of images ?? []) {
    if (!image || typeof image.mime !== 'string' || typeof image.dataUrl !== 'string'
      || image.dataUrl.length > ACP_IMAGE_DATA_URL_MAX) return null
    const match = ACP_IMAGE_DATA_URL.exec(image.dataUrl)
    if (!match || `image/${match[1]}` !== image.mime) return null
    blocks.push({ type: 'image', mimeType: image.mime, data: match[2] })
  }
  return blocks
}

function mcpServersForCapabilities(
  servers: readonly Record<string, unknown>[],
  capabilities: AcpCapabilities,
  policy: AcpConversationInput['mcpPolicy'],
): Record<string, unknown>[] {
  if (policy === 'none') return []
  if (policy !== 'advertised') return [...servers]
  return servers.filter((server) => {
    if (server.type === 'http') return capabilities.tools.mcpHttp
    if (server.type === 'sse') return capabilities.tools.mcpSse
    if (server.type === 'stdio') return capabilities.tools.mcpStdio
    return false
  })
}

export async function runAcpConversation(input: AcpConversationInput): Promise<AcpConversationResult> {
  const imageBlocks = acpImagePayload(input.images)
  if (imageBlocks === null) {
    return {
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: '',
      toolSeen: false,
      failure: 'bad-args',
    }
  }
  const emitEvent = (event: AiStreamEvent): void => {
    try {
      input.onEvent?.(event)
    } catch {
      /* 流消费失败不影响最终文本落定 */
    }
  }
  let handle: AcpChatHandle | null = null
  let closed = false
  let lineBuf = ''
  let nextId = 1
  let sessionId = ''
  let replaying = true
  let commandState: AcpCommandState | undefined
  const beginSessionSetup = (method: AcpSessionSetupMethod, version: 1 | 2): void => {
    if (input.mcpPolicy !== 'legacy') commandState = { phase: 'setup', method, version, early: new Map() }
  }
  const publishCommands = (commands: AcpCommand[] | null, version: 1 | 2): void => {
    const hadCommands = commandState?.phase === 'ready' && commandState.commands?.length
    commandState = { phase: 'ready', version, commands }
    if (commands && (commands.length || hadCommands)) emitEvent({ type: 'acp-commands', commands })
  }
  // 同一分片可紧跟新命令通知，必须在解析下一行前绑定根会话，不能等 await 返回。
  const completeSessionSetup = (method: AcpSessionSetupMethod, result: Record<string, unknown>): void => {
    const returnedId = typeof result.sessionId === 'string' ? result.sessionId : ''
    if (method === 'session/new') {
      if (!returnedId || returnedId.trim() !== returnedId) return
      sessionId = returnedId
    } else if (returnedId.trim() && returnedId.trim() !== sessionId) return
    const state = commandState
    if (state?.phase !== 'setup' || state.method !== method) return
    if (state.version === 2) publishCommands(parseAcpCommands(result.availableCommands, 2) ?? [], 2)
    else publishCommands(state.early.get(sessionId) ?? null, 1)
  }
  const childSessions = new Map<string, string | undefined>()
  const noteSubagentEvents = (events: readonly AiStreamEvent[]): void => {
    for (const event of events) {
      if (event.type !== 'subagent') continue
      childSessions.set(event.id, event.name ?? childSessions.get(event.id))
    }
  }
  let streamedText = ''
  let toolSeen = false
  let toolSeq = 0
  let contextUsage: TokenUsageContextSnapshot | undefined
  let sessionOutcome: AgentNativeSessionOutcome | undefined
  const pending = new Map<number, (msg: Record<string, unknown>) => void>()
  const send = (msg: unknown): void => {
    if (closed || !handle) return
    try {
      handle.write(`${JSON.stringify(msg)}\n`)
    } catch {
      /* 进程关闭中写入失败不拖垮收尾 */
    }
  }
  const permissions = createAcpPermissions(input.requestPermission, send)
  const requestedVersion = input.protocolVersion ?? (input.mcpPolicy === 'legacy' ? 1 : 2)
  let v2Turn: ReturnType<typeof createAcpV2Turn> | undefined
  const processLine = (raw: string): void => {
    const msg = parseAcpLine(raw)
    if (!msg) return
    const method = typeof msg.method === 'string' ? msg.method : ''
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : undefined
    if (method === '') {
      if (typeof id !== 'number') return
      const settle = pending.get(id)
      if (!settle) return
      pending.delete(id)
      settle(msg)
      return
    }
    if (method === 'session/update') {
      const params = parseAcpObject(msg.params)
      const sid = params && typeof params.sessionId === 'string' ? params.sessionId : ''
      const updateObj = parseAcpObject(params?.update)
      if (commandState && updateObj?.sessionUpdate === 'available_commands_update') {
        const state = commandState
        if (!sid) return
        if (state.phase === 'setup') {
          if (state.version === 2 || state.method === 'session/load') return
          if (!state.early.has(sid) && state.early.size >= 8) return
          const commands = parseAcpCommands(updateObj.availableCommands, 1)
          if (commands !== null) state.early.set(sid, commands)
        } else if (sid === sessionId) {
          const commands = parseAcpCommands(updateObj.availableCommands, state.version)
          if (commands !== null) publishCommands(commands, state.version)
        }
        return
      }
      if (replaying) return
      if (sessionId === '' || sid === '') return
      if (sid !== sessionId) {
        // 标准 ACP 可在根会话声明子代理后，用子会话 id 直推更新；只接受本轮流已声明的子会话。
        if (!childSessions.has(sid)) return
        const events = acpChildSessionUpdateEvents(sid, childSessions.get(sid), params?.update)
        for (const event of events) {
          if (event.type === 'tool' || event.type === 'subagent') toolSeen = true
          emitEvent(event)
        }
        noteSubagentEvents(events)
        return
      }
      if (!v2Turn && updateObj?.sessionUpdate === 'usage_update') {
        const nextContext = normalizeAcpContextUpdate(updateObj)
        if (nextContext) contextUsage = nextContext
        return
      }
      const events = v2Turn
        ? v2Turn.update(updateObj)
        : acpUpdateEvents(updateObj, () => `acp-tool-${++toolSeq}`, sessionId)
      for (const event of events) {
        if (event.type === 'tool' || event.type === 'subagent') toolSeen = true
        if (event.type === 'text') streamedText = event.replace ? event.delta : streamedText + event.delta
        emitEvent(event)
      }
      noteSubagentEvents(events)
      return
    }
    if (method === ACP_CHILD_UPDATE_METHOD) {
      if (replaying) return
      const child = acpChildUpdateParams(msg.params)
      if (!child || sessionId === '' || child.rootSessionId !== sessionId) return
      const events = acpChildUpdateEvents(msg.params)
      for (const event of events) {
        if (event.type === 'tool' || event.type === 'subagent') toolSeen = true
        emitEvent(event)
      }
      noteSubagentEvents(events)
      return
    }
    if (method === '$/cancel_request') {
      permissions.cancel(parseAcpObject(msg.params)?.requestId)
      return
    }
    if (method === 'session/request_permission') {
      if (id === undefined) return
      const sid = parseAcpObject(msg.params)?.sessionId
      const owned = !closed && !replaying && !input.signal?.aborted && sessionId !== ''
        && typeof sid === 'string' && sid === sessionId
      permissions.request(id, msg.params, owned)
      return
    }
    if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    }
  }
  const feed = (chunk: string): void => {
    if (closed || chunk === '') return
    lineBuf += chunk
    for (;;) {
      const nl = lineBuf.indexOf('\n')
      if (nl < 0) break
      const line = lineBuf.slice(0, nl).replace(/\r$/, '')
      lineBuf = lineBuf.slice(nl + 1)
      if (line.trim() !== '') processLine(line)
    }
  }
  try {
    handle = input.runAcp(input.file, input.args, {
      timeoutMs: input.timeoutMs,
      acpProtocolVersion: requestedVersion,
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.workDir !== undefined ? { cwd: input.workDir } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(typeof input.budgetKey === 'string' && input.budgetKey !== '' ? { budgetKey: input.budgetKey } : {}),
      ...(input.carryover !== undefined ? { carryover: input.carryover } : {}),
      onStdout: feed,
    })
  } catch {
    return {
      result: { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' },
      text: '',
      failureText: '',
      toolSeen: false,
    }
  }
  const exited = handle.result.catch((): AcpProcessResult => ({
    ok: false, code: null, stdout: '', stderr: '', error: 'spawn',
  }))
  const cleanup = async (outcome?: 'completed'): Promise<AcpProcessResult | null> => {
    if (closed) return null
    permissions.dispose()
    closed = true
    if (input.carryover === undefined && sessionId !== '') releaseAcpToolLinks(sessionId)
    try {
      handle?.close(outcome)
    } catch {
      /* ignore */
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      return await Promise.race([
        exited,
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500) }),
      ])
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }
  const withSession = (result: AcpConversationResult): AcpConversationResult => (
    sessionOutcome ? { ...result, session: sessionOutcome } : result
  )
  const nativeOutcome = (
    status: AgentNativeSessionOutcome['status'],
    extra?: { nativeId?: string; detail?: string; withCwd?: boolean },
  ): AgentNativeSessionOutcome | undefined => {
    const native = input.native
    if (!native) return undefined
    return {
      status,
      provider: native.provider,
      providerInstance: native.providerInstance,
      libraryId: native.libraryId,
      ...(extra?.withCwd !== false ? { cwd: native.cwd } : {}),
      ...(extra?.nativeId !== undefined ? { nativeId: extra.nativeId } : {}),
      ...(extra?.detail !== undefined ? { detail: extra.detail } : {}),
    }
  }
  const waitExit = async (): Promise<AcpConversationResult> => {
    permissions.dispose()
    closed = true
    const exit = await exited
    if (lineBuf.trim() !== '') {
      const line = lineBuf
      lineBuf = ''
      processLine(line)
    }
    if (input.carryover === undefined && sessionId !== '') releaseAcpToolLinks(sessionId)
    if (exit.error === 'timeout' || exit.error === 'aborted' || exit.error === 'spawn') {
      return withSession({ result: exit, text: '', failureText: '', toolSeen })
    }
    const errorText = exit.stderr.trim()
    return withSession({
      result: { ...exit, ok: false },
      text: '',
      failureText: errorText,
      toolSeen,
      ...(exit.ok || errorText === '' ? { failure: 'connection-interrupted' as const } : {}),
    })
  }
  const request = (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const id = nextId
      nextId += 1
      pending.set(id, (msg) => {
        if (msg.error === undefined && (method === 'session/new' || method === 'session/resume' || method === 'session/load')) {
          completeSessionSetup(method, parseAcpObject(msg.result) ?? {})
        }
        resolve(msg)
      })
      send(acpRequest(id, method, params))
    })
  const raceExit = <T,>(wait: Promise<T>): Promise<T | 'exit'> =>
    Promise.race([wait, exited.then(() => 'exit' as const)])
  const protocolFail = async (errorText: string): Promise<AcpConversationResult> => {
    await cleanup()
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: errorText,
      toolSeen,
      failure: input.classifyFailure('', '', errorText),
    })
  }
  const init = await raceExit(request('initialize', acpInitializeParams(requestedVersion)))
  if (init === 'exit') return waitExit()
  if (init.error !== undefined) return protocolFail(acpErrorText(init.error))
  const handshake = parseAcpHandshake(init.result, requestedVersion)
  if (!handshake.ok) return protocolFail(handshake.error)
  const negotiatedVersion = handshake.version
  const selectOption = async (configId: string, value: string): Promise<Record<string, unknown> | 'exit'> => {
    const response = await raceExit(request('session/set_config_option', {
      sessionId, configId, value, ...(negotiatedVersion === 2 ? { type: 'id' } : {}),
    }))
    if (response === 'exit' || response.error !== undefined || negotiatedVersion === 1) return response
    const options = parseAcpObject(response.result)?.configOptions
    const match = Array.isArray(options) ? options.find(option => parseAcpObject(option)?.configId === configId) : null
    return match?.currentValue === value ? response : { error: { message: 'unconfirmed configuration selection' } }
  }
  const native = input.native
  const initCaps = handshake.caps
  if (imageBlocks.length > 0 && !initCaps.prompt.image) {
    await cleanup()
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: '',
      toolSeen,
      failure: 'images-unsupported',
    })
  }
  const mcpServers = mcpServersForCapabilities(input.mcpServers, initCaps, input.mcpPolicy)
  const turnContextMcpAvailable = mcpServers.some((server) => server.name === 'qua')
  const continuation = native
    ? native.policy === 'legacy'
      ? { canResume: true, canLoad: true, supported: true }
      : acpNativeContinuation(initCaps)
    : null
  const sessionSystemPromptSupported = handshake.systemPrompt
  const lifecycleSystemRaw = native?.expectedNativeId !== undefined && native.resumePrompt !== undefined
    ? native.resumePrompt.system
    : input.system
  const lifecycleSystem = input.mcpPolicy === 'legacy'
    ? lifecycleSystemRaw ?? ''
    : withTurnContextToolInstruction(lifecycleSystemRaw ?? '', turnContextMcpAvailable)
  const lifecycleSystemPrompt = sessionSystemPromptSupported
    && typeof lifecycleSystem === 'string' && lifecycleSystem.trim() !== ''
    ? { mode: 'append' as const, content: [{ type: 'text' as const, text: lifecycleSystem }] }
    : undefined
  let resumed = false
  let sessionResult: Record<string, unknown> | null = null
  if (native?.expectedNativeId !== undefined) {
    if (!continuation?.supported) {
      sessionOutcome = nativeOutcome('unsupported', { detail: 'continuation-unsupported', withCwd: false })
      await cleanup()
      return {
        result: { ok: false, code: null, stdout: '', stderr: '' },
        text: '',
        failureText: 'continuation unsupported',
        toolSeen,
        failure: 'bad-response',
        ...(sessionOutcome ? { session: sessionOutcome } : {}),
      }
    }
    // 先用已验证的旧 id 预种会话：load/resume 响应可能不回 sessionId，回放 update 只认这个 id 且不进入本轮流。
    sessionId = native.expectedNativeId
    const resumeParams = {
      sessionId: native.expectedNativeId,
      cwd: input.workDir ?? input.home,
      mcpServers,
      ...(lifecycleSystemPrompt !== undefined ? { systemPrompt: lifecycleSystemPrompt } : {}),
    }
    const desired = continuation.canResume ? 'session/resume' : 'session/load'
    beginSessionSetup(desired, negotiatedVersion)
    let reply = await raceExit(request(desired, resumeParams))
    if (reply !== 'exit' && reply.error !== undefined && continuation.canResume && continuation.canLoad) {
      beginSessionSetup('session/load', negotiatedVersion)
      reply = await raceExit(request('session/load', resumeParams))
    }
    if (reply === 'exit') {
      const failed = await waitExit()
      sessionOutcome = nativeOutcome('resume-failed', {
        nativeId: native.expectedNativeId,
        detail: 'resume-transport-exited',
      })
      return withSession(failed)
    }
    if (reply.error !== undefined) {
      sessionOutcome = nativeOutcome('resume-failed', { detail: 'resume-load-failed' })
      await cleanup()
      return {
        result: { ok: false, code: null, stdout: '', stderr: '' },
        text: '',
        failureText: acpErrorText(reply.error),
        toolSeen,
        failure: 'bad-response',
        ...(sessionOutcome ? { session: sessionOutcome } : {}),
      }
    }
    sessionResult = parseAcpObject(reply.result)
    const returnedId = sessionResult && typeof sessionResult.sessionId === 'string'
      ? sessionResult.sessionId.trim()
      : ''
    if (returnedId !== '' && returnedId !== native.expectedNativeId) {
      sessionOutcome = nativeOutcome('resume-failed', { detail: 'session-id-mismatch' })
      await cleanup()
      return {
        result: { ok: false, code: null, stdout: '', stderr: '' },
        text: '',
        failureText: 'session id mismatch',
        toolSeen,
        failure: 'bad-response',
        ...(sessionOutcome ? { session: sessionOutcome } : {}),
      }
    }
    resumed = true
    sessionOutcome = nativeOutcome('resumed', { nativeId: native.expectedNativeId })
  } else {
    beginSessionSetup('session/new', negotiatedVersion)
    const session = await raceExit(request('session/new', {
      cwd: input.workDir ?? input.home,
      mcpServers,
      ...(lifecycleSystemPrompt !== undefined ? { systemPrompt: lifecycleSystemPrompt } : {}),
    }))
    if (session === 'exit') return waitExit()
    if (session.error !== undefined) return protocolFail(acpErrorText(session.error))
    sessionResult = parseAcpObject(session.result)
    if (!sessionId) return protocolFail('session unavailable')
    if (native) {
      sessionOutcome = continuation?.supported
        ? nativeOutcome('created', { nativeId: sessionId })
        : nativeOutcome('unsupported', { detail: 'continuation-unsupported', withCwd: false })
    }
  }
  let sessionConfigOptions = sessionResult?.configOptions
  const failMode = async (failure: 'mode-unavailable' | 'mode-rejected', detail: string): Promise<AcpConversationResult> => {
    await cleanup()
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: detail,
      toolSeen,
      failure,
    })
  }
  const failModel = async (detail: string): Promise<AcpConversationResult> => {
    await cleanup()
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: detail,
      toolSeen,
      failure: 'bad-model',
    })
  }
  const wantedMode = typeof input.mode === 'string' ? input.mode.trim() : ''
  // 续接衔接点：原生 session/resume 或 session/load 成功后，把恢复得到的真实 session 结果
  // 同样交到这段模式校验/应用（parseAcpSessionModeState + set_mode/set_config_option），再发 prompt。
  if (wantedMode !== '') {
    const modeState = parseAcpSessionModeState(sessionResult)
    if (!modeState || !modeState.modeIds.includes(wantedMode)) {
      return failMode('mode-unavailable', 'selected mode is not declared by this session')
    }
    if (modeState.mechanism === 'legacy') {
      const setMode = await raceExit(request('session/set_mode', { sessionId, modeId: wantedMode }))
      if (setMode === 'exit') return waitExit()
      if (setMode.error !== undefined) return failMode('mode-rejected', acpErrorText(setMode.error))
      const setResult = parseAcpObject(setMode.result)
      const echoedModes = setResult ? parseAcpObject(setResult.modes) : null
      const echoed = nonEmpty(echoedModes?.currentModeId) || nonEmpty(setResult?.currentModeId) || nonEmpty(setResult?.modeId)
      if (echoed !== '' && echoed !== wantedMode) {
        return failMode('mode-rejected', 'agent did not apply the selected mode')
      }
    } else {
      const configId = modeState.configId ?? ''
      const setMode = await selectOption(configId, wantedMode)
      if (setMode === 'exit') return waitExit()
      if (setMode.error !== undefined) return failMode('mode-rejected', acpErrorText(setMode.error))
      const setResult = parseAcpObject(setMode.result)
      const updated = Array.isArray(setResult?.configOptions) ? setResult.configOptions : null
      if (updated === null) return failMode('mode-rejected', 'mode configuration response missing')
      const applied = parseAcpSessionModeState({ configOptions: updated })
      if (!applied || applied.mechanism !== 'config' || applied.currentModeId !== wantedMode) {
        return failMode('mode-rejected', 'agent did not apply the selected mode')
      }
      sessionConfigOptions = updated
    }
  }
  if (input.modelValue !== null) {
    const wantedModel = input.modelValue.trim()
    const modelState = parseAcpSessionModelState({
      ...(sessionResult ?? {}),
      ...(sessionConfigOptions !== undefined ? { configOptions: sessionConfigOptions } : {}),
    })
    const openCodeModelFallback = modelState === null
      && (input.mcpPolicy === 'legacy' || input.provider === 'opencode-acp')
    if (!openCodeModelFallback && (!modelState || !modelState.available.some((model) => model.id === wantedModel))) {
      return failModel('selected model is not declared by this session')
    }
    const setModel = modelState?.mechanism === 'legacy'
      ? await raceExit(request('session/set_model', { sessionId, modelId: wantedModel }))
      : await selectOption(modelState?.mechanism === 'config' ? modelState.configId : 'model', wantedModel)
    if (setModel === 'exit') return waitExit()
    if (setModel.error !== undefined) return failModel(acpErrorText(setModel.error))
    const setResult = parseAcpObject(setModel.result)
    if (Array.isArray(setResult?.configOptions)) {
      sessionConfigOptions = setResult.configOptions
      const applied = parseAcpSessionModelState({ configOptions: sessionConfigOptions })
      if (applied && applied.currentModelId !== '' && applied.currentModelId !== wantedModel) {
        return failModel('agent did not apply the selected model')
      }
    } else {
      const echoedModels = parseAcpObject(setResult?.models)
      const echoed = nonEmpty(echoedModels?.currentModelId) || nonEmpty(setResult?.currentModelId) || nonEmpty(setResult?.modelId)
      if (echoed !== '' && echoed !== wantedModel) {
        return failModel('agent did not apply the selected model')
      }
    }
  }
  if (input.reasoningVariant !== null) {
    const effort = acpReasoningConfigOption(sessionConfigOptions, input.reasoningVariant)
    if (!effort && input.mcpPolicy !== 'legacy') {
      await cleanup()
      return withSession({
        result: { ok: false, code: null, stdout: '', stderr: '' },
        text: '',
        failureText: 'selected reasoning level is not declared by this session',
        toolSeen,
        failure: 'reasoning-rejected',
      })
    }
    if (effort) {
      const setResult = await selectOption(effort.configId, effort.value)
      if (setResult === 'exit') return waitExit()
      if (setResult.error !== undefined && input.mcpPolicy !== 'legacy') {
        await cleanup()
        return withSession({
          result: { ok: false, code: null, stdout: '', stderr: '' },
          text: '',
          failureText: acpErrorText(setResult.error),
          toolSeen,
          failure: 'reasoning-rejected',
        })
      }
    }
  }
  // 回放可能晚于 resume/load 响应到达；直到真正发 prompt 前都不把历史/子事件并入本轮流。
  const resumePrompt = resumed ? native?.resumePrompt : undefined
  const turnPrompt = resumePrompt !== undefined ? resumePrompt.user : input.prompt
  const turnSystemRaw = resumePrompt !== undefined ? resumePrompt.system : input.system
  const turnSystem = input.mcpPolicy === 'legacy'
    ? turnSystemRaw ?? ''
    : withTurnContextToolInstruction(turnSystemRaw ?? '', turnContextMcpAvailable)
  const turnContext = resumePrompt !== undefined ? resumePrompt.context : input.context
  const commandInvocation = input.mcpPolicy === 'legacy' ? null : acpCommandInvocation(turnPrompt)
  if (commandInvocation) {
    const state = commandState
    if (state?.phase !== 'ready' || (state.commands !== null && !state.commands.some(item => item.name === commandInvocation.name))) {
      await cleanup()
      return withSession({
        result: { ok: false, code: null, stdout: '', stderr: '' },
        text: '',
        failureText: 'ACP command is not available in this session',
        toolSeen,
        failure: 'bad-args',
      })
    }
  }
  let promptBlocks: Record<string, unknown>[]
  if (commandInvocation) {
    promptBlocks = [{ type: 'text', text: commandInvocation.text }]
    if (!sessionSystemPromptSupported && turnSystem.trim() !== '') {
      promptBlocks.push({ type: 'text', text: turnSystem })
    }
    const degradedContext = withDegradedTurnContext('', turnContextMcpAvailable ? undefined : turnContext).trim()
    if (degradedContext !== '') promptBlocks.push({ type: 'text', text: degradedContext })
    promptBlocks.push(...imageBlocks)
  } else {
    let textBlock = turnPrompt
    if (!sessionSystemPromptSupported && turnSystem.trim() !== '') {
      // 不支持 sessionCapabilities.systemPrompt 的 ACP 无系统通道：受信系统指令只能回退前缀
      textBlock = `${turnSystem}\n\n${textBlock}`
    }
    // 上下文绝不进入系统/instructions/resource 块；未经 MCP 预处理的直接调用只能显式降级到用户文本
    textBlock = withDegradedTurnContext(textBlock, turnContextMcpAvailable ? undefined : turnContext)
    promptBlocks = [{ type: 'text', text: textBlock }, ...imageBlocks]
  }
  if (negotiatedVersion === 2) v2Turn = createAcpV2Turn(sessionId)
  replaying = false
  const reply = await raceExit(request('session/prompt', {
    sessionId,
    prompt: promptBlocks,
  }))
  if (reply === 'exit') return waitExit()
  let replyResult = parseAcpObject(reply.result)
  if (v2Turn && parseAcpObject(reply.error)?.code === -32800) {
    replyResult = { stopReason: 'cancelled' }
  } else if (reply.error !== undefined) {
    return protocolFail(acpErrorText(reply.error))
  } else if (v2Turn) {
    if (!v2Turn.accepted(replyResult)) return protocolFail('missing prompt receipt')
    const terminal = await raceExit(v2Turn.finished)
    if (terminal === 'exit') return waitExit()
    replyResult = terminal
    contextUsage = v2Turn.contextUsage
  }
  const stopReason = replyResult && typeof replyResult.stopReason === 'string' ? replyResult.stopReason : ''
  if (stopReason === 'cancelled') {
    await cleanup()
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: '',
      toolSeen,
      failure: 'cancelled',
    })
  }
  const unfinished = stopReason === 'error'
    ? (replyResult?.error !== undefined ? acpErrorText(replyResult.error) : '') || 'prompt error'
    : stopReason === 'refusal'
      ? 'refusal'
      : stopReason === 'max_tokens' || stopReason === 'length'
        ? 'max_tokens'
        : stopReason === 'max_turn_requests' ? 'max_turn_requests'
          : negotiatedVersion === 2 && stopReason !== '' && stopReason !== 'end_turn' ? 'unsupported stop reason' : undefined
  if (unfinished !== undefined) {
    await cleanup()
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: unfinished,
      toolSeen,
      failure: 'bad-response',
    })
  }
  // 只有驱动能同时看见 v2 的插入回执与终态，工作池不能凭 prompt 响应判定保活。
  const exit = await cleanup('completed')
  const promptProvider: 'opencode-acp' | 'acp' = input.provider
    ?? (input.native?.provider === 'opencode-acp' ? 'opencode-acp' : 'acp')
  const promptUsageSource = promptProvider === 'opencode-acp'
    ? 'opencode-acp.prompt.usage'
    : 'acp.prompt.usage'
  const promptUsage = aiUsageFromExtra(
    normalizeAcpPromptUsage(replyResult?.usage, promptProvider, promptUsageSource, 'turn'),
    contextUsage,
  )
  return withSession({
    result: {
      ok: true,
      code: 0,
      stdout: '',
      stderr: '',
      ...(exit?.waited === true ? { waited: true } : {}),
      ...(typeof exit?.waitedMs === 'number' && exit.waitedMs > 0 ? { waitedMs: exit.waitedMs } : {}),
    },
    text: streamedText.trim().slice(0, 200000),
    failureText: '',
    toolSeen,
    ...(promptUsage ? { usage: promptUsage } : {}),
  })
}
