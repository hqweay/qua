/**
 * 属性的**行派生**（UI 投影层）：面板行（`FieldRow`）、块下行（`BelowFields`）、
 * gutter 件（`GutterField`）。「算值」住 `props.ts`，「算行」住这里——
 * 本文件吃 `props.ts` 的读路径词汇，`props.ts` 从这里再导出，**对外的符号名不变**
 * （`core/index.ts` 只转一手）。
 *
 * 为什么单独一个文件：三个画法（属性面板／块下行／gutter）吃的是**同一份行派生**，
 * 各自只做过滤——行的构造只有一个地方（`fieldRowOf`），同一条属性在三个面上
 * 不会给出不同答案。这一层零 DOM、不落库。
 */
import { allChoicesOf, type PropChoice } from './choices.ts'
import { ICON_PROP, prop, type Block } from '../model/model.ts'
import { resolveTagIds, tagTargetsById } from '../identity/tags.ts'
import {
  DURATION_FORMAT,
  allPropDefs,
  cardinalityOf,
  choiceCells,
  choiceLookupOf,
  childDisplayPropsResolved,
  childPropsLookupOf,
  declaredFieldIds,
  fieldTableOf,
  formatOf,
  formulaIsDuration,
  hasReadValue,
  hasValue,
  isFieldHidden,
  ownFieldIds,
  ownPropIds,
  propKindOf,
  propLabel,
  representativeOf,
  singleValueOf,
  uiPositionOf,
  valueListOf,
  valueOf,
  readField,
  type Cardinality,
  type ChildPropsLookup,
  type ChoiceLookup,
  type FieldTable,
  type PropKind,
} from './props.ts'
import { enginePropValue, isEngineProp } from './fields.ts'
import { valueExprOf, type ValueUnit } from './value-expr.ts'
import { t } from '../infra/msg.ts'

/**
 * **一批行派生共用的扫库结果**（定义块、标签块、父块声明查找、select 选项表）。
 *
 * 为什么需要它：`fieldRows`／`gutterFieldsOf`／`gutterFieldsFor`／`belowFieldsFor`
 * 各自都从 `forest` 扫一遍定义块与标签块。单行重画同时要 gutter 与块下行时，
 * 同一次扫库被做了四遍——块越多，这笔固定成本越像「每键全库」。把这一份结果
 * 显式传给它们，扫库就退化成每批一次。
 *
 * ⚠️ **只在一次渲染批里共用**，不跨事务缓存：内容改动也会推进 `store.revision`，
 *    拿它当缓存键等于每键都失效。真正的跨事务缓存要等「属性/结构/可见性各自
 *    的修订号」都补齐（目前只有结构、属性两个），这里不做半套。
 */
export interface RowDerive {
  defs: Map<string, Block>
  tags: ReadonlyMap<string, Block>
  /** 字段读取表（含 `_rollup` 原始值；求值器由装配层注入，见 `rollupEvaluatorOf`） */
  fields: FieldTable
  /** 父块声明查找（`_childProps`）；给了 `blocksById` 才能建，省掉一次全库 walk */
  lookup?: ChildPropsLookup
  /** `select` 选项表的惰性缓存（gutter 与块下行共用一份） */
  look?: ChoiceLookup
}

/**
 * 建一份 `RowDerive`。
 *
 * `blocksById` 传 **store 的 byId 表**（`store.index.blocks`，活引用、增量维护）：
 * 传了就不再自己走一遍森林建 id 表。
 */
export function rowDeriveOf(
  forest: readonly Block[],
  blocksById?: ReadonlyMap<string, Block>,
  indexed?: Pick<RowDerive, 'defs' | 'fields'>,
): RowDerive {
  const allById = blocksById ?? tagTargetsById(forest)
  const derive: RowDerive = {
    defs: indexed?.defs ?? new Map(allPropDefs(forest).map((d) => [d.id, d])),
    tags: allById,
    fields: indexed?.fields ?? fieldTableOf(forest),
  }
  if (blocksById) {
    derive.lookup = { tags: derive.tags, blocks: blocksById, get: (id) => blocksById.get(id) }
  }
  return derive
}
/** 属性面板的一行（派生，不落库） */
export interface FieldRow {
  propId: string
  /** 显示名：定义块的正文；定义缺失时退回 propId（数据不静默消失） */
  label: string
  kind: PropKind
  /** 格式（同值形状内的约束与画法；缺省＝该 kind 的缺省格式） */
  format?: string
  /** 值形态：`one`（缺省）／`many` */
  cardinality: Cardinality
  value: unknown
  /** 汇总值的 provenance（只有 `_rollup` 有）：分子／分母；渲染层画 `2/8` 用它 */
  detail?: { done: number; total: number }
  /** 进度目标（定义块上的 `_target`；只有配了才有）：渲染层画 `3/8` 用它，值层不读 */
  target?: number
  /** **待定**（只有 `_rollup` 有）：域还没装齐，`value` 是「—」而不是半截数（见 `FieldRead.pending`） */
  pending?: boolean
  /**
   * 这一行的值**由汇总算出**（定义块上有 `_rollup`）：读时求值、不落盘、不可手改。
   *
   * 渲染层用它把值画成只读（条／分数／数），不画值控件；`detail` 只对带比率
   * 的汇总在场，所以「有没有 detail」不能代替这一格。
   */
  rollup?: true
  /**
   * 这一行的值**由公式算出**（定义块上有 `_formula`）：读时求值、不落盘、不可手改，
   * 与 `rollup` 同为来源轴派生——渲染层只读件的判据是 `rollup || formula`，两份不合并成一格：
   * 消费方将来要分「跨块汇总」与「同块计算」时这一格就是分界，合并了就得再拆回去。
   */
  formula?: true
  /**
   * 这一格的数是**时长（规范分钟）**、显示按自动量级换算（不足小时分钟、不足天小时、其余天）：
   * `_format: duration` 时盖上，或公式结果是未设 unit 的时长（自有或统计继承）时派生盖上——
   * 时长语义由公式本身派生、不靠格式格独占，裸数画法只去掉进度条、不去掉量纲。
   */
  duration?: true
  /**
   * 这一格的**显示单位后缀**（如「杯」）：手配 `_unit`、公式表达式自带 unit 或统计从源属性继承的单位。
   * 只影响显示（后缀贴在数值后），值层永远是裸数、不参与查询/合计。
   * 时长自动档（`duration`）在场时缺席：量级已换算，后缀只会重复或说谎。
   */
  unit?: string
  /** 有值；算不出数的派生行也是 false，但它不是「待填」（待填只指可手填的空格） */
  filled: boolean
  /** 定义块（缺失＝悬空定义，仍显示值） */
  def?: Block
  /** 直接标签里**声明了这条属性**的那些（按正文顺序）；空＝本块自有 */
  sources: Block[]
  /** 稳定排序键（声明的先后；同 propId 取最早那次） */
  order: number
  /**
   * `select` 行：这个块此刻能选的选项（`choicesFor` 的结果，记录序）。
   *
   * UI **不许**再读定义块上的任何「选项目录」——「这个块有哪些选项」只有这一个读法，
   * 属性面板与表格都吃它。
   */
  choices?: PropChoice[]
  /**
   * `select` 行：当前值对应的选项名（**即使它被作用域隐藏或已删**）。
   *
   * 找不到（选项真的没了／值来自另一个库）时缺席，由 UI 用字典兜底
   * 「选项已删除」——值本身不动，用户可显式清空。
   */
  currentChoiceLabel?: string
  /** `select` 行：当前值指向的选项**已删（墓碑）**（控件显示旧名 ＋ 「已删除」标记） */
  currentChoiceDeleted?: boolean
  /** `select` 多值行：当前值指向的选项名（顺序＝选项序；缺失项用「已删除」兜底） */
  currentChoiceLabels?: string[]
  /** `select` 多值行：当前值指向的选项（含墓碑；缺失项不在里面） */
  currentChoices?: PropChoice[]
  /**
   * `select` 多值行：当前值的 id，**与 `currentChoiceLabels` 逐项对齐**。
   *
   * 多值 chips 摘除某一项要按 id 摘：只靠标签文本反查会撞名（同名选项合法），
   * 靠 `valueListOf` 又与显示序不一致（显示按选项序、值按写入序）。
   */
  currentChoiceIds?: string[]
}

