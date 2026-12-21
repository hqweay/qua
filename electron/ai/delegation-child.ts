/**
 * 应用内委派子任务执行（Electron 主进程）。
 *
 * 子任务只走父请求的本地 Agent 路由（OpenCode 内置 Agent 或受信 ACP 实例），
 * 不静默回落到 HTTP：委派只在本地 Agent 配置上开放，缺路由就是坏目标，
 * 回落 HTTP 会把配置错误伪装成「端点回的内容认不出」。
 */
import { isCliAgentId } from '../../src/core/ai/config.ts'
import {
  runAcpAgentChat, runAgentChat,
  type AcpChatRequest, type AgentChatRequest, type AgentHostOps,
} from '../../src/core/ai/agents.ts'
import type { AcpRegistryInstance } from '../../src/core/ai/acp-registry.ts'
import {
  childDelegationMcpScope,
  type DelegatedTaskRecord,
} from '../../src/core/ai/delegation.ts'
import type { DelegatedTaskRunResult } from './delegation.ts'

export const CHILD_DELEGATED_SYSTEM_PROMPT =
  'Act as the delegated sub-agent for this task. You have no parent conversation history and cannot delegate further. Complete the task with the tools available, then return a concise final answer.'

export interface DelegatedChildDeps {
  apiPort: number
  mintChildToken?: (input: {
    scope: 'read' | 'write'
    senderId: number
    runId: string
    libraryId: string
    sessionId: string
  }) => string | null
  releaseChildToken?: (token: string) => void
  resolveAcpInstance: (id: string) => AcpRegistryInstance | null
  runAcpAgentChat: typeof runAcpAgentChat
  runAgentChat: typeof runAgentChat
  budgetKeyFor: (senderId: number, runId: string) => string | undefined
  createOps: () => AgentHostOps
}

export async function runDelegatedChildTask(
  deps: DelegatedChildDeps,
  task: DelegatedTaskRecord,
  context: { signal: AbortSignal; target: DelegatedTaskRecord['target'] },
): Promise<DelegatedTaskRunResult> {
  const { target, signal } = context
  const senderId = task.owner.senderId ?? 0
  const childRunId = `delegated-${task.id}`
  const isAcp = target.acpInstanceId !== undefined
  if (!isAcp && target.agent === undefined) return { ok: false, reason: 'bad-args' }
  if (!isAcp && !isCliAgentId(target.agent)) return { ok: false, reason: 'bad-args' }
  const acpInstance = isAcp ? deps.resolveAcpInstance(target.acpInstanceId!) : null
  if (isAcp && !acpInstance) return { ok: false, reason: 'no-config' }
  const childToken = deps.mintChildToken?.({
    scope: childDelegationMcpScope(target),
    senderId,
    runId: childRunId,
    libraryId: task.owner.libraryId,
    sessionId: task.owner.sessionId,
  }) ?? null
  const budgetKey = deps.budgetKeyFor(senderId, childRunId)
  const mcp = childToken === null
    ? undefined
    : { url: `http://127.0.0.1:${deps.apiPort}/mcp`, token: childToken }
  const ops = deps.createOps()
  try {
    if (acpInstance !== null) {
      const request: AcpChatRequest = {
        instance: acpInstance,
        model: target.model,
        system: CHILD_DELEGATED_SYSTEM_PROMPT,
        user: task.task,
        ...(target.mode !== undefined ? { mode: target.mode } : {}),
        ...(target.reasoning !== undefined ? { reasoning: target.reasoning } : {}),
        ...(mcp !== undefined ? { mcp } : {}),
        ...(budgetKey !== undefined ? { budgetKey } : {}),
        signal,
      }
      const result = await deps.runAcpAgentChat(request, ops)
      return result.ok
        ? { ok: true, text: result.text, ...(result.usage ? { usage: result.usage } : {}) }
        : { ok: false, reason: result.reason }
    }
    if (!isCliAgentId(target.agent)) return { ok: false, reason: 'bad-args' }
    const request: AgentChatRequest = {
      agent: target.agent,
      configId: target.configId,
      ...(target.command !== undefined ? { command: target.command } : {}),
      model: target.model,
      system: CHILD_DELEGATED_SYSTEM_PROMPT,
      user: task.task,
      ...(target.reasoning !== undefined ? { reasoning: target.reasoning } : {}),
      ...(mcp !== undefined ? { mcp } : {}),
      ...(budgetKey !== undefined ? { budgetKey } : {}),
      signal,
    }
    const result = await deps.runAgentChat(request, ops)
    return result.ok
      ? { ok: true, text: result.text, ...(result.usage ? { usage: result.usage } : {}) }
      : { ok: false, reason: result.reason }
  } finally {
    if (childToken !== null) deps.releaseChildToken?.(childToken)
  }
}
