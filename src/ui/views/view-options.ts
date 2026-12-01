/**
 * **视图选项面板（四轴一个面）**：筛选 / 排序 / 分组 / 显示。
 *
 * 一台面板、两处挂载（视图抬头的「选项」按钮与块菜单的「视图选项…」）——
 * 各画一份的下场是「同一个轴在两个落点里说法不同」。可用性只有一张答案表
 * （`axesFor`）：面板显示哪几个 section、命令层放行哪些写、读路径保留哪些配置，
 * 三处读同一份矩阵。
 *
 * 各 section 的落盘分工（与命令族一一对应）：
 *   · 筛选 → `core.view/set-filter`（query 源＝切片；children 记录视图＝显示掩码）
 *   · 排序 → `core.view/set-sort`（多键，数组序即优先级）；默认大纲（query 源）
 *     没有显示序可写，这一节编辑的是**成员顺序**（`core.query/set-spec` 的 `sort`）——
 *     大纲的行序就是模型序，两种「序」在这张看法上是同一个东西
 *   · 分组 → `core.view/set-group`（按值／结构两个来源互斥）
 *   · 显示 → 三态「跟随默认 / 编辑默认 / 自定义」；自定义写 `core.view/set-display`
 *     （默认看法写 `_defaultDisplayProps`）；「编辑默认」调声明层选择器
 *     （`_childProps` 的写口不变），只在声明真正生效的组合给（children 源的大纲/卡片）
 */
import { t } from '../../core/infra/msg.ts'
import { sectionInfo } from '../../view/info.ts'
import { renderIcon } from '../../view/icons.ts'
import type { ViewConfig, ViewOwnerRef, ViewRecord } from '../../core/index.ts'
import type { QueryNode } from '../../core/query/query.ts'
import type { Source, ViewAxis } from '../../core/views/view.ts'
import {
  CHILDREN_COLUMN,
  CREATED_COLUMN,
  MODIFIED_COLUMN,
  PATH_COLUMN,
  TAGS_COLUMN,
  axesFor,
  groupChoicesOf,
  groupsByStructure,
  PAGE_COLUMN,
} from '../../core/views/view.ts'
import {
  EMPTY_QUICK_FILTER,
  chipsOfFilter,
  filterAddAtom,
  filterDropAtom,
  filterNodeActive,
  quickFilterNodeLeafCount,
  type QuickFilterAtom,
  type QuickFilterCandidates,
} from '../../core/views/quick-filter.ts'
import { renderQuickFilter } from '../chrome/quick-filter.ts'
import { paintSortRows } from './sort-rows.ts'

/** 结构分组在分组下拉里的 UI-only 哨兵（落盘的是 `groupByStructure:true`，不是这个值） */
export const STRUCTURE_GROUP = '\u0000structure'

/** 显示清单的一行候选：键 ＋ 显示名 */
interface PropRow {
  key: string
  label: string
}

export interface ViewOptionsDeps {
  owner: ViewOwnerRef
  /** 配哪一张：命名视图 id；`''` ＝ 默认看法（活读：切视图不换面板） */
  viewId: () => string
  /**
   * 活配置现读（每次手势后重画要用新值，不留快照）：
   * `filter` ＝ 这一张此刻生效的条件（命名视图的切片/掩码；默认看法的 `_defaultFilter`）；
   * `display` ＝ 这一张此刻的显示白名单（命名视图的 `displayProps`；默认看法的 `_defaultDisplayProps`）。
   */
  read: () => {
    view: ViewConfig | null
    source: Source
    filter: QueryNode | null
    display?: string[]
    /** 默认大纲的行首路径此刻关没关（只 query 源有意义；与 `paths` 轴配套） */
    pathsHidden?: boolean
    /** 默认大纲的分段键是不是「所在页」（与 `group` 轴配套；其它键对大纲不生效） */
    pathsGrouped?: boolean
  }
  /** 属性定义（排序键与显示清单的候选主体；`kind` 让画廊封面能只列 asset 栏） */
  fields: () => readonly { id: string; label: string; kind?: string }[]
  /** 记录（分组候选的覆盖率分母） */
  records: () => readonly ViewRecord[]
  /** 未筛结果（快速筛选的候选：用它当候选源，「摘一颗一切回来」才有参照） */
  filterCandidates: () => readonly ViewRecord[]
  /** 已解析的候选（含属性/日期）；由装配层按库解析，组件只画 */
  candidates?: () => QuickFilterCandidates
  /** chip 的显示名（页按 id 现解析；标签原子本来就是名字） */
  atomLabel: (atom: QuickFilterAtom) => string
  /** 多值判据（分组候选的尾注；缺省只认 `_tags`） */
  cardinalityOf?: (propId: string) => 'one' | 'many'
  invoke: (name: string, args: Record<string, unknown>) => void
  /** 「编辑默认」：声明层选择器（`_childProps` 写口不变；面板不自己画第二份） */
  openChildProps?: (blockId: string) => void
  /** 打开完整条件树（视图切片的落点是这一张视图的 `filter`，不是基础查询） */
  openFilterTree?: (anchor: HTMLElement) => void
  /**
   * **跟随默认时的生效显示键**（进入自定义编辑态的预选基线）：
   * 表格＝计算列；rich 看法＝这批记录里真有值的键（声明链效果的近似）。
   * 只用于画勾选框的初态，不写盘——首次勾选才落白名单。
   */
  displayDefaults?: () => string[]
  /** 写完把焦点交回正文（撤销的键位挂在编辑器焦点上） */
  afterApply?: () => void
  onClose?: () => void
}

