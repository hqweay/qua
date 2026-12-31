/**
 * **视图轴面板**：一张看法的筛选／排序／分组／时间／路径／显示只在这里画一次。
 *
 * 拥有者视图与派生栏的差别只在**配置住哪、写哪**：
 *   · 拥有者：`_views`／`_default*`，写口是 `core.view/*`／`core.query/set-spec`；
 *   · 派生栏：这一栏条目的镜头，写口是 `core.mount/set-derived-lens`／设备态分组。
 * 两边都从 `axesFor(source, kind)` 拿「这张看法支持哪些轴」，所以新加一个轴时
 * 两个面一起出现——不会再出现「拥有者面板有粒度、派生镜头没有」。
 */
import { sectionInfo } from '../../view/info.ts'
import { renderIcon } from '../../view/icons.ts'
import { renderQuickFilter, repaintPanel } from '../chrome/quick-filter.ts'
import { renderCalendarTime, type CalendarTimeValue } from './calendar-time.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton, focusDirPick, type OpenDirMenu } from '../chrome/dir-pick.ts'
import { paintSortRows, type SortRowField } from './sort-rows.ts'
import {
  EMPTY_QUICK_FILTER,
  chipsOfFilter,
  filterAddAtom,
  filterDropAtom,
  filterNodeActive,
  filterSetMode,
  quickFilterNodeLeafCount,
  type QuickFilterAtom,
  type QuickFilterCandidates,
} from '../../core/views/quick-filter.ts'
import {
  CHILDREN_COLUMN,
  CREATED_COLUMN,
  MODIFIED_COLUMN,
  PAGE_COLUMN,
  PATH_COLUMN,
  TAGS_COLUMN,
  axesFor,
  cardCoverRatioOf,
  cardLayoutOf,
  groupChoicesOf,
  groupsByStructure,
  type CardGroupDirection,
  type CardLayout,
  type Source,
  type ViewAxis,
  type ViewConfig,
} from '../../core/views/view.ts'
import type { QueryNode } from '../../core/query/query.ts'
import type { ViewRecord } from '../../core/views/records.ts'
import type { SortKey } from '../../core/query/query.ts'
import { t } from '../../core/infra/msg.ts'
import { contentMatches, type SearchTexts } from '../../core/search/content-match.ts'
import type { FindBlock } from '../../core/search/document.ts'
import {
  isImageAssetRow, withCoverage } from '../../core/index.ts'

/** 结构分组在分组下拉里的 UI-only 哨兵（落盘的是 `groupByStructure:true`，不是这个值） */
export const STRUCTURE_GROUP = '\u0000structure'

const AXIS_ORDER: readonly ViewAxis[] = ['filter', 'sort', 'group', 'time', 'paths', 'display']

/**
 * 面板读到的三种形状：query 默认大纲没有 `ViewConfig`，成员顺序在这一支是**必填读口**；
 * children 默认大纲两个都没有；命名看法的视图轴位都在 `view` 上。
 * 判别联合让「少传读口」在编译期红，而不是等用户发现段消失。
 */
export type ViewAxesRead = {
  filter: QueryNode | null
  display?: string[]
  pathsHidden?: boolean
  pathsGrouped?: boolean
} & (
  | { source: Extract<Source, { kind: 'query' }>; view: null; memberSort: readonly SortKey[] }
  | { source: Extract<Source, { kind: 'children' }>; view: null; memberSort?: never }
  | { source: Extract<Source, { kind: 'sql' }>; view: ViewConfig | null; memberSort?: never }
  | { source: Source; view: ViewConfig; memberSort?: never }
)

export interface ViewAxesWrite {
  filter: (next: QueryNode | null) => void
  sort: (next: SortKey[]) => void
  /** 默认大纲的成员顺序（没有显示序可写）；派生栏大纲走镜头 sort，命名看法走 `sort` */
  memberSort?: (next: SortKey[]) => void
  group: (next: { groupBy: string; structure?: true }) => void
  display: (props: string[] | null) => void
  paths: (showPaths: false | null) => void
  time: (next: CalendarTimeValue) => void
  cards?: (patch: {
    preset?: 'block' | 'gallery'
    columns?: number | null
    groupDirection?: CardGroupDirection
    masonry?: boolean
    cover?: 'own' | 'none'
    coverProp?: string
    coverRatio?: string
    title?: boolean
  }) => void
}

/**
 * 只画哪一部分；缺省全画（抽屉、块菜单）。
 * `view`＝「显示哪些内容」：筛选、分组、排序各有自己的入口，不在这里再摆一遍；
 * `sort`＝按多个属性排，从排序面板的「更多」进来。
 */
export type OptionsPart = 'view' | 'sort'

const PART_AXES: Record<OptionsPart, ReadonlySet<ViewAxis>> = {
  view: new Set(['time', 'paths', 'display']),
  sort: new Set(['sort']),
}

