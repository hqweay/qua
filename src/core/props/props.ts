/**
 * **属性（property）、标签属性（tag properties）、块属性（block properties）**。
 *
 * 三个词指的是三样东西，别混：
 *   · **属性** —— 那个全局定义：一个住在森林顶层的普通块，正文＝显示名、`_kind`＝种类；
 *   · **标签属性** —— 某个标签（或页）**声明**了哪些属性可用（`_fieldDefs`）；
 *   · **块属性** —— 某个块自己有哪些属性的**值**（`props[propId]`）。
 *
 * 根不变量：**属性的身份是全局 `propId`，不是它的名字。**
 *   · `propId` ＝ 定义块的 **id**（不另造 id 空间）；
 *   · 定义块不能住在任何一个使用者的子树里，否则删掉那个标签会带走别人的定义；
 *   · 声明只提供「可用性」，值永远在**块上**（一块一槽）。
 *
 * 标签属性**不向成员继承**：`fieldRows` 只算**块实际打着的标签**，没有祖先闭包。
 * ⇒ 叫「标签属性」说的是「这个标签名下的属性清单」，不是「所有成员都有的属性」。
 *
 * ⚠️ `_fieldDefs` 里存的是 **ref（id）**，不是名字：改名零迁移，重名不撞车。
 * ⚠️ 本文件零 DOM：属性面板只消费这里的派生结果，写入通过命令。
 */
import {
  ASSET_PROP,
  COLOR_PROP,
  POSTER_PROP,
  ICON_PROP,
  isDeleted,
  hasList,
  isPropDefBlock,
  prop,
  type Block,
  type BlockProps,
} from '../model/model.ts'
import { displayNameOf } from '../identity/alias.ts'
import { plainText, textRuns } from '../model/runs.ts'
import { walkForest } from '../model/walk.ts'
import { derivedId, pad, uuidv7Hex } from '../model/ids.ts'
import { todayISO } from '../identity/journal.ts'
import { allTags, hasTag, resolveTagIds, tagIdsOf, tagTargetsById } from '../identity/tags.ts'
import { t } from '../infra/msg.ts'
import { sameValue } from '../infra/same-value.ts'
import { checkExternalUrl } from '../relations/link.ts'
import { nextTransparentRef, type RefLookup } from '../relations/transparent-ref.ts'
import { isUseId, useIsUnique, type UseId } from './uses.ts'
import { isEngineProp, isQueryableSystemProp, readSystemField, ENGINE_CREATED, ENGINE_MODIFIED, type FieldRead } from './fields.ts'
import type { RollupEvaluator } from '../rollup.ts'
import { FORMULA_PROP, evaluateFormulaValue } from './formula.ts'
import { valueExprOf } from './value-expr.ts'
export { DURATION_FORMAT, FORMULA_PROP, evaluateFormulaValue, formulaIsDuration, isFormulaValue, readFormula, type FormulaEvalDeps } from './formula.ts'

/**
 * 选项记录域：类型、形状判据、墓碑住 `./choices.ts`；
 * 本文件从那里再导出，**对外的符号名不变**（`core/index.ts` 只转一手）。
 */
export {
  CHOICES_PROP,
  choiceColorCss,
  choicesOf,
  allChoicesOf,
  isChoicesValue,
  newChoiceId,
  parseChoices,
  patchChoice,
  setChoices,
  type PropChoice,
} from './choices.ts'
import { allChoicesOf, choicesOf, type PropChoice } from './choices.ts'
/**
 * `ref` 的旧候选域形状（`_refTags`）住 `./ref-target.ts`；候选域本身（`_refDomain`）
 * 在 `./ref-domain.ts`，由 `core/index.ts` 直接转出（它依赖查询与视图的读面，
 * 从本文件再导出会绕成环）。
 */
export {
  REF_TAGS_PROP,
  REF_VIEW_PROP,
  isRefTagIds,
  isRefViewValue,
  refTagIds,
  type RefDefView,
} from './ref-target.ts'
import { REF_VIEW_PROP, isRefViewValue, type RefDefView } from './ref-target.ts'

/** 声明列表的系统属性（有序 ref 列表；pos ＝ 数组下标） */
export const FIELD_DEFS_PROP = '_fieldDefs'

/** `_fieldDefs` 的形状判据（读路径与落盘校验共用同一份）：非空字符串数组（ref＝定义块 id，悬空合法） */
export function isFieldDefRefs(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '')
}

/**
 * **声明的显示过滤**：`_fieldDefs` 的一个子集，成员块下不展示这些栏。
 *
 * 判据是**声明级**（每个标签各一份），不是定义级：同一属性被两个标签声明时，
 * 一个标签可以藏、另一个继续展示。它只回答「这个声明要不要贡献一行」，
 * 不回答「这个属性存不存在」——值、声明、抽屉与查询都不动。
 *
 * 缺省不落盘（没有隐藏 ＝ 全部可见）；数组序不承载语义，顺序的唯一来源仍是 `_fieldDefs`。
 */
export const FIELD_HIDDEN_PROP = '_fieldHidden'

/** `_fieldHidden` 的形状判据（与 `_fieldDefs` 同一形状：非空字符串 ref 列表，悬空由读侧忽略） */
export function isFieldHiddenRefs(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '')
}

/**
 * **提名代表字段**的系统属性（标签块上的单值指针：一条定义块 id）。
 *
 * 一块可以有多个选项字段，原子 idle 槽只有一格——槽回答「它现在处于什么状态」：
 * 默认取块自己 gutter 上第一枚已填单值 `select` 的图标（与块行同一个顺序），
 * 标签提名是显式覆盖（成员生命周期轴上有多个字段时指定哪一条代表它）。
 * 提名只认标签已声明（`_fieldDefs`）的单值 `select`（守卫在写入口
 * `setRepresentativeField`，读侧 `statusIconOf` 再验一遍，两处同一口径）；
 * 缺省不落盘（没有提名 ＝ 跟随块自己的状态图标）。
 */
export const REPRESENTATIVE_PROP = '_representative'

/** `_representative` 的形状判据：非空字符串（定义块 id；悬空合法，读侧按缺席处理） */
export function isRepresentativeValue(v: unknown): boolean {
  return typeof v === 'string' && v.trim() !== ''
}

/** 这个标签提名了哪条定义为代表字段（没提名/坏值 ⇒ 缺席） */
export function representativeOf(tag: Block): string | undefined {
  const v = prop<string>(tag, REPRESENTATIVE_PROP)
  return v !== undefined && v.trim() !== '' ? v : undefined
}

/**
 * **一个属性在哪儿被顺手改**（定义块上的系统属性）。
 *
 * 两个值：
 *   · `block-left` —— **快捷入口**画在块左侧的 gutter。给「一次点击就能改」的高频二元开关用；
 *   · `panel`（缺省）—— 只在右侧属性面板里，需要展开、填值。
 *
 * ⚠️ 它决定的是**入口画在哪**，不是「只有那一处能改」。曾经的规则是「一个值不开两个编辑面」
 *    ⇒ 归 `block-left` 的行从面板里排除，面板只写一句「在块左侧编辑」。那一句是死路：
 *    用户在卡里看到这条属性、却改不了它，得先想起来「左侧还有个小方框」。
 *    现在两处共存，前提是**读同一份行派生、写同一条命令、写完两边都重画**
 *    （`fieldRows` 是那份派生，`gutterFieldsOf` 只是它的一个视图）。
 */
export type UiPosition = 'block-left' | 'panel'

export const UI_POSITION_PROP = '_uiPosition'

/** `_uiPosition` 的形状判据（读路径与落盘校验共用同一份）：两值之一（缺省 `panel` 不落盘） */
export function isUiPositionValue(v: unknown): boolean {
  return v === 'block-left' || v === 'panel'
}

/**
 * 定义块声明的编辑位置：`block-left` ＝ 块标后的图标；`panel`（缺省）＝ 不上图标。
 *
 * ⚠️ `panel` **不是**「只在属性面板」：有值时它落在**块下属性行**。
 *    取消 `block-left` 勾选就是把这一条从图标挪到块下，而不是把它藏起来。
 */
export function uiPositionOf(def: Block | undefined): UiPosition {
  return def && prop<string>(def, UI_POSITION_PROP) === 'block-left' ? 'block-left' : 'panel'
}

/* ------------------------------------------------------------ 核心词汇 */

/**
 * **「任务状态」**：这件事做完了没有。
 *
 * 它是**全局属性**，不是块上的裸字段、也不是 `_` 结构槽 —— 判据：值域与语义是**用户词汇**
 * （「做完了」是什么意思，是给人看的），而且要能进查询、进导出、进属性面板。
 * 凡是「有定义块承载值域」的都走 prop-def，所以这里有定义块、有一个稳定 propId。
 *
 * ⚠️ id 由名字确定性派生：代码在重开之后要靠它找到这个定义，而名字是可改的
 *    （改显示名不动任何值，这是属性设计的前提）。
 * ⚠️ 定义块的正文（显示名）与标签名是**数据**，住在 `seed.ts` —— 它们会成为库里的内容，
 *    不是界面文案；界面语言变了，已存在的块名不会跟着变。
 */
export const TASK_STATUS_PROP_ID = derivedId('prop', 'core/task-status')

/**
 * 「勾选」：简单待办的布尔属性定义（与任务状态 select 相互独立）。
 *
 * 值直接住 `block.props[TODO_CHECK_PROP_ID]`（true＝已勾，未勾可缺省）；不需要选项记录。
 * 定义块按确定性 id 首次使用时物化到森林顶层（与任务状态同一条纪律）。
 */
export const TODO_CHECK_PROP_ID = derivedId('prop', 'core/todo-check')

/**
 * 任务状态的四个**选项 id**（select 的选项＝定义块 `_choices` 里的记录，值存记录 id）。
 *
 * 选项记录与定义块一样是**核心词汇**：默认 ⌘↵ 的循环与种子查询都要按 id 认「完成」，
 * 不能按正文认（显示名可改，改显示名不动任何值）。kind 前缀 `choice` 与定义块的
 * `prop` 分域哈希，同名不撞。
 */
export const TASK_STATUS_TODO_ID = derivedId('choice', 'core/task-status/todo')
export const TASK_STATUS_DOING_ID = derivedId('choice', 'core/task-status/doing')
export const TASK_STATUS_DONE_ID = derivedId('choice', 'core/task-status/done')
/** 「放弃」：这件事**关掉**且没做成 —— 与「完成」同属终态，种子查询把两者都算关闭 */
export const TASK_STATUS_ABANDONED_ID = derivedId('choice', 'core/task-status/abandoned')

/**
 * 定义块上的**缺省值**槽：声明了这一栏却没填的块，读侧按它取值（select 存选项块 id）。
 * 没写这一槽的定义，未填仍是未填 —— 看板落「未设置」列、`empty` 照常可用。
 * 归一发生在 `readField`（读侧），与布尔属性「声明即 `false`」是同一条原理。
 */
export const DEFAULT_PROP = '_default'

/** `_default` 的值判据：缺省是**单个标量**（select 的选项 id 是字符串；数字/布尔字段是字面量）。 */
export function isDefaultValue(v: unknown): boolean {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
}

/**
 * **一次算好的字段读取表**：谁声明了哪些属性、每个属性是什么 kind。
 *
 * 为什么要一张表：判断「这块有没有这一栏」要同时看三处 —— 块上的值、块的
 * `_ownProps`（自有槽）、**它打的标签上的 `_fieldDefs`**。前两处住在块上，
 * 第三处要沿标签查；逐块现查就是每次全库扫一遍。调用方**建一次、传下去**。
 *
 * ⚠️ 建一张表要扫两趟森林（标签块、定义块）。放在循环里调就会退化成 O(n²) ——
 *    与 `gutterFieldsOf` 那条警告同因。
 */
