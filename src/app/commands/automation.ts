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
import { choicesOf, cycleRefusal, isAutomationBlock, mkBlock, isAutomationDef, type Block, type QuerySpec } from '../../core/index.ts'
import type { Op } from '../../core/kb/types.ts'
import { textRuns } from '../../core/model/runs.ts'
import type { Tx as KbTx } from '../../core/kb/types.ts'
import {
  automationName,
  canonicalAutomation,
  firstMatchingBranch,
  mkAutomationBlock,
  readAutomation,
  type AutomationDef,
} from '../../core/automation/automation.ts'
import { batchRunGuards, explicitTargetsGuards, manualRunGuards, matchesAutomationWhen, moveIdentityConstraint, runAutomationSteps, targetWhens, type AutomationKb } from '../../core/automation/run.ts'
import { t } from '../../core/infra/msg.ts'

/** 新建自动化的出生定义：手动触发、**默认停用**（分享来的规则不自觉生效）、空步骤 */
export function freshAutomationDef(): { enabled: false; triggers: ['manual']; branches: [{ steps: [] }] } {
  return { enabled: false, triggers: ['manual'], branches: [{ steps: [] }] }
}

export interface AutomationDeps {
  /** 读门面（`automations`／`get`／`matchesSpec`／`query` 都是 guards 与批量目标要的窄口） */
  kb: Omit<AutomationKb, 'tx'> & {
    automations(): readonly Block[]
    query(spec: QuerySpec, opts?: { excludeIds?: readonly string[] }): readonly { blockId: string }[]
  }
  /**
   * 事务入口（装配层 runTx）：core runner 在这里开**一笔**事务包住全部步骤（真原子）；
   * op 进落盘队列、撤销记账（一次运行＝一步撤销）、按 changes 重画都由它收。
   */
  tx: <R>(fn: (tx: KbTx) => R) => { ops: readonly Op[]; result: R }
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
  }

  /**
   * 建一条自动化（**身份块物化顶层**，与属性定义块同一条落点口径——位置对身份
   * 不承载信息，树操作会把住在子树里的身份块当货物搬走）。
   */
  const createAutomation = (name: string): string => {
    const label = name.trim() === '' ? t('ui.automation.untitled') : name.trim()
    const block = mkAutomationBlock({ name: label, def: freshAutomationDef(), icon: 'lucide:zap' })
    d.tx((tx) => {
      tx.insert(block, null, d.kb.roots().length)
    })
    d.openBlock(block.id)
    d.toast(t('ui.automation.created', { name: label }))
    return block.id
  }

  /**
   * 手动运行：目标＝调用方给（缺省当前块）；按目标选第一条命中的分支，
   * guards 与面板灰态共用同一份判据。运行失败（步骤抛错）⇒ 事务已整批回滚，
   * 这里给一句实话，不静默。
   */
  const runAutomation = (automationId: string, targetId?: string): boolean => {
    const block = d.kb.get(automationId)
    if (!block || !isAutomationBlock(block)) return false
    const def = readAutomation(block)
    const target = targetId ?? ''
    const targetBlock = target === '' ? undefined : d.kb.get(target)
    const branch = firstMatchingBranch(def?.branches ?? [], (when) =>
      targetBlock ? matchesAutomationWhen(d.kb, when, targetBlock) : false,
    )
    const g = manualRunGuards(def, branch, automationId, target || undefined)
    if (!def || !branch || !g.ok) {
      d.toast(t(`ui.automation.blocked.${g.reason ?? 'noManual'}`, { name: automationName(block) }), 'warn')
      return false
    }
    if (branch.recipeId !== undefined) {
      d.proposeAiRecipe(branch.recipeId, [target])
      return true
    }
    try {
      const r = runAutomationSteps(runnerKb, target, branch.steps, { lookup: d.kb })
      if (!r) return false
      d.repaintBlocks([target])
      d.toast(t('ui.automation.ran', { name: automationName(block), count: r.stepsRun }), 'ok')
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      d.toast(t('ui.automation.runFailed', { message: msg }), 'warn')
      return false
    }

  }
  /**
   * 显式目标集（多选）：目标由调用方点名（已按 `selectedRootIds()` 去重父子）。
   * 逐块按目标现选第一条命中的分支，`when` 只选分支不 gate 目标；整批共用一个撤销组。
   */
  const runAutomationTargets = (automationId: string, targetIds: readonly string[]): { ok: number; failed: number } | null => {
    const block = d.kb.get(automationId)
    if (!block || !isAutomationBlock(block)) return null
    const def = readAutomation(block)
    const g = explicitTargetsGuards(def, automationId, targetIds, (id) => d.kb.get(id), (when, tb) => matchesAutomationWhen(d.kb, when, tb))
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
        const branch = firstMatchingBranch(def.branches, (when) => matchesAutomationWhen(d.kb, when, target))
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
    let changed = false
    d.tx((tx) => {
      tx.patch(automationId, (b) => {
        const now = readAutomation(b)
        if (!now || now.enabled === next) return
        b.props = { ...(b.props ?? {}), _automation: { ...now, enabled: next } }
        changed = true
      })
    })
    if (changed) d.repaintBlocks([automationId])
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
        for (const hit of d.kb.query({ where: b }, { excludeIds: [automationId] })) {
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
          const branch = firstMatchingBranch(def.branches, (when) => matchesAutomationWhen(d.kb, when, targetBlock))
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

  /** 整份定义写回（块身体的编辑面落点；canonical 由调用方给，这里只收合法形状） */
  const setAutomationDef = (automationId: string, def: AutomationDef): boolean => {
    if (!d.kb.get(automationId) || !isAutomationDef(def)) return false
    /**
     * **循环步骤的保存闸**：多值／非 select-checkbox 的属性不能循环。
     * 空格（还没选字段）放行——步骤刚加进来时参数本来就不全；选了不合法的格就拒绝，
     * 不让一条注定跑不起来的规则落库。
     */
    for (const step of def.branches.flatMap((b) => b.steps)) {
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
    d.tx((tx) => {
      tx.patch(automationId, (b) => {
        b.props = { ...(b.props ?? {}), _automation: canonicalAutomation(def) }
      })
    })
    d.repaintBlocks([automationId])
    return true
  }

  /**
   * `core.tree/insert-child {parentId, text}` 的落点：**id 绑定**的插块
   * （`core.editor/insert-block` 绑光标，不可当步骤用）。
   * 建子块是纯文本；与 runner 的原语同一判据，只是这里自己开一笔事务。
   */
  const treeInsertChild = (parentId: string, text: string): string => {
    if (parentId === '' || !d.kb.get(parentId)) return ''
    const block = mkBlock(textRuns(text))
    d.tx((tx) => {
      tx.insert(block, parentId, Number.MAX_SAFE_INTEGER)
    })
    d.repaintBlocks([parentId])
    return block.id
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
    runAutomationTargets,
    runAutomation,
    runAutomationBatch,
    toggleAutomation,
    setAutomationDef,
    treeInsertChild,
    treeMove,
  }
}
