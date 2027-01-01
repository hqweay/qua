/**
 * 自动化域的命令实现：创建（物化顶层）、手动运行（真原子）、启停与定义写回。
 *
 * 分工：core 的 runner（`core/automation/run.ts`）只认事务与步骤；
 * 这一层负责「当前块是谁」（手动链目标）、按目标选分支、重画与 toast——
 * 与属性/视图命令同一条分工（core 判据，app 收尾）。
 *
 * ⚠️ runner 的每一笔写都走**装配层的事务入口**（`tx`）：那是 op 进落盘队列、
 *    撤销记账、按 changes 重画的唯一通道——绕过它（裸 `kb.tx`）的写内存里看得见、
 *    盘上没有，重开就丢。
 */
import { choicesOf, cycleRefusal, isAutomationBlock, isPropDefBlock, isAutomationDef, todayISO, type Block, type QuerySpec } from '../../core/index.ts'
import type { Op } from '../../core/kb/types.ts'
import type { Tx as KbTx } from '../../core/kb/types.ts'
import {
  automationName,
  canonicalAutomation,
  firstMatchingBranch,
  isClickTrigger,
  mkAutomationBlock,
  readAutomation,
  type AutomationBranch,
  type AutomationDef,
} from '../../core/automation/automation.ts'
import { clickRuleConflict, clickRuleFor } from '../../core/automation/click.ts'
import { validateTriggerQuery } from '../../core/automation/trigger-query.ts'
import {
  batchRunGuards,
  clickRunGuards,
  explicitTargetsGuards,
  manualRunGuards,
  matchesAutomationWhen,
  moveIdentityConstraint,
  runAutomationSteps,
  runStepsInTx,
  stepContextOf,
  targetWhens,
  type AutomationGuards,
  type AutomationKb,
  type CaretSnapshot,
  type StepRunInputs,
} from '../../core/automation/run.ts'
import type { ClipboardText } from '../../core/infra/clipboard-payload.ts'
import {
  TextTemplateError,
  textTemplateIssue,
  textTemplateNeedsClipboard,
  type TextTemplateFailure,
} from '../../core/automation/text-template.ts'
import {
  planRunProposal,
  type RunProposal,
  type RunProposalRefusalReason,
} from '../../core/automation/proposal.ts'
import { t } from '../../core/infra/msg.ts'
import { EXTRACT_TODOS_RECIPE_ID } from '../../core/ai/recipe.ts'
import { tagActionOf } from '../../core/automation/tag-actions.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import type { Prefs, TagPin } from '../../core/storage/prefs.ts'

/** 新建自动化的出生定义：手动触发、**默认停用**（分享来的规则不自觉生效）、空步骤 */
export function freshAutomationDef(): { enabled: false; triggers: ['manual']; branches: [{ steps: [] }] } {
  return { enabled: false, triggers: ['manual'], branches: [{ steps: [] }] }
}

export interface AutomationDeps {
  tagActions?: {
    prefs: () => Pick<Prefs, 'tagPins' | 'aiRecipes'>
    changed: (tagId: string) => void
  }
  /** 读门面（`automations`／`get`／`matchesSpec`／`query` 都是 guards 与批量目标要的窄口） */
  kb: Omit<AutomationKb, 'tx'> & {
    automations(): readonly Block[]
    query(spec: QuerySpec, opts?: { excludeIds?: readonly string[]; today?: string }): readonly { blockId: string }[]
  }
  /**
   * 事务入口（装配层 runTx）：core runner 在这里开**一笔**事务包住全部步骤（真原子）；
   * op 进落盘队列、撤销记账（一次运行＝一步撤销）、按 changes 重画都由它收。
   */
  tx: <R>(fn: (tx: KbTx) => R, opts?: { repaint?: boolean }) => { ops: readonly Op[]; result: R }
  /** 批量的撤销分组（整批一步撤销；每块仍是独立事务，失败互不牵连） */
  runGroup: <T>(fn: () => T) => T
  /** 重画一批块所在的行（目标块的样子变了） */
  repaintBlocks: (ids: readonly string[]) => void
  /** 新建后跳到那一块（作者的下一站就是写定义） */
  openBlock: (blockId: string) => void
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /**
   * 分支交给 AI：打开提案审阅（手动运行本身就是显式授权，不再弹事件确认）。
   * 必填：不能跑 AI 分支的宿主也不许退回跑可能残留的固定步骤。
   */
  proposeAiRecipe: (recipeId: string, targetIds: readonly string[]) => void
  /**
   * 打字那一刻的输入快照：活动编辑器的光标/选区、store 修订号、时钟。
   * 缺省 ⇒ 没有光标上下文（文本动作会被 guards 拒掉，不影响事件-only 规则）。
   */
  snapshot?: () => AutomationRunSnapshot
  /** 读**原始**系统剪贴板（不走「粘贴为块」的引用改写）；只在模板含 clipboard 时调 */
  readClipboardText?: () => Promise<ClipboardText>
  /** 区间引用的锚文本（模板里 `((annoId))` 的显示）；缺省 ⇒ 保留字面 */
  annoQuote?: (id: string) => string | undefined
  /** 运行成功后把光标交给那一台编辑器（缺省＝不落光标） */
  placeCaret?: (blockId: string, offset: number) => void
}

