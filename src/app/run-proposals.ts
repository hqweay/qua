/**
 * **外部运行提案的待确认队列**：机器接口只提交意图，不写库；这里把纯判据
 * `planRunProposal` 的快照挂成一条 pending，并交给界面审阅。确认/放弃都回到用户手里。
 *
 * pending 只住当前运行窗口的内存（引用块 id，不进跨库设备态）；确认前刷新/关窗即丢，库零变化。
 */
import type { ApiCommandReply, ApiProposeRunResult } from '../core/api/types.ts'
import type { KbClient } from '../core/kb/types.ts'
import { planRunProposal, type RunProposal, type RunProposalRefusalReason } from '../core/automation/proposal.ts'
import { uuidv7Hex } from '../core/model/ids.ts'

export interface RunProposalReview {
  runId: string
  proposal: RunProposal
  /** 用户点头：先把 pending 摘掉再执行（同一份只执行一次） */
  confirm: () => void
  /** 关框/取消/被新审阅替换：只摘 pending，库零变化 */
  cancel: () => void
}

export interface RunProposalInboxDeps {
  kb: Pick<KbClient, 'get' | 'matchesSpec'>
  today: () => string
  /** 交给用户面；界面关闭（Esc/背板/另一条审阅顶掉）必须调 `cancel` */
  present: (review: RunProposalReview) => void
  /** 确认后以用户动作执行；返回是否执行成功（失败提示由执行方说） */
  execute: (proposal: RunProposal) => boolean
}

export interface RunProposalInbox {
  propose(automationId: string, targetIds: readonly string[]): ApiCommandReply<ApiProposeRunResult>
  /** 当前还没确认/放弃的 runId（诊断与测试用；不是第二份状态） */
  pendingIds(): string[]
}

const refusalReply = (reason: RunProposalRefusalReason): ApiCommandReply<ApiProposeRunResult> => ({
  ok: false,
  error: { code: reason, message: `cannot propose run: ${reason}` },
})

export function createRunProposalInbox(deps: RunProposalInboxDeps): RunProposalInbox {
  const pending = new Map<string, RunProposal>()
  const propose = (automationId: string, targetIds: readonly string[]): ApiCommandReply<ApiProposeRunResult> => {
    const plan = planRunProposal(deps.kb, automationId, targetIds, { today: deps.today() })
    if (!plan.ok) return refusalReply(plan.reason)
    const proposal = plan.proposal
    const runId = uuidv7Hex()
    pending.set(runId, proposal)
    deps.present({
      runId,
      proposal,
      confirm: () => {
        // delete 返回 false ＝ 已由取消/替换摘掉（或已确认过）：同一份只执行一次
        if (!pending.delete(runId)) return
        deps.execute(proposal)
      },
      cancel: () => {
        pending.delete(runId)
      },
    })
    return {
      ok: true,
      runId,
      automationId: proposal.automationId,
      name: proposal.name,
      targetIds: proposal.items.map((item) => item.targetId),
      stepCount: proposal.items.reduce((n, item) => n + item.steps.length, 0),
    }
  }
  return { propose, pendingIds: () => [...pending.keys()] }
}
