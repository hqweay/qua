/**
 * 子智能体管理面板的纯数据视图（零 DOM、零 IO）。
 *
 * 只合并当前会话已有事实：应用内委派任务（主进程任务记录）、提供方原生子代理、
 * 以及仅有 subagent 工具成功记录而无独立子代理事件的提供方（OpenCode 场景）。
 * 去重键带来源前缀，同来源同 id 后出现的覆盖先出现的；带 libraryId 的历史轮次
 * 只在同库参与，不跨库串会话。没有真实来源时不补造行或控制能力。
 */
import type { AiSubagentInfo, AiSubagentStatus } from './subagents.ts'
import {
  AI_SUBAGENT_NAME_MAX as NAME_MAX, AI_SUBAGENT_TASK_MAX as ARGS_MAX, AI_SUBAGENT_TEXT_MAX as RESULT_MAX,
  normalizeAiSubagents, sanitizeSubagentText,
} from './subagents.ts'
import type { AiPlan } from './plan.ts'
import type { DelegatedTaskStatusView } from './delegation.ts'
import type { AssistantNativeSessionBinding } from './native-sessions.ts'
import type { AiUsageTokens } from './output-speed.ts'
import type { AiToolInfo } from './stream.ts'
import type { AssistantSteerRecord } from './assistant-queue.ts'

export type SubagentPanelSource = 'delegated' | 'native' | 'tool'

export type SubagentPanelStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unreported'
  | 'interrupted'

export interface SubagentPanelTurn {
  runId?: string
  libraryId?: string
  askedAt?: number
  answeredAt?: number
  workMs?: number
  model?: string
  tools?: readonly AiToolInfo[]
  subagents?: readonly AiSubagentInfo[]
  steers?: readonly Pick<AssistantSteerRecord, 'runId' | 'askedAt' | 'plan' | 'subagents' | 'tools'>[]
}

export interface SubagentPanelLive {
  runId?: string
  startedAt?: number
  model?: string
  tools?: readonly AiToolInfo[]
  subagents?: readonly AiSubagentInfo[]
  steers?: readonly Pick<AssistantSteerRecord, 'runId' | 'askedAt' | 'plan' | 'subagents' | 'tools'>[]
}

export interface SubagentPanelRow {
  key: string
  source: SubagentPanelSource
  id: string
  name: string
  status: SubagentPanelStatus
  model: string
  result: string
  error: string
  plan?: AiPlan
  /** 委派任务原文或工具参数原文；没有则空串 */
  task: string
  startedAt?: number
  completedAt?: number
  /** 工具真实耗时（毫秒）；有则优先于起止时间差 */
  durationMs?: number
  canStop: boolean
  taskId?: string
  /** 委派任务稳定的子对话 ID（复用主进程记录） */
  childSessionId?: string
  /** 创建该委派任务的父轮 runId */
  parentRunId?: string
  /** 提供方/ACP 实例标识（仅主进程真实提供时存在） */
  provider?: string
  providerInstance?: string
  /** 触发该子代理的父工具调用 id（供去重与任务回溯） */
  toolId?: string
  /** 原任务权限上限与提案标志（仅委派任务真实提供时存在） */
  scope?: 'read' | 'write'
  proposal?: boolean
  /** 经主进程校验的原生子会话绑定（旧任务/工具记录缺省） */
  nativeSession?: AssistantNativeSessionBinding
  /** 提供方真实报告的 token 用量（保留供额度统计复用） */
  usage?: AiUsageTokens
  /** native = 存在真实可验证原生子会话绑定；local = 本地继续对话 */
  continuationMode: 'native' | 'local'
}

export function subagentElapsedMs(
  row: Pick<SubagentPanelRow, 'status' | 'startedAt' | 'completedAt' | 'durationMs'>,
  now: number,
): number | null {
  if (row.status === 'running') {
    return row.startedAt !== undefined ? Math.max(0, now - row.startedAt) : null
  }
  if (typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs >= 0) {
    return row.durationMs
  }
  if (row.startedAt !== undefined && row.completedAt !== undefined && row.completedAt >= row.startedAt) {
    return row.completedAt - row.startedAt
  }
  return null
}

export interface SubagentPanelCounts {
  total: number
  running: number
  completed: number
  failed: number
  cancelled: number
}

export interface SubagentPanelModel {
  rows: readonly SubagentPanelRow[]
  counts: SubagentPanelCounts
}

export interface BuildSubagentPanelInput {
  libraryId?: string
  turns: readonly SubagentPanelTurn[]
  delegatedTasks?: readonly DelegatedTaskStatusView[]
  live?: SubagentPanelLive | null
  now: number
}