export interface FieldTable {
  /** 标签块 id → 它声明的属性 id（有序） */
  byTag: ReadonlyMap<string, readonly string[]>
  /**
   * **活着的**标签块 id（与 `tagsOf` 同一趟扫描得到的那些）。
   *
   * 判 `_tags` 这一档「有没有标签」要它：屏幕上画出来的标签是**能解析到块**的那些，
   * 悬空的归属（标签进了回收站）不画。查询若不看这张表，就会出现
   * 「屏幕上一个标签都没有、`{prop:{id:'_tags',exists:true}}` 却命中它」。
   */
  liveTags: ReadonlySet<string>
  /** 属性 id → kind（来自定义块） */
  kinds: ReadonlyMap<string, PropKind>
  /** 属性 id → 缺省值（定义块写了 `_default` 才有；`readField` 对「已声明未填」按它取值） */
  defaults: ReadonlyMap<string, unknown>
  /**
   * **用途 → 带这个用途的定义**（按定义序）。
   *
   * 同一用途允许多条定义（优先级本来就可以有两个独立维度），读法取先序第一条
   * 已声明的；要分开统计就换一个用途 id（`priority:ticket`），不靠「先到先得」
   * 在同一 id 里分两件事。
   */
  byUse: ReadonlyMap<UseId, readonly UseBinding[]>
  /** 属性 id → 基数（缺省 `one`；定义块写了 `_cardinality: 'many'` 才是多值） */
  cardinality: ReadonlyMap<string, Cardinality>
  /**
   * 属性 id → **原始 `_rollup` 值**（定义块上有才收；验形在 `core/rollup.ts` 的
   * `parseRollup`，这里只判「是个对象」）。
   *
   * 存原始值而不是规格：`props.ts` 不依赖 `query.ts`（谓词形状的验形在汇总核里），
   * 一个坏 `_rollup` 只让这一栏不可用，不让整库打不开。
   */
  rollups: ReadonlyMap<string, unknown>
  /**
   * 属性 id → **原始 `_formula` 值**（定义块上有才收；验形在 `core/props/formula.ts`，
   * 与 rollups 同一条「只收对象」口径）。公式求值只读宿主块自己的格子，不需要环境注入，
   * 故 `readField` 直接现算——与 rollups 的注入式求值器是两种来源的真实差别，不是疏漏。
   */
  formulas: ReadonlyMap<string, unknown>
  /** 属性 id → 格式（`_format`；公式把时刻结果折成日期串时按这一份分 datetime／date） */
  formats: ReadonlyMap<string, string>
  /**
   * 属性 id → **手配单位**（`_unit`，修剪后至多 16 字）：显示后缀标注，与画法正交。
   * 有效单位（含统计继承、时长自动）在行派生解析，这张表只收定义块上写了的原文。
   */
  units: ReadonlyMap<string, string>
  /**
   * 汇总求值器（装配层注入；缺省 ⇒ 有声明但值不可用，不猜 0）。
   *
   * 它是**读时**求值：`props[propId]` 不存值，`readField` 遇到 `rollups` 命中时调用。
   */
  evaluateRollup?: RollupEvaluator
  /**
   * 属性 id → 目标值（定义块写了 `_target` 才有；正有限数，验形在 `isTargetValue`）。
   *
   * 显示轴的配置，和 `rollups` 一样从定义块收集、传给渲染层；不进值、
   * 不参与查询/排序——查询按实际数排，目标只决定画多满。
   */
  targets: ReadonlyMap<string, number>
  /**
   * 属性 id → **目标属性 id**（定义块写了 `_targetProp` 才有：分母取同块该属性的值，
   * 逐块解析在行派生 `targetValueOf`，这里只收集引用）。与 `targets` 常数互斥（写侧维护）。
   */
  targetProps: ReadonlyMap<string, string>
}

/** 一条带着某个用途的定义 */
export interface UseBinding {
  defId: string
}

/** 从森林建一份字段读取表（标签声明 ＋ 定义 kind／缺省值／用途各扫一趟） */
export function fieldTableOf(forest: readonly Block[]): FieldTable {
  const byTag = new Map<string, readonly string[]>()
  const liveTags = new Set<string>()
  for (const tag of allTags(forest)) {
    liveTags.add(tag.id)
    byTag.set(tag.id, declaredFieldIds(tag))
  }
  const kinds = new Map<string, PropKind>()
  const defaults = new Map<string, unknown>()
  const cardinality = new Map<string, Cardinality>()
  const byUse = new Map<UseId, UseBinding[]>()
  const rollups = new Map<string, unknown>()
  const formulas = new Map<string, unknown>()
  const formats = new Map<string, string>()
  const units = new Map<string, string>()
  const targets = new Map<string, number>()
  const targetProps = new Map<string, string>()
  for (const def of allPropDefs(forest)) {
    kinds.set(def.id, propKindOf(def))
    const fmt = formatOf(def)
    if (fmt !== undefined) formats.set(def.id, fmt)
    const rawUnit = prop<unknown>(def, UNIT_PROP)
    if (isUnitValue(rawUnit)) units.set(def.id, rawUnit.trim())
    const dflt = prop<unknown>(def, DEFAULT_PROP)
    if (dflt !== undefined) defaults.set(def.id, dflt)
    const card = cardinalityOf(def)
    if (card === 'many') cardinality.set(def.id, card)
    const rawRollup = prop<unknown>(def, ROLLUP_PROP)
    if (typeof rawRollup === 'object' && rawRollup !== null && !Array.isArray(rawRollup)) {
      rollups.set(def.id, rawRollup)
    }
    const rawFormula = prop<unknown>(def, FORMULA_PROP)
    if (typeof rawFormula === 'object' && rawFormula !== null && !Array.isArray(rawFormula)) {
      formulas.set(def.id, rawFormula)
    }
    const rawTarget = prop<unknown>(def, TARGET_PROP)
    if (isTargetValue(rawTarget)) targets.set(def.id, rawTarget)
    const rawTargetProp = prop<unknown>(def, TARGET_PROPERTY_PROP)
    if (typeof rawTargetProp === 'string' && rawTargetProp.trim() !== '') targetProps.set(def.id, rawTargetProp)
    const use = useOf(def)
    if (use === undefined) continue
    const binding: UseBinding = { defId: def.id }
    const list = byUse.get(use)
    if (list) list.push(binding)
    else byUse.set(use, [binding])
  }
  return { byTag, liveTags, kinds, defaults, byUse, cardinality, rollups, formulas, formats, units, targets, targetProps }
}

/**
 * **「这一块有没有这一栏」的唯一判据**（值 ≥ 自有槽 ≥ 标签声明）。
 *
 * 三处来源是**同一个问题的三种存储形态**，不是三个问题：
 *   · 有值（含 `false`）：写过的块；
 *   · `_ownProps`：面板「加一条属性」只登记槽、不写值；
 *   · 标签的 `_fieldDefs`：成员自动获得这一栏，块上什么都不写（成员是动态的）。
 *
 * ⚠️ 只认前两处就会出现「屏幕上一个空心方框、查询说这块没有这一栏」——
 *    `gutterFields`（画方框）读的是本函数，查询的 `exists` 也必须读它。
 */
export function fieldDeclared(block: Block, propId: string, table: FieldTable): boolean {
  if (block.props !== undefined && propId in block.props) return true
  if (ownPropIds(block).includes(propId)) return true
  for (const tagId of tagIdsOf(block)) {
    if (table.byTag.get(tagId)?.includes(propId) === true) return true
  }
  return false
}

/** 读一格字段的结果：`declared` 说有没有这一栏，`value` 说值是什么 */

/**
 * 读一格字段。两类「没填过」在**读侧**归一：
 *
 * · **布尔属性没有「未填」这一态**：声明了就等价于 `false`；
 * · 定义写了**缺省值**（`_default`）的：声明了就按缺省读（select 是选项块 id）。
 *
 * 为什么归一必须在这里、而不是在各写路径上「声明时补写」：
 * 标签声明的属性**落不到成员块上**（成员是动态的，且每来一个新成员都要补写一遍）。
 * 写路径只能覆盖自有槽；读侧归一才覆盖两种来源。写路径也不必造一个用户没做过的值 ——
 * 数据里「没点过」仍然是没点过，**解释**上由归一口径给出（布尔是未完成、带缺省的是缺省项）。
 *
 * ⚠️ 归一只对「没写过值」的块生效；没有缺省的定义，未填仍是未填（`undefined`）。
 *    查询、看板分组、`useValue` 都走这里 ⇒ 同一块在所有读法里是同一个答案。
 */
/**
 * 公式求值的**在途栈**（按字段表一份）：公式的源头经同一次 `readField` 递归读入
 * （公式可引用公式／汇总），成环是正常状态不是异常——在途集合里再出现同一
 * 「块＋属性」就判不可用，返回「—」。键随表走、不放模块作用域：两份表嵌套求值互不借道。
 */
const formulaBusyByTable = new WeakMap<FieldTable, Set<string>>()
function formulaBusyOf(table: FieldTable): Set<string> {
  let busy = formulaBusyByTable.get(table)
  if (!busy) {
    busy = new Set()
    formulaBusyByTable.set(table, busy)
  }
  return busy
}

export function readField(block: Block, propId: string, table: FieldTable): FieldRead {
  // 系统槽（`_date`／`_kind`／`_tags`…）走模型判据，不读 `props` 裸键
  const system = readSystemField(block, propId, table)
  if (system) return system
  /**
   * **汇总来源**：值不落盘，读时算。派生优先于 `props[propId]`——旧库或手写 JSON
   * 里残留的值不能冒充派生值（写路径本来就不该写它）。
   *
   * 求值器没注入 ⇒ `declared: true` 但 `value: undefined`：有这一栏、值不可用，
   * 不猜 0，也不把「不知道」当成「没有」。
   */
  const rawRollup = table.rollups.get(propId)
  if (rawRollup !== undefined) {
    const result = table.evaluateRollup?.(block, rawRollup)
    return {
      declared: true,
      value: result?.value,
      ...(result?.detail ? { detail: result.detail } : {}),
      ...(result?.pending ? { pending: true as const } : {}),
    }
  }
  /**
   * **公式来源**：值由同一块自己的格子算出、读时算。与汇总的差别只在环境：
   * 公式不需要森林／条件匹配，源头经本函数递归读（组合与环护栏都在这一层），
   * 故不设注入求值器——裸 `fieldTableOf` 建的表（测试、内部判定）也算得出同一个数。
   * 两份来源同时在场（坏数据）时汇总先行：写侧保证互斥，这里只定读侧胜负，
   * 不让「哪份赢」变成第二条判据。
   */
  const rawFormula = table.formulas.get(propId)
  if (rawFormula !== undefined) {
    const expr = valueExprOf(rawFormula)
    if (!expr) return { declared: true, value: undefined }
    const busy = formulaBusyOf(table)
    const key = `${block.id}:${propId}`
    if (busy.has(key)) return { declared: true, value: undefined }
    busy.add(key)
    try {
      const value = evaluateFormulaValue(expr, {
        nowMs: Date.now(),
        kindOfProp: (id) => table.kinds.get(id),
        readProp: (id) => readField(block, id, table).value,
        targetKind: table.kinds.get(propId),
        targetFormat: table.formats.get(propId),
      })
      return { declared: true, value }
    } finally {
      busy.delete(key)
    }
  }
  const has = block.props !== undefined && propId in block.props
  if (has) return { declared: true, value: block.props?.[propId] }
  const declared = fieldDeclared(block, propId, table)
  if (!declared) return { declared, value: undefined }
  if (table.kinds.get(propId) === 'checkbox') return { declared, value: false }
  return { declared, value: table.defaults.get(propId) }
}