/**
 * 块属性的全部行：**标签属性 ∪ 块属性**，同一个 `propId` 只出现一次。
 *
 * ⚠️ **只算直接标签**：`#演员` 的成员不会因为 `#人物` 声明了属性就冒出那些属性。
 *    「算作」只影响成员列表（`core/tag-tree.ts` 的 `membersOf`），不影响这里。
 * ⚠️ 顺序：标签按打的先后、标签内按 `_fieldDefs` 顺序；同一 `propId` 取**最早那次**声明，
 *    因此多标签声明同一属性时行序不会随标签集合抖动（只随标签顺序变）。
 * ⚠️ 块属性排在标签属性之后：顺序由写入路径决定（先声明后显示），性质上两类现在都可能「待填」。
 */
export function fieldRows(block: Block, forest: readonly Block[], derive?: RowDerive): FieldRow[] {
  const defs = derive?.defs ?? new Map(allPropDefs(forest).map((d) => [d.id, d]))
  const tags = derive?.tags ?? tagTargetsById(forest)
  const fields = derive?.fields ?? fieldTableOf(forest)
  const rows = new Map<string, FieldRow>()
  let order = 0

  /** 同一份行派生里补 `select` 的几格：值控件的选项与当前值名字都从这里来 */
  let look: ChoiceLookup | undefined
  const lazyLook = (): ChoiceLookup =>
    derive ? (derive.look ??= choiceLookupOf(forest)) : (look ??= choiceLookupOf(forest))

  const danglingDeclared = new Set<string>()
  for (const tag of resolveTagIds(block, tags)) {
    for (const propId of declaredFieldIds(tag)) {
      const existing = rows.get(propId)
      if (existing) {
        existing.sources.push(tag)
        continue
      }
      const def = defs.get(propId)
      // 声明指向的定义已不在库里（进回收站/被清除）：悬空声明是合法中间态，
      // 读路径跳过它（与 declaredFields／gutter／API 投影同一条），恢复定义后自动接回。
      if (!def) {
        danglingDeclared.add(propId)
        continue
      }
      rows.set(propId, fieldRowOf(block, propId, def, [tag], order++, forest, lazyLook, fields))
    }
  }

  const ownSlots = new Set(ownPropIds(block))
  for (const propId of ownFieldIds(block)) {
    if (rows.has(propId)) continue
    // 悬空声明带来的值不冒充「本块自有」（除非有显式自有槽）：它跟着声明一起休眠，
    // 恢复定义后回到声明行；否则这里会长出一行无法从标签上摘掉的「未知属性」。
    if (danglingDeclared.has(propId) && !ownSlots.has(propId)) continue
    rows.set(propId, fieldRowOf(block, propId, defs.get(propId), [], order++, forest, lazyLook, fields))
  }

  return [...rows.values()].sort((a, b) => a.order - b.order)
}

/**
 * 单块行 ＋ **父块声明**（`_childProps`）的并入（面板/只读门面用；渲染批级走
 * `belowFieldsFor` 的同一条合并）。父块声明排在子块自己的行之后——它是环境给的
 * 注记，不是这一块的内容；子块已有的 propId 不重复出（自己的行优先）。
 */