export class ViewOptionsPanel {
  readonly root: HTMLElement
  private readonly deps: ViewOptionsDeps
  /** 自定义编辑态（跟随默认下点「自定义」进入；只影响勾选清单是否展开，不写盘） */
  private displayEditing = false

  constructor(deps: ViewOptionsDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'vopt'
  }

  /** 现画全部 section（每次手势后由持有方重调；配置一律现读，不留快照） */
  render(): void {
    const { view, source, filter, display, pathsHidden, pathsGrouped } = this.deps.read()
    const axes = axesFor(source, view?.kind ?? 'outline')
    this.root.replaceChildren()
    this.renderFilter(axes, source, filter)
    this.renderSort(axes, source, view)
    this.renderGroup(axes, source, view, pathsGrouped === true)
    this.renderCards(view)
    this.renderTime(view)
    this.renderPaths(axes, pathsHidden === true)
    this.renderDisplay(axes, source, view, display)
  }

  /* ---------------------------------------------------------- 通用件 */

  private section(title: string, tip?: string, icon?: string): HTMLElement {
    const box = document.createElement('div')
    box.className = 'vopt-section'
    const head = document.createElement('div')
    head.className = 'vopt-title'
    if (icon) {
      const ico = document.createElement('span')
      ico.className = 'vopt-title-ico'
      renderIcon(ico, icon, 'sliders-horizontal', 'sm')
      head.append(ico)
    }
    head.append(document.createTextNode(title))
    // 这一段的语义解释退到段头 ⓘ：解释没有操作权，不占正文行的宽度
    if (tip) head.append(sectionInfo(tip))
    const body = document.createElement('div')
    body.className = 'vopt-body'
    box.append(head, body)
    this.root.append(box)
    return body
  }

  private refresh(): void {
    this.render()
    this.deps.afterApply?.()
  }

  /* ---------------------------------------------------------- 筛选 */

  private renderFilter(axes: readonly ViewAxis[], source: Source, filter: QueryNode | null): void {
    if (!axes.includes('filter')) return
    const tip = [
      t('ui.view.opt.filterHint'),
      ...(source.kind === 'children' ? [t('ui.view.opt.maskHint')] : []),
    ].join(' ')
    const body = this.section(t('ui.view.opt.filter'), tip, 'lucide:filter')
    const chips = chipsOfFilter(filter)
    const canBuild = this.deps.openFilterTree !== undefined
    const leaves = filter !== null && chips === null ? quickFilterNodeLeafCount(filter) : undefined
    const candidates = this.deps.candidates?.()
    renderQuickFilter(body, {
      records: () => this.deps.filterCandidates(),
      ...(candidates !== undefined ? { candidates: () => candidates } : {}),
      state: () => chipsOfFilter(this.deps.read().filter) ?? EMPTY_QUICK_FILTER,
      active: filterNodeActive(this.deps.read().filter),
      ...(leaves !== undefined
        ? {
            complexSummary:
              leaves === null ? t('ui.filter.complex') : t('ui.filter.conditionCount', { count: leaves }),
          }
        : {}),
      labelOf: (atom) => this.deps.atomLabel(atom),
      onAdd: (atom, to) => {
        const edit = filterAddAtom(this.deps.read().filter, atom, to)
        if (edit.changed) this.writeFilter(edit.node)
      },
      onDrop: (atom) => {
        const edit = filterDropAtom(this.deps.read().filter, atom)
        if (edit.changed) this.writeFilter(edit.node)
      },
      onClear: () => this.writeFilter(null),
      ...(canBuild
        ? {
            onEdit: (anchor: HTMLElement) => {
              this.deps.openFilterTree?.(anchor)
              this.deps.onClose?.()
            },
          }
        : {}),
      search: true,
    })
  }

