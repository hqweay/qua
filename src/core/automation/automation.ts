/**
 * **自动化块的数据形状**（触发器＋多分支条件/步骤）。
 *
 * 「命令块」＝带手动触发的自动化，**不新增实体**：`_automation` 是派生身份
 * （与 `_query` 同构）——判定与读形状只有一个入口（本文件的 `isAutomationDef`），
 * 「能读出定义」和「是不是自动化块」若是两套判据，就会冒出读不出定义的自动化块。
 *
 * 三条形状纪律（与查询条件同一族）：
 *   · **引用存 id 不存名字**：步骤里的 propId／tagId／blockId 都是 id——名字会漂，id 不会；
 *   · **条件是 QueryNode**（复用查询条件语言，同一份求值器）——「这块满不满足条件」
 *     不在自动化里再造第二个判定；
 *   · **enabled 是定义的一部分**：停用的自动化整条定义还在库里，只是不被执行——
 *     开关是数据（随库同步），不是设备状态。
 */
import { mkBlock, prop, type Block } from '../model/model.ts'
import { plainText, textRuns } from '../model/runs.ts'
import { canonicalNode, isQueryNode, type QueryNode } from '../query/query.ts'
import { CARET_STEP_COMMANDS } from '../commands/capabilities.ts'
import { visitTriggerQuery, type TriggerOn } from './trigger-query.ts'

/* ------------------------------------------------------------ 形状 */

/**
 * 触发器的调用入口与事件轴。`manual` 是用户显式调用；`click` 是块标后状态图标的左键入口
 * （有明确目标属性，一个属性最多一条启用的点击规则）；事件触发器按数据状态边沿开火。
 *
 * ⚠️ 旧的三种 kind（prop/tag/child.added）**不是可运行形状**——读判给 `broken`
 * （灰态可跳转）；同步可保留已知遗留定义的原值，旧规则由用户在界面上按新形状重建。
 */
export interface ClickTrigger {
  on: 'click'
  /** 被点击状态图标的属性定义块 id（点特定图标才能落到唯一入口） */
  propId: string
}

export interface EventTrigger {
  /**
   * 对统一条件语言（TriggerQuery）声明一次迁移——`entered`（不满足→满足）／
   * `left`（满足→不满足）／`changed`（前后均满足且引用原子真变）。`birth: true` 把
   * 开火收窄到「块诞生（before 缺席）∧ after 匹配」——含 `up` 的条件（容纳链只在
   * 诞生时刻求值）由校验器强制带上它；query 的合法子集见 `trigger-query.ts`（写侧校验）。
   *
   * `followRefs` 是**容纳链怎么走**的一格（不是条件的一部分）：打开时传递型引用行
   * （正文只有一枚引用）在链上透明，父块条件按它指向的目标判定。默认**关**——
   * 「看」可以默认还原意图（显示继承默认穿），「写」必须保守：规则不该因为一行引用
   * 把写入落到别处。只落 `true`，关＝删键（与既有的「开回默认＝删格」同口径）。
   */
  on: TriggerOn
  query: QueryNode
  birth?: true
  followRefs?: true
  directOnly?: true
}

export type AutomationTrigger = 'manual' | ClickTrigger | EventTrigger

/**
 * 值表达式的类型、类型表与验形住在 `core/props/value-expr.ts`（叶子核）：
 * 自动化步骤参数与属性公式 `_formula` 共用同一份表达式语言与类型判据——
 * 在这里再导出是为了现存调用方的导入路径不变，不是第二份定义。
 */
export {
  calcAvailable,
  exprResultKind,
  foldAccepts,
  isValueExpr,
  opResultKind,
  sourceKindOf,
  valueExprOf,
  type ValueExpr,
  type ValueKind,
  type ValueSource,
  type ValueUnit,
} from '../props/value-expr.ts'
import { isValueExpr, valueExprOf, type ValueExpr } from '../props/value-expr.ts'