/** 「显示哪些内容」在这张看法里有没有东西可调 */
export const hasDisplayOptions = (source: Source, kind: Parameters<typeof axesFor>[1]): boolean =>
  axesFor(source, kind).some((a) => PART_AXES.view.has(a))

export interface ViewAxesDeps {
  part?: OptionsPart
  read: () => ViewAxesRead
  write: ViewAxesWrite
  /** 开放目录取值（排序字段/分组键/日期列/封面列）：装配层开可搜索菜单，面板不认 Layers 实例 */
  openDirMenu: OpenDirMenu
  /** 拥有者按读数签名刷新，派生栏可原位更新不影响其他段的控件。 */
  refresh: (update?: () => void) => HTMLElement | void
  fields: () => readonly {
    id: string
    label: string
    kind?: string
    format?: string
    count?: number
    total?: number
    names?: readonly string[]
  }[]
  records: () => readonly ViewRecord[]
  filterCandidates: () => readonly ViewRecord[]
  candidates?: () => QuickFilterCandidates
  atomLabel: (atom: QuickFilterAtom) => string
  /** 打字筛选要读标签、属性的名字；不给就只数正文 */
  findBlock?: FindBlock
  /** 标签原子的标签色原值（行内标签身份色）；缺省＝中性 token */
  atomColor?: (atom: QuickFilterAtom) => string | undefined
  cardinalityOf?: (propId: string) => 'one' | 'many'
  displayDefaults?: () => string[]
  openFilterTree?: (anchor: HTMLElement) => void
  onClose?: () => void
  openChildProps?: (blockId: string, trigger?: HTMLElement) => void
  /** 声明编辑只对块宿主的面成立；派生栏没有这一格 */
  declarationBlockId?: string
  /** 「自定义显示」的编辑态；派生栏每次重画会重建面板，需要外置才不丢 */
  displayState?: { editing: boolean }
}

export function groupOptionsOf(
  source: Source,
  view: ViewConfig,
  deps: Pick<ViewAxesDeps, 'records' | 'fields' | 'cardinalityOf'>,
) {
  const choices = groupChoicesOf(deps.records(), {
    fields: deps.fields(),
    ...(deps.cardinalityOf ? { cardinalityOf: deps.cardinalityOf } : {}),
  })
  return [
    { id: '', label: t('ui.query.group.none') },
    ...(view.kind === 'cards' && source.kind === 'children'
      ? [{ id: STRUCTURE_GROUP, label: t('ui.query.group.structure') }]
      : []),
    ...choices.map((c) => ({
      id: c.key,
      label: withCoverage(c.label + (c.multi ? t('ui.query.group.multi') : ''), c.count, c.total),
      ...(c.names !== undefined ? { names: c.names } : {}),
    })),
  ]
}

export function cardGroupDirections(layout: Exclude<CardLayout, 'grid'>) {
  return [
    { value: 'vertical', label: t('ui.view.opt.groupVertical'), icon: 'lucide:columns-3', selected: layout === 'columns' },
    { value: 'horizontal', label: t('ui.view.opt.groupHorizontal'), icon: 'lucide:rows-3', selected: layout === 'rows' },
  ] as const
}

export interface ViewAxesInsert {
  before: ViewAxis | 'end'
  render: (root: HTMLElement) => void
}

export interface PropRow {
  key: string
  label: string
  names?: readonly string[]
}

/** 显示白名单的候选（表格/卡片/大纲各自的系统列 ＋ 属性定义）：选项面板与菜单同一份 */
export function displayCandidatesOf(
  view: ViewConfig | null,
  fields: readonly { id: string; label: string; names?: readonly string[] }[],
): readonly PropRow[] {
  const kind = view?.kind ?? 'outline'
  const timeRow: PropRow[] = [
    { key: CREATED_COLUMN, label: t('ui.props.createdAt') },
    { key: MODIFIED_COLUMN, label: t('ui.props.modifiedAt') },
  ]
  const reserved: PropRow[] =
    kind === 'table'
      ? [
          { key: TAGS_COLUMN, label: t('ui.props.tagsTitle') },
          { key: CHILDREN_COLUMN, label: t('ui.view.col.children') },
          ...timeRow,
          { key: PATH_COLUMN, label: t('ui.view.col.path') },
        ]
      : kind === 'cards'
        ? [{ key: TAGS_COLUMN, label: t('ui.props.tagsTitle') }, ...timeRow]
        : timeRow
  return [...reserved, ...fields.map((f) => ({ key: f.id, label: f.label, ...(f.names !== undefined ? { names: f.names } : {}) }))]
}

export class ViewAxesPanel {
  readonly root: HTMLElement
  private readonly deps: ViewAxesDeps
  private readonly displayState: { editing: boolean }
  /** 「显示」段的盒子（勾选收尾只换它，不整面重画） */
  private displayBox: HTMLElement | null = null

  constructor(deps: ViewAxesDeps) {
    this.deps = deps
    this.displayState = deps.displayState ?? { editing: false }
    this.root = document.createElement('div')
    this.root.className = 'vopt'
  }

