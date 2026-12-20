/**
 * **自动化的执行层**：步骤 → 共享原语，手动链一笔事务包住（真原子）。
 *
 * 分工（与命令契约的关系）：
 *   · **命令**（`core/commands/decls.ts`）是**声明层契约**——名字、标题、args schema、
 *     `automation` 准入标记；这一层不调 handler（handler 各自开事务、还碰 UI）；
 *   · **原语**（本文件）是这批命令的**共享实现层**：一律收 `Tx` 句柄、绝不自己开事务——
 *     `kb.tx` 不可重入，事件引擎将来在触发事务**内**调 runner，步骤若经 handler
 *     写库就违反「并入触发事务」、撤销捕获会撕裂；
 *   · **runner**（本文件）把一条定义跑完：guards → 定格参数 → 一笔 tx 顺序跑原语；
 *     任一步抛错，tx 的回滚日志把内存整批退回，op 一条都不出（op 只在出口产生）。
 *
 * ⚠️ 失败的报错是**开发者面**的英文（console/throw 不走 msg）；调用方（app 层）
 *    负责把它变成 toast 与撤销记账。
 */
import { isAutomationBlock, isDeleted, isJournalBlock, isPropDefBlock, mkBlock, type Block } from '../model/model.ts'
import { canWriteText, typeDeclOf } from '../model/types.ts'
import { hasTag, tagIdsOf } from '../identity/tags.ts'
import { ensureTagInTx, type TagLookup } from '../kb/ensure-tag.ts'
import { ensureTodoCheckInTx, hasChecklistBlock } from '../kb/ensure-todo-check.ts'
import { formatOf, propKindOf, valuesOk } from '../props/props.ts'
import { cycleRefusal, nextCycleValue } from '../props/cycle.ts'
import { textRuns } from '../model/runs.ts'
import { evaluateValueExpr, foldTypedValue, type ValueExprDeps } from '../props/value-expr.ts'
import { isClickTrigger, type AutomationBranch, type AutomationDef, type AutomationStep } from './automation.ts'
import { exprResultKind, firstMatchingBranch, foldAccepts, valueExprOf } from './automation.ts'
import type { QueryNode } from '../query/query.ts'
import type { KbClient, Tx } from '../kb/types.ts'
import { CARET_STEP_COMMANDS, STEP_COMMANDS } from '../commands/capabilities.ts'
import { intlLocale } from '../infra/locale.ts'
import { renderTextTemplate } from './text-template.ts'
import { buildTemplateBody, writeTemplateInsert, type TemplateBody, type TemplateTxHost } from './template-insert.ts'
import { uuidv7Hex } from '../model/ids.ts'

export { STEP_COMMANDS }

/**
 * 步骤命令的执行面来自能力注册表（`commands/capabilities.ts` 的 `execute` 布尔）。
 * 这里只保留原语分派；注册表声明「有哪些」，switch 回答「怎么跑」。
 */

/**
 * 分支条件求值：与查询同一份 `matchesSpec`；条件引用了删掉的标签／坏形状时按「不满足」
 * 处理（面板灰态说得出，运行拦得住），不让一条坏规则掀翻整笔用户的写。
 */
export function matchesAutomationWhen(
  kb: Pick<KbClient, 'matchesSpec'>,
  when: QueryNode,
  block: Block,
  opts?: { blockLocalTags?: boolean; today?: string },
): boolean {
  try {
    return kb.matchesSpec({ where: when }, block, opts)
  } catch {
    return false
  }
}

/* ------------------------------------------------------------ guards */

/** 「这条自动化现在为什么不能跑」的封闭值域（面板灰态说明与运行前拦截共用一份判据） */
export type AutomationBlockReason =
  | 'disabled'
  | 'noManual'
  | 'noClick'
  | 'noTarget'
  | 'selfTarget'
  | 'whenFailed'
  | 'noSteps'
  /** `_automation` 读不出合法定义（坏形状）：灰掉并可跳转，不静默消失 */
  | 'broken'
  /** 批量运行靠「如果」圈目标：没有条件就是全库，宁可拒也不猜 */
  | 'needWhen'
  /** 这一组目标里有 AI 分支：提案要逐块审阅，不能当固定步骤批量跑 */
  | 'aiNeedsReview'
  /** 这一步要在光标处插文本，但调用时刻没有光标 / 光标不在目标块里 */
  | 'noCaret'
  /** 多选或批量运行没有单一光标：文本动作不能这么跑 */
  | 'needsCaret'

export interface AutomationGuards {
  ok: boolean
  reason?: AutomationBlockReason
}