/** 步骤参数的值位：字面量、一个引用（run 开始时解析），或值表达式 */
export type ArgRef =
  | string
  | number
  | boolean
  | null
  /** 手动链的目标块 id（面板运行 ＝ 当前块） */
  | { ref: 'target' }
  /** `core.props/cycle` 的选项白名单（选项 id 列表；按定义顺序过滤活选项） */
  | readonly string[]
  | ValueExpr
  /**
   * 旧形状（读兼容，写路径只写 `ValueExpr`）：执行时刻／源属性 ＋ `offsetMinutes` 位移。
   * `valueExprOf` 在求值与规范化入口把它们归一成表达式（位移 → op±lit、unit=minute）。
   */
  | { ref: 'now'; offsetMinutes?: number }
  | { ref: 'prop'; prop: string; offsetMinutes?: number }

/** 一个步骤：**声明层**引用命令（命令是契约：准入／args schema／UI 标题），不内联实现 */
export interface AutomationStep {
  cmd: string
  args: Record<string, ArgRef>
}

/**
 * **一条分支**：条件命中就执行这一组步骤；最后一条可不写 `when` 作兜底。
 *
 * 多分支把「如果…就…」从整条规则挪到规则内部：一次触发生成多个候选动作时，
 * 按书写顺序选第一条命中的分支，而不是为一个目标建多份规则。
 */
export interface AutomationBranch {
  /** 缺省＝无条件兜底（只有最后一条允许缺省） */
  when?: QueryNode
  steps: AutomationStep[]
  /**
   * 这份分支交给 AI 现场出步骤（库态配方 id）。有它时 `steps` 不执行——
   * 分支就是「条件命中后做什么」的单位，AI 是一个分支的动作，不是整条规则的开关。
   */
  recipeId?: string
}

export interface AutomationDef {
  /** 停用：自动化不执行（手动投影里也不列）；默认停用——分享来的规则不自觉生效 */
  enabled: boolean
  triggers: AutomationTrigger[]
  branches: AutomationBranch[]
}

/* ------------------------------------------------------------ 判定 */

function isArgRef(v: unknown): v is ArgRef {
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return true
  if (!v || typeof v !== 'object') return false
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string')
  if (isValueExpr(v)) return true
  const r = (v as { ref?: unknown }).ref
  const o = (v as { offsetMinutes?: unknown }).offsetMinutes
  const offsetOk = o === undefined || (typeof o === 'number' && Number.isFinite(o))
  if (r === 'target') return true
  if (r === 'now') return offsetOk
  if (r === 'prop') {
    const p = (v as { prop?: unknown }).prop
    return typeof p === 'string' && p !== '' && offsetOk
  }
  return false
}

export function isAutomationTrigger(v: unknown): v is AutomationTrigger {
  if (v === 'manual') return true
  if (!v || typeof v !== 'object') return false
  // 旧三种 kind（带 kind 槽）一律非法：读不出定义 ⇒ broken 灰态，不做兼容分支
  if ('kind' in v) return false
  const t = v as { on?: unknown; query?: unknown; birth?: unknown; followRefs?: unknown; directOnly?: unknown; propId?: unknown }
  if (t.on === 'click') {
    const keys = Object.keys(v)
    return keys.every((k) => k === 'on' || k === 'propId') && typeof t.propId === 'string' && t.propId !== ''
  }
  if (t.on !== 'entered' && t.on !== 'left' && t.on !== 'changed') return false
  if (!(typeof t.query === 'object' && t.query !== null && isQueryNode(t.query))) return false
  // 只有「打开」需要落盘；`false` 不是合法值（关＝删键，读侧按缺省关）
  if (t.followRefs !== undefined && t.followRefs !== true) return false
  if (t.directOnly !== undefined && t.directOnly !== true) return false
  // 结构判据只答「形状」；TriggerQuery 的合法子集（白名单／位置／诞生约束）在写侧
  // `validateTriggerQuery` 校验，运行时求值器不承担——QueryNode 是公共语言，
  // 触发器只是更严的消费者子集
  return t.birth === undefined || t.birth === true
}