/** 光标快照 + 触发那一刻选中的文字（`{{selection}}` 的冻结值） */
export interface AutomationCaretSnapshot extends CaretSnapshot {
  selectionText: string
}

export interface AutomationRunSnapshot {
  caret: AutomationCaretSnapshot | null
  /** 读剪贴板的 await 结束后用它判「期间有没有人写」 */
  revision: number
  /** 触发那一刻的时钟：模板里的 now 不等异步读 */
  nowMs: number
  /** 这一屏是不是文档呈现（模板新块的缺省行样式随它） */
  document: boolean
}

export interface AutomationRunInputs extends StepRunInputs {
  nowMs: number
}

export function automationCommands(d: AutomationDeps) {
  /** runner 的窄口：读面转发读门面，事务走装配层入口（op／撤销都不漏） */
  const runnerKb: AutomationKb = {
    get: (id) => d.kb.get(id),
    matchesSpec: (spec, block, opts) => d.kb.matchesSpec(spec, block, opts),
    propDefs: () => d.kb.propDefs(),
    findTag: (name) => d.kb.findTag(name),
    resolveAlias: (name) => d.kb.resolveAlias(name),
    roots: () => d.kb.roots(),
    pathOf: (id) => d.kb.pathOf(id),
    tx: (fn) => d.tx(fn),
    ...(d.annoQuote ? { annoQuote: (id: string) => d.annoQuote!(id) } : {}),
  }

  const setAutomationTagPin = (tagId: string, pin: TagPin | null): boolean => {
    if (!d.tagActions) return false
    const prefs = d.tagActions.prefs()
    if (pin && !tagActionOf(d.kb, prefs, tagId, pin)) return false
    if (sameValue(prefs.tagPins[tagId] ?? null, pin)) return false
    const next = { ...prefs.tagPins }
    if (pin) next[tagId] = pin
    else delete next[tagId]
    prefs.tagPins = next
    d.tagActions.changed(tagId)
    return true
  }

  /**
   * 建一条自动化（**身份块物化顶层**，与属性定义块同一条落点口径——位置对身份
   * 不承载信息，树操作会把住在子树里的身份块当货物搬走）。
   */
  const createAutomation = (name: string, tagId?: string): string => {
    const def: AutomationDef = freshAutomationDef()
    let label = name.trim()
    if (tagId !== undefined) {
      if (!d.tagActions) return ''
      const action = tagActionOf(d.kb, d.tagActions.prefs(), tagId, { recipeId: EXTRACT_TODOS_RECIPE_ID })
      if (!action) return ''
      def.branches[0]!.recipeId = action.recipeId
      label ||= action.title
    }
    label ||= t('ui.automation.untitled')
    const block = mkAutomationBlock({ name: label, def, icon: 'lucide:zap' })
    d.tx((tx) => {
      tx.insert(block, null, d.kb.roots().length)
    })
    if (tagId !== undefined && !d.tagActions?.prefs().tagPins[tagId]) setAutomationTagPin(tagId, { automationId: block.id })
    d.openBlock(block.id)
    d.toast(t('ui.automation.created', { name: label }))
    return block.id
  }

  /** 模板问题说人话（保存闸与运行失败共用这一份映射） */
  const toastTemplateIssue = (issue: TextTemplateFailure): void => {
    switch (issue.code) {
      case 'empty':
        d.toast(t('ui.automation.insertTextEmpty'), 'warn')
        return
      case 'unknown-token':
        d.toast(t('ui.automation.insertTextBadToken', { token: issue.token }), 'warn')
        return
      case 'bad-pattern':
      case 'unexpected-pattern':
        d.toast(t('ui.automation.insertTextBadPattern', { token: issue.token }), 'warn')
        return
      case 'unterminated':
      case 'empty-token':
        d.toast(t('ui.automation.insertTextBadTemplate'), 'warn')
        return
    }
  }

  const toastRunFailure = (e: unknown): void => {
    if (e instanceof TextTemplateError) {
      toastTemplateIssue(e.failure)
      return
    }
    const msg = e instanceof Error ? e.message : String(e)
    d.toast(t('ui.automation.runFailed', { message: msg }), 'warn')
  }

  /** 提案被拒（含确认前规则/目标变化）的提示：原因集合与 guards 同一份。 */
  const proposalRefusalText = (reason: RunProposalRefusalReason, name: string): string => {
    if (reason === 'unknown-automation') return t('ui.automation.proposal.gone')
    return t(`ui.automation.blocked.${reason}`, { name })
  }

  /** 读剪贴板期间光标/选区没动（位置是同一个，不是「还在某个块里」） */
  const sameCaret = (
    a: AutomationCaretSnapshot | null | undefined,
    b: AutomationCaretSnapshot | null | undefined,
  ): boolean => {
    if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null)
    return a.blockId === b.blockId && a.from === b.from && a.to === b.to
  }

  /**
   * 手动链的**唯一解析点**：块/定义 → 目标 → 按目标选分支 → guards。
   * 单入口与光标入口共用它，免得「面板能跑、键位不能」这类两套答案。
   */
  const resolveManualRun = (
    automationId: string,
    targetId: string | undefined,
    caret: { blockId: string } | null,
  ):
    | { block: Block; def: AutomationDef | null; target: string; branch: AutomationBranch | undefined; guard: AutomationGuards }
    | null => {
    const block = d.kb.get(automationId)
    if (!block || !isAutomationBlock(block)) return null
    const def = readAutomation(block)
    const target = targetId ?? ''
    const targetBlock = target === '' ? undefined : d.kb.get(target)
    const branch = firstMatchingBranch(def?.branches ?? [], (when) =>
      targetBlock ? matchesAutomationWhen(d.kb, when, targetBlock, { today: todayISO() }) : false,
    )
    return {
      block,
      def,
      target,
      branch,
      guard: manualRunGuards(def, branch, automationId, target || undefined, caret),
    }
  }

  /** 一次手动链的收尾：跑步骤、重画、把最终光标交回编辑器、说结果 */
  const executeAutomationRun = (
    block: Block,
    target: string,
    branch: AutomationBranch,
    inputs: AutomationRunInputs,
  ): boolean => {
    try {
      const r = runAutomationSteps(runnerKb, target, branch.steps, {
        lookup: d.kb,
        now: inputs.nowMs,
        ...(inputs.caret ? { caret: inputs.caret } : {}),
        ...(inputs.selectionText !== undefined ? { selectionText: inputs.selectionText } : {}),
        ...(inputs.clipboard ? { clipboard: inputs.clipboard } : {}),
        ...(inputs.document !== undefined ? { document: inputs.document } : {}),
      })
      if (!r) return false
      d.repaintBlocks([target])
      if (r.caret) d.placeCaret?.(r.caret.blockId, r.caret.to)
      d.toast(t('ui.automation.ran', { name: automationName(block), count: r.stepsRun }), 'ok')
      return true
    } catch (e) {
      toastRunFailure(e)
      return false
    }
  }

  /**
   * 手动运行（无光标路径）：目标＝调用方给（缺省当前块）。
   * 文本动作走 `runAutomationAtCaret`；这条保留给非文本步骤与既有调用面。
   */
  const runAutomation = (automationId: string, targetId?: string): boolean => {
    const resolved = resolveManualRun(automationId, targetId, null)
    if (!resolved) return false
    if (!resolved.def || !resolved.branch || !resolved.guard.ok) {
      d.toast(
        t(`ui.automation.blocked.${resolved.guard.reason ?? 'noManual'}`, { name: automationName(resolved.block) }),
        'warn',
      )
      return false
    }
    if (resolved.branch.recipeId !== undefined) {
      d.proposeAiRecipe(resolved.branch.recipeId, [resolved.target])
      return true
    }
    return executeAutomationRun(resolved.block, resolved.target, resolved.branch, { nowMs: Date.now() })
  }

  /**
   * 状态图标左键的唯一执行入口：无规则或未命中返回 false（调用方打开原取值菜单），
   * 真正运行（含 AI 提案与运行期失败提示）返回 true，避免把同一次点击再当菜单处理。
   */
  const runAutomationOnClick = (blockId: string, propId: string): boolean => {
    const targetBlock = d.kb.get(blockId)
    const propDef = d.kb.get(propId)
    if (!targetBlock || !propDef || !isPropDefBlock(propDef)) return false
    const lookup = clickRuleFor(d.kb.automations(), propId)
    if (lookup.kind === 'none') return false
    if (lookup.kind === 'conflict') {
      d.toast(t('ui.automation.clickConflictMultiple'), 'warn')
      return false
    }
    const ruleBlock = d.kb.get(lookup.rule.ruleId)
    if (!ruleBlock) return false
    const def = lookup.rule.def
    const branch = firstMatchingBranch(def.branches, (when) =>
      matchesAutomationWhen(d.kb, when, targetBlock, { today: todayISO() }),
    )
    const guard = clickRunGuards(def, branch, lookup.rule.ruleId, blockId, propId)
    if (!branch || !guard.ok) return false
    if (branch.recipeId !== undefined) {
      d.proposeAiRecipe(branch.recipeId, [blockId])
      return true
    }
    executeAutomationRun(ruleBlock, blockId, branch, { nowMs: Date.now() })
    return true
  }

  /**
   * 手动运行（光标路径）：面板/键位/块菜单都从这里进。
   *
   * 先定格输入包（now／光标／选区），只有选中分支真的含 `{{clipboard}}` 才读系统剪贴板；
   * 读回来再对一次光标与 store 修订号——期间用户动了光标或写了字，就放弃这一次，
   * 不按旧位置硬插。事务本身仍在读完之后同步跑，仍是「一次运行＝一步撤销」。
   */
  const runAutomationAtCaret = (automationId: string, targetId?: string): boolean => {
    const snapshot = d.snapshot?.()
    const snap: AutomationRunSnapshot = snapshot ?? { caret: null, revision: 0, nowMs: Date.now(), document: false }
    const target = targetId ?? snap.caret?.blockId
    const caret = snap.caret && target === snap.caret.blockId ? snap.caret : null
    const resolved = resolveManualRun(automationId, target, caret)
    if (!resolved) return false
    const branch = resolved.branch
    if (!resolved.def || !branch || !resolved.guard.ok) {
      d.toast(
        t(`ui.automation.blocked.${resolved.guard.reason ?? 'noManual'}`, { name: automationName(resolved.block) }),
        'warn',
      )
      return false
    }
    if (branch.recipeId !== undefined) {
      d.proposeAiRecipe(branch.recipeId, [resolved.target])
      return true
    }
    const inputs: AutomationRunInputs = {
      nowMs: snap.nowMs,
      document: snap.document,
      ...(caret ? { caret, selectionText: caret.selectionText } : {}),
    }
    const needsClipboard = branch.steps.some(
      (step) =>
        step.cmd === 'core.editor/insert-text' &&
        typeof step.args.text === 'string' &&
        textTemplateNeedsClipboard(step.args.text),
    )
    if (!needsClipboard) return executeAutomationRun(resolved.block, resolved.target, branch, inputs)
    const read = d.readClipboardText
    if (!read) {
      d.toast(t('ui.automation.clipboardUnavailable'), 'warn')
      return false
    }
    let pending: Promise<ClipboardText>
    try {
      pending = read()
    } catch {
      d.toast(t('err.clipboardReadFailed'), 'warn')
      return false
    }
    void pending
      .then(({ text, force }) => {
        const after = d.snapshot?.()
        if (!after || after.revision !== snap.revision || !sameCaret(after.caret, snap.caret)) {
          d.toast(t('ui.automation.caretMoved'), 'warn')
          return
        }
        executeAutomationRun(resolved.block, resolved.target, branch, { ...inputs, clipboard: { text, force } })
      })
      .catch(() => d.toast(t('err.clipboardReadFailed'), 'warn'))
    return true
  }
  /**
   * 显式目标集（多选）：目标由调用方点名（已按 `selectedRootIds()` 去重父子）。
   * 逐块按目标现选第一条命中的分支，`when` 只选分支不 gate 目标；整批共用一个撤销组。
   */
  const runAutomationTargets = (automationId: string, targetIds: readonly string[]): { ok: number; failed: number } | null => {
    const block = d.kb.get(automationId)
    if (!block || !isAutomationBlock(block)) return null
    const def = readAutomation(block)
    const g = explicitTargetsGuards(def, automationId, targetIds, (id) => d.kb.get(id), (when, tb) => matchesAutomationWhen(d.kb, when, tb, { today: todayISO() }))
    if (!def || !g.ok) {
      d.toast(t(`ui.automation.blocked.${g.reason ?? 'noManual'}`, { name: automationName(block) }), 'warn')
      return null
    }
    const ids = [...new Set(targetIds)].filter((id) => id !== automationId && d.kb.get(id) !== undefined)
    let ok = 0
    let failed = 0
    d.runGroup(() => {
      for (const id of ids) {
        const target = d.kb.get(id)!
        const branch = firstMatchingBranch(def.branches, (when) => matchesAutomationWhen(d.kb, when, target, { today: todayISO() }))
        if (!branch || branch.steps.length === 0) {
          failed++
          continue
        }
        try {
          if (runAutomationSteps(runnerKb, id, branch.steps, { lookup: d.kb })) ok++
          else failed++
        } catch {
          failed++
        }
      }
    })
    d.repaintBlocks(ids)
    d.toast(
      failed === 0
        ? t('ui.automation.batchRan', { name: automationName(block), count: ok })
        : t('ui.automation.batchPartial', { name: automationName(block), ok, failed }),
      failed === 0 ? 'ok' : 'warn',
    )
    return { ok, failed }
  }

  /** 启停开关（enabled 是定义的一部分：随库同步，一次撤销） */
  const toggleAutomation = (automationId: string, on?: boolean): boolean => {
    const block = d.kb.get(automationId)
    if (!block) return false
    const cur = readAutomation(block)
    if (!cur) return false
    const next = on ?? !cur.enabled
    if (next) {
      const conflict = clickRuleConflict(d.kb.automations(), automationId, { ...cur, enabled: true })
      if (conflict !== null) {
        d.toast(t('ui.automation.clickConflict', { name: automationName(block) }), 'warn')
        return false
      }
    }
    let changed = false
    // 只改身体读的 _automation：身体订阅 store 自己重画，行的 chrome 输入没变——
    // 整行 replaceWith 会把行头那颗折叠键摘下重挂，hover 淡入从头播（读作闪）
    d.tx((tx) => {
      tx.patch(automationId, (b) => {
        const now = readAutomation(b)
        if (!now || now.enabled === next) return
        b.props = { ...(b.props ?? {}), _automation: { ...now, enabled: next } }
        changed = true
      })
    }, { repaint: false })
    return changed
  }

  /**
   * **批量运行**（补收存量）：目标集是各条件分支命中集的并集，对每块按目标选中
   * 的分支各跑一遍。每块一笔独立事务——失败的跳过、不影响别的（§9.4 场景3 的
   * 执行模型）；整批共用一个撤销条目。没有条件分支就是全库，拒跑并说明。
   */
  const runAutomationBatch = (
    automationId: string,
    /** 调用方已解析好的全库目标集（选择器走 SQL 候选流解析）；缺省＝按内存工作集现查 */
    targetIds?: readonly string[],
  ): { ok: number; failed: number } | null => {
    const block = d.kb.get(automationId)
    if (!block || !isAutomationBlock(block)) return null
    const def = readAutomation(block)
    const g = batchRunGuards(def)
    if (!def || !g.ok) {
      d.toast(t(`ui.automation.blocked.${g.reason ?? 'noManual'}`, { name: automationName(block) }), 'warn')
      return null
    }
    // 目标集＝各条件分支命中集的并集：分支书写顺序优先，其次文档序；重复块只跑一次
    const seen = new Set<string>()
    const hits: string[] = []
    if (targetIds !== undefined) {
      for (const id of targetIds) {
        if (id === automationId || seen.has(id)) continue
        seen.add(id)
        hits.push(id)
      }
    } else {
      // 兜底：整库模式（工作集就是全库）或内部调用没给目标集时，仍按内存求值
      for (const b of targetWhens(def)) {
        for (const hit of d.kb.query({ where: b }, { excludeIds: [automationId], today: todayISO() })) {
          if (seen.has(hit.blockId)) continue
          seen.add(hit.blockId)
          hits.push(hit.blockId)
        }
      }
    }
    if (hits.length === 0) {
      d.toast(t('ui.automation.batchEmpty', { name: automationName(block) }), 'info')
      return { ok: 0, failed: 0 }
    }
    let ok = 0
    let failed = 0
    d.runGroup(() => {
      for (const id of hits) {
        try {
          const targetBlock = d.kb.get(id)
          if (!targetBlock) {
            failed++
            continue
          }
          const branch = firstMatchingBranch(def.branches, (when) => matchesAutomationWhen(d.kb, when, targetBlock, { today: todayISO() }))
          if (!branch) continue // 命中集过期：无分支选中就不写
          runAutomationSteps(runnerKb, id, branch.steps, { lookup: d.kb })
          ok++
        } catch {
          // 每块独立失败：跳过，不让一块的错拦住整批
          failed++
        }
      }
    })
    d.repaintBlocks(hits)
    d.toast(
      failed === 0
        ? t('ui.automation.batchRan', { name: automationName(block), count: ok })
        : t('ui.automation.batchPartial', { name: automationName(block), ok, failed }),
      failed === 0 ? 'ok' : 'warn',
    )
    return { ok, failed }
  }

  /**
   * **确认执行一份运行提案**：用户点头后的唯一收尾。
   * 先按当前库重算判据/分支，与提案冻结的下标不一致就拒绝（零写入）；
   * 一致则把全部目标的**已审阅步骤**包进一笔用户事务（失败整批回滚，成功一步撤销）。
   */
  const confirmRunProposal = (proposal: RunProposal): boolean => {
    const current = planRunProposal(d.kb, proposal.automationId, proposal.items.map((item) => item.targetId), {
      today: todayISO(),
    })
    if (!current.ok) {
      d.toast(proposalRefusalText(current.reason, proposal.name), 'warn')
      return false
    }
    const sameBranches =
      current.proposal.items.length === proposal.items.length &&
      current.proposal.items.every(
        (item, i) =>
          item.targetId === proposal.items[i]!.targetId && item.branchIndex === proposal.items[i]!.branchIndex,
      )
    if (!sameBranches) {
      d.toast(t('ui.automation.proposal.changed'), 'warn')
      return false
    }
    try {
      const nowMs = Date.now()
      // 输入包在进事务前逐目标定格（props 快照；步骤里引用 `{prop}` 不跨步现取）
      const contexts = proposal.items.map((item) => stepContextOf(runnerKb, item.targetId, nowMs))
      let stepsRun = 0
      d.tx((tx) => {
        for (let i = 0; i < proposal.items.length; i++) {
          const item = proposal.items[i]!
          stepsRun += runStepsInTx(runnerKb, tx, item.targetId, item.steps, contexts[i]!, d.kb)
        }
      })
      d.repaintBlocks(proposal.items.map((item) => item.targetId))
      d.toast(t('ui.automation.ran', { name: proposal.name, count: stepsRun }), 'ok')
      return true
    } catch (e) {
      toastRunFailure(e)
      return false
    }
  }

  /** 整份定义写回（块身体的编辑面落点；canonical 由调用方给，这里只收合法形状） */
  const setAutomationDef = (automationId: string, def: AutomationDef): boolean => {
    if (!d.kb.get(automationId)) return false
    // 文本动作要光标 ⇒ 只能手动触发。形状校验也会拒，但先把「为什么」说出来。
    const textStep = Array.isArray(def.branches) &&
      def.branches.some((b) => Array.isArray(b?.steps) && b.steps.some((s) => s?.cmd === 'core.editor/insert-text'))
    if (textStep && Array.isArray(def.triggers) && def.triggers.some((tr) => tr !== 'manual')) {
      d.toast(t('ui.automation.insertTextNeedManual'), 'warn')
      return false
    }
    if (!isAutomationDef(def)) return false
    for (const tr of def.triggers) {
      if (tr === 'manual' || isClickTrigger(tr)) continue
      const reason = validateTriggerQuery(tr.on, tr.query, tr.birth === true)
      if (reason) {
        d.toast(t('ui.automation.triggerQueryRejected', { reason }), 'warn')
        return false
      }
    }
    const conflict = clickRuleConflict(d.kb.automations(), automationId, def)
    if (conflict !== null) {
      const other = d.kb.get(conflict)
      d.toast(t('ui.automation.clickConflict', { name: other ? automationName(other) : conflict }), 'warn')
      return false
    }
    /**
     * **步骤参数的保存闸**：
     *   · 循环：多值／非 select-checkbox 的属性不能循环（空格放行，步骤刚加进来时参数不全）；
     *   · 插入文本：模板语法在保存时先验一遍，不让一条注定跑不起来的规则落库。
     */
    for (const step of def.branches.flatMap((b) => b.steps)) {
      // 读侧允许省略参数袋，写入时 canonicalAutomation 需要枚举它；未填的步骤用空对象。
      if (step.args === undefined) return false
      if (step.cmd === 'core.editor/insert-text' || step.cmd === 'core.tree/insert-template') {
        const text = step.args.text
        // 刚加进来的步骤参数还没填：放行（与其它步骤的「空格显示待选」同一条口径）；
        // 非字符串才是坏形状。
        if (text !== undefined && typeof text !== 'string') {
          d.toast(t('ui.automation.insertTextBadTemplate'), 'warn')
          return false
        }
        if (typeof text === 'string') {
          const issue = textTemplateIssue(text)
          if (issue) {
            toastTemplateIssue(issue)
            return false
          }
        }
        continue
      }
      if (step.cmd !== 'core.props/cycle') continue
      const propId = step.args.propId
      if (typeof propId !== 'string' || propId === '') continue
      const target = d.kb.propDefs().find((x) => x.id === propId)
      if (target && cycleRefusal(target)) {
        d.toast(t('ui.automation.cycleUnsupported'), 'warn')
        return false
      }
      // 选项白名单：id 必须属于这个属性（写侧验；删/摘选项让子集静默收缩是读侧的事）
      const ids = step.args.choiceIds
      if (ids !== undefined) {
        if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) {
          d.toast(t('ui.automation.cycleChoiceBad'), 'warn')
          return false
        }
        if (target) {
          const known = new Set(choicesOf(target).map((c) => c.id))
          if (ids.some((id) => !known.has(id))) {
            d.toast(t('ui.automation.cycleChoiceForeign'), 'warn')
            return false
          }
        }
      }
    }
    // 同 toggle：定义只被身体读，身体自己订阅重画，不摘整行
    d.tx((tx) => {
      tx.patch(automationId, (b) => {
        b.props = { ...(b.props ?? {}), _automation: canonicalAutomation(def) }
      })
    }, { repaint: false })
    return true
  }

  /** `core.tree/move {blockId, parentId, position}` 的落点（身份约束与 runner 同一份） */
  const treeMove = (blockId: string, parentId: string | null, position?: number): boolean => {
    if (blockId === '') return false
    if (parentId !== null && !d.kb.get(parentId)) return false
    const why = moveIdentityConstraint(d.kb, blockId, parentId)
    if (why) {
      console.warn(`[automation] move refused: ${why}`)
      return false
    }
    const idx = position === undefined || !Number.isFinite(position) || position < 0 ? Number.MAX_SAFE_INTEGER : position
    d.tx((tx) => {
      tx.move(blockId, parentId, idx)
      // 换位置也是一次改动：只搬树不碰时刻会让块停在旧时间（与编辑器的结构移动同一条）
      tx.patch(blockId, (b) => (b.modified = Date.now()))
    })
    d.repaintBlocks([blockId, ...(parentId !== null ? [parentId] : [])])
    return true
  }

  return {
    createAutomation,
    setAutomationTagPin,
    runAutomationTargets,
    runAutomation,
    runAutomationOnClick,
    runAutomationAtCaret,
    runAutomationBatch,
    confirmRunProposal,
    toggleAutomation,
    setAutomationDef,
    treeMove,
  }
}