  /** 写回一份条件树（空树 ⇒ `null`，与「清掉筛选」同一条落点） */
  private writeFilter(next: QueryNode | null): void {
    this.deps.invoke('core.view/set-filter', {
      owner: this.deps.owner,
      viewId: this.deps.viewId(),
      filter: filterNodeActive(next) ? next : null,
    })
    this.refresh()
  }

  /**
   * **行首路径显隐**（默认大纲的密度出口）：只 query 源有这一段——命中行的位置投影
   * 每条独占一格，来源一多就是噪声；children 大纲的行住在真树上，位置由缩进表达。
   * 与派生栏镜头的 seg 同一套面板语言（307 同一台）。
   */
  private renderPaths(axes: readonly ViewAxis[], hidden: boolean): void {
    if (!axes.includes('paths')) return
    const body = this.section(t('ui.view.opt.paths'), undefined, 'lucide:eye')
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    for (const [on, label, icon] of [
      [true, 'ui.view.opt.pathsShow', 'lucide:eye'],
      [false, 'ui.view.opt.pathsHide', 'lucide:eye-off'],
    ] as const) {
      const b = this.iconBtn(icon, t(label), () => {
        if (on === !hidden) return
        this.deps.invoke('core.view/set-paths', { owner: this.deps.owner, showPaths: on ? null : false })
        this.refresh()
      })
      if (on === !hidden) b.dataset.active = '1'
      seg.appendChild(b)
    }
    body.appendChild(seg)
  }

  /* ---------------------------------------------------------- 排序 */

  /** 能排序的键：保留键 ＋ 属性定义（取值与实现都在 query 侧，这里只管名字） */
  private sortKeys(): readonly { id: string; label: string }[] {
    return [
      { id: 'created', label: t('ui.query.sortKey.created') },
      { id: 'modified', label: t('ui.query.sortKey.modified') },
      { id: '_date', label: t('ui.query.sortKey.date') },
      { id: 'refCount', label: t('ui.query.sortKey.refCount') },
      { id: 'random', label: t('ui.query.sortKey.random') },
      ...this.deps.fields().map((f) => ({ id: f.id, label: f.label })),
    ]
  }

  private renderSort(axes: readonly ViewAxis[], source: Source, view: ViewConfig | null): void {
    // 结构映射表的排序键是「第几列」，正确入口在视图…菜单；这里按属性键画出来点了只会被命令层拒。
    if (axes.includes('sort') && view !== null && view.kind !== 'list-table') {
      const body = this.section(t('ui.view.opt.sort'), t('ui.view.opt.sortHint'), 'lucide:arrow-up-down')
      paintSortRows(body, this.sortKeys(), (view.sort ?? []).map((s) => ({ ...s })), (draft) => {
        this.deps.invoke('core.view/set-sort', { owner: this.deps.owner, viewId: this.deps.viewId(), sort: draft })
        this.refresh()
      })
      return
    }
    // 默认大纲（query 源）：没有显示序可写；成员顺序（取哪些、按什么序）仍是查询的一部分
    if (view === null && source.kind === 'query') {
      const spec = source.spec
      const body = this.section(t('ui.view.opt.memberSort'), t('ui.view.opt.memberSortHint'), 'lucide:arrow-up-down')
      paintSortRows(body, this.sortKeys(), (spec.sort ?? []).map((s) => ({ ...s })), (draft) => {
        const next = { ...spec }
        if (draft.length > 0) next.sort = draft.map((s) => ({ ...s }))
        else delete next.sort
        this.deps.invoke('core.query/set-spec', { owner: this.deps.owner, spec: next })
        this.deps.afterApply?.()
      })
    }
  }


  /* ---------------------------------------------------------- 分组 */