/** 入口触发之后共用的分支/目标守卫：manual 与 click 只在「有没有本入口的触发」上分叉 */
function branchRunGuards(
  def: AutomationDef,
  branch: AutomationBranch | undefined,
  automationId: string,
  targetId: string | undefined,
  caret?: { blockId: string } | null,
): AutomationGuards {
  if (!def.enabled) return { ok: false, reason: 'disabled' }
  if (targetId === undefined || targetId === '') return { ok: false, reason: 'noTarget' }
  // 防自改：规则改自己的定义（enabled／branches）没有任何合理读法，还会自我递归
  if (targetId === automationId) return { ok: false, reason: 'selfTarget' }
  if (branch === undefined) return { ok: false, reason: 'whenFailed' }
  // AI 分支的动作是「问模型出步骤」：没有 step 也能跑，但绝不能再落回固定步骤
  if (branch.recipeId !== undefined) return { ok: true }
  if (branch.steps.length === 0) return { ok: false, reason: 'noSteps' }
  if (branchNeedsCaret(branch) && (caret === undefined || caret === null || caret.blockId !== targetId)) {
    return { ok: false, reason: 'noCaret' }
  }
  return { ok: true }
}

/**
 * 手动链的**准入守卫**。面板投影（灰掉并说明）与运行前拦截共用这一份——
 * 两个答案迟早分叉的地方只允许有一份判据。目标先判（没目标时条件无从求值），
 * 分支由调用方按目标现选后传进来；没选中 ⇒ `whenFailed`，选中但没步骤 ⇒ `noSteps`。
 */
export function manualRunGuards(
  def: AutomationDef | null,
  branch: AutomationBranch | undefined,
  automationId: string,
  targetId: string | undefined,
  caret?: { blockId: string } | null,
): AutomationGuards {
  if (!def) return { ok: false, reason: 'noManual' }
  if (!def.enabled) return { ok: false, reason: 'disabled' }
  if (!def.triggers.some((tr) => tr === 'manual')) return { ok: false, reason: 'noManual' }
  return branchRunGuards(def, branch, automationId, targetId, caret)
}

/**
 * 状态图标点击入口的准入守卫。点击不保证正文光标，因此需要光标/剪贴板的步骤
 * 在形状层已被拒；这里仍与手动链共用同一份分支判定（含 AI 分支与自改拦截）。
 */
export function clickRunGuards(
  def: AutomationDef | null,
  branch: AutomationBranch | undefined,
  automationId: string,
  targetId: string | undefined,
  propId: string,
): AutomationGuards {
  if (!def) return { ok: false, reason: 'noClick' }
  if (!def.enabled) return { ok: false, reason: 'disabled' }
  if (!def.triggers.some((tr) => isClickTrigger(tr) && tr.propId === propId)) {
    return { ok: false, reason: 'noClick' }
  }
  return branchRunGuards(def, branch, automationId, targetId)
}

/** 这条分支里有没有「要光标」的步骤（词表来自能力注册表，不在这里再列一遍命令名） */
export function branchNeedsCaret(branch: AutomationBranch): boolean {
  return branch.steps.some((step) => CARET_STEP_COMMANDS.has(step.cmd))
}

/** 整份定义里有没有「要光标」的步骤（批量/多选入口据此拒绝） */
export function automationNeedsCaret(def: AutomationDef): boolean {
  return def.branches.some(branchNeedsCaret)
}

/**
 * 批量运行的**准入守卫**（与手动链同一份值域，只是答案不同）：
 * 批量的目标集由带 `when` 的分支圈出来——没有条件分支就是全库，宁可拒也不猜。
 * 目标已经按条件查过 ⇒ `whenFailed`／`noTarget` 不在这条路上。
 */
export function batchRunGuards(def: AutomationDef | null): AutomationGuards {
  if (!def) return { ok: false, reason: 'noManual' }
  if (!def.enabled) return { ok: false, reason: 'disabled' }
  if (!def.triggers.some((tr) => tr === 'manual')) return { ok: false, reason: 'noManual' }
  if (targetWhens(def).length === 0) return { ok: false, reason: 'needWhen' }
  // 批量会绕过审阅：有 AI 分支就不提供批量，和运行选择器的口径一致
  if (def.branches.some((b) => b.recipeId !== undefined)) return { ok: false, reason: 'aiNeedsReview' }
  // 批量没有单一光标：任何带文本动作的定义都不提供批量（不逐块猜落点）
  if (automationNeedsCaret(def)) return { ok: false, reason: 'needsCaret' }
  if (def.branches.every((b) => b.steps.length === 0)) return { ok: false, reason: 'noSteps' }
  return { ok: true }
}

/**
 * 批量目标的条件（分支书写顺序）：选择器的候选与批量运行的目标集共用这一份，
 * 两处各自从定义里挑 `when` 会漏掉「新增分支时只改了一处」。
 */
export function targetWhens(def: AutomationDef): QueryNode[] {
  const out: QueryNode[] = []
  for (const b of def.branches) if (b.when !== undefined) out.push(b.when)
  return out
}

/**
 * 显式目标集（多选）的准入守卫：目标由调用方点名（已按 selectedRootIds 去重父子），
 * 不再靠 `when` 圈集——`when` 只用来逐块选分支，不 gate 目标是否存在。
 */
