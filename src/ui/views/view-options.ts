/**
 * **视图选项面板**（拥有者视图）：六个轴与卡片形式都由 `ViewAxesPanel` 画，
 * 这里只把 `ViewOptionsDeps` 适配成写口。
 *
 * 轴面板是唯一的渲染入口：派生栏的镜头面板也用它，所以「新加一个轴」
 * 不会只在拥有者这一面出现。
 */
import type { Source, ViewConfig, ViewOwnerRef, ViewRecord } from '../../core/index.ts'
import type { QueryNode } from '../../core/query/query.ts'
import type { QuickFilterAtom, QuickFilterCandidates } from '../../core/views/quick-filter.ts'
import { type OptionsPart, type ViewAxesRead, type ViewAxesWrite, ViewAxesPanel } from './view-axes.ts'
import type { OpenDirMenu } from '../chrome/dir-pick.ts'

export interface ViewOptionsDeps {
  /** 见 `ViewAxesDeps.part` */
  part?: OptionsPart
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
  fields: () => readonly {
    id: string
    label: string
    kind?: string
    format?: string
    count?: number
    total?: number
    names?: readonly string[]
  }[]
  /** 记录（分组候选的覆盖率分母） */
  records: () => readonly ViewRecord[]
  /** 未筛结果（快速筛选的候选：用它当候选源，「摘一颗一切回来」才有参照） */
  filterCandidates: () => readonly ViewRecord[]
  /** 已解析的候选（含属性/日期）；由装配层按库解析，组件只画 */
  candidates?: () => QuickFilterCandidates
  /** chip 的显示名（页按 id 现解析；标签原子本来就是名字） */
  atomLabel: (atom: QuickFilterAtom) => string
  /** 标签原子的标签色原值（`_color`）；缺省＝中性 token */
  atomColor?: (atom: QuickFilterAtom) => string | undefined
  /** 多值判据（分组候选的尾注；缺省只认 `_tags`） */
  cardinalityOf?: (propId: string) => 'one' | 'many'
  invoke: (name: string, args: Record<string, unknown>) => void
  /** 开放目录取值（排序/分组/日期列/封面列）：装配层开可搜索菜单 */
  openDirMenu: OpenDirMenu
  /** 「编辑默认」：声明层选择器（`_childProps` 写口不变；面板不自己画第二份） */
  openChildProps?: (blockId: string, trigger?: HTMLElement) => void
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

/**
 * **宿主面提供的那组事实**：读哪张视图、哪些记录、哪些字段、候选怎么解析。
 *
 * 这是宿主之间**允许不同**的部分（屏幕上的冻结结果 vs 抽屉里的现算结果）；
 * 轴的写口、面板装配与 section 组装只有 `ViewOptionsPanel` 一份。
 */
export interface ViewOptionsSurface {
  read: ViewOptionsDeps['read']
  fields: ViewOptionsDeps['fields']
  records: ViewOptionsDeps['records']
  filterCandidates: ViewOptionsDeps['filterCandidates']
  candidates?: ViewOptionsDeps['candidates']
  atomLabel: ViewOptionsDeps['atomLabel']
  atomColor?: ViewOptionsDeps['atomColor']
  cardinalityOf?: ViewOptionsDeps['cardinalityOf']
  displayDefaults?: ViewOptionsDeps['displayDefaults']
}

export interface ViewOptionsArgs {
  part?: OptionsPart
  owner: ViewOwnerRef
  viewId: () => string
  invoke: ViewOptionsDeps['invoke']
  openDirMenu: ViewOptionsDeps['openDirMenu']
  surface: ViewOptionsSurface
  openChildProps?: ViewOptionsDeps['openChildProps']
  openFilterTree?: ViewOptionsDeps['openFilterTree']
  afterApply?: ViewOptionsDeps['afterApply']
  onClose?: ViewOptionsDeps['onClose']
}

/** 视图轴读口（面板与菜单同一份）：默认大纲的成员顺序住在查询 spec 里，不是视图显示序 */
export function viewAxesReadOf(deps: Pick<ViewOptionsDeps, 'read'>): ViewAxesRead {
  const r = deps.read()
  const common = {
    filter: r.filter,
    ...(r.display !== undefined ? { display: r.display } : {}),
    ...(r.pathsHidden !== undefined ? { pathsHidden: r.pathsHidden } : {}),
    ...(r.pathsGrouped !== undefined ? { pathsGrouped: r.pathsGrouped } : {}),
  }
  if (r.view !== null) return { ...common, source: r.source, view: r.view }
  if (r.source.kind === 'query')
    return { ...common, source: r.source, view: null, memberSort: r.source.spec.sort ?? [] }
  if (r.source.kind === 'sql') return { ...common, source: r.source, view: { id: '', kind: 'table' } }
  return { ...common, source: r.source, view: null }
}

/** 视图轴写口（面板与菜单同一份）：所有写走命令面 */
export function viewAxesWriteOf(
  deps: Pick<ViewOptionsDeps, 'owner' | 'viewId' | 'invoke' | 'read'>,
): ViewAxesWrite {
  return {
    filter: (next) => {
      deps.invoke('core.view/set-filter', {
        owner: deps.owner,
        viewId: deps.viewId(),
        filter: next,
      })
    },
    sort: (next) => {
      deps.invoke('core.view/set-sort', { owner: deps.owner, viewId: deps.viewId(), sort: next })
    },
    memberSort: (next) => {
      const { source } = deps.read()
      if (source.kind !== 'query') return
      const spec = { ...source.spec }
      if (next.length > 0) spec.sort = next
      else delete spec.sort
      deps.invoke('core.query/set-spec', { owner: deps.owner, spec })
    },
    group: ({ groupBy, structure }) => {
      deps.invoke('core.view/set-group', {
        owner: deps.owner,
        viewId: deps.viewId(),
        groupBy,
        ...(structure ? { structure: true } : {}),
      })
    },
    display: (props) => {
      deps.invoke('core.view/set-display', { owner: deps.owner, viewId: deps.viewId(), props })
    },
    paths: (showPaths) => {
      deps.invoke('core.view/set-paths', { owner: deps.owner, showPaths })
    },
    time: (next) => {
      deps.invoke('core.view/set-calendar', {
        owner: deps.owner,
        viewId: deps.viewId(),
        dateBy: next.dateBy,
        endBy: next.endBy ?? null,
        pointBy: next.pointBy ?? null,
        mode: next.mode ?? 'month',
      })
    },
    cards: (patch) => {
      if (patch.preset !== undefined) {
        deps.invoke('core.view/set-cards-preset', {
          owner: deps.owner,
          viewId: deps.viewId(),
          preset: patch.preset,
        })
      }
      if (patch.columns !== undefined) {
        deps.invoke('core.view/set-cards-columns', {
          owner: deps.owner,
          viewId: deps.viewId(),
          columns: patch.columns,
        })
      }
      if (patch.groupDirection !== undefined) {
        deps.invoke('core.view/set-cards-group-direction', {
          owner: deps.owner,
          viewId: deps.viewId(),
          direction: patch.groupDirection,
        })
      }
      if (patch.masonry !== undefined) {
        deps.invoke('core.view/set-cards-masonry', {
          owner: deps.owner,
          viewId: deps.viewId(),
          enabled: patch.masonry,
        })
      }
      if (patch.cover !== undefined) {
        deps.invoke('core.view/set-cover', { owner: deps.owner, viewId: deps.viewId(), cover: patch.cover })
      }
      if (patch.coverProp !== undefined) {
        deps.invoke('core.view/set-cover-prop', {
          owner: deps.owner,
          viewId: deps.viewId(),
          propId: patch.coverProp,
        })
      }
      if (patch.coverRatio !== undefined) {
        deps.invoke('core.view/set-cover-ratio', {
          owner: deps.owner,
          viewId: deps.viewId(),
          ratio: patch.coverRatio,
        })
      }
      if (patch.title !== undefined) {
        deps.invoke('core.view/set-gallery-title', {
          owner: deps.owner,
          viewId: deps.viewId(),
          title: patch.title ? 'show' : 'hide',
        })
      }
    },
  }
}

export class ViewOptionsPanel {
  readonly root: HTMLElement
  readonly part: OptionsPart | undefined
  private readonly deps: ViewOptionsDeps
  private readonly axes: ViewAxesPanel
  /** 上次整面画的读数签名（不含显示白名单）与白名单签名：只有白名单变了就只刷显示段 */
  private renderedSig = ''
  private renderedDisplaySig = ''

