/**
 * **视图选项面板**（拥有者视图）：筛选 / 排序 / 分组 / 时间 / 路径 / 显示
 * 六个轴由 `ViewAxesPanel` 画，这里只提供写口与卡片形式那一节。
 *
 * 轴面板是唯一的渲染入口：派生栏的镜头面板也用它，所以「新加一个轴」
 * 不会只在拥有者这一面出现。
 */
import { t } from '../../core/infra/msg.ts'
import { sectionInfo } from '../../view/info.ts'
import { renderIcon } from '../../view/icons.ts'
import type { Source, ViewConfig, ViewOwnerRef, ViewRecord } from '../../core/index.ts'
import type { QueryNode } from '../../core/query/query.ts'
import type { QuickFilterAtom, QuickFilterCandidates } from '../../core/views/quick-filter.ts'
import { ViewAxesPanel } from './view-axes.ts'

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
  private readonly axes: ViewAxesPanel

  constructor(deps: ViewOptionsDeps) {
    this.deps = deps
    this.axes = new ViewAxesPanel({
      read: () => {
        const r = deps.read()
        return {
          source: r.source,
          view: r.view,
          filter: r.filter,
          ...(r.display !== undefined ? { display: r.display } : {}),
          ...(r.pathsHidden !== undefined ? { pathsHidden: r.pathsHidden } : {}),
          ...(r.pathsGrouped !== undefined ? { pathsGrouped: r.pathsGrouped } : {}),
        }
      },
      write: {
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
            mode: next.mode ?? 'month',
          })
        },
      },
      refresh: () => this.refresh(),
      fields: deps.fields,
      records: deps.records,
      filterCandidates: deps.filterCandidates,
      ...(deps.candidates ? { candidates: deps.candidates } : {}),
      atomLabel: deps.atomLabel,
      ...(deps.cardinalityOf ? { cardinalityOf: deps.cardinalityOf } : {}),
      ...(deps.displayDefaults ? { displayDefaults: deps.displayDefaults } : {}),
      ...(deps.openFilterTree ? { openFilterTree: deps.openFilterTree } : {}),
      ...(deps.onClose ? { onClose: deps.onClose } : {}),
      ...(deps.openChildProps ? { openChildProps: deps.openChildProps } : {}),
      ...(deps.owner.kind === 'block' ? { declarationBlockId: deps.owner.blockId } : {}),
    })
    this.root = this.axes.root
  }

  /** 现画全部 section（每次手势后由持有方重调；配置一律现读，不留快照） */
  render(): void {
    const { view } = this.deps.read()
    this.axes.render([{ before: 'display', render: () => this.renderCards(view) }])
  }

  private refresh(): void {
    this.render()
    this.deps.afterApply?.()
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
    // 这一段的语义解释退到段头 ⓘ：解释没有操作权，不占正文行的宽度
    if (tip) head.append(sectionInfo(tip))
    const body = document.createElement('div')
    body.className = 'vopt-body'
    box.append(head, body)
    this.root.append(box)
    return body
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
}