export function fieldRowsWithParent(
  block: Block,
  forest: readonly Block[],
  parent: Block | null | undefined,
  blocksById?: ReadonlyMap<string, Block>,
  /**
   * 宿主已有的一份行派生（读门面按修订号缓存的那种）：汇总值要它的
   * `fields.evaluateRollup` 注入，缺省现建一份 **不带求值器** 的表会读成「—」。
   */
  derive?: RowDerive,
): FieldRow[] {
  const shared: RowDerive =
    derive ?? { defs: new Map(allPropDefs(forest).map((d) => [d.id, d])), tags: tagTargetsById(forest), fields: fieldTableOf(forest) }
  const rows = fieldRows(block, forest, shared)
  if (!parent) return rows
  let order = (rows[rows.length - 1]?.order ?? -1) + 1
  let look: ChoiceLookup | undefined
  const lazyLook = (): ChoiceLookup => (look ??= choiceLookupOf(forest))
  const merged = [...rows]
  for (const propId of childDisplayPropsResolved(parent, shared.lookup ?? childPropsLookupOf(forest, blocksById))) {
    if (merged.some((r) => r.propId === propId)) continue
    const def = shared.defs.get(propId)
    // 悬空显示声明（定义已删）跳过：没有 kind 可画，也不是这一块自己的值。
    if (!def) continue
    merged.push(fieldRowOf(block, propId, def, [], order++, forest, lazyLook, shared.fields))
  }
  return merged.sort((a, b) => a.order - b.order)
}

/**
 * **有效单位**（一行格子的单位从哪来，唯一解析点）：优先级 时长派生（自有或统计继承）＞ 手配 `_unit`
 * ＞ 公式表达式 unit ＞ 统计继承后缀。
 *   · 时长派生在场即盖自动量级（`duration` 标记），不分画法——画法只决定条／环／点阵还是裸数，
 *     量纲由公式本身派生（`formulaIsDuration`），选裸数不该把规范分钟数裸着露出来没单位；
 *     手配在时长派生下不生效（规范分钟贴「小时」就是说谎；定义页在时长派生时也不给配单位的行，
 *     两边同一判据）；
 *   · 公式表达式设了 unit：值已按表达式单位出数，后缀跟着表达式走（手配仍优先，那是显式配置）；
 *   · 统计（`sum`/`avg`/`min`/`max`）对源属性折叠，量纲随源：源是时长公式 ⇒ 结果仍是时长；
 *     源有手配单位 ⇒ 继承之。`count`/`ratio` 不继承（数的是块／比例，不是源值）。
 * 形状只读原始规格的 `measure.kind/prop` 两格（写侧已验形，读侧缺字段即不继承，不为显示判坏数据）。
 * 多值属性没有单个标量单位，v1 不贴。
 * 表格单元格行（`cellRow`）与面板行共用这一份判据，不各算一遍。
 */
const UNIT_WORD: Readonly<Record<ValueUnit, () => string>> = {
  minute: () => t('ui.props.duration.minute'),
  hour: () => t('ui.props.duration.hour'),
  day: () => t('ui.props.duration.day'),
}

export function effectiveUnitOf(
  def: Block | undefined,
  fields: FieldTable,
  propId: string,
): { unit?: string; duration?: boolean } {
  if (!def || propKindOf(def) !== 'number' || cardinalityOf(def) === 'many') return {}
  if (isDurationField(def, fields, propId)) return { duration: true }
  const kindOf = (id: string): string | undefined => fields.kinds.get(id)
  const raw = fields.rollups.get(propId) as { measure?: { kind?: unknown; prop?: unknown } } | undefined
  const m = raw?.measure
  const inheritable =
    m !== undefined &&
    (m.kind === 'sum' || m.kind === 'avg' || m.kind === 'min' || m.kind === 'max') &&
    typeof m.prop === 'string' &&
    m.prop !== ''
  const ownExpr = fields.formulas.get(propId) !== undefined ? valueExprOf(fields.formulas.get(propId)) : null
  const ownDuration = ownExpr !== null && formulaIsDuration(ownExpr, kindOf)
  const srcExpr =
    inheritable && fields.formulas.get(m.prop as string) !== undefined
      ? valueExprOf(fields.formulas.get(m.prop as string))
      : null
  const inheritedDuration = srcExpr !== null && formulaIsDuration(srcExpr, kindOf)
  // 时长派生（自有或继承）不分画法：裸数同样走自动量级（量纲由公式派生、不是画法发的）；
  // 同样压手配（见上）
  if (ownDuration || inheritedDuration) return { duration: true }
  const manual = fields.units.get(propId)
  if (manual !== undefined) return { unit: manual }
  // 公式表达式自带 unit：值已按该单位出数，后缀即表达式的单位
  if (ownExpr && 'op' in ownExpr && ownExpr.unit) return { unit: UNIT_WORD[ownExpr.unit]() }
  if (inheritable) {
    const srcUnit = fields.units.get(m.prop as string)
    if (srcUnit !== undefined) return { unit: srcUnit }
  }
  return {}
}

export function isDurationField(def: Block | undefined, fields: FieldTable, propId: string): boolean {
  if (!def || propKindOf(def) !== 'number') return false
  const fmt = formatOf(def)
  if (fmt === DURATION_FORMAT) return true
  if (fmt !== 'progress' && fmt !== 'ring' && fmt !== 'dots') return false
  const raw = fields.formulas.get(propId)
  if (raw === undefined) return false
  return formulaIsDuration(valueExprOf(raw), (id) => fields.kinds.get(id))
}

/**
 * 这一格的**比较分母**（进度目标）：常数 `_target`（定义级政策）或目标属性 `_targetProp`
 * （块级事实，如每单任务的计划工时）的**值**——目标的本质是分母，两种来源在这里收成一个数，
 * 渲染层只认这个数。目标属性经 `readField` 读（可以是公式／汇总派生）；没填／非正数 ⇒ 无目标，
 * 按常数兜底（两键互斥由写侧维护，读侧属性优先只对坏数据定胜负）。目标不进值层：查询排序只读实际值。
 */
export function targetValueOf(block: Block, propId: string, fields: FieldTable): number | undefined {
  const targetPropId = fields.targetProps.get(propId)
  if (targetPropId !== undefined) {
    const v = readField(block, targetPropId, fields).value
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  }
  return fields.targets.get(propId)
}