export function explicitTargetsGuards(
  def: AutomationDef | null,
  automationId: string,
  targetIds: readonly string[],
  get: (id: string) => Block | undefined,
  matchesWhen: (when: QueryNode, block: Block) => boolean,
): AutomationGuards {
  if (!def) return { ok: false, reason: 'noManual' }
  if (!def.enabled) return { ok: false, reason: 'disabled' }
  if (!def.triggers.some((tr) => tr === 'manual')) return { ok: false, reason: 'noManual' }
  const valid = targetIds.filter((id) => id !== automationId && get(id) !== undefined)
  if (valid.length === 0) return { ok: false, reason: 'noTarget' }
  const branches = valid.map((id) => {
    const target = get(id)!
    return firstMatchingBranch(def.branches, (when) => matchesWhen(when, target))
  })
  // 多选面里只要有一块走 AI，就不能整批跑固定步骤——提案要逐块审阅
  if (branches.some((b) => b?.recipeId !== undefined)) return { ok: false, reason: 'aiNeedsReview' }
  // 多选没有单一光标：文本动作不能按一批目标跑
  if (automationNeedsCaret(def)) return { ok: false, reason: 'needsCaret' }
  const runnable = branches.some((b) => b !== undefined && b.steps.length > 0)
  if (!runnable) return { ok: false, reason: 'whenFailed' }
  return { ok: true }
}

/* ------------------------------------------------------------ 原语 */

/** 自动化 runner 需要的读面（窄口：`tx` 之外只给按 id／路径找块与字段定义清单） */
export interface AutomationKb
  extends Pick<KbClient, 'get' | 'matchesSpec' | 'propDefs' | 'findTag' | 'resolveAlias' | 'roots' | 'pathOf'> {
  /**
   * 事务入口：runner 把**全部步骤**包在这一笔里（真原子）。撤销捕获不经过这里——
   * 入口（装配层）拿到 undo 自己记账；runner 只关心「失败整批回滚」。
   */
  tx<R>(fn: (tx: Tx) => R): { result: R }
  /**
   * 区间引用的显示文本（`((annoId))` 落在模板里时用）。宿主没有索引 ⇒ 引用保留字面；
   * 这是**只在模板建树时读**的窄口，不扩散成第二个 store。
   */
  annoQuote?(id: string): string | undefined
}

/** 步骤里显式指到别的块时，那一块必须活着（缺省目标在 guards 里已查过） */
function stepTarget(kb: AutomationKb, targetId: string, raw: unknown): string {
  const resolved = resolveArg(raw, { targetId, nowMs: 0 })
  if (resolved === undefined || resolved === null) return targetId
  const id = String(resolved)
  if (id === '' || id === targetId) return targetId
  if (!kb.get(id)) throw new Error(`automation step: no such block "${id}"`)
  return id
}

/**
 * **统一 present 守卫**：写入对象必须 present——**显式判删除标记**，不止查「在不在」。
 * 为什么要显式：`kb.get` 的过滤发生在索引可见性，而索引在事务**出口**才修补——
 * 同一笔事务里刚删的块（删除标记已在活对象上）仍查得到，只查在不在会给死目标写入。
 * 所有原语的写入对象（主目标／insert 父／move 源与目的地／add-tag 的标签）共用这一份；
 * remove-tag 的标签**不走它**——清理旧引用是合法路径（按 id 直接摘）。
 */
function presentStepTarget(kb: AutomationKb, targetId: string, raw: unknown, what = 'block'): string {
  const resolved = resolveArg(raw, { targetId, nowMs: 0 })
  const rawId = resolved === undefined || resolved === null ? targetId : String(resolved)
  const id = rawId === '' || rawId === targetId ? targetId : rawId
  const b = kb.get(id)
  if (!b) throw new Error(`automation step: no such ${what} "${id}"`)
  if (isDeleted(b)) throw new Error(`automation step: ${what} "${id}" is not present (deleted)`)
  return id
}

/**
 * 表达式核的依赖适配：run 开始快照（props + propTyping）喂给共享求值器
 * （`core/props/value-expr.ts`——自动化与属性公式同一份求值／类型表／折算，搬家不改语义）。
 */
function exprDepsOf(ctx: StepRunContext): ValueExprDeps {
  return {
    nowMs: ctx.nowMs,
    readProp: (id) => ctx.props?.[id],
    kindOfProp: (id) => ctx.propTyping?.get(id)?.kind,
  }
}

/* 类型化中间值、类型表与运算执行住在共享表达式核 `core/props/value-expr.ts`，这里只留适配 */

function resolveArg(raw: unknown, ctx: StepRunContext): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if ((raw as { ref?: unknown }).ref === 'target') return ctx.targetId
    const expr = valueExprOf(raw)
    if (expr) {
      const tv = evaluateValueExpr(expr, exprDepsOf(ctx))
      if (!tv) return undefined
      return tv.k === 'moment' || tv.k === 'duration' ? tv.ms : tv.v
    }
  }
  return raw
}