  constructor(deps: ViewOptionsDeps) {
    this.deps = deps
    this.part = deps.part
    this.axes = new ViewAxesPanel({
      ...(deps.part ? { part: deps.part } : {}),
      read: () => viewAxesReadOf(deps),
      write: viewAxesWriteOf(deps),
      refresh: () => this.refresh(),
      openDirMenu: deps.openDirMenu,
      fields: deps.fields,
      records: deps.records,
      filterCandidates: deps.filterCandidates,
      ...(deps.candidates ? { candidates: deps.candidates } : {}),
      atomLabel: deps.atomLabel,
      ...(deps.atomColor ? { atomColor: deps.atomColor } : {}),
      ...(deps.cardinalityOf ? { cardinalityOf: deps.cardinalityOf } : {}),
      ...(deps.displayDefaults ? { displayDefaults: deps.displayDefaults } : {}),
      ...(deps.openFilterTree ? { openFilterTree: deps.openFilterTree } : {}),
      ...(deps.onClose ? { onClose: deps.onClose } : {}),
      ...(deps.openChildProps ? { openChildProps: deps.openChildProps } : {}),
      ...(deps.owner.kind === 'block' ? { declarationBlockId: deps.owner.blockId } : {}),
    })
    this.root = this.axes.root
  }

  /**
   * 现画全部 section（每次手势后由持有方重调；配置一律现读，不留快照）。
   *
   * ⚠️ 只有显示白名单变了这一种情况例外：整面重画会把筛选/排序几段一起拆建，
   * 面板闪一帧、焦点被抽回正文。那时只换「显示」段的盒子（其余段的读数没变）。
   */
  render(): void {
    const read = this.deps.read()
    const displaySig = JSON.stringify(read.display ?? null)
    const sig = JSON.stringify({
      // 自定义预览态只住在轴面板本地（不落盘），也要进签名：漏了它，点回「按声明显示」
      // 与当前签名相同会被早退，DOM 停在编辑态回不去
      displayEditing: this.axes.isDisplayEditing(),
      filter: read.filter,
      pathsHidden: read.pathsHidden ?? null,
      pathsGrouped: read.pathsGrouped ?? null,
      sourceKind: read.source.kind,
      memberSort: read.source.kind === 'query' ? (read.source.spec.sort ?? null) : null,
      view: read.view ? { ...read.view, displayProps: undefined } : null,
      // 候选字段的新鲜度也进签名：新定义出生/改名时读数签名没变，靠它兜底整面重画
      fields: (this.deps.fields?.() ?? []).map((f) => `${f.id}:${f.label}`),
    })
    if (this.renderedSig === sig && this.renderedDisplaySig !== '') {
      // 什么都没变：宿主同步又叫了一次也别动 DOM（整面重画＝面板闪一帧）
      if (this.renderedDisplaySig === displaySig) return
      this.renderedDisplaySig = displaySig
      this.axes.refreshDisplaySection()
      return
    }
    this.renderedSig = sig
    this.renderedDisplaySig = displaySig
    this.axes.render()
  }