  /** 按 `axesFor` 现画支持的轴；`inserts` 让宿主在某一轴前塞自己的专属段 */
  render(inserts: readonly ViewAxesInsert[] = []): void {
    repaintPanel(this.root, () => this.paint(inserts))
  }

  private paint(inserts: readonly ViewAxesInsert[]): void {
    const read = this.deps.read()
    const axes = axesFor(read.source, read.view?.kind ?? 'outline')
    const paints = this.painters(read, axes)
    this.root.replaceChildren()
    let painted = 0
    for (const axis of AXIS_ORDER) {
      const paint = paints[axis]
      if (!paint || (this.deps.part && !PART_AXES[this.deps.part].has(axis))) continue
      painted += 1
      for (const ins of inserts) if (ins.before === axis) ins.render(this.root)
      paint()
    }
    for (const ins of inserts) if (ins.before === 'end') ins.render(this.root)
    /**
     * **一张看法一个轴都没有**（导图／页签／查询的平表）：画一句实话，不留空面板。
     * 空面板读作「这里坏了」；入口那边按 `hasViewOptions` 收掉，但抽屉页签与命令面板
     * 仍可能把面板挂到这一类看法上——它们得到的是解释，不是空白。
     */
    if (painted === 0 && inserts.length === 0) {
      const note = document.createElement('p')
      note.className = 'vopt-empty'
      note.textContent = t('ui.view.optionsNone')
      this.root.append(note)
    }
  }