/**
 * set-value 的取值：一份判据给预检与执行共用。
 * 值表达式先求值再按目标折算；源头没值 ⇒ 这一步跳过（跳过而不是写空：
 * 没有可抄的值时不该把目标格清掉）；运算类型不合在预检由共享求值器抛错拦住。
 * 非表达式参数（裸字面量、target 引用、选项数组）走 resolveArg 原样。
 */
function resolveSetValue(
  rawValue: unknown,
  ctx: StepRunContext,
  def: Block | undefined,
): { skip: true } | { skip: false; value: unknown } {
  const expr = valueExprOf(rawValue)
  if (expr) {
    const tv = evaluateValueExpr(expr, exprDepsOf(ctx))
    if (!tv) return { skip: true }
    return {
      skip: false,
      value: foldTypedValue(tv, {
        kind: def ? propKindOf(def) : undefined,
        format: def ? formatOf(def) : undefined,
      }),
    }
  }
  return { skip: false, value: resolveArg(rawValue, ctx) }
}

/** 步骤里的选项白名单：合法字符串数组才认，坏形状按「没给」宽容（写侧闸挡新定义） */
function cycleAllowed(raw: unknown): readonly string[] | undefined {
  return Array.isArray(raw) && raw.every((x) => typeof x === 'string') ? (raw as string[]) : undefined
}

/** 自动化定义格：值写路径不许碰它（定义只能由显式编辑写）——闭集里没有「改自动化」 */
const AUTOMATION_PROP = '_automation'

/**
 * 移动的身份约束（标签／日记／定义这类身份块有「住顶层」的落点口径，共享执行层与机器面命令同一份）：
 * **标签／日记／定义／自动化住顶层**——位置对它们不承载信息，树操作会把住在
 * 子树里的它们当货物搬走；页是容器，搬进另一页是合法的。
 *
 * @returns 一句英文理由（开发者面）；`null` ＝ 可以搬
 */
export function moveIdentityConstraint(kb: Pick<KbClient, 'get'>, blockId: string, parentId: string | null): string | null {
  if (parentId === null) return null
  const b = kb.get(blockId)
  if (!b) return null
  const lists = b.props?._lists
  const isTag = Array.isArray(lists) && (lists as unknown[]).includes('tag')
  if (
    isTag ||
    isJournalBlock(b) ||
    isPropDefBlock(b) ||
    isAutomationBlock(b)
  ) {
    return `automation step: "${blockId}" is an identity block (tag/journal/def/automation) and lives at the forest top; moving it under "${parentId}" is refused`
  }
  return null
}

/** 调用时刻的光标：块 + plain 区间（文本动作的落点；不碰 DOM） */
export interface CaretSnapshot {
  blockId: string
  from: number
  to: number
}

/** 手动链在触发那一刻定格的外部输入；事件链/批量链没有这些格 */
export interface StepRunInputs {
  caret?: CaretSnapshot
  /** 触发那一刻选中的文字（`{{selection}}`；塌缩光标为空串） */
  selectionText?: string
  /** 触发那一刻的系统剪贴板文本（`{{clipboard}}`；只在模板需要时读） */
  clipboardText?: string
  /** 这一屏的呈现：文档模式的新块缺省是段落（大纲是项目符号） */
  document?: boolean
}

/**
 * 一次步骤序列的执行上下文：目标是谁、`now` 定格在哪一刻、目标块的属性快照
 * （值表达式的源属性从这里解析——与 `now` 同一条定格纪律：步骤间互写互读会让
 * 「抄的是改之前还是改之后」说不清，快照只认这组步骤开始那一刻）；`propTyping`
 * 是源属性的 kind 快照（求值按源头 kind 定型，不看值串长相）。
 *
 * `caret`／`selectionText`／`clipboardText` 也是**同一份输入包**：文本动作只读它们，
 * 不重新问编辑器或系统；步骤链里的 `caret` 会随插入推进，但 `selectionText`／
 * `clipboardText` 是触发那一刻的冻结值（`{{selection}}` 不是「每一步现选的文字」）。
 */
export interface StepRunContext extends StepRunInputs {
  targetId: string
  nowMs: number
  props?: Readonly<Record<string, unknown>>
  propTyping?: ReadonlyMap<string, { kind: string; format?: string }>
  /**
   * 用户的**最终光标**（模板的 `{{cursor}}`／末块末尾），与 `caret`（后续步骤的串联位置，
   * 始终留在目标块）分开——落点块可能是本笔刚插的，不能给它 `tx.patch`。
   */
  landing?: CaretSnapshot
}

/** 执行上下文的唯一构造点：手动链与事件引擎共用，免得两处快照口径分叉 */
export function stepContextOf(
  kb: AutomationKb,
  targetId: string,
  nowMs: number,
  inputs: StepRunInputs = {},
): StepRunContext {
  const propTyping = new Map<string, { kind: string; format?: string }>()
  for (const d of kb.propDefs()) propTyping.set(d.id, { kind: propKindOf(d), format: formatOf(d) })
  return {
    targetId,
    nowMs,
    props: kb.get(targetId)?.props,
    propTyping,
    ...(inputs.caret ? { caret: { ...inputs.caret } } : {}),
    ...(inputs.selectionText !== undefined ? { selectionText: inputs.selectionText } : {}),
    ...(inputs.clipboardText !== undefined ? { clipboardText: inputs.clipboardText } : {}),
  }
}