/**
 * 一行属性的**唯一构造点**：面板、gutter、块下行都吃它，各自只做过滤。
 *
 * 三处各拼一份行对象时，最先漂的是 `select` 的选项格（面板有、块下行没有 ⇒
 * 同一个值在两个面上一个能改一个只显示）。所以构造只在这里。
 */
function fieldRowOf(
  block: Block,
  propId: string,
  def: Block | undefined,
  sources: Block[],
  order: number,
  forest: readonly Block[],
  look: () => ChoiceLookup,
  fields: FieldTable,
): FieldRow {
  const engine = isEngineProp(propId)
  const rollup = fields.rollups.has(propId)
  const formula = fields.formulas.has(propId)
  const read = engine ? undefined : readField(block, propId, fields)
  const kind = def ? propKindOf(def) : 'text'
  /**
   * **布尔在属性行保留三态**：`readField` 按查询口径把「声明未填」归一成 `false`，
   * 但行面要区分「没点过」（面板 indeterminate／gutter 空方框）与「点了没勾」——
   * 这与 `readField` 的口径并不矛盾：查询问「这块算不算完成」，行面问「填过没有」。
   * 其余 kind 走 `readField`（缺省值在行上就该看得见，与查询同一个答案）。
   */
  const value: unknown = engine
    ? enginePropValue(block, propId)
    : rollup || formula
      ? read?.value
      : kind === 'checkbox' && valueOf(block, propId) === undefined
        ? undefined
        : read?.value
  const effUnit = effectiveUnitOf(def, fields, propId)
  const row: FieldRow = {
    propId,
    label: def ? propLabel(def) || propId : propId,
    kind,
    ...(def && formatOf(def) !== undefined ? { format: formatOf(def) } : {}),
    cardinality: def ? cardinalityOf(def) : 'one',
    // 引擎属性的值住在块顶层字段，`readField` 只读 props 袋 ⇒ 这里一处桥接
    value,
    ...(targetValueOf(block, propId, fields) !== undefined ? { target: targetValueOf(block, propId, fields) } : {}),
    ...(effUnit.duration ? { duration: true as const } : {}),
    ...(effUnit.unit !== undefined ? { unit: effUnit.unit } : {}),
    ...(read?.detail ? { detail: read.detail } : {}),
    ...(read?.pending ? { pending: true as const } : {}),
    ...(rollup ? { rollup: true as const } : {}),
    ...(formula ? { formula: true as const } : {}),
    // 派生（汇总／公式）与普通属性同一条可见性：**有值才算 filled**。
    // 此前按「声明过」判 filled，块下行给每条空公式/空域汇总都占一行空环加横杠，
    // 而普通属性没值是隐藏的（只进 +N 待填计数）——投影面没有值就没有可投影的东西。
    // 面板是管理面不受影响：算不出数的派生行画「—」（fields-section 读同一格）。
    filled: engine ? true : rollup || formula ? hasReadValue(read?.value) : hasValue(block, propId),
    def,
    sources,
    order,
  }
  if (!def || row.kind !== 'select') return row
  const cells = choiceCells(block, propId, def, forest, look())
  row.choices = cells.choices
  if (cells.currentChoiceLabel !== undefined) row.currentChoiceLabel = cells.currentChoiceLabel
  if (cells.currentChoiceDeleted === true) row.currentChoiceDeleted = true
  if (cells.currentChoiceLabels !== undefined) row.currentChoiceLabels = cells.currentChoiceLabels
  if (cells.currentChoices !== undefined) row.currentChoices = cells.currentChoices
  if (cells.currentChoiceIds !== undefined) row.currentChoiceIds = cells.currentChoiceIds
  return row
}

/**
 * **块下属性行**的派生：有值、且**没有画在块标后**的行。
 *
 * 与 `gutterFieldsOf`／面板吃同一份 `fieldRows`，只做过滤 —— 三个画法对同一条属性
 * 不会给出不同答案。
 *
 * 判据与 `block-dom` 的 gutter 分支**逐字对应**（只有 `select`／`checkbox` 会画图标）：
 * 手写一个 `block-left` 的 text 属性不会画图标，那它就得在块下行出现，不能两头都没有。
 *
 * 空值（声明了但没填）不进行，只记数：块下行是**定高一行**，用占位符铺满会把额度
 * 吃光（「负责人 — · 截止 — · 优先级 —」）；待填的可发现性交给面板与 `+N` 提示。
 * ⇒ 没有任何有值属性的块**不出这一行**（不靠空行表达 schema）。
 */
export interface BelowFields {
  /** 要画出来的行（有值、未上 gutter），顺序与面板一致 */
  rows: FieldRow[]
  /** 没值且可手填的行数（算不出数的派生行不算「待填」） */
  pending: number
  /**
   * 没值且可手填的行本体。块下行**不逐栏画它**（空值没有可投影的东西，
   * 无论单独还是有兄弟属性在场都一样）——它只作 `pending` 的数源，并供
   * 卡片白名单（`displayProps` 勾了的栏）逐栏画待填行；管理档展开的待填行
   * 是 `manageFieldsOf` 的另一份行集，不吃这一格。
   *
   * ⚠️ 它不改变「没有任何有值属性就不出这一格」那条既有判据：块下空间是
   *    「有东西可看」才占的，全空的声明由 `+N`／面板承担。
   */
  pendingRows: FieldRow[]
}

/**
 * **块下属性区的两档密度**：`summary` ＝ 一行摘要（多出来的收进 `+N`）／
 * `list` ＝ 一栏一行全显。
 *
 * 它是**看法**，不是值的形状：文档「这一块长多高」由读者与屏幕决定，
 * 所以档位住设备态（见 `Prefs.propsDensity`），单块的临时展开住 `propsExpanded`。
 */
export type PropsLineDensity = 'summary' | 'list'

