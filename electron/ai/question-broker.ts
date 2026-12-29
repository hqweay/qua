/**
 * 主进程提问挂起表（qua_ask_user）：绑定 sender/run token、超时、回答校验与取消收口。
 *
 * 不直接依赖 Electron：发送通道由装配层注入，便于单测超时/取消/错 sender/非法回答而不挂死。
 */
import {
  normalizeAiQuestionResponse,
  type AiQuestionOutcome,
  type AiQuestionReason,
  type AiQuestionRequest,
} from '../../src/core/ai/question.ts'

export const QUESTION_TIMEOUT_DEFAULT_MS = 180_000

export interface QuestionBrokerDeps {
  timeoutMs: number
  /** 把提问卡发到渲染层；sender 不在/不存活返回 false，调用方收到 unavailable 而不是挂起 */
  sendQuestion: (
    senderId: number,
    payload: { id: string; runId: string; questions: AiQuestionRequest['questions'] },
  ) => boolean
  /** 主进程侧超时/取消后告知渲染层把仍 pending 的卡片落为终态 */
  sendResolved: (
    senderId: number,
    payload: { id: string; status: 'expired' | 'cancelled'; reason: AiQuestionReason },
  ) => void
}

interface PendingQuestion {
  id: string
  senderId: number
  token: string
  runId: string
  request: AiQuestionRequest
  resolve: (outcome: AiQuestionOutcome) => void
  timer: ReturnType<typeof setTimeout>
}

export interface QuestionBroker {
  ask: (input: {
    senderId: number
    token: string
    runId: string
    request: AiQuestionRequest
    signal?: AbortSignal
  }) => Promise<AiQuestionOutcome>
  respond: (senderId: number, id: string, raw: unknown) => boolean
  settle: (
    predicate: (entry: { senderId: number; token: string; runId: string }) => boolean,
    reason: AiQuestionReason,
  ) => void
  pendingCount: () => number
}

export function createQuestionBroker(deps: QuestionBrokerDeps): QuestionBroker {
  const pending = new Map<string, PendingQuestion>()
  let seq = 0
  const timeoutMs = Math.max(1, Math.floor(deps.timeoutMs))

  const finish = (entry: PendingQuestion, outcome: AiQuestionOutcome): void => {
    pending.delete(entry.id)
    clearTimeout(entry.timer)
    entry.resolve(outcome)
  }

  const notifyResolved = (
    entry: PendingQuestion,
    status: 'expired' | 'cancelled',
    reason: AiQuestionReason,
  ): void => {
    try {
      deps.sendResolved(entry.senderId, { id: entry.id, status, reason })
    } catch {
      /* 渲染层关闭中，通知失败不拖住主进程 resolve */
    }
  }

  return {
    ask(input) {
      if (input.signal?.aborted) return Promise.resolve({ status: 'cancelled', reason: 'stopped' })
      const id = `question-${Date.now().toString(36)}-${(++seq).toString(36)}`
      if (input.runId === '') {
        return Promise.resolve({ status: 'unavailable', message: 'qua_ask_user requires an active chat run' })
      }
      return new Promise<AiQuestionOutcome>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pending.get(id)
          if (!entry) return
          notifyResolved(entry, 'expired', 'timeout')
          finish(entry, { status: 'cancelled', reason: 'timeout' })
        }, timeoutMs)
        timer.unref?.()
        const abort = (): void => {
          const entry = pending.get(id)
          if (!entry) return
          notifyResolved(entry, 'cancelled', 'stopped')
          finish(entry, { status: 'cancelled', reason: 'stopped' })
        }
        const entry: PendingQuestion = {
          id,
          senderId: input.senderId,
          token: input.token,
          runId: input.runId,
          request: input.request,
          resolve: outcome => {
            input.signal?.removeEventListener('abort', abort)
            resolve(outcome)
          },
          timer,
        }
        // 先登记再发送：渲染层可能同步回包（单测/同进程假渲染层），不能丢回答。
        pending.set(id, entry)
        input.signal?.addEventListener('abort', abort, { once: true })
        let delivered = false
        try {
          delivered = deps.sendQuestion(input.senderId, {
            id,
            runId: input.runId,
            questions: input.request.questions,
          })
        } catch {
          delivered = false
        }
        if (!delivered && pending.has(id)) {
          finish(entry, { status: 'unavailable', message: 'Qua window is not available to answer questions' })
        }
      })
    },
    respond(senderId, id, raw) {
      const entry = pending.get(id)
      if (!entry || entry.senderId !== senderId) return false
      const parsed = normalizeAiQuestionResponse(raw, entry.request.questions)
      if (!parsed.ok) return false
      finish(entry, parsed.value)
      return true
    },
    settle(predicate, reason) {
      for (const entry of [...pending.values()]) {
        if (!predicate({ senderId: entry.senderId, token: entry.token, runId: entry.runId })) continue
        notifyResolved(entry, 'cancelled', reason)
        finish(entry, { status: 'cancelled', reason })
      }
    },
    pendingCount: () => pending.size,
  }
}