/**
 * 跑一组**步骤序列**（手动链）。
 *
 * 真原子：一笔 tx 包住全部步骤，`kb.tx` 的回滚日志保证「任一步失败 ⇒ 内存整批退回、
 * op 只在出口产生 ⇒ 零 op、撤销栈干净」。步骤参数的引用（`{ref:'target'}`／`{ref:'now'}`／
 * `{ref:'prop'}`）在进 tx 前按 run 开始那一刻定格解析（逐步现取会两步跨天、跨互写闹鬼）。
 *
 * @returns 实际跑了几步；分支没选中时调用方不进这里（guards 已灰掉）
 */
export function runAutomationSteps(
  kb: AutomationKb,
  targetId: string,
  steps: readonly AutomationStep[],
  opts: { now?: number; lookup?: TagLookup } & StepRunInputs = {},
): { stepsRun: number; caret?: CaretSnapshot } | null {
  const nowMs = opts.now ?? Date.now()
  const ctx = stepContextOf(kb, targetId, nowMs, {
    caret: opts.caret,
    selectionText: opts.selectionText,
    clipboardText: opts.clipboardText,
  })
  const initialCaret = ctx.caret
  let stepsRun = 0
  kb.tx((tx) => {
    stepsRun = runStepsInTx(kb, tx, targetId, steps, ctx, opts.lookup)
  })
  // 用户最终看到的落点优先：模板的 `{{cursor}}`／末块末尾，可能已不在目标块里
  if (ctx.landing) return { stepsRun, caret: ctx.landing }
  const caret =
    ctx.caret && initialCaret && (ctx.caret.from !== initialCaret.from || ctx.caret.to !== initialCaret.to)
      ? ctx.caret
      : undefined
  return { stepsRun, ...(caret ? { caret } : {}) }
}

/**
 * 在**已开着的**事务里跑一组步骤（事件引擎用：步骤并入触发事务，
 * 绝不自开——`kb.tx` 不可重入）。目标不存在等前置错误直接抛，由调用方决定
 * 这次失败牵连多大（手动链＝整笔回滚；事件链＝预检后不该发生）。
 */
export function runStepsInTx(
  kb: AutomationKb,
  tx: Tx,
  targetId: string,
  steps: readonly AutomationStep[],
  ctx: StepRunContext,
  lookup?: TagLookup,
): number {
  let stepsRun = 0
  for (const step of steps) {
    runStepInTx(kb, tx, step, targetId, ctx, lookup)
    stepsRun++
  }
  return stepsRun
}

/**
 * 全部步骤的**干跑校验**（事件引擎的预检）：逐条过一遍每个步骤会抛的前置检查、
 * 一个字节不写。事件链与用户写入共用同一笔事务 ⇒ 不能靠回滚只退规则那一半，
 * 所以「能预先判定的失败」必须在写之前拦住（残余风险只剩写中的真 bug，落日志）。
 */
export function checkStepsInTx(
  kb: AutomationKb,
  targetId: string,
  steps: readonly AutomationStep[],
  ctx: StepRunContext,
  lookup?: TagLookup,
): void {
  for (const step of steps) stepGuard(kb, step, targetId, ctx, lookup)
}

interface TemplateInsertPlan {
  /** 被改写的目标块（光标所在块） */
  blockId: string
  from: number
  to: number
  body: TemplateBody
}

/**
 * 文本动作的共享判据：光标必须在目标块里、目标可写、模板能渲染出非空文本。
 *
 * 预检与执行都走这一份——两处各自问一遍「有没有光标／可不可写」迟早分叉。
 * 渲染是纯函数、输入包已冻结；渲染结果按 Markdown 建树（`template-insert.ts`），
 * 建树同样纯函数——同一步骤跑两遍得到同一片森林（id 除外）。
 */
function insertTextPlan(
  kb: AutomationKb,
  step: AutomationStep,
  targetId: string,
  ctx: StepRunContext,
): TemplateInsertPlan {
  const raw = step.args.text
  if (typeof raw !== 'string') throw new Error('automation step: insert-text needs a text template string')
  const caret = ctx.caret
  if (!caret || caret.blockId !== targetId) {
    throw new Error('automation step: insert-text needs a caret in the target block')
  }
  presentStepTarget(kb, targetId, undefined)
  const block = kb.get(targetId)
  if (!block) throw new Error(`automation step: no such block "${targetId}"`)
  if (!canWriteText(block)) throw new Error('automation step: insert-text target is read-only')
  const marker = uuidv7Hex()
  const text = renderTextTemplate(raw, {
    nowMs: ctx.nowMs,
    selectionText: ctx.selectionText,
    clipboardText: ctx.clipboardText,
    locale: intlLocale(),
    cursor: marker,
  })
  const body = buildTemplateBody(text, ctx.nowMs, {
    document: ctx.document === true,
    deps: { find: (id) => kb.get(id), ...(kb.annoQuote ? { annoQuote: (id: string) => kb.annoQuote!(id) } : {}) },
    cursorMarker: marker,
  })
  const from = Math.min(caret.from, caret.to)
  const to = Math.max(caret.from, caret.to)
  return { blockId: targetId, from, to, body }
}

