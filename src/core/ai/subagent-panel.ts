/**
 * 子智能体管理面板的纯数据视图（零 DOM、零 IO）。
 *
 * 只合并当前会话已有事实：应用内委派任务（主进程任务记录）、提供方原生子代理、
 * 以及仅有 subagent 工具成功记录而无独立子代理事件的提供方（OpenCode 场景）。
 * 去重键带来源前缀，同来源同 id 后出现的覆盖先出现的；带 libraryId 的历史轮次
 * 只在同库参与，不跨库串会话。没有真实来源时不补造行或控制能力。
 */
import type { AiSubagentInfo, AiSubagentStatus } from './subagents.ts'
import { normalizeAiSubagents } from './subagents.ts'
import type { DelegatedTaskStatusView } from './delegation.ts'
import type { AssistantNativeSessionBinding } from './native-sessions.ts'
import type { AiUsageTokens } from './output-speed.ts'
import type { AiToolInfo } from './stream.ts'

export type SubagentPanelSource = 'delegated' | 'native' | 'tool'

export type SubagentPanelStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface SubagentPanelTurn {
  libraryId?: string
  askedAt?: number
  answeredAt?: number
  workMs?: number
  model?: string
  tools?: readonly AiToolInfo[]
  subagents?: readonly AiSubagentInfo[]
}

export interface SubagentPanelLive {
  startedAt?: number
  model?: string
  tools?: readonly AiToolInfo[]
  subagents?: readonly AiSubagentInfo[]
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

const NAME_MAX = 120
const MODEL_MAX = 160
const ARGS_MAX = 20_000
const RESULT_MAX = 50_000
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
  if (typeof value !== 'string') return ''
  const clean = value
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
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

function turnFinishedAt(turn: SubagentPanelTurn): number | undefined {
  const answered = finiteTime(turn.answeredAt)
  if (answered !== undefined) return answered
  const asked = finiteTime(turn.askedAt)
  const workMs = finiteTime(turn.workMs)
  return asked !== undefined && workMs !== undefined ? asked + workMs : undefined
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
    startedAt?: number
    completedAt?: number
    durationMs?: number
    result: string
    error: string
    task: string
  },
): SubagentPanelRow {
  return {
    key: `${source}:${item.id}`,
    source,
    id: item.id,
    name: oneLine(item.name || item.id, NAME_MAX) || item.id,
    status: item.status,
    model: oneLine(options.model, MODEL_MAX),
    result: clipBody(options.result, RESULT_MAX),
    error: clipBody(options.error, ERROR_MAX).trim(),
    task: clipBody(options.task, ARGS_MAX),
    ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
    ...(options.completedAt !== undefined ? { completedAt: options.completedAt } : {}),
    ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
    canStop: false,
    continuationMode: 'local',
  }
}

function toolFallbackRows(
  tools: readonly AiToolInfo[] | undefined,
  options: {
    model: string
    startedAt?: number
    completedAt?: number
  },
): SubagentPanelRow[] {
  const rows: SubagentPanelRow[] = []
  for (const tool of tools ?? []) {
    if (!tool || typeof tool.id !== 'string' || tool.id.trim() === '') continue
    if (!isSubagentToolRecord(tool.name, tool.args)) continue
    const status = toolStatus(tool.status)
    const output = clipBody(tool.output, RESULT_MAX).trim()
    const error = status === 'failed' || status === 'cancelled'
      ? (output !== '' ? output : oneLine(`${tool.name} failed`, ERROR_MAX))
      : ''
    const result = status === 'failed' || status === 'cancelled' ? '' : output
    const ms = finiteTime(tool.ms)
    rows.push(nativeRow({
      id: idClip(tool.id.trim()),
      name: toolName(tool),
      status,
      text: '',
    }, 'tool', {
      model: toolModel(tool, options.model),
      ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
      ...(status === 'running' ? {} : (
        options.completedAt !== undefined ? { completedAt: options.completedAt } : {}
      )),
      ...(ms !== undefined ? { durationMs: ms } : {}),
      result,
      error,
      task: clipBody(tool.args, ARGS_MAX).trim(),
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
    rows.set(row.key, {
      row,
      order: prev ? Math.max(prev.order, order) : order,
      time: Math.max(prev?.time ?? 0, time),
    })
  }

  for (const task of input.delegatedTasks ?? []) {
    if (!task || typeof task.taskId !== 'string' || task.taskId.trim() === '') continue
    put(delegatedRow(task))
  }

  for (const turn of input.turns) {
    if (!turn || !safeTurnLibraryVisible(turn, libraryId)) continue
    const model = oneLine(turn.model ?? '', MODEL_MAX)
    const askedAt = finiteTime(turn.askedAt)
    const finishedAt = turnFinishedAt(turn)
    const subagents = normalizeAiSubagents(turn.subagents)
    for (const item of subagents) {
      const terminal = item.status !== 'running'
      put(nativeRow(item, 'native', {
        model,
        ...(askedAt !== undefined ? { startedAt: askedAt } : {}),
        ...(terminal && finishedAt !== undefined ? { completedAt: finishedAt } : {}),
        result: item.text,
        error: item.error ?? '',
        task: '',
      }))
    }
    // OpenCode 等仅留下 subagent 工具成功记录、无独立子代理事件的轮次：按工具记录补一行；
    // 已有原生子代理事件时不重复造行。
    if (subagents.length === 0) {
      for (const row of toolFallbackRows(turn.tools, {
        model,
        ...(askedAt !== undefined ? { startedAt: askedAt } : {}),
        ...(finishedAt !== undefined ? { completedAt: finishedAt } : {}),
      })) put(row)
    }
  }

  const live = input.live
  if (live) {
    const model = oneLine(live.model ?? '', MODEL_MAX)
    const startedAt = finiteTime(live.startedAt)
    const subagents = normalizeAiSubagents(live.subagents)
    for (const item of subagents) {
      put(nativeRow(item, 'native', {
        model,
        ...(startedAt !== undefined ? { startedAt } : {}),
        result: item.text,
        error: item.error ?? '',
        task: '',
      }))
    }
    if (subagents.length === 0) {
      for (const row of toolFallbackRows(live.tools, {
        model,
        ...(startedAt !== undefined ? { startedAt } : {}),
      })) put(row)
    }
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