/**
 * **用途值**：这一块在那个用途上的值（`undefined` ＝ 没有这一栏／没填过）。
 *
 * 标签声明、`_default` 缺省、自有槽三种来源在这里已经归一，消费者不需要各自
 * 再判一次「有没有这一栏」。
 *
 * 同一用途有多条定义时取**先序第一条已声明的**：同一 id 里的两条不是两个答案；
 * 想要两个答案就换 id（`priority:ticket`）。库级唯一的用途由写入口保证只有一条。
 */
export function useValue(block: Block, use: UseId, table: FieldTable): unknown {
  for (const binding of table.byUse.get(use) ?? []) {
    const { declared, value } = readField(block, binding.defId, table)
    if (declared) return value
  }
  return undefined
}

/**
 * 库级唯一的用途被**别的定义**占用了吗（写入口的唯一性判据）。
 *
 * 只对注册成 `unique` 的用途生效：优先级这类用途本来就允许两条定义各自带着，
 * 未登记的用途没有任何约束。唯一性口径住在用途声明里，写入口不各记一份例外。
 */
export function useTakenBy(defs: readonly Block[], use: UseId, selfId: string): Block | undefined {
  if (!useIsUnique(use)) return undefined
  return defs.find((d) => d.id !== selfId && useOf(d) === use)
}

/**
 * **七个 kind**（集合封闭）：判据是**值的存储形状**（或校验/查询算子的
 * 本质）不同；只是编辑器/渲染增强的归**格式**。
 *
 *   text（含 url/email/phone 格式）／number／date（含 datetime 格式）／checkbox／
 *   select（记录域）／ref（任意块 id）／asset（两态来源引用）
 *
 * ⚠️ `url`／`datetime`／`image`／`email`／`phone` **不是 kind**：它们各自只是某个
 *    kind 的格式。把其中任何一个写成 kind 都是退回了旧形状。
 */
export type PropKind = 'text' | 'number' | 'date' | 'checkbox' | 'select' | 'ref' | 'asset'

export const PROP_KINDS: readonly PropKind[] = ['text', 'number', 'date', 'checkbox', 'select', 'ref', 'asset']

/**
 * 已退役的 kind 名（只给**读路径**认）：
 * `url` 降格成 `text` 的 `url` 格式。旧桌面库的 `_kind: 'url'`
 * 仍在磁盘上，冷启动不能判 corrupt —— 所以形状判据宽容它，`propKindOf` 归一成 text。
 */
const LEGACY_KINDS: readonly string[] = ['url']

/** 形状判据（含退役名）：**落盘校验与写侧入口共用**，退役名不算坏形状 */
export function isPropKind(v: unknown): v is PropKind {
  return typeof v === 'string' && ((PROP_KINDS as readonly string[]).includes(v) || LEGACY_KINDS.includes(v))
}

/** 当前这一代的 kind（不含退役名）：新建定义只许走这里 */
export function isCurrentPropKind(v: unknown): v is PropKind {
  return typeof v === 'string' && (PROP_KINDS as readonly string[]).includes(v)
}

/** 定义块上的**格式**槽（同值形状内的约束与渲染增强；展示不落盘，格式是类型的一部分） */
export const FORMAT_PROP = '_format'

/**
 * 定义块上的**汇总来源**槽：值不落盘，读时从一批块折叠出来。
 *
 * 与 `_fetch`（命令物化）／`_formula`（派生计算）同一条来源轴，互斥；
 * 有 `_rollup` 不配 `_default`（派生值没有「未填」这一态）。
 */
export const ROLLUP_PROP = '_rollup'

/**
 * 定义块上的**目标值**槽：进度的比较基准（如打卡目标 8 杯）。
 *
 * 它是**配置**，不是值：住在定义块上、所有持有该属性的块共用；不进块的 `props`，
 * 所以 `sum`/`count` 读到的仍是实际数、可加——把基准混进值会让汇总读到一堆比率。
 * 与 `_format` 同类（显示轴），只影响画法不影响值形状；必须是正有限数，0 会让比率除零。
 */
export const TARGET_PROP = '_target'

/**
 * 定义块上的**目标属性**槽：进度的比较基准取自同一块的另一条属性（如任务的计划工时）。
 *
 * 与 `_target`（常数）是同一个问题的两种来源，互斥二选一（写侧互清）：
 * 常数是定义级政策（每天打卡 8 杯，对所有块一样），目标属性是块级事实（这单计划 3 小时）。
 * 目标的本质是「这次比较的分母」，不是「一个写死的数」；分母的最终解析在行派生
 * （`targetValueOf`，`rows.ts`）收成一个数，值层与渲染层都不认识这两种来源。
 */
export const TARGET_PROPERTY_PROP = '_targetProp'

/**
 * 定义块上的**单位**槽：数值显示的后缀标注（如「杯」），与 `_format`（画法）正交、分列存放。
 *
 * 单位不是值的一部分：只影响显示、不进查询/排序/合计（值层永远是裸数，统计读到的仍是实际数）。
 * 有效单位在行派生解析（`effectiveUnitOf`）：手配优先；公式时长派生自动量级；统计对源属性继承。
 * 时长自动档在场时手配后缀不生效（规范分钟数贴后缀会说谎，界面也不给那一格配单位的行）。
 */
export const UNIT_PROP = '_unit'

/** `_unit` 的值判据：非空修剪后至多 16 字（防一句话塞进格子；只挡形状，语义不管） */
export function isUnitValue(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '' && v.trim().length <= 16
}