/**
 * 落笔（唯一的建树写入在 `template-insert.ts`，编辑器命令同用那一份）：
 * 串联光标留在目标块；用户最终落点写 `ctx.landing`（可能是本笔新块，交给装配层 placeCaret）。
 */
function applyTemplateInsert(
  kb: AutomationKb,
  tx: Tx,
  plan: TemplateInsertPlan,
  ctx: StepRunContext,
  nowMs: number,
): void {
  ensureTemplateChecklist(kb, tx, plan.body)
  const r = writeTemplateInsert(templateHost(kb, tx), plan.blockId, plan.from, plan.to, plan.body, nowMs)
  ctx.caret = r.caret
  ctx.landing = r.landing
}

/** 模板里带清单项时同笔物化勾选定义；定义在回收站则拒绝本步（事务回滚）。 */
function ensureTemplateChecklist(kb: AutomationKb, tx: Tx, body: TemplateBody): void {
  if (!hasChecklistBlock(body.roots)) return
  if (!ensureTodoCheckInTx(kb.roots(), tx)) throw new Error('automation step: checkbox property is in trash')
}

/** 事务的五件事（runner 的 `Tx`）——「插到光标处」与「插到目标之下」共用 */
function templateHost(kb: AutomationKb, tx: Tx): TemplateTxHost {
  return {
    get: (id) => kb.get(id),
    roots: () => kb.roots(),
    pathOf: (id) => kb.pathOf(id),
    patch: (id, fn) => tx.patch(id, fn),
    insert: (block, parentId, index) => tx.insert(block, parentId, index),
  }
}

/**
 * 「在目标**之下**插入模板」——**无光标**的模板步骤（事件链与批量链可用）。
 *
 * 与 `insert-text` 的区别只在落点合同：这一条永远落到目标之下（`child` 支），
 * 不随目标是不是空行/段根改判。正因为没有光标、也不改目标那一行，
 * 「今天的日记出现时 → 在它下面插模板」才写得出来（日记日期行是只读投影）。
 */
function insertTemplatePlan(
  kb: AutomationKb,
  step: AutomationStep,
  targetId: string,
  ctx: StepRunContext,
): { blockId: string; body: TemplateBody } {
  const raw = step.args.text
  if (typeof raw !== 'string') throw new Error('automation step: insert-template needs a text template string')
  const parentId = presentStepTarget(kb, targetId, step.args.parentId)
  const target = kb.get(parentId)
  if (!target) throw new Error(`automation step: no such block "${parentId}"`)
  if (typeDeclOf(target).children === 'none') {
    throw new Error(`automation step: "${parentId}" cannot hold child blocks`)
  }
  const marker = uuidv7Hex()
  const text = renderTextTemplate(raw, {
    nowMs: ctx.nowMs,
    selectionText: ctx.selectionText,
    clipboardText: ctx.clipboardText,
    locale: intlLocale(),
    cursor: marker,
  })
  const body = buildTemplateBody(text, ctx.nowMs, {
    document: ctx.document === true,
    deps: { find: (id) => kb.get(id), ...(kb.annoQuote ? { annoQuote: (id: string) => kb.annoQuote!(id) } : {}) },
    cursorMarker: marker,
  })
  return { blockId: parentId, body }
}

