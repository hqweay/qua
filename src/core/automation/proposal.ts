/**
 * **外部运行提案的纯判据层**：只读、零写入，把「这条规则对这几块准备做什么」定格成
 * 一份可审阅快照。确认执行与撤销归 app 层；这里不碰事务与 UI。
 *
 * 冻结的是**已选分支的步骤副本**：确认时即使规则定义被改，审阅过的仍是同一批步骤；
 * 目标与分支下标留在条目上，供确认时复核目标/规则是否还活着。
 */
import { isAutomationBlock, isDeleted } from '../model/model.ts'
import type { KbClient } from '../kb/types.ts'
import {
  automationName,
  firstMatchingBranch,
  hasManualTrigger,
  readAutomation,
  type AutomationStep,
} from './automation.ts'
import { branchNeedsCaret, matchesAutomationWhen, type AutomationBlockReason } from './run.ts'

/** 提案拒绝原因：`AutomationBlockReason` 中这条入口真的会给出的那几档，外加未知规则 */
export type RunProposalRefusalReason =
  | 'unknown-automation'
  | Extract<
      AutomationBlockReason,
      'broken' | 'disabled' | 'noManual' | 'selfTarget' | 'noTarget' | 'whenFailed' | 'aiNeedsReview' | 'noSteps' | 'needsCaret'
    >

export interface RunProposalItem {
  targetId: string
  /** 被选中分支在定义里的下标（确认时复核同一条分支仍可跑） */
  branchIndex: number
  /** 步骤副本（深拷）：之后的定义编辑改不到已审阅的这份 */
  steps: AutomationStep[]
}

export interface RunProposal {
  automationId: string
  name: string
  items: RunProposalItem[]
}

export type RunProposalPlan =
  | { ok: true; proposal: RunProposal }
  | { ok: false; reason: RunProposalRefusalReason }

/**
 * 显式目标集的提案。多目标按各自命中的分支冻结；任何一个目标不可跑都拒整份
 * （不做半个提案——审阅面里的「会做什么」必须逐项可兑现）。
 */
export function planRunProposal(
  kb: Pick<KbClient, 'get' | 'matchesSpec'>,
  automationId: string,
  targetIds: readonly string[],
  opts: { today?: string } = {},
): RunProposalPlan {
  const auto = kb.get(automationId)
  if (!auto || isDeleted(auto) || !isAutomationBlock(auto)) return { ok: false, reason: 'unknown-automation' }
  const def = readAutomation(auto)
  if (!def) return { ok: false, reason: 'broken' }
  if (!def.enabled) return { ok: false, reason: 'disabled' }
  if (!hasManualTrigger(def)) return { ok: false, reason: 'noManual' }

  const ids = [...new Set(targetIds)]
  if (ids.length === 0) return { ok: false, reason: 'noTarget' }

  const whenOpts = opts.today === undefined ? undefined : { today: opts.today }
  const items: RunProposalItem[] = []
  for (const id of ids) {
    if (id === automationId) return { ok: false, reason: 'selfTarget' }
    const target = kb.get(id)
    if (!target || isDeleted(target)) return { ok: false, reason: 'noTarget' }
    const branch = firstMatchingBranch(def.branches, (when) => matchesAutomationWhen(kb, when, target, whenOpts))
    if (!branch) return { ok: false, reason: 'whenFailed' }
    // AI 分支的动作是「问模型出步骤」：没有固定步骤可冻结，走专门的配方审阅入口
    if (branch.recipeId !== undefined) return { ok: false, reason: 'aiNeedsReview' }
    if (branch.steps.length === 0) return { ok: false, reason: 'noSteps' }
    // 文本动作要光标；外部请求没有光标上下文
    if (branchNeedsCaret(branch)) return { ok: false, reason: 'needsCaret' }
    items.push({
      targetId: id,
      branchIndex: def.branches.indexOf(branch),
      steps: structuredClone(branch.steps),
    })
  }
  return { ok: true, proposal: { automationId, name: automationName(auto), items } }
}
