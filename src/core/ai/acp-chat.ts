/**
 * 通用 ACP 单次会话驱动：initialize → session/new|resume|load → 可选模型/思考设置 → prompt。
 *
 * 从原有 OpenCode ACP 试次抽出，OpenCode 与用户注册的其他 ACP 实例共用同一份
 * JSON-RPC 事件映射、子代理过滤、回放隔离、权限策略与收尾；实例身份/命令由调用方
 * 解析，本模块不读配置也不拼 shell。
 */
import {
  ACP_CHILD_UPDATE_METHOD,
  ACP_PROTOCOL_VERSION,
  acpChildSessionUpdateEvents,
  acpChildUpdateEvents,
  acpChildUpdateParams,
  acpClientCapabilities,
  acpErrorText,
  acpPermissionAllowOption,
  acpReasoningConfigOption,
  acpRequest,
  acpSessionSystemPromptSupported,
  acpUpdateEvents,
  parseAcpLine,
  parseAcpObject,
} from './acp.ts'
import { parseAcpInitializeCapabilities } from './acp-registry.ts'
import { acpNativeContinuation } from './acp-route.ts'
import type { AgentNativeSessionOutcome } from './native-sessions.ts'
import { combineSystemAndContext, formatPromptContext } from './prompt-context.ts'
import type { AgentCarryoverContext } from './subagent-carryover.ts'
import type { AiFailure } from './provider.ts'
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
  close: () => void
  readonly result: Promise<AcpProcessResult>
}

export interface AcpChatRunOptions {
  timeoutMs: number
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
  env?: Record<string, string>
  /** 空临时目录等隔离工作目录；缺省回落到 home */
  workDir?: string
  home: string
  /** 用户原文；系统与上下文走独立通道，不拼进这里 */
  prompt: string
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
  timeoutMs: number
  signal?: AbortSignal
  budgetKey?: string
  /** 传入原生续接请求；缺省保持原有临时会话行为 */
  native?: AcpNativeConversation
  carryover?: AgentCarryoverContext
  onEvent?: (event: AiStreamEvent) => void
  classifyFailure: (stderr: string, stdout: string, structuredError?: string) => AiFailure
}