/** 一个步骤的**前置检查**（只判不写；与执行共用同一份判据——分两份迟早分叉） */
function stepGuard(
  kb: AutomationKb,
  step: AutomationStep,
  targetId: string,
  ctx: StepRunContext,
  lookup: TagLookup | undefined,
): void {
  const a = step.args
  const requirePropDef = (propId: string): void => {
    // 动作目标准入：只许属性定义块 id——`_` 系统键与引擎属性都不是规则该碰的格
    if (propId === '') throw new Error(`automation step: ${step.cmd} needs propId`)
    if (propId === AUTOMATION_PROP || propId.startsWith('_')) {
      throw new Error(`automation step: "${propId}" is a system slot; rules only write declared user fields`)
    }
    if (!kb.propDefs().some((d) => d.id === propId)) {
      throw new Error(`automation step: "${propId}" is not a property definition block`)
    }
  }
  switch (step.cmd) {
    case 'core.props/set-value': {
      const propId = String(resolveArg(a.propId, ctx) ?? '')
      requirePropDef(propId)
      const def = kb.propDefs().find((d) => d.id === propId)
      const rawValue = a.value ?? null
      const got = resolveSetValue(rawValue, ctx, def)
      // 表达式结果落不进目标格时在预检拦住（与编辑面同一张接受表）：
      // 文本拼出的串写进选择格之类，不静默成垃圾值
      const expr = valueExprOf(rawValue)
      if (expr && !got.skip) {
        const rk = exprResultKind(expr, (id) => ctx.propTyping?.get(id)?.kind)
        if (!rk || !foldAccepts(rk, propKindOf(def!))) {
          throw new Error(`automation step: value does not fold into kind "${propKindOf(def!)}"`)
        }
      }
      if (!got.skip && !valuesOk(propKindOf(def!), got.value)) {
        throw new Error(
          `automation step: value ${JSON.stringify(got.value)} not valid for kind "${propKindOf(def!)}"` +
            (formatOf(def!) ? ` (format "${formatOf(def!)}")` : ''),
        )
      }
      presentStepTarget(kb, targetId, a.blockId)
      return
    }
    case 'core.props/clear-value': {
      requirePropDef(String(resolveArg(a.propId, ctx) ?? ''))
      presentStepTarget(kb, targetId, a.blockId)
      return
    }
    case 'core.props/cycle': {
      const propId = String(resolveArg(a.propId, ctx) ?? '')
      requirePropDef(propId)
      const def = kb.propDefs().find((d) => d.id === propId)!
      if (cycleRefusal(def)) {
        throw new Error(`automation step: "${propId}" cannot cycle (only checkbox or single-value select)`)
      }
      const blockId = presentStepTarget(kb, targetId, a.blockId)
      const pre = nextCycleValue(def, kb.get(blockId)?.props?.[propId], cycleAllowed(a.choiceIds))
      if (!pre.ok) throw new Error(`automation step: "${propId}" cannot cycle: ${pre.reason}`)
      return
    }
    case 'core.tags/add': {
      presentStepTarget(kb, targetId, a.blockId)
      const rawTagId = a.tagId !== undefined ? String(resolveArg(a.tagId, ctx)) : ''
      if (rawTagId !== '') {
        presentStepTarget(kb, targetId, a.tagId, 'tag')
        return
      }
      const name = String(resolveArg(a.name, ctx) ?? '').trim()
      if (name === '') throw new Error('automation step: tags/add needs tagId or name')
      if (!lookup) throw new Error('automation step: tags/add by name needs a tag lookup')
      // 未核定/未装载的名字在事务里拒建（与编辑器的闸同一份三态判据）：预检拦住，
      // 不让「名字归属没核定」在写中炸掉（事件链不能只回滚规则那一半）
      const state = lookup.aliasState?.(name)
      if (state && (state.kind === 'unchecked' || (state.kind === 'owned' && !state.loaded))) {
        throw new Error(`automation step: tag name "${name}" is not resolvable yet; refusing to create it in a rule`)
      }
      return
    }
    case 'core.tags/remove': {
      presentStepTarget(kb, targetId, a.blockId)
      if (String(resolveArg(a.tagId, ctx) ?? '') === '') {
        throw new Error('automation step: tags/remove needs tagId')
      }
      return
    }
    case 'core.tree/insert-child': {
      presentStepTarget(kb, targetId, a.parentId)
      return
    }
    case 'core.tree/insert-template': {
      insertTemplatePlan(kb, step, targetId, ctx)
      return
    }
    case 'core.tree/move': {
      const rawBlock = resolveArg(a.blockId, ctx)
      if (rawBlock === undefined || String(rawBlock) === '') throw new Error('automation step: move needs blockId')
      const blockId = presentStepTarget(kb, targetId, rawBlock)
      const rawParent = resolveArg(a.parentId, ctx)
      const parent = rawParent === undefined || rawParent === null || rawParent === '' ? null : String(rawParent)
      if (parent !== null) presentStepTarget(kb, targetId, parent, 'parent')
      const why = moveIdentityConstraint(kb, blockId, parent)
      if (why) throw new Error(why)
      // 进自己子树：与 `tx.move` 同一份判据的预检（祖先链含目标即自环）
      if (parent !== null && kb.pathOf(parent).some((p) => p.id === blockId)) {
        throw new Error(`automation step: cannot move "${blockId}" into its own subtree`)
      }
      return
    }
    case 'core.block/set-icon': {
      const icon = resolveArg(a.icon, ctx)
      if (typeof icon !== 'string' || icon.trim() === '') throw new Error('automation step: set-icon needs a non-empty icon')
      presentStepTarget(kb, targetId, a.blockId)
      return
    }
    case 'core.editor/insert-text': {
      insertTextPlan(kb, step, targetId, ctx)
      return
    }
    default:
      throw new Error(`automation step: command "${step.cmd}" is not a step-capable command`)
  }
}