  /**
   * 段的清单明写：矩阵只回答视图配置轴，成员顺序由 query 的默认大纲语义单独回答。
   * 两条策略在这里并列，不再藏进循环条件里互相冒充。
   */
  private painters(read: ViewAxesRead, axes: readonly ViewAxis[]): Partial<Record<ViewAxis, () => void>> {
    const view = read.view
    const memberKeys = view === null && read.source.kind === 'query' ? read.memberSort : undefined
    const viewSort = view !== null && axes.includes('sort') ? () => this.renderViewSort(view) : undefined
    const memberSort = memberKeys !== undefined ? () => this.renderMemberSort(memberKeys) : undefined
    return {
      filter: axes.includes('filter') ? () => this.renderFilter() : undefined,
      sort: viewSort ?? memberSort,
      group: axes.includes('group') ? () => this.renderGroup() : undefined,
      time: axes.includes('time') ? () => this.renderTime() : undefined,
      paths: axes.includes('paths') ? () => this.renderPaths() : undefined,
      display: axes.includes('display')
        ? () => {
            this.renderCards()
            this.renderDisplay()
          }
        : undefined,
    }
  }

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
    if (tip) head.append(sectionInfo(tip))
    const body = document.createElement('div')
    body.className = 'vopt-body'
    box.append(head, body)
    this.root.append(box)
    return body
  }

  /** 返回重画后真在屏上的那一台：派生栏每次写入都换一台新面板，`this.root` 已经离开文档 */
  private refresh(): HTMLElement {
    return this.deps.refresh() ?? this.root
  }

  /**
   * 只重画「显示」段（勾选/重排收尾）：整面 `deps.refresh` 会把筛选/排序/分组几段
   * 一起拆建，面板闪一帧、焦点也被抽回正文。这里只换显示段的盒子——宿主侧靠订阅
   * 已把卡面同步好，面板其余段读到的事实没变。段盒不在文档里时退回整面 refresh。
   */
  /** 「自定义」预览态（本地编辑态、尚未落白名单）：宿主签名要把它算进去，否则早退会留着旧 DOM */
  isDisplayEditing(): boolean {
    return this.displayState.editing
  }

  refreshDisplaySection(): void {
    const old = this.displayBox
    if (!old?.isConnected) {
      this.refresh()
      return
    }
    this.renderDisplay()
    const fresh = this.displayBox
    if (fresh && fresh !== old) old.replaceWith(fresh)
  }

  /* ---------------------------------------------------------- 筛选 */

  private renderFilter(): void {
    const { source, filter } = this.deps.read()
    const tip = [
      t('ui.view.opt.filterHint'),
      ...(source.kind === 'children' ? [t('ui.view.opt.maskHint')] : []),
    ].join(' ')
    const body = this.section(t('ui.view.opt.filter'), tip, 'lucide:filter')
    const chips = chipsOfFilter(filter)
    const leaves = filter !== null && chips === null ? quickFilterNodeLeafCount(filter) : undefined
    const candidates = this.deps.candidates?.()
    let rows: readonly ViewRecord[] | null = null
    let searchTexts: Map<string, SearchTexts> | null = null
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
      ...(this.deps.atomColor ? { colorOf: (atom) => this.deps.atomColor?.(atom) } : {}),
      onAdd: (atom, to) => {
        const edit = filterAddAtom(this.deps.read().filter, atom, to)
        if (edit.changed) this.writeFilter(edit.node)
      },
      onDrop: (atom) => {
        const edit = filterDropAtom(this.deps.read().filter, atom)
        if (edit.changed) this.writeFilter(edit.node)
      },
      onModeChange: (mode) => {
        const edit = filterSetMode(this.deps.read().filter, mode)
        if (edit.changed) this.writeFilter(edit.node)
      },
      onClear: () => this.writeFilter(null),
      ...(this.deps.openFilterTree
        ? {
            onEdit: (anchor: HTMLElement) => {
              this.deps.openFilterTree?.(anchor)
              this.deps.onClose?.()
            },
          }
        : {}),
      search: true,
      // 每敲一个字都要数一遍：候选只取一次，别让查询跟着逐键重跑
      textCount: (q) => {
        const find = this.deps.findBlock ?? (() => undefined)
        const match = { match: q }
        const cache = (searchTexts ??= new Map())
        return (rows ??= this.deps.filterCandidates()).filter((r) => contentMatches(r.block, match, find, cache)).length
      },
    })
  }

  private writeFilter(next: QueryNode | null): void {
    this.deps.write.filter(filterNodeActive(next) ? next : null)
    this.refresh()
  }

  /* ---------------------------------------------------------- 排序 */

  private sortKeys(): readonly SortRowField[] {
    return [
      { id: 'created', label: t('ui.query.sortKey.created') },
      { id: 'modified', label: t('ui.query.sortKey.modified') },
      { id: '_date', label: t('ui.query.sortKey.date') },
      { id: 'refCount', label: t('ui.query.sortKey.refCount') },
      { id: 'random', label: t('ui.query.sortKey.random') },
      ...this.deps.fields().map((f) => ({
        id: f.id,
        label: f.label,
        ...(f.count !== undefined && f.total !== undefined ? { count: f.count, total: f.total } : {}),
      })),
    ]
  }

  /** 看法的显示序：视图轴，与查询的成员顺序不是同一件事 */
  private renderViewSort(view: ViewConfig): void {
    if (view.kind === 'list-table') return
    const body = this.section(t('ui.view.opt.sort'), t('ui.view.opt.sortHint'), 'lucide:arrow-up-down')
    paintSortRows(body, this.sortKeys(), (view.sort ?? []).map((s) => ({ ...s })), (draft, refocus) => {
      this.deps.write.sort(draft)
      refocus(this.refresh())
    }, this.deps.openDirMenu)
  }

  /** 查询的成员顺序：改的是取哪些、按什么序，不是视图的显示序 */
  private renderMemberSort(memberKeys: readonly SortKey[]): void {
    const body = this.section(t('ui.view.opt.memberSort'), t('ui.view.opt.memberSortHint'), 'lucide:arrow-up-down')
    paintSortRows(body, this.sortKeys(), memberKeys.map((s) => ({ ...s })), (draft, refocus) => {
      this.deps.write.memberSort?.(draft)
      refocus(this.refresh())
    }, this.deps.openDirMenu)
  }

  /* ---------------------------------------------------------- 分组 */

  private renderGroup(): void {
    const { source, view, pathsGrouped } = this.deps.read()
    if (view === null) {
      if (source.kind !== 'query') return
      const body = this.section(t('ui.view.opt.group'), undefined, 'lucide:columns-3')
      const select = pickOne({
        className: 'ui-input vopt-group',
        options: [
          { value: '', label: t('ui.query.group.none') },
          { value: PAGE_COLUMN, label: t('ui.query.group.pageKey') },
        ],
        value: pathsGrouped === true ? PAGE_COLUMN : '',
      })
      select.onchange = () => {
        this.deps.write.group({ groupBy: select.value })
        this.refresh()
      }
      body.append(select)
      return
    }
    const body = this.section(t('ui.view.opt.group'), undefined, 'lucide:columns-3')
    const groupOptions = groupOptionsOf(source, view, this.deps)
    const groupCurrent = groupsByStructure(view) ? STRUCTURE_GROUP : (view.groupBy ?? '')
    const groupBtn = dirPickButton({
      className: 'ui-input vopt-group',
      label: groupOptions.find((o) => o.id === groupCurrent)?.label ?? groupCurrent,
      chevron: true,
      onOpen: (btn) => {
        this.deps.openDirMenu({
          trigger: btn,
          title: t('ui.view.opt.group'),
          current: groupCurrent,
          options: groupOptions,
          onPick: (picked) => {
            const structure = picked === STRUCTURE_GROUP
            this.deps.write.group({
              groupBy: structure ? '' : picked,
              ...(structure ? { structure: true as const } : {}),
            })
            focusDirPick(this.refresh(), 'group')
          },
        })
      },
    })
    groupBtn.dataset.dirpickKey = 'group'
    body.append(groupBtn)
  }

  /* ---------------------------------------------------------- 时间 */

  private renderTime(): void {
    const { view } = this.deps.read()
    if (!view || view.kind !== 'calendar') return
    const cfg = view.calendar
    const dateBy = cfg?.dateBy ?? ''
    if (dateBy === '') return
    const body = this.section(t('ui.calendar.mode'), undefined, 'lucide:calendar-clock')
    renderCalendarTime(body, {
      value: { dateBy, ...(cfg?.endBy !== undefined ? { endBy: cfg.endBy } : {}), ...(cfg?.pointBy !== undefined ? { pointBy: cfg.pointBy } : {}), mode: cfg?.mode ?? 'month' },
      fields: this.deps.fields(),
      openDirMenu: this.deps.openDirMenu,
      apply: (next, dirpickKey) => {
        this.deps.write.time(next)
        const root = this.refresh()
        if (dirpickKey) focusDirPick(root, dirpickKey)
      },
    })
  }

  /* ---------------------------------------------------------- 路径 */

  private renderPaths(): void {
    const { pathsHidden } = this.deps.read()
    const hidden = pathsHidden === true
    const body = this.section(t('ui.view.opt.paths'), undefined, 'lucide:eye')
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    for (const [on, label, icon] of [
      [true, 'ui.view.opt.pathsShow', 'lucide:eye'],
      [false, 'ui.view.opt.pathsHide', 'lucide:eye-off'],
    ] as const) {
      const b = this.textIconBtn(t(label), icon, () => {
        if (on === !hidden) return
        this.deps.write.paths(on ? null : false)
        this.refresh()
      }, 'vopt-seg-btn', on ? 'paths-show' : 'paths-hide')
      b.dataset.pathsOpt = on ? 'show' : 'hide'
      if (on === !hidden) b.dataset.active = '1'
      seg.appendChild(b)
    }
    body.appendChild(seg)
  }

  /* ---------------------------------------------------------- 卡片形式（cards 专用） */

  private renderCards(): void {
    const { view } = this.deps.read()
    if (!view || view.kind !== 'cards') return
    const body = this.section(t('ui.view.opt.cards'), undefined, 'lucide:layout-grid')
    const preset = view.cards?.preset === 'gallery' ? 'gallery' : 'block'
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    for (const [value, label, icon] of [
      ['block', 'ui.view.opt.cardsBlock', 'lucide:layout-list'],
      ['gallery', 'ui.view.opt.cardsGallery', 'lucide:layout-grid'],
    ] as const) {
      const b = this.textIconBtn(t(label), icon, () => {
        if (preset === value) return
        this.deps.write.cards?.({ preset: value })
        this.refresh()
      }, 'vopt-seg-btn', `cards-preset-${value}`)
      if (preset === value) b.dataset.active = '1'
      seg.append(b)
    }
    body.append(seg)

    const layout = cardLayoutOf(view)
    if (layout !== 'grid') {
      const group = document.createElement('div')
      group.className = 'vopt-seg'
      group.setAttribute('role', 'group')
      group.setAttribute('aria-label', t('ui.view.opt.groupDirection'))
      for (const { value, label, icon, selected } of cardGroupDirections(layout)) {
        const button = this.textIconBtn(label, icon, () => {
          if (selected) return
          this.deps.write.cards?.({ groupDirection: value })
          this.refresh()
        }, 'vopt-seg-btn', 'cards-group-' + value)
        button.setAttribute('aria-pressed', String(selected))
        if (selected) button.dataset.active = '1'
        group.append(button)
      }
      body.append(group)
    }
    if (layout !== 'columns') {
      const columns = view.cards?.columns
      const select = pickOne({
        className: 'ui-input vopt-field',
        ariaLabel: t('ui.view.opt.cardsPerRow'),
        options: [
          { value: '', label: t('ui.view.opt.cardsAuto') },
          ...Array.from({ length: 6 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
        ],
        value: columns !== undefined ? String(columns) : '',
      })
      select.dataset.focusKey = 'cards-columns'
      select.onchange = () => {
        this.deps.write.cards?.({ columns: select.value === '' ? null : Number(select.value) })
        this.refresh()
      }
      body.append(this.fieldRow('lucide:columns-3', t('ui.view.opt.cardsPerRow'), select))

      const masonry = () => this.deps.read().view?.cards?.masonry === true
      const label = t('ui.view.opt.masonry')
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'ui-switch'
      toggle.dataset.focusKey = 'cards-masonry'
      toggle.setAttribute('role', 'switch')
      toggle.setAttribute('aria-label', label)
      toggle.setAttribute('aria-checked', String(view.cards?.masonry === true))
      toggle.onclick = () => {
        this.deps.write.cards?.({ masonry: !masonry() })
        this.deps.refresh(() => toggle.setAttribute('aria-checked', String(masonry())))
      }
      body.append(this.fieldRow('lucide:layout-dashboard', label, toggle, 'label'))
    }

    const gallery = view.cards?.gallery
    const coverOn = gallery?.cover !== 'none'
    const sourceSeg = document.createElement('div')
    sourceSeg.className = 'vopt-seg'
    for (const [value, label, icon] of [
      ['own', 'ui.view.opt.coverOwn', 'lucide:image'],
      ['none', 'ui.view.opt.coverNone', 'lucide:image-off'],
    ] as const) {
      const b = this.textIconBtn(t(label), icon, () => {
        if (coverOn === (value === 'own')) return
        this.deps.write.cards?.({ cover: value })
        this.refresh()
      }, 'vopt-seg-btn', `gallery-cover-${value}`)
      if (coverOn === (value === 'own')) b.dataset.active = '1'
      sourceSeg.append(b)
    }
    body.append(sourceSeg)

    if (preset === 'gallery') {
      const titleOn = gallery?.title !== false
      const titleSeg = document.createElement('div')
      titleSeg.className = 'vopt-seg'
      for (const [on, label] of [
        [true, 'ui.view.opt.galleryTitleShow'],
        [false, 'ui.view.opt.galleryTitleHide'],
      ] as const) {
        const b = this.textIconBtn(t(label), 'lucide:type', () => {
          if (titleOn === on) return
          this.deps.write.cards?.({ title: on })
          this.refresh()
        }, 'vopt-seg-btn', on ? 'gallery-title-show' : 'gallery-title-hide')
        b.dataset.galleryTitle = on ? 'show' : 'hide'
        if (titleOn === on) b.dataset.active = '1'
        titleSeg.append(b)
      }
      body.append(titleSeg)
    }

    if (!coverOn) return

    const assets = this.deps
      .fields()
      .filter((f) => f.kind !== undefined && isImageAssetRow({ kind: f.kind, format: f.format }))
    const coverCurrent = gallery?.coverProp ?? ''
    const pin = dirPickButton({
      className: 'ui-input vopt-field',
      ariaLabel: t('ui.view.opt.coverField'),
      label:
        coverCurrent === ''
          ? t('ui.view.opt.coverAuto')
          : (assets.find((f) => f.id === coverCurrent)?.label ?? coverCurrent),
      chevron: true,
      onOpen: (btn) => {
        this.deps.openDirMenu({
          trigger: btn,
          title: t('ui.view.opt.coverField'),
          current: coverCurrent,
          options: [
            { id: '', label: t('ui.view.opt.coverAuto') },
            ...assets.map((f) => ({ id: f.id, label: f.label, ...(f.names !== undefined ? { names: f.names } : {}) })),
          ],
          onPick: (id) => {
            this.deps.write.cards?.({ coverProp: id })
            focusDirPick(this.refresh(), 'cover')
          },
        })
      },
    })
    pin.dataset.dirpickKey = 'cover'
    body.append(this.fieldRow('lucide:image', t('ui.view.opt.coverField'), pin))

    const ratio = pickOne({
      className: 'ui-input vopt-field',
      ariaLabel: t('ui.view.opt.coverRatio'),
      options: [
        { value: 'native', label: t('ui.view.opt.ratioNative') },
        { value: '16:9', label: t('ui.view.opt.ratioWide') },
        { value: '4:3', label: t('ui.view.opt.ratioFourThree') },
        { value: '1:1', label: t('ui.view.opt.ratioSquare') },
      ],
      value: cardCoverRatioOf(view),
    })
    ratio.dataset.focusKey = 'cards-cover-ratio'
    ratio.onchange = () => {
      this.deps.write.cards?.({ coverRatio: ratio.value })
      this.refresh()
    }
    body.append(this.fieldRow('lucide:ratio', t('ui.view.opt.coverRatio'), ratio))
  }

  private fieldRow(icon: string, label: string, control: HTMLElement, tag: 'div' | 'label' = 'div'): HTMLElement {
    const row = document.createElement(tag)
    row.className = 'vopt-row'
    const ico = document.createElement('span')
    ico.className = 'vopt-field-ico'
    ico.dataset.tip = label
    ico.setAttribute('aria-label', label)
    renderIcon(ico, icon, 'circle-help', 'sm')
    row.append(ico, control)
    return row
  }

  /* ---------------------------------------------------------- 显示（三态） */

  private renderDisplay(): void {
    const { source, view, display } = this.deps.read()
    const tip = `${t('ui.view.opt.defaultHint')} ${t('ui.view.opt.emptyIsTitle')}`
    const body = this.section(t('ui.view.opt.display'), tip, 'lucide:list-tree')
    this.displayBox = body.parentElement as HTMLElement
    const whitelist = display
    const custom = whitelist !== undefined
    const seg = document.createElement('div')
    seg.className = 'vopt-seg'
    const editing = custom || this.displayState.editing
    const followBtn = this.textIconBtn(t('ui.view.opt.followDecl'), 'lucide:list-tree', () => {
      this.displayState.editing = false
      if (custom) {
        this.deps.write.display(null)
        this.refresh()
        return
      }
      this.refresh()
    }, 'vopt-seg-btn', 'display-follow')
    followBtn.dataset.tip = t('ui.view.opt.followDeclHint')
    if (!editing) followBtn.dataset.active = '1'
    seg.append(followBtn)
    const customBtn = this.textIconBtn(t('ui.view.opt.customView'), 'lucide:sliders-horizontal', () => {
      if (!editing) {
        this.displayState.editing = true
        // 只能走宿主 refresh 重画：直接 axes.render 会让面板签名账与 DOM 脱钩，
        // 下一次「按声明显示」就被早退吞掉、屏幕回不到跟随态
        this.refresh()
      }
    }, 'vopt-seg-btn', 'display-custom')
    customBtn.dataset.tip = t('ui.view.opt.customViewHint')
    if (editing) customBtn.dataset.active = '1'
    seg.append(customBtn)
    body.append(seg)

    const declarationApplies = source.kind === 'children' && (view === null || view.kind === 'cards')
    // 独立动作常驻：它写的是声明层、与本视图白名单状态无关；自定义时改它本视图不变是它的正确语义
    // （按钮名与 hint 已明说写到块上、不是这张视图），藏起来只会让分段钮兼职门禁、动作看似消失
    if (declarationApplies && this.deps.openChildProps && this.deps.declarationBlockId) {
      const editBtn = this.textIconBtn(
        t('ui.view.opt.editDecl'),
        'lucide:pencil',
        () => this.deps.openChildProps?.(this.deps.declarationBlockId ?? '', editBtn),
        'vopt-decl',
      )
      editBtn.dataset.tip = t('ui.view.opt.editDeclHint')
      body.append(editBtn)
    }

    if (!editing) return
    const candidates = displayCandidatesOf(view, this.deps.fields())
    const onList = (k: string): boolean => candidates.some((c) => c.key === k)
    const byKey = new Map(candidates.map((c) => [c.key, c]))
    /** 每次动作现读白名单（配置可能已被别的面改过，渲染快照只用来画区） */
    const pickedNow = (): string[] =>
      (this.deps.read().display ?? this.deps.displayDefaults?.() ?? []).filter(onList)
    const base = pickedNow()
    const writePicked = (next: string[]): void => {
      this.deps.write.display(next)
      this.refreshDisplaySection()
    }
    const focusGrip = (key: string): void => {
      queueMicrotask(() => {
        this.root.querySelector<HTMLElement>(`[data-pick-grip="${CSS.escape(key)}"]`)?.focus()
      })
    }
    const moveKey = (key: string, beforeKey: string): void => {
      const order = pickedNow().filter((k) => k !== key)
      const at = beforeKey === '' ? order.length : order.indexOf(beforeKey)
      if (at < 0) return
      order.splice(at, 0, key)
      writePicked(order)
      // 重画后把焦点还回同一枚把手（键盘 ↑/↓ 连按才连续；配方同声明字段区）
      focusGrip(key)
    }
    /**
     * **已选行内联**（与上方排序段同一副行语言）：一行一栏，行序即渲染序。换位走行首把手
     * （拖拽＋键盘 ↑/↓，与声明字段区同一副配方；排序段的行换位也归这一副，不再两副手势）；
     * × 移除；点名字换字段（目录弹窗）。新栏走「添加显示属性」的目录弹窗
     * （照添加排序属性那套：可搜索、只列还没在用的）。全部立即写盘——勾选当场要看见
     * 卡面跟它变，草稿+应用会把这条实时预览拆掉（排序段走草稿是多键数组的中间序
     * 没有意义，两种提交模型各自有理由，不强行统一）。
     */
    const pickedList = document.createElement('div')
    pickedList.className = 'vopt-props'
    if (base.length === 0) {
      const hint = document.createElement('div')
      hint.className = 'vopt-zone-empty'
      hint.textContent = t('ui.view.opt.noPicked')
      pickedList.appendChild(hint)
    }
    const pickRows: HTMLElement[] = []
    base.forEach((key, i) => {
      const r = byKey.get(key)
      if (!r) return
      const row = document.createElement('div')
      row.className = 'qsp-row'
      row.dataset.pickRow = key
      pickRows.push(row)
      const grip = document.createElement('button')
      grip.type = 'button'
      grip.className = 'vopt-grip'
      grip.dataset.pickGrip = key
      grip.dataset.tip = t('ui.props.moveField')
      grip.setAttribute('aria-label', t('ui.props.moveField'))
      grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
      renderIcon(grip, 'lucide:grip-vertical', 'circle-help', 'sm')
      const name = dirPickButton({
        className: 'qsp-field ui-input',
        label: r.label,
        chevron: true,
        onOpen: (btn) => {
          this.deps.openDirMenu({
            trigger: btn,
            title: t('ui.view.opt.display'),
            current: key,
            options: candidates.map((c) => ({ id: c.key, label: c.label, ...(c.names !== undefined ? { names: c.names } : {}) })),
            onPick: (picked) => {
              if (picked === key) return
              const cur = pickedNow()
              const at = cur.indexOf(picked)
              if (at >= 0) [cur[i], cur[at]] = [cur[at]!, cur[i]!]
              else cur[i] = picked
              writePicked(cur)
              focusGrip(picked)
            },
          })
        },
      })
      name.dataset.dirpickKey = `pick-field-${key}`
      const ops = document.createElement('span')
      ops.className = 'qsp-ops'
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.dataset.pickRemove = key
      remove.dataset.tip = t('ui.view.opt.displayRemove')
      remove.setAttribute('aria-label', t('ui.view.opt.displayRemove'))
      renderIcon(remove, 'lucide:x', 'circle-help', 'sm')
      remove.addEventListener('click', () => {
        writePicked(pickedNow().filter((k) => k !== key))
        focusDirPick(this.root, 'add-field')
      })
      ops.appendChild(remove)
      row.append(grip, name, ops)
      pickedList.appendChild(row)
    })
    body.append(pickedList)
    if (base.length >= 2) {
      // 把手拖拽＋键盘：与声明字段区 bindDrag 同一条语义（beforeId 之前，空串＝末尾）
      for (const handle of pickedList.querySelectorAll<HTMLElement>('[data-pick-grip]')) {
        handle.addEventListener('keydown', (e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          e.stopPropagation()
          const row = handle.closest<HTMLElement>('[data-pick-row]')
          const propId = row?.dataset.pickRow
          const index = row ? pickRows.indexOf(row) : -1
          if (!row || !propId || index < 0) return
          if (e.key === 'ArrowUp' && index === 0) return
          if (e.key === 'ArrowDown' && index === pickRows.length - 1) return
          const beforeId =
            e.key === 'ArrowUp' ? pickRows[index - 1]?.dataset.pickRow : (pickRows[index + 2]?.dataset.pickRow ?? '')
          if (beforeId === undefined) return
          moveKey(propId, beforeId)
        })
        handle.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return
          e.preventDefault()
          e.stopPropagation()
          const row = handle.closest<HTMLElement>('[data-pick-row]')
          const propId = row?.dataset.pickRow
          if (!row || !propId) return
          if (handle.hasPointerCapture?.(e.pointerId) !== true) {
            try {
              handle.setPointerCapture(e.pointerId)
            } catch {
              // 合成指针（无活动 pointer）没有捕获；拖拽照常按事件走
            }
          }
          row.dataset.dragging = '1'
          let beforeId = ''
          let moved = false
          const clearDrop = (): void => {
            for (const r of pickRows) delete r.dataset.dropBefore
          }
          const onMove = (ev: PointerEvent): void => {
            if (!moved && Math.abs(ev.clientY - e.clientY) <= 2) return
            moved = true
            clearDrop()
            const hit = pickRows.find((r) => {
              if (r === row) return false
              const rect = r.getBoundingClientRect()
              return ev.clientY < rect.top + rect.height / 2
            })
            if (hit) hit.dataset.dropBefore = '1'
            beforeId = hit?.dataset.pickRow ?? ''
          }
          const end = (drop: boolean): void => {
            handle.removeEventListener('pointermove', onMove)
            handle.removeEventListener('pointerup', onUp)
            handle.removeEventListener('pointercancel', onCancel)
            if (handle.hasPointerCapture?.(e.pointerId) === true) {
              try {
                handle.releasePointerCapture(e.pointerId)
              } catch {
                // 指针已经消失：无需释放
              }
            }
            delete row.dataset.dragging
            clearDrop()
            if (drop && moved) moveKey(propId, beforeId)
          }
          const onUp = (): void => end(true)
          const onCancel = (): void => end(false)
          handle.addEventListener('pointermove', onMove)
          handle.addEventListener('pointerup', onUp)
          handle.addEventListener('pointercancel', onCancel)
        })
      }
    }
    const unused = candidates.filter((c) => !base.includes(c.key))
    const add = dirPickButton({
      className: 'qsp-add ui-input',
      label: t('ui.view.opt.addDisplayField'),
      chevron: true,
      disabled: unused.length === 0,
      onOpen: (btn) => {
        this.deps.openDirMenu({
          trigger: btn,
          title: t('ui.view.opt.addDisplayField'),
          options: unused.map((c) => ({ id: c.key, label: c.label, ...(c.names !== undefined ? { names: c.names } : {}) })),
          onPick: (picked) => {
            writePicked([...pickedNow(), picked])
            focusGrip(picked)
          },
        })
      },
    })
    add.dataset.dirpickKey = 'add-field'
    body.append(add)
  }

  /**
   * 分段按钮恒带可见文字：分段的两个选项是**有名字的决定**（块卡/画廊、自动取图/不要封面），
   * 只画图标等于让用户靠 hover tip 猜（图标画形状、画不出语义与后果）。
   * 图标留作形状提示，文字承接决定本身——与显示段（跟随声明/自定义本视图）同一副形状。
   */
  private textIconBtn(label: string, icon: string, onClick: () => void, cls = '', focusKey?: string): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `ui-btn${cls ? ` ${cls}` : ''}`
    // 分段钮点击后整面重画：焦点按稳定键寻回同一颗（capturePanelFocus 认 dataset.focusKey）
    if (focusKey) b.dataset.focusKey = focusKey
    renderIcon(b, icon, 'circle-help', 'sm')
    b.append(document.createTextNode(label))
    b.addEventListener('click', onClick)
    return b
  }
}
