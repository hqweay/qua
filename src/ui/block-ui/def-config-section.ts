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
import type { Block, ClickMods, QueryNode, RollupSpec, RollupStat } from '../../core/index.ts'
import { pickOne } from '../chrome/pick-one.ts'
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
  propKindOf,
  propLabel,
  readRollup,
  refDomainOf,
  type RefDomain,
  type RefDomainMode,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { sectionInfo } from '../../view/info.ts'
import { renderIcon } from '../../view/icons.ts'
import { chipDel } from './config-sections.ts'
import { iconAction, labeledRow, stackedRow, sectionHead } from './props-chrome.ts'
import { ChoicesEditor, type ChoiceActions } from './choices-editor.ts'

/** 来源段的三态：手填（无 `_rollup`）／统计（一个数）／比率（0..1） */
type RollupSourceMode = 'manual' | 'stat' | 'ratio'

/** 「某个 checkbox 属性为真」——来源段写条件的唯一形状 */
function checkWhere(propId: string): QueryNode {
  return { prop: { id: propId, eq: true } }
}

/**
 * 从条件里认出「某个 checkbox 属性为真」；别的形状返回 `undefined`。
 *
 * 来源段只管这一种条件（分母／分子各挑一个 checkbox 属性），手写 JSON 里的复合
 * 条件在这里**画不出来**也不该被静默改写——选择器显示「不设条件」，用户一改就替换。
 */
function checkPropIdOf(node: QueryNode | undefined): string | undefined {
  if (!node || typeof node !== 'object') return undefined
  const propNode = (node as { prop?: unknown }).prop
  if (!propNode || typeof propNode !== 'object') return undefined
  const { id, eq } = propNode as { id?: unknown; eq?: unknown }
  return typeof id === 'string' && eq === true ? id : undefined
}

function sourceModeOf(spec: RollupSpec | undefined): RollupSourceMode {
  if (!spec) return 'manual'
  return spec.measure.kind === 'ratio' ? 'ratio' : 'stat'
}

