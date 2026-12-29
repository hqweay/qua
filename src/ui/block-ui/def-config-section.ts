/**
 * **定义值配置段**（一条属性的值怎么装）：格式、基数、`ref` 候选域、select 的选项编辑器。
 *
 * 判据：这三件事都是「这条属性的值」的配置，散着画就是三段断片（空属性段 → 一行格式 →
 * 裸标题「选项」），读者拼不出它们的归属。归组后「选项」降为组内的一个名字，
 * 组头说明这组配置管的是**成员块的值**。select 的选项编辑器是既有组件
 * （`choices-editor.ts`），这里只是把它挂进组里——全量视角（`focusTag` 为空）。
 *
 * 段不认识宿主，可被多个壳挂载（抽屉／将来的就地投影）：
 * 写能力由 deps 注入（命令面），「写完谁重画」由 `repaint` 带；撤销粒度归宿主的写路径。
 * 主体把关在段内：`def()` 不是属性定义块 ⇒ 不画，宿主不必重复判。
 *
 * 只有有格式轴的 kind 才有格式段（select 的配置是选项编辑器；checkbox/ref 没有格式）；
 * 格式改动**不动任何值**：值仍是同一个字符串，只是校验与输入框类型变了。
 */
import type { Block, ClickMods, QueryNode, RollupPart, RollupSpec, ValueExpr } from '../../core/index.ts'
import { exprLabelOf } from './calc-flow.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton } from '../chrome/dir-pick.ts'
import {
  PROP_KINDS,
  allowsMany,
  blockLabel,
  cardinalityOf,
  clickModsOf,
  exclusiveTagOf,
  formatOf,
  type PropKind,
  isPropDef,
  PROP_KIND_SPECS,
  TARGET_PROP,
  calcAvailable,
  TARGET_PROPERTY_PROP,
  UNIT_PROP,
  formulaIsDuration,
  isTargetValue,
  isUnitValue,
  propKindOf,
  propLabel,
  readFormula,
  readRollup,
  refDomainOf,
  uiPositionOf,
  type RefDomain,
  type RefDomainMode,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { sectionInfo } from '../../view/info.ts'
import { renderIcon } from '../../view/icons.ts'
import { treeSummary } from '../query/query-tree.ts'
import { chipDel } from './config-sections.ts'
import { iconAction, labeledRow, stackedRow, wrapSectionBody } from './props-chrome.ts'
import { ChoicesEditor, type ChoiceActions } from './choices-editor.ts'

/** 来源段的档：手填（无线索）／统计／比率（皆汇总）／计算（公式）。互斥由写侧维护，读侧汇总先行（与 readField 胜负一致） */
type RollupSourceMode = 'manual' | 'stat' | 'ratio' | 'formula'

function sourceModeOf(spec: RollupSpec | undefined, formula: ValueExpr | null): RollupSourceMode {
  if (spec) return spec.measure.kind === 'ratio' ? 'ratio' : 'stat'
  return formula ? 'formula' : 'manual'
}

/** 统计态当前的 part；比率态没有单一度量，退回计数 */
function partOf(spec: RollupSpec): RollupPart {
  return spec.measure.kind === 'ratio' ? { kind: 'count' } : spec.measure
}

/** 格式的显示名（一张小表：格式是封闭集，翻不出去） */
function formatLabelOf(format: string): string {
  if (format === 'url') return t('ui.props.format.url')
  if (format === 'email') return t('ui.props.format.email')
  if (format === 'phone') return t('ui.props.format.phone')
  if (format === 'date') return t('ui.props.format.date')
  if (format === 'datetime') return t('ui.props.format.datetime')
  if (format === 'image') return t('ui.props.format.image')
  if (format === 'file') return t('ui.props.format.file')
  if (format === 'any') return t('ui.props.format.any')
  return t('ui.props.format.plain')
}

export interface DefConfigSectionDeps {
  /** 主体块活引用（每次现取：撤销/换库后旧引用可能已经不在森林里） */
  def: () => Block | undefined
  /** 写完谁重画（ctx 带）：宿主接自己的重画（抽屉＝整面板重画） */
  repaint: () => void
  /**
   * **立即重画**，绕过抽屉的焦点闸门。
   *
   * 来源段的控件全是下拉/勾选/按钮（没有半填的文本框），写完必须当场看到新的
   * 行与值：闸门会因焦点还在控件里而延后到「离开整片面板」，勾一下引用看不到
   * 任何变化。真正需要闸门的是文字输入（日期/数字半填），那些控件不走这里。
   */
  repaintNow: () => void
  /** 基数与选项的写入口（命令面；撤销/落盘都在宿主那条路上） */
  choices: ChoiceActions
  /** 改这条定义的类型（`_kind`）：目录建出的 text 空壳到这里补成真正的类型 */
  setKind: (defId: string, kind: PropKind) => void
  /** 定义格式的写入口（同值形状内的约束与画法；`plain` ＝ 摘键） */
  setFormat: (defId: string, format: string) => void
  /** 定义**汇总来源**的写入口（`_rollup`；`null` ＝ 手填、摘键） */
  setRollup: (defId: string, rollup: unknown | null) => void
  /** 定义**公式来源**的写入口（`_formula`；`null` ＝ 手填、摘键） */
  setFormula: (defId: string, formula: unknown | null) => void
  /** 打开计算流编辑一条公式（自动化步骤参数同一条流；完成才回调，取消不回调） */
  editFormula: (
    def: Block,
    current: ValueExpr | null,
    trigger: HTMLElement,
    onPick: (expr: ValueExpr) => void,
  ) => void
  /** 定义**目标值**的写入口（`_target`；`null` ＝ 摘键），只对 number 定义出现 */
  setTarget: (defId: string, target: number | null) => void
  /** 定义**目标属性**的写入口（`_targetProp`；`null` ＝ 摘键），分母取同块该属性的值 */
  setTargetProp: (defId: string, targetPropId: string | null) => void
  /** 定义**单位**的写入口（`_unit`；`null` ＝ 摘键），数值显示后缀，只对 number 定义出现 */
  setUnit: (defId: string, unit: string | null) => void
  /**
   * **编辑一个查询条件**（与查询块／视图切片同一台条件树；只要 `QueryNode`）。
   *
   * 来源段的「哪些算数」不发明第二种条件语言：写的是 `QueryNode`，树里能表达什么
   * 就能存什么。`$self` 在这里指**被数的候选块**（求值器按候选解析）。
   */
  editCondition: (
    def: Block,
    current: QueryNode | undefined,
    trigger: HTMLElement,
    onPick: (where: QueryNode | undefined) => void,
  ) => void
  /** 库里的属性定义（来源段挑「数值属性」候选；按定义序） */
  defs: () => readonly Block[]
  /** 写候选域（`null` ＝ 不限，摘键） */
  setRefDomain: (defId: string, domain: RefDomain | null) => void
  /** 专属定义提升为全局（删 `_exclusiveTo`，值／声明零迁移） */
  promoteDef: (defId: string) => void
  /** 哪些**标签**声明着这条定义（全局定义收窄归属前的准入检查；空＝还不属于任何标签） */
  declaringTagIds: (defId: string) => readonly string[]
  /** 全局定义锁为某个标签专属（写 `_exclusiveTo`；值／声明零迁移） */
  demoteDef: (defId: string, ownerTagId: string) => void
  /** 选一个归属标签（浮层归装配层；只选已有标签，不新建） */
  pickOwnerTag: (anchor: DOMRect, trigger: HTMLElement, onPick: (tagId: string) => void) => void
  /**
   * **`ref` 定义的候选域**（`_refDomain` 软约束）的三个入口：标签、指定块、查询。
   *
   * 选择器必须经装配层开（浮层不归段）；标签这一档收已有清单当排除项——
   * 第二次为同一个标签点「＋」不该再多给一条同样的 chip。
   */
  pickRefTag: (exclude: readonly string[], onPick: (tagId: string) => void, anchor: DOMRect) => void
  pickRefAnchor: (exclude: readonly string[], onPick: (blockId: string) => void, anchor: DOMRect) => void
  pickRefQuery: (onPick: (queryId: string) => void, anchor: DOMRect) => void
  /** 按 id 读块（候选域 chip 的悬空判定与显示名） */
  blockById: (id: string) => Block | undefined
  /** 短 id（悬空候选的显示） */
  shortId: (id: string) => string
  /** chip 名字可点＝打开它（与正文 chip 同一契约） */
  openRef: (to: string, mods: ClickMods) => void
  /* ---- 选项编辑器（select 定义）的读与浮层 ---- */
  /** 标签块的显示名（标签视角的抬头） */
  tagName: (id: string) => string
  /** 给选项选一个图标（装配层开浮层；未接 ⇒ 图标只读） */
  pickIcon?: (
    anchor: DOMRect,
    current: string,
    onPick: (icon: string) => void,
    trigger?: HTMLElement,
    face?: { color: string; onColor: (color: string) => void; recentColors: () => readonly string[] },
  ) => void
  /** 最近自定义色（设备态），与块脸选择器共用 */
  recentColors?: () => readonly string[]
}

export class DefConfigSection {
  private readonly deps: DefConfigSectionDeps
  /** 只保留当前展开定义；切换字段就退役旧编辑态。 */
  private inlineSection: { id: string; section: DefConfigSection } | undefined
  /** select 定义的选项编辑器（全量视角；实例跨重绘保留，输入焦点与行内状态不丢） */
  private readonly choicesFull: ChoicesEditor
  /**
   * 目标编辑态的模式（「固定值」还没填数时模式读不出来）：只在模型里两键都缺席时生效，
   * 一旦有键（写入完成／外部改动）模型模式接管。它是编辑态不是状态：不落盘、不进值层。
   */
  private targetEditorMode: 'constant' | 'property' | undefined

  constructor(deps: DefConfigSectionDeps) {
    this.deps = deps
    this.choicesFull = new ChoicesEditor({
      def: () => deps.def(),
      write: deps.choices,
      tagName: deps.tagName,
      pickIcon: (anchor, current, onPick, trigger, face) =>
        deps.pickIcon?.(anchor, current, onPick, trigger, face),
      recentColors: deps.recentColors,
      focusTag: () => '',
    })
  }

  /** 属性行复用同一配置 UI；只保留当前定义的编辑器状态。 */
  renderFor(def: Block): HTMLElement | null {
    const live = this.deps.blockById(def.id)
    if (!live) return null
    if (this.inlineSection?.id !== live.id) {
      this.inlineSection = {
        id: live.id,
        section: new DefConfigSection({ ...this.deps, def: () => this.deps.blockById(live.id) }),
      }
    }
    return this.inlineSection.section.render()
  }

  resetInline(): void {
    this.inlineSection = undefined
  }

  /** 主体不是属性定义块 ⇒ 不画（返回 null，宿主不挂） */
  render(): HTMLElement | null {
    const def = this.deps.def()
    if (!def || !isPropDef(def)) return null

    const config = document.createElement('section')
    config.className = 'props-section prop-def-config'
    // 不画段头「这条属性的值」：宿主（块行／抽屉抬头）已经说明「这是什么、什么类型」，
    // 段头只是重复一遍。真正的结构分组由组头的「统计什么／怎么呈现」承担。

    // 归属（全局/专属、可见性）是这条定义的「身份 + 状态」，放最上面：先说明它属于谁，再谈值怎么装
    config.appendChild(this.buildDefOwnership(def))
    config.appendChild(this.buildDefKind(def))
    // 汇总来源紧跟类型：它回答「这一格的值从哪来」，与「装什么形状」是相邻的一问
    for (const row of this.buildRollupSource(def)) config.appendChild(row)
    const card = this.buildDefCardinality(def)
    if (card) config.appendChild(card)
    const uiPosition = this.buildDefUiPosition(def)
    if (uiPosition) config.appendChild(uiPosition)
    const fmt = this.buildDefFormat(def)
    if (fmt) config.appendChild(fmt)
    // `ref` 的候选域：只对 ref 定义出现（别的 kind 没有「候选」这回事）
    const refDomain = this.buildRefDomain(def)
    if (refDomain) config.appendChild(refDomain)
    // 选项编辑器：这条属性「能选什么」就是它自己的子块，改完立刻看得到
    if (propKindOf(def) === 'select') {
      this.choicesFull.render()
      config.appendChild(this.choicesFull.root)
    }
    wrapSectionBody(config)
    return config
  }

  /**
   * **归属行**：这条定义是全局，还是只归某个标签（`_exclusiveTo`）。
   *
   * 它是定义的性质，不是消歧后缀；专属定义即使名字唯一也标出 owner。
   * owner 已删／已不是标签时显示「专属（标签已删除）」，仍可提升为全局。
   */
  private buildDefOwnership(def: Block): HTMLElement {
    const row = document.createElement('div')
    row.className = 'prop-row prop-def-scope prop-hug ui-row'
    const label = document.createElement('label')
    label.className = 'prop-label'
    const name = document.createElement('span')
    name.className = 'prop-name'
    name.textContent = t('ui.props.scope.label')
    label.append(name)
    const value = document.createElement('span')
    value.className = 'prop-value'
    const owner = exclusiveTagOf(def)
    const ownerBlock = owner === undefined ? undefined : this.deps.blockById(owner)
    const scope = document.createElement('span')
    scope.className = 'props-def-scope'
    scope.dataset.propScope = owner === undefined ? 'global' : ownerBlock ? 'private' : 'other'
    const scopeTip =
      owner === undefined
        ? t('ui.props.scope.globalHint')
        : ownerBlock
          ? t('ui.props.exclusiveSuffix', { tag: this.deps.tagName(owner) })
          : t('ui.props.exclusiveOwnerDeletedSuffix')
    scope.dataset.tip = scopeTip
    scope.setAttribute('aria-label', scopeTip)
    renderIcon(scope, owner === undefined ? 'lucide:globe' : 'lucide:lock', 'lock', 'sm')
    value.appendChild(scope)
    // 状态用「图标＋文字」写清楚当前归属；右边的图标只是动作（提升/收窄），不是状态。
    // 只画两个同色图标时读者分不清哪个是现在、点了会怎样。
    const stateText = document.createElement('span')
    stateText.className = 'props-def-scope-text'
    stateText.textContent =
      owner === undefined
        ? t('ui.props.scope.global')
        : ownerBlock
          ? t('ui.props.exclusiveSuffix', { tag: this.deps.tagName(owner) })
          : t('ui.props.exclusiveOwnerDeletedSuffix')
    value.appendChild(stateText)
    if (owner !== undefined) {
      const promote = iconAction('lucide:globe', t('ui.props.promote'), () => this.deps.promoteDef(def.id))
      promote.dataset.promoteDef = def.id
      value.appendChild(promote)
    } else {
      /**
       * 全局定义的**收窄入口**（与上面的「提升」是同一条判据的两个方向）。
       * `declaringTagIds` 只返回标签，所以「唯一声明者」按定义就是那个标签：
       *   0 个 → 选一个标签；1 个 → 直接锁定并点名；多个 → 不画锁。
       * 多个时**不画**这颗锁，把原因并进归属图标的说明——而不是画一颗禁用按钮：
       * 禁用控件在部分浏览器收不到悬停，tip 出不来就成了「灰了点不动也不知道为什么」。
       */
      const declaring = this.deps.declaringTagIds(def.id)
      if (declaring.length > 1) {
        scope.dataset.tip = `${scopeTip} ${t('ui.props.demoteBlockedMulti')}`
        scope.setAttribute('aria-label', scope.dataset.tip)
      } else {
        const sole = declaring.length === 1 ? declaring[0]! : undefined
        const btn = iconAction(
          'lucide:lock',
          sole === undefined
            ? t('ui.props.demotePickOwner')
            : t('ui.props.demoteToOwner', { tag: this.deps.tagName(sole) }),
          () => {
            if (sole !== undefined) this.deps.demoteDef(def.id, sole)
            else this.deps.pickOwnerTag(btn.getBoundingClientRect(), btn, (tagId) => this.deps.demoteDef(def.id, tagId))
          },
        )
        btn.dataset.demoteDef = def.id
        value.appendChild(btn)
      }
    }
    row.append(label, value)
    return row
  }

  /**
   * **基数**（`_cardinality`）：一条属性在**一个块上**能有几个值。
   *
   * 它原来只在 `ChoicesEditor` 里（"允许多个值"），于是只有 `select` 定义做得到——
   * 而基数轴早就推广到全 kind（`PROP_KIND_SPECS[kind].many`：text／number／select／ref／asset，
   * date 先 one、checkbox 永不 many）。同一件事只有一类属性做得到，用户会以为
   * 「引用不能是列表」；真相是**界面没给入口**。
   *
   * 判据与写路径同一份：显隐读 `allowsMany(propKindOf(def))`，闸门在
   * `core.props/set-choice-cardinality`（切回 `one` 时挡住「库里仍有 >1 个值」）。
   * 命令拒绝时把控件重画回模型里的那个值——复选框不能停在用户点出来的状态上。
   */
  private buildDefCardinality(def: Block): HTMLElement | null {
    const kind = propKindOf(def)
    if (!allowsMany(kind)) return null
    /**
     * **派生值没有「多个」**：汇总算出来的是一个标量（比率也是一个数），
     * `_cardinality: many` 对它不参与任何读路径——画出来就是一个不生效的开关。
     * 写来源时命令会把 `many` 顺手摘掉（`setPropRollup`），这里不再兜底。
     */
    if (readRollup(def) !== undefined || readFormula(def) !== null) return null
    const row = document.createElement('div')
    row.className = 'prop-row prop-def-multi prop-hug ui-row'
    const label = document.createElement('label')
    label.className = 'prop-label'
    const name = document.createElement('span')
    name.className = 'prop-name'
    name.textContent = t('ui.props.cardinality.label')
    label.append(name)
    const value = document.createElement('span')
    value.className = 'prop-value'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'prop-check'
    box.dataset.defMulti = '1'
    box.checked = cardinalityOf(def) === 'many'
    box.addEventListener('change', () => {
      this.deps.choices.setCardinality(def.id, box.checked ? 'many' : 'one')
      // 拒绝切回单值时模型不变、也没有 store 订阅重画；离散开关立即按模型回显。
      this.deps.repaintNow()
    })
    value.append(box)
    label.append(sectionInfo(t('ui.props.cardinality.hint')))
    row.append(label, value)
    return row
  }

  /**
   * **类型**（`_kind`）：这条属性的值装什么形状。
   *
   * 它和格式、基数并列——都是这条定义的配置，不是创建时的一次性决定。
   * 目录新建写出的 text 空壳在这里改成真正的类型；改的是读法，值一个字节不动。
   */
  private buildDefKind(def: Block): HTMLElement {
    const row = document.createElement('div')
    row.className = 'prop-row prop-hug prop-def-kind ui-row'
    const label = document.createElement('label')
    label.className = 'prop-label'
    const name = document.createElement('span')
    name.className = 'prop-name'
    name.textContent = t('ui.props.kind.label')
    label.append(name)
    const sel = pickOne({
      className: 'prop-input',
      options: PROP_KINDS.map((k) => ({ value: k, label: t(`ui.props.kind.${k}`) })),
      value: propKindOf(def),
    })
    sel.dataset.defKind = '1'
    sel.addEventListener('change', () => {
      this.deps.setKind(def.id, sel.value as PropKind)
      this.deps.repaintNow()
    })
    row.append(label, sel)
    return row
  }
  /** 定义格式的一段（没有格式轴的 kind 返回 null：不给一个点了没用的下拉） */
  private buildDefFormat(def: Block): HTMLElement | null {
    const kind = propKindOf(def)
    // number 的格式＝画法，归来源段管（这里不再画一个重复的通用格式下拉）
    if (kind === 'number') return null
    const spec = PROP_KIND_SPECS[kind]
    if (spec.formats.length === 0) return null
    const row = document.createElement('div')
    row.className = 'prop-row prop-def-format ui-row'
    const label = document.createElement('label')
    label.className = 'prop-label'
    const name = document.createElement('span')
    name.className = 'prop-name'
    name.textContent = t('ui.props.format.label')
    label.append(name)
    const sel = pickOne({
      className: 'prop-input',
      options: spec.formats.map((f) => ({ value: f, label: formatLabelOf(f) })),
      // 没写过 `_format` 时显示该 kind 的第一个格式（text 的 plain／asset 的 image）
      value: formatOf(def) ?? spec.formats[0] ?? '',
    })
    sel.dataset.defFormat = '1'
    sel.addEventListener('change', () => {
      this.deps.setFormat(def.id, sel.value)
      this.deps.repaintNow()
    })
    row.append(label, sel)
    return row
  }

  /**
   * **目标值**（`_target`）：进度的比较基准（如打卡目标 8 杯）。
   *
   * 只有 number 定义出现这一行；空框＝没设，0/负数不写（写侧判据拒绝）。
   * 它是配置不是值，解释退到 `data-tip`，不占正文宽度。
   */
  private buildDefTarget(def: Block): HTMLElement | null {
    if (propKindOf(def) !== 'number') return null
    const raw = def.props?.[TARGET_PROP]
    const input = document.createElement('input')
    input.type = 'number'
    input.min = '1'
    input.step = 'any'
    input.className = 'prop-input'
    input.dataset.defTarget = '1'
    input.placeholder = t('ui.props.target.placeholder')
    input.dataset.tip = t('ui.props.target.hint')
    input.setAttribute('aria-label', t('ui.props.target.label'))
    if (isTargetValue(raw)) input.value = String(raw)
    input.addEventListener('change', () => {
      const text = input.value.trim()
      const next = text === '' ? null : Number(text)
      this.targetEditorMode = 'constant'
      this.deps.setTarget(def.id, next)
      // 写侧静默拒绝坏值：输入框跟着会被接受的形状走，不留一个「填了却没存」的假象
      input.value = next !== null && isTargetValue(next) ? String(next) : isTargetValue(raw) ? String(raw) : ''
    })
    return labeledRow('prop-def-target', t('ui.props.target.label'), input)
  }

  /**
   * **快捷入口位置**（`_uiPosition`）：勾上把当前值图标画在块标后（`select`／`checkbox`），
   * 不勾则留在块下属性行；属性面板两处仍都能改，不是显示开关。
   */
  private buildDefUiPosition(def: Block): HTMLElement | null {
    const kind = propKindOf(def)
    if (kind !== 'select' && kind !== 'checkbox') return null
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'prop-check'
    box.dataset.choiceGutter = '1'
    box.dataset.defUiPosition = '1'
    box.checked = uiPositionOf(def) === 'block-left'
    box.addEventListener('change', () => {
      this.deps.choices.setUiPosition(def.id, box.checked ? 'block-left' : 'panel')
      this.deps.repaintNow()
    })
    const row = labeledRow('prop-def-ui-position', t('ui.props.choice.gutter'), box)
    row.querySelector('.prop-label')?.appendChild(sectionInfo(t('ui.props.choice.gutterTitle')))
    return row
  }

  /**
   * **目标属性**（`_targetProp`）：比较分母取同块另一条属性的值（每块的计划工时等块级事实）。
   *
   * 互斥不在这一行里谈：模式开关归「目标来源」行（`buildTargetRows`），切模式时写侧互清。
   * 候选只列单值 number 定义（多值没有标量读法，与自动化抄值准入同一条）。
   * 当前引用悬空（源被删／改型）仍画出来标悬空，不静默换一个。占位「请选择属性」未选不写。
   */
  private buildDefTargetProp(def: Block): HTMLElement | null {
    if (propKindOf(def) !== 'number') return null
    const raw = def.props?.[TARGET_PROPERTY_PROP]
    const current = typeof raw === 'string' && raw.trim() !== '' ? raw : ''
    const options = [
      { value: '', label: t('ui.props.targetProp.pick') },
      ...this.deps
        .defs()
        .filter((d) => d.id !== def.id && propKindOf(d) === 'number' && cardinalityOf(d) !== 'many')
        .map((d) => ({ value: d.id, label: propLabel(d) || d.id })),
    ]
    if (current !== '' && !options.some((o) => o.value === current)) {
      options.splice(1, 0, {
        value: current,
        label: t('ui.props.unknown', { id: this.deps.shortId(current) }),
      })
    }
    const sel = pickOne({ className: 'prop-input', options, value: current })
    sel.dataset.defTargetProp = '1'
    sel.addEventListener('change', () => {
      if (sel.value === '') return
      this.targetEditorMode = 'property'
      this.deps.setTargetProp(def.id, sel.value)
      this.deps.repaintNow()
    })
    const row = labeledRow('prop-def-target-prop', t('ui.props.targetProp.label'), sel)
    return this.withLabelHint(row, t('ui.props.targetProp.hint'))
  }

  /**
   * **目标来源**（一行决策）：比较分母从哪来——不设／固定数值／属性值。
   *
   * 一个决定一行：常数与属性此前是并列两行、靠写侧互清维持互斥，用户看不见哪行在生效；
   * 收成一行的模式开关后，互斥是结构本身（选中哪档才画哪档的控件）。
   * 模式由模型派生（键在场即模式，属性优先与读侧 `targetValueOf` 同一胜负）；
   * 刚切到「固定值」还没填数时模式读不出来，用编辑态 `targetEditorMode` 顶上，
   * 写下第一个值后模型接管。切模式即时互清另一键（语义与写侧一致，不让两键同时在场）。
   */
  private buildTargetRows(def: Block): HTMLElement[] {
    if (propKindOf(def) !== 'number') return []
    const hasProp = typeof def.props?.[TARGET_PROPERTY_PROP] === 'string' && def.props[TARGET_PROPERTY_PROP].trim() !== ''
    const hasConst = isTargetValue(def.props?.[TARGET_PROP])
    const modelMode = hasProp ? 'property' : hasConst ? 'constant' : 'none'
    const effective = modelMode !== 'none' ? modelMode : (this.targetEditorMode ?? 'none')
    const sel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'none', label: t('ui.props.targetSource.none') },
        { value: 'constant', label: t('ui.props.targetSource.constant') },
        { value: 'property', label: t('ui.props.targetSource.property') },
      ],
      value: effective,
    })
    sel.dataset.defTargetSource = '1'
    sel.addEventListener('change', () => {
      const next = sel.value as 'none' | 'constant' | 'property'
      if (next === 'none') {
        this.targetEditorMode = undefined
        this.deps.setTarget(def.id, null)
        this.deps.setTargetProp(def.id, null)
      } else if (next === 'constant') {
        this.targetEditorMode = 'constant'
        if (hasProp) this.deps.setTargetProp(def.id, null)
      } else {
        this.targetEditorMode = 'property'
        if (hasConst) this.deps.setTarget(def.id, null)
      }
      this.deps.repaintNow()
    })
    const sourceRow = labeledRow('prop-def-target-source', t('ui.props.targetSource.label'), sel)
    const rows = [this.withLabelHint(sourceRow, t('ui.props.targetSource.hint'))]
    if (effective === 'constant') {
      const row = this.buildDefTarget(def)
      if (row) rows.push(row)
    } else if (effective === 'property') {
      const row = this.buildDefTargetProp(def)
      if (row) rows.push(row)
    }
    return rows
  }

  /**
   * **单位**（`_unit`）：数值显示的后缀标注（如「杯」），与画法正交、只影响显示（值仍是裸数）。
   *
   * 时长派生在场时不画这一行（下方组装处判）：那时数值按量级自动换算显示，
   * 再贴手配后缀就是「90 小时」式误读。统计的量纲继承在行派生里自动完成，这里只管手配本身。
   * 写侧静默拒绝坏值（超长）：输入框跟着被接受的形状走，不留「填了没存」的假象。
   */
  private buildDefUnit(def: Block): HTMLElement | null {
    if (propKindOf(def) !== 'number') return null
    const raw = def.props?.[UNIT_PROP]
    const current = isUnitValue(raw) ? raw.trim() : ''
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'prop-input'
    input.dataset.defUnit = '1'
    input.placeholder = t('ui.props.unit.placeholder')
    input.setAttribute('aria-label', t('ui.props.unit.label'))
    input.value = current
    input.addEventListener('change', () => {
      const text = input.value.trim()
      if (text !== '' && !isUnitValue(text)) {
        input.value = current
        return
      }
      this.deps.setUnit(def.id, text === '' ? null : text)
    })
    const row = labeledRow('prop-def-unit', t('ui.props.unit.label'), input)
    return this.withLabelHint(row, t('ui.props.unit.hint'))
  }

  /**
   * **画法**（`_format`）：同一份进度的视觉编码——裸数／条／环／点阵。
   *
   * 它是 number 的格式轴（`PROP_KIND_SPECS.number.formats`），不是新槽：
   * 条通用、环看占比、点阵数天数（目标太大自动降级成条）。写侧 `setFormat` 验封闭集，
   * 所以界面这里只列注册表里的值，不给手填。
   */
  private buildProgressStyle(def: Block): HTMLElement {
    const fmt = formatOf(def)
    const sel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'plain', label: t('ui.props.style.plain') },
        { value: 'progress', label: t('ui.props.style.progress') },
        { value: 'ring', label: t('ui.props.style.ring') },
        { value: 'dots', label: t('ui.props.style.dots') },
        // 时长公式未选画法时写侧盖的 duration 就是当前值：列出来可选回去，
        // 不让下拉在「没选」与「写侧盖的」之间对不上（选别的画法即离开自动单位裸数读法，
        // 时长语义仍由公式派生、数字照样按自动单位格式化）。
        ...(fmt === 'duration' ? [{ value: 'duration', label: t('ui.props.style.duration') }] : []),
      ],
      value: fmt ?? 'plain',
    })
    sel.dataset.defStyle = '1'
    sel.addEventListener('change', () => {
      this.deps.setFormat(def.id, sel.value)
      this.deps.repaintNow()
    })
    const row = labeledRow('prop-def-style', t('ui.props.style.label'), sel)
    return this.withLabelHint(row, t('ui.props.style.hint'))
  }

  /**
   * 标题只说这组回答什么问题（统计什么／怎么呈现），不写解释——解释仍走 ⓘ。
   */
  private configGroup(title: string, rows: readonly HTMLElement[]): HTMLElement | null {
    if (rows.length === 0) return null
    const box = document.createElement('div')
    box.className = 'prop-def-group'
    const head = document.createElement('div')
    head.className = 'prop-def-group-title'
    head.textContent = title
    box.appendChild(head)
    for (const row of rows) box.appendChild(row)
    return box
  }

  /**
   * 把一行的 ⓘ **挂到标签旁（左侧）**，而不是值后面。
   *
   * 判据：ⓘ 解释的是「这个字段是什么」，属于标签；挂在值后面会把控件右缘往左推，
   * 一行的值右列就参差不齐——右对齐的干净形状要求控件永远是行内最右的那一件。
   */
  private withLabelHint(row: HTMLElement, hint: string): HTMLElement {
    row.querySelector('.prop-label')?.append(sectionInfo(hint))
    return row
  }

  /**
   * **来源**（`_rollup`／`_formula`，同一来源轴互斥）：手填、从子块折叠（统计／比率），
   * 还是由同块其他属性算出（计算）。汇总三层分开问：范围（域）→算什么（度量）→哪些算数（条件）；
   * 计算态只有一颗打开计算流的按钮（语言与自动化步骤参数共用 `ValueExpr`，不为公式另起编辑器）。
   * 条件用查询条件语言（`QueryNode`），不发明第二种；「完成」是普通条件，不是专门的布尔词。
   * 「手填」不是第四种来源而是没有来源；统计/比率写 `_rollup`（比率额外写 progress 格式），计算写 `_formula`。
   * 结构上分三档：来源（顶层决定）→「怎么算」组→「怎么呈现」组（仅 number；目标+画法）。
   */
  private buildRollupSource(def: Block): HTMLElement[] {
    const kind = propKindOf(def)
    const isNumber = kind === 'number'
    // 汇总（统计／比率）只有 number 目标有读路径；计算（公式）按类型表推导：
    // number/text/date 有运算结果能落进去，checkbox/select/ref/asset 连一格都落不进——不画这一段
    const canFormula = calcAvailable(kind)
    if (!isNumber && !canFormula) return []
    const spec = readRollup(def)
    const formula = readFormula(def)
    const mode = sourceModeOf(spec, formula)
    const out: HTMLElement[] = []

    const modeSel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'manual', label: t('ui.props.rollup.manual') },
        ...(isNumber
          ? [
              { value: 'stat', label: t('ui.props.rollup.stat') },
              { value: 'ratio', label: t('ui.props.rollup.ratio') },
            ]
          : []),
        ...(canFormula ? [{ value: 'formula', label: t('ui.props.formula.calc') }] : []),
      ],
      value: mode,
    })
    modeSel.dataset.defRollupSource = '1'
    modeSel.addEventListener('change', () => {
      const next = modeSel.value as RollupSourceMode
      if (next === mode) return
      const live = spec ? this.rollupNow(spec) : undefined
      const domain = live?.domain ?? { kind: 'children' }
      if (next === 'manual') {
        // 手填＝没有来源：两条来源轴一起摘干净，不留「切了等于没切」
        this.deps.setRollup(def.id, null)
        this.deps.setFormula(def.id, null)
        this.deps.repaintNow()
        return
      }
      if (next === 'stat') {
        this.writeRollup(def, { domain, measure: { kind: 'count' } })
        return
      }
      if (next === 'formula') {
        // 切到「计算」立刻开计算流（锚点是来源下拉本身）：完成才写入；
        // 取消（Esc）不写、也不重画——下拉停在「计算」而模型仍是手填，
        // 下一次重画（失焦／store 变化）会把它拨回手填，不说谎也不假成功。
        const liveDef = this.deps.def()
        this.deps.editFormula(def, liveDef ? readFormula(liveDef) : formula, modeSel, (expr) =>
          this.writeFormula(def, expr),
        )
        return
      }
      // 比率默认不猜「什么算完成」：两侧条件都空＝域内全部 / 全部（100%），条件由用户写
      this.writeRollup(def, {
        domain,
        measure: { kind: 'ratio', numerator: { kind: 'count' }, denominator: { kind: 'count' } },
      })
    })
    const sourceRow = labeledRow('prop-def-rollup', t('ui.props.rollup.label'), modeSel)
    out.push(
      this.withLabelHint(
        sourceRow,
        mode === 'formula' ? t('ui.props.formula.hint') : t('ui.props.rollup.hint'),
      ),
    )

    // 「怎么算」组：汇总态是范围／度量／条件；计算态是一颗打开计算流的按钮（表达式摘要即按钮文案）
    const compute = spec && mode === 'stat' ? this.buildRollupStatRows(def, spec)
      : spec && mode === 'ratio' ? this.buildRollupRatioRows(def, spec)
      : mode === 'formula' ? this.buildFormulaRows(def, formula) : []
    const computeGroup = this.configGroup(
      mode === 'formula' ? t('ui.props.formula.calc') : t('ui.props.defGroup.compute'),
      compute,
    )
    if (computeGroup) out.push(computeGroup)

    // 「怎么呈现」组：目标（常数／属性两来源）+ 画法（同一份进度的满格线和视觉编码），后读「怎么画」。
    // 只对 number 定义成立（target／进度画法都只属于 number）；四种来源共用这一组——
    // 来源答「值从哪来」，目标答「跟什么比」，画法答「怎么画」，三轴正交不互相藏下拉。
    // 时长公式的自动单位不占画法格：没选画法时写侧盖 duration（裸数自动单位），
    // 选了条／环／点阵就画那个、数字仍按自动单位格式化（行派生 `duration` 标记）。
    if (isNumber) {
      const present: HTMLElement[] = []
      // 比率的值已是 0..1（满格天然是 1），填目标是无效配置——渲染时 detail 也优先于 target
      if (mode !== 'ratio') {
        present.push(...this.buildTargetRows(def))
        // 单位行：时长派生在场时不给（自动量级与手配后缀二选一，见 buildDefUnit）；
        // 自有公式与统计继承同一判据（继承来的时长同样压手配，见 effectiveUnitOf），
        // 不在这里另发明一档。
        const kindOf = (id: string): string | undefined => {
          const d = this.deps.defs().find((x) => x.id === id)
          return d ? propKindOf(d) : undefined
        }
        const statMeasure = spec && 'prop' in spec.measure ? spec.measure : null
        const inheritedDuration =
          statMeasure !== null &&
          (statMeasure.kind === 'sum' || statMeasure.kind === 'avg' || statMeasure.kind === 'min' || statMeasure.kind === 'max') &&
          (() => {
            const src = this.deps.defs().find((x) => x.id === statMeasure.prop)
            return src ? formulaIsDuration(readFormula(src), kindOf) : false
          })()
        const durationDerived =
          formatOf(def) === 'duration' ||
          (mode === 'formula' && formulaIsDuration(formula, kindOf)) ||
          inheritedDuration
        if (!durationDerived) {
          const unit = this.buildDefUnit(def)
          if (unit) present.push(unit)
        }
      }
      present.push(this.buildProgressStyle(def))
      const presentGroup = this.configGroup(t('ui.props.defGroup.present'), present)
      if (presentGroup) out.push(presentGroup)
    }
    return out
  }

  /**
   * 计算态的一行：按钮文案是当前表达式的人话（与自动化步骤参数同一份拼法），
   * 点开同一条计算流改写。没有可作源的单值属性时不开流——先说清缺什么，
   * 不留一颗点了只弹空菜单的按钮（灰按钮收不到 hover 的同类问题）。
   */
  private buildFormulaRows(def: Block, formula: ValueExpr | null): HTMLElement[] {
    const hasSource = this.deps.defs().some(
      (d) => d.id !== def.id && cardinalityOf(d) !== 'many',
    )
    const value = document.createElement('span')
    value.className = 'prop-def-rollup-cond'
    if (!hasSource) {
      const note = document.createElement('span')
      note.className = 'prop-name'
      note.textContent = t('ui.props.formula.noSource')
      value.appendChild(note)
      return [labeledRow('prop-def-rollup', t('ui.props.formula.edit'), value)]
    }
    const kind = propKindOf(def)
    const labelOfProp = (id: string): string => {
      const src = this.deps.blockById(id)
      return src ? propLabel(src) || id : t('ui.props.unknown', { id: this.deps.shortId(id) })
    }
    const pick = dirPickButton({
      className: 'prop-input prop-rollup-cond',
      label: formula
        ? exprLabelOf(formula, kind, def.id, {
            labelOfProp,
            nowLabel: () =>
              kind === 'date' && formatOf(def) !== 'datetime'
                ? t('ui.automation.valueToday')
                : t('ui.automation.valueNow'),
          })
        : t('ui.props.formula.unset'),
      ariaLabel: t('ui.props.formula.edit'),
      chevron: true,
      onOpen: (trigger) =>
        this.deps.editFormula(def, this.formulaNow(formula), trigger, (expr) => this.writeFormula(def, expr)),
    })
    pick.dataset.formulaCalc = '1'
    pick.querySelector('.ui-dirpick-label')?.classList.add('ui-ellipsis')
    value.appendChild(pick)
    return [labeledRow('prop-def-rollup', t('ui.props.formula.edit'), value)]
  }

  /** 写一条公式（与 `writeRollup` 同一拍：命令面写入后立刻重画，来源段控件不是文字输入） */
  private writeFormula(def: Block, expr: ValueExpr): void {
    this.deps.setFormula(def.id, expr)
    this.deps.repaintNow()
  }

  /** 事件里从活模型重取公式（与 `rollupNow` 同一条理由：渲染快照可能落后一拍） */
  private formulaNow(fallback: ValueExpr | null): ValueExpr | null {
    const live = this.deps.def()
    return (live ? readFormula(live) : null) ?? fallback
  }

  /** 统计态：范围 ＋ 度量（计数／求和／平均／最小／最大）＋ 数值属性 ＋ 条件 */
  private buildRollupStatRows(def: Block, spec: RollupSpec): HTMLElement[] {
    const part = partOf(spec)
    const numbers = this.numberDefs(def.id)
    const rows = [...this.rollupDomainRows(def, spec)]
    const measureSel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'count', label: t('ui.props.rollup.measure.count') },
        { value: 'sum', label: t('ui.props.rollup.measure.sum'), disabled: numbers.length === 0 },
        { value: 'avg', label: t('ui.props.rollup.measure.avg'), disabled: numbers.length === 0 },
        { value: 'min', label: t('ui.props.rollup.measure.min'), disabled: numbers.length === 0 },
        { value: 'max', label: t('ui.props.rollup.measure.max'), disabled: numbers.length === 0 },
      ],
      value: part.kind,
    })
    measureSel.dataset.defRollupMeasure = '1'
    measureSel.addEventListener('change', () => {
      // 事件里重取活规格：抽屉重画可能因焦点滞留而延后，闭包里的 part 可能旧了
      const live = this.rollupNow(spec)
      const current = partOf(live)
      const kind = measureSel.value
      const where = current.where ? { where: current.where } : {}
      if (kind === 'count') {
        this.writeRollup(def, { domain: live.domain, measure: { kind: 'count', ...where } })
        return
      }
      if (numbers.length === 0) return
      const prop = current.kind === 'count' ? numbers[0]!.id : current.prop
      this.writeRollup(def, {
        domain: live.domain,
        measure: { kind: kind as 'sum' | 'avg' | 'min' | 'max', prop, ...where },
      })
    })
    const measureRow = labeledRow('prop-def-rollup', t('ui.props.rollup.measure'), measureSel)
    // 求和等灰掉的原因必须说得出：没有可作源的数字属性时挂 ⓘ，不让灰项读成「坏了」
    rows.push(numbers.length === 0 ? this.withLabelHint(measureRow, t('ui.props.rollup.needNumberProp')) : measureRow)
    if (part.kind !== 'count') {
      const propOptions = numbers.map((d) => ({ value: d.id, label: propLabel(d) || d.id }))
      // 源属性被删／改了 kind：仍把那一个写出来（标悬空），不让下拉静默换成另一个属性
      if (!propOptions.some((o) => o.value === part.prop)) {
        const source = this.deps.blockById(part.prop)
        propOptions.unshift({
          value: part.prop,
          label: source ? propLabel(source) || part.prop : t('ui.props.unknown', { id: this.deps.shortId(part.prop) }),
        })
      }
      const propSel = pickOne({
        className: 'prop-input',
        options: propOptions,
        value: part.prop,
      })
      propSel.dataset.defRollupProp = '1'
      propSel.addEventListener('change', () => {
        const live = this.rollupNow(spec)
        const current = partOf(live)
        if (current.kind === 'count') return
        this.writeRollup(def, {
          domain: live.domain,
          measure: { kind: current.kind, prop: propSel.value, ...(current.where ? { where: current.where } : {}) },
        })
      })
      rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.prop'), propSel))
    }
    rows.push(
      this.conditionRow(def, t('ui.props.rollup.condition'), part.where, 'where', (where) => {
        const live = this.rollupNow(spec)
        const current = partOf(live)
        const measure: RollupPart =
          current.kind === 'count'
            ? { kind: 'count', ...(where ? { where } : {}) }
            : { kind: current.kind, prop: current.prop, ...(where ? { where } : {}) }
        this.writeRollup(def, { domain: live.domain, measure })
      }),
    )
    return rows
  }

  /** 比率态：范围 ＋ 分母条件（哪些块算数）＋ 分子条件（其中哪些算完成） */
  private buildRollupRatioRows(def: Block, spec: RollupSpec): HTMLElement[] {
    const measure =
      spec.measure.kind === 'ratio'
        ? spec.measure
        : { numerator: { kind: 'count' } as RollupPart, denominator: { kind: 'count' } as RollupPart }
    const part = (where: QueryNode | undefined): RollupPart => ({ kind: 'count', ...(where ? { where } : {}) })
    /**
     * 一侧条件变了：**从活规格重取**两侧再写回——抽屉重画可能因焦点滞留而延后，
     * 闭包里的 `measure` 可能是上一次渲染的快照（拿旧值叠新值会静默回滚另一侧）。
     */
    const writeCondition = (
      pick: (m: { numerator: RollupPart; denominator: RollupPart }) => {
        numerator: QueryNode | undefined
        denominator: QueryNode | undefined
      },
    ): void => {
      const live = this.rollupNow(spec)
      const current =
        live.measure.kind === 'ratio'
          ? live.measure
          : { numerator: { kind: 'count' } as RollupPart, denominator: { kind: 'count' } as RollupPart }
      const next = pick(current)
      this.writeRollup(def, {
        domain: live.domain,
        measure: { kind: 'ratio', numerator: part(next.numerator), denominator: part(next.denominator) },
      })
    }
    const rows = [...this.rollupDomainRows(def, spec)]
    rows.push(
      this.conditionRow(def, t('ui.props.rollup.denominator'), measure.denominator.where, 'denominator', (where) =>
        writeCondition((m) => ({ numerator: m.numerator.where, denominator: where })),
      ),
    )
    rows.push(
      this.conditionRow(def, t('ui.props.rollup.numerator'), measure.numerator.where, 'numerator', (where) =>
        writeCondition((m) => ({ numerator: where, denominator: m.denominator.where })),
      ),
    )
    return rows
  }

  /**
   * **条件行**：一颗按钮显示摘要（`全部`／`n 个条件`），点开与查询块同一台条件树。
   *
   * 条件就是 `QueryNode`：树里能表达的（标签／属性／正文／引用／日期…）都能存，
   * 不做「只许选 checkbox」的收窄；有值时给一个 `×` 回到「全部」。
   */
  private conditionRow(
    def: Block,
    label: string,
    where: QueryNode | undefined,
    key: 'where' | 'denominator' | 'numerator',
    onChange: (where: QueryNode | undefined) => void,
  ): HTMLElement {
    const value = document.createElement('span')
    value.className = 'prop-def-rollup-cond'
    const pick = dirPickButton({
      className: 'prop-input prop-rollup-cond',
      label: where ? treeSummary({ where }) : t('ui.props.rollup.all'),
      ariaLabel: label,
      chevron: true,
      onOpen: (trigger) => this.deps.editCondition(def, where, trigger, onChange),
    })
    pick.dataset.rollupCond = key
    // 摘要走共用的单行省略原语（不在组件里重写几何）
    pick.querySelector('.ui-dirpick-label')?.classList.add('ui-ellipsis')
    value.appendChild(pick)
    if (where) value.appendChild(chipDel(t('ui.props.rollup.clearCond'), () => onChange(undefined)))
    return labeledRow('prop-def-rollup', label, value)
  }

  /**
   * 范围（统计与比率共用）：结构域 ＋ **沿传递型引用展开**（正交的一档）。
   *
   * 透传块（正文只有一枚引用）不是内容行，是门：勾上后它不进候选，目标的子块占它的
   * 位置（多跳沿链、环与重复目标安全跳过；悬空引用按普通子块算）。
   */
  private rollupDomainRows(def: Block, spec: RollupSpec): HTMLElement[] {
    const domain = spec.domain
    /**
     * 只改域的**这一格**，另一格从活规格取：抽屉重画被焦点闸门延后时，
     * 渲染快照里的 `kind`／`throughRefs` 可能已经旧了；拿它补齐会把刚改的那一格
     * 静默写回（勾了引用再改范围 ⇒ 引用被清掉；先改范围再勾 ⇒ 范围被写回）。
     */
    const writeDomain = (patch: { kind?: 'children' | 'descendants'; throughRefs?: boolean }): void => {
      const live = this.rollupNow(spec)
      const current = live.domain
      const kind = patch.kind ?? current.kind
      const throughRefs = patch.throughRefs ?? current.throughRefs === true
      const base =
        kind === 'descendants'
          ? {
              kind: 'descendants' as const,
              ...(current.kind === 'descendants' && current.depth !== undefined ? { depth: current.depth } : {}),
            }
          : { kind: 'children' as const }
      this.writeRollup(def, {
        domain: throughRefs ? { ...base, throughRefs: true } : base,
        measure: live.measure,
      })
    }
    const rows: HTMLElement[] = []
    const sel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'children', label: t('ui.props.rollup.domain.children') },
        { value: 'descendants', label: t('ui.props.rollup.domain.descendants') },
      ],
      value: domain.kind,
    })
    sel.dataset.defRollupDomain = '1'
    sel.addEventListener('change', () => {
      writeDomain({ kind: sel.value === 'descendants' ? 'descendants' : 'children' })
    })
    rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.domain'), sel))

    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'prop-check'
    box.dataset.defRollupThroughRefs = '1'
    box.checked = domain.throughRefs === true
    box.addEventListener('change', () => writeDomain({ throughRefs: box.checked }))
    const throughRow = labeledRow('prop-def-rollup', t('ui.props.rollup.throughRefs'), box)
    rows.push(this.withLabelHint(throughRow, t('ui.props.rollup.throughRefsHint')))
    return rows
  }

  private writeRollup(def: Block, spec: RollupSpec): void {
    this.deps.setRollup(def.id, spec)
    // 立即重画：来源段的控件不是文字输入，闸门在这里只会让「勾了没反应」
    this.deps.repaintNow()
  }

  /**
   * 事件里从**活模型**重取规格。
   *
   * 抽屉的重画闸门在焦点还停在控件里时只记「欠一次画」，闭包里的 `spec` 是上一次
   * 渲染的快照；直接拿它叠新值，会把刚写进模型的另一格静默回滚（改了度量再勾引用、
   * 改了范围再改条件，都会丢前一步）。
   */
  private rollupNow(fallback: RollupSpec): RollupSpec {
    const live = this.deps.def()
    return (live ? readRollup(live) : undefined) ?? fallback
  }

  /** 可用作数值源的 number 定义。**排除本身有 `_rollup` 的**：汇总的汇总 v1 不做 */
  private numberDefs(selfId: string): Block[] {
    return this.deps.defs().filter((d) => d.id !== selfId && propKindOf(d) === 'number' && readRollup(d) === undefined)
  }

  /**
   * **`ref` 定义的候选域**（`_refDomain`）：候选从哪儿来。
   *
   * 四档同一根轴：**不限**（键缺席）／标签成员（含下级标签闭包）／手选块清单／查询块结果。
   * 它在定义页，不在值行上：域是**这条属性**的性质（谁可以被引用），不是某一格值的性质；
   * 值行只画「现在指向谁」——一个字节都不动。
   *
   * 两个判据：
   *   · **控件不许比存储先说**：切到某一档时先还原 `<select>` 的显示值，等「选中目标」
   *     那一步真的写进库、宿主重画，档位才变。取消选择 ⇒ 一切照旧（不丢原有配置）。
   *   · **悬空不静默**：手选的块/查询被删了仍画出来并标「已删除」，摘掉它就是回到不限。
   */
  private buildRefDomain(def: Block): HTMLElement | null {
    if (propKindOf(def) !== 'ref') return null
    const domain = refDomainOf(def)
    const mode: RefDomainMode = domain?.kind ?? 'any'

    const value = document.createElement('div')
    value.className = 'prop-value prop-ref-domain'
    value.dataset.refDomain = '1'

    const sel = pickOne({
      className: 'prop-input prop-ref-mode',
      options: [
        { value: 'any', label: t('ui.props.refDomain.any') },
        { value: 'tags', label: t('ui.props.refDomain.mode.tags') },
        { value: 'blocks', label: t('ui.props.refDomain.mode.blocks') },
        { value: 'query', label: t('ui.props.refDomain.mode.query') },
      ],
      value: mode,
    })
    sel.dataset.refDomainMode = '1'
    sel.dataset.tip = t(
      mode === 'tags'
        ? 'ui.props.refDomain.hint.tags'
        : mode === 'blocks'
          ? 'ui.props.refDomain.hint.blocks'
          : mode === 'query'
            ? 'ui.props.refDomain.hint.query'
            : 'ui.props.refDomain.any',
    )
    sel.addEventListener('change', () => {
      const next = sel.value as RefDomainMode
      // 存储没变之前控件不许先说（取消选择时这里就是全部的回滚）
      sel.value = mode
      const rect = sel.getBoundingClientRect()
      if (next === 'any') {
        this.deps.setRefDomain(def.id, null)
        return
      }
      if (next === 'tags') {
        const ids = domain?.kind === 'tags' ? [...domain.ids] : []
        this.deps.pickRefTag(
          [],
          (tagId) => {
            if (!ids.includes(tagId)) this.deps.setRefDomain(def.id, { kind: 'tags', ids: [...ids, tagId] })
          },
          rect,
        )
        return
      }
      if (next === 'blocks') {
        const ids = domain?.kind === 'blocks' ? [...domain.ids] : []
        this.deps.pickRefAnchor(
          ids,
          (id) => {
            if (!ids.includes(id)) this.deps.setRefDomain(def.id, { kind: 'blocks', ids: [...ids, id] })
          },
          rect,
        )
        return
      }
      this.deps.pickRefQuery((id) => this.deps.setRefDomain(def.id, { kind: 'query', id }), rect)
    })
    value.appendChild(sel)

    /**
     * **「这一块叫什么」只有一个答案**：`blockLabel`（`relations/ref.ts` 的呈现兜底）。
     * 不要在这里写 `displayNameOf(...) || shortId` —— 日记块与空块没有别名，
     * `displayNameOf` 给空串，一兜就露出裸 id（用户认不出这是哪一块）。
     */
    const labelOf = (id: string): string => {
      const b = this.deps.blockById(id)
      return b
        ? blockLabel(b, (x) => this.deps.blockById(x))
        : t('ui.props.refMissing', { id: this.deps.shortId(id) })
    }
    /** 一枚约束 chip：点名字打开它；× 摘掉它（最后一个摘掉＝回到不限） */
    const domainChip = (id: string, onRemove: () => void): HTMLElement => {
      const live = this.deps.blockById(id)
      const chip = document.createElement('span')
      chip.className = 'props-tag'
      chip.dataset.refDomainTarget = id
      const name = document.createElement('span')
      name.className = 'props-tag-name ui-ellipsis'
      name.textContent = labelOf(id)
      if (live) {
        name.dataset.refTo = id
        name.dataset.tip = t('ui.props.openRef')
        name.addEventListener('click', (e) => this.deps.openRef(id, clickModsOf(e)))
      }
      chip.append(name, chipDel(t('ui.props.refDomain.remove'), onRemove))
      return chip
    }
    /** 「＋」：往清单里补一个（标签与指定块是追加；查询是换一个） */
    const addButton = (tip: string, onclick: (rect: DOMRect) => void): HTMLElement => {
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'prop-ref-add'
      add.dataset.refDomainAdd = '1'
      add.dataset.tip = tip
      add.textContent = '+'
      add.addEventListener('click', () => onclick(add.getBoundingClientRect()))
      return add
    }

    if (domain?.kind === 'tags') {
      for (const id of domain.ids) {
        const tag = this.deps.blockById(id)
        /**
         * 悬空标签（删了/换库了）仍画出来并标短 id：约束的失效是状态，
         * 静默少一枚 chip 会让用户以为约束本来就是这些。
         */
        const chip = document.createElement('span')
        chip.className = 'props-tag'
        chip.dataset.refTag = id
        const name = document.createElement('span')
        name.className = 'props-tag-name ui-ellipsis'
        name.textContent = tag ? `#${blockLabel(tag, (x) => this.deps.blockById(x))}` : `#${this.deps.shortId(id)}`
        if (tag) {
          name.dataset.refTo = id
          name.dataset.tip = t('ui.props.openTag')
          name.addEventListener('click', (e) => this.deps.openRef(id, clickModsOf(e)))
        }
        chip.append(
          name,
          chipDel(t('ui.props.refDomain.remove'), () =>
            this.deps.setRefDomain(def.id, { kind: 'tags', ids: domain.ids.filter((x) => x !== id) }),
          ),
        )
        value.appendChild(chip)
      }
      value.appendChild(
        addButton(t('ui.props.refDomain.hint.tags'), (rect) =>
          this.deps.pickRefTag(
            domain.ids,
            (tagId) => this.deps.setRefDomain(def.id, { kind: 'tags', ids: [...domain.ids, tagId] }),
            rect,
          ),
        ),
      )
    } else if (domain?.kind === 'blocks') {
      for (const id of domain.ids) {
        const rest = domain.ids.filter((x) => x !== id)
        value.appendChild(
          domainChip(id, () =>
            this.deps.setRefDomain(def.id, rest.length > 0 ? { kind: 'blocks', ids: rest } : null),
          ),
        )
      }
      value.appendChild(
        addButton(t('ui.props.refDomain.pickBlock'), (rect) =>
          this.deps.pickRefAnchor(
            domain.ids,
            (id) => {
              if (!domain.ids.includes(id)) {
                this.deps.setRefDomain(def.id, { kind: 'blocks', ids: [...domain.ids, id] })
              }
            },
            rect,
          ),
        ),
      )
    } else if (domain?.kind === 'query') {
      value.appendChild(domainChip(domain.id, () => this.deps.setRefDomain(def.id, null)))
      value.appendChild(
        addButton(t('ui.props.refDomain.pickQuery'), (rect) =>
          this.deps.pickRefQuery((id) => this.deps.setRefDomain(def.id, { kind: 'query', id }), rect),
        ),
      )
    }
    // 「不限」= 无约束、值只有一条短下拉 ⇒ 一行（标签左、值右），与其它设置行同形；
    // 有约束 chips 时值会很长，才用整宽堆叠（标签一行、chips 一行）。
    const domainLabel = t('ui.props.refDomain.label')
    return domain === undefined
      ? labeledRow('prop-ref-domain-row', domainLabel, value)
      : stackedRow('prop-ref-domain-row', domainLabel, value)
  }
}