  private renderGroup(axes: readonly ViewAxis[], source: Source, view: ViewConfig | null, grouped: boolean): void {
    if (!axes.includes('group')) return
    // 默认大纲没有视图配置可写：分段键走缺省层（`_defaultGroup`，set-group 的空串分支），
    // 只有「所在页」一档有面——分段＝投影重排，与记录看法的全量候选是两回事
    if (view === null) {
      if (source.kind !== 'query') return
      const body = this.section(t('ui.view.opt.group'), undefined, 'lucide:columns-3')
      const select = document.createElement('select')
      select.className = 'ui-input vopt-group'
      for (const [value, label] of [
        ['', 'ui.query.group.none'],
        [PAGE_COLUMN, 'ui.query.group.pageKey'],
      ] as const) {
        const o = document.createElement('option')
        o.value = value
        o.textContent = t(label)
        select.append(o)
      }
      select.value = grouped ? PAGE_COLUMN : ''
      select.onchange = () => {
        this.deps.invoke('core.view/set-group', {
          owner: this.deps.owner,
          viewId: '',
          groupBy: select.value,
        })
        this.refresh()
      }
      body.append(select)
      return
    }
    const body = this.section(t('ui.view.opt.group'), undefined, 'lucide:columns-3')
    const cards = view.kind === 'cards'
    // 「按一级子块」只对 children 源的卡片成立：组是容器的直接子块（query 命中是平的）
    const structureOk = cards && source.kind === 'children'
    const choices = groupChoicesOf(this.deps.records(), {
      fields: this.deps.fields(),
      ...(this.deps.cardinalityOf ? { cardinalityOf: this.deps.cardinalityOf } : {}),
    }).filter((c) => !(cards && c.multi))
    const select = document.createElement('select')
    select.className = 'ui-input vopt-group'
    const none = document.createElement('option')
    none.value = ''
    none.textContent = t('ui.query.group.none')
    select.append(none)
    if (structureOk) {
      const o = document.createElement('option')
      o.value = STRUCTURE_GROUP
      o.textContent = t('ui.query.group.structure')
      select.append(o)
    }
    for (const c of choices) {
      const o = document.createElement('option')
      o.value = c.key
      o.textContent = `${c.label}（${c.count}／${c.total}）`
      select.append(o)
    }
    select.value = groupsByStructure(view) ? STRUCTURE_GROUP : (view.groupBy ?? '')
    if (![...select.options].some((o) => o.value === select.value)) {
      // 存着的分组键不在候选里（这批结果没有这一栏了）⇒ 显示「无分组」，不悄悄改配置
      select.value = ''
    }
    select.onchange = () => {
      const picked = select.value
      const structure = picked === STRUCTURE_GROUP
      this.deps.invoke('core.view/set-group', {
        owner: this.deps.owner,
        viewId: this.deps.viewId(),
        groupBy: structure ? '' : picked,
        ...(structure ? { structure: true } : {}),
      })
      this.refresh()
    }
    body.append(select)
  }

  /* ---------------------------------------------------------- 卡片形式（cards 专用） */

