/**
 * **自动化的命令面板投影**：带手动触发的自动化 ⇒ 一条可从面板调用的动态命令。
 *
 * 投影是**派生的，不是第二张命令表**：命令面 ＝ 静态声明 ＋ 这里的规则投影。
 * 投影条目的 id 是 `automation/<块id>`——它**不进** `CommandDecl`（声明表是构建期
 * 的封闭集合），也不带 `automation` 准入标记 ⇒ 步骤引用它天然被拒（防递归）。
 *
 * 面板里的形态判据（与 runner 的 guards 共用一份）：
 *   · 事件-only（没有手动触发）的**不列**（面板里对它没有可做的动作；它们在「目录 · 自动化」）；
 *   · 停用／条件不满足／没有步骤／目标不适用 ⇒ **灰掉并说明**（不是隐藏——发现性靠它；
 *     新建的自动化默认停用，刚建完去面板找它是最常见的路）；
 *   · 定义读不出来 ⇒ 灰掉（修复面：跳到那一块）。
 */
import type { Block } from '../model/model.ts'
import type { QuerySpec } from '../query/query.ts'
import { automationIcon, automationName, firstMatchingBranch, readAutomation, type AutomationBranch } from './automation.ts'
import { explicitTargetsGuards, manualRunGuards, matchesAutomationWhen, type AutomationBlockReason } from './run.ts'

export interface AutomationEntry {
  /** 投影命令 id：`automation/<块id>` */
  id: string
  /** 自动化块的块 id（运行目标定位与「跳转修复」都用它） */
  automationId: string
  /** 规则名（＝自动化块正文投影） */
  title: string
  /** 身份图标（缺省 ⚡） */
  icon: string
  runnable: boolean
  /** 不能跑的原因（灰态说明；runnable ⇒ 缺省） */
  reason?: AutomationBlockReason
}

/** 自动化投影需要的读面（`automations` 是派生列表，不是扫森林） */
export interface ProjectionKb {
  automations(): readonly Block[]
  get(id: string): Block | undefined
  matchesSpec(spec: QuerySpec, block: Block, opts?: { today?: string }): boolean
}

/**
 * 当前块上**可用的手动自动化**投影。
 *
 * `targetId` 是手动链的目标（面板运行＝当前块）；没有当前块（记录面）⇒ 全部灰成
 * `noTarget`——规则还在、可见性还在，只是这一面没有可作用的对象。
 */
export function projectManualAutomations(
  kb: ProjectionKb,
  targetId: string | undefined,
  targetIds?: readonly string[],
  /** 调用时刻活动编辑器的光标块；文本动作只有它和目标同一块时才可跑 */
  caretBlockId?: string,
  /** 条件语言 `{today}` 的基准日（调用方注入；缺省 ⇒ 含 today 的分支不命中，不猜） */
  today?: string,
): AutomationEntry[] {
  const out: AutomationEntry[] = []
  for (const b of kb.automations()) {
    const def = readAutomation(b)
    // 坏形状：灰掉并说明（可跳转）——不列会让用户以为规则丢了
    if (!def) {
      out.push({
        id: `automation/${b.id}`,
        automationId: b.id,
        title: automationName(b) || b.id,
        icon: automationIcon(b),
        runnable: false,
        reason: 'broken',
      })
      continue
    }
    // 事件-only 不列（面板里没有可做的动作）；停用**不在这里跳**——交给 guards 灰成 `disabled`
    if (!def.triggers.some((tr) => tr === 'manual')) continue
    // 多选面：目标集已由 selectedRootIds 去重父子，逐块选分支判可跑（when 不 gate 目标）
    const multi = targetIds !== undefined && targetIds.length > 1
    const g = multi
      ? explicitTargetsGuards(def, b.id, targetIds!, (id) => kb.get(id), (when, tb) =>
          matchesAutomationWhen(kb, when, tb, { ...(today !== undefined ? { today } : {}) }),
        )
      : manualRunGuards(
          def,
          selectBranch(kb, def.branches, targetId, today),
          b.id,
          targetId,
          caretBlockId === undefined ? null : { blockId: caretBlockId },
        )
    out.push({
      id: `automation/${b.id}`,
      automationId: b.id,
      title: automationName(b) || b.id,
      icon: automationIcon(b),
      runnable: g.ok,
      ...(g.reason !== undefined ? { reason: g.reason } : {}),
    })
  }
  return out
}

/** 选分支：条件对目标现算，与引擎同一份 `matchesSpec`（缺省口径） */
function selectBranch(
  kb: ProjectionKb,
  branches: readonly AutomationBranch[],
  targetId: string | undefined,
  today: string | undefined,
): AutomationBranch | undefined {
  if (targetId === undefined) return undefined
  const target = kb.get(targetId)
  if (!target) return undefined
  return firstMatchingBranch(branches, (when) =>
    matchesAutomationWhen(kb, when, target, { ...(today !== undefined ? { today } : {}) }),
  )
}