export async function runAcpConversation(input: AcpConversationInput): Promise<AcpConversationResult> {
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
  let replaying = false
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
  const processLine = (raw: string): void => {
    const msg = parseAcpLine(raw)
    if (!msg) return
    const method = typeof msg.method === 'string' ? msg.method : ''
    const id = typeof msg.id === 'number' ? msg.id : undefined
    if (method === '') {
      if (id === undefined) return
      const settle = pending.get(id)
      if (!settle) return
      pending.delete(id)
      settle(msg)
      return
    }
    if (method === 'session/update') {
      if (replaying) return
      const params = parseAcpObject(msg.params)
      const sid = params && typeof params.sessionId === 'string' ? params.sessionId : ''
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
      const updateObj = parseAcpObject(params?.update)
      if (updateObj?.sessionUpdate === 'usage_update') {
        const nextContext = normalizeAcpContextUpdate(updateObj)
        if (nextContext) contextUsage = nextContext
        return
      }
      const events = acpUpdateEvents(params?.update, () => `acp-tool-${++toolSeq}`)
      for (const event of events) {
        if (event.type === 'tool' || event.type === 'subagent') toolSeen = true
        if (event.type === 'text') streamedText += event.delta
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
    if (method === 'session/request_permission') {
      if (id === undefined) return
      const allow = acpPermissionAllowOption(msg.params)
      send(allow === null
        ? { jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } }
        : { jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId: allow } } })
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
  const cleanup = async (): Promise<AcpProcessResult | null> => {
    if (closed) return null
    closed = true
    try {
      handle?.close()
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
    closed = true
    const exit = await exited
    if (lineBuf.trim() !== '') {
      const line = lineBuf
      lineBuf = ''
      processLine(line)
    }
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
      pending.set(id, resolve)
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
  const init = await raceExit(request('initialize', {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: acpClientCapabilities(),
    clientInfo: { name: 'Qua', version: '0.1.0' },
  }))
  if (init === 'exit') return waitExit()
  if (init.error !== undefined) return protocolFail(acpErrorText(init.error))
  const native = input.native
  const initCaps = parseAcpInitializeCapabilities(init.result)
  const continuation = native
    ? native.policy === 'legacy'
      ? { canResume: true, canLoad: true, supported: true }
      : acpNativeContinuation(initCaps)
    : null
  const sessionSystemPromptSupported = acpSessionSystemPromptSupported(init.result)
  const embeddedContextSupported = initCaps.prompt.embeddedContext
  const lifecycleSystem = native?.expectedNativeId !== undefined && native.resumePrompt !== undefined
    ? native.resumePrompt.system
    : input.system
  const lifecycleContext = native?.expectedNativeId !== undefined && native.resumePrompt !== undefined
    ? native.resumePrompt.context
    : input.context
  const systemPromptBlocks: { type: 'text'; text: string }[] = []
  if (sessionSystemPromptSupported) {
    if (typeof lifecycleSystem === 'string' && lifecycleSystem.trim() !== '') {
      systemPromptBlocks.push({ type: 'text', text: lifecycleSystem })
    }
    if (!embeddedContextSupported && typeof lifecycleContext === 'string' && lifecycleContext.trim() !== '') {
      systemPromptBlocks.push({ type: 'text', text: formatPromptContext(lifecycleContext) })
    }
  }
  const lifecycleSystemPrompt = systemPromptBlocks.length > 0
    ? { mode: 'append', content: systemPromptBlocks }
    : undefined
  let resumed = false
  let sessionResult: Record<string, unknown> | null = null
  const mcpServers = input.mcpServers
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
    replaying = true
    const resumeParams = {
      sessionId: native.expectedNativeId,
      cwd: input.workDir ?? input.home,
      mcpServers,
      ...(lifecycleSystemPrompt !== undefined ? { systemPrompt: lifecycleSystemPrompt } : {}),
    }
    const desired = continuation.canResume ? 'session/resume' : 'session/load'
    let reply = await raceExit(request(desired, resumeParams))
    if (reply !== 'exit' && reply.error !== undefined && continuation.canResume && continuation.canLoad) {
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
    const session = await raceExit(request('session/new', {
      cwd: input.workDir ?? input.home,
      mcpServers,
      ...(lifecycleSystemPrompt !== undefined ? { systemPrompt: lifecycleSystemPrompt } : {}),
    }))
    if (session === 'exit') return waitExit()
    if (session.error !== undefined) return protocolFail(acpErrorText(session.error))
    sessionResult = parseAcpObject(session.result)
    sessionId = sessionResult && typeof sessionResult.sessionId === 'string' ? sessionResult.sessionId : ''
    if (sessionId === '') return protocolFail('session unavailable')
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
      const setMode = await raceExit(request('session/set_config_option', {
        sessionId,
        configId,
        value: wantedMode,
      }))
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
    const setModel = await raceExit(request('session/set_config_option', {
      sessionId,
      configId: 'model',
      value: input.modelValue,
    }))
    if (setModel === 'exit') return waitExit()
    if (setModel.error !== undefined) return protocolFail(acpErrorText(setModel.error))
    const setResult = parseAcpObject(setModel.result)
    if (Array.isArray(setResult?.configOptions)) sessionConfigOptions = setResult.configOptions
  }
  if (input.reasoningVariant !== null) {
    const effort = acpReasoningConfigOption(sessionConfigOptions, input.reasoningVariant)
    if (effort) {
      const setResult = await raceExit(request('session/set_config_option', {
        sessionId,
        configId: effort.configId,
        value: effort.value,
      }))
      if (setResult === 'exit') return waitExit()
    }
  }
  // 回放可能晚于 resume/load 响应到达；直到真正发 prompt 前都不把历史/子事件并入本轮流。
  replaying = false
  const resumePrompt = resumed ? native?.resumePrompt : undefined
  const promptText = resumePrompt !== undefined ? resumePrompt.user : input.prompt
  const turnSystem = resumePrompt !== undefined ? resumePrompt.system : input.system
  const turnContext = resumePrompt !== undefined ? resumePrompt.context : input.context
  const hasSystem = typeof turnSystem === 'string' && turnSystem.trim() !== ''
  const hasContext = typeof turnContext === 'string' && turnContext.trim() !== ''
  const promptBlocks: Record<string, unknown>[] = []
  let textBlock = promptText
  if (embeddedContextSupported) {
    if (!sessionSystemPromptSupported && hasSystem) {
      promptBlocks.push({
        type: 'resource',
        resource: { uri: 'qua://system-instructions', mimeType: 'text/plain', text: turnSystem },
      })
    }
    if (hasContext) {
      promptBlocks.push({
        type: 'resource',
        resource: { uri: 'qua://context', mimeType: 'text/plain', text: formatPromptContext(turnContext!) },
      })
    }
  } else if (!sessionSystemPromptSupported) {
    const combined = combineSystemAndContext(turnSystem, turnContext)
    if (combined !== '') {
      textBlock = hasContext
        ? `${combined}\n\nUser message:\n${textBlock}`
        : `${combined}\n\n${textBlock}`
    }
  }
  const reply = await raceExit(request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: textBlock }, ...promptBlocks],
  }))
  if (reply === 'exit') return waitExit()
  if (reply.error !== undefined) return protocolFail(acpErrorText(reply.error))
  const replyResult = parseAcpObject(reply.result)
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
  const exit = await cleanup()
  const unfinished = stopReason === 'error'
    ? (replyResult?.error !== undefined ? acpErrorText(replyResult.error) : '') || 'prompt error'
    : stopReason === 'refusal'
      ? 'refusal'
      : stopReason === 'max_tokens' || stopReason === 'length'
        ? 'max_tokens'
        : stopReason === 'max_turn_requests' ? 'max_turn_requests' : undefined
  if (unfinished !== undefined) {
    return withSession({
      result: { ok: false, code: null, stdout: '', stderr: '' },
      text: '',
      failureText: unfinished,
      toolSeen,
      failure: 'bad-response',
    })
  }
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