const MODEL_MAX = 160
const ERROR_MAX = 2_000
const idClip = (value: string, max = 200): string => value.length > max ? value.slice(0, max) : value

function finiteTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
}

function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const clean = value
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

function clipBody(value: unknown, max: number): string {
  const clean = sanitizeSubagentText(value, Infinity)
  if (clean.length <= max) return clean
  const end = /[\uD800-\uDBFF]/.test(clean.charAt(max - 1)) ? max - 1 : max
  // 原生流可能已在上限处截断，只能给出下限，不能把省略号误算为一个缺字。
  const amount = clean.length === max + 1 && clean.endsWith('…') ? '≥' + clean.length : '+' + (clean.length - end)
  return `${clean.slice(0, end)}… (${amount})`
}

function normalizedToolName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_-]+/g, '')
}

/** 仅识别真实代发子代理的工具名；应用内委派工具与 task_status/task_cancel 不重复进入面板。 */
export function isSubagentToolRecord(name: string, args = ''): boolean {
  const normalized = normalizedToolName(name)
  if (normalized === '' || normalized === 'delegatetask' || normalized === 'taskstatus'
    || normalized === 'taskcancel') return false
  if (normalized === 'subagent' || normalized === 'subagents' || normalized === 'subagenttask'
    || normalized === 'spawnagent' || normalized === 'spawnsubagent' || normalized === 'runsubagent') return true
  return normalized === 'task' && /subagent/i.test(args)
}

function toolStatus(status: AiToolInfo['status']): AiSubagentStatus {
  switch (status) {
    case 'success': return 'completed'
    case 'failed': return 'failed'
    case 'denied': return 'cancelled'
    default: return 'running'
  }
}