function isStep(v: unknown): v is AutomationStep {
  if (!v || typeof v !== 'object') return false
  const s = v as { cmd?: unknown; args?: unknown }
  if (typeof s.cmd !== 'string' || s.cmd === '') return false
  if (s.args === undefined) return true
  if (!s.args || typeof s.args !== 'object' || Array.isArray(s.args)) return false
  return Object.values(s.args).every(isArgRef)
}

/** 一条分支的形状：条件可选，步骤是数组（空数组合法，guard 挡运行）；AI 分支带配方 id */
function isBranch(v: unknown): v is AutomationBranch {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const b = v as Partial<AutomationBranch>
  if (b.when !== undefined && !isQueryNode(b.when)) return false
  if (b.recipeId !== undefined && (typeof b.recipeId !== 'string' || b.recipeId === '')) return false
  return Array.isArray(b.steps) && b.steps.every(isStep)
}

/**
 * `_automation` 的合法性判据——**唯一一份**。存进去的（写侧拒形）与读出来的
 * （读侧判「是不是自动化块」）走它，两条路不许各有一个答案。
 */
export function isAutomationDef(v: unknown): v is AutomationDef {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const d = v as Partial<AutomationDef>
  if (typeof d.enabled !== 'boolean') return false
  if (!Array.isArray(d.triggers) || d.triggers.length === 0) return false
  if (!d.triggers.every(isAutomationTrigger)) return false
  if (d.triggers.filter(isClickTrigger).length > 1) return false
  if (!Array.isArray(d.branches) || d.branches.length === 0) return false
  if (!d.branches.every(isBranch)) return false
  // 兜底分支只能在最后；旧的扁平 when/steps/shortcut 一律不读（旧定义非法）
  if (d.branches.slice(0, -1).some((b) => b.when === undefined)) return false
  // 需要光标上下文的步骤只存在于手动运行：事件链没有光标，定义若同时带事件触发就是
  // 「能写出、永远跑不了」——在读形状这一层就拒掉，不给运行期留一个静默分支。
  const needsCaret = d.branches.some((b) => b.steps.some((s) => CARET_STEP_COMMANDS.has(s.cmd)))
  if (needsCaret && !(d.triggers.length === 1 && d.triggers[0] === 'manual')) return false
  return true
}

/**
 * 只认曾经落库的旧形状（扁平 steps/shortcut、kind 触发器）。复制/重放时原样保存，
 * 绝不把它当成可执行规则：readAutomation 仍只认 isAutomationDef。
 * 不做自动迁移：旧快捷键与事件语义已改变，猜着转会执行用户未授权的动作。
 */
export function isHistoricalAutomationDef(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const d = v as Record<string, unknown>
  if (typeof d.enabled !== 'boolean' || !Array.isArray(d.triggers) || d.triggers.length === 0) return false
  const legacyTrigger = (v: unknown): boolean => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false
    const t = v as Record<string, unknown>
    const nonempty = (x: unknown): boolean => typeof x === 'string' && x !== ''
    if (t.kind === 'prop') return nonempty(t.prop) && (t.to === undefined || typeof t.to === 'string' || typeof t.to === 'boolean')
    if (t.kind === 'tag') return nonempty(t.tag) && (t.on === 'added' || t.on === 'removed')
    if (t.kind === 'child.added') return (t.parent === undefined || nonempty(t.parent) || isQueryNode(t.parent)) && (t.followRefs === undefined || t.followRefs === true)
    return false
  }
  if (!d.triggers.every((t) => (isAutomationTrigger(t) && !isClickTrigger(t)) || legacyTrigger(t))) return false
  if (d.branches !== undefined) {
    // 旧 kind 尚在的分支定义也曾作为遗留值读入；不能把任意新版错误当成旧定义。
    return d.triggers.some(legacyTrigger) && Array.isArray(d.branches) && d.branches.length > 0
      && d.branches.every(isBranch) && d.branches.slice(0, -1).every((b) => b.when !== undefined)
      && d.steps === undefined && d.shortcut === undefined && d.when === undefined
  }
  if (!Array.isArray(d.steps) || !d.steps.every(isStep) || (d.when !== undefined && !isQueryNode(d.when))) return false
  if (d.shortcut !== undefined) {
    if (!d.shortcut || typeof d.shortcut !== 'object' || Array.isArray(d.shortcut)) return false
    const s = d.shortcut as Record<string, unknown>
    if (typeof s.slot !== 'string' || s.slot.trim() === '' || typeof s.priority !== 'number' || !Number.isInteger(s.priority)) return false
  }
  return true
}