  /**
   * 卡片的两副面孔：块卡（这一块的行）／画廊卡（封面＋名字＋选定属性）。
   *
   * 不是新 kind：数据、分组、`displayProps` 同源，只换投影。封面三格只在画廊卡下出现
   * （块卡不读 `cards.gallery`——给了也是死配置）。
   */
  private renderCards(view: ViewConfig | null): void {
    if (!view || view.kind !== 'cards') return
    const body = this.section(t('ui.view.opt.cards'), undefined, 'lucide:layout-grid')
    const preset = view.cards?.preset === 'gallery' ? 'gallery' : 'block'
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    for (const [value, label, icon] of [
      ['block', 'ui.view.opt.cardsBlock', 'lucide:layout-list'],
      ['gallery', 'ui.view.opt.cardsGallery', 'lucide:layout-grid'],
    ] as const) {
      const b = this.iconBtn(icon, t(label), () => {
        if (preset === value) return
        this.deps.invoke('core.view/set-cards-preset', {
          owner: this.deps.owner,
          viewId: this.deps.viewId(),
          preset: value,
        })
        this.refresh()
      }, 'vopt-seg-btn')
      if (preset === value) b.dataset.active = '1'
      seg.append(b)
    }
    body.append(seg)
    if (preset !== 'gallery') return

    const gallery = view.cards?.gallery
    const coverOn = gallery?.cover !== 'none'
    const sourceSeg = document.createElement('div')
    sourceSeg.className = 'vopt-seg'
    for (const [value, label, icon] of [
      ['own', 'ui.view.opt.coverOwn', 'lucide:image'],
      ['none', 'ui.view.opt.coverNone', 'lucide:image-off'],
    ] as const) {
      const b = this.iconBtn(icon, t(label), () => {
        if (coverOn === (value === 'own')) return
        this.deps.invoke('core.view/set-cover', {
          owner: this.deps.owner,
          viewId: this.deps.viewId(),
          cover: value,
        })
        this.refresh()
      }, 'vopt-seg-btn')
      if (coverOn === (value === 'own')) b.dataset.active = '1'
      sourceSeg.append(b)
    }
    body.append(sourceSeg)
    if (!coverOn) return


    const assets = this.deps.fields().filter((f) => f.kind === 'asset')
    const pin = document.createElement('select')
    pin.className = 'ui-input vopt-field'
    pin.setAttribute('aria-label', t('ui.view.opt.coverField'))
    const auto = document.createElement('option')
    auto.value = ''
    auto.textContent = t('ui.view.opt.coverAuto')
    pin.append(auto)
    for (const f of assets) {
      const o = document.createElement('option')
      o.value = f.id
      o.textContent = f.label
      pin.append(o)
    }
    pin.value = gallery?.coverProp ?? ''
    if (![...pin.options].some((o) => o.value === pin.value)) pin.value = ''
    pin.onchange = () => {
      this.deps.invoke('core.view/set-cover-prop', {
        owner: this.deps.owner,
        viewId: this.deps.viewId(),
        propId: pin.value,
      })
      this.refresh()
    }
    body.append(this.fieldRow('lucide:image', t('ui.view.opt.coverField'), pin))

    const ratio = document.createElement('select')
    ratio.className = 'ui-input vopt-field'
    ratio.setAttribute('aria-label', t('ui.view.opt.coverRatio'))
    for (const [value, label] of [
      ['16:9', 'ui.view.opt.ratioWide'],
      ['4:3', 'ui.view.opt.ratioFourThree'],
      ['1:1', 'ui.view.opt.ratioSquare'],
      ['native', 'ui.view.opt.ratioNative'],
    ] as const) {
      const o = document.createElement('option')
      o.value = value
      o.textContent = t(label)
      ratio.append(o)
    }
    ratio.value = gallery?.coverRatio ?? '16:9'
    ratio.onchange = () => {
      this.deps.invoke('core.view/set-cover-ratio', {
        owner: this.deps.owner,
        viewId: this.deps.viewId(),
        ratio: ratio.value,
      })
      this.refresh()
    }
    body.append(this.fieldRow('lucide:ratio', t('ui.view.opt.coverRatio'), ratio))
  }

  /** 日历的时间轴：粒度四档 ＋ 起止两列。与封面同一套行控件，不另起抬头下拉 */
  private renderTime(view: ViewConfig | null): void {
    if (!view || view.kind !== 'calendar') return
    const cfg = view.calendar
    const dateBy = cfg?.dateBy ?? ''
    if (dateBy === '') return
    const mode = cfg?.mode ?? 'month'
    const body = this.section(t('ui.calendar.mode'), undefined, 'lucide:calendar-clock')

    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    for (const value of ['month', 'year', 'week', 'day'] as const) {
      const b = this.iconBtn('lucide:calendar', t(`ui.calendar.mode.${value}`), () => {
        this.deps.invoke('core.view/set-calendar', {
          owner: this.deps.owner,
          viewId: this.deps.viewId(),
          dateBy,
          endBy: cfg?.endBy ?? null,
          mode: value,
        })
        this.refresh()
      }, 'vopt-seg-btn')
      if (mode === value) b.dataset.active = '1'
      seg.append(b)
    }
    body.append(seg)

    /** 候选与排序下拉同源：保留的引擎列＋属性定义里的日期栏 */
    const options = [
      { id: 'created', label: t('ui.query.sortKey.created') },
      { id: 'modified', label: t('ui.query.sortKey.modified') },
      ...this.deps.fields().filter((f) => f.kind === 'date').map((f) => ({ id: f.id, label: f.label })),
    ]
    const makeSelect = (withNone: boolean): HTMLSelectElement => {
      const sel = document.createElement('select')
      sel.className = 'ui-input vopt-field'
      if (withNone) {
        const none = document.createElement('option')
        none.value = ''
        none.textContent = t('ui.calendar.endNone')
        sel.append(none)
      }
      for (const o of options) {
        const el = document.createElement('option')
        el.value = o.id
        el.textContent = o.label
        sel.append(el)
      }
      return sel
    }
    const apply = (endBy: string | null, nextDateBy?: string): void => {
      this.deps.invoke('core.view/set-calendar', {
        owner: this.deps.owner,
        viewId: this.deps.viewId(),
        dateBy: nextDateBy ?? dateBy,
        endBy,
        mode,
      })
      this.refresh()
    }

    const start = makeSelect(false)
    start.setAttribute('aria-label', t('ui.calendar.start'))
    start.value = dateBy
    if (![...start.options].some((o) => o.value === start.value) && start.options.length > 0) start.value = start.options[0]!.value
    start.onchange = () => apply(cfg?.endBy ?? null, start.value)
    body.append(this.fieldRow('lucide:calendar-clock', t('ui.calendar.start'), start))

    const end = makeSelect(true)
    end.setAttribute('aria-label', t('ui.calendar.end'))
    end.value = cfg?.endBy ?? ''
    end.onchange = () => apply(end.value === '' ? null : end.value)
    body.append(this.fieldRow('lucide:calendar-arrow-right', t('ui.calendar.end'), end))
  }