/**
 * 块下属性区**画几行**（`0` ＝ 这一格整块不画）。
 *
 * ⚠️ **渲染与虚拟化估高吃同一份判据**：两处各算一遍（一处按「有没有属性行」的布尔、
 *    另一处按档位），长文档的滚动条就会系统性偏小或偏大——而那种偏差不会报错，
 *    只在滚到底部时露出来。
 *
 * `summary` 恒 1 行（超出 `cap` 的收进 `+N`）；
 * `list` 与「单块展开了」都是「一栏一行」＝ 有值行数。普通块下读投影不报待填，
 * 只有显式白名单或编辑面才把待填收成一行 `+N`——空值不逐栏画行，也不在
 * 读区制造「还差什么」的常驻提示。
 */
export function belowFieldsRows(
  fields: Pick<BelowFields, 'rows' | 'pendingRows'> | undefined,
  density: PropsLineDensity,
  expanded = false,
): number {
  const n = fields?.rows.length ?? 0
  const pending = fields?.pendingRows?.length ?? 0
  // 一栏一行只画有值行；待填收成一行聚合条数（逐栏画「待填」会让空栏的出现
  // 取决于兄弟有没有值——单独时整格不出、有了兄弟就冒出一排空行）
  if (density === 'list' || expanded) return n + (pending > 0 ? 1 : 0)
  return n === 0 && pending === 0 ? 0 : 1
}

/**
 * 块下行要露出什么的**附加口径**（视图白名单与露面约束）。
 *
 * 缺省（不传）时行为与「rich 默认」逐字一致：只来自标签声明／自有属性／父块声明。
 */
export interface BelowFieldsScope {
  /**
   * **显式要的栏**（视图白名单，已映射成 propId）：即使没有值、没有声明也产出一行。
   * 无值进 `pendingRows`（`+N`／一栏一行仍看得见），不静默消失。
   */
  wanted?: readonly string[]
  /**
   * gutter 行（`_uiPosition: block-left` 且有图标形）也进块下行。
   * 卡片没有块标与 gutter，块下行是这些属性**唯一**的露面。
   */
  includeGutter?: boolean
  /**
   * **待填也产出一格**（旁路「没有有值属性就不出这一格」那条准入）。
   *
   * 缺省 `false` 是块下读投影的判据：这里只回答「这块有什么事实」，空值连计数都不报。
   * 主体行下的管理档要它——那一档回答「这一块的字段在哪」，全空的块也得看得见
   * 「N 项待填」，否则「去把这一栏填上」没有入口（只能去抽屉里翻）。
   */
  keepPending?: boolean
}

/**
 * **这一行在成员块上是否露面**：块下行与 gutter 共用的唯一判据。
 *
 * 隐藏是**声明的一份贡献**，不是全局否决：别的标签仍声明、本块自有槽仍登记、
 * 或视图白名单显式要它，行照旧出现。这样多标签组合不会让一个标签吃掉另一个的列。
 *
 * ⚠️ 只用于**投影**（`belowFieldsFor`／gutter）；`fieldRows` 不筛——管理面
 *    （抽屉、字段卡、标签属性段）要看得见被藏的字段，否则眼睛关了再也打不开。
 */
export function rowVisibleIn(
  block: Block,
  row: Pick<FieldRow, 'propId' | 'sources'>,
  wanted?: ReadonlySet<string>,
): boolean {
  if (wanted?.has(row.propId)) return true
  if (row.sources.length === 0) return true
  // 只认**显式登记**的自有槽；成员块上一个值也是写在 `props[propId]`，
  // 但它属于这个标签声明的字段，不是「本块自己拥有这条属性」
  if (ownPropIds(block).includes(row.propId)) return true
  return row.sources.some((tag) => !isFieldHidden(tag, row.propId))
}

/** `asset` 且图片格式（未写 `_format` 按该 kind 的缺省格式 image 解释）——值控件与封面来源共用这一条判据。 */
export function isImageAssetRow(row: { kind: string; format?: string }): boolean {
  return row.kind === 'asset' && (row.format === undefined || row.format === 'image')
}