/** `_target` 的值判据：正有限数（0／负数／NaN／Infinity 都不是可比的目标） */
export function isTargetValue(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

/**
 * **kind 注册表**：一条声明说清这个 kind 能装什么。
 *
 * 为什么要一张表而不是散装 `if (kind === 'select')`：值形状、格式允许集、基数允许集
 * 是**同一件事的三个面**，散在编辑器/查询/渲染各写一份，迟早有一份漏掉——
 * 那时出现的症状是「界面上能填、查询算不出来」。
 *
 * `formats` 用封闭集：写进去一个不在表里的格式就是坏形状（读侧回落 undefined）。
 * 空数组 ＝ 这个 kind 没有格式轴。
 */
export interface PropKindSpec {
  /** 值的标量形状（多值时逐项校验）；**空值判定不在这里**（`hasValue` 管） */
  isValue: (v: unknown) => boolean
  /** 允许的格式（空＝没有格式轴） */
  formats: readonly string[]
  /** 允许多值（`_cardinality: 'many'`）；`false` 时写路径挡住 */
  many: boolean
}

const isStringValue = (v: unknown): boolean => typeof v === 'string'

export const PROP_KIND_SPECS: Readonly<Record<PropKind, PropKindSpec>> = {
  // 格式轴：plain（缺省）／url／email／phone —— 都在同一个字符串形状里
  text: { isValue: isStringValue, formats: ['plain', 'url', 'email', 'phone'], many: true },
  // number 的格式＝画法：plain（裸数，缺省）／progress（条）／ring（环）／dots（点阵）／
  // duration（时长自动单位：分钟规范值按量级显示）。它们都是同一份数值的视觉编码，
  // 不是新值形状；duration 只由「时长公式未设 unit」写侧盖上，进度画法只在有目标时有意义。
  number: {
    isValue: (v) => typeof v === 'number' && Number.isFinite(v),
    formats: ['plain', 'progress', 'ring', 'dots', 'duration'],
    many: true,
  },
  date: { isValue: isStringValue, formats: ['date', 'datetime'], many: false },
  checkbox: { isValue: (v) => typeof v === 'boolean', formats: [], many: false },
  // 值＝记录 id（不透明）；域住在定义块的 `_choices`
  select: { isValue: isStringValue, formats: [], many: true },
  // 值＝任意块 id；实体档（inline 岛）是看法层的事，不改值形状
  ref: { isValue: isStringValue, formats: [], many: true },
  // 两态来源引用：资产库 hash 或 http(s) URL —— 同一个字符串形状，按 scheme 现算分派
  asset: { isValue: isStringValue, formats: ['image', 'file', 'any'], many: true },
}

/** 这个 kind 允许多值吗（基数轴的 per-kind 允许集） */
export function allowsMany(kind: PropKind): boolean {
  return PROP_KIND_SPECS[kind].many
}

/**
 * 一格的标量值合不合这个 kind 的形状。
 *
 * ⚠️ 只管**形状**，不管「有没有值」：空串／空数组是「没填」，由 `hasValue` 判。
 *    多值的每一项过这一关，数组本身在这一关之外（`valuesOk`）。
 */
export function isKindValue(kind: PropKind, value: unknown): boolean {
  return PROP_KIND_SPECS[kind].isValue(value)
}

/** 一格值（单值或多值）整体合不合：多值时逐项校验，空数组合法（＝没填） */
export function valuesOk(kind: PropKind, value: unknown): boolean {
  if (Array.isArray(value)) return value.every((v) => isKindValue(kind, v))
  return isKindValue(kind, value)
}

/* ------------------------------------------------------------ 定义块 */

/**
 * 造一个属性定义块（**森林顶层**，正文＝显示名；`propId` 就是它的 id）。
 *
 * `id` 只给**核心词汇**用：它们的 id 必须跨重开稳定（名字 → id 走 `derivedId`），
 * 而普通用户新建的定义仍拿到随机 id —— 那条路不需要、也不该承诺稳定性。
 * 参数放在最后，现有调用点（`label`／`kind`／`extra`）不受影响。
 */
export function mkPropDef(label: string, kind: PropKind = 'text', extra: BlockProps = {}, id?: string): Block {
  const now = Date.now()
  return {
    id: id ?? uuidv7Hex(),
    content: textRuns(label),
    children: [],
    created: now,
    modified: now,
    props: { _kind: kind, ...extra },
  }
}

/** 是不是属性定义块（**看数据 `_kind`**，不看名字、也没有额外的标记） */
export function isPropDef(b: Block): boolean {
  return isPropDefBlock(b)
}

/** 定义块上的**显示名**（**正文即 label**，不存第二份） */
export function propLabel(def: Block): string {
  return plainText(def.content).trim()
}

/**
 * 定义**专属标签**（`_exclusiveTo`）：缺省＝全局，有值＝只有该标签可以声明/复用它。
 *
 * ⚠️ 这是**定义准入**状态，不是第二份适用性：哪些块显示这一行仍只由
 *    `_fieldDefs`（声明）∪ `_ownProps`（自有值）回答。`fieldRows` 不读这个键。
 *    读它的是 create/declare/picker 三个入口。
 */
export const EXCLUSIVE_TO_PROP = '_exclusiveTo'

/** `_exclusiveTo` 的形状判据（非空字符串；标签块 id） */
export function isExclusiveTagRef(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

/** 定义的专属标签 id（缺省＝全局） */
export function exclusiveTagOf(def: Block | undefined): string | undefined {
  const raw = def ? prop<unknown>(def, EXCLUSIVE_TO_PROP) : undefined
  return isExclusiveTagRef(raw) ? raw : undefined
}

/** 这条定义是不是标签专属（有 `_exclusiveTo`） */
export function isExclusiveDef(def: Block | undefined): boolean {
  return exclusiveTagOf(def) !== undefined
}

/** 这个标签能不能声明/复用这条定义（全局＝任何标签；专属＝仅 owner） */
export function canTagUseDef(def: Block | undefined, tagId: string): boolean {
  const owner = exclusiveTagOf(def)
  return owner === undefined || owner === tagId
}

/**
 * 定义的 kind（落盘缺省按 text：旧数据/手写定义不该让面板整段消失）。
 *
 * ⚠️ **退役名在这里归一**：`_kind: 'url'` 读成 `text`（格式由 `formatOf` 给 `url`）。
 *    这是读路径兼容，不是迁移 —— 磁盘上的那个字符串不动。
 */
export function propKindOf(def: Block): PropKind {
  const k = prop<unknown>(def, '_kind')
  if (k === 'url') return 'text'
  return isCurrentPropKind(k) ? k : 'text'
}

/**
 * 定义的格式（`_format`）：同值形状内的约束与渲染增强。
 *
 * 三种「没有格式」要分开：
 *   · 这个 kind 没有格式轴（checkbox/select/ref）⇒ 写了也不认，返回 undefined；
 *   · 格式名不在允许集里（坏数据）⇒ 回落 undefined（按缺省格式画，不崩）；
 *   · 旧形状的 `_kind: 'url'` 没写过 `_format` ⇒ 按 `url` 解释（遗留值在场）。
 *
 * `number` 的单位/小数位格式**未拍板**：这一格原样放行，等拍板后再收窄。
 */
export function formatOf(def: Block): string | undefined {
  const kind = propKindOf(def)
  const raw = prop<unknown>(def, FORMAT_PROP)
  if (kind === 'number') return typeof raw === 'string' && raw !== '' ? raw : undefined
  const spec = PROP_KIND_SPECS[kind]
  if (spec.formats.length === 0) return undefined
  if (typeof raw === 'string' && spec.formats.includes(raw)) return raw
  if (kind === 'text' && prop<unknown>(def, '_kind') === 'url') return 'url'
  return undefined
}

/** 格式名的形状（写侧用）：非空字符串；按 kind 的允许集收窄在命令层做 */
export function isFormatValue(v: unknown): boolean {
  return typeof v === 'string' && v !== ''
}

/* ------------------------------------------------------------ 格式与值校验 */

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** 电话按「宽松形状」收：国家码、括号、空格、连字符都合法，不猜哪种规范 */
const PHONE_SHAPE = /^[+()\d][+()\d\s-]{2,}$/

/**
 * 一格文本值合不合声明的格式。
 *
 * **空串恒合法**：空是「没填」，不是「格式错」—— 把清空挡在格式校验里，
 * 用户就永远填不了第二遍（先得把错的那半截清掉，而清空也算错）。
 *
 * `url` 只收 `http:`／`https:`（与「打开链接」同一份白名单，
 * `relations/link.ts:checkExternalUrl`）：这里放行的协议，插入端和打开端都放行。
 */
export function textFormatOk(format: string | undefined, value: string): boolean {
  const s = value.trim()
  if (s === '') return true
  if (format === 'url') return checkExternalUrl(s).ok
  if (format === 'email') return EMAIL_SHAPE.test(s)
  if (format === 'phone') return PHONE_SHAPE.test(s)
  return true
}

/**
 * `asset` 的值：两态来源引用（内态资产库 hash ／ 外态 http(s) URL）。
 *
 * 判据只看**形状**，不看字节在不在库：本地性是值的状态维度，不是 kind 维度。
 * 缺失/腐烂是**显示态**（真图／缺失／不可用三态），不是写不进去的理由。
 *
 * 两态怎么分派也只在这里判一次：渲染侧拿 `assetRefKindOf` 决定「查索引」还是
 * 「直接用这个地址」，与写侧共用同一份协议白名单（`checkExternalUrl`）——
 * 分开放会写出「能存进去但画不出来」或「画得出来但存不进去」的值。
 */
export type AssetRefKind = 'internal' | 'external'

export function isInternalAssetHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{16,}$/i.test(value)
}

export function assetRefKindOf(v: unknown): AssetRefKind | null {
  if (typeof v !== 'string' || v === '') return null
  if (isInternalAssetHash(v)) return 'internal'
  return checkExternalUrl(v).ok ? 'external' : null
}

export function isAssetRef(v: unknown): boolean {
  return assetRefKindOf(v) !== null
}

/**
 * 一格 `asset` 值 → 一串合法引用（**单值与多值同一条读法**）。
 *
 * 显示面与值控件都从这里读：直接用 `String(value)` 会把多值数组压成 `a,b`，
 * 下一次写入就把 List 抹成单值。内链 hash 统一返回小写库键；外链保留原地址。
 * 坏形状不进显示面，但也不改值（写路径才管值）。
 */
export function assetRefsOf(value: unknown): string[] {
  return valueListOf(value).flatMap((ref) => {
    if (isInternalAssetHash(ref)) return [ref.toLowerCase()]
    return checkExternalUrl(ref).ok ? [ref] : []
  })
}

/**
 * **这一块引用了这份资产吗**：图片块身体槽 `_asset`／正文行内原子／属性值
 * （单值与多值同一条读法）。
 *
 * 三个「资产就绪要重画哪里」的判据共用它：装配层扫森林、卡片视图只同步引用的卡、
 * 平表只补引用的行。三处各写一遍时，`_asset` 身体槽曾只在其中两处判断——
 * 「图块引用的字节到了，但表格里那一行不重画」就活了下来。
 */
export function blockRefsAsset(b: Block, hash: string): boolean {
  const internal = isInternalAssetHash(hash)
  const target = internal ? hash.toLowerCase() : hash
  const same = (value: string): boolean =>
    value === hash || (internal && isInternalAssetHash(value) && value.toLowerCase() === target)
  const has = (value: unknown): boolean =>
    typeof value === 'string' ? same(value) : valueListOf(value).some(same)
  if (has(b.props?.[ASSET_PROP])) return true
  if (has(b.props?.[POSTER_PROP])) return true
  if (b.content.some((r) => r.t === 'asset' && has(r.asset))) return true
  return Object.values(b.props ?? {}).some(has)
}


/* ------------------------------------------------------------ 选项（select） */

/*
 * 选项**不再是块**：记录域与墓碑住在 `./choices.ts`，本文件只消费它。
 * 这里保留哪些东西、为什么：
 *
 *   · `choicesOf` / `allChoicesOf` —— 再导出，调用方（面板、表格、gutter）
 *     读到的仍是同一份语义，只是元素从 Block 换成记录；
 *   · `choiceDisplayLabel` / `choicesForDef` / `choiceCells` —— 留在这一层，因为它们
 *     要「同名判据」＋「当前值读名」这两样本文件已有的东西；
 *   · 旧形状遗留（桌面真机库的选项子块）由 `choiceById` 的**块兜底**读出来，
 *     不写迁移：值指向的旧块还在森林里 ⇒ 名字仍读得出（作用域字段忽略）。
 */

/**
 * 属性定义的**用途**（系统属性）：这条属性拿来干什么。
 *
 * 值是**命名空间式的用途 id**（`priority`、`priority:ticket`、`reading`），不是封闭
 * 枚举：用途是数据，加一个用途不该改模型层。语法与语义登记在 `./uses.ts`；本文件
 * 只回答「这条定义带了哪个用途」，语义消费者按 id 精确匹配。
 *
 * **用途不是类型**：「任务」是种子内容（`#任务` ＋ 标签声明），不是模型概念。
 */
export type PropUse = UseId

export const USE_PROP = '_use'

/** 形状判据：合法的用途 id（**不要求已登记**——数据先于语义，认不出的用途只是没有消费者） */
export function isUseValue(v: unknown): boolean {
  return isUseId(v)
}

/** 定义的用途；不是 `select`／没写／不是合法 id ⇒ 缺席（普通属性） */
export function useOf(def: Block | undefined): PropUse | undefined {
  if (!def || propKindOf(def) !== 'select') return undefined
  const v = prop<unknown>(def, USE_PROP)
  return isUseId(v) ? v : undefined
}

/**
 * ref 定义的**默认看法**：值行画引用 chip（缺省）还是正文岛（就地编辑）。
 *
 * 只对 ref 定义有意义——别的 kind 没有这个槽，一律按缺省读；
 * 坏值也按缺省（手写数据不该让值行失效）。
 */
export function refViewOf(def: Block | undefined): RefDefView {
  if (!def || propKindOf(def) !== 'ref') return 'chip'
  const v = prop<unknown>(def, REF_VIEW_PROP)
  return isRefViewValue(v) ? v : 'chip'
}

/**
 * 字段的**基数**：`one`（缺省）／`many`。
 *
 * 多值只对 `select` 有意义：值是一个选项 id 数组（顺序按选项兄弟序），
 * 不是新的 kind —— 单选/多选共用同一套选项与同一份值域。
 */
export type Cardinality = 'one' | 'many'

/** 定义块上的基数槽（系统属性；缺省 `one` 不落盘） */
export const CARDINALITY_PROP = '_cardinality'

export function isCardinalityValue(v: unknown): boolean {
  return v === 'one' || v === 'many'
}

/** 定义块的基数（缺省 `one`：没写就是单值） */
export function cardinalityOf(def: Block | undefined): Cardinality {
  return def && prop<string>(def, CARDINALITY_PROP) === 'many' ? 'many' : 'one'
}

/** 单格的可写形状；空数组仍是清值，many 读写保留旧单值兼容。 */
export function propValueShapeOk(def: Block, value: unknown): boolean {
  const kind = propKindOf(def)
  if (!valuesOk(kind, value)) return false
  return !Array.isArray(value) || value.length === 0 || (cardinalityOf(def) === 'many' && allowsMany(kind))
}

export type PropValueIssue = 'shape' | 'format' | 'asset'

/** 一个属性写口共享的完整值判据；文案由调用层决定。 */
export function propValueIssueOf(def: Block, value: unknown): PropValueIssue | null {
  if (!propValueShapeOk(def, value)) return 'shape'
  const kind = propKindOf(def)
  const list = Array.isArray(value) ? value : [value]
  if (kind === 'text' && !list.every((v) => typeof v === 'string' && textFormatOk(formatOf(def), v))) return 'format'
  if (kind === 'asset' && !list.every(isAssetRef)) return 'asset'
  return null
}

/**
 * 把一格值读成**选项 id 列表**（多值读法的唯一入口）。
 *
 * 兼容两种历史形状：单值（string）在读多值时视为「只有一个」，数组则逐项过滤。
 * 写路径始终写数组；这条兼容只服务「单值定义刚切成多值、旧块还没被写过」的瞬间，
 * 不做第二份存储。
 */
export function valueListOf(value: unknown): string[] {
  if (typeof value === 'string') return value === '' ? [] : [value]
  if (!Array.isArray(value)) return []
  return value.filter((x): x is string => typeof x === 'string' && x !== '')
}

/**
 * 把一格值读成**值列表**（任意 kind 的多值读法）。
 *
 * 与 `valueListOf` 的分工：那个只服务「值是 id 字符串」的 kind（select／ref／asset），
 * 这个不滤类型 —— `number` 多值存的是数字数组，走 `valueListOf` 会读成空列表，
 * 屏幕上就成了「有值但显示待填」。
 *
 * 单值一律视为「只有一项」：多值定义刚打开时旧块还没被写过（`valueListOf` 同一口径）。
 */
export function valueItemsOf(value: unknown): unknown[] {
  if (value === undefined || value === null || value === '') return []
  if (!Array.isArray(value)) return [value]
  return value.filter((v) => v !== undefined && v !== null && v !== '')
}

/**
 * 把一格值读成**单个选项 id**（单值读法的唯一入口）。
 *
 * 数组只在「多值定义切回单值」的过渡期出现（切换命令会挡住仍有 >1 个值的库）；
 * 取第一个是安全的降级，下一次写值就归一成 string。
 */
export function singleValueOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : ''
  return ''
}

/**
 * **这个属性的全部活选项**（记录序）——候选清单的唯一实现。
 *
 * 选项作用域已退役：一条 select 只表达一个语义，选项默认全部可见；
 * 不同语义按标签新建不同属性。属性面板、表格、picker 都必须走这里，否则会出现
 * 「同一块在两个视图里能选的东西不一样」。
 */