  /* ---------------------------------------------------------- 显示（三态） */

  private renderDisplay(axes: readonly ViewAxis[], source: Source, view: ViewConfig | null, display?: string[]): void {
    if (!axes.includes('display')) return
    const tip = `${t('ui.view.opt.defaultHint')} ${t('ui.view.opt.emptyIsTitle')}`
    const body = this.section(t('ui.view.opt.display'), tip, 'lucide:list-tree')
    const whitelist = display
    const custom = whitelist !== undefined
    // 两态是**视图层**的选择：不覆写（按记录自己的声明）／本视图白名单。
    // 「编辑子块显示声明」是**块层**的动作，不是第三种状态——见下面的独立按钮。
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    const editing = custom || this.displayEditing
    const followBtn = this.textIconBtn(t('ui.view.opt.followDecl'), 'lucide:list-tree', () => {
      this.displayEditing = false
      if (custom) {
        this.deps.invoke('core.view/set-display', { owner: this.deps.owner, viewId: this.deps.viewId(), props: null })
      }
      this.refresh()
    }, 'vopt-seg-btn')
    followBtn.dataset.tip = t('ui.view.opt.followDeclHint')
    if (!editing) followBtn.dataset.active = '1'
    seg.append(followBtn)
    // 进入自定义**不写盘**：勾选清单按当前生效显示预选，首次勾选才落白名单——
    // 「点开看看」不该让显示跳变（配置写一条撤销，但没动过的配置不该产生撤销）。
    // 选中态跟 `editing` 走：意图已选，即使还没写第一格，也不能两个都不亮。
    const customBtn = this.textIconBtn(t('ui.view.opt.customView'), 'lucide:sliders-horizontal', () => {
      if (!editing) {
        this.displayEditing = true
        this.render()
      }
    }, 'vopt-seg-btn')
    customBtn.dataset.tip = t('ui.view.opt.customViewHint')
    if (editing) customBtn.dataset.active = '1'
    seg.append(customBtn)
    body.append(seg)

    /**
     * **块层动作，不是视图模式**：它打开当前块的 `_childProps` 选择器，写的是块声明，
     * 影响它的所有子块（以及沿引用继承的地方），与这张视图的白名单无关。
     *
     * 只在声明真正生效的组合给：children 源的大纲与卡片。表格缺省是计算列、
     * query 命中的声明各在各的父块——这些组合里调它等于没按。
     * 本视图进入自定义（含预览编辑态）时**不摆**：白名单会覆盖记录层声明，
     * 在这里改块声明看不到效果；块菜单的「子块行内属性…」仍是它的家。
     */
    const declarationApplies = source.kind === 'children' && (view === null || view.kind === 'cards')
    const owner = this.deps.owner
    if (declarationApplies && this.deps.openChildProps && owner.kind === 'block' && !editing) {
      const blockId = owner.blockId
      const editBtn = this.textIconBtn(
        t('ui.view.opt.editDecl'),
        'lucide:pencil',
        () => this.deps.openChildProps?.(blockId),
        'vopt-decl',
      )
      editBtn.dataset.tip = t('ui.view.opt.editDeclHint')
      body.append(editBtn)
    }

    if (!editing) return
    // 勾选清单：基线＝白名单（已在自定义态）或当前生效显示（编辑态预选）；
    // 勾选即写（整份替换）；全不勾 ＝ 只标题
    const candidates = this.displayCandidates(view)
    const onList = (k: string): boolean => candidates.some((c) => c.key === k)
    // 基线只认清单里的键：`displayDefaults` 是「这批记录里真有值的键」的近似，
    // 会把系统槽（`_lists`／`_tags`…）一起带进来；它们不在这张清单上，
    // 首次勾选写回时就该被挡住（否则白名单里混进没人能画的键）
    const base = (whitelist ?? this.deps.displayDefaults?.() ?? []).filter(onList)
    const list = document.createElement('div')
    list.className = 'vopt-props'
    for (const r of candidates) {
      const row = document.createElement('label')
      row.className = 'qcp-row'
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = base.includes(r.key)
      box.addEventListener('change', () => {
        const current = (this.deps.read().display ?? this.deps.displayDefaults?.() ?? []).filter(onList)
        const next = box.checked ? [...current, r.key] : current.filter((k) => k !== r.key)
        this.deps.invoke('core.view/set-display', { owner: this.deps.owner, viewId: this.deps.viewId(), props: next })
        this.refresh()
      })
      row.append(box, document.createTextNode(r.label))
      list.append(row)
    }
    body.append(list)
  }