function parseArgs(raw: string): Record<string, unknown> | null {
  const text = raw.trim()
  if (!text.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function stringField(obj: Record<string, unknown> | null, ...keys: readonly string[]): string {
  if (!obj) return ''
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function toolName(tool: AiToolInfo): string {
  const parsed = parseArgs(tool.args)
  const picked = stringField(parsed, 'description', 'title', 'task', 'prompt', 'subagent_type', 'agent')
  if (picked !== '') {
    const line = oneLine(picked.split(/\r?\n/).find(part => part.trim() !== '') ?? picked, NAME_MAX)
    if (line !== '') return line
  }
  return oneLine(tool.name, NAME_MAX) || 'subagent'
}

function toolModel(tool: AiToolInfo, fallback: string): string {
  const parsed = parseArgs(tool.args)
  const picked = stringField(parsed, 'model', 'modelId', 'model_id')
  return oneLine(picked || fallback, MODEL_MAX)
}

function safeTurnLibraryVisible(turn: SubagentPanelTurn, libraryId: string): boolean {
  const lib = typeof turn.libraryId === 'string' ? turn.libraryId.trim() : ''
  if (lib === '') return true
  return libraryId !== '' && lib === libraryId
}

function nativeRow(
  item: AiSubagentInfo,
  source: 'native' | 'tool',
  options: {
    model: string
    plan?: AiPlan
    startedAt?: number
    completedAt?: number
    durationMs?: number
    result: string
    error: string
    task: string
    childSessionId?: string
    toolId?: string
    provider?: string
    providerInstance?: string
    nativeSession?: SubagentPanelRow['nativeSession']
    parentRunId?: string
    key?: string
  },
): SubagentPanelRow {
  const durationMs = options.durationMs ?? (
    options.startedAt !== undefined && options.completedAt !== undefined
      && options.completedAt >= options.startedAt
      ? options.completedAt - options.startedAt
      : undefined
  )
  return {
    key: options.key ?? `${source}:${item.id}`,
    source,
    id: item.id,
    name: oneLine(item.name || item.id, NAME_MAX) || item.id,
    status: item.status,
    model: oneLine(options.model, MODEL_MAX),
    ...(options.plan ? { plan: options.plan } : {}),
    result: clipBody(options.result, RESULT_MAX),
    error: clipBody(options.error, ERROR_MAX).trim(),
    task: clipBody(options.task, ARGS_MAX),
    ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
    ...(options.completedAt !== undefined ? { completedAt: options.completedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    canStop: false,
    ...(options.childSessionId ? { childSessionId: options.childSessionId } : {}),
    ...(options.toolId ? { toolId: options.toolId } : {}),
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.providerInstance ? { providerInstance: options.providerInstance } : {}),
    ...(options.nativeSession ? { nativeSession: { ...options.nativeSession } } : {}),
    ...(options.parentRunId ? { parentRunId: options.parentRunId } : {}),
    continuationMode: options.nativeSession ? 'native' : 'local',
  }
}

function extractChildSessionId(text: string): string | undefined {
  if (text === '') return undefined
  const patterns = [
    /^task_id:\s*([A-Za-z0-9][A-Za-z0-9._:-]{0,511})/m,
    /sessionID\s*=\s*["']([A-Za-z0-9][A-Za-z0-9._:-]{0,511})["']/i,
    /"sessionID"\s*:\s*"([A-Za-z0-9][A-Za-z0-9._:-]{0,511})"/i,
    /"childSessionId"\s*:\s*"([A-Za-z0-9][A-Za-z0-9._:-]{0,511})"/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match?.[1]) return match[1]
  }
  return undefined
}

function findLinkedTool(
  candidates: readonly AiToolInfo[], item: AiSubagentInfo, siblings: readonly AiSubagentInfo[],
): AiToolInfo | undefined {
  if (!candidates.length) return undefined
  const exact = candidates.find(tool => tool.id === (item.toolId ?? item.id))
  if (exact || item.toolId !== undefined) return exact
  // 展示名只有在子任务和工具两侧都唯一时才可用于关联。
  const name = oneLine(item.name, NAME_MAX)
  if (!item.childSessionId && (!name || siblings.some(other => other !== item && oneLine(other.name, NAME_MAX) === name))) return undefined
  const matches = item.childSessionId
    ? candidates.filter(tool => extractChildSessionId(`${tool.args}\n${tool.output}`) === item.childSessionId)
    : candidates.filter(tool => toolName(tool) === name)
  const match = matches.length === 1 ? matches[0] : undefined
  if (!match || siblings.some(other => other !== item && (other.toolId ?? other.id) === match.id)) return undefined
  return match
}

function toolFallbackRows(
  tools: readonly AiToolInfo[],
  options: {
    model: string
  },
): SubagentPanelRow[] {
  const rows: SubagentPanelRow[] = []
  for (const tool of tools) {
    const status = toolStatus(tool.status)
    const output = typeof tool.output === 'string' ? tool.output.trim() : ''
    const error = status === 'failed' || status === 'cancelled'
      ? (output !== '' ? output : oneLine(`${tool.name} failed`, ERROR_MAX))
      : ''
    const result = status === 'failed' || status === 'cancelled' ? '' : output
    const ms = finiteTime(tool.ms)
    const childSessionId = extractChildSessionId(`${tool.args}\n${tool.output}`)
    rows.push(nativeRow({
      id: idClip(tool.id.trim()),
      name: toolName(tool),
      status,
      text: '',
    }, 'tool', {
      model: toolModel(tool, options.model),
      ...(ms !== undefined && status !== 'running' ? { durationMs: ms } : {}),
      result,
      error,
      task: typeof tool.args === 'string' ? tool.args.trim() : '',
      toolId: idClip(tool.id.trim()),
      ...(childSessionId !== undefined ? { childSessionId } : {}),
    }))
  }
  return rows
}

function delegatedRow(task: DelegatedTaskStatusView): SubagentPanelRow {
  const id = idClip(task.taskId.trim())
  const start = finiteTime(task.startedAt) ?? finiteTime(task.createdAt)
  const end = finiteTime(task.completedAt)
  return {
    key: `delegated:${id}`,
    source: 'delegated',
    id,
    name: oneLine(task.title || id, NAME_MAX) || id,
    status: task.status,
    model: oneLine(task.model ?? '', MODEL_MAX),
    result: clipBody(task.summary ?? '', RESULT_MAX).trim(),
    error: clipBody(task.error ?? '', ERROR_MAX).trim(),
    task: clipBody(task.task ?? '', ARGS_MAX).trim(),
    ...(start !== undefined ? { startedAt: start } : {}),
    ...(end !== undefined ? { completedAt: end } : {}),
    canStop: task.status === 'running',
    taskId: id,
    ...(task.childSessionId ? { childSessionId: task.childSessionId } : {}),
    ...(task.parentRunId ? { parentRunId: task.parentRunId } : {}),
    ...(task.provider ? { provider: task.provider } : {}),
    ...(task.nativeSession?.providerInstance ? { providerInstance: task.nativeSession.providerInstance } : {}),
    ...(task.scope === 'read' || task.scope === 'write' ? { scope: task.scope } : {}),
    ...(typeof task.proposal === 'boolean' ? { proposal: task.proposal } : {}),
    ...(task.nativeSession ? { nativeSession: { ...task.nativeSession } } : {}),
    ...(task.usage ? { usage: { ...task.usage } } : {}),
    continuationMode: task.nativeSession ? 'native' : 'local',
  }
}

/** 合并当前会话行并计数；同来源同 id 以更晚出现的记录为准。 */
export function buildSubagentPanelModel(input: BuildSubagentPanelInput): SubagentPanelModel {
  const libraryId = typeof input.libraryId === 'string' ? input.libraryId.trim() : ''
  const rows = new Map<string, { row: SubagentPanelRow; order: number; time: number }>()
  let order = 0
  const put = (row: SubagentPanelRow): void => {
    order += 1
    const time = row.startedAt ?? row.completedAt ?? 0
    const prev = rows.get(row.key)
    const status = prev?.row.status !== undefined && prev.row.status !== 'running' && row.status === 'running'
      ? prev.row.status
      : row.status
    const merged = prev ? {
      ...prev.row,
      ...row,
      status,
      model: row.model || prev.row.model,
      result: row.result || prev.row.result,
      error: row.error || prev.row.error,
      task: row.task || prev.row.task,
      ...(row.plan ?? prev.row.plan ? { plan: row.plan ?? prev.row.plan } : {}),
      startedAt: row.startedAt ?? prev.row.startedAt,
      completedAt: row.completedAt ?? prev.row.completedAt,
    } : row
    rows.set(row.key, {
      row: merged,
      order: prev ? Math.max(prev.order, order) : order,
      time: Math.max(prev?.time ?? 0, time),
    })
  }

  for (const task of input.delegatedTasks ?? []) {
    if (!task || typeof task.taskId !== 'string' || task.taskId.trim() === '') continue
    put(delegatedRow(task))
  }

  const addSnapshot = (
    runIdValue: unknown,
    modelValue: unknown,
    tools: readonly AiToolInfo[] | undefined,
    rawSubagents: readonly AiSubagentInfo[] | undefined,
  ): void => {
    const runId = typeof runIdValue === 'string' ? runIdValue.trim() : ''
    const model = oneLine(modelValue ?? '', MODEL_MAX)
    const subagents = normalizeAiSubagents(rawSubagents)
    const candidates = tools?.filter(tool => tool && typeof tool.id === 'string' && tool.id.trim() !== ''
      && isSubagentToolRecord(tool.name, tool.args)) ?? []
    const rowKey = (source: 'native' | 'tool', id: string): string => runId ? `${source}:${runId}:${id}` : `${source}:${id}`
    for (const item of subagents) {
      const terminal = item.status !== 'running'
      const linked = findLinkedTool(candidates, item, subagents)
      const linkedChildId = item.childSessionId
        ?? (item.provider === 'opencode-acp' || item.provider === 'acp' ? item.id : undefined)
        ?? (linked ? extractChildSessionId(`${linked.args}\n${linked.output}`) : undefined)
      const startedAt = item.startedAt
      const completedAt = item.completedAt
      const linkedMs = finiteTime(linked?.ms)
      const durationMs = startedAt !== undefined && completedAt !== undefined
        ? Math.max(0, completedAt - startedAt)
        : terminal ? linkedMs : undefined
      const result = item.text !== '' ? item.text : (item.status === 'completed' ? linked?.output ?? '' : '')
      const error = item.error ?? (item.status === 'failed' || item.status === 'cancelled'
        ? linked?.output ?? '' : '')
      put(nativeRow(item, 'native', {
        model: item.model || model,
        ...(item.plan ? { plan: item.plan } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        result,
        error,
        task: item.task ?? (linked ? stringField(parseArgs(linked.args), 'task', 'prompt', 'instruction', 'description') : ''),
        ...(linkedChildId !== undefined ? { childSessionId: linkedChildId } : {}),
        ...(item.provider !== undefined ? { provider: item.provider } : {}),
        ...(item.providerInstance !== undefined ? { providerInstance: item.providerInstance } : {}),
        ...(item.nativeSession ? { nativeSession: item.nativeSession } : {}),
        toolId: item.toolId ?? linked?.id,
        ...(runId ? { parentRunId: runId } : {}),
        key: rowKey('native', item.id),
      }))
    }
    // Tool-only providers still get a row; explicit child events already carry it.
    if (subagents.length === 0) {
      for (const row of toolFallbackRows(candidates, { model })) {
        put({ ...row, key: rowKey('tool', row.id), ...(runId ? { parentRunId: runId } : {}) })
      }
    }
  }

  for (const turn of input.turns) {
    if (!turn || !safeTurnLibraryVisible(turn, libraryId)) continue
    addSnapshot(turn.runId, turn.model, turn.tools, turn.subagents)
    for (const steer of turn.steers ?? []) {
      if (!steer.runId) continue
      addSnapshot(steer.runId, turn.model, steer.tools, steer.subagents)
    }
  }

  const live = input.live
  if (live) {
    addSnapshot(live.runId, live.model, live.tools, live.subagents)
    for (const steer of live.steers ?? []) {
      if (!steer.runId) continue
      addSnapshot(steer.runId, live.model, steer.tools, steer.subagents)
    }
  }

  // A native row and an app-delegated row describe the same child only when
  // both the parent run and verified child session agree. Preserve the
  // delegated control/identity while enriching it with native plan/output.
  const delegatedChildKey = (runId: string, childSessionId: string): string => JSON.stringify([runId, childSessionId])
  const delegatedByChild = new Map<string, string>()
  for (const entry of rows.values()) {
    const row = entry.row
    if (row.source === 'delegated' && row.parentRunId && row.childSessionId) {
      delegatedByChild.set(delegatedChildKey(row.parentRunId, row.childSessionId), row.key)
    }
  }
  for (const [nativeKey, nativeEntry] of [...rows]) {
    const native = nativeEntry.row
    if (native.source !== 'native' || !native.parentRunId || !native.childSessionId) continue
    const delegatedKey = delegatedByChild.get(delegatedChildKey(native.parentRunId, native.childSessionId))
    const delegatedEntry = delegatedKey ? rows.get(delegatedKey) : undefined
    if (!delegatedEntry) continue
    const delegated = delegatedEntry.row
    const status = delegated.status === 'running' && native.status !== 'running' ? native.status : delegated.status
    rows.set(delegated.key, {
      ...delegatedEntry,
      row: {
        ...delegated,
        status,
        model: delegated.model || native.model,
        result: native.result || delegated.result,
        error: native.error || delegated.error,
        task: delegated.task || native.task,
        ...(native.plan ? { plan: native.plan } : {}),
        completedAt: delegated.completedAt ?? native.completedAt,
        canStop: status === 'running' && delegated.canStop,
      },
    })
    rows.delete(nativeKey)
  }

  const sorted = [...rows.values()].sort((a, b) => b.time - a.time || b.order - a.order || a.row.key.localeCompare(b.row.key))
    .map(entry => entry.row)
  let running = 0
  let completed = 0
  let failed = 0
  let cancelled = 0
  for (const row of sorted) {
    if (row.status === 'running') running += 1
    else if (row.status === 'completed') completed += 1
    else if (row.status === 'failed' || row.status === 'interrupted') failed += 1
    else if (row.status === 'cancelled') cancelled += 1
  }
  return {
    rows: sorted,
    counts: { total: sorted.length, running, completed, failed, cancelled },
  }
}

/** 从单个原生子代理快照构造面板行（工作记录点击且面板模型里暂无同 key 行时的回退）。 */
export function subagentPanelRowFromInfo(
  raw: AiSubagentInfo,
  options: { model?: string; startedAt?: number; completedAt?: number; task?: string } = {},
): SubagentPanelRow {
  const item = normalizeAiSubagents([raw])[0]
  if (!item) {
    return {
      key: 'native:',
      source: 'native',
      id: '',
      name: '',
      status: 'failed',
      model: '',
      result: '',
      error: '',
      task: '',
      canStop: false,
      continuationMode: 'local',
    }
  }
  const childSessionId = item.childSessionId
    ?? (item.provider === 'opencode-acp' || item.provider === 'acp' ? item.id : undefined)
  return nativeRow(item, 'native', {
    model: options.model ?? '',
    ...(item.model ? { model: item.model } : {}),
    ...(item.plan ? { plan: item.plan } : {}),
    result: item.text,
    error: item.error ?? '',
    task: item.task ?? options.task ?? '',
    ...(item.startedAt ?? options.startedAt) !== undefined ? { startedAt: item.startedAt ?? options.startedAt } : {},
    ...(item.completedAt ?? options.completedAt) !== undefined ? { completedAt: item.completedAt ?? options.completedAt } : {},
    ...(childSessionId !== undefined ? { childSessionId } : {}),
    ...(item.provider !== undefined ? { provider: item.provider } : {}),
    ...(item.providerInstance !== undefined ? { providerInstance: item.providerInstance } : {}),
    ...(item.nativeSession ? { nativeSession: item.nativeSession } : {}),
    ...(item.toolId !== undefined ? { toolId: item.toolId } : {}),
  })
}