export function choicesForDef(def: Block): PropChoice[] {
  return propKindOf(def) === 'select' ? choicesOf(def) : []
}

/**
 * 某个属性定义上的**全部活选项**（记录序）。
 *
 * 定义缺失或不是 `select` ⇒ 空数组（控件空态，不是崩）。
 */
export function choicesFor(propId: string, forest: readonly Block[]): PropChoice[] {
  const def = findPropDef(forest, propId)
  return def ? choicesForDef(def) : []
}

/**
 * 读 `select` 行时要用的三件查找。
 *
 * 默认从整片森林现建；表格那种「一格一次」的调用方可以传一份**一次算好**的
 * （`find` 要能找到已删的记录：当前值可能指向一条墓碑），否则 N 个格子就是
 * N 次全库扫。
 */
export interface ChoiceLookup {
  /** 按 id 找选项（**含墓碑**；旧形状遗留块会投影成记录） */
  find: (id: string) => PropChoice | undefined
}

/** 从森林建一份查找：**一趟扫完**（`find`／`tagById` 都含软删的块） */
export function choiceLookupOf(forest: readonly Block[]): ChoiceLookup {
  const idx = new ChoiceLookupIndex()
  idx.rebuild(forest)
  return idx.lookup()
}

/**
 * 旧形状遗留的选项块 → 记录（**只读投影，不落盘**）。
 *
 * 桌面真机库升级后，`def.children` 里那些选项子块还在（桌面不吃
 * `WORKSPACE_VERSION`），而值仍指着它们的 id。读路径要读得出名字，否则
 * 每一块的任务状态都会显示「选项已删除」。这条投影就是「遗留值在场」的实现：
 * 有 id、有名字、软删的带墓碑 —— 新写入一概不再产生这种块。
 */
export function legacyChoiceOf(b: Block): PropChoice {
  const label = plainText(b.content).trim() || b.id.slice(-6)
  const icon = prop<string>(b, ICON_PROP)
  const color = prop<string>(b, COLOR_PROP)
  return {
    id: b.id,
    label,
    ...(icon ? { icon } : {}),
    ...(color ? { color } : {}),
    ...(isDeleted(b) ? { deleted: true as const } : {}),
  }
}

/**
 * **可增量修补**的选项查找表（表格按 blockId 局部修补行，不能每格扫全库）。
 *
 * 两张表各管一件事：
 *   · `records` —— 定义块 `_choices` 里的记录（一趟扫全部定义块建好，含墓碑）；
 *   · `byId` —— 全库块（**旧形状遗留选项**的兜底）。
 *
 * `find` 先查记录、再回落块：新形状里同一 id 只会在其中一张表出现，回落不会遮蔽。
 * 增量修补只服务块那一侧（`remember` 的入参本来就是块 id）——记录不通过 `store.find`
 * 增长，新加选项时调用方会重建整表。
 */
export class ChoiceLookupIndex {
  private records = new Map<string, PropChoice>()
  private byId = new Map<string, Block>()

  /** 整表重建（含软删的块、含墓碑的记录：名字要显示得出来） */
  rebuild(forest: readonly Block[]): void {
    this.records.clear()
    this.byId.clear()
    walkForest(
      forest,
      (b) => {
        this.byId.set(b.id, b)
        // 定义块顺手把记录收进来：同一趟遍历，不另走一遍
        for (const c of allChoicesOf(b)) this.records.set(c.id, c)
      },
      { includeDeleted: true },
    )
  }

  /** 增量：把这一块放回表里；软删的留着，purge 的摘掉 */
  remember(id: string, find: (id: string) => Block | undefined): void {
    const b = find(id)
    if (b) {
      this.byId.set(id, b)
      return
    }
    const old = this.byId.get(id)
    if (old && isDeleted(old)) return
    this.byId.delete(id)
  }

  lookup(): ChoiceLookup {
    return {
      find: (id) => {
        const record = this.records.get(id)
        if (record) return record
        const block = this.byId.get(id)
        return block ? legacyChoiceOf(block) : undefined
      },
    }
  }
}

/**
 * 按 id 找选项（**含墓碑**）：当前值可能指向一个已经不提供选择的选项，
 * 控件仍要显示它的名字，而不是把值静默清掉。
 *
 * 两级：先找定义块上的记录（新形状），再回落森林里的块（旧形状遗留，267.9.1）。
 */
export function choiceById(forest: readonly Block[], choiceId: string): PropChoice | undefined {
  if (choiceId === '') return undefined
  let record: PropChoice | undefined
  let legacy: Block | undefined
  walkForest(
    forest,
    (b) => {
      const hit = allChoicesOf(b).find((c) => c.id === choiceId)
      if (hit) {
        record = hit
        return false
      }
      if (b.id === choiceId) {
        legacy = b
        return false
      }
    },
    { includeDeleted: true },
  )
  if (record) return record
  return legacy ? legacyChoiceOf(legacy) : undefined
}

/** 同一属性下的选项是否重名（**同名不是错**：身份是 id，名字只是显示） */
function duplicateChoiceName(def: Block, choice: PropChoice): boolean {
  const name = choice.label.trim()
  return choicesOf(def).filter((c) => c.label.trim() === name).length > 1
}

/**
 * **选项的显示名**（属性面板、表格、选项编辑器都只走这一个入口）。
 *
 * 选项名就是记录里的 `label`；同一属性下有同名选项时补短 id ——
 * 两个同名选项必须能被指着说清楚是哪一条。作用域后缀已退役。
 */
export function choiceDisplayLabel(choice: PropChoice, def: Block): string {
  const name = choice.label.trim() || choice.id.slice(-6)
  return duplicateChoiceName(def, choice) ? `${name}（${choice.id.slice(-6)}）` : name
}


/**
 * **属性显示名**（`propId → label`）：同名属性带声明来源。
 *
 * 同名不同 `propId` 是合法的（AO4）；不标来源时两行长得一模一样，用户分不出
 * 改的是哪一个。来源是**派生的**（标签的 `_fieldDefs`），不是第二份存储。
 * picker、属性卡、字段抽屉、表格列头都吃这一张表。
 */
export function propDisplayLabels(forest: readonly Block[]): Map<string, string> {
  const defs = allPropDefs(forest)
  const liveTags = new Map(allTags(forest).map((tag) => [tag.id, tag]))
  const declaredBy = new Map<string, Block[]>()
  for (const tag of allTags(forest)) {
    for (const propId of declaredFieldIds(tag)) {
      const list = declaredBy.get(propId)
      if (list) list.push(tag)
      else declaredBy.set(propId, [tag])
    }
  }
  const byLabel = new Map<string, Block[]>()
  for (const def of defs) {
    const label = propLabel(def) || def.id
    const list = byLabel.get(label)
    if (list) list.push(def)
    else byLabel.set(label, [def])
  }
  const out = new Map<string, string>()
  for (const def of defs) {
    const label = propLabel(def) || def.id
    const owner = exclusiveTagOf(def)
    if (owner !== undefined) {
      const tag = liveTags.get(owner)
      out.set(
        def.id,
        `${label} · ${tag ? t('ui.props.exclusiveSuffix', { tag: displayNameOf(tag) }) : t('ui.props.exclusiveOwnerDeletedSuffix')}`,
      )
      continue
    }
    out.set(def.id, (byLabel.get(label) ?? []).length > 1 ? `${label} · ${t('ui.props.globalSuffix')}` : label)
  }
  /**
   * **仍重名**：两个全局同名（专属同名已由 owner 后缀分开，除非同 owner 同名）。
   * 全局按现有规则补声明来源；专属不补来源（owner 已经是它的归属），直接落到短 id。
   */
  const firstClash = new Map<string, string[]>()
  for (const [id, label] of out) {
    const list = firstClash.get(label)
    if (list) list.push(id)
    else firstClash.set(label, [id])
  }
  for (const ids of firstClash.values()) {
    if (ids.length <= 1) continue
    for (const id of ids) {
      const def = defs.find((d) => d.id === id)
      if (!def || isExclusiveDef(def)) continue
      const tags = declaredBy.get(id) ?? []
      const source =
        tags.length > 0
          ? ` · ${tags.map((tag) => `#${displayNameOf(tag)}`).join('、')}`
          : t('ui.props.undeclaredSuffix')
      out.set(id, `${out.get(id)}${source}`)
    }
  }
  /**
   * **追加来源后仍可能重名**：两个都未声明、或两个都被同一个标签声明。
   * 显示名的作用是「用户指着它说清是哪一个」——同一张表里两个相同的名字，
   * 那张表就没完成这件事。最后一步补短 id（id 是身份，显示名只是它的投影）。
   */
  const clashes = new Map<string, string[]>()
  for (const [id, label] of out) {
    const list = clashes.get(label)
    if (list) list.push(id)
    else clashes.set(label, [id])
  }
  for (const [label, ids] of clashes) {
    if (ids.length <= 1) continue
    for (const id of ids) out.set(id, `${label}（${id.slice(-6)}）`)
  }
  return out
}

/**
 * `select` 行的派生（**属性面板与表格共用这一份**）。
 *
 * `choices` 是「这个块此刻能选的」；`currentChoiceLabel` 是「值指向的那一个叫什么」
 * —— 即使它已软删或已不在候选里（后者再带 `currentChoiceDeleted`，控件据此标「已删除」）。
 * 两者分开，才做得到「当前值照常显示、不静默丢值」。
 */
export function choiceCells(
  block: Block,
  propId: string,
  def: Block,
  forest: readonly Block[],
  lookup?: ChoiceLookup,
): Pick<
  FieldRow,
  | 'choices'
  | 'currentChoiceLabel'
  | 'currentChoiceDeleted'
  | 'currentChoiceLabels'
  | 'currentChoices'
  | 'currentChoiceIds'
> {
  const look = lookup ?? choiceLookupOf(forest)
  const choices = choicesForDef(def)
  const value = valueOf(block, propId)
  // 多值：每一格都显示名字（含墓碑/隐藏的值），缺失项用「已删除」兜底
  if (cardinalityOf(def) === 'many') {
    const ids = valueListOf(value)
    if (ids.length === 0) return { choices }
    const set = new Set(ids)
    // 顺序用**含墓碑的完整记录序**：值指向已删记录时它仍占原位
    const all = allChoicesOf(def)
    const known = new Set(all.map((c) => c.id))
    // 显示顺序＝**选项序**；不在定义里的旧值（遗留块/另一个库/已 purge）按值序排在末尾
    const ordered = [...all.filter((c) => set.has(c.id)).map((c) => c.id), ...ids.filter((id) => !known.has(id))]
    const currentChoices: PropChoice[] = []
    const currentChoiceLabels: string[] = []
    for (const id of ordered) {
      const current = look.find(id)
      if (!current) {
        currentChoiceLabels.push(t('ui.props.choice.deleted'))
        continue
      }
      currentChoices.push(current)
      currentChoiceLabels.push(choiceDisplayLabel(current, def))
    }
    return { choices, currentChoices, currentChoiceLabels, currentChoiceIds: ordered }
  }
  const id = singleValueOf(value)
  if (id === '') return { choices }
  const current = look.find(id)
  // 真没了（purge／值来自另一个库）：没有名字可显示，UI 用「选项已删除」兜底
  if (!current) return { choices }
  const currentChoiceLabel = choiceDisplayLabel(current, def)
  return current.deleted === true
    ? { choices, currentChoiceLabel, currentChoiceDeleted: true }
    : { choices, currentChoiceLabel }
}

/* ------------------------------------------------------------ 引擎属性（core/*） */