  /** 图标按钮：话在 tip 里（悬停/键盘聚焦出），可见的只有图标 */
  /** 图标说明这一格是什么；可见值只留字段名/粒度本身 */
  private fieldRow(icon: string, label: string, control: HTMLElement): HTMLElement {
    const row = document.createElement('div')
    row.className = 'vopt-row'
    const ico = document.createElement('span')
    ico.className = 'vopt-field-ico'
    ico.dataset.tip = label
    ico.setAttribute('aria-label', label)
    renderIcon(ico, icon, 'circle-help', 'sm')
    row.append(ico, control)
    return row
  }

  private iconBtn(icon: string, label: string, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `ui-btn${cls ? ` ${cls}` : ''}`
    b.dataset.tip = label
    b.setAttribute('aria-label', label)
    renderIcon(b, icon, 'circle-help', 'sm')
    b.addEventListener('click', onClick)
    return b
  }

  /** 图标 ＋ 短标签：标签承担选择项的名字，图标承担扫一眼的形状 */
  private textIconBtn(label: string, icon: string, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `ui-btn${cls ? ` ${cls}` : ''}`
    renderIcon(b, icon, 'circle-help', 'sm')
    b.append(document.createTextNode(label))
    b.addEventListener('click', onClick)
    return b
  }

  /**
   * 自定义清单的候选：**按看法收窄**——清单里只放这一面真能画的东西。
   *
   * · 表格：列清单，保留投影键全都在（标签／子块数／创建／修改／路径）；
   * · 卡片：元信息只有「标签 chips ＋ 属性行」⇒ 子块数与路径没有对应物件，不出现；
   *   创建／修改时间有引擎属性行可画；
   * · 大纲（默认看法）：位置由缩进／面包屑表达、子块由缩进表达，只留时间两键＋属性定义。
   *
   * 放进来却画不出来的键就是「勾了不出现」，和写不进配置是同一种谎。
   */
  private displayCandidates(view: ViewConfig | null): readonly PropRow[] {
    const kind = view?.kind ?? 'outline'
    const time: PropRow[] = [
      { key: CREATED_COLUMN, label: t('ui.props.createdAt') },
      { key: MODIFIED_COLUMN, label: t('ui.props.modifiedAt') },
    ]
    const reserved: PropRow[] =
      kind === 'table'
        ? [
            { key: TAGS_COLUMN, label: t('ui.props.tagsTitle') },
            { key: CHILDREN_COLUMN, label: t('ui.view.col.children') },
            ...time,
            { key: PATH_COLUMN, label: t('ui.view.col.path') },
          ]
        : kind === 'cards'
          ? [{ key: TAGS_COLUMN, label: t('ui.props.tagsTitle') }, ...time]
          : time
    return [...reserved, ...this.deps.fields().map((f) => ({ key: f.id, label: f.label }))]
  }
}