  private refresh(): void {
    this.render()
    this.deps.afterApply?.()
  }
}


/**
 * **唯一装配点**：把「宿主面事实」拼成面板依赖。
 *
 * 身体透镜、块菜单浮层与抽屉视图页都走这一处；新加轴/新加回调只改这里，
 * 不在两个宿主里各拼一遍 deps。宿主差异（冻结记录 vs 现算记录）留在 surface。
 */
export function makeViewOptionsDeps(args: ViewOptionsArgs): ViewOptionsDeps {
  return {
    ...(args.part ? { part: args.part } : {}),
    owner: args.owner,
    viewId: args.viewId,
    invoke: args.invoke,
    openDirMenu: args.openDirMenu,
    read: args.surface.read,
    fields: args.surface.fields,
    records: args.surface.records,
    filterCandidates: args.surface.filterCandidates,
    ...(args.surface.candidates ? { candidates: args.surface.candidates } : {}),
    atomLabel: args.surface.atomLabel,
    ...(args.surface.atomColor ? { atomColor: args.surface.atomColor } : {}),
    ...(args.surface.cardinalityOf ? { cardinalityOf: args.surface.cardinalityOf } : {}),
    ...(args.surface.displayDefaults ? { displayDefaults: args.surface.displayDefaults } : {}),
    ...(args.openChildProps ? { openChildProps: args.openChildProps } : {}),
    ...(args.openFilterTree ? { openFilterTree: args.openFilterTree } : {}),
    ...(args.afterApply ? { afterApply: args.afterApply } : {}),
    ...(args.onClose ? { onClose: args.onClose } : {}),
  }
}

/** 面板构造的唯一入口（`new ViewOptionsPanel` 只在这里出现） */
export function createViewOptionsPanel(args: ViewOptionsArgs): ViewOptionsPanel {
  return new ViewOptionsPanel(makeViewOptionsDeps(args))
}