/**
 * 「是不是自动化块」的判定住在 `model.ts`（`isAutomationBlock`，零依赖叶子——
 * `canWriteText`／`hasIdentity` 要用它）；这里不重定义，只读定义：
 * 形状不合法给 `null`（降级显示「定义读不出来」，与 `readSpec` 同一条宽容）。
 */
export function readAutomation(b: Block): AutomationDef | null {
  return isAutomationDef(b.props?._automation) ? (b.props._automation as AutomationDef) : null
}

/**
 * 这条触发器的容纳链穿不穿传递型引用行。
 *
 * 只有一个读法：引擎判定与面板展示都问它（「这一格现在开没开」与「链怎么走」
 * 不许各算一遍）。缺省关——「写」的默认保守，见触发器的 `followRefs` 注释。
 */
export function isClickTrigger(tr: AutomationTrigger | undefined): tr is ClickTrigger {
  return tr !== undefined && typeof tr === 'object' && tr.on === 'click'
}

/** 点击状态图标入口（唯一一条）、或 undefined（这条规则没有点击入口） */
export function clickPropOf(def: AutomationDef | null | undefined): string | undefined {
  if (!def) return undefined
  const tr = def.triggers.find(isClickTrigger)
  return tr?.propId
}

export function followsRefs(tr: AutomationTrigger): boolean {
  return tr !== 'manual' && !isClickTrigger(tr) && tr.followRefs === true
}

/**
 * 这条触发器只认直接父位，还是认整条容纳链。
 * 容纳链根在前，链尾＝新块真正落在谁下面；`followRefs` 展开引用行后链尾是它指向的目标，
 * 所以两格同开时按目标判定，不需要另立形状。
 */
export function isDirectOnly(tr: AutomationTrigger): boolean {
  return tr !== 'manual' && !isClickTrigger(tr) && tr.directOnly === true
}

/** 有没有手动触发（决定它进不进命令面板投影；事件-only 的规则不进面板） */
export function hasManualTrigger(def: AutomationDef): boolean {
  return def.triggers.some((tr) => tr === 'manual')
}

/* ------------------------------------------------------------ 分支选择 */

/**
 * **第一条命中的分支**：按书写顺序判断，`when` 命中即停；最后一条缺省 `when` 的
 * 分支是无条件兜底（前面的非法缺省由校验器挡住，这里也跳过）。
 *
 * 只看条件，不执行：步骤失败是「这条坏了」，调用方必须停在那里报错，
 * 不许静默落到下一条（否则坏规则会被后面的兜底掩盖）。
 */
export function firstMatchingBranch(
  branches: readonly AutomationBranch[],
  matchesWhen: (when: QueryNode) => boolean,
): AutomationBranch | undefined {
  const last = branches.length - 1
  for (let i = 0; i < branches.length; i++) {
    const branch = branches[i]!
    if (branch.when === undefined) {
      if (i === last) return branch
      continue
    }
    if (matchesWhen(branch.when)) return branch
  }
  return undefined
}

/**
 * 替换指定分支的条件（整份定义写回时的纯形状操作）。
 * 编辑面与条件树共用——分支下标由调用方给，这里不假设总是首支。
 */
export function withBranchWhen(def: AutomationDef, index: number, when: QueryNode | undefined): AutomationDef {
  if (index < 0 || index >= def.branches.length) return def
  return {
    ...def,
    branches: def.branches.map((b, i) => {
      if (i !== index) return b
      const { when: _drop, ...rest } = b
      return when === undefined ? rest : { ...rest, when }
    }),
  }
}