/** 统计态当前的度量；比率态没有单一度量，退回计数 */
function statOf(spec: RollupSpec): RollupStat {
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
  /** 基数与选项的写入口（命令面；撤销/落盘都在宿主那条路上） */
  choices: ChoiceActions
  /** 改这条定义的类型（`_kind`）：目录建出的 text 空壳到这里补成真正的类型 */
  setKind: (defId: string, kind: PropKind) => void
  /** 定义格式的写入口（同值形状内的约束与画法；`plain` ＝ 摘键） */
  setFormat: (defId: string, format: string) => void
  /** 定义**汇总来源**的写入口（`_rollup`；`null` ＝ 手填、摘键） */
  setRollup: (defId: string, rollup: unknown | null) => void
  /** 库里的属性定义（来源段挑「数值属性」「checkbox 条件」的候选；按定义序） */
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
  /** select 定义的选项编辑器（全量视角；实例跨重绘保留，输入焦点与行内状态不丢） */
  private readonly choicesFull: ChoicesEditor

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

  /** 主体不是属性定义块 ⇒ 不画（返回 null，宿主不挂） */
  render(): HTMLElement | null {
    const def = this.deps.def()
    if (!def || !isPropDef(def)) return null

    const config = document.createElement('section')
    config.className = 'props-section prop-def-config'
    const head = sectionHead('lucide:sliders-horizontal', t('ui.props.defValuesTitle'))
    // 同标签属性段：说明退成段头 ⓘ（解释没有操作权，不占正文宽度）
    head.appendChild(sectionInfo(t('ui.props.defValuesHint')))
    config.appendChild(head)

    config.appendChild(this.buildDefKind(def))
    // 汇总来源紧跟类型：它回答「这一格的值从哪来」，与「装什么形状」是相邻的一问
    for (const row of this.buildRollupSource(def)) config.appendChild(row)
    config.appendChild(this.buildDefOwnership(def))
    const card = this.buildDefCardinality(def)
    if (card) config.appendChild(card)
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
    if (ownerBlock && owner !== undefined) {
      const ownerName = document.createElement('span')
      ownerName.className = 'props-def-scope-owner'
      ownerName.textContent = `#${this.deps.tagName(owner)}`
      value.appendChild(ownerName)
    }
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
      this.deps.repaint()
    })
    value.append(box, sectionInfo(t('ui.props.cardinality.hint')))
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
    row.className = 'prop-row prop-def-kind ui-row'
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
    sel.addEventListener('change', () => this.deps.setKind(def.id, sel.value as PropKind))
    row.append(label, sel)
    return row
  }
  /** 定义格式的一段（没有格式轴的 kind 返回 null：不给一个点了没用的下拉） */
  private buildDefFormat(def: Block): HTMLElement | null {
    const kind = propKindOf(def)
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
    sel.addEventListener('change', () => this.deps.setFormat(def.id, sel.value))
    row.append(label, sel)
    return row
  }

  /**
   * **来源**（`_rollup`）：这一格的值是手填，还是从一批子块折叠出来。
   *
   * 三层分开问：**域**（对哪批块）→ **度量**（数什么）→ 汇总值的**画法**
   * （比率＝进度条，统计＝数）。只有 `number` 定义有这一段：
   * 别的 kind 的值形状不是数，写了来源也没有读路径。
   *
   * 「手填」不是第四种来源，而是**没有来源**：摘掉 `_rollup`（`_format` 不动——
   * 手填的 number 仍可用进度格式）。统计与比率都写 `_rollup`；比率额外把格式
   * 写成 `progress`，这由写命令决定（来源决定画法，不由界面各自记一份）。
   *
   * 纯统计场景**不出现「完成条件」**：分母／分子两行只在比率态出现。
   */
  private buildRollupSource(def: Block): HTMLElement[] {
    if (propKindOf(def) !== 'number') return []
    const spec = readRollup(def)
    const mode = sourceModeOf(spec)
    const rows: HTMLElement[] = []

    const modeSel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'manual', label: t('ui.props.rollup.manual') },
        { value: 'stat', label: t('ui.props.rollup.stat') },
        { value: 'ratio', label: t('ui.props.rollup.ratio') },
      ],
      value: mode,
    })
    modeSel.dataset.defRollupSource = '1'
    modeSel.addEventListener('change', () => {
      const next = modeSel.value as RollupSourceMode
      if (next === mode) return
      const domain = spec?.domain ?? { kind: 'children' }
      if (next === 'manual') {
        this.deps.setRollup(def.id, null)
        this.deps.repaint()
        return
      }
      if (next === 'stat') {
        const stat: RollupSpec = { domain, measure: { kind: 'count' } }
        this.writeRollup(def, stat)
        return
      }
      // 比率默认：分母＝域内全部块，分子＝第一个 checkbox 属性（没有就等同于「全部」）
      const check = this.checkboxDefs(def.id)[0]
      const ratio: RollupSpec = {
        domain,
        measure: {
          kind: 'ratio',
          numerator: { kind: 'count', ...(check ? { where: checkWhere(check.id) } : {}) },
          denominator: { kind: 'count' },
        },
      }
      this.writeRollup(def, ratio)
    })
    const modeValue = document.createElement('span')
    modeValue.className = 'prop-def-rollup-source'
    modeValue.append(modeSel, sectionInfo(t('ui.props.rollup.hint')))
    rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.label'), modeValue))

    if (spec && mode === 'stat') rows.push(...this.buildRollupStatRows(def, spec))
    if (spec && mode === 'ratio') rows.push(...this.buildRollupRatioRows(def, spec))
    return rows
  }

  /** 统计态的配置行：域 ＋ 度量（计数／求和／平均／最小／最大）＋ 数值属性 */
  private buildRollupStatRows(def: Block, spec: RollupSpec): HTMLElement[] {
    const stat = statOf(spec)
    const numbers = this.numberDefs(def.id)
    const rows = [this.rollupDomainRow(def, spec)]
    const measureSel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'count', label: t('ui.props.rollup.measure.count') },
        { value: 'sum', label: t('ui.props.rollup.measure.sum'), disabled: numbers.length === 0 },
        { value: 'avg', label: t('ui.props.rollup.measure.avg'), disabled: numbers.length === 0 },
        { value: 'min', label: t('ui.props.rollup.measure.min'), disabled: numbers.length === 0 },
        { value: 'max', label: t('ui.props.rollup.measure.max'), disabled: numbers.length === 0 },
      ],
      value: stat.kind,
    })
    measureSel.dataset.defRollupMeasure = '1'
    measureSel.addEventListener('change', () => {
      const kind = measureSel.value
      if (kind === 'count') {
        this.writeRollup(def, { domain: spec.domain, measure: { kind: 'count' } })
        return
      }
      if (numbers.length === 0) return
      const prop = stat.kind === 'count' ? numbers[0]!.id : stat.prop
      this.writeRollup(def, { domain: spec.domain, measure: { kind: kind as 'sum' | 'avg' | 'min' | 'max', prop } })
    })
    rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.measure'), measureSel))
    if (stat.kind === 'count') return rows
    const propOptions = numbers.map((d) => ({ value: d.id, label: propLabel(d) || d.id }))
    // 源属性被删／改了 kind：仍把那一个写出来（标悬空），不让下拉静默换成另一个属性
    if (!propOptions.some((o) => o.value === stat.prop)) {
      const source = this.deps.blockById(stat.prop)
      propOptions.unshift({
        value: stat.prop,
        label: source ? propLabel(source) || stat.prop : t('ui.props.unknown', { id: this.deps.shortId(stat.prop) }),
      })
    }
    const propSel = pickOne({
      className: 'prop-input',
      options: propOptions,
      value: stat.prop,
    })
    propSel.dataset.defRollupProp = '1'
    propSel.addEventListener('change', () => {
      this.writeRollup(def, { domain: spec.domain, measure: { kind: stat.kind, prop: propSel.value } })
    })
    rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.prop'), propSel))
    return rows
  }

  /** 比率态的配置行：域 ＋ 分母条件（全部块／某个 checkbox）＋ 分子条件（某个 checkbox） */
  private buildRollupRatioRows(def: Block, spec: RollupSpec): HTMLElement[] {
    const measure = spec.measure.kind === 'ratio' ? spec.measure : undefined
    const checks = this.checkboxDefs(def.id)
    const numId = checkPropIdOf(measure?.numerator.where)
    const denId = checkPropIdOf(measure?.denominator.where)
    const rows = [this.rollupDomainRow(def, spec)]
    const checkOptions = checks.map((d) => ({ value: d.id, label: propLabel(d) || d.id }))

    const denSel = pickOne({
      className: 'prop-input',
      options: [{ value: '', label: t('ui.props.rollup.all') }, ...checkOptions],
      value: denId ?? '',
    })
    denSel.dataset.defRollupDenominator = '1'
    denSel.addEventListener('change', () => {
      const next = denSel.value
      this.writeRollup(def, {
        domain: spec.domain,
        measure: {
          kind: 'ratio',
          denominator: { kind: 'count', ...(next ? { where: checkWhere(next) } : {}) },
          numerator: { kind: 'count', ...(numId ? { where: checkWhere(numId) } : {}) },
        },
      })
    })
    rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.denominator'), denSel))

    const numSel = pickOne({
      className: 'prop-input',
      options: [{ value: '', label: t('ui.props.rollup.none') }, ...checkOptions],
      value: numId ?? '',
    })
    numSel.dataset.defRollupNumerator = '1'
    numSel.addEventListener('change', () => {
      const next = numSel.value
      this.writeRollup(def, {
        domain: spec.domain,
        measure: {
          kind: 'ratio',
          denominator: { kind: 'count', ...(denId ? { where: checkWhere(denId) } : {}) },
          numerator: { kind: 'count', ...(next ? { where: checkWhere(next) } : {}) },
        },
      })
    })
    rows.push(labeledRow('prop-def-rollup', t('ui.props.rollup.numerator'), numSel))
    return rows
  }

  /** 域选择行（统计与比率共用）：直接子块／全部后代 */
  private rollupDomainRow(def: Block, spec: RollupSpec): HTMLElement {
    const sel = pickOne({
      className: 'prop-input',
      options: [
        { value: 'children', label: t('ui.props.rollup.domain.children') },
        { value: 'descendants', label: t('ui.props.rollup.domain.descendants') },
      ],
      value: spec.domain.kind,
    })
    sel.dataset.defRollupDomain = '1'
    sel.addEventListener('change', () => {
      const domain: RollupSpec['domain'] = sel.value === 'descendants' ? { kind: 'descendants' } : { kind: 'children' }
      if (domain.kind === spec.domain.kind) return
      this.writeRollup(def, { domain, measure: spec.measure })
    })
    return labeledRow('prop-def-rollup', t('ui.props.rollup.domain'), sel)
  }

  private writeRollup(def: Block, spec: RollupSpec): void {
    this.deps.setRollup(def.id, spec)
    this.deps.repaint()
  }

  /** 可用作条件的 checkbox 定义（来源段的两条条件都从这里挑） */
  private checkboxDefs(selfId: string): Block[] {
    return this.deps.defs().filter((d) => d.id !== selfId && propKindOf(d) === 'checkbox')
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
      name.className = 'props-tag-name'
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
        name.className = 'props-tag-name'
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
    return stackedRow('prop-ref-domain-row', t('ui.props.refDomain.label'), value)
  }
}