/** 块下属性行：批级派生（整屏一次扫库，行级只查表） */
export function belowFieldsFor(
  blocks: readonly Block[],
  forest: readonly Block[],
  /** 行的模型父块（`_childProps` 显示声明的来源）；省略 ⇒ 行为与旧签名完全一致 */
  parentOf?: (id: string) => Block | null | undefined,
  blocksById?: ReadonlyMap<string, Block>,
  scope: BelowFieldsScope = {},
  derive?: RowDerive,
): Map<string, BelowFields> {
  const defs = derive?.defs ?? new Map(allPropDefs(forest).map((d) => [d.id, d]))
  const tags = derive?.tags ?? tagTargetsById(forest)
  const fields = derive?.fields ?? fieldTableOf(forest)
  const lookup = derive?.lookup ?? childPropsLookupOf(forest, blocksById)
  let look: ChoiceLookup | undefined
  const lazyLook = (): ChoiceLookup =>
    derive ? (derive.look ??= choiceLookupOf(forest)) : (look ??= choiceLookupOf(forest))
  const out = new Map<string, BelowFields>()
  const wanted = scope.wanted === undefined ? undefined : new Set(scope.wanted)

  for (const block of blocks) {
    const rows = new Map<string, FieldRow>()
    let order = 0
    const danglingDeclared = new Set<string>()
    for (const tag of resolveTagIds(block, tags)) {
      for (const propId of declaredFieldIds(tag)) {
        const existing = rows.get(propId)
        if (existing) {
          existing.sources.push(tag)
          continue
        }
        const def = defs.get(propId)
        if (!def) {
          danglingDeclared.add(propId)
          continue
        }
        rows.set(propId, fieldRowOf(block, propId, def, [tag], order++, forest, lazyLook, fields))
      }
    }
    const ownSlots = new Set(ownPropIds(block))
    for (const propId of ownFieldIds(block)) {
      if (rows.has(propId)) continue
      if (danglingDeclared.has(propId) && !ownSlots.has(propId)) continue
      rows.set(propId, fieldRowOf(block, propId, defs.get(propId), [], order++, forest, lazyLook, fields))
    }
    // 父块声明（`_childProps`，含父块标签的声明）排在子块自己的行之后；
    // 子块已有的 propId 不重复出。有值才显示是同一条纪律（engine 行恒有值；
    // 普通属性子块没填就不出空行）。悬空显示声明（定义已删）跳过，与标签声明同一条。
    const parent = parentOf?.(block.id) ?? null
    for (const propId of childDisplayPropsResolved(parent, lookup)) {
      if (rows.has(propId)) continue
      const def = defs.get(propId)
      if (!def) continue
      rows.set(propId, fieldRowOf(block, propId, def, [], order++, forest, lazyLook, fields))
    }
    // 白名单在场＝**显式要这几栏**：没有声明、没有值的也补一行（待填也要看得见）
    if (scope.wanted !== undefined) {
      for (const propId of scope.wanted) {
        if (rows.has(propId)) continue
        rows.set(propId, fieldRowOf(block, propId, defs.get(propId), [], order++, forest, lazyLook, fields))
      }
    }

    const visible: FieldRow[] = []
    const waiting: FieldRow[] = []
    for (const row of rows.values()) {
      if (!rowVisibleIn(block, row, wanted)) continue
      if (scope.includeGutter !== true && isGutterRow(row)) continue
      // 派生行（`_formula`／`_rollup`）没有「待填」态：值读不出就是算不出（面板画「—」），
      // 不能进 `pendingRows`／`+N 项待填`——那会让块下行提示一个用户无法填的空格。
      if (row.filled) visible.push(row)
      else if (row.formula !== true && row.rollup !== true) waiting.push(row)
    }
    // 读值投影只画有值行；待填只在显式白名单或编辑面留下入口
    const keepWaiting = scope.wanted !== undefined || scope.keepPending === true
    if (visible.length > 0 || (waiting.length > 0 && keepWaiting)) {
      out.set(block.id, {
        rows: visible,
        pending: keepWaiting ? waiting.length : 0,
        pendingRows: keepWaiting ? waiting : [],
      })
    }
  }
  return out
}

/**
 * 按显示白名单收窄一批块下行（`undefined` ＝ 不覆写，原样拷贝返回）。
 *
 * 空数组是合法白名单（＝只标题）：整批清空。`pending`／`pendingRows` 也按白名单重算——
 * 只筛 `rows` 会把「待填」的计数漏在外面：清空白名单之后那一块仍然露出 `+3`，
 * 而屏幕上一条属性都没有。
 *
 * ⚠️ 白名单不只管「显不显」，还管**顺序**：行序按白名单下标排（与表格列序同一份答案）。
 * 面板里把字段拖到前面，卡面就该跟着变——只过滤不重排时，清单的顺序只对表格生效。
 */
export function constrainBelowFields(
  below: ReadonlyMap<string, BelowFields>,
  allowed: readonly string[] | undefined,
): Map<string, BelowFields> {
  if (allowed === undefined) return new Map(below)
  const ok = new Set(allowed)
  const rank = new Map(allowed.map((k, i) => [k, i] as const))
  const byRank = (a: FieldRow, b: FieldRow): number =>
    (rank.get(a.propId) ?? allowed.length) - (rank.get(b.propId) ?? allowed.length)
  const out = new Map<string, BelowFields>()
  for (const [id, data] of below) {
    const rows = data.rows.filter((r) => ok.has(r.propId)).sort(byRank)
    const pendingRows = data.pendingRows.filter((r) => ok.has(r.propId)).sort(byRank)
    if (rows.length === 0 && pendingRows.length === 0) continue
    out.set(id, { rows, pending: pendingRows.length, pendingRows })
  }
  return out
}

/**
 * 这条行会不会被画成块标后的图标（判据与 `block-dom` 的 gutter 分支同一份）。
 *
 * 导出给「行脸管理档」与它的估高用：那一档**不画** gutter 字段（块标旁已有那一格），
 * 判据必须与渲染的那一份逐字同源——两处各写一遍，`uiPosition` 的边界一变
 * 就会出现「行下多一个控件、上面还留着一个」。
 */
export function isGutterRow(row: FieldRow): boolean {
  if (!row.def) return false
  if (uiPositionOf(row.def) !== 'block-left') return false
  return row.kind === 'select' || row.kind === 'checkbox'
}

/**
 * **主体行下管理档的行集**：值段的行去掉 gutter 字段，再分出有值／待填。
 *
 * 判据只有 `isGutterRow` 一份：整组声明都是 gutter 字段的标签，在这里自然一条都不剩
 * （那一组的内容全在块标旁，行下再出现就是同一个值 30px 内两个可编辑控件）。
 *
 * 与 `belowFieldsFor` 的差别只有「只剩待填也留下」——管理档要看见「N 项待填」，
 * 块下行不要。两份都吃同一份 `FieldRow` 派生。
 */
export function manageFieldsOf(rows: readonly FieldRow[]): Pick<BelowFields, 'rows' | 'pending' | 'pendingRows'> {
  const visible: FieldRow[] = []
  const waiting: FieldRow[] = []
  for (const row of rows) {
    if (isGutterRow(row)) continue
    if (row.filled) visible.push(row)
    else if (row.formula !== true && row.rollup !== true) waiting.push(row)
  }
  return { rows: visible, pending: waiting.length, pendingRows: waiting }
}

/** 主体行下管理档这一档画什么（渲染与估高共用的那份判据；`planManageFields` 的产物） */
export interface ManagePlan {
  /** 值段要画的行：有值全显；「待填」展开时就地并进来 */
  rows: FieldRow[]
  /** 这一块一共几项待填（`+N` 的 n；展开后仍要它来画「收起」） */
  pendingTotal: number
  /** 待填此刻是不是展开着 */
  open: boolean
  /**
   * 占几行（估高用）：段头 ＋ 行 ＋ `+N` 行。只数**行**，像素换算归渲染层。
   */
  slots: number
}

