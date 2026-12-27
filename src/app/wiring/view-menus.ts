/**
 * **视图 / 查询 / 配置菜单族**：「视图…」下拉（九件全部住这里）、露面块的指针菜单、
 * 条件树弹层（唯一一份）、视图选项四轴、切片构建器、外链输入框、标签与子块属性选择器、
 * 删除标签的确认。装配层经 spread 拿到 app 那九件；`openEmbedViewMenu`/`openSpecPopover`
 * 同时被编辑器事件表直接消费。
 *
 * 兄弟方法互相**直呼**（本片内的 function 声明）；panels 的三件（pickRef/pickTag/tagLabel）
 * 与 registry、pageDeps 都晚于本片装配——闭包运行期才解引用。
 */
import { pickAimed } from '../../ui/query/row-pick.ts'
import { collatorLocale } from '../../core/infra/locale.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import { QueryTree } from '../../ui/query/query-tree.ts'
import { createViewOptionsPanel } from '../../ui/views/view-options.ts'
import { renderLinkComposer, renderMathComposer, renderNamePrompt } from '../../ui/overlay/panels.ts'
import { openTagChoice } from '../../app/retrieval/name-choice.ts'
import { Layers, MENU_WIDTHS, type Row } from '../../ui/overlay/layers.ts'
import {
  refExpandMenuRows,
  REF_FOLLOW_ROW,
  REF_INHERIT_ROW,
} from '../../ui/block-ui/ref-expand.ts'
import { openDirMenu, openDirMenuAsChild } from '../../ui/chrome/dir-pick.ts'
import {
  blockLabel,
  canonicalNode,
  cardLayoutOf,
  childDisplayProps,
  choicesOf,
  childrenRecords,
  displayNameOf,
  enginePropDefs,
  evaluateQuerySpec,
  fieldCoverageOfForest,
  filterOfSpec,
  fieldTableOf,
  aliasesOf,
  hasList,
  hasViewOptions,
  isEmbedBlock,
  listTableOf,
  OUTLINE_VIEW,
  PAGE_COLUMN,
  refsInheritDisplay,
  COLOR_PROP,
  prop,
  propKindOf,
  propLabel,
  queryFieldsOf,
  quickFilterAtomId,
  quickFilterAtomText,
  quickFilterAtomIsUnder,
  embedRefOf,
  readViewSet,
  resolveEmbed,
  viewChoiceOf,
  resolveRows,
  sourceOfOwner,
  storedKindsFor,
  TAGS_COLUMN,
  defaultDisplayPropsFor,
  viewNameOf,
  VIEW_KIND_ICON,
  viewQuickFilterCandidates,
  type CtxKeys,
  type Block,
  type FieldCoverage,
  type QueryNode,
  type QuickFilterCandidates,
  type QuerySpec,
  type ViewOwnerRef,
  systemFieldChoices,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { isSqlQuerySpec } from '../../core/query/sql.ts'
import { isClickTrigger, readAutomation, withBranchWhen, type AutomationDef, type EventTrigger } from '../../core/automation/automation.ts'
import { isParentSlotTrigger, topUpOf, triggerQueryFromWhen, validateTriggerQuery, withUp } from '../../core/automation/trigger-query.ts'
import type { App, ViewOptionsMount } from '../../core/infra/ports.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { OwnerStore } from '../../app/wiring/owners.ts'
import type { setupPanels } from '../../app/wiring/panels.ts'

export interface ViewMenusDeps {
  ws: import('../../core/infra/workspace.ts').Workspace
  blocks: import('../../core/model/store.ts').BlockStore
  kb: MemoryKb
  kbGet: (id: string) => Block | undefined
  owners: OwnerStore
  layers: Layers
  uiCtx: () => CtxKeys
  getEd: () => BlockEditor
  getRegistry: () => import('../../core/commands/index.ts').Registry
  /** 面板晚于本片装配：候选选择器与显示名三件走闭包 */
  getPanels: () => Pick<ReturnType<typeof setupPanels>, 'pickRefValue' | 'pickTagValue' | 'tagLabel'>
  getApp: () => App
  toast: App['toast']
  /** 短 id（uuidv7 尾段）：装配层唯一一份 */
  shortId: (id: string) => string
  blockName: (b: Block) => string
}

export function setupViewMenus(deps: ViewMenusDeps) {
  const { ws, blocks, kb, kbGet, owners, layers, uiCtx, getEd, getRegistry, getPanels, getApp, toast, shortId } = deps

/**
 * **露面的「视图…」菜单**：编辑的是**这一次露面的看法选择**（引用块的 `_look`），不是源块的配置。
 *
 * 三格直译 `core/embed.ts` 的三个取值：
 *   · **跟随源**（`''`）—— 源换默认看法，这里跟着换；菜单上写明「当前：表格」，
 *     否则它和「固定为大纲」在界面上分不出差别；
 *   · **固定为大纲**（`'outline'`）—— 源换看法时这一处不变；
 *   · **源上的某张命名视图**（视图 id）—— 要「这一次特别一点」就建一张命名视图并指过去。
 *
 * ⚠️ 露面块**没有自己的 `_views`**：写进它身上没有任何读路径会看到（`isViewRoot` 排除露面块），
 *    那就是「点了没生效」。所以同一个「视图…」入口在露面块上必须走这里。
 */
function openEmbedViewMenu(host: Block): void {
  const model = embedViewMenuModel(host)
  if (!model) return
  layers.openMenu({
    rows: model.rows,
    anchor: () => (getEd().blockEl(host.id)?.getBoundingClientRect() ?? null),
    width: MENU_WIDTHS.compact,
    title: t('menu.label.views'),
    searchable: false,
    onPick: (row) => model.pick(row),
  })
}

/**
 * 露面「看法」的行与落点（唯一一份）：右键菜单把它挂成级联子层，块菜单打开时也用它。
 * `anchor` 只有「在源上新建视图…」之后的那张菜单需要，由 `openViewMenu` 自己算。
 */
function embedViewMenuModel(host: Block): { rows: Row[]; pick: (row: Row) => void } | null {
  const ref = embedRefOf(host)
  if (!ref) return null
  const res = resolveEmbed(host, (id) => blocks.find(id))
  if (res.status !== 'ok') return null
  const target = res.target
  const data = owners.read({ kind: 'block', blockId: target.id })
  const active = data ? readViewSet(data).active : null
  const curLabel = active ? viewNameOf(active, (k) => t(`ui.view.kind.${k}`)) : t('ui.view.outline')
  const rows: Row[] = [
    {
      id: 'embed/follow',
      label: t('ui.embed.followSource', { name: curLabel }),
      icon: 'lucide:link',
      ...(ref.view === '' ? { selected: true } : {}),
    },
    {
      id: 'embed/outline',
      label: t('ui.embed.pinOutline'),
      icon: 'lucide:list',
      ...(ref.view === OUTLINE_VIEW ? { selected: true } : {}),
    },
  ]
  for (const v of data?.views ?? []) {
    rows.push({
      id: `embed/view/${v.id}`,
      label: viewNameOf(v, (k) => t(`ui.view.kind.${k}`)),
      icon: VIEW_KIND_ICON[v.kind],
      group: 'embed/views',
      ...(ref.view === v.id ? { selected: true } : {}),
    })
  }
  rows.push({ id: 'embed/new', label: t('ui.embed.newView'), icon: 'lucide:plus', group: 'embed/9-new' })
  rows.push({ id: 'embed/open', label: t('ui.embed.openSource'), icon: 'lucide:external-link', group: 'embed/9-new' })
  return {
    rows,
    pick: (row) => {
      const id = String(row.id)
      if (id === 'embed/follow') void getRegistry().invoke('core.embed/set-view', { blockId: host.id, view: '' }, 'menu')
      else if (id === 'embed/outline') void getRegistry().invoke('core.embed/set-view', { blockId: host.id, view: OUTLINE_VIEW }, 'menu')
      else if (id.startsWith('embed/view/'))
        void getRegistry().invoke('core.embed/set-view', { blockId: host.id, view: id.slice('embed/view/'.length) }, 'menu')
      // 「在源上新建视图…」打开的是**源**的那一份菜单：建完它会成为源的默认看法，
      // 跟随态的露面当场跟着换；要钉住就再从本菜单选一次（一张视图只有一份配置）。
      else if (id === 'embed/new') openViewMenu({ kind: 'block', blockId: target.id })
      else if (id === 'embed/open') void getRegistry().invoke('core.block/focus-block', { blockId: target.id }, 'menu')
    },
  }
}

/**
 * **条件树弹层**（唯一一份）：基础条件（`core.query/set-spec`）与
 * 视图切片（`core.view/set-filter`）共用同一台组件，只是 `spec` 的来源与落点不同。
 */
function openSpecPopover(opts: {
  owner: ViewOwnerRef
  anchor: (() => DOMRect | null) | null
  spec: () => QuerySpec
  showOptions?: boolean
  /** 结果就在浮层旁边：改了就生效（`QueryTreeDeps.live`），浮层不随每次写入关掉 */
  live?: boolean
  /** `$self` 的主语：查询宿主（缺省）／被数的候选块（汇总条件） */
  subject?: 'host' | 'candidate'
  onApply: (spec: QuerySpec) => void
  /**
   * 这批结果的覆盖率（字段下拉按它排序；不给／批次为空＝全量平铺，现状）。
   * `batch` 是条件树草稿里**已圈出的那批块**（未完成行已摘掉）——覆盖率跟草稿走，
   * 不跟已存储的 spec：弹层树点「应用」才落，跟存储值会让刚加的行参与不了收窄。
   */
  coverage?: (batch: QuerySpec) => FieldCoverage | undefined
  /**
   * 树上方的一句只读说明（派生栏用它写「基条件：…（只读，改不掉）」）。
   * 不是标题：标题属于「这一份条件是什么」，这句属于「树外那层是什么」。
   */
  note?: string
  onClose?: () => void
}): void {
  const hostId =
    opts.owner.kind === 'block'
      ? opts.owner.blockId
      : opts.owner.host.kind === 'block'
        ? opts.owner.host.blockId
        : ''
  const hostBlock = hostId === '' ? undefined : kb.get(hostId)
  let tree: QueryTree | null = null
  layers.openPopover((box) => {
    tree = new QueryTree(box, {
      spec: opts.spec,
      ...(opts.note ? { note: opts.note } : {}),
      ...(opts.subject ? { subject: opts.subject } : {}),
      // 条件树的字段候选只有一份（`core/query-fields.ts`）：属性定义 ＋ 有值控件的系统槽；
      // 有覆盖率时按「这批结果里真有值的栏」排前（与分组下拉同一条原则）
      fields: (batch) => queryFieldsOf(kb.roots(), batch ? opts.coverage?.(batch) : undefined),
      openDirMenu: (o) => openDirMenu(layers, o),
      /**
       * `select` 的选项：**定义块的直接子块，全量、排除软删**。
       * 不按某一块的可选范围收窄（`choicesForDef`）—— 查询是跨块的，
       * 同一个属性在不同块上「此刻能选什么」可以不一样。
       * `_tags` 不是定义：它按标签归属分组时的「选项」＝ 全部标签块（组名用显示名）。
       */
      choices: (propId) => {
        if (propId === '_tags')
          return kb.tags().map((t) => ({ id: t.id, label: blockLabel(t, kbGet), names: aliasesOf(t) }))
        // 系统槽的选项域来自字段声明（`_callout` 的动态词表、`_lang` 的静态表、`_type` 的类型注册表）
        const system = systemFieldChoices(propId, kbGet)
        if (system !== undefined) return system
        const def = kb.get(propId)
        if (!def || propKindOf(def) !== 'select') return []
        return choicesOf(def).map((c) => ({ id: c.id, label: c.label }))
      },
      ...(hostBlock ? { owner: hostBlock } : {}),
      pickRef: (b, propId, current, onPick, rect, trigger, opts) => getPanels().pickRefValue(b, propId, current, onPick, rect, trigger, opts),
      pickTag: getPanels().pickTagValue,
      tagLabel: getPanels().tagLabel,
      // 标签维度的二级名单：与全库标签同源（别名进搜索名），不只当前结果里现成的那些
      allTags: () => kb.tags().map((b) => ({ id: b.id, label: blockLabel(b, kbGet), names: aliasesOf(b) })),
      targetColor: (id) => {
        const b = kb.get(id)
        return b ? prop<string>(b, COLOR_PROP) : undefined
      },
      refLabel: (targetId) => {
        const target = kb.get(targetId)
        return target ? blockLabel(target, kbGet) : t('ui.props.refMissing', { id: shortId(targetId) })
      },
      apply: opts.onApply,
      ...(opts.live ? { live: true } : {}),
      close: () => layers.closePopover(),
      inline: false,
      ...(opts.showOptions === false ? { showOptions: false } : {}),
    })
    tree.render(true)
    // 条件树里会开引用/标签选择器（菜单）：树是宿主面，菜单开在它上面，不能把树拆掉
  }, opts.anchor, () => {
    tree?.flush()
    opts.onClose?.()
  }, undefined, 'below', { hostsMenus: true })
}


function openViewMenu(
  owner: ViewOwnerRef,
  dropdownAnchor?: DOMRect | null,
  trigger?: HTMLElement,
  opts?: { hideOptions?: boolean },
): void {
  /**
   * **引用块不拥有视图配置**：它只有一格看法选择（`_look`），目标在正文里。
   * 同一个「视图…」入口在露面块上编辑的是**那根指针**（跟随源／大纲／源的命名视图）——
   * 写它的 `_views` 不会被任何读路径看到（`isViewRoot` 排除露面块），那就是「点了没生效」。
   */
  if (owner.kind === 'block') {
    const embed = blocks.find(owner.blockId)
    if (embed && isEmbedBlock(embed)) {
      openEmbedViewMenu(embed)
      return
    }
  }
  const model = viewMenuModel(owner, opts)
  if (!model) return
  const anchor =
    dropdownAnchor ??
    (owner.kind === 'block' ? (getEd().blockEl(owner.blockId)?.getBoundingClientRect() ?? null) : null)
  layers.openMenu({
    rows: model.rows,
    anchor,
    // 同一颗「当前看法」按钮再点一次＝收起（toggle）；块菜单那条入口没有元素，退回先关再开
    ...(trigger ? { trigger } : {}),
    width: MENU_WIDTHS.compact,
    title: t('menu.label.views'),
    searchable: false,
    onPick: (row) => model.pick(row),
  })
}

/**
 * **视图菜单的行与落点（唯一一份）**：块菜单把它挂成级联子层，抬头那颗「当前看法」
 * 按钮打开时也用同一份——行是「这一块此刻有哪几张视图 ＋ 能建哪几种」的现算结果，
 * 抄第二份就会在换看法/加视图那天分叉。
 */
function viewMenuModel(
  owner: ViewOwnerRef,
  opts?: { hideOptions?: boolean },
): { rows: Row[]; pick: (row: Row) => void } | null {
  const data = owners.read(owner)
  if (!data) return null
  const host = owner.kind === 'block' ? blocks.find(owner.blockId) : undefined
  const source = sourceOfOwner(owner, data, host)
  const active = readViewSet(data).active
  const choice = viewChoiceOf(data)
  const rows: Row[] = [
    {
      id: 'view//default',
      label: t('ui.view.defaultView'),
      icon: 'lucide:list',
      ...(choice === '' ? { selected: true } : {}),
    },
    {
      id: 'view//outline',
      label: t('ui.view.outlineTree'),
      icon: 'lucide:list-tree',
      ...(choice === OUTLINE_VIEW ? { selected: true } : {}),
    },
  ]
  for (const v of data.views) {
    // 卡片的图标画「它现在长什么样」：网格／看板列；页签画它的方向
    const cardLayout = v.kind === 'cards' ? cardLayoutOf(v) : ''
    rows.push({
      id: `view//${v.id}`,
      label: viewNameOf(v, (k) => t(`ui.view.kind.${k}`)),
      icon:
        v.kind === 'list-table'
          ? 'lucide:table-properties'
          : v.kind === 'cards'
            ? v.cards?.preset === 'gallery'
              ? 'lucide:image'
              : cardLayout === 'columns'
                ? 'lucide:columns-3'
                : 'lucide:layout-grid'
            : v.kind === 'tabs'
              ? v.tabs?.direction === 'vertical'
                ? 'lucide:panel-left'
                : 'lucide:panel-top'
              : VIEW_KIND_ICON[v.kind],
      ...(v.filter ? { hint: t('ui.view.slice') } : {}),
      ...(active?.id === v.id ? { selected: true } : {}),
    })
  }
  /**
   * **当前视图的管理**：改名／切片／删除都住在这份菜单里。
   *
   * 不另造一个「视图设置」面板：这三件事都是那一张视图的配置，
   * 用户已经在「视图…」里看见了它，入口就该在同一处。
   */
  if (active) {
    /**
     * **页签的方向**：横向（缺省）／纵向。纯渲染差异 ⇒ 配置位，
     * 不是两种看法；这一组只对页签视图出现。
     */
    if (active.kind === 'tabs') {
      const current = active.tabs?.direction === 'vertical' ? 'vertical' : 'horizontal'
      for (const [value, label, icon] of [
        ['horizontal', t('ui.tabs.direction.h'), 'lucide:panel-top'],
        ['vertical', t('ui.tabs.direction.v'), 'lucide:panel-left'],
      ] as const) {
        rows.push({
          id: `view/tabs-dir/${value}`,
          label,
          icon,
          group: 'view/6-layout',
          ...(current === value ? { selected: true } : {}),
        })
      }
    }
    if (active.kind === 'columns' && active.columns) {
      rows.push({ id: 'view/columns-equal', label: t('ui.columns.equal'), icon: 'lucide:columns-2', group: 'view/6-layout' })
    }
    /** 导图的铺开方向：双侧／单侧向右。纯渲染差异 ⇒ 配置位，与页签方向同一组 */
    if (active.kind === 'mindmap') {
      const current = active.mindmap?.direction === 'right' ? 'right' : 'both'
      for (const [value, label, icon] of [
        ['both', t('ui.mindmap.dir.both'), 'lucide:git-fork'],
        ['right', t('ui.mindmap.dir.right'), 'lucide:list-tree'],
      ] as const) {
        rows.push({
          id: `view/mindmap-dir/${value}`,
          label,
          icon,
          group: 'view/6-layout',
          ...(current === value ? { selected: true } : {}),
        })
      }
    }
    // 这张看法一个轴都没有（导图／页签／查询的平表）⇒ 不给入口：点开只有一张空面板
    if (!opts?.hideOptions && hasViewOptions(source, active?.kind ?? 'outline')) {
      rows.push({
        id: 'view/options',
        label: t('ui.view.options'),
        icon: 'lucide:sliders-horizontal',
        group: 'view/7-manage',
      })
    }
    rows.push({ id: 'view/rename', label: t('ui.view.rename'), icon: 'lucide:pencil', group: 'view/7-manage' })
    if (source.kind === 'query') {
      rows.push({
        id: 'view/slice',
        label: active.filter ? t('ui.view.sliceEdit') : t('ui.view.sliceAdd'),
        icon: 'lucide:filter',
        group: 'view/7-manage',
      })
      if (active.filter) {
        rows.push({ id: 'view/slice-clear', label: t('ui.view.sliceClear'), icon: 'lucide:filter-x', group: 'view/7-manage' })
      }
    }
    rows.push({ id: 'view/remove', label: t('ui.view.remove'), icon: 'lucide:trash-2', group: 'view/7-manage' })
  }
  /**
   * **结构映射表的排序**：第一行就是表头（容器的直接子块），所以排序入口按**列**列出来，
   * 名字取那一块的显示名。排序只改显示序（行＝每列各取第 j 项的位置元组），
   * `children` 顺序一个字节不动。
   */
  if (active?.kind === 'list-table' && source.kind === 'children') {
    const table = listTableOf(source.blockId, kb)
    const cur = active.listTable?.sort
    table.columns.forEach((col, i) => {
      const on = cur?.col === i ? cur.dir : ''
      const name = displayNameOf(col).trim()
      rows.push({
        id: `view/sort/${i}/${on}`,
        label:
          name === ''
            ? t('ui.view.sortByColumnN', { n: String(i + 1) })
            : t('ui.view.sortByColumn', { name }),
        icon: 'lucide:arrow-up-down',
        group: 'view/8-sort',
        ...(on ? { keyHint: on === 'desc' ? t('ui.view.sortDesc') : t('ui.view.sortAsc') } : {}),
      })
    })
  }
  /**
   * **能建哪几种**（表只有 `STORED_KINDS_BY_SOURCE` 一张）：
   * 查询源没有结构映射表与导图 —— 命中集合不是树，没有「第 k 个孩子」可对齐。
   */
  for (const kind of storedKindsFor(source)) {
    rows.push({
      id: `view/add/${kind}`,
      // 建的行一律「新建 X」：裸 kind 名读起来像「切过去」，点下去却是建——
      // 重复视图就是这么攒出来的。上方「已有视图」各叫各的名字（建时就给了默认名）。
      label:
        kind === 'table'
          ? t('ui.view.addTable')
          : kind === 'list-table'
            ? t('ui.view.addListTable')
            : t('ui.view.addKind', { kind: t(`ui.view.kind.${kind}` as 'ui.view.kind.table') }),
      icon: VIEW_KIND_ICON[kind],
      group: 'view/9-add',
    })
  }
  /**
   * **画廊不是新 kind**：同一张卡片看法换卡面。入口只在视图选项的「卡片」段里，
   * 不在「添加视图」菜单再开一条预设——那会让「卡片／画廊是两种东西」的印象回来。
   */
  /** 子层的落点：改名提示与切片树要贴着这一块／这一次光标开 */
  const anchor = (): DOMRect | null =>
    owner.kind === 'block'
      ? (getEd().blockEl(owner.blockId)?.getBoundingClientRect() ?? null)
      : getEd().caretRect()
  return {
    rows,
    pick: (row) => {
      const id = String(row.id)
      // 两项分开：「默认」清掉 `_activeView`（导图节点恢复拆分支）；「大纲（子树）」写显式指针。
      if (id === 'view//default') void getRegistry().invoke('core.view/set-active', { owner, viewId: '' }, 'menu')
      else if (id === 'view//outline') void getRegistry().invoke('core.view/set-active', { owner, viewId: OUTLINE_VIEW }, 'menu')
      else if (id.startsWith('view//')) void getRegistry().invoke('core.view/set-active', { owner, viewId: id.slice('view//'.length) }, 'menu')
      else if (id.startsWith('view/sort/')) {
        const [, , col, dir] = id.split('/')
        // 升 → 降 → 取消（与平表表头同一套三次点击）
        const next = dir === '' ? 'asc' : dir === 'asc' ? 'desc' : ''
        void getRegistry().invoke('core.view/set-sort', { owner, viewId: active?.id ?? '', by: col, dir: next }, 'menu')
      } else if (id.startsWith('view/tabs-dir/') && active) {
        void getRegistry().invoke(
          'core.view/set-tabs-direction',
          { owner, viewId: active.id, direction: id.slice('view/tabs-dir/'.length) },
          'menu',
        )
      } else if (id === 'view/columns-equal' && active) {
        void getRegistry().invoke('core.view/set-column-widths', { owner, viewId: active.id, widths: null }, 'menu')
      } else if (id.startsWith('view/mindmap-dir/') && active) {
        void getRegistry().invoke(
          'core.view/set-mindmap-direction',
          { owner, viewId: active.id, direction: id.slice('view/mindmap-dir/'.length) },
          'menu',
        )
      } else if (id === 'view/options') {
        showViewOptions(owner)
      } else if (id === 'view/rename' && active) {
        // 名字是这一张视图的配置：就在同一份菜单里改，走命令面落盘／可撤销
        layers.openPopover(
          (box) =>
            renderNamePrompt(box, {
              title: t('ui.view.renameTitle'),
              value: active.name ?? '',
              placeholder: t('ui.view.renamePlaceholder'),
              submitText: t('ui.view.renameApply'),
              cancelText: t('ui.view.renameCancel'),
              onSubmit: (name) => {
                layers.closePopover()
                void getRegistry().invoke('core.view/rename', { owner, name }, 'menu')
              },
              onCancel: () => layers.closePopover(),
            }),
          anchor,
        )
      } else if (id === 'view/slice' && active) {
        openViewSlice(owner, active.id, anchor)
      } else if (id === 'view/slice-clear' && active) {
        void getRegistry().invoke('core.view/set-filter', { owner, viewId: active.id, filter: null }, 'menu')
      } else if (id === 'view/remove' && active) {
        void getRegistry().invoke('core.view/remove', { owner, viewId: active.id }, 'menu')
      } else if (id.startsWith('view/add/')) void getRegistry().invoke('core.view/add', { owner, kind: id.slice('view/add/'.length) }, 'menu')
    },
  }
}

  /**
   * **派生栏（引用／成员／同类／提及）的看法下拉**。
   *
   * 与自定义查询的「视图…」同壳（同一台浮层、同一颗按钮的形状），但**没有**新建／
   * 改名／切片：派生栏是只读关系视图，没有 `_views` 可以写，看法只是设备状态的一格。
   * 候选吃 core 的 `DERIVED_VIEW_KINDS`（兼容集与 query 源同一张表）——菜单另写一份
   * 清单，迟早会在 core 加看法的那天漏掉一格。
   */
  /**
   * **切片构建器**：与「视图… → 编辑切片…」同一台浮层（抬头切片 chip 也走这里）。
   *
   * 切片没有「默认看法」那一份配置：`spec` 每次现读，视图被删了就退回空树；
   * 点「应用」才写一次，空树收成 `null` ⇒ `withFilter` 删键。
   */
  /**
   * **视图选项**（四轴一个面）：块菜单入口落在浮层里（默认大纲没有抬头可挂），
   * 抬头的「选项」按钮与这里共用同一台组件——一个轴在两个落点里说法必须一致。
   *
   * 抽屉把同一台面板挂进自己的 tab：浮层/抽屉只是宿主不同，配置读写与候选来源只有这一份。
   */
  function mountViewOptions(
    owner: ViewOwnerRef,
    host: HTMLElement,
    layering?: { asChild?: boolean },
  ): ViewOptionsMount {
    const block = owner.kind === 'block' ? blocks.find(owner.blockId) : undefined
    const readSource = () => {
      const d = owners.read(owner)
      if (!d) return { view: null, source: { kind: 'children', blockId: '' } as const, filter: null, display: undefined }
      const view = readViewSet(d).active
      return {
        view,
        source: sourceOfOwner(owner, d, block ?? undefined),
        filter: view ? (view.filter ?? null) : (d.defaultFilter ?? null),
        display: view ? view.displayProps : d.defaultDisplayProps,
        // 行首路径只有默认大纲有面（命名视图没有大纲）；缺省显示，false 才落笔。
        // 分段同层：`_defaultGroup` 只认「所在页」，别的键对大纲不生效
        pathsHidden: view ? false : d.defaultShowPaths === false,
        pathsGrouped: view ? false : d.defaultGroup === PAGE_COLUMN,
      }
    }
    const records = () => {
      const src = readSource().source
      if (src.kind !== 'children') return []
      return childrenRecords(src.blockId, kb)
    }
    /** 筛选候选与字段覆盖率共用同一批：children 现读子块；query 现算 spec（各答各的问法） */
    const candidateRecords = () => {
      const src = readSource().source
      if (src.kind !== 'query') return records()
      return resolveRows(evaluateQuerySpec(src.spec, kb, {}), kb)
    }
    const fields = () => queryFieldsOf(kb.roots(), fieldCoverageOfForest(kb.roots(), candidateRecords()))
    let candidateCache: QuickFilterCandidates | null = null
    const chips = (): QuickFilterCandidates =>
      (candidateCache ??= viewQuickFilterCandidates(candidateRecords(), {
        table: kb.fieldTableOf?.() ?? fieldTableOf(kb.roots()),
        fields: fields(),
        labelOfId: (id) => {
          const b = kb.get(id)
          return b ? blockLabel(b, kbGet) : ''
        },
        namesOfId: (id) => {
          const b = kb.get(id)
          return b ? aliasesOf(b) : []
        },
      }))
    const panel = createViewOptionsPanel({
      owner,
      viewId: () => readViewSet(owners.read(owner) ?? { views: [] }).active?.id ?? '',
      invoke: (name, args) => void getRegistry().invoke(name, args, 'menu'),
      openDirMenu: (o) =>
        layering?.asChild ? openDirMenuAsChild(layers, o) : openDirMenu(layers, o),
      surface: {
        read: readSource,
        fields,
        records,
        filterCandidates: candidateRecords,
        candidates: () => chips(),
        atomLabel: (atom) => {
          const typed = quickFilterAtomText(atom)
          if (typed !== null) return t('ui.filter.textWord', { q: typed })
          const b = kb.get(quickFilterAtomId(atom))
          const label = b ? blockLabel(b, kbGet) : t('ui.page.untitled')
          return quickFilterAtomIsUnder(atom) ? `${label} ${t('ui.filter.underSuffix')}` : label
        },
        atomColor: (atom) => {
          const b = kb.get(quickFilterAtomId(atom))
          return b ? prop<string>(b, COLOR_PROP) : undefined
        },
        cardinalityOf: (id) => fields().find((f) => f.id === id)?.cardinality ?? 'one',
        // 自定义编辑态的预选基线（与抬头选项面板同一口径）：表格＝计算列；rich＝有值的键
        displayDefaults: () => {
          const { view, source } = readSource()
          if (view?.kind === 'table') return defaultDisplayPropsFor(source, kb)
          const keys = new Set<string>()
          for (const r of records()) {
            for (const [k, val] of Object.entries(r.values)) {
              if (val !== undefined && val !== null && val !== '' && !(Array.isArray(val) && val.length === 0)) keys.add(k)
            }
            if (r.tags.length > 0) keys.add(TAGS_COLUMN)
          }
          return [...keys]
        },
      },
      ...(owner.kind === 'block' ? { openChildProps: (blockId: string, trigger?: HTMLElement) => showChildPropsPicker(blockId, trigger) } : {}),
      openFilterTree: (trigger: HTMLElement) => {
        layers.closePopover()
        openViewSlice(owner, readViewSet(owners.read(owner) ?? { views: [] }).active?.id ?? '', () =>
          trigger.isConnected ? trigger.getBoundingClientRect() : null,
        )
      },
    })
    host.append(panel.root)
    panel.render()
    return { render: () => panel.render(), dispose: () => panel.root.remove() }
  }

  function showViewOptions(owner: ViewOwnerRef): void {
    if (!owners.read(owner)) return
    const anchor = (): DOMRect | null =>
      owner.kind === 'block' ? (getEd().blockEl(owner.blockId)?.getBoundingClientRect() ?? null) : getEd().caretRect()
    // 宿主面：面板里的目录格（排序/分组/日期列/封面列）要开菜单住在面板之上，不拆面板
    layers.openPopover((box) => {
      mountViewOptions(owner, box)
    }, anchor, undefined, undefined, 'below', { hostsMenus: true })
  }

  /**
   * **视图选项作为右键菜单的二级层**（同一台轴面板，换一个宿主）。
   *
   * 面板是按「宿主给一块 DOM」写的（浮层／抽屉／这里），装配与写口只有一份；
   * 这里只是把它挂进菜单栈的表单层：Esc 退一层、父菜单不销毁。
   *
   * 面板里的目录选择（排序键／分组键／封面列）走 `asChild`：它们是这一层的取值控件，
   * 选完回到表单，而不是重开一次视图选项（目录菜单走根菜单会把整条级联拆掉）。
   */
  function openViewOptionsChild(owner: ViewOwnerRef): void {
    if (!owners.read(owner)) return
    layers.openChildForm({
      title: t('ui.view.options'),
      render: (host) => {
        mountViewOptions(owner, host, { asChild: true })
      },
    })
  }

  /**
   * **把块菜单里的「视图」「视图选项」两行改写成级联子层**。
   *
   * 行仍是绑定表产出的（分组、顺序、`when` 一条没动），这里只给它们挂下一层：
   *   · 视图：子层就是用同一颗抬头按钮会打开的那份行（`viewMenuModel`）；露面块用它自己的
   *     指针菜单（改的是这一次露面，不是源）；
   *   · 视图选项：表单子层，宿主同一台轴面板。
   *
   * 只认行上带得到 `blockId` 的（`showMenu` 已按 target 戳过）；`appearance-views`
   * 那一行由调用方把 `args.blockId` 设成**露面壳**，否则会去查源块。
   */
  function decorateBlockViewRows(rows: Row[]): Row[] {
    return rows.flatMap((r) => {
      const args = r.args !== null && typeof r.args === 'object' ? (r.args as Record<string, unknown>) : {}
      const blockId = typeof args.blockId === 'string' ? args.blockId : ''
      if (blockId === '') return [r]
      if (r.command === 'core.view/menu' || r.id === 'appearance-views') {
        const b = blocks.find(blockId)
        const model = b && isEmbedBlock(b) ? embedViewMenuModel(b) : viewMenuModel({ kind: 'block', blockId }, { hideOptions: true })
        if (!model) return [r]
        return [
          {
            ...r,
            children: model.rows.map((row) => ({ ...row, onActivate: (picked: Row) => model.pick(picked) })),
          },
        ]
      }
      if (r.command === 'core.view/options') {
        // 没有可配的轴就不摆这一行：导图这类看法的选项面板是空的
        const owner = { kind: 'block' as const, blockId }
        const data = owners.read(owner)
        const host = blocks.find(blockId)
        const source = data ? sourceOfOwner(owner, data, host) : null
        const active = data ? readViewSet(data).active : null
        if (!source || !hasViewOptions(source, active?.kind ?? 'outline')) return []
        return [
          {
            ...r,
            keepOpen: true,
            opensChild: true,
            // 悬停即开表单子层，与「视图」行的静态子菜单同一条路；开层只是挂面板、无别的副作用
            hoverOpensChild: true,
            onActivate: () => openViewOptionsChild(owner),
          },
        ]
      }
      return [r]
    })
  }

function openViewSlice(owner: ViewOwnerRef, viewId: string, sliceAnchor?: (() => DOMRect | null) | null): void {
  openSpecPopover({
    owner,
    anchor: sliceAnchor ?? null,
    /**
     * 切片住在哪：命名视图 ⇒ 它的 `filter`；默认看法（`''`）⇒ 拥有者的
     * `defaultFilter`。两处同一件事，判据是「此刻激活的是哪张视图」。
     */
    spec: () => ({
      where:
        viewId === ''
          ? (owners.read(owner)?.defaultFilter ?? { any: [] })
          : (owners.read(owner)?.views.find((v) => v.id === viewId)?.filter ?? { any: [] }),
    }),
    /**
     * 覆盖率分母＝这个拥有者显示的那批块（children 现读；query 现算）。
     * ⚠️ **不收草稿批次**：切片编辑的是筛选，批次按 187 D4 同款口径——筛选生效后不缩，
     * 否则摘掉一颗条件、字段下拉的覆盖率跟着变。
     */
    coverage: (_batch) => {
      const d = owners.read(owner)
      if (!d) return undefined
      const src = sourceOfOwner(owner, d, owner.kind === 'block' ? (blocks.find(owner.blockId) ?? undefined) : undefined)
      const records =
        src.kind === 'children'
          ? childrenRecords(src.blockId, kb)
          : src.kind === 'query'
            ? resolveRows(evaluateQuerySpec(src.spec, kb, {}), kb)
            : []
      return fieldCoverageOfForest(kb.roots(), records)
    },
    showOptions: false,
    live: true,
    onApply: (spec) => {
      void getRegistry().invoke('core.view/set-filter', { owner, viewId, filter: filterOfSpec(spec) }, 'menu')
    },
  })
}

  /**
   * **条件树（弹层版）**：内联树之外的第二个入口（命令面／投影窗口）。
   *
   * 它和正文里那棵树是**同一个组件**，不是第二套表单：同样改了就生效。
   */
function openQueryBuilder(owner: ViewOwnerRef): void {
  const data = owners.read(owner)
  if (!data?.query || isSqlQuerySpec(data.query)) {
    toast(t('ui.query.noSpec'), 'warn')
    return
  }
  const anchor = (): DOMRect | null =>
    owner.kind === 'block' ? (getEd().blockEl(owner.blockId)?.getBoundingClientRect() ?? null) : getEd().caretRect()
  openSpecPopover({
    owner,
    anchor,
    spec: () => {
      const q = owners.read(owner)?.query
      return q && !isSqlQuerySpec(q) ? q : { where: { any: [] } }
    },
    /** 覆盖率分母＝草稿已圈出的那批块（树递过来；一条完整的都没有 ⇒ undefined ⇒ 全量） */
    coverage: (batch) => fieldCoverageOfForest(kb.roots(), resolveRows(evaluateQuerySpec(batch, kb, {}), kb)),
    onApply: (spec) => {
      void getRegistry().invoke('core.query/set-spec', { owner, spec }, 'builder')
    },
    live: true,
  })
}

  /**
   * **插入外链的输入框**（斜杠菜单／块菜单 ⇒ 命令不带 `url` ⇒ 走这里）。
   *
   * 与「选图片」同一条理由：要跟用户要**一句话**，而命令 handler 不许碰 DOM。
   */
function showLinkComposer(): void {
  const ed = getEd()
  const at = ed.readSel() ?? ed.sel
  layers.openPopover(
    (host) =>
      renderLinkComposer(host, {
        // 仍然走命令面：插入是写动作，撤销/落盘/审计都在那条路上
        insert: (url, text) => {
          layers.closePopover()
          if (at) {
            if (!ed.store.find(at.aBlock)) return
            ed.setSel(at)
          }
          void getRegistry().invoke('core.editor/insert-link', { url, text }, 'popover', uiCtx())
        },
        toast: (text, kind) => toast(text, kind),
      }),
    () => at ? ed.caretRectAt(at.aBlock, at.aOff) : ed.caretRect(),
  )
}

/**
 * **插入数学式/数学块的表单**：提交才落库。
 *
 * 与 `showLinkComposer` 同一条理由：行内原子没有「先插一个空壳再打字」的位点；
 * 先插空原子再打开编辑器会留下 `tex:''` 的死原子（实测取消后仍在句子里）。
 * 这里捕获落点，提交时走命令；取消/点外面一个字节都不写。
 */
function showMathComposer(kind: 'inline' | 'block', targetId?: string): void {
  const ed = getEd()
  const blockId = kind === 'inline' ? ed.caretBlock() : (targetId ?? ed.caretBlock())
  if (!blockId) {
    toast(t('ui.math.needCaret'), 'warn')
    return
  }
  const inlineAt = kind === 'inline' ? { blockId, offset: ed.caretOffset() } : null
  const anchor = (): DOMRect | null =>
    inlineAt
      ? ed.caretRectAt(inlineAt.blockId, inlineAt.offset)
      : (ed.txEl(blockId)?.getBoundingClientRect() ?? ed.caretRect())
  layers.openPopover(
    (host) =>
      renderMathComposer(host, {
        kind,
        insert: (tex) => {
          layers.closePopover()
          if (kind === 'inline' && inlineAt) {
            void getRegistry().invoke('core.editor/insert-math', { ...inlineAt, tex }, 'popover', uiCtx())
          } else {
            void getRegistry().invoke('core.editor/insert-math-block', { blockId, tex }, 'popover', uiCtx())
          }
        },
        close: () => layers.closePopover(),
      }),
    anchor,
  )
}

  /**
   * 标签选择器：**显示层级**（`#演员 · 属于 #人物、#艺术家`）。
   *
   * 这是「`#` 补全」当前的产品形态：从列表选一个已有标签插边（正文里敲 `#` 自动成边仍未做）。
   * 层级只帮人认位置，不参与消歧（地址唯一）。
   *
   * 候选与浮层都交给 `app/retrieval/name-choice.ts`：标签表与边图邻接表在**打开这一刻**
   * 建一次，输入只做本地过滤（不再每行重建一遍邻接表）。
   */
  /**
   * **子块显示与引用继承的选择器**（块菜单 / 视图选项「编辑子块显示与引用继承…」的落点）。
   *
   * 顶部策略段：显示继承的源块默认与引用级覆盖（同 `ref-expand.ts` 一份状态，点击走
   * `set-ref-display-*` 同一命令）；下面是属性多选清单（引擎两项＋全部属性定义，勾选写
   * `_childProps`，keepOpen 逐项一次撤销）。
   */
function showChildPropsPicker(blockId: string, trigger?: HTMLElement): void {
  const parent = kb.get(blockId)
  if (!parent) return
  const current = new Set(childDisplayProps(parent))
  // 浮层开着时块会被改写：每次都从库里重读，别拿打开那一刻的快照当现状
  const block = () => kb.get(blockId) ?? parent
  const rows = () => {
    const all = [
      ...kb.propDefs().map((d) => ({
        id: d.id,
        label: propLabel(d) || blockLabel(d, kbGet),
        // 全部别名进不显示的搜索文本：内置过滤只认 label 时副别名永远搜不到
        search: aliasesOf(d).join(' '),
      })),
      ...enginePropDefs().map((d) => ({ id: d.id, label: propLabel(d), search: '' })),
    ]
    all.sort((x, y) => x.label.localeCompare(y.label, collatorLocale()))
    const propRows = all.map((it) => ({
      id: `childprop/${it.id}`,
      label: it.label,
      ...(it.search ? { search: it.search } : {}),
      keyHint: current.has(it.id) ? '✓' : undefined,
    }))
    return [...refExpandMenuRows(block(), (id) => kb.get(id)), ...propRows]
  }
  // 从视图面板点击时没有正文光标；沿真实触发按钮或目标行定位，最后允许无锚点居中。
  const anchor = trigger ?? getEd().blockEl(blockId) ?? document.querySelector<HTMLElement>('.drawer .props-drawer')
  layers.openMenu({
    rows: rows(),
    anchor: anchor ? () => anchor.isConnected ? anchor.getBoundingClientRect() : null : null,
    ...(trigger ? { trigger } : {}),
    // 标签块上的声明对**所有成员**的子块生效（解析链含标签）；普通块只对自己的子块
    title: t(hasList(parent, 'tag') ? 'menu.label.childPropsTag' : 'menu.label.childProps'),
    // 行只剩短标签＋状态（长解释已走 ⓘ tip）：按行形状报 standard，不吃缺省 wide
    width: MENU_WIDTHS.standard,
    searchable: true,
    focusSearch: true,
    keepOpen: true,
    onPick: (row) => {
      const id = String(row.id)
      if (id === REF_INHERIT_ROW) {
        void getRegistry().invoke(
          'core.props/set-ref-display-inherit',
          { blockId, on: !refsInheritDisplay(block()) },
          'menu',
          uiCtx(),
        )
        layers.setRows(rows())
        return
      }
      if (id.startsWith(`${REF_FOLLOW_ROW}/`)) {
        const mode = id.slice(REF_FOLLOW_ROW.length + 1)
        if (mode !== 'follow' && mode !== 'on' && mode !== 'off') return
        void getRegistry().invoke(
          'core.props/set-ref-display-follow',
          { blockId, mode },
          'menu',
          uiCtx(),
        )
        layers.closeTopChild()
        layers.setRows(rows())
        return
      }
      const propId = id.slice('childprop/'.length)
      const on = !current.has(propId)
      if (on) current.add(propId)
      else current.delete(propId)
      void getRegistry().invoke('core.props/set-child-props', { blockId, propId, on }, 'menu', uiCtx())
      layers.setRows(rows())
    },
  })
}

function showTagPicker(targetIds: readonly string[]): void {
  // 目标在打开选择器那一刻定格：选择器会抢焦点，等选完再读选区会漂到别处
  const targets = [...targetIds]
  openTagChoice({
    layers,
    forest: ws.blocks,
    anchor: getEd().caretRect(),
    title: t('ui.tagPicker.title'),
    emptyText: t('ui.tagPicker.typeToCreate'),
    onPick: (pick) => {
      // 插入的是**地址**（全名）：`insertTag` 走 findByAlias，叶子在 `A/B` 上解析不到。
      getApp().insertTag(pick.name, targets)
    },
  })
}

  /**
   * **自动化条件（`when`）的编辑弹层**：与查询/切片**同一台**条件树组件，落点不同——
   * 应用写的是 `_automation.branches[i].when`（整份定义一次写回，一步撤销）。
   * 草稿清空 ⇒ `when` 回到「无条件」（`{any:[]}` 是 specOfTree 对空草稿的固定答案）。
   */
  function openAutomationWhenBuilder(automationId: string, branchIndex = 0): void {
    const readWhen = (): QueryNode | undefined => {
      const block = kb.get(automationId)
      return block ? readAutomation(block)?.branches[branchIndex]?.when : undefined
    }
    const anchor = (): DOMRect | null =>
      getEd().blockEl(automationId)?.getBoundingClientRect() ?? getEd().caretRect()
    openSpecPopover({
      owner: { kind: 'block', blockId: automationId },
      anchor,
      spec: () => ({ where: readWhen() ?? { any: [] } }),
      onApply: (spec) => {
        const block = kb.get(automationId)
        const def = block ? readAutomation(block) : null
        if (!def) return
        // 合成根被清空 ＝ 用户要「无条件」：摘掉 when，不存一个恒假/恒真的空组
        const empty = sameValue(canonicalNode(spec.where), { any: [] })
        // 非末支不能无条件：摘掉 when 会让它落到兜底位之前，落盘形状非法（只有末条允许缺省）
        if (empty && branchIndex < def.branches.length - 1) {
          toast(t('ui.automation.whenGuardBranch'), 'warn')
          return
        }
        // 「任意父块」的诞生触发器（父块槽空态）条件跟着首支的「如果」走——这里是唯一的同步点
        const emptySlotBirth =
          branchIndex === 0 && def.triggers.some((tr) => tr !== 'manual' && !isClickTrigger(tr) && isParentSlotTrigger(tr))
        if (empty) {
          if (emptySlotBirth) {
            toast(t('ui.automation.whenGuardEmptySlots'), 'warn')
            return
          }
          const next = withBranchWhen(def, branchIndex, undefined)
          void getRegistry().invoke('core.automation/set-def', { automationId, def: next }, 'builder')
          layers.closePopover()
          return
        }
        const newWhen = canonicalNode(spec.where)
        if (emptySlotBirth) {
          const violation = validateTriggerQuery('entered', newWhen, true)
          if (violation) {
            toast(t('ui.automation.whenGuardNotTriggerable', { reason: violation }), 'warn')
            return
          }
        }
        const next: AutomationDef = {
          ...withBranchWhen(def, branchIndex, newWhen),
          triggers: def.triggers.map((tr) =>
            tr !== 'manual' && !isClickTrigger(tr) && isParentSlotTrigger(tr) ? { ...tr, query: newWhen } : tr,
          ),
        }
        void getRegistry().invoke('core.automation/set-def', { automationId, def: next }, 'builder')
        layers.closePopover()
      },
    })
  }

  /**
   * **诞生触发器的父块筛选编辑**：与「如果」同一台条件树，落点是 `trigger.query` 里的
   * `{up}`（**作用在容纳链上**——「父块是某块的传递型引用」这类语义只有这里表达得了）。
   * 清空草稿 ＝ 槽空态（任意父块）：条件即「如果」——「如果」没有能当触发条件的原子
   * 就拒（「任意父块＋无条件」＝每笔新建都触发，语言层保护性拒绝）。
   */
  function openAutomationParentBuilder(automationId: string, triggerIndex: number): void {
    const readTrigger = (): EventTrigger | null => {
      const block = kb.get(automationId)
      const def = block ? readAutomation(block) : null
      const tr = def?.triggers[triggerIndex]
      return !tr || tr === 'manual' || isClickTrigger(tr) ? null : tr
    }
    const readParent = (): QueryNode | undefined => {
      const tr = readTrigger()
      if (!tr || tr.birth !== true) return undefined
      return topUpOf(tr.query)
    }
    const anchor = (): DOMRect | null =>
      getEd().blockEl(automationId)?.getBoundingClientRect() ?? getEd().caretRect()
    openSpecPopover({
      owner: { kind: 'block', blockId: automationId },
      anchor,
      spec: () => ({ where: readParent() ?? { any: [] } }),
      note: t('ui.automation.parentBuilderNote'),
      onApply: (spec) => {
        const block = kb.get(automationId)
        const def = block ? readAutomation(block) : null
        const current = readTrigger()
        if (!def || !current || current.birth !== true) return
        const empty = sameValue(canonicalNode(spec.where), { any: [] })
        let query: QueryNode
        if (empty) {
          // 清空父块条件 ＝ 槽空态（任意父块）：条件即「如果」——「如果」没有能当触发
          // 条件的原子就拒（「任意父块＋无条件」＝每笔新建都触发，保护性拒绝）
          const whenQuery = def.branches[0]?.when !== undefined ? triggerQueryFromWhen(def.branches[0].when) : null
          if (!whenQuery) {
            toast(t('ui.automation.anyParentNeedsWhen'), 'warn')
            return
          }
          query = whenQuery
        } else {
          query = withUp(current.query, canonicalNode(spec.where))
          const violation = validateTriggerQuery('entered', query, true)
          if (violation) {
            toast(t('ui.automation.triggerQueryRejected', { reason: violation }), 'warn')
            return
          }
        }
        const next: AutomationDef = {
          ...def,
          triggers: def.triggers.map((tr, i) => (i === triggerIndex && tr !== 'manual' && !isClickTrigger(tr) ? { ...tr, query } : tr)),
        }
        void getRegistry().invoke('core.automation/set-def', { automationId, def: next }, 'builder')
        layers.closePopover()
      },
    })
  }

  return {
    openEmbedViewMenu,
    decorateBlockViewRows,
    openSpecPopover,
    openViewMenu,
    viewMenuModel,
    pickResult: pickAimed,
    mountViewOptions,
    showViewOptions,
    openViewSlice,
    openQueryBuilder,
    openAutomationWhenBuilder,
    openAutomationParentBuilder,
    showLinkComposer,
    showMathComposer,
    showChildPropsPicker,
    showTagPicker,
  }
}