/**
 * 条件里有没有「内容依赖」的原子（正文／格式／外链／行内引用）——
 * 「新建子块」触发器的配置提示用：打字新建的块出生时没有正文，
 * 这类条件在触发那一刻多半不成立（粘贴/模板建的块有正文，所以是提示不是拦截）。
 *
 * ⚠️ 只看**目标块自己**的内容原子：套在 `{up}` 里的原子说的是容纳链上的祖先——祖先有正文，
 *    出生那一刻就能命中，不算错配（遍历共享 `visitTriggerQuery`，up 子树切作用域后自然跳过）。
 *    `{not}` 下的语义会翻转（「不含XX」对空块恒真），提示措辞因此写成「多半」而不是断言。
 */
export function mentionsContentAtoms(node: QueryNode): boolean {
  let hit = false
  visitTriggerQuery(node, (n, ctx) => {
    if (ctx.scope !== 'self') return
    if ('text' in n || 'search' in n || 'mark' in n || 'link' in n || 'ref' in n || 'related' in n) {
      hit = true
      return false
    }
  })
  return hit
}

/* ------------------------------------------------------------ canonical */

/**
 * canonical 形状：键序固定，比较「定义变没变」不受写字面量顺序影响。
 *
 * `_automation` 要进 KB、进撤销；步骤参数的引用保留对象形状
 * （`{ref}` 与字面量在 JSON 里本来就有别），只修键序。
 */
export function canonicalAutomation(def: AutomationDef): AutomationDef {
  const triggers: AutomationTrigger[] = def.triggers.map((tr): AutomationTrigger => {
    if (tr === 'manual') return 'manual'
    if (isClickTrigger(tr)) return { on: 'click', propId: tr.propId }
    return {
      on: tr.on,
      query: canonicalNode(tr.query),
      ...(tr.birth === true ? { birth: true as const } : {}),
      ...(tr.followRefs === true ? { followRefs: true as const } : {}),
      ...(tr.directOnly === true ? { directOnly: true as const } : {}),
    }
  })
  const branches: AutomationBranch[] = def.branches.map((b) => {
    const recipeId = typeof b.recipeId === 'string' && b.recipeId !== '' ? b.recipeId : undefined
    return {
      ...(b.when !== undefined ? { when: canonicalNode(b.when) } : {}),
      // 旧引用形状在写回时归一成值表达式（读兼容在 valueExprOf，落盘只留新形状）
      steps: b.steps.map((s) => ({
        cmd: s.cmd,
        args: Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, valueExprOf(v) ?? v])),
      })),
      ...(recipeId === undefined ? {} : { recipeId }),
    }
  })
  return {
    enabled: def.enabled,
    triggers,
    branches,
  }
}

/* ------------------------------------------------------------ 造块 */

/**
 * 造一个**自动化块**（内容对象：有名字、能进回收站、定义住 props）。
 *
 * 正文＝名字——它没有别名入口，在这一行打字是唯一的改名路径
 * （判据见 `canWriteText`：名字就是那一行，与其他行同一条写路径）。
 */
export function mkAutomationBlock(opts: {
  name: string
  def: AutomationDef
  icon?: string
}): Block {
  const props: Block['props'] = { _automation: canonicalAutomation(opts.def) }
  if (opts.icon !== undefined && opts.icon !== '') props._icon = opts.icon
  return mkBlock(textRuns(opts.name), { props })
}

/**
 * 自动化块的**显示名**（＝正文纯文本投影）。
 *
 * 名字住在正文里（与查询块同一条口径）；投影不落盘，改名即生效。
 */
export function automationName(b: Block): string {
  return plainText(b.content).trim()
}

/** 读出这一块挂的图标（缺省 ⚡——自动化的身份色，投影与块标共用一份） */
export function automationIcon(b: Block): string {
  return prop<string>(b, '_icon') ?? 'lucide:zap'
}