/**
 * **这一块的管理档内容**（纯判据：没有 DOM、不写模型）。
 *
 * `null` ＝ 这一档不出现：没有值、也没有待填——一屏单块的开头不该多一条空带。
 *
 * ⚠️ **只管值段**，不要把它扩成「属性面板的一段」：字段声明不在这里，标签块的
 *    声明由正文里的定义身体（`.blk-def-body`）画——那一格本来就在、可折、带添加入口。
 *    两处都画就是同一段在一行下出现两次（图里当场见到过）。
 *
 * ⚠️ 渲染与虚拟化估高（`visibleRowHeight` 的 `manageRows`）都吃**这一份**：
 *    两处各算一遍，滚动条就会系统性偏小/偏大——那种偏差不报错，只在滚到底部时露出来。
 */
export function planManageFields(all: readonly FieldRow[], pendingOpen: boolean): ManagePlan | null {
  const fields = manageFieldsOf(all)
  const pendingTotal = fields.pendingRows.length
  if (fields.rows.length === 0 && pendingTotal === 0) return null
  const open = pendingOpen && pendingTotal > 0
  const rows = open ? [...fields.rows, ...fields.pendingRows] : [...fields.rows]
  // 段头只在值段真画行时占位；全空的块只剩那条 `+N` 行（不再套一个空段头）
  const slots = (rows.length > 0 ? 1 + rows.length : 0) + (pendingTotal > 0 ? 1 : 0)
  return { rows, pendingTotal, open, slots }
}

/** 属性 id 集合（模型口径的 `fieldsOf`：标签属性 ∪ 块属性） */
export function fieldIdsOf(block: Block, forest: readonly Block[]): string[] {
  return fieldRows(block, forest).map((r) => r.propId)
}

/** gutter 上的一件（派生，不落库） */
export interface GutterField {
  propId: string
  /** 定义块（必在：没有定义的行不进 gutter —— 没有 kind 就不知道该画成什么） */
  def: Block
  kind: PropKind
  value: unknown
  /** 有没有值。渲染方用它区分「未填」与「已填」，**不是**准入条件 */
  filled: boolean
  /** 字段基数（全 kind 轴；`select` 之外也可能是 `many`——多值不是 kind，是基数） */
  cardinality: Cardinality
  /**
   * `select`（单值）：当前值指向的选项（**含墓碑**）。渲染方据此取图标与显示名；
   * 值缺失／值不是选项 id ⇒ 缺席。
   */
  choice?: PropChoice
  /**
   * `select`（多值）：被选中的选项，**按选项序**（含墓碑/已隐藏——值还在就要显示）。
   * 渲染方据此画多枚图标；空数组＝未填。
   */
  picked?: PropChoice[]
  /**
   * 画在块左侧的图标：`select`（单值）＝ 选项 `_icon` ?? 定义 `_icon`。
   * `checkbox` 不吃这一格——它的图形由勾选状态决定（方框／勾）。
   */
  icon?: string
}

/** 当前值指向的选项（含墓碑：值还在，显示不能丢）；不是选项 id ⇒ 缺席 */
function choiceByValue(def: Block, value: unknown): PropChoice | undefined {
  const id = singleValueOf(value)
  if (id === '') return undefined
  return allChoicesOf(def).find((c) => c.id === id)
}

/** 多值：按选项序取回被选中的选项（含墓碑/已隐藏，值还在就要显示） */
function pickedChoicesOf(def: Block, value: unknown): PropChoice[] {
  const ids = new Set(valueListOf(value))
  if (ids.size === 0) return []
  return allChoicesOf(def).filter((c) => ids.has(c.id))
}

/** 块左侧画哪个图标：选项自己的图标优先，缺省退回定义块上的 `_icon` */
function gutterIconOf(def: Block, choice: PropChoice | undefined): string | undefined {
  return choice?.icon ?? prop<string>(def, ICON_PROP)
}

/** 一行字段 → gutter 上的一件（两个派生入口共用，避免逐行/批量两种形状漂移） */
function gutterFieldOf(
  row: { propId: string; def: Block; kind: PropKind; value: unknown; filled: boolean },
): GutterField {
  const cardinality = cardinalityOf(row.def)
  const many = cardinality === 'many'
  const choice = row.kind === 'select' && !many ? choiceByValue(row.def, row.value) : undefined
  const picked = row.kind === 'select' && many ? pickedChoicesOf(row.def, row.value) : undefined
  const icon = gutterIconOf(row.def, choice)
  return {
    propId: row.propId,
    def: row.def,
    kind: row.kind,
    value: row.value,
    filled: row.filled,
    cardinality,
    ...(choice ? { choice } : {}),
    ...(picked ? { picked } : {}),
    ...(icon ? { icon } : {}),
  }
}

/**
 * 这个块上**该在 gutter 画快捷入口**的属性。
 *
 * 为什么和 `fieldRows` 分开而写在 core：gutter 与右侧面板吃的是**同一份行派生**
 * （声明 ∪ 自有、同一 propId 只一行）。若各写一套过滤，两个编辑面迟早会对同一条属性
 * 给出不同答案（一边有值、一边说待填）。
 *
 * 判据：定义声明了 `_uiPosition: 'block-left'` ⇒ gutter 上画**快捷入口**，**不管有没有值**。
 *
 * ⚠️ 「有值」不是准入条件，这是这条规则的全部要点：gutter 上要出现的是
 *    **这个块有这条属性**，不是「这条属性有值」。前者是**入口**，后者是**状态**。
 *    要求有值就变成「第一个值必须先在别处填」——而这类属性存在的理由正是
 *    「一次点击就能改」的高频二元开关，没有第一下就没有第二下。
 *    ⇒ 未填的行照样返回，`filled` 交给渲染方决定怎么画（空心／不画／灰掉）。
 *
 * ⚠️ 调用方是**那一列的局部渲染**（只认一个块），不是整片森林的装饰层。
 *    整屏渲染请用批量的 `gutterFieldsFor`：本函数每调一次都要重扫定义块与标签块，
 *    逐行调就是 O(n²)。
 * ⚠️ 右侧面板用的是**同一份行派生**（见 `ui/properties.ts`），而且现在**也画全部行**：
 *    `_uiPosition` 只决定快捷入口在哪，不排除另一个编辑面。两面读同一份、写同一条命令、
 *    写完两边都重画，所以不会出现「一边改了、另一边没跟上」。
 */