/**
 * 引擎属性的**合成定义**：id／显示名／读法／候选落点住在 `./fields.ts` 的声明里
 * （与其余系统槽同一份表）；这里只造「属性定义」形状的合成对象，供面板/清单按定义画一行。
 *
 * ⚠️ 合成定义的 kind 只是兜底：消费面要**先按 engine 分支**，漏了会把毫秒数当普通值画。
 */
let engineDefs: Block[] | null = null
/** 引擎属性的合成定义（模块级缓存；id 稳定 ⇒ 三处消费共享同一批对象） */
export function enginePropDefs(): Block[] {
  engineDefs ??= [
    mkPropDef(t('ui.props.createdAt'), 'date', {}, ENGINE_CREATED),
    mkPropDef(t('ui.props.modifiedAt'), 'date', {}, ENGINE_MODIFIED),
  ]
  return engineDefs
}

/* ------------------------------------------------------------ `{prop}` 能问什么 */

/**
 * `{prop}` 的 id 认不认：**属性定义块 id ∪ 系统槽白名单**。
 *
 * 定义块清单是 `table.kinds`（由 `allPropDefs` 建，含引擎合成定义、排除回收站里的）——
 * 与构建器的字段下拉**同源**，不会出现「下拉里有、求值不认」。
 *
 * ⚠️ 这条判据的消费者是求值器：不认的 id 不命中任何块（见 `query.ts` 的 `compute`）。
 *    不这样做的话，`exists:false` 会静默命中全库——一个拼错的属性名看起来像「这条条件成立」。
 */
export function isQueryableField(propId: string, table: FieldTable): boolean {
  return isQueryableSystemProp(propId) || table.kinds.has(propId)
}

/**
 * 引擎属性行的显示文本：**今天写的只给时刻，往日带上日期**——
 * 记录基本是当天写的（lifelog 的主读法），翻旧账时日期才有信息增量。
 */
export function enginePropText(propId: string, ms: number): string {
  if (!isEngineProp(propId)) return ''
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const hm = `${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}`
  return todayISO(d) === todayISO() ? hm : `${todayISO(d).slice(5)} ${hm}`
}

/** 森林里全部属性定义（先序）＋ 引擎属性的合成定义 */
export function allPropDefs(forest: readonly Block[]): Block[] {
  // ⚠️ 拷贝一份再 push：直接拿缓存数组的引用，会把森林里的定义永久攒进缓存
  // （第一次调用后每次调用都多一批——实测把 seed 的任务状态 def 攒进去，
  // 抢走了后续调用里真正的 status 定义）
  const out: Block[] = [...enginePropDefs()]
  walkForest(forest, (b) => {
    if (isPropDef(b)) out.push(b)
  })
  return out
}

/** 按 `propId` 找定义（`propId` 就是块 id） */
export function findPropDef(forest: readonly Block[], propId: string): Block | undefined {
  return allPropDefs(forest).find((d) => d.id === propId)
}

/* ------------------------------------------------------------ 声明 */

/** 一个标签/页声明了哪些属性 —— 即它的标签属性清单（有序 ref 列表；悬空 ref 不静默补，交给解析方跳过） */
export function declaredFieldIds(owner: Block): string[] {
  const raw = prop<unknown>(owner, FIELD_DEFS_PROP)
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is string => typeof x === 'string')
}

/**
 * **哪些标签声明着这条定义**（`_fieldDefs` 含 `defId`）。
 *
 * 声明只住在标签上（`declareField` 只认 `hasList(owner, 'tag')`），所以来源是
 * 标签清单而不是全森林——这条在归属行**每次重画**都被问，不能 O(全库)。
 *
 * 归属收窄（全局 → 标签专属）前唯一要问的事：还有别处声明着它吗？
 * 留着就是「声明了却不再有准入」的半成品。是归属动作的**准入判据**，
 * 不是第二份适用性——适用性仍由 `_fieldDefs` ∪ `_ownProps` 回答。
 */
export function declaringTagsOf(defId: string, tags: readonly Block[]): Block[] {
  const out: Block[] = []
  for (const tag of tags) {
    if (declaredFieldIds(tag).includes(defId)) out.push(tag)
  }
  return out
}

/**
 * 这一块**有可画的字段声明**（`_fieldDefs` 非空且限标签）：声明投影「非空才画」的判据。
 *
 * 限标签：声明必须有自动获得方（成员）才值得画；页的声明没有消费方，画出来
 * 是「一个写进去却永远不会生效的入口」，比没有更糟（与 declareField 的同一条判据）。
 */
export function hasDeclaredFields(b: Block): boolean {
  return hasList(b, 'tag') && declaredFieldIds(b).length > 0
}

/**
 * 把一条属性声明到标签/页上，从此成为它的标签属性（幂等；追加到末尾 ＝ 显示顺序）。
 *
 * **只有标签能声明属性**：声明必须有自动获得方 —— 标签的成员。
 *
 * ⚠️ **页不再能声明**（v29）。它曾经可以，但那一格写进去**没有任何消费方**：
 *    页的子块并不会因此获得那些字段。一个能写、没人读的值比没有更糟 ——
 *    用户会以为「声明了，成员就有这一格了」。继承是另一个设计
 *    （要先定「页的子块」与「标签的成员」谁说了算），在定下来之前这一格不可写。
 *
 * ⚠️ 判据是**露面**（`hasList`），不是「有名字」：一个有名内容块不该凭空获得
 *    「成员自动继承这些字段」的语义。
 * 返回值说明有没有真的改动。
 */
export function declareField(owner: Block, propId: string): boolean {
  if (!hasList(owner, 'tag')) return false
  const ids = declaredFieldIds(owner)
  if (ids.includes(propId)) return false
  const props: BlockProps = { ...(owner.props ?? {}), [FIELD_DEFS_PROP]: [...ids, propId] }
  // 声明与「隐藏」同住一块：重新声明从可见开始，残留的悬空 id 在这一笔里清掉
  const hidden = hiddenFieldIds(owner)
  if (hidden.includes(propId)) {
    const next = hidden.filter((id) => id !== propId)
    if (next.length === 0) delete props[FIELD_HIDDEN_PROP]
    else props[FIELD_HIDDEN_PROP] = next
  }
  owner.props = props
  return true
}

/** 解除声明（**只解除这一条**；定义块与成员块上的值都不动） */
export function undeclareField(owner: Block, propId: string): boolean {
  const ids = declaredFieldIds(owner)
  if (!ids.includes(propId)) return false
  const props: BlockProps = { ...(owner.props ?? {}) }
  const nextDefs = ids.filter((id) => id !== propId)
  if (nextDefs.length === 0) delete props[FIELD_DEFS_PROP]
  else props[FIELD_DEFS_PROP] = nextDefs
  // 提名跟着声明走：摘掉声明的同一笔把提名一并摘除，不留悬空指针给读方猜
  if (representativeOf(owner) === propId) delete props[REPRESENTATIVE_PROP]
  // 隐藏也跟声明走：声明没了，子集必须一起死；否则重新声明会静默复活一个旧状态
  const hidden = hiddenFieldIds(owner)
  if (hidden.includes(propId)) {
    const next = hidden.filter((id) => id !== propId)
    if (next.length === 0) delete props[FIELD_HIDDEN_PROP]
    else props[FIELD_HIDDEN_PROP] = next
  }
  if (Object.keys(props).length === 0) delete owner.props
  else owner.props = props
  return true
}

/**
 * **重排一条声明**：移到 `beforeId` 之前（空串 ＝ 末尾）。
 *
 * 顺序的唯一存储是 `_fieldDefs` 的数组序（落库按 `pos` 拆行）；这里不写第二份 order。
 * 与选项的 `moveChoice` 是同一个动作语义：先摘出、再按目标前的位置插回。
 * 返回 false 表示没动（未声明／目标不在同一清单／本来就在那位）。
 */
export function moveDeclaredField(owner: Block, propId: string, beforeId: string): boolean {
  const ids = declaredFieldIds(owner)
  const from = ids.indexOf(propId)
  if (from < 0) return false
  if (propId === beforeId) return false
  const rest = ids.filter((id) => id !== propId)
  const before = beforeId === '' ? -1 : rest.indexOf(beforeId)
  if (beforeId !== '' && before < 0) return false
  const index = before < 0 ? rest.length : before
  if (index === from) return false
  owner.props = { ...(owner.props ?? {}), [FIELD_DEFS_PROP]: [...rest.slice(0, index), propId, ...rest.slice(index)] }
  return true
}

/** 这个标签在成员块下**不展示**的已声明字段（悬空／未声明的 id 读侧忽略） */
export function hiddenFieldIds(owner: Block): string[] {
  const raw = prop<unknown>(owner, FIELD_HIDDEN_PROP)
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is string => typeof x === 'string')
}

/** 这条声明此刻在成员块上是否被隐藏（只认已声明的 id；悬空一律算可见） */
export function isFieldHidden(owner: Block, propId: string): boolean {
  if (!declaredFieldIds(owner).includes(propId)) return false
  return hiddenFieldIds(owner).includes(propId)
}

/**
 * 写一条声明的显示开关：隐藏＝从成员块下撤掉这个声明贡献的那一行。
 *
 * 只有已声明字段可写；空集合摘键（缺省＝全部可见）。声明、定义与值都不动。
 * 返回 false 表示没动（未声明／已是这个状态）。
 */
export function setFieldHidden(owner: Block, propId: string, hidden: boolean): boolean {
  if (!declaredFieldIds(owner).includes(propId)) return false
  const ids = hiddenFieldIds(owner)
  const has = ids.includes(propId)
  if (has === hidden) return false
  const next = hidden ? [...ids, propId] : ids.filter((id) => id !== propId)
  const props: BlockProps = { ...(owner.props ?? {}) }
  if (next.length === 0) delete props[FIELD_HIDDEN_PROP]
  else props[FIELD_HIDDEN_PROP] = next
  if (Object.keys(props).length === 0) delete owner.props
  else owner.props = props
  return true
}

/**
 * **提名/取消提名代表字段**（写入口；与 `declareField` 同一层判据）。
 *
 * 准入：只有标签能提名；`def` 必须是本标签已声明（`declaredFieldIds`）、
 * 单值（`one`）的 `select` 定义——代表字段回答「成员此刻处于什么状态」，
 * 多值没有单数答案，非 select 没有选项图标可画。`def = null` ＝ 取消提名（摘键）。
 * 返回值说明有没有真的改动（同值再写/非法形状都是 `false`，不无声改盘）。
 */
export function setRepresentativeField(owner: Block, def: Block | null): boolean {
  if (!hasList(owner, 'tag')) return false
  if (def === null) {
    if (representativeOf(owner) === undefined) return false
    const props = { ...(owner.props ?? {}) }
    delete props[REPRESENTATIVE_PROP]
    if (Object.keys(props).length === 0) delete owner.props
    else owner.props = props
    return true
  }
  if (propKindOf(def) !== 'select' || cardinalityOf(def) !== 'one') return false
  if (!declaredFieldIds(owner).includes(def.id)) return false
  if (representativeOf(owner) === def.id) return false
  owner.props = { ...(owner.props ?? {}), [REPRESENTATIVE_PROP]: def.id }
  return true
}

/** 一个标签/页声明的属性定义（按声明顺序；解析不到的定义跳过 —— 悬空 ref 是状态） */
export function declaredFields(owner: Block, forest: readonly Block[]): Block[] {
  const byId = new Map(allPropDefs(forest).map((d) => [d.id, d]))
  const out: Block[] = []
  for (const id of declaredFieldIds(owner)) {
    const d = byId.get(id)
    if (d) out.push(d)
  }
  return out
}

/* ----------------------------------------------------- 标签属性与块属性 */

/** 自有属性槽的系统属性（有序 ref 列表；pos ＝ 数组下标） */
export const OWN_PROPS_PROP = '_ownProps'