/** 一个步骤在共享事务内的分派（闭集查表；不认识的 cmd 直接抛——声明层没有它） */
function runStepInTx(
  kb: AutomationKb,
  tx: Tx,
  step: AutomationStep,
  targetId: string,
  ctx: StepRunContext,
  lookup: TagLookup | undefined,
): void {
  // 前置检查与写入同一份判据：事件引擎的预检吃它，手动链在这里再过一遍（防御性，成本一条 if 级）
  stepGuard(kb, step, targetId, ctx, lookup)
  const a = step.args
  switch (step.cmd) {
    case 'core.props/set-value': {
      const propId = String(resolveArg(a.propId, ctx) ?? '')
      const def = kb.propDefs().find((d) => d.id === propId)!
      const rawValue = a.value ?? null
      const got = resolveSetValue(rawValue, ctx, def)
      if (got.skip) return
      tx.setProp(stepTarget(kb, targetId, a.blockId), propId, got.value)
      return
    }
    case 'core.props/clear-value': {
      tx.clearProp(stepTarget(kb, targetId, a.blockId), String(resolveArg(a.propId, ctx) ?? ''))
      return
    }
    case 'core.props/cycle': {
      const blockId = stepTarget(kb, targetId, a.blockId)
      const propId = String(resolveArg(a.propId, ctx) ?? '')
      const def = kb.propDefs().find((d) => d.id === propId)!
      const next = nextCycleValue(def, kb.get(blockId)?.props?.[propId], cycleAllowed(a.choiceIds))
      if (!next.ok) throw new Error(`automation step: "${propId}" cannot cycle: ${next.reason}`)
      tx.setProp(blockId, propId, next.value)
      return
    }
    case 'core.tags/add': {
      const blockId = stepTarget(kb, targetId, a.blockId)
      // id 优先（id 不漂）；只给名字（旧调用面）按名字找到或创建——与命令 handler 同一份判据
      const rawTagId = a.tagId !== undefined ? String(resolveArg(a.tagId, ctx)) : ''
      let tag: Block | null
      if (rawTagId !== '') {
        tag = kb.get(rawTagId) ?? null
      } else {
        const name = String(resolveArg(a.name, ctx) ?? '').trim()
        tag = ensureTagInTx(lookup!, name, tx)
      }
      if (!tag) throw new Error('automation step: tags/add resolved to nothing')
      const b = kb.get(blockId)
      if (!b) throw new Error(`automation step: no such block "${blockId}"`)
      if (!hasTag(b, tag.id)) tx.setTags(blockId, [...tagIdsOf(b), tag.id])
      return
    }
    case 'core.tags/remove': {
      const blockId = stepTarget(kb, targetId, a.blockId)
      const tagId = String(resolveArg(a.tagId, ctx) ?? '')
      const b = kb.get(blockId)
      if (!b) throw new Error(`automation step: no such block "${blockId}"`)
      // 只摘归属；正文里的 `#名` 是内容里的提及，不随标签归注销掉。
      if (hasTag(b, tagId)) tx.setTags(blockId, tagIdsOf(b).filter((t) => t !== tagId))
      return
    }
    case 'core.tree/insert-child': {
      const parentId = stepTarget(kb, targetId, a.parentId)
      const text = String(resolveArg(a.text, ctx) ?? '')
      // 一次 run 的所有写入共享同一格时间戳（与 `{ref:'now'}` 定格同一纪律）
      tx.insert(mkBlock(textRuns(text), { created: ctx.nowMs, modified: ctx.nowMs }), parentId, Number.MAX_SAFE_INTEGER)
      return
    }
    case 'core.tree/insert-template': {
      const plan = insertTemplatePlan(kb, step, targetId, ctx)
      ensureTemplateChecklist(kb, tx, plan.body)
      const r = writeTemplateInsert(templateHost(kb, tx), plan.blockId, 0, 0, plan.body, ctx.nowMs, { plan: 'child' })
      // 手动运行也认这一步的光标落点；事件链不消费 landing（后台不抢光标），同一份返回值够用
      ctx.landing = r.landing
      return
    }
    case 'core.tree/move': {
      const blockId = String(resolveArg(a.blockId, ctx) ?? '')
      const rawParent = resolveArg(a.parentId, ctx)
      const parent = rawParent === undefined || rawParent === null || rawParent === '' ? null : String(rawParent)
      const rawPos = resolveArg(a.position, ctx)
      const idx = rawPos === undefined || rawPos === null ? Number.MAX_SAFE_INTEGER : Number(rawPos)
      tx.move(blockId, parent, Number.isFinite(idx) && idx >= 0 ? idx : Number.MAX_SAFE_INTEGER)
      return
    }
    case 'core.block/set-icon': {
      const icon = String(resolveArg(a.icon, ctx) ?? '')
      tx.setProp(stepTarget(kb, targetId, a.blockId), '_icon', icon)
      return
    }
    case 'core.editor/insert-text': {
      applyTemplateInsert(kb, tx, insertTextPlan(kb, step, targetId, ctx), ctx, ctx.nowMs)
      return
    }
    default:
      throw new Error(`automation step: command "${step.cmd}" is not a step-capable command`)
  }
}