export function gutterFieldsOf(block: Block, forest: readonly Block[], derive?: RowDerive): GutterField[] {
  // 口径必须与批量的 `gutterFieldsFor` 一致：它吃的是同一份 `fieldRows`（声明 ∪ 自有、同 id 一行），
  // 只是「扫库」在行级重复做了一遍 —— 所以单块用它、整屏用批量。
  const out: GutterField[] = []
  for (const row of fieldRows(block, forest, derive)) {
    if (!row.def) continue
    if (!rowVisibleIn(block, row)) continue
    if (uiPositionOf(row.def) !== 'block-left') continue
    out.push(
      gutterFieldOf({
        propId: row.propId,
        def: row.def,
        kind: row.kind,
        value: row.value,
        filled: row.filled,
      }),
    )
  }
  return out
}

/**
 * **块自己的状态图标**：行内实例原子 idle 槽的唯一动态信号，与块自己行 gutter 上的
 * 状态图标同源（`gutterIconOf`：选项图标 ?? 定义图标）。
 *
 * 有效值 = 显式提名（`_representative`）＞ 默认（块自己 gutter 第一枚已填单值 select）。
 *
 *   · 有有效提名（标签已声明、单值 select）时，槽归这条提名所有：它没填就不显，
 *     不拿别的字段递补——用户显式选定了这一格，没值就是没有；
 *   · 没有提名时按块自己 gutter 的同一顺序（标签声明在前、自有在后）取第一枚
 *     **已填**、单值 `select`、选项可解析且图标可解析的字段；
 *     未填（定义图标是「入口在」不是状态）、多值（单个图标说不清哪几个值）、
 *     checkbox（方框会被读成可打勾的开关）都不认领。
 */
export function statusIconOf(
  block: Block,
  forest: readonly Block[],
  derive?: RowDerive,
): string | undefined {
  const tags = derive?.tags ?? tagTargetsById(forest)
  const defs = derive?.defs ?? new Map(allPropDefs(forest).map((d) => [d.id, d]))
  let nominated = false
  for (const tag of resolveTagIds(block, tags)) {
    const repId = representativeOf(tag)
    if (repId === undefined) continue
    if (!declaredFieldIds(tag).includes(repId)) continue
    const def = defs.get(repId)
    if (!def || propKindOf(def) !== 'select' || cardinalityOf(def) !== 'one') continue
    nominated = true
    if (!hasValue(block, repId)) continue
    const choice = choiceByValue(def, valueOf(block, repId))
    if (!choice) continue
    const icon = gutterIconOf(def, choice)
    if (icon !== undefined) return icon
  }
  if (nominated) return undefined
  const fields = gutterFieldsFor([block], forest, derive).get(block.id) ?? []
  for (const field of fields) {
    if (field.kind !== 'select' || field.cardinality !== 'one' || !field.filled || !field.choice) continue
    if (field.icon !== undefined) return field.icon
  }
  return undefined
}

/**
 * 一次渲染批里所有该在 gutter 编辑的属性：**一次扫库，逐行分发**。
 *
 * 为什么不复用 `gutterFieldsOf` 逐行算：它每次调用都要重新扫一遍定义块与标签块，
 * 于是整屏渲染从 O(n) 变成 O(n²)。这里把「扫库」提到批级，行级只做查表。
 *
 * 返回 `Map<blockId, GutterField[]>`；没有 gutter 属性的块**不出现在 map 里**
 * （空数组与缺席同义，少一次存在性判断）。
 *
 * 行的口径与 `fieldRows` 一致：**标签属性在前（按标签的先后、标签内按声明顺序），
 * 块属性在后**，同一 `propId` 只出现一次。
 */
export function gutterFieldsFor(
  blocks: readonly Block[],
  forest: readonly Block[],
  derive?: RowDerive,
): Map<string, GutterField[]> {
  // 定义块与标签块各扫**一次**：行级只查表（同一批里给了 `RowDerive` 就复用）
  const defs = derive?.defs ?? new Map(allPropDefs(forest).map((d) => [d.id, d]))
  const tagById = derive?.tags ?? tagTargetsById(forest)

  const out = new Map<string, GutterField[]>()
  for (const block of blocks) {
    const fields = new Map<string, GutterField>()
    const take = (propId: string): void => {
      if (fields.has(propId)) return
      const def = defs.get(propId)
      // 没有定义就不知道该画成什么，不进 gutter（与 `fieldRows` 跳过悬空定义同因）
      if (!def) return
      if (uiPositionOf(def) !== 'block-left') return
      fields.set(
        propId,
        gutterFieldOf({
          propId,
          def,
          kind: propKindOf(def),
          value: valueOf(block, propId),
          filled: hasValue(block, propId),
        }),
      )
    }
    const blockTags = resolveTagIds(block, tagById)
    for (const tag of blockTags)
      for (const propId of declaredFieldIds(tag)) {
        if (isFieldHidden(tag, propId)) continue
        take(propId)
      }
    for (const propId of ownFieldIds(block)) {
      // 与单块/块下行同一条判据：值写在 `props[propId]` 不等于本块自有槽；
      // 被所有声明它的标签藏起来、又没有显式自有槽 ⇒ 这个声明不贡献 gutter。
      const sources = blockTags.filter((tag) => declaredFieldIds(tag).includes(propId))
      if (!rowVisibleIn(block, { propId, sources })) continue
      take(propId)
    }
    if (fields.size > 0) out.set(block.id, [...fields.values()])
  }
  return out
}