/** `_ownProps` 的形状判据（读路径与落盘校验共用同一份）：非空字符串数组（槽位的 propId，悬空合法） */
export function isOwnPropSlots(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '')
}

/** 这一块自己登记了哪些属性（**有没有**，与**有没有值**是两个问题） */
export function ownPropIds(block: Block): string[] {
  const raw = prop<unknown>(block, OWN_PROPS_PROP)
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is string => typeof x === 'string')
}

/**
 * **子块行内属性显示**的声明槽（父块上的系统属性；有序 propId 列表）。
 *
 * 「我的**直接子块**行内显示这些属性」——同类大纲工具「节点元数据」的同构物，但它不是
 * `declareField`（v29 收掉的「页声明」）那件事：**字段不继承、值不落子块**，
 * 声明的只是显示；显示凭**位置**（在声明块直接之下），值各自读子块自己的。
 * 这就是它与「标签声明（成员有这一格）」的分界，也是它没有移动语义坑的原因
 * （没有隐式写，子块上一个字节都不多）。
 */
export const CHILD_PROPS_PROP = '_childProps'

/** 引用块是否沿传递目标继承显示（子块行内属性与正文染色）；缺省 true，写 `true` 等于删格 */
export const REF_DISPLAY_FOLLOW_PROP = '_refDisplayFollow'

/** 源块级默认：指向本块的引用是否继承这份显示（属性与染色）；缺省 true，只有 `false` 落盘 */
export const REF_DISPLAY_INHERIT_PROP = '_refDisplayInherit'

/** `_childProps` 的形状判据（读路径与落盘校验共用同一份）：非空字符串数组（同 `_ownProps` 形状） */
export function isChildPropsValue(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '')
}

/** `_refDisplayFollow` 的形状判据：三态里的两个显式值（缺省＝跟随源块，不落盘） */
export function isRefDisplayFollowValue(v: unknown): boolean {
  return typeof v === 'boolean'
}

/** `_refDisplayInherit` 的形状判据：只有 `false` 一个合法值（开回默认＝删格） */
export function isRefDisplayInheritValue(v: unknown): boolean {
  return v === false
}

/**
 * **源块级默认**：指向本块的引用是否继承本块（及其标签）的显示——子块行内属性与正文染色。
 *
 * 这是 O(1) 的那一端：一个页被很多地方引用时，声明「我的子块显示」通常也希望对
 * 这些引用生效；不希望对所有引用生效时，在源块上关一次，比逐个引用关便宜一个数量级。
 * 缺省 true；只有显式 `false` 落盘。
 */
export function refsInheritDisplay(block: Block | null | undefined): boolean {
  return block ? prop(block, REF_DISPLAY_INHERIT_PROP) !== false : true
}

/** 引用块的**显式覆盖**：`undefined`＝跟随源块策略；`true/false`＝这一跳强制。 */
export function refDisplayFollowOverride(ref: Block | null | undefined): boolean | undefined {
  const v = ref ? prop<unknown>(ref, REF_DISPLAY_FOLLOW_PROP) : undefined
  return typeof v === 'boolean' ? v : undefined
}

/**
 * 这一跳实际透不透：**引用级覆盖 > 源块级默认 > true**。
 *
 * 两级不是两份真相：源块给默认（管所有引用），引用块给例外（只管这一跳）。
 * 只在一端做开关，另一端必然 O(n)——所以判据必须是一条链，而不是两个独立布尔。
 */
export function refDisplayFollowsRef(
  ref: Block | null | undefined,
  target: Block | null | undefined,
): boolean {
  return refDisplayFollowOverride(ref) ?? refsInheritDisplay(target)
}

/** 父块声明给直接子块显示的属性（去重保序；悬空 id 原样保留，行构造时跳过——恢复定义后接回） */
export function childDisplayProps(parent: Block | null | undefined): string[] {
  const raw = parent ? prop<unknown>(parent, CHILD_PROPS_PROP) : undefined
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && x !== ''))]
}

/**
 * 显示声明的**解析链**：父块自己的声明 ∪ 父块各**标签**的声明 ∪ **传递目标的链**
 * （按上列顺序，去重）。
 *
 * 与 `_fieldDefs`（标签声明字段给成员）完全同构——数据槽换成显示槽。同一个槽自动
 * 覆盖几个读者：标签块自己当容器（父链命中）、任意块打了标签（标签链命中）、
 * **传递型引用块**（正文只有一枚引用 ⇒ 沿目标递归，`seen` 防环）。
 * **不做标签继承**（标签的标签不传递）——与「不做继承、多标签并集」同一拍板。
 * 「这一跳」的判据与走法归 `relations/transparent-ref.ts`（显示、自动化、汇总共用）；
 * 本函数只提供**显示这一跳的策略**（`refDisplayFollowsRef`）。
 */
/** 解析链的查找环境（tags 与全库 byId，一次森林遍历的查找表） */
export interface ChildPropsLookup extends RefLookup {
  tags: ReadonlyMap<string, Block>
  blocks: ReadonlyMap<string, Block>
}

/** 从整片森林建查找环境（`belowFieldsFor`／`fieldRowsWithParent`／诊断共用一份构建）。
 *
 * ⚠️ blocks 表必须**递归全库**（`walkForest`），不是顶层一遍——传递目标常是
 * 嵌在子树里的普通块，只建顶层会让「引用目标=非顶层块」的透传静默查空
 * （真机踩过：目标页在顶层命中、目标普通块嵌在子树查空，表现为「引用页生效、
 * 引用块不生效」）。`tags` 与 `blocks` 共用同一张全库表：`_tags` 按 id 归属，
 * 无 tag 露面的实例被选作块标签时也要能解析到声明。 */
export function childPropsLookupOf(
  forest: readonly Block[],
  /**
   * 复用**既有的全库 byId 表**（`store.index.blocks`：活引用、增量维护）。
   * 省掉每次渲染批量的全库 walkForest＋Map 重建——热路径渲染不该每次 O(N) 建表。
   * 缺省（纯函数/单测路径）才自己 walk 一遍。
   */
  blocksById?: ReadonlyMap<string, Block>,
): ChildPropsLookup {
  let blocks: Map<string, Block>
  if (blocksById) {
    blocks = blocksById as Map<string, Block>
  } else {
    blocks = new Map()
    walkForest(forest, (b) => {
      blocks.set(b.id, b)
    })
  }
  return { tags: blocks, blocks, get: (id) => blocks.get(id) }
}

export function childDisplayPropsResolved(
  parent: Block | null | undefined,
  lookup: ChildPropsLookup,
  seen: ReadonlySet<string> = new Set(),
): string[] {
  if (!parent || seen.has(parent.id)) return []
  const nextSeen = new Set(seen).add(parent.id)
  const out = childDisplayProps(parent)
  for (const tag of resolveTagIds(parent, lookup.tags)) {
    for (const propId of childDisplayProps(tag)) {
      if (!out.includes(propId)) out.push(propId)
    }
  }
  // 走法与防环归 `transparent-ref.ts`；这一消费者只给「显示这一跳透不透」的策略
  const target = nextTransparentRef(parent, lookup, { seen: nextSeen, follow: refDisplayFollowsRef })
  if (target) {
    for (const propId of childDisplayPropsResolved(target, lookup, nextSeen)) {
      if (!out.includes(propId)) out.push(propId)
    }
  }
  return out
}

/**
 * 给**普通块**加一条自有属性（幂等；追加到末尾 ＝ 显示顺序）。
 *
 * 为什么要一个槽位，而不是写个空值占位：`props[propId] = ''` 会让「键在不在」与
 * 「值空不空」变成同一个问题的两个答案，而 `hasValue` 判的是后者 —— 于是行显示「待填」，
 * 值却已经写进库了。槽位是**声明**，值仍旧只在 `props[propId]` 里，两者各答各的问题。
 *
 * 与标签的 `_fieldDefs` 同构：标签说「我的成员有这些属性」，块说「我自己有这些属性」。
 * 判据也一致：都存有序 id 列表、都不写假值。
 */
export function declareOwnProp(block: Block, propId: string): boolean {
  const ids = ownPropIds(block)
  if (ids.includes(propId)) return false
  block.props = { ...(block.props ?? {}), [OWN_PROPS_PROP]: [...ids, propId] }
  return true
}

/**
 * 这一块是不是清单项：自有槽声明了勾选，或手工写进了勾选值（历史/外部写入）。
 * 判据只看这一块本身，不解析标签声明；清单项是正文行的形状，不靠标签扩散。
 */
export function isChecklistBlock(block: Block): boolean {
  return ownPropIds(block).includes(TODO_CHECK_PROP_ID) || prop<unknown>(block, TODO_CHECK_PROP_ID) !== undefined
}

/** 清单项是否已勾选（未填/未声明都按未勾）；查询读仍走 `readField`。 */
export function checklistCheckedOf(block: Block): boolean {
  return prop<boolean>(block, TODO_CHECK_PROP_ID) === true
}

/**
 * 把块设为清单项（幂等）。`checked === false` 时清掉旧值只留自有槽位：
 * 未勾是缺省态，不落 `false` 占位；勾选态才写布尔值。
 */
export function setChecklistState(block: Block, checked: boolean): void {
  declareOwnProp(block, TODO_CHECK_PROP_ID)
  const props = { ...(block.props ?? {}) }
  if (checked) props[TODO_CHECK_PROP_ID] = true
  else delete props[TODO_CHECK_PROP_ID]
  if (Object.keys(props).length === 0) delete block.props
  else block.props = props
}

/** 退出清单项：勾选槽位与值一起摘掉，块回到普通正文。 */
export function clearChecklistState(block: Block): void {
  const ids = ownPropIds(block).filter((id) => id !== TODO_CHECK_PROP_ID)
  const props = { ...(block.props ?? {}) }
  if (ids.length === 0) delete props[OWN_PROPS_PROP]
  else props[OWN_PROPS_PROP] = ids
  delete props[TODO_CHECK_PROP_ID]
  if (Object.keys(props).length === 0) delete block.props
  else block.props = props
}

/**
 * 块上**自有**的属性 id（有序）：登记过的槽位在前，其后是有值但没登记的
 * （值先于声明写入的路径、以及手工写进去的数据），系统属性不算。
 *
 * ⚠️ 「这块有没有这条属性」只走这一个读法：槽位算、有值也算。只认值会让
 *    刚加还没填的行从面板里消失；只认槽位则会让任何写进来的值因为没有登记而不可见。
 */
export function ownFieldIds(block: Block): string[] {
  const out = ownPropIds(block)
  for (const k of Object.keys(block.props ?? {})) {
    if (k.startsWith('_') || out.includes(k)) continue
    out.push(k)
  }
  return out
}

/**
 * 这一块**有没有任何字段**（自有槽 ∪ 标签声明）——只为呈现层的「有没有 body」判据。
 *
 * 为什么不复用 `fieldIdsOf`：它走 `fieldRows`，会为每一枚原子扫一遍整片森林；
 * 一行里几枚实例就是几次全库扫。这里只读 `_ownProps` / `_fieldDefs` 两个槽，
 * 成本是 O(标签数)，答案与 `fieldRows().length > 0` 一致。
 *
 * ⚠️ 判据是「有没有声明/槽」，不是「有没有值」：空字段也要能打开字段卡去填。
 * ⚠️ 标签自己的 `_fieldDefs` 是**给成员的声明**，不是它自己的字段 —— 所以这里
 *    只看目标块自己的标签，不把定义块本身算进来。
 */
export function hasAnyFieldOf(block: Block, find: (id: string) => Block | undefined): boolean {
  if (ownFieldIds(block).length > 0) return true
  for (const tagId of tagIdsOf(block)) {
    const tag = find(tagId)
    if (tag && declaredFieldIds(tag).length > 0) return true
  }
  return false
}

/**
 * **块中拆分（Enter）时的属性分家：值属性随前半走，身份留在原块。**
 *
 * 「是任务」「优先级」这类值属性说的是**这一行写的那句话**；拆开后那句话是
 * 前半（上方新块），下半只是续文 —— 让续文继承任务标记，读起来就是
 * 「后半莫名其妙带了个方框」。自有槽（`_ownProps`）跟着值一起走：
 * 槽是值的声明，两者分开会让「这一栏在不在」在两块上各答一半。
 *
 * 前半没有字（`leftEmpty`，块首 Enter 只是想在上方补一行空块）就没有「那句话」
 * 可指 ⇒ 值属性与自有槽**原地不动**，否则原块的方框／字段会飞进上方那行空块，
 * 留下一个带着任务状态却一字不写的幽灵行。
 *
 * `_` 开头的系统属性（地址、露面、日期、查询…）是**块身份**，不属于内容 ——
 * 原块保 id，身份也保在原块；标签声明（`_tags`／`_fieldDefs`）同理不搬，
 * 所以靠标签拿到这一栏的块拆开后两半都还带着声明，这是分类的本义，不是 bug。
 */
export function splitPropsForEnter(
  props: BlockProps | undefined,
  leftEmpty: boolean,
): { moved: BlockProps | undefined; kept: BlockProps | undefined } {
  if (!props || leftEmpty) return { moved: undefined, kept: props }
  const moved: BlockProps = {}
  const kept: BlockProps = {}
  for (const [k, v] of Object.entries(props)) {
    if (k === OWN_PROPS_PROP || !k.startsWith('_')) moved[k] = v
    else kept[k] = v
  }
  return {
    moved: Object.keys(moved).length > 0 ? moved : undefined,
    kept: Object.keys(kept).length > 0 ? kept : undefined,
  }
}

export function valueOf(block: Block, propId: string): unknown {
  return block.props?.[propId]
}

/** 一个已读出的格子值算不算「有」：undefined／null／空串／空数组是没有，0 与 false 是有（`hasValue` 的读值版，派生行共用） */
export function hasReadValue(v: unknown): boolean {
  if (v === undefined || v === null) return false
  if (typeof v === 'string' && v === '') return false
  if (Array.isArray(v) && v.length === 0) return false
  return true
}

export function hasValue(block: Block, propId: string): boolean {
  return hasReadValue(valueOf(block, propId))
}

/**
 * 行派生（面板行／块下行／gutter 件）住 `./rows.ts`；
 * 本文件从那里再导出，**对外的符号名不变**（`core/index.ts` 只转一手）。
 * `choiceCells` 的返回契约是 `FieldRow` 的一角——那条是纯类型引用（编译期擦除），
 * 运行时依赖仍是单向的（rows → props）。
 */
export {
  belowFieldsFor,
  belowFieldsRows,
  constrainBelowFields,
  fieldIdsOf,
  fieldRows,
  fieldRowsWithParent,
  gutterFieldsFor,
  gutterFieldsOf,
  effectiveUnitOf,
  isDurationField,
  isGutterRow,
  isImageAssetRow,
  targetValueOf,
  manageFieldsOf,
  planManageFields,
  statusIconOf,
  rowDeriveOf,
  rowVisibleIn,
} from './rows.ts'
export type {
  BelowFields,
  BelowFieldsScope,
  FieldRow,
  GutterField,
  ManagePlan,
  PropsLineDensity,
  RowDerive,
} from './rows.ts'
import type { FieldRow } from './rows.ts'

/* ------------------------------------------------------------ 写值 */

/**
 * 写一个值（**一块一槽**：键是 propId；不碰任何标签）。
 *
 * **顺带记改动时刻**：属性值住在属性袋里、时刻住在块上，而写属性的事务按属性袋的差异
 * 发 `prop.set` —— 它不会去看时刻变了没有。不在这里一起写，就会得到一条「值变了、
 * 修改时间是旧的」的账，而面板上那一行最显眼。
 * ⚠️ 只认「值真的变了」：点一下已经选中的那个选项不是一次改动。
 */
export function setValue(block: Block, propId: string, value: unknown): void {
  // 引擎属性只读：值由引擎记账，写入没有语义（静默 no-op ⇒ 零 op、不进撤销）
  if (isEngineProp(propId)) return
  const prev = block.props?.[propId]
  let next = value
  // 自定义多值字段是「值唯一的集合」：元素格以值作身份，重复项无法独立寻址；
  // 空数组与缺席同形（落盘零行）——两处都收在写入口，模型状态才是元素格的投影。
  if (
    !propId.startsWith('_') &&
    Array.isArray(value) &&
    value.every((x) => typeof x === 'string' || typeof x === 'number')
  ) {
    const uniq = [...new Set(value)]
    if (uniq.length === 0) {
      const props = { ...(block.props ?? {}) }
      delete props[propId]
      if (Object.keys(props).length === 0) delete block.props
      else block.props = props
      if (!sameValue(prev, undefined)) block.modified = Date.now()
      return
    }
    next = uniq
  }
  block.props = { ...(block.props ?? {}), [propId]: next }
  if (!sameValue(prev, next)) block.modified = Date.now()
}

/**
 * 「清空值」之后这一栏还该不该在？
 *
 * 定义给了 `_default` ⇒ 「未填」是定义明确支持的状态（读侧有答案：读缺省），
 * 清空应该停在「待填」，而不是把整栏摘掉 —— 任务状态就是这类：清空后块仍是
 * 任务（方框还在、读出「待办」），摘栏走它专属的「取消待办」。
 * 没有缺省的定义，未填没有读侧答案，自有栏的清空就是它唯一的退路。
 */
export function clearKeepsField(def: Block | undefined): boolean {
  return def !== undefined && prop<unknown>(def, DEFAULT_PROP) !== undefined
}

/**
 * 删一个值（只删这一槽；标签的声明与定义都不动）。
 *
 * ⚠️ **自有属性槽默认跟着一起删**：对普通块来说「这条属性」是用户手动加进来的，清空值
 *    是这个动作唯一的退路 —— 留下一个永远「待填」的行，用户就再也没法把它去掉。
 *    标签声明的属性正相反：声明在标签上，值清空后行仍在（那才是「待填」的意义）。
 *
 * ⚠️ `keepField`（清空后留栏）：定义给了缺省值的字段（`clearKeepsField`）走这一档 ——
 *    没槽的当场补登记（值先于槽写入的旧块也有份），行回到「待填」。
 *    「摘掉整栏」对这类字段另有专属命令（如「取消待办」），不带这个选项。
 */
export function clearValue(block: Block, propId: string, opts: { keepField?: boolean } = {}): void {
  // 引擎属性只读：与 `setValue` 同一条闸（清空同样没有语义）
  if (isEngineProp(propId)) return
  const hadSlot = ownPropIds(block).includes(propId)
  const hadValue = block.props !== undefined && propId in block.props
  if (!hadValue && !hadSlot && !opts.keepField) return
  const next = { ...(block.props ?? {}) }
  delete next[propId]
  if (opts.keepField) {
    if (!hadSlot) next[OWN_PROPS_PROP] = [...ownPropIds(block), propId]
  } else if (hadSlot) {
    const slots = ownPropIds(block).filter((id) => id !== propId)
    if (slots.length === 0) delete next[OWN_PROPS_PROP]
    else next[OWN_PROPS_PROP] = slots
  }
  // 属性袋不留空壳：`{}` 与「没有属性」在快照比较里是两种东西
  if (Object.keys(next).length === 0) delete block.props
  else block.props = next
  // 摘一个值是一次改动（早退那条路径已经保证「本来就没有」走不到这里）
  block.modified = Date.now()
}

/* ------------------------------------------------------------ 摘标签后的清理 */

/**
 * 摘掉一个标签后，**可清理**的值有哪些。
 *
 * 判据（与「值留存」口径配套）：
 *   ① 该标签声明了它；② 块上有值；③ **剩余标签都不声明它**（被别处声明 ⇒ 不是这一节的值）；
 *   ④ 它不是**本块自有字段**（用户自己加的那条属性是两件事，不随标签走）。
 * 摘标签**默认不清理**（值留存）—— 本函数只回答「清理的话会清哪些」，由用户决定。
 */
export function cleanableValues(block: Block, removedTag: Block, forest: readonly Block[]): string[] {
  const declared = declaredFieldIds(removedTag)
  if (declared.length === 0) return []
  const remaining = resolveTagIds(block, tagTargetsById(forest)).filter((t) => t.id !== removedTag.id)
  return cleanablePropsFrom(block, declared, remaining)
}

/**
 * 一块上「由某个声明来源带来、且不会在来源离开后继续成立」的属性槽。
 *
 * 用**槽存在**（key in props）而不是 `hasValue`：空串这类读侧算“未填”的槽
 * 在声明摘掉后仍会被 `fieldDeclared` 当成本块自有 → 长出一条去不掉的属性行。
 */
function cleanablePropsFrom(
  block: Block,
  declared: readonly string[],
  remainingTags: readonly Block[],
): string[] {
  const stillDeclared = new Set(remainingTags.flatMap((t) => declaredFieldIds(t)))
  const own = new Set(ownPropIds(block))
  return declared.filter((pid) => hasStoredProp(block, pid) && !stillDeclared.has(pid) && !own.has(pid))
}

function hasStoredProp(block: Block, propId: string): boolean {
  return block.props !== undefined && propId in block.props
}

/**
 * **移除标签的一条属性声明后，成员块上可一并移除的属性**（返回成员块 id）。
 *
 * 判据与 `cleanableValues` 同源：成员带着这个标签；块上存着这条属性槽；剩余标签
 * 都不声明它；也不是成员自己的自有槽（用户显式加的那条属性不随声明走）。
 * 只回答“清理的话会清哪些”，默认不清理；由用户显式选第二档才执行。
 */
export function cleanableDeclarationMemberIds(
  owner: Block,
  propId: string,
  forest: readonly Block[],
): string[] {
  if (!declaredFieldIds(owner).includes(propId)) return []
  const tags = tagTargetsById(forest)
  const out: string[] = []
  walkForest(forest, (block) => {
    if (block.id === owner.id || !hasTag(block, owner.id)) return
    const remaining = resolveTagIds(block, tags).filter((t) => t.id !== owner.id)
    if (cleanablePropsFrom(block, [propId], remaining).length > 0) out.push(block.id)
  })
  return out
}

/**
 * 贴「带值的标签引用」时真正能填的格。
 *
 * 判据只有两句：值必须是这枚标签**声明过**的字段；目标块**已经有值**的格一律跳过。
 * 不做 provenance、不做覆盖——值平铺在块上，谁来贴都不能替用户改已写下的东西。
 */
export function fillableTagValues(
  block: Block,
  tag: Block,
  values: Record<string, unknown>,
): Array<{ propId: string; value: unknown }> {
  const declared = new Set(declaredFieldIds(tag))
  return Object.entries(values)
    .filter(([propId]) => declared.has(propId) && !hasValue(block, propId))
    .map(([propId, value]) => ({ propId, value }))
}

/* ------------------------------------------------------------ 任务状态词汇 */

/**
 * 全部选项 id（**值域的权威清单**：按需物化补选项、种子查询认终态都走它）。
 *
 * 选项**块**的构造器在 `fixtures/task-vocabulary.ts`——显示名是库内容（数据，不是
 * 文案），与种子内容同住；这里只放代码要按 id 认的确定性 id。
 */
export const TASK_STATUS_CHOICE_IDS = [
  TASK_STATUS_TODO_ID,
  TASK_STATUS_DOING_ID,
  TASK_STATUS_DONE_ID,
  TASK_STATUS_ABANDONED_ID,
] as const
