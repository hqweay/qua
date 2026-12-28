/**
 * 面板装配：属性区 ＋ **块底的挂载区**（每段一个）。
 *
 * 两者判据不同，别合并：
 *   · 属性区回答「这一屏是谁」（单根才画）；
 *   · 挂载区回答「这一块下面能展开哪些查询」（单根 ＋ 日记流的每一段）。
 * 组件实例由这一节持有；装配入口只拿重画入口。
 */
import { pickOne } from '../../ui/chrome/pick-one.ts'
import { openDirMenu } from '../../ui/chrome/dir-pick.ts'
import {
  aliasesOf,
  blockLabel,
  buildAdjacency,
  allChoicesOf,
  cardinalityOf,
  choiceDisplayLabel,
  choicesFor,
  singleValueOf,
  valueListOf,
  legacyChoiceOf,
  danglingOf,
  declaredFieldIds,
  declaringTagsOf,
  cleanableDeclarationMemberIds,
  derivedDisplayProps,
  derivedTemplateOf,
  displayNameOf,
  exclusiveTagOf,
  SELF,
  hasQueryBody,
  hasChildrenViewBody,
  findInForest,
  flatten,
  hasList,
  iconOf,
  isQueryBlock,
  isHexColor,
  ICON_PROP,
  COLOR_PROP,
  prop,
  isJournal,
  journalId,
  mkJournalBlock,
  isViewRoot,
  isEmbedBlock,
  hasLiveChildren,
  activeView,
  readViewSet,
  viewChoiceOf,
  journalDate,
  mountHostOf,
  mountsAllowedFor,
  viewOwnerKey,
  mountViewKey,
  derivedTabId,
  normalizeAlias,
  belongCreateFacesOf,
  parentsOf,
  propDisplayLabels,
  propLabel,
  propKindOf,
  queryFieldsOf,
  evaluateQuerySpec,
  fieldCoverageOfForest,
  isEmptyWhere,
  fieldRows,
  displayDeriveOf,
  hasValue,
  formatOf,
  choicesForDef,
  resolveRows,
  readMountView,
  refDomainIds,
  refDomainNames,
  todayISO,
  type Block,
  type BelowFields,
  type ClickMods,
  type FieldRow,
  type FoldSyncPort,
  type DerivedLens,
  type DerivedRowStream,
  type DerivedSource,
  type DerivedViewKind,
  type MountEntry,
  type PropKind,
  type QueryContext,
  type QuerySpec,
  type ViewBindingRef,
  type ViewOwnerRef,
  type ViewSurface,
  systemFieldChoices,
  openActionOf,
  applyPosterPatch,
  assetRefKindOf,
  posterOf,
} from '../../core/index.ts'
import type { PropCreateMode, PropTarget, ViewOptionsMount } from '../../core/infra/ports.ts'
import { t } from '../../core/infra/msg.ts'
import type { RefClickHit, RefClickMods } from '../../view/editor/editor-events.ts'
import type { App, Registry } from '../../core/commands/index.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { CandidateLoadStep, CandidateWindowRequest } from '../../core/storage/library-client.ts'
import type { RefKind } from '../../core/relations/relations.ts'
import type { Tx } from '../../core/kb/types.ts'
import type { BlockStore } from '../../core/model/store.ts'
import type { Prefs, Workspace } from '../../core/infra/workspace.ts'
import { codeWrapsOf } from '../../core/storage/prefs.ts'
import type { SqlPort } from '../../ui/query/sql-port.ts'
import type { WidgetPort } from '../../view/editor/code-projections/widget.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import { openIconPicker } from '../../ui/overlay/icon-picker.ts'
import { openChoicePicker } from '../choice-picker.ts'
import { createNameChoice, openNameChoice, openTagChoice } from '../retrieval/name-choice.ts'
import { BUILTIN_LABEL, MountArea, type RetargetScope, type ViewBodyHost } from '../../ui/chrome/mount-area.ts'
import { PropertiesPanel, makeCellEditor, type AssetSourceRequest, type PropertiesDeps } from '../../ui/block-ui/properties.ts'
import { openCalcFlow as openCalcFlowShared } from '../../ui/block-ui/calc-flow.ts'
import type { ValueExpr } from '../../core/index.ts'
import { activateAssetRef } from '../../ui/block-ui/asset-value.ts'
import { assetMetaOf, assetRefView, onAssetsChange } from '../../view/asset-views.ts'
import { assetViewUsable, isImageMime } from '../../core/infra/assets.ts'
import { isAssetGalleryDragging } from '../../ui/block-ui/asset-drag.ts'
import { renderBlockConfig, type BlockConfigDeps } from '../../ui/block-ui/block-config.ts'
import type { ConfigSectionsCtx } from '../../ui/block-ui/config-sections.ts'
import type { DerivedMode } from '../../ui/query/query-view.ts'
import type { ConditionDeps } from '../../ui/query/query-tree.ts'
import type { PickAction } from '../../ui/query/pick-bar.ts'
import { descendantTagIds } from '../../core/identity/tag-tree.ts'
import { createViewHostEls, openQueryTreeFor, ViewHost } from '../../ui/query/query-view.ts'
import { ViewTab } from '../../ui/views/view-tab.ts'

import type { Chrome } from '../../ui/chrome/chrome.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import { editorRun } from '../../view/editor/editor-run.ts'
import { whenRowsStill } from '../../view/row-motion.ts'
import { renderAssetSource, renderNamePrompt } from '../../ui/overlay/panels.ts'
import type { OwnerStore } from './owners.ts'
import { planRetarget, applyRetargetPlan, retargetEdgeCount, type RetargetKind } from '../../core/relations/retarget.ts'

export type PanelsDeps = {
  blocks: BlockStore
  kb: MemoryKb
  layers: Layers
  /** 视图配置的唯一接缝（`ViewOwnerStore`） */
  owners: OwnerStore
  /** 日记面板的那一组（设备状态，由装配层从 prefs 取） */
  journalMounts: () => readonly MountEntry[]
  /** 首行折叠会话记忆的库作用域（同一库内隔离） */
  libraryId?: () => string
  /** 正文与侧槽/挂载区的折叠同步桥（第二层起双向同步） */
  folds?: FoldSyncPort
  /** 设备状态（派生栏的看法住这里；**不是**库内容） */
  prefs: () => Prefs
  sqlPort: SqlPort
  widgetPort: WidgetPort
  /** 设备状态变了要落盘（`qua.device`，与库那条队列分开） */
  scheduleDeviceSave: () => void
  app: App
  /** 把某张视图的轴面板挂进任意宿主（抽屉视图 tab；浮层与它共用同一份 deps） */
  mountViewOptions: (owner: ViewOwnerRef, host: HTMLElement) => ViewOptionsMount
  /** 视图菜单的行与落点（与块菜单「视图…」同一份，抬头换视图面板直接挂管理行用） */
  viewMenuModel: (owner: ViewOwnerRef, opts?: { hideOptions?: boolean }) => { rows: Row[]; pick: (row: Row) => void } | null
  /**
   * **打开查询条件树**（查询块／视图切片／汇总条件共用同一台组件）。
   * 汇总来源段只取它编辑一个 `QueryNode`：条件语言不另造第二种。
   */
  openSpecPopover: (opts: {
    owner: ViewOwnerRef
    anchor: (() => DOMRect | null) | null
    spec: () => QuerySpec
    showOptions?: boolean
    subject?: 'host' | 'candidate'
    note?: string
    onApply: (spec: QuerySpec) => void
  }) => void
  shortId: (id: string) => string
  activeBlock: () => Block
  run: <R>(fn: (tx: Tx) => R, source?: unknown) => R
  syncSections: () => void
  /** 段尾挂载位重排之后，把子页卡片放回各自那一段 */
  syncChildCards: () => void
  scheduleSave: () => void
  scheduleBadge: () => void
  /**
   * **给一台视图编辑器接上与正文同一套事件**（`main.ts` 的 `viewEvents` 是唯一一份）。
   * 挂载区、查询结果都走它 —— 各接一半的代价是「面板里点引用不跳」这类静默漏接。
   */
  wireEditor: (
    editor: BlockEditor,
    change: (kind: string) => void,
    via: string,
    inlineViewBodies?: boolean,
    /** 编辑岛的装载者（壳在它那台 doc 里）；投影抬头里的名字编辑器会用到 */
    owner?: BlockEditor,
  ) => void
  /**
   * **面级身体的编辑器无关挂载**（`editor-events` 那一份工厂的出口）：
   * ViewHost 给静态面养身体用——卡片读态与岛吃同一批实例。
   */
  rowBodyMounts: {
    automationBody: (block: Block, into: HTMLElement) => { root: HTMLElement; dispose(): void }
    defBody: (block: Block, into: HTMLElement) => { root: HTMLElement; dispose(): void }
    codeLangMenu: (via: string) => (blockId: string, anchor: DOMRect, trigger: HTMLElement) => void
  }
  /**
   * **块下属性行的渲染器**（`editor-events` 那一份工厂的出口）：编辑器与读态卡片共用。
   * 两个调用点各配一遍就会在密度/入口/白名单上各漂各的（进编辑卡片高度跳一行）。
   */
  propsLine: (block: Block, data: BelowFields, into: HTMLElement) => void
  /**
   * **「指向某块的露面」被点**（行内引用 / 行尾标签 chip 共用同一条口径）。
   * 由装配层注入，本层不认识「去哪」的语义；`el` 只是浮层锚点，可省。
   */
  refClick: (ref: RefClickHit, mods: RefClickMods, el?: HTMLElement) => void
  /** 换库会整体替换 `ws`，不能传值 */
  getWs: () => Workspace
  /** 焦点切到反链 footer／标签页／查询视图的编辑器时，`ed` 要跟着切 */
  getEd: () => BlockEditor
  setEd: (ed: BlockEditor) => void
  getMainEd: () => BlockEditor
  getRegistry: () => Registry
  /** 一次直写（名字/露面/显示的段写路径）：撤销条目、索引修补、重画与落盘都在装配层那条路上 */
  writeBlock: (blockId: string, mutate: () => void) => void
  /** 重画一个块所在的行（属性写入后让块下投影当场跟上；命令层不经 `writeBlock` 时用） */
  repaintBlock: (blockId: string) => void
  getChrome: () => Chrome
  /** 打开一个块：落点由装配层的唯一路由分流（中心／右槽／新 tab） */
  openBlock: (blockId: string, place?: import('../../core/index.ts').OpenAction) => void
  /**
   * **把一块的正文投影进一个容器**（run/marks/引用/图片都在）。
   *
   * 由装配层注入：表格标题列要画的是**块的样子**，而「引用现在叫什么、图在哪」
   * 只有持有读门面的那一层答得出来。`ui` 自己拼一份投影就会长出第二套 run 渲染。
   */
  project: (block: Block, into: HTMLElement) => void
  /** 图片块的身体（查地址、画 `<img>`／缺字节的占位）：卡片读态与正文同一条画法 */
  assetBody: (block: Block, into: HTMLElement) => void
  /** 点标题里的一枚非引用原子（图片/外链）：默认动作 / ⌥ 详情（与正文同一份） */
  atomClick?: (atom: { runId: string; kind: string; hash?: string }, el: HTMLElement, mods: ClickMods) => void
  /**
   * **候选流分页装载**（工作集装载；装配层注入）：取**一页**候选装进工作集。
   * 游标是上一页最后一条的 path；`next:null` ＝ 到底。视图每取一页就重新求值，
   * 早停口径留在视图（有 `sort` 必须取到底）。省略 ＝ 整库模式（求值天然完整）。
   */
  loadCandidateWindow?: (
    spec: QuerySpec,
    ctx: QueryContext,
    host: Block | undefined,
    req: CandidateWindowRequest,
    /** 候选连**一层子级**一起装（大纲要画命中块的子树） */
    withChildren?: boolean,
  ) => Promise<CandidateLoadStep>
  /** 派生栏的行流工厂：计数与分页同一 predicate；装配层选内存/工作集后端。 */
  createDerivedStream: (host: Block, source: DerivedSource, lens: DerivedLens, refKind: 'all' | RefKind) => DerivedRowStream
  /** 选项使用者：整库模式同步给全量，工作集模式只有核定过的才给列表，未核定为 null */
  choiceUsageIds: (choiceId: string) => readonly string[] | null
  /** 点「使用者」时走库读面核定（未装载的依赖方也算） */
  prepareChoiceUsage: (choiceId: string) => Promise<readonly string[] | null>
}

export function setupPanels(deps: PanelsDeps) {
  const { blocks, kb, layers, app, owners, journalMounts, shortId, run, syncSections, scheduleSave, scheduleBadge, refClick } = deps
  const mainEd = deps.getMainEd()
  /**
   * 边图邻接表**当次现建**：根集合随「父的露面」变，缓存一处就会让加了露面之后
   * 树里的位置不变。一屏之内要问好几遍的（属性区那一行）共用一次。
   */
  const adj = () => buildAdjacency(deps.getWs().blocks)

  /**
   * `ref` 值的显示名：走 core 的唯一兜底链（日记日期 > 主名 > 摘要 > 「无标题」）。
   * 裸 id 不许露——空块、日记块都没有别名，displayNameOf 会给空串，
   * 在这里兜成 shortId 就是把 id 当名字用（用户无从分辨）。
   */
  const refLabelOf = (targetId: string): string => {
    const b = kb.get(targetId)
    return b ? blockLabel(b, (id) => kb.get(id)) : t('ui.props.refMissing', { id: shortId(targetId) })
  }

  /**
   * 资产格的来源弹窗：表格格与属性面板共用同一份外壳。
   * 锚点给矩形即可：触发者就在这一格里，表格滚动时浮层跟着收起/重开（trigger toggle）。
   */
  const openAssetSourceMenu = (o: AssetSourceRequest): void => {
    layers.openPopover(
      (host) =>
        renderAssetSource(host, {
          many: o.many,
          hasValue: o.hasValue,
          pasteKeyLabel: layers.macLabel('mod+v'),
          ...(o.pick ? { pick: o.pick } : {}),
          onAdd: o.onAdd,
          ...(o.onFiles ? { onFiles: o.onFiles } : {}),
          close: () => layers.closePopover(),
        }),
      () => (o.trigger.isConnected ? o.trigger.getBoundingClientRect() : null),
      undefined,
      { el: o.trigger },
    )
  }

  /** 写一张媒体封面：库内引用必须是图片；外链交给 <img> 现算成败。 */
  const applyPosterRef = (blockId: string, ref: string, after?: () => void): void => {
    const cur = findInForest(deps.getWs().blocks, blockId)
    if (!cur) return
    if (assetRefKindOf(ref) === 'internal') {
      const meta = assetMetaOf(ref)
      if (!meta || !isImageMime(meta.mime)) {
        app.toast(t('ui.poster.notImage'), 'warn')
        return
      }
    }
    deps.writeBlock(blockId, () => {
      applyPosterPatch(cur, ref)
    })
    after?.()
    // Web 的资产地址从 IndexedDB 异步就绪：到了再刷一次封面行
    if (assetRefKindOf(ref) === 'internal' && !assetViewUsable(assetRefView(ref))) {
      const off = onAssetsChange((keys) => {
        if (!keys.includes(ref)) return
        off()
        after?.()
      })
    }
  }

  /**
   * **媒体封面来源**：与图片属性值共用同一个来源浮层（上传／链接／粘贴／拖入），
   * 同一份校验与写入；卡片上的入口与配置行都走这里，不各写一套选图。
   */
  const openPosterSource = (blockId: string, trigger: HTMLElement, after?: () => void): void => {
    const cur = findInForest(deps.getWs().blocks, blockId)
    if (!cur) return
    openAssetSourceMenu({
      trigger,
      many: false,
      hasValue: posterOf(cur) !== '',
      pick: (onPick, opts) => app.pickAssetValue(onPick, { ...(opts ?? {}), imagesOnly: true }),
      onFiles: (files) => {
        const first = files[0]
        if (!first) return
        app.ingestAssetFiles([first], (hashes) => {
          const ref = hashes[0]
          if (ref) applyPosterRef(blockId, ref, after)
        })
      },
      onAdd: (refs) => {
        const ref = refs[0]
        if (ref) applyPosterRef(blockId, ref, after)
      },
    })
  }

  /** 值里的资产：默认动作按指向分派（图→lightbox／外链→浏览器／其余→一句详情） */
  const activateAssetValue = (ref: string, label: string): void => {
    activateAssetRef(ref, {
      label,
      openUrl: (url) => app.openExternal(url),
      onDetails: () => app.toast(t('ui.props.assetNoPreview'), 'info'),
    })
  }

  /* 挂载区（每段一个）：装配在文件末尾的 renderMounts 里 —— 它要按段根建实例，
     而属性区只认「这一屏是谁」，两者判据不同，所以不挤在同一段。 */

  /* ------------------------------------------------------------ 属性区 */

  /**
   * 检视卡已退场（属性贴块：值段的行挂主体根行下的管理档，管理面归抽屉）。
   * 旁槽不再有「屏级镜像块级数据」的卡——那是检视卡的根本错位：主体只能是
   * 「这一屏唯一那个根」，而属性是每块一份。
   */

  /**
   * **`ref` 值的选择器**：从整片森林里挑一块。
   *
   * 复用 `layers.openMenu`（与命令面板 / 标签选择器同一个浮层），
   * 所以键盘、搜索、空态的行为不用再写一份。
   * 列表给「页 → 它的块」两级，页名与块正文都能搜到。
   *
   * ⚠️ 标题用**显示名**（主名叶子 > 正文）：引用要叫「它的名字」，
   *    不是「它的描述」。描述仍留在 `hint`／后续的块行里。
   * ⚠️ `anchor` 由调用方给（属性区给按钮 rect、行内浮层给按钮 rect）：
   *    不再一律贴光标——否则从浮层里选值时，菜单会跑到编辑器的光标处。
   */
  /**
   * **多值属性选值**：属性卡/表格共用的入口。
   *
   * 浮层、图标、勾选状态都在 `openChoicePicker`（一处实现）；这里只负责
   * 「按当前块解析能选的选项」＋「把写回接到调用方的 commit」。
   */
  const pickChoiceValue = (
    _b: Block,
    propId: string,
    current: string | readonly string[],
    onPick: (next: string | string[]) => void,
    anchor?: DOMRect,
    trigger?: HTMLElement,
  ): void => {
    const def = kb.get(propId)
    if (!def) return
    openChoicePicker({
      layers,
      def,
      choices: choicesFor(propId, kb.roots()),
      current,
      ...(trigger ? { trigger } : {}),
      anchor: anchor ?? deps.getEd().caretRect(),
      labelOf: (c) => choiceDisplayLabel(c, def),
      onPick,
      onCreate: (label) => {
        deps.getRegistry().invoke('core.props/create-choice-and-set', { blockId: _b.id, propId, label }, 'ui')
        return allChoicesOf(kb.get(propId) ?? def).find((c) => c.label.trim() === label.trim())?.id ?? ''
      },
    })
  }

  /**
   * **gutter 上普通 select 的取值菜单**：与正文编辑器同一份浮层与写回。
   *
   * 右键与「左键没有命中点击自动化」的兜底走这里；
   * 推迟到本轮事件之后开，避免浮层的「点别处关」监听把刚开的菜单关掉。
   * 用宏任务而不是微任务：Chromium 会在同一个 mousedown 的监听器之间清微任务，
   * 微任务仍早于 document 上的关闭监听（实测点了没反应）。
   */
  const pickGutterValue = (blockId: string, propId: string, anchor: DOMRect): void => {
    const block = kb.get(blockId)
    const def = kb.get(propId)
    if (!block || !def) return
    const current =
      cardinalityOf(def) === 'many' ? valueListOf(block.props?.[propId]) : singleValueOf(block.props?.[propId])
    setTimeout(() =>
      openChoicePicker({
        layers,
        def,
        choices: choicesFor(propId, kb.roots()),
        current,
        anchor,
        labelOf: (c) => choiceDisplayLabel(c, def),
        onPick: (next) => {
          void deps.getRegistry().invoke('core.props/set-value', { blockId, propId, value: next }, 'queryview')
        },
        onCreate: (label) => {
          deps.getRegistry().invoke('core.props/create-choice-and-set', { blockId, propId, label }, 'queryview')
          return allChoicesOf(kb.get(propId) ?? def).find((c) => c.label.trim() === label.trim())?.id ?? ''
        },
      }),
    )
  }

  /** 左键点状态图标：唯一的点击自动化先处理；没处理才落到原取值菜单 */
  const clickGutterValue = (blockId: string, propId: string, anchor: DOMRect): void => {
    const r = deps.getRegistry().invoke('core.automation/run-click', { blockId, propId }, 'ui')
    if (r.handled) return
    pickGutterValue(blockId, propId, anchor)
  }

  const pickRefValue = (
    owner: Block | undefined,
    propId: string,
    current: string,
    onPick: (targetId: string) => void,
    anchor?: DOMRect,
    trigger?: HTMLElement,
    opts?: { rootBlock?: boolean },
  ): void => {
    /**
     * 「根块」是条件值位上的一枚虚拟块：它不在森林里，求值时由 `selfId` 解析成宿主。
     * 只在条件树要它（`rootBlock`）—— 属性区给某个块挑引用目标时，没有「随位置变化」这回事。
     * 与真实块同列、同搜索、同勾选，用户不必知道内部那个记号。
     * 它不是候选目录的行（目录只管森林里的块），所以每次查询都由这里前置。
     */
    const rootRow = (): Row[] =>
      opts?.rootBlock
        ? [
            {
              id: `ref/${SELF}`,
              label: t('ui.query.rootBlock'),
              hint: t('ui.query.rootBlockHint'),
              icon: 'lucide:square',
              // 不给 group：置顶的一行不需要分组标题，看起来就是候选里的第一块
              keyHint: current === SELF ? t('ui.props.refCurrent') : undefined,
            },
          ]
        : []
    /**
     * **候选域**（定义块上）：只过滤列表，不校验存量值 ——
     * 约束改了、标签/手选块/查询变了，已引用的块照常显示（值不在这条路径上）。
     * `ids === null` ＝ 不限（没写，或约束已失效退回）。
     *
     * 查询档的 `$self` 宿主＝**值所在块**（打开选择器的这一行），不是定义块。
     */
    const def = propId === '' ? undefined : kb.get(propId)
    const domain = refDomainIds(def, kb, owner?.id)
    /** 抬头念出「为什么只有这几行」：标签名／块名／查询名，失效就说失效（名字一律走 `refLabelOf`） */
    const scopedTitle = (): string => {
      if (domain.dangling !== null) return t('ui.props.pickRefDangling')
      const label = domain.label
      if (!label) return t('ui.props.pickRef')
      if (label.kind === 'tags') {
        const names = refDomainNames(label, (id) => {
          const tag = kb.get(id)
          return tag ? blockLabel(tag, (x) => kb.get(x)) : ''
        })
        return names.length > 0
          ? t('ui.props.pickRefScoped', { tags: names.map((n) => `#${n}`).join('、') })
          : t('ui.props.pickRef')
      }
      if (label.kind === 'blocks') {
        const names = refDomainNames(label, refLabelOf)
        if (names.length === 0) return t('ui.props.pickRefDangling')
        // **不念块名**：清单就是眼前这几行，再抄一遍名字只把抬头撑长——块名可以是整段正文
        // （实测一条清单就把抬头挤成三行），而对「为什么只有这几行」的答案，数量已经说完了。
        return t('ui.props.pickRefScopedBlocksCount', { n: String(names.length) })
      }
      return kb.get(label.id)
        ? t('ui.props.pickRefScopedQuery', { name: refLabelOf(label.id) })
        : t('ui.props.pickRefDangling')
    }
    /**
     * **新建并引用**：只在真实属性行上出现（条件树的虚拟根块没有「值所属的属性」，
     * 也没有可写回的块）；查询词为空时不出现——建一个没有名字的块不是一次选择。
     */
    const canCreate = owner !== undefined && propId !== '' && opts?.rootBlock !== true
    const newRow = (q: string): Row[] => {
      const name = q.trim()
      if (!canCreate || name === '') return []
      return [
        {
          id: 'ref/new',
          label: t('ui.props.newRefTarget', { name }),
          hint: t('ui.props.newRefTargetHint'),
          icon: 'lucide:file-plus',
          group: 'ref/0-new',
          pick: { kind: 'newPage', name },
        },
      ]
    }
    const choice = createNameChoice(kb.roots(), {
      kind: 'ref',
      // 自己不能指向自己：那会造出一个立刻成环的引用
      ...(owner ? { excludeIds: [owner.id] } : {}),
      currentId: current,
      // 候选域是**默认范围**不是白名单：空查询只列域内，一输入就搜全库（域内命中在前）
      ...(domain.ids === null ? {} : { onlyIds: domain.ids, onlyIdsSoft: true }),
    })
    layers.openMenu({
      rows: [...newRow(''), ...rootRow(), ...choice.rows('')],
      anchor: () => anchor ?? deps.getEd().caretRect(),
      // 同一颗值按钮再点一次＝收起（toggle）
      ...(trigger ? { trigger } : {}),
      // 标题说明**默认范围**（域是方便筛的默认值，不是白名单）；输入框说「可以搜全库」
      title: scopedTitle(),
      width: MENU_WIDTHS.standard,
      searchable: true,
      focusSearch: true,
      ...(domain.ids === null ? {} : { placeholder: t('ui.props.pickRefSearchAll') }),
      emptyText: domain.ids === null ? t('ui.props.refEmpty') : t('ui.props.refEmptyConstrained'),
      onQuery: (q) => layers.setRows([...newRow(q), ...rootRow(), ...choice.rows(q)]),
      onPick: (row) => {
        /**
         * 新建并引用：**建页与写值同一笔命令**（`create-ref-target`）。
         * 不走 `onPick`（那是「写一个已有的 id」），否则会多一次事务、也多一条撤销步。
         */
        if (row.pick?.kind === 'newPage') {
          if (!owner) return
          app.createPropRefTarget(owner.id, propId, row.pick.name)
          // 与「选了已有目标」同一条：属性区要立刻显示新值
          scheduleDrawer()
          return
        }
        const id = String(row.id).slice('ref/'.length)
        onPick(id)
        // 选择器关掉之后属性区要立刻显示新值（不等下一次 store 通知）
        scheduleDrawer()
      },
    })
  }

  /**
   * 查询条件里的标签值：候选是库里已有的标签，按地址／别名可搜。
   * `allowCreate:false` —— 配条件是一次读操作，不该顺手往库里建标签，
   * 更不该让一条刚选完的条件查出空集。
   */
  const pickTagValue = (
    _current: string,
    onPick: (tagId: string) => void,
    anchor?: DOMRect,
    trigger?: HTMLElement,
  ): void => {
    openTagChoice({
      layers,
      forest: kb.roots(),
      anchor: anchor ?? null,
      ...(trigger ? { trigger } : {}),
      title: t('ui.query.pickTagTitle'),
      emptyText: t('ui.query.pickTagEmpty'),
      allowCreate: false,
      idPrefix: 'qtag',
      onPick: (pick) => {
        // 关掉「新建」后只可能选到已有标签；写回**标签块 id**（条件按 id 存，改名不影响语义）
        if (pick.kind === 'tag') onPick(pick.id)
      },
    })
  }

  /** 条件按**标签块 id**存：显示名现解析；'' ＝ 解析不到（标签删了），树那行说「已不存在，重新选」 */
  const tagLabel = (id: string): string => {
    const b = kb.get(id)
    return b && hasList(b, 'tag') ? displayNameOf(b).trim() : ''
  }

  /**
   * **图标选择器**（网格浮层，`ui/overlay/icon-picker.ts`）：矢量全量目录 ＋ ⊘ ＋
   * 最近使用 ＋ 手动源。选中即记账（`recentIcons`，设备态不入 KB）——
   * 「再用一次」的名单跟着这台机器走。
   */
  const pickIconValue = (
    _anchor: DOMRect,
    current: string,
    onPick: (icon: string) => void,
    trigger?: HTMLElement,
    face?: { color: string; onColor: (color: string) => void; recentColors: () => readonly string[] },
  ): void => {
    openIconPicker({
      layers,
      anchor: () => (trigger?.isConnected ? trigger.getBoundingClientRect() : null),
      ...(trigger ? { trigger } : {}),
      current,
      ...(face
        ? {
            color: face.color,
            onColor: (color: string) => {
              face.onColor(color)
              recordRecentColor(color)
            },
            recentColors: face.recentColors,
          }
        : {}),
      recent: deps.prefs().recentIcons,
      onPick: (value) => {
        onPick(value)
        // 摘键不进「最近使用」（它不是用了一个图标，是没有）
        if (value !== '') {
          const prev = deps.prefs().recentIcons ?? []
          deps.prefs().recentIcons = [value, ...prev.filter((n) => n !== value)].slice(0, 24)
          deps.scheduleDeviceSave()
        }
      },
    })
  }

  /**
   * **面板的脸行：就地换脸**（内嵌选择器，不另开块配置弹窗）。
   *
   * 面板自己就是常驻的配置壳（身份/归属五段都在）；脸行是它里面的一格轻值，
   * 点击再弹出一个「连别名/露面/标签都再看一遍」的重复壳是噪声——
   * 块配置弹窗是给**面板之外**的上下文用的（块菜单、行头）。
   * 写走命令面，「最近」记账归装配层；写完由 `writeProps` 的重画链刷面板。
   */
  const pickFace = (b: Block, _anchor: DOMRect, trigger?: HTMLElement): void => {
    openIconPicker({
      layers,
      anchor: () => (trigger?.isConnected ? trigger.getBoundingClientRect() : null),
      ...(trigger ? { trigger } : {}),
      current: prop<string>(b, ICON_PROP) ?? '',
      color: prop<string>(b, COLOR_PROP) ?? '',
      recent: () => deps.prefs().recentIcons,
      recentColors: () => deps.prefs().recentColors,
      onPick: (value) => {
        void deps.getRegistry().invoke('core.block/set-icon', { blockId: b.id, icon: value }, 'ui')
        recordRecentIcon(value)
      },
      onColor: (color) => {
        void deps.getRegistry().invoke('core.block/set-color', { blockId: b.id, color }, 'ui')
        recordRecentColor(color)
      },
    })
  }

  /**
   * 新建属性定义，并按 `target` 挂到这一块上。
   *
   * `select` 是唯一「建完还必须再填东西」的类型（没有选项就是空下拉）：
   * **新建**后把用户带到它的定义页，那里就是选项编辑器。复用已有定义不跳 ——
   * 用户还在原来那一块上，而且那条定义已经有选项。
   */
  const createDef = (b: Block, label: string, kind: PropKind, target: PropTarget, mode?: PropCreateMode, format?: string, ownerTagId?: string): void => {
    const name = normalizeAlias(label)
    const existed = kb
      .propDefs()
      .some(
        (d) =>
          normalizeAlias(propLabel(d)) === name &&
          propKindOf(d) === kind &&
          exclusiveTagOf(d) === ownerTagId,
      )
    const before = new Set(kb.propDefs().map((d) => d.id))
    void deps
      .getRegistry()
      .invoke(
        'core.props/create-def',
        {
          blockId: b.id,
          label,
          kind,
          target,
          ...(mode ? { mode } : {}),
          ...(format ? { format } : {}),
          ...(ownerTagId ? { ownerTagId } : {}),
        },
        'ui',
      )
    /**
     * **新建定义也改了这一行**：块下属性投影读的是 `fieldsOf`，而命令层的新定义路径
     * 走的是 `run`（不经 `writeProps`）。漏这一下，行不会挂上空值/新值，用户要等下一次交互。
     */
    deps.repaintBlock(b.id)
    if (kind !== 'select') return
    if (mode !== 'new' && existed) return
    const defs = kb.propDefs()
    // 同名两义时「找到的」必须是**这一次新建的那一个**：按 id 集合比，不按名字猜
    const def = defs.find(
      (d) => !before.has(d.id) && normalizeAlias(propLabel(d)) === name && exclusiveTagOf(d) === ownerTagId,
    )
    if (!def) return
    void deps.getRegistry().invoke('core.block/focus-block', { blockId: def.id }, 'ui')
  }

  /**
   * **「最近」记账**（设备态，不进 KB）：自定义色去重封顶 6——内置板 key 不记，
   * 板本身常驻，记了反而在色行里出现两颗同色点；图标值去重封顶 24——摘键不进，
   * 「没有脸」不是「用了一张脸」，进了反而把 ⊘ 挤进名单。
   */
  const recordRecentColor = (color: string): void => {
    if (!isHexColor(color)) return
    const hex = color.toLowerCase()
    const prev = deps.prefs().recentColors ?? []
    deps.prefs().recentColors = [hex, ...prev.filter((n) => n !== hex)].slice(0, 6)
    deps.scheduleDeviceSave()
  }
  const recordRecentIcon = (icon: string): void => {
    if (icon === '') return
    const prev = deps.prefs().recentIcons ?? []
    deps.prefs().recentIcons = [icon, ...prev.filter((n) => n !== icon)].slice(0, 24)
    deps.scheduleDeviceSave()
  }

  /**
   * **块配置段的能力包**（身份与归属的写与开取，按块绑定）：
   * 属性面板（抽屉）与块配置弹窗两个宿主共用同一份——
   * 段组件只认 ctx（`config-sections.ts`），判据与写路径只此一处。
   * `repaint` 由宿主给：面板＝刷自己的实例，弹窗＝整棵重绘自己。
   */
  const blockConfigOps = (blockId: string, repaint: () => void): ConfigSectionsCtx => {
    /**
     * **参数键由调用点写全，这里不注入任何寻址键。**
     *
     * 曾经这里包一层 `{ blockId, ...args }`：那条约定只对一半命令族成立——
     * 归属三条的寻址键叫 `childId`，被注入的 `blockId` 不顶用，handler 拿到空串
     * 静默早退（用户看到「点了没反应」）。约定藏在 helper 里、契约写在声明表里，
     * 两者没有交汇点 ⇒ 现在每个调用点按 `decls.ts` 的键名写，`arch-check [40]` 对账。
     */
    const run = (command: string, args: Record<string, unknown> = {}): void => {
      void deps.getRegistry().invoke(command, args, 'ui')
      repaint()
    }
    const b = (): Block | undefined => findInForest(deps.getWs().blocks, blockId)
    return {
      kb,
      block: b,
      write: (mutate) => {
        deps.writeBlock(blockId, mutate)
        repaint()
      },
      toast: (text, kind) => app.toast(text, kind),
      nameTaken: (name, holder) => app.nameTaken(blockId, name, holder),
      shortId: (id) => shortId(id),
      removeTag: (tagId) => run('core.tags/remove', { blockId, tagId }),
      reorderTags: (orderedIds) => run('core.tags/reorder', { blockId, tagIds: orderedIds }),
      /** 可搜可新建；新建与选中走同一条写路径（`core.tags/add` 自己处理复用同名页） */
      pickTag: (anchor, trigger) => {
        openTagChoice({
          layers,
          forest: kb.roots(),
          anchor,
          trigger,
          title: t('ui.props.pickTagTitle'),
          emptyText: t('ui.props.pickTagEmpty'),
          selectedIds: kb.tagsOf(blockId).map((x) => x.id),
          idPrefix: 'proptag',
          onPick: (pick) => run('core.tags/add', { blockId, name: pick.name }),
        })
      },
      removeBelong: (parentId) => run('core.belongs-to/remove', { childId: blockId, parentId }),
      pruneBelongs: () => run('core.belongs-to/prune', { childId: blockId }),
      /**
       * 候选＝页＋标签；名字不存在时给「新建并归属」行——新块的露面继承这一块的
       * （`belongCreateFacesOf`：普通块回落页），文案照着它写，不替用户猜另一面；
       * 已挂的不再出现在候选里。
       */
      pickBelong: (anchor, trigger) => {
        const cur = b()
        if (!cur) return
        const faces = belongCreateFacesOf(cur)
        const hasPage = faces.includes('page')
        const hasTag = faces.includes('tag')
        openNameChoice({
          layers,
          forest: kb.roots(),
          kind: 'pageOrTag',
          allowCreate: true,
          createLabel: (name) =>
            t(hasPage && hasTag ? 'ui.belongs.createAsBoth' : hasTag ? 'ui.belongs.createAsTag' : 'ui.belongs.createAsPage', {
              name,
            }),
          createIcon: hasTag && !hasPage ? 'lucide:hash' : 'lucide:file',
          createGroup: 'retrieval/3-new',
          excludeIds: parentsOf(cur, adj()).map((p) => p.id),
          anchor,
          trigger,
          title: t('ui.belongs.pickTitle'),
          emptyText: t('ui.belongs.pickEmpty'),
          idPrefix: 'propbelong',
          onPick: (pick) => {
            if (pick.kind === 'block') {
              run('core.belongs-to/add', { childId: blockId, parentId: pick.id })
            } else if (pick.kind === 'create') {
              run('core.belongs-to/add-by-name', { childId: blockId, name: pick.name })
            }
          },
        })
      },
      // 归属读每次现建：根集合随「父的露面」变，缓存一处就会让加了露面之后树里的位置不变
      tags: () => [...kb.tagsOf(blockId)],
      belongsTo: () => {
        const cur = b()
        return cur ? parentsOf(cur, adj()) : []
      },
      belongsDangling: () => {
        const cur = b()
        return cur ? danglingOf(cur, adj()) : { revivable: [], gone: [] }
      },
      openRef: (to, mods) => refClick({ to }, { ...mods, altKey: false }),
      /** 脸的写统一命令面；「最近」记账是设备态，归装配层 */
      setFace: (patch) => {
        if (patch.icon !== undefined) {
          run('core.block/set-icon', { blockId, icon: patch.icon })
          recordRecentIcon(patch.icon)
        }
        if (patch.color !== undefined) {
          run('core.block/set-color', { blockId, color: patch.color })
          recordRecentColor(patch.color)
        }
      },
      setDye: (patch) => {
        const args: Record<string, unknown> = { blockId }
        if (patch.self !== undefined) args.self = patch.self ?? ''
        if (patch.member !== undefined) args.member = patch.member ?? ''
        run('core.block/set-dye', args)
      },
      setRefDisplayInherit: (on) => run('core.props/set-ref-display-inherit', { blockId, on }),
      setRefDisplayFollow: (mode) => run('core.props/set-ref-display-follow', { blockId, mode }),
      recentColors: () => deps.prefs().recentColors,
      pickPoster: (_anchor, trigger) => openPosterSource(blockId, trigger, repaint),
      clearPoster: () => {
        const cur = b()
        if (!cur) return
        deps.writeBlock(blockId, () => {
          applyPosterPatch(cur, null)
        })
        repaint()
      },
      layers,
    }
  }

  /**
   * **块配置弹窗**（瞬态壳）：与属性面板共用同一套段（`blockConfigOps`），
   * 判据与写路径只有一份；「写完谁重画」在这里是整棵重绘自己（不关浮层）。
   * 字段值不进弹窗：重表单与高频多表面编辑不进瞬态浮层。
   */
  const openBlockConfig = (
    blockId: string,
    opts: {
      anchor?: HTMLElement | (() => DOMRect | null) | null
      autofocus?: boolean
      /** 落位方式：默认 below；从菜单换进来传 over＝原位替换菜单 */
      placement?: 'below' | 'left' | 'right' | 'over'
    } = {},
  ): void => {
    if (!findInForest(deps.getWs().blocks, blockId)) return
    /**
     * 元素锚点跟着那一颗按钮走，但**按钮会随行重渲染被换掉**（别名头改一次名字
     * 行就换一遍）。换掉 ≠ 锚点没了：在同一块的新行里按同一把交椅找回
     * （同一表面内查，别把另一处挂载的同名行认成锚）；连表面都不在了才是真消失
     * ⇒ 返回 null、浮层按「锚点消失」收起。找回后重落位跟着新按钮走，
     * 写一次别名不会把配置浮层闪关。
     */
    const liveAnchor = (el: HTMLElement): (() => DOMRect | null) => {
      const row = el.closest<HTMLElement>('.blk[data-block-id]')
      const hostId = row?.dataset.blockId
      const action = el.getAttribute('data-alias-action') ?? ''
      const surface = el.closest<HTMLElement>('#doc, .sec-mount, .dock-window-editor')
      return () => {
        if (el.isConnected) return el.getBoundingClientRect()
        const again =
          surface?.querySelector<HTMLElement>(
            `.blk[data-block-id="${hostId ?? ''}"] [data-alias-action="${action}"]`,
          ) ?? null
        return again ? again.getBoundingClientRect() : null
      }
    }
    const anchor = opts.anchor ?? null
    const live = anchor === null ? null : typeof anchor === 'function' ? anchor : liveAnchor(anchor)
    layers.openPopover(
      (host) => {
        let d: BlockConfigDeps
        const renderSelf = (): void => renderBlockConfig(host, d)
        d = {
          ctx: blockConfigOps(blockId, renderSelf),
          close: () => layers.closePopover(),
          ...(opts.autofocus ? { autofocus: true } : {}),
        }
        renderSelf()
      },
      live,
      undefined,
      anchor instanceof HTMLElement ? { el: anchor } : undefined,
      opts.placement ?? 'below',
    )
  }

  /**
   * 属性面板的**读写回调只做一份**：抽屉与行下管理档是同一份内容的两个宿主
   * （一个跟焦点、常驻右槽；一个显式点出、钉在打开时那块上）。
   * 宿主之间只差两件事：`target`（画哪一块）与 `repaint`（写入后刷哪一个实例）。
   * 身份/归属段不再各持回调：统一走 `blockConfigOps`（与弹窗同一份）。
   */
  const makePropertiesDeps = (target: () => Block | null | undefined): PropertiesDeps => {
    /**
     * 命令层里有些写路径走 `run`（不经 `writeProps`）：它们也改了这一行的投影。
     * 每次写完重画一次当前主体，块下属性行才能当场跟上（不等下一次交互）。
     */
    const repaintTarget = (): void => {
      const b = target()
      if (b) deps.repaintBlock(b.id)
    }
    const propWrite = (command: string, args: Record<string, unknown>): void => {
      void deps.getRegistry().invoke(command, args, 'ui')
      repaintTarget()
    }
    return {
    target,
    rows: (b) => [...kb.fieldsOf(b.id)],
    // 字段行的来源分组用（只读）：标签（分类归属）与标签属性（字段声明）是两件事
    tags: (b) => [...kb.tagsOf(b.id)],
    configOps: blockConfigOps,
      // 属性区里的标签名也是「指向标签块的一处露面」，与正文 chip 同一条口径
      openRef: (to, mods) => refClick({ to }, { ...mods, altKey: false }),
      /** 值里的资产：默认动作按指向分派（图→lightbox／外链→浏览器／其余→一句详情） */
      activateAsset: activateAssetValue,
      /** 移除资产前先问一次（字节仍在资产库，可撤销） */
      confirm: (o) => layers.confirm(o),
      /** 引用值的脸：显式 `_icon` 优先，缺省回落角色图标（页/标签/定义各有自己的形） */
      refIcon: (id) => {
        const b = kb.get(id)
        return b ? iconOf(b) : undefined
      },
      defs: () => [...kb.propDefs()],
      shortId: (id) => shortId(id),
      setValue: (b, propId, value) => void deps.getRegistry().invoke('core.props/set-value', { blockId: b.id, propId, value }, 'ui'),
      clearValue: (b, propId, opts) =>
        void deps
          .getRegistry()
          .invoke('core.props/clear-value', { blockId: b.id, propId, ...(opts?.drop ? { drop: true } : {}) }, 'ui'),
      // ⚠️ 两个去处显式声明（`target`），不按块类型猜：标签块既要有自己的值、又要声明给成员
      addOwnProp: (b, propId) =>
        void deps.getRegistry().invoke('core.props/add-field', { blockId: b.id, propId, target: 'own' }, 'ui'),
      createOwnDef: (b, label, kind, mode, format) => createDef(b, label, kind, 'own', mode, format),
      declareProp: (b, propId) =>
        void deps.getRegistry().invoke('core.props/add-field', { blockId: b.id, propId, target: 'declared' }, 'ui'),
      createDeclaredDef: (b, label, kind, mode, format, ownerTagId) =>
        createDef(b, label, kind, 'declared', mode, format, ownerTagId),
      declaredFields: (b) => [...kb.declaredFieldsOf(b.id)],
      danglingDeclaredFields: (b) => {
        const live = new Set(kb.declaredFieldsOf(b.id).map((d) => d.id))
        return declaredFieldIds(b)
          .filter((id) => !live.has(id))
          .map((id) => {
            const def = kb.getIncludingDeleted(id)
            return def ? { id, def } : { id }
          })
      },
      undeclareField: (b, propId, trigger) => {
        const roots = kb.roots()
        const cleanMembers = cleanableDeclarationMemberIds(b, propId, roots)
        const runUndeclare = (clearMemberValues: boolean): void => {
          void deps.getRegistry().invoke(
            clearMemberValues ? 'core.props/undeclare-with-values' : 'core.props/undeclare',
            { blockId: b.id, propId },
            'ui',
          )
        }
        if (cleanMembers.length === 0) {
          runUndeclare(false)
          return
        }
        const def = kb.getIncludingDeleted(propId)
        const label = def ? propLabel(def) || displayNameOf(def) || shortId(propId) : shortId(propId)
        layers.openMenu({
          rows: [
            {
              id: 'undeclare/keep',
              label: t('ui.props.undeclareKeep'),
              hint: t('ui.props.undeclareKeepHint'),
              icon: 'lucide:minus',
              onActivate: () => runUndeclare(false),
            },
            {
              id: 'undeclare/clear',
              label: t('ui.props.undeclareWithValues'),
              icon: 'lucide:eraser',
              hint: t('ui.props.undeclareValuesHint', { count: cleanMembers.length }),
              onActivate: () => {
                layers.confirm({
                  title: t('ui.props.undeclareValuesTitle', { label }),
                  body: t('ui.props.undeclareValuesBody', { count: cleanMembers.length }),
                  confirmLabel: t('ui.props.undeclareValuesConfirm'),
                  onConfirm: () => runUndeclare(true),
                })
              },
            },
          ],
          anchor: trigger?.getBoundingClientRect() ?? null,
          ...(trigger ? { trigger } : {}),
          title: t('ui.props.undeclareMenuTitle', { label }),
          width: MENU_WIDTHS.compact,
          searchable: false,
          onPick: () => undefined,
        })
      },
      moveDeclaredProp: (b, propId, beforeId) =>
        void deps
          .getRegistry()
          .invoke('core.props/move-declared', { blockId: b.id, propId, beforeId }, 'ui'),
      setDeclaredPropHidden: (b, propId, hidden) =>
        void deps
          .getRegistry()
          .invoke('core.props/set-declared-hidden', { blockId: b.id, propId, hidden }, 'ui'),
      setRepresentative: (b, propId) =>
        void deps.getRegistry().invoke('core.props/set-representative', { tagId: b.id, propId: propId ?? '' }, 'ui'),
      promoteDef: (defId) => void deps.getRegistry().invoke('core.props/promote-def', { defId }, 'ui'),
      copyExclusiveDef: (ownerTagId, defId) =>
        void deps.getRegistry().invoke('core.props/copy-def', { defId, ownerTagId }, 'ui'),
      /** 与命令侧同一个判据：`declaringTagsOf`（声明只住在标签上，来源是标签清单不是全森林） */
      declaringTagIds: (defId) => declaringTagsOf(defId, kb.tags()).map((b) => b.id),
      demoteDef: (defId, ownerTagId) =>
        void deps.getRegistry().invoke('core.props/demote-def', { defId, ownerTagId }, 'ui'),
      pickOwnerTag: (anchor, trigger, onPick) => {
        openTagChoice({
          layers,
          forest: kb.roots(),
          anchor,
          trigger,
          title: t('ui.props.pickOwnerTagTitle'),
          emptyText: t('ui.props.pickTagEmpty'),
          allowCreate: false,
          idPrefix: 'proptag-owner',
          onPick: (pick) => {
            if (pick.kind === 'tag') onPick(pick.id)
          },
        })
      },
      /**
       * **`ref` 值的选择器**（实现见上面的 `pickRefValue`）：从整片森林里挑一块。
       * 属性区与行内实例浮层共用同一份，候选集合不会分叉。
       */
      pickRef: pickRefValue,
      /** `asset` 值选本地文件：只入库拿 hash，写值仍走 `core.props/set-value` */
      pickAsset: (onPick, opts) => app.pickAssetValue(onPick, opts),
      /** `asset` 值直接粘贴图片：同一条入库路径，值控件按单值／多值裁量 */
      ingestAssetFiles: (files, onPick) => app.ingestAssetFiles(files, onPick),
      openAssetSource: openAssetSourceMenu,
      /** 多值 select：整份数组写回（每次勾选一次撤销） */
      pickChoice: (b, propId, current, onPick, anchor, trigger) => pickChoiceValue(b, propId, current, onPick, anchor, trigger),
      /** 开放目录取值（「浏览已有定义」）：可搜索菜单，点即用 */
      openDirMenu: (o) => openDirMenu(layers, o),
      /** 选项图标：同一份 catalog 现画成网格（可搜索、⊘、最近使用） */
      pickIcon: pickIconValue,
      recentColors: () => deps.prefs().recentColors,
      /** 页的脸（图标＋颜色）：开同一个块配置弹窗，脸面板直接展开 */
      pickFace: (b, anchor, trigger) => pickFace(b, anchor, trigger),
      refLabel: refLabelOf,
      /**
       * **ref 值的 inline 岛**（`_refView: 'inline'` 的值行，装配见 `RefIslandDeps`）。
       * 与挂载区/侧槽窗口同一套三件：写事务归活动编辑器（editorRun 的 fallback）、
       * 事件表是整份 viewEvents、焦点进来活动编辑器就是岛——键位与 op 归因都认它。
       */
      refIsland: {
        store: blocks,
        write: editorRun(run, () => deps.getEd()),
        blockOf: (id) => kb.get(id),
        wire: (editor, change) => deps.wireEditor(editor, change, 'props-ref-island'),
        onChange: () => {
          scheduleSave()
          scheduleBadge()
        },
        onFocus: (editor) => deps.setEd(editor),
      },
      toast: (text, kind) => app.toast(text, kind),
      /** 标签显示名（`#名`）：一次 O(1) 的索引读，UI 不扫森林。 */
      tagName: (id) => {
        const b = kb.get(id)
        return b ? displayNameOf(b) : id.slice(-6)
      },
      blockById: (id) => kb.get(id),
      // 显示名一次算好（同名属性带来源、仍重名带短 id）：UI 不逐行扫森林
      propLabels: () => propDisplayLabels(kb.roots()),
      fieldDeclarations: () => {
        const map = new Map<string, Block[]>()
        for (const tag of kb.tags()) {
          for (const propId of declaredFieldIds(tag)) {
            const list = map.get(propId)
            if (list) list.push(tag)
            else map.set(propId, [tag])
          }
        }
        return map
      },
      choices: {
        add: (defId, label) => propWrite('core.props/add-choice', { defId, label }),
        setLabel: (choiceId, label) => propWrite('core.props/set-choice-label', { choiceId, label }),
        move: (defId, choiceId, beforeId) => propWrite('core.props/move-choice', { defId, choiceId, beforeId }),
        setIcon: (choiceId, icon) => propWrite('core.props/set-choice-icon', { choiceId, icon }),
        setColor: (choiceId, color) => propWrite('core.props/set-choice-color', { choiceId, color }),
        setCardinality: (defId, cardinality) =>
          propWrite('core.props/set-choice-cardinality', { defId, cardinality }),
        setUiPosition: (defId, position) => propWrite('core.props/set-ui-position', { defId, position }),
        remove: (choiceId) => propWrite('core.props/delete-choice', { choiceId }),
        restore: (choiceId) => propWrite('core.props/restore-choice', { choiceId }),
        purge: (choiceId) => propWrite('core.props/purge-choice', { choiceId }),
        usage: (choiceId) => {
          const ids = deps.choiceUsageIds(choiceId)
          return ids === null ? -1 : ids.length
        },
        showUsers: async (choiceId, trigger) => {
          const ids = await deps.prepareChoiceUsage(choiceId)
          // 查询本身就是一次动作：零使用不弹空列表，行重画后直接露「彻底删除」
          if (ids === null) {
            deps.app.toast(t('ui.props.choice.usersUnreadable'), 'warn')
            return
          }
          if (ids.length === 0) return
          openNameChoice({
            layers,
            forest: kb.roots(),
            kind: 'ref',
            onlyIds: new Set(ids ?? []),
            anchor: trigger?.getBoundingClientRect() ?? null,
            ...(trigger ? { trigger } : {}),
            title: t('ui.props.choice.usersTitle'),
            emptyText: t('ui.props.choice.usersEmpty'),
            onPick: (pick) => {
              if (pick.kind === 'block')
                void deps.getRegistry().invoke('core.block/focus-block', { blockId: pick.id }, 'ui')
            },
          })
        },
      },
      setFormat: (defId, format) => propWrite('core.props/set-format', { defId, format }),
      setRollup: (defId, rollup) => propWrite('core.props/set-rollup', { defId, rollup }),
      setFormula: (defId, formula) => propWrite('core.props/set-formula', { defId, formula }),
      /**
       * 公式编辑走**自动化步骤参数同一条计算流**（`ui/block-ui/calc-flow.ts`）：
       * 来源菜单按类型表过滤、字面量时长三段输入全是同一份组件，不为公式再造第二台编辑器。
       * 浮层归这一层（菜单锚点为 null 与自动化身体同一个开法；字面量浮层跟随触发元素）。
       */
      editFormula: (def, current, trigger, onPick) => {
        openCalcFlowShared(
          {
            openMenu: (rows, onPickRow, title) => {
              layers.openMenu({ rows, title, onPick: onPickRow, anchor: null, width: MENU_WIDTHS.standard, searchable: false, focusSearch: false })
            },
            openAnchoredPopover: (anchorEl, build) => {
              layers.openPopover(
                (host) =>
                  build(host, () => layers.closePopover()),
                () => anchorEl.getBoundingClientRect(),
                undefined,
                { el: anchorEl },
              )
            },
            toast: (text, kind) => app.toast(text, kind),
            propDefs: () => kb.propDefs(),
            labelOfProp: (id) => {
              const d = kb.get(id)
              return d ? propLabel(d) || id : id
            },
            kindOfProp: (id) => {
              const d = kb.get(id)
              return d ? propKindOf(d) : undefined
            },
            nowLabel: () =>
              propKindOf(def) === 'date' && formatOf(def) !== 'datetime'
                ? t('ui.automation.valueToday')
                : t('ui.automation.valueNow'),
          },
          {
            targetPropId: def.id,
            targetKind: propKindOf(def),
            current: (current as ValueExpr | null) ?? null,
            anchorEl: trigger,
            // 结果落 number 的时长公式给自动档：省略 unit、规范分钟显示按量级选单位
            autoUnit: propKindOf(def) === 'number',
            onDone: (expr) => onPick(expr),
          },
        )
      },
      setTarget: (defId, target) => propWrite('core.props/set-target', { defId, target }),
      setTargetProp: (defId, targetPropId) =>
        propWrite('core.props/set-target-prop', { defId, targetPropId }),
      setUnit: (defId, unit) => propWrite('core.props/set-unit', { defId, unit }),
      /**
       * 汇总条件走**同一台查询条件树**（与查询块／切片同一份组件）：
       * 写入的是 `QueryNode`，树里能表达什么就能存什么；`$self` 的主语是被数的块。
       */
      editCondition: (def, current, trigger, onPick) => {
        deps.openSpecPopover({
          owner: { kind: 'block', blockId: def.id },
          anchor: () => (trigger.isConnected ? trigger.getBoundingClientRect() : null),
          spec: () => ({ where: current ?? { all: [] } }),
          showOptions: false,
          subject: 'candidate',
          note: t('ui.props.rollup.condNote'),
          onApply: (spec) => onPick(isEmptyWhere(spec.where) ? undefined : spec.where),
        })
      },
      setKind: (defId, kind) => propWrite('core.props/set-kind', { defId, kind }),
      /**
       * **`ref` 定义的候选标签**：浮层归这一层（与 `pickTagValue` 同一个选择器，
       * `allowCreate:false` —— 配约束是读操作的同伴，不该顺手往库里建标签）。
       * 已有清单当排除项：同一个标签不会出现两枚 chip。
       */
      pickRefTag: (exclude, onPick, anchor) => {
        openTagChoice({
          layers,
          forest: kb.roots(),
          anchor,
          title: t('ui.props.refDomain.addTag'),
          emptyText: t('ui.query.pickTagEmpty'),
          allowCreate: false,
          selectedIds: [...exclude],
          idPrefix: 'reftag',
          onPick: (pick) => {
            if (pick.kind === 'tag') onPick(pick.id)
          },
        })
      },
      /**
       * **候选域的手选块档**：往清单里加一个块（候选就是清单里这几个块本身）。
       *
       * **不列标签块**：标签是「分类」不是「内容块」，选了它值就会指向一个标签块；
       * 标签场景归标签档。`exclude` ＝ 已在清单里的块，不再出现在候选里
       * （同一块不会出现两枚 chip）。
       */
      pickRefAnchor: (exclude, onPick, anchor) => {
        const notTags = new Set<string>()
        for (const b of flatten({ roots: [...kb.roots()] })) if (!hasList(b, 'tag')) notTags.add(b.id)
        openNameChoice({
          layers,
          forest: kb.roots(),
          kind: 'ref',
          allowCreate: false,
          anchor,
          onlyIds: notTags,
          selectedIds: [...exclude],
          title: t('ui.props.refDomain.pickBlock'),
          emptyText: t('ui.props.refEmpty'),
          idPrefix: 'refanchor',
          onPick: (pick) => {
            if (pick.kind === 'block') onPick(pick.id)
          },
        })
      },
      /**
       * **候选域的查询档**：只列查询块。
       *
       * 域指向查询块而不是内联一份条件：一份定义可以给 N 条属性共用，构建器/看法/反链
       * 都是现成的；哪条属性用了这个域，看那个查询块的反链就有答案。
       */
      pickRefQuery: (onPick, anchor) => {
        const queries = new Set<string>()
        for (const b of flatten({ roots: [...kb.roots()] })) if (isQueryBlock(b)) queries.add(b.id)
        openNameChoice({
          layers,
          forest: kb.roots(),
          kind: 'ref',
          allowCreate: false,
          anchor,
          onlyIds: queries,
          title: t('ui.props.refDomain.pickQuery'),
          emptyText: t('ui.props.refEmpty'),
          idPrefix: 'refquery',
          onPick: (pick) => {
            if (pick.kind === 'block') onPick(pick.id)
          },
        })
      },
      setRefDomain: (defId, domain) => propWrite('core.props/set-ref-domain', { defId, domain }),
    }
  }

  /* ------------------------------------------------------------ 属性抽屉 */

  /**
   * **属性抽屉**：显式点出的管理面，宿主是 `layers.openDrawer`（整高右滑，看完即走）。
   *
   * 挂的是 `PropertiesPanel` 与同一份写入回调（上面 `makePropertiesDeps`）；
   * 抽屉**钉在打开时那一块上**——不跟焦点、不换中心、不动槽。
   *
   * **抽屉恒画完整属性**：值段行、声明段、添加入口全在，不因被检视块是不是屏幕
   * 聚焦根而抽走。行下管理档是另一块宿主（读态投影），加属性是 schema 变更，
   * 抽屉是它稳定的家；zoom 态「给这块加第一个字段」只从这里走，能力不随主体性分叉。
   *
   * ⚠️ 抽屉抬头已经写着「是谁」：面板的 title 槽给一个空元素占位（面板不写它）。
   * ⚠️ 钉住的块被删 ⇒ 整张抽屉关掉（`renderDrawer` 的判据），不留一个空壳。
   */
  let drawerBlockId: string | null = null
  let drawerPanel: PropertiesPanel | null = null
  /** 抽屉的根元素，跟着 `drawerPanel` 一起生灭；已开着时供 `focusPropRow` 定位 */
  let drawerRootEl: HTMLElement | null = null
  /** 抽屉当前聚焦的属性栏（带 `focusPropId` 的入口喂进来）；「同一栏再点一次＝收起」靠它判 */
  let drawerFocusPropId: string | null = null
  /**
   * 抽屉的两页：属性（默认）与视图。视图页只给**真正拥有视图**的块
   * （query / children）；embed 只有一个指针，铺轴会写到没人读的 `_views`。
   */
  let drawerTab: 'props' | 'view' = 'props'
  let drawerSubheadEl: HTMLElement | null = null
  let drawerTabsEl: HTMLElement | null = null
  let drawerPropsBtn: HTMLButtonElement | null = null
  let drawerViewBtn: HTMLButtonElement | null = null
  let drawerBodyEl: HTMLElement | null = null
  let drawerPropsPane: HTMLElement | null = null
  let drawerViewPane: HTMLElement | null = null
  let drawerViewTab: ViewTab | null = null
  /** 视图页钉在哪个块上；换块必须 dispose 旧轴面板（它的读闭包还指着旧 owner） */
  let drawerViewOwnerId: string | null = null

  const drawerBlock = (): Block | undefined =>
    drawerBlockId ? findInForest(deps.getWs().blocks, drawerBlockId) : undefined

  const canDrawerView = (b: Block): boolean =>
    !isEmbedBlock(b) && (isQueryBlock(b) || hasLiveChildren(b) || activeView(b) !== null)

  function disposeDrawerViews(): void {
    drawerViewTab?.dispose()
    drawerViewTab = null
    drawerViewOwnerId = null
  }

  function clearDrawerState(): void {
    disposeDrawerViews()
    drawerPanel = null
    drawerBlockId = null
    drawerRootEl = null
    drawerFocusPropId = null
    drawerTab = 'props'
    drawerSubheadEl = null
    drawerTabsEl = null
    drawerPropsBtn = null
    drawerViewBtn = null
    drawerBodyEl = null
    drawerPropsPane = null
    drawerViewPane = null
  }

  /** 视图页的当前视图 / 轴面板：延迟到真的切到这一页才构造（属性抽屉不付查询求值的税） */
  function buildViewTab(owner: ViewOwnerRef): ViewTab {
    drawerViewOwnerId = owner.kind === 'block' ? owner.blockId : null
    const vt = new ViewTab({
      read: () => {
        const cur = drawerBlock()
        if (!cur) return { views: [], activeId: '', sourceKey: '', configKey: '' }
        const d = owners.read(owner)
        const set = d ? readViewSet(d) : { views: [], active: null }
        const active = set.active ?? null
        const configKey = active
          ? JSON.stringify(active)
          : JSON.stringify({
              filter: d?.defaultFilter ?? null,
              display: d?.defaultDisplayProps ?? null,
              paths: d?.defaultShowPaths ?? null,
              group: d?.defaultGroup ?? null,
            })
        return {
          views: set.views,
          activeId: viewChoiceOf(d),
          sourceKey: `${cur.id}:${isQueryBlock(cur) ? 'query' : 'children'}`,
          configKey,
        }
      },
      switchTo: (viewId) => {
        deps.getRegistry().invoke('core.view/set-active', { owner, viewId }, 'drawer')
      },
      manage: (anchor, trigger) => deps.app.openViewMenu(owner, anchor, trigger, { hideOptions: true }),
      mount: (host) => deps.mountViewOptions(owner, host),
      openDirMenu: (o) => openDirMenu(layers, o),
    })
    drawerViewPane?.append(vt.root)
    return vt
  }

  function setDrawerTab(tab: 'props' | 'view'): void {
    if (!drawerPropsPane || !drawerViewPane) return
    if (tab === 'view' && !(drawerBlock() !== undefined && canDrawerView(drawerBlock()!))) return
    drawerTab = tab
    const selected = (el: HTMLButtonElement | null, on: boolean): void => {
      if (!el) return
      el.setAttribute('aria-selected', on ? 'true' : 'false')
    }
    selected(drawerPropsBtn, tab === 'props')
    selected(drawerViewBtn, tab === 'view')
    drawerPropsPane.hidden = tab !== 'props'
    drawerViewPane.hidden = tab !== 'view'
    if (drawerBodyEl) drawerBodyEl.scrollTop = 0
    if (tab === 'view') {
      const b = drawerBlock()
      if (!b) return
      if (drawerViewTab && drawerViewOwnerId !== b.id) disposeDrawerViews()
      if (!drawerViewTab) drawerViewTab = buildViewTab({ kind: 'block', blockId: b.id })
      drawerViewTab.sync()
    }
  }

  function syncDrawerTabs(): void {
    const b = drawerBlock()
    const can = b !== undefined && canDrawerView(b)
    if (drawerSubheadEl) drawerSubheadEl.hidden = !can
    if (drawerViewBtn) drawerViewBtn.hidden = !can
    if (!can && drawerTab === 'view') setDrawerTab('props')
  }

  function buildDrawerTabs(subhead: HTMLElement): void {
    drawerSubheadEl = subhead
    subhead.hidden = true
    drawerTabsEl = document.createElement('div')
    drawerTabsEl.className = 'drawer-tabs'
    drawerTabsEl.setAttribute('role', 'tablist')
    const mk = (tab: 'props' | 'view', label: string): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'drawer-tab'
      btn.setAttribute('role', 'tab')
      btn.dataset.tab = tab
      btn.textContent = label
      btn.addEventListener('click', () => setDrawerTab(tab))
      drawerTabsEl?.append(btn)
      return btn
    }
    drawerPropsBtn = mk('props', t('ui.drawer.tabProps'))
    drawerViewBtn = mk('view', t('ui.drawer.tabView'))
    subhead.append(drawerTabsEl)
  }

  /** 库一变就跟着刷；抽屉已被关掉就顺手清状态 */
  function renderDrawer(): void {
    if (!layers.drawerOpen()) {
      clearDrawerState()
      return
    }
    if (!drawerPanel) return
    const b = drawerBlock()
    if (!b) {
      layers.closeDrawer()
      clearDrawerState()
      return
    }
    syncDrawerTabs()
    drawerPanel.render()
    if (drawerTab === 'view') drawerViewTab?.sync()
  }

  /**
   * **把焦点送到抽屉里的某一栏**：点块下属性行的值 ⇒ 打开的就是那一栏。
   *
   * ⚠️ 必须在抽屉**已经挂进文档**之后调用：`openDrawer` 先 render 再挂载，
   *    render 里对游离节点 `focus()` 是空操作（与浮层同一条坑）。
   */
  function focusPropRow(root: HTMLElement, propId: string): void {
    const row = root.querySelector<HTMLElement>(`.prop-row[data-prop-id="${propId}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    row.querySelector<HTMLElement>('input, select, textarea, button')?.focus()
  }

  /**
   * **这次按下是不是「钉住那块的属性入口」**（抽屉外点关闭的豁免判据，归装配层判）：
   *
   * 按下入口时随后那一下 click 走 toggle（同一栏再点＝收起）或聚焦某一栏。
   * 要是在这里抢先把抽屉关掉，click 到 toggle 时抽屉已经关了、判据落空，
   * 入口就变成「点了没反应」（关了又开）。开还是收仍归 `openPropertiesDrawer`，
   * 这里只回答一件事：这一按是不是在对钉住的块说话。
   *
   * 入口分两族，判法也分两族：
   *   · **专职按钮**（行头属性钮、块下属性值对）：没有修饰键也直达 inspect，
   *     按形状认（各归其组件的 DOM 契约）；
   *   · **⌥ 点击全家**：落点由中央路由 `openActionOf` 算，被指的块各面自己带
   *     （引用 `data-ref-to`、面包屑、块标所在行、卡片……）。逐形状枚举必漏
   *     （块标那条就是漏网的，T44 抓到）⇒ 这里只问两个路由事实——落点算出来是
   *     不是 `inspect`、被指的块是不是钉住的那块；被指块从 `data-*` 协议现读，
   *     具体落点（开／收／聚焦）仍由路由那一条链决定，这里不复制第二份路由表。
   *
   * ⚠️ 没有钉住的块（诊断抽屉）⇒ 一律不豁免；抽屉根已不在文档里（被别的抽屉替换过）
   * 也一样——`drawerRootEl.isConnected` 是「这张抽屉还是属性抽屉吗」的当场判据，
   * 不靠一份可能已陈旧的登记。
   */
  function isDrawerOriginPress(el: HTMLElement, e: MouseEvent): boolean {
    if (!drawerBlockId || !drawerRootEl?.isConnected) return false
    const hostBlockIdOf = (node: Element): string | null =>
      node.closest('.blk')?.getAttribute('data-block-id') ??
      node.closest('[data-props-line-for]')?.getAttribute('data-props-line-for') ??
      null
    // 专职按钮（行头属性钮）：点它就是对这一行说话
    if (el.closest('[data-alias-action="props"]') && hostBlockIdOf(el) === drawerBlockId) return true
    // ⌥ 全家：路由算出的落点是 inspect、且被指的块正是钉住的那块
    if (openActionOf(e) === 'inspect') {
      const subject =
        el.closest('[data-ref-to]')?.getAttribute('data-ref-to') ??
        el.closest('[data-crumb-for]')?.getAttribute('data-crumb-for') ??
        el.closest('[data-note-host]')?.getAttribute('data-note-host') ??
        el.closest('[data-grp-open]')?.getAttribute('data-grp-open') ??
        el.closest('[data-ref-count-for]')?.getAttribute('data-ref-count-for') ??
        el.closest('[data-block-id]')?.getAttribute('data-block-id') ??
        null
      if (subject !== null && subject === drawerBlockId) return true
    }
    // 块下属性值对：点值子命中引用／链接时归事件层路由（去目标块／开链接），不豁免；
    // 剩下的是「看这一栏」——钉住的块上再点一次仍归 toggle。
    if (el.closest('[data-ref-to]') || el.closest('[data-open-url]')) return false
    const pair = el.closest('.blk-prop')
    if (pair && hostBlockIdOf(pair) === drawerBlockId) return true
    return false
  }

  const openPropertiesDrawer = (blockId: string, focusPropId?: string): void => {
    const b = findInForest(deps.getWs().blocks, blockId)
    if (!b) return
    /**
     * **同一块上再点一次＝收起**（toggle）：入口按钮就是这张抽屉的开关，
     * 「点了没反应」（先关再开同内容）在用户眼里等于坏了。另一块＝换内容。
     * 带 `focusPropId` 的入口同样 toggle，判的是**栏**：同一栏再点一次＝收起，
     * 另一栏＝把焦点挪过去——入口按钮就是开关，这条判据与不带栏的入口同一条。
     *
     * 例外：抽屉正停在「视图」页时，从属性入口点进来切回属性页，不关闭——
     * 用户点的是「属性」，不是开关；关抽屉仍有 ✕ / Esc。
     */
    if (drawerBlockId === blockId && layers.drawerOpen()) {
      if (focusPropId) {
        if (drawerTab === 'props' && drawerFocusPropId === focusPropId) {
          layers.closeDrawer()
          clearDrawerState()
          return
        }
        setDrawerTab('props')
        if (drawerRootEl) focusPropRow(drawerRootEl, focusPropId)
        drawerFocusPropId = focusPropId
        return
      }
      if (drawerTab === 'view') {
        setDrawerTab('props')
        return
      }
      layers.closeDrawer()
      clearDrawerState()
      return
    }
    disposeDrawerViews()
    drawerTab = 'props'
    drawerBlockId = blockId
    drawerFocusPropId = focusPropId ?? null
    drawerSubheadEl = null
    drawerTabsEl = null
    drawerPropsBtn = null
    drawerViewBtn = null
    drawerBodyEl = null
    drawerPropsPane = null
    drawerViewPane = null
    // 稳定管理面打开时，先撤掉瞬态的视图浮层：两份面板同时改同一个 owner 会互相盖住。
    // 宿主面（搜索浮层这类常驻工作面）不撤——抽屉是住在它上面做事，拆掉宿主等于点了没反应。
    if (!layers.popoverHostsMenus()) layers.closePopover()
    layers.openDrawer(
      blockLabel(b, (id) => kb.get(id)),
      (host) => {
        const root = document.createElement('div')
        root.className = 'props-drawer'
        const titleEl = document.createElement('span')
        titleEl.className = 'props-drawer-title'
        const body = document.createElement('div')
        body.className = 'properties-body'
        const add = document.createElement('button')
        add.type = 'button'
        add.className = 'props-add'
        root.append(titleEl, body, add)
        const propsPane = document.createElement('div')
        propsPane.className = 'drawer-pane drawer-pane-props'
        propsPane.append(root)
        const viewPane = document.createElement('div')
        viewPane.className = 'drawer-pane drawer-pane-view'
        viewPane.hidden = true
        drawerBodyEl = host
        drawerPropsPane = propsPane
        drawerViewPane = viewPane
        const panel = new PropertiesPanel(
          { root, title: titleEl, body, add },
          {
            ...makePropertiesDeps(() => (drawerBlockId ? findInForest(deps.getWs().blocks, drawerBlockId) : null)),
          },
          // ref 值一律画引用 chip（与行下管理档同一个默认）：inline 岛的机器
          // （`RefIslandDeps` ＋ `inlineRefIsland` 开关）整包留着——真要做原地编辑时
          // 只在这里打开，不在两条路径上各写一套值行。
        )
        drawerPanel = panel
        drawerRootEl = propsPane
        host.append(propsPane, viewPane)
        panel.render()
        syncDrawerTabs()
        setDrawerTab('props')
      },
      {
        subhead: buildDrawerTabs,
        // 任何一条出口关抽屉都当场清状态（✕／Esc／点外／块被删），不靠下一次 store 变更顺手带走
        onClose: () => clearDrawerState(),
      },
    )
    // 抽屉此时已挂进文档（`openDrawer` 同步 append），焦点才落得住
    if (focusPropId && drawerRootEl) focusPropRow(drawerRootEl, focusPropId)
  }

  /**
   * 重画时机：**库里那块的内容变了**。
   *
   * 触发点少而明确 —— 装载（换页 / 聚焦 / 翻日 / 换库，见 `loadPage`）、store 写入、
   * 面板自己的写入完成。光标移动、窗口失焦、点空白**都不在其中**。
   *
   * ⚠️ `blocks.subscribe` 仍要在：改标签/属性值之后行内容要跟着变。
   */
  let propertyTimer: number | null = null
  let cancelDrawerWait = (): void => {}
  function scheduleDrawer(): void {
    if (propertyTimer !== null) window.clearTimeout(propertyTimer)
    propertyTimer = window.setTimeout(() => {
      propertyTimer = null
      // 拖拽中的缩略图节点不能换：抽屉重画会取消原生拖拽，等拖完这一拍再画
      if (isAssetGalleryDragging()) {
        scheduleDrawer()
        return
      }
      cancelDrawerWait()
      cancelDrawerWait = whenRowsStill(renderDrawer)
    }, 60)
  }

  blocks.subscribe(() => scheduleDrawer())

  /* ------------------------------------------------------------ 挂载区（每段一个） */

  /**
   * **一条 tab 条 ＋ 一个 body**，挂在**每一段**末尾那个空槽里（`.sec-mount`）。
   *
   * 三件放在这里而不是组件里的知识：
   *   · **哪一段有挂载区**：单根（页 / zoom / 单日）＋ 日记流的每一段；
   *     N>1 的非日记（查询结果列表、多页并排）**没有**——那些屏上没有「一个对象」可言。
   *   · **实例按段根缓存**：段根不变就复用（切换/滚动不重建编辑器，撤销栈与选区都还在）。
   *   · **查询块／收藏块的结果视图**：被打开的那一个自己就是段根 ⇒ 那一段的槽里先放它的结果，
   *     再放挂载区。
   *
   * 日记流里**只有今天展开**：更早的天是一行摘要（`MountArea` 初始 `expanded`）。
   */
  type MountInstance = { area: MountArea; view: ViewHost | null; viewHostId: string }
  const mountInstances = new Map<string, MountInstance>()
  /**
   * 派生栏日历的锚日会话盒（按宿主＋来源一格）：改一次粒度就重建视图宿主，
   * 锚日住在日历实例字段里会被重建吞掉（点 11 月的格子落到今天）。盒子住装配层、
   * 跨重建存活；只是会话态，不落盘（与镜头配置分家——配置在条目上，锚只是「看到哪天」）。
   */
  const derivedAnchors = new Map<string, { date: string }>()
  const anchorBoxFor = (hostId: string, source: string): { date: string } => {
    const key = `${hostId}|${source}`
    let box = derivedAnchors.get(key)
    if (!box) {
      box = { date: '' }
      derivedAnchors.set(key, box)
    }
    return box
  }
  /**
   * **所有表面的 MountArea 按宿主登记**：中心段尾、侧槽窗口 body、引用 peek。
   * 看法/分组是「一个宿主一格」的设备状态，三个表面读同一格；继续点名实例会漏，
   * 所以改状态后一律问这张表，只刷宿主相同的那几台。
   */
  interface MountSurfaceEntry {
    area: MountArea
    host: () => Block | undefined
  }
  const mountSurfaces = new Set<MountSurfaceEntry>()
  const renderMountHost = (host: Block): void => {
    for (const entry of mountSurfaces) {
      if (entry.host()?.id !== host.id) continue
      // 会话缓存里睡着的那一台只记 dirty：回来时一次重排，别在不可见时拆 DOM
      if (entry.area.isParked()) entry.area.markDirty()
      else entry.area.render()
    }
  }
  const refreshAllMountEntries = (): void => {
    for (const entry of mountSurfaces) entry.area.refreshEntries()
  }
  /** 换排列后只重算折叠摘要那一行（不动 tab 条与 body、不抢焦点） */
  const refreshMountSummaries = (): void => {
    for (const entry of mountSurfaces) entry.area.refreshSummary()
  }

  /**
   * **离开屏 ≠ 销毁**：块 A 的段尾挂载区在 A 不再是段根时只 park，回到 A 再 resume
   * 同一实例。为什么：`MountArea` 的激活栏、展开栈、各栏视图宿主与「已装载」标记
   * 都住在实例里；一 dispose，回到 A 就退回第一栏并重查候选。
   *
   * 会话态：不落盘。上限防的是「浏览很多块」时把每块的面板 DOM 都留在内存里；
   * 换库时整批释放（库变了，旧块的 id 不再有意义）。
   */
  const MOUNT_KEEP_LIMIT = 16
  const parkedMounts = new Map<string, MountInstance>()
  let mountWs: Workspace | null = null
  /** 上一次渲染时中心是否「只聚焦一整天」；用于在进出聚焦时改这一台的展开档一次 */
  let focusedMountId: string | null = null

  /** 真正释放一台挂载区：退订、卸事件、摘 DOM。park 不走这里 */
  function disposeMount(inst: MountInstance): void {
    for (const ed2 of [inst.area.blockEditor, inst.view ? inst.view.editor : null]) {
      if (ed2 && deps.getEd() === ed2) deps.setEd(deps.getMainEd())
    }
    inst.view?.dispose()
    inst.view?.root.remove()
    inst.area.dispose()
    inst.area.root.remove()
  }

  /**
   * 段尾面板离开当前屏：摘下来收进会话缓存。
   *
   * 主视图体（`inst.view`）不跟着睡：它带自己的 store 订阅，留着会为不可见的一屏
   * 继续重画；用户要续的是**块底那一栏**。回来时 `renderMounts` 按现有分支重建它。
   */
  function parkMount(id: string, inst: MountInstance): void {
    for (const ed2 of [inst.area.blockEditor, inst.view ? inst.view.editor : null]) {
      if (ed2 && deps.getEd() === ed2) deps.setEd(deps.getMainEd())
    }
    inst.view?.dispose()
    inst.view?.root.remove()
    inst.view = null
    inst.viewHostId = ''
    inst.area.park()
    inst.area.root.remove()
    mountInstances.delete(id)
    parkedMounts.delete(id)
    parkedMounts.set(id, inst)
    while (parkedMounts.size > MOUNT_KEEP_LIMIT) {
      const oldest = parkedMounts.keys().next().value
      if (oldest === undefined) break
      const old = parkedMounts.get(oldest)!
      parkedMounts.delete(oldest)
      disposeMount(old)
    }
  }

  /** 关 tab 之后：会话缓存里不再被任何活引用指着的段根释放掉（上限之外的主动清理） */
  function retainMounts(live: ReadonlySet<string>): void {
    for (const [id, inst] of parkedMounts) {
      if (live.has(id)) continue
      parkedMounts.delete(id)
      disposeMount(inst)
    }
  }

  /**
   * 中心此刻是不是**只聚焦这一天**（不是日记流）。
   *
   * 日记流里「更早的天」折叠、摘要还可能因全空而隐身；那是扫读面的口径。
   * 聚焦一整天时下方面板就是这一屏的主内容，不能跟着流里的折叠/隐身走。
   */
  const shellKindOf = (host: Block): 'review' | 'day' | 'trash' | 'feed' | null => {
    if (!isJournal(host)) return null
    return deps.getMainEd().shellCols.find((c) => journalId(c.date) === host.id)?.kind ?? null
  }

  const focusedJournal = (host: Block): boolean => {
    if (!isJournal(host)) return false
    const roots = deps.getMainEd().doc.roots
    if (roots.length === 1 && roots[0]?.id === host.id) return true
    // 未物化/回收站的单日空天壳也是「聚焦这一整天」；日记流里的引用空天段不冒充聚焦
    const kind = shellKindOf(host)
    return kind === 'day' || kind === 'trash'
  }

  /**
   * 日记流里被引用但还没物化的空天段：与聚焦空天同形（落笔位 ＋ 挂载区），
   * 底部反链栏默认摊开列出引用它的块——它出现在流里就是因为有人引用它。
   */
  const feedShellHost = (host: Block): boolean => shellKindOf(host) === 'feed'

  /** 这一段该不该默认展开：日记流只展开今天（与引用空天段）；聚焦一整天始终展开。 */
  const expandedFor = (host: Block): boolean =>
    isJournal(host) ? focusedJournal(host) || feedShellHost(host) || journalDate(host) === todayISO() : true

  /**
   * **求值的上下文**（`$self` 指谁、结果剔除谁）。
   *
   * 三条规则写在一处，因为它们曾经被塞进同一个 `selfId`：
   *   · 查询块自己**不进**自己的结果（一张「所有任务」的表不该把自己算进去）；
   *   · 挂载宿主**不进**结果（那是位置的性质，不是条件的性质）；
   *   · `$self` 指查询块**所在的容器**，不是它自己（查询块通常是个叶子）。
   */
  const contextFor = (ownerBlockId: string): QueryContext => {
    const container = kb.parentOf(ownerBlockId)
    return {
      selfId: container?.id,
      excludeIds: [ownerBlockId],
    }
  }

  /** 挂载区里一栏的上下文：宿主就是 `$self` */
  const tabContextFor = (host: Block, targetId?: string): QueryContext => ({
    selfId: host.id,
    excludeIds: targetId ? [host.id, targetId] : [host.id],
  })

  /**
   * **露面（投影）的上下文**：锚在**露面块所在的容器**，结果里剔除露面块自己与源块。
   *
   * 与「这一块自己」和「挂载栏的宿主」都不同，理由只有一条：露面的位置是**这一次露面**
   * 给的 —— 同一个查询块投影到另一页，「本页的待办」就该是那一页的待办（这也是
   * 「把查询块当模板用」的全部实现）。剔除露面块自己是为了不让投影出现在自己的结果里。
   *
   * ⚠️ 镜像（children 源）不走这里：那棵子树没有 `$self` 可言。
   */
  const embedContextFor = (hostId: string, targetId: string): QueryContext => {
    const container = kb.parentOf(hostId)
    return { selfId: container?.id, excludeIds: [hostId, targetId] }
  }

  /**
   * **这一段要不要建视图宿主**。
   *
   * 判据按**源**分：只有 children/items 源的视图根（收藏块、激活了某张视图的块）
   * 才走段尾宿主。**身体画在自己行下的块不建**（`rowHasInlineViewBody`：查询源、
   * children 源激活视图——与侧槽窗口宿主的排除口径同一条）——段尾再来一台
   * 就是同一块挂两台。
   * 收藏块即使没有 `_activeView` 也要建 —— 它的默认看法是列表，不画出来
   * 用户就只看到一行摘要，而 `_items` 里的东西一个都看不见。
   */
  const wantsView = (host: Block): boolean =>
    isViewRoot(host) && !hasQueryBody(host) && !hasChildrenViewBody(host)

  /** 一个拥有者「显示的是哪一块」（center 表面：拥有者就是这一块） */
  const blockOf = (owner: ViewOwnerRef): Block | undefined => (owner.kind === 'block' ? blocks.find(owner.blockId) : undefined)

  /**
   * 标签显示名（`#名`）的现读入口：属性区、条件树等处共用一份，UI 不扫森林。
   */
  const tagNameOf = (id: string): string => {
    const b = kb.get(id)
    return b ? displayNameOf(b) : id.slice(-6)
  }

  /**
   * **查询/派生栏的批量菜单**：选择条上的「操作」开它。
   *
   * 目标集在**开菜单这一刻**固化（`targets`）；标签选择器打开后菜单已关，回调仍用
   * 同一份 id —— 不会因为用户中途滚动/刷新把目标换掉。每个动作一条命令，
   * 批量写与一次撤销在命令内部收口（标签/删除各自有 `-many` 命令）。
   */
  /** 条件编辑要的选择器与名字：反链面板与查询块同一份 */
  const conditionDeps = (owner: Block): ConditionDeps => ({
    owner,
    choices: (propId) => {
      if (propId === '_tags') return kb.tags().map((b) => ({ id: b.id, label: blockLabel(b, (id) => kb.get(id)), names: aliasesOf(b) }))
      const system = systemFieldChoices(propId, (id) => kb.get(id))
      if (system !== undefined) return system
      const def = kb.get(propId)
      if (!def) return []
      const records = allChoicesOf(def)
      const list = records.length > 0 ? records : kb.children(propId).map(legacyChoiceOf)
      return list.map((c) => ({ id: c.id, label: choiceDisplayLabel(c, def) }))
    },
    pickRef: (b, propId, current, onPick, anchor, trigger, opts) => pickRefValue(b, propId, current, onPick, anchor, trigger, opts),
    pickTag: pickTagValue,
    tagLabel,
    refLabel: refLabelOf,
    targetColor: (id) => {
      const b = kb.get(id)
      return b ? prop<string>(b, COLOR_PROP) : undefined
    },
    tagHasChildren: (id) => descendantTagIds(id, kb.roots()).size > 1,
    allTags: () => kb.tags().map((b) => ({ id: b.id, label: blockLabel(b, (id) => kb.get(id)), names: aliasesOf(b) })),
  })

  const openViewSelectionMenu = (ids: readonly string[], anchor: DOMRect, trigger: HTMLElement, action: PickAction = 'more'): void => {
    const targets = [...new Set(ids)].filter((id) => kb.get(id) !== undefined)
    if (targets.length === 0) return
    const count = targets.length
    const run = (name: string, args: Record<string, unknown>): void => {
      void deps.getRegistry().invoke(name, args, 'queryview')
    }
    if (action === 'copy') {
      run('core.editor/copy-block-text', { targetIds: targets })
      return
    }
    if (action === 'delete') {
      run('core.block/delete', { targetIds: targets })
      return
    }
    const batchKinds = new Set<PropKind>(['text', 'number', 'date', 'checkbox', 'select'])
    const batchSettable = (def: Block): boolean =>
      cardinalityOf(def) === 'one' && batchKinds.has(propKindOf(def))
    const propLabelOf = (def: Block): string => propLabel(def) || displayNameOf(def) || def.id.slice(-6)

    const openTagAdd = (asChild = true): void => {
      openTagChoice({
        layers,
        forest: kb.roots(),
        anchor,
        title: t('cmd.tags.add'),
        emptyText: t('ui.props.pickTagEmpty'),
        idPrefix: 'seltag',
        ...(asChild ? { asChild: true } : { trigger }),
        onPick: (pick) => {
          if (pick.kind === 'tag') run('core.tags/add-many', { targetIds: targets, tagId: pick.id })
          else run('core.tags/add-many', { targetIds: targets, name: pick.name })
        },
      })
    }
    const openTagRemove = (): void => {
      const present = new Set<string>()
      for (const id of targets) for (const tag of kb.tagsOf(id)) present.add(tag.id)
      if (present.size === 0) {
        app.toast(t('ui.props.pickTagEmpty'), 'info')
        return
      }
      openTagChoice({
        layers,
        forest: kb.roots(),
        anchor,
        title: t('cmd.tags.remove'),
        emptyText: t('ui.props.pickTagEmpty'),
        allowCreate: false,
        onlyIds: present,
        idPrefix: 'seltagrm',
        asChild: true,
        onPick: (pick) => {
          if (pick.kind === 'tag') run('core.tags/remove-many', { targetIds: targets, tagId: pick.id })
        },
      })
    }

    /** 选属性 → 值表单：两级都在一级菜单之上，父层不销毁 */
    const openPropertyValueForm = (def: Block): void => {
      const owner = targets[0] ? kb.get(targets[0]) : undefined
      if (!owner || !batchSettable(def)) return
      const kind = propKindOf(def)
      const row: FieldRow = {
        propId: def.id,
        label: propLabelOf(def),
        kind,
        ...(formatOf(def) !== undefined ? { format: formatOf(def) } : {}),
        cardinality: 'one',
        value: undefined,
        filled: false,
        def,
        sources: [],
        order: 0,
        ...(kind === 'select' ? { choices: choicesForDef(def) } : {}),
      }
      let value: unknown = undefined
      const overwrite = targets.reduce((n, id) => {
        const b = kb.get(id)
        return n + (b !== undefined && hasValue(b, def.id) ? 1 : 0)
      }, 0)
      const propDeps = makePropertiesDeps(() => owner)
      layers.openChildForm({
        title: row.label,
        render: (host, api) => {
          const valueHost = document.createElement('div')
          valueHost.className = 'layer-form-value'
          const note = document.createElement('p')
          note.className = 'layer-form-note'
          note.textContent = t('ui.view.propertyOverwrite', { count: overwrite })
          const actions = document.createElement('div')
          actions.className = 'layer-form-actions'
          const cancel = document.createElement('button')
          cancel.type = 'button'
          cancel.className = 'layer-form-cancel'
          cancel.textContent = t('ui.props.cancel')
          cancel.addEventListener('click', () => api.close())
          const apply = document.createElement('button')
          apply.type = 'button'
          apply.className = 'layer-form-primary'
          apply.textContent = t('ui.view.propertyApply', { count })
          apply.disabled = true
          /**
           * select 在批量表单里用**原生下拉**，不走属性行那套二级 picker：
           * 那套会再开一张根菜单，把一级批量菜单顶掉；这里同屏保住父层。
           */
          const editor =
            kind === 'select'
              ? pickOne({
                  className: 'prop-input',
                  placeholder: { value: '', label: t('ui.props.pending') },
                  options: (row.choices ?? []).map((choice) => ({
                    value: choice.id,
                    label: choiceDisplayLabel(choice, def),
                  })),
                  value: '',
                  onChange: (next) => {
                    if (next === '') {
                      value = undefined
                      apply.disabled = true
                      return
                    }
                    value = next
                    apply.disabled = false
                  },
                })
              : makeCellEditor(
                  row,
                  (v) => {
                    value = v
                    apply.disabled = false
                  },
                  propDeps,
                  owner,
                  'panel',
                )
          valueHost.appendChild(editor)
          actions.append(cancel, apply)
          host.append(valueHost, note, actions)
          apply.addEventListener('click', () => {
            if (value === undefined) return
            run('core.props/set-value-many', { targetIds: targets, propId: def.id, value })
            api.closeAll()
          })
        },
      })
    }

    const propertyRows = (): Row[] =>
      kb
        .propDefs()
        .filter(batchSettable)
        .sort((a, b) => propLabelOf(a).localeCompare(propLabelOf(b)))
        .map((def) => ({
          id: `selprop/${def.id}`,
          label: propLabelOf(def),
          ...(aliasesOf(def).length > 0 ? { search: aliasesOf(def).join(' ') } : {}),
          hint: t(`ui.props.kind.${propKindOf(def)}`),
          icon: 'lucide:list-filter',
          group: 'viewSel/1-value',
          opensChild: true,
          onActivate: () => openPropertyValueForm(def),
          keepOpen: true,
        }))
    const openPropertyPicker = (): void => {
      layers.openChildMenu({
        rows: propertyRows(),
        title: t('ui.view.propertyPickTitle'),
        searchable: true,
        emptyText: t('ui.view.propertyPickEmpty'),
        keepOpen: true,
      })
    }

    const openPropertyClear = (): void => {
      const forest = kb.roots()
      const derive = displayDeriveOf(forest)
      const present = new Map<string, { label: string; n: number }>()
      for (const id of targets) {
        const b = kb.get(id)
        if (!b) continue
        for (const row of fieldRows(b, forest, derive)) {
          const hit = present.get(row.propId)
          if (hit) hit.n += 1
          else present.set(row.propId, { label: row.label, n: 1 })
        }
      }
      if (present.size === 0) {
        app.toast(t('ui.view.propertyClearEmpty'), 'info')
        return
      }
      const rows: Row[] = [...present.entries()]
        .sort((a, b) => a[1].label.localeCompare(b[1].label))
        .map(([propId, info]) => ({
          id: `selprop-clear/${propId}`,
          label: info.label,
          search: aliasesOf(kb.get(propId)).join(' '),
          hint: String(info.n),
          icon: 'lucide:list-filter',
          group: 'viewSel/1-value',
          onActivate: () =>
            run('core.props/clear-value-many', { targetIds: targets, propId, drop: true }),
        }))
      layers.openChildMenu({
        rows,
        title: t('ui.view.propertyClearTitle'),
        searchable: true,
        emptyText: t('ui.view.propertyClearEmpty'),
      })
    }

    if (action === 'tag') {
      openTagAdd(false)
      return
    }
    if (action === 'prop') {
      layers.openMenu({
        rows: propertyRows(),
        anchor,
        trigger,
        title: t('ui.view.propertyPickTitle'),
        searchable: true,
        focusSearch: true,
        emptyText: t('ui.view.propertyPickEmpty'),
        onPick: () => undefined,
      })
      return
    }

    const rows: Row[] = [
      {
        id: 'sel/tag-add',
        label: t('cmd.tags.add'),
        icon: 'lucide:hash',
        group: 'viewSel/1-value',
        keepOpen: true,
        opensChild: true,
        onActivate: () => openTagAdd(),
      },
      {
        id: 'sel/tag-remove',
        label: t('cmd.tags.remove'),
        icon: 'lucide:hash',
        group: 'viewSel/1-value',
        keepOpen: true,
        opensChild: true,
        onActivate: openTagRemove,
      },
      {
        id: 'sel/tag-paste',
        label: t('cmd.tags.paste'),
        icon: 'lucide:clipboard-paste',
        group: 'viewSel/1-value',
        onActivate: () => run('core.tags/paste', { targetIds: targets }),
      },
      {
        id: 'sel/prop-set',
        label: t('ui.view.setProperty'),
        icon: 'lucide:list-filter',
        group: 'viewSel/1-value',
        keepOpen: true,
        opensChild: true,
        onActivate: openPropertyPicker,
      },
      {
        id: 'sel/prop-clear',
        label: t('ui.view.clearProperty'),
        icon: 'lucide:list-filter',
        group: 'viewSel/1-value',
        keepOpen: true,
        opensChild: true,
        onActivate: openPropertyClear,
      },
      { id: 'sel/copy-text', label: t('cmd.editor.copy-block-text'), icon: 'lucide:clipboard', group: 'viewSel/2-copy' },
      { id: 'sel/copy-image', label: t('cmd.export.image'), icon: 'lucide:image', group: 'viewSel/2-copy' },
      { id: 'sel/copy-refs', label: t('cmd.editor.copy-block-ref'), icon: 'lucide:link', group: 'viewSel/2-copy' },
      { id: 'sel/delete', label: `${t('cmd.block.delete')} · ${count}`, icon: 'lucide:trash', group: 'viewSel/3-delete' },
    ]
    layers.openMenu({
      rows,
      anchor,
      trigger,
      title: t('ui.view.selectionActions'),
      width: 300,
      searchable: false,
      onPick: (row) => {
        if (row.id === 'sel/copy-text') {
          run('core.editor/copy-block-text', { targetIds: targets })
          return
        }
        if (row.id === 'sel/copy-refs') {
          run('core.editor/copy-block-ref', { targetIds: targets })
          return
        }
        if (row.id === 'sel/copy-image') {
          run('core.export/image', { targetIds: targets })
          return
        }
        if (row.id === 'sel/delete') run('core.block/delete', { targetIds: targets })
      },
    })
  }

  function createView(
    owner: ViewOwnerRef,
    host: Block,
    binding?: ViewBindingRef,
    derived?: DerivedMode,
    opts?: {
      /** 表面只影响几何/抬头去重，不拥有配置（`inline`＝正文里查询块自己那一格） */
      surface?: ViewSurface
      /** 写事务的 source：内联体的编辑要用**拥有这一行的那台编辑器**（撤销/重画才对得上） */
      source?: () => BlockEditor | undefined
      /** 名字画到哪（只有投影给：块标那一行；见 `ViewHostDeps.titleInto`） */
      titleInto?: HTMLElement
    },
  ): ViewHost {
    const hostId = host.id
    const ownerBlock = blockOf(owner)
    /**
     * 求值上下文按**拥有者**分（与下面喂给 ViewHost 的同一份）：
     *   · tab 拥有者（local）是挂载表面 ⇒ `$self`＝**宿主块自己**；
     *     顶层宿主（日记的天、顶层页）也能当 `$self`，方向条件自己决定往下看多少。
     *   · 块拥有者（center 查询块）`$self` 指它所在的容器：查询块住在哪一页，
     *     `{up:{is:$self}}` 就是那一页之下；顶层没有容器 ⇒ `$self` 不可用（无条件即整库）。
     */
    const evalContext: QueryContext =
      binding?.kind === 'embed'
        ? embedContextFor(binding.blockId, hostId)
        : owner.kind === 'tab'
          ? tabContextFor(host, ownerBlock?.id)
          : contextFor(ownerBlock?.id ?? hostId)
    /**
     * 条件树字段覆盖率的分母：**树递来的草稿批次**（未完成行已摘掉）按本宿主的求值上下文
     * 现算。`batch === undefined` ＝ 没有可数的批次（一条完整的条件都没有／children 源）
     * ⇒ 全量平铺。`owners` 里没有 query ⇒ 这台宿主不是查询视图，批次无从谈起。
     */
    const fieldsFor = (batch: QuerySpec | undefined) => {
      if (derived) return queryFieldsOf(kb.roots(), fieldCoverageOfForest(kb.roots(), derived.records()))
      if (!batch || owners.read(owner)?.query === undefined) return queryFieldsOf(kb.roots())
      return queryFieldsOf(kb.roots(), fieldCoverageOfForest(kb.roots(), resolveRows(evaluateQuerySpec(batch, kb, evalContext), kb)))
    }
    const vh = new ViewHost(createViewHostEls(), {
      store: blocks,
      write: editorRun(run, () => opts?.source?.() ?? edOfMount(hostId)),
      kb,
      ...(deps.loadCandidateWindow ? { loadCandidateWindow: deps.loadCandidateWindow } : {}),
      owners,
      owner,
      ...(binding ? { binding } : {}),
      ...(derived ? { derived } : {}),
      host: () => blocks.find(hostId) ?? host,
      context: evalContext,
      surface: opts?.surface ?? (owner.kind === 'tab' ? 'mount' : 'center'),
      ...(opts?.titleInto ? { titleInto: opts.titleInto } : {}),
      onChange: () => {
        syncSections()
        scheduleSave()
        scheduleBadge()
      },
      onFocus: (editor) => deps.setEd(editor),
      /**
       * 投影抬头里的名字编辑器也是岛：它的菜单带着「这一次露面」的两条建块，
       * 而壳在 `source`（装载这一屏的编辑器）的 doc 里 ⇒ 把装载者一起递进去。
       */
      wire: (editor, change) =>
        deps.wireEditor(editor, change, 'query', false, opts?.source?.() ?? edOfMount(hostId)),
      // 页签身体是激活子块的真实位置（不是结果大纲/单元格）：行内身体按正文口径
      wireBody: (editor, change) =>
        deps.wireEditor(editor, change, 'query', true, opts?.source?.() ?? edOfMount(hostId)),
      // 读态卡的块下属性行：与编辑器同一个渲染器（密度/「怎么排」/白名单一份）
      propsLine: deps.propsLine,
      toast: (text, kind) => app.toast(text, kind),
      invoke: (name, args) => void deps.getRegistry().invoke(name, args, 'queryview'),
      openSelectionMenu: (ids, anchor, trigger, action) => openViewSelectionMenu(ids, anchor, trigger, action),
      /** 表粘贴等一批写：同一台编辑器开组、走它的 write 捕获，⌘Z 一步回 */
      batch: (fn) => {
        const ed = opts?.source?.() ?? edOfMount(hostId) ?? deps.getEd()
        ed.beginUndoGroup()
        try {
          fn(ed)
        } finally {
          ed.endUndoGroup('other')
        }
      },
      // 表头建列/改名：同一台单行名字浮层，贴着被点的按钮弹
      promptName: ({ anchor, trigger, title, value, placeholder, submitText, cancelText, onSubmit }) =>
        layers.openPopover(
          (box) =>
            renderNamePrompt(box, {
              title,
              value,
              placeholder,
              submitText,
              cancelText,
              onSubmit: (name) => {
                layers.closePopover()
                onSubmit(name)
              },
              onCancel: () => layers.closePopover(),
            }),
          anchor,
          () => {},
          trigger ? { el: trigger } : undefined,
        ),
      // 视图切换是下拉：贴着按钮弹「视图…」菜单（行仍由装配层现画）
      openViewMenu: (owner, anchor, trigger) => app.openViewMenu(owner, anchor, trigger),
      viewMenuModel: (owner) => deps.viewMenuModel(owner),
      conditionDeps: () => conditionDeps(blocks.find(hostId) ?? host),
      // 镜头面板：宽面下开、右槽左开（`placement` 由 ViewHost 按表面给）；
      // 宿主面：面板里的目录格开菜单住在面板之上，不拆面板
      openLens: ({ render, anchor, trigger, placement, onClose }) =>
        layers.openPopover(render, anchor, onClose, { el: trigger }, placement, { hostsMenus: true, align: 'right' }),
      openDirMenu: (o) => openDirMenu(layers, o),
      closeLens: () => layers.closePopover(),
      // 选项面板的「编辑默认」出口：声明层选择器
      openChildProps: (blockId, trigger?: HTMLElement) => app.showChildPropsPicker(blockId, trigger),
      project: (b, into) => deps.project(b, into),
      assetBody: (b, into) => deps.assetBody(b, into),
      pickGutter: (blockId, propId, anchor) => pickGutterValue(blockId, propId, anchor),
      clickGutter: (blockId, propId, anchor) => clickGutterValue(blockId, propId, anchor),
      // 行内查询体＝嵌一台 ViewHost（与正文行内体同一扇门；source 按此刻解析）
      mountViewBody: (b, into, source) => {
        const vh = mountBlockView(b, into, source, 'inline')
        return () => vh.dispose()
      },
      // 面级身体：编辑器无关的挂载直给；查询体在这台 ViewHost 内嵌（source 按此刻解析）
      mountAutomationBody: (b, into) => {
        const body = deps.rowBodyMounts.automationBody(b, into)
        return () => body.dispose()
      },
      mountDefBody: (b, into) => {
        const body = deps.rowBodyMounts.defBody(b, into)
        return () => body.dispose()
      },
      codeLangMenu: deps.rowBodyMounts.codeLangMenu('query'),
      codeWraps: (blockId) => codeWrapsOf(deps.prefs(), blockId),
      sql: deps.sqlPort,
      widget: deps.widgetPort,
      refClick: (hit, el, mods) => deps.refClick(hit, mods, el),
      ...(deps.atomClick ? { onAtomClick: (atom, el, mods) => deps.atomClick!(atom, el, mods) } : {}),
      openBlock: (id, place) => deps.openBlock(id, place),
      /**
       * 记录面的块菜单：与正文右键同一个请求形状，只把 target 换成
       * `{surface:'record'}`（块级 ctx、只放 `block` 域的行、每行带显式 blockId）。
       */
      blockMenu: (blockId, anchor, trigger) =>
        app.showMenu({
          kind: 'menu',
          prefix: 'block/',
          anchor,
          width: MENU_WIDTHS.standard,
          ...(trigger ? { trigger } : {}),
          target: { blockId, surface: 'record' },
        }),
      pickRef: (b, propId, current, onPick, anchor, trigger, opts) => pickRefValue(b, propId, current, onPick, anchor, trigger, opts),
      pickChoice: (b: Block, propId: string, current: string | readonly string[], onPick: (next: string | string[]) => void, anchor?: DOMRect, trigger?: HTMLElement) => pickChoiceValue(b, propId, current, onPick, anchor, trigger),
      pickAsset: (onPick, opts) => app.pickAssetValue(onPick, opts),
      ingestAssetFiles: (files, onPick) => app.ingestAssetFiles(files, onPick),
      openAssetSource: openAssetSourceMenu,
      activateAsset: activateAssetValue,
      confirm: (o) => layers.confirm(o),
      pickTag: pickTagValue,
      tagLabel,
      refLabel: refLabelOf,
      // 卡上块下属性行里的链接／外态资产：与正文外链同一个落点（白名单在那一层）
      openUrl: (url) => app.openExternal(url),
      // 选项显示名里 `· #名` 的解析（`select` 单元格与属性区同一份口径）
      tagName: tagNameOf,
      /**
       * 条件树的字段下拉：属性定义 ＋ **有值控件的系统槽**（`core/query-fields.ts` 一处给）；
       * 有覆盖率时按「这批结果里真有值的栏」排前（与分组下拉同一条原则）。
       * 引擎属性与没有值控件的系统槽不进下拉（它们仍可由 JSON 写成）。
       */
      fields: (batch) => fieldsFor(batch),
      /**
       * 分组列头／条件 chip 的**选项域**：`select` 的选项是定义块上的记录
       * （数组序＝选项序，含墓碑——值指向已删选项时名字仍要读得出，与 `choiceById`
       * 同一口径）；旧形状遗留（选项子块）回落读直接子块。
       * 其余属性没有固定值域 ⇒ 空表，列按「第一次出现」排。
       */
      choices: (propId) => {
        // 系统槽的选项域来自字段声明（`_callout` 的动态词表、`_lang` 的静态表、`_type` 的类型注册表）
        const system = systemFieldChoices(propId, (id) => kb.get(id))
        if (system !== undefined) return system
        const def = kb.get(propId)
        if (!def) return []
        const records = allChoicesOf(def)
        const list = records.length > 0 ? records : kb.children(propId).map(legacyChoiceOf)
        return list.map((c) => ({ id: c.id, label: choiceDisplayLabel(c, def) }))
      },
      /* 日历的「今天」：由装配层钉住，别让渲染器自己 `new Date()`（截图与断言会漂） */
      today: () => todayISO(),
    })
    return vh
  }

  /**
   * **把一个块的源视图挂进一个容器**（正文行的内联体／侧槽窗口的根视图）。
   *
   * 与段尾宿主共用全部 deps：上下文仍按拥有者算（`$self` 指它的容器），
   * 配置仍住那一块；`surface` 只决定几何与抬头去重，`source` 决定写事务落在哪台编辑器。
   * 调用方负责生命周期（`ViewHost` 有订阅与自己的编辑器）：
   * 内联体在换 DOM 前 `dispose()`；窗口在拆卡时 `dispose()`。
   */
  function mountBlockView(
    block: Block,
    into: HTMLElement,
    source: () => BlockEditor | undefined,
    surface: 'inline' | 'dock',
  ): ViewHost {
    const vh = createView({ kind: 'block', blockId: block.id }, block, undefined, undefined, { surface, source })
    into.appendChild(vh.root)
    vh.mount()
    return vh
  }

  /**
   * **把一个块的结果视图挂成「一次露面的身体」**（`surface: 'embed'`）。
   *
   * 与行内体同一台 `ViewHost`、同一份 deps；差在**绑定点**：这一次露面只存
   * 「指向谁（正文引用）＋ 选了哪张看法（`_look`）」，所以拥有者仍是源块、配置仍住源块，
   * 这一层只是把「这一次的选择」作为 binding 传进去（`resolveBoundView` 解它）。
   *
   * ⚠️ 上下文按**露面块**算（`embedContextFor`），不按源块：投影的 `$self`
   *    是「放它的地方」。这是「露面」与「镜像」在语义上唯一的分界。
   */
  function mountEmbedView(
    host: Block,
    target: Block,
    into: HTMLElement,
    source: () => BlockEditor | undefined,
    titleInto?: HTMLElement,
  ): ViewHost {
    const vh = createView(
      { kind: 'block', blockId: target.id },
      target,
      { kind: 'embed', blockId: host.id },
      undefined,
      { surface: 'embed', source, ...(titleInto ? { titleInto } : {}) },
    )
    into.appendChild(vh.root)
    vh.mount()
    return vh
  }

  /**
   * 派生栏切看法：写**设备状态**（不是 `_mounts`），并重画这一栏。
   *
   * 键按宿主分开（`block:<id>:<source>` / `journal:<source>`）：换块、跨天就是另一格。
   * `outline` 是**删掉这一格**而不是写 `'outline'` —— 「没选过」与「选了默认」不是一回事。
   */
  function setDerivedKind(host: Block, source: DerivedSource, kind: DerivedViewKind): void {
    const mountHost = mountHostOf(host)
    const key = mountViewKey(mountHost, source)
    if (kind === 'outline') delete deps.prefs().mountViews[key]
    else deps.prefs().mountViews[key] = kind
    deps.scheduleDeviceSave()
    // 设备状态是一格、每个宿主每台都读它：按宿主问注册表（窗口/peek 也会跟上）
    renderMountHost(host)
  }

  /**
   * 一台挂载区落在哪个「表面」上，差异只收在这几条里。
   *
   * 挂载区落在中心段尾、侧槽窗口 body、引用 peek 三个表面。写路径、判据、命令
   * 全部同一份 —— 差异若散在别处各写一遍，就是同一件事两个答案。
   */
  interface MountSurface {
    /** 这一面的宿主（段根，或右槽的当前对象） */
    host: () => Block | undefined
    /** 写事务的 source：发起写的那台编辑器（见 `editorRun` 的注释） */
    edSource: () => BlockEditor | undefined
    /** 事件表与命令的来源标记（op 归因） */
    via: string
    /** 栏内视图体的表面（几何/条件树开合状态按表面各记） */
    viewSurface: ViewSurface
    /** 块的行内结果要不要在这一面渲染（右槽窗口渲染，中心段尾不渲染） */
    inlineViewBodies: boolean
    /** 首帧激活哪一栏（钉死反链的浮层用，避免先画第一栏再切两遍） */
    initialTab?: string
    /** 这一面在本次运行里的位置（首行折叠会话记忆的隔离键） */
    foldScope?: () => string
    /** 初始展开（中心：日记只有今天；右槽：恒展开） */
    expanded: boolean
    /** 折叠摘要只留展开入口、不报第一栏条数（瀑布流的多天并排；中心 日记 非单列才给） */
    plainSummary?: () => boolean
    /**
     * 这一面**没有折叠态**：header 恒在，不画收起钮、关不掉（`setOpen(false)` 被拒）。
     * 中心面按 `expandedFor` 同一份判据动态给（今天/聚焦整天/普通块）；摘要档的面
     * （过去天、右槽窗口）给 false，照旧一收起就剩摘要行。hover 预览给 true（它本来就没 tab 条）。
     */
    foldless?: () => boolean
    /** 建栏/物化收尾：焦点交回编辑器（⌘Z 键位认它，挂在 editorTextFocus） */
    refocus: () => void
    /** 建栏/物化收尾：这一面切到新栏（激活页签每个表面各记自己的） */
    activate: (tabId: string) => void
    /** 写设备/条目状态之后重画**这一面**（右槽卡、引用浮层各是不同实例） */
    renderSurface: () => void
    /**
     * 这一面接不接批量选择（缺省接）。引用 peek 不接：它是 hover 就看一眼的预览面，
     * 选择与批量是一次要坐得住的多步意图；它连派生抬头（全选入口）都裁掉了。
     */
    selectable?: boolean
    /**
     * 这一面按默认视图呈现（原生大纲、默认镜头、不分组）。引用 peek 传 true：
     * 它没有看法/镜头/分组入口，跟随工作面的设备状态只会变成看不到也改不了的隐藏状态。
     */
    defaultView?: boolean
    showEmptyState?: boolean
    /**
     * 这一面的活动编辑器槽（可选）：给了＝焦点/销毁走这一份（如块链接预览与它的块面共用
     * 一槽），不给＝照旧切全局活动编辑器（徽标反链浮层走这条，行为不动）。
     */
    focus?: { onFocus: (editor: BlockEditor) => void; onDispose: (editor: BlockEditor) => void }
  }

  /**
   * 改指向：选一个目标块，把「指向当前宿主」的指针改过去（反链栏＝引用 kinds，成员栏＝tag）。
   * 只动选中的那几条，动几处、共几处在选择器标题里预告；
   * 选中的里面一处都没有就不开选择器，直接说明——为没有事可选的动作开一层浮层是噪声。
   */
  function handleRetarget(
    spec: MountSurface,
    surface: 'refs' | 'members',
    anchor: DOMRect,
    trigger: HTMLElement,
    scope: RetargetScope,
  ): void {
    const host = spec.host()
    if (!host) return
    const fromId = host.id
    const baseKinds: readonly RetargetKind[] =
      surface === 'members' ? ['tag'] : ['inline', 'property', 'tagMention']
    // kind chip 只收窄边种类（不是块集）：同块多种边时，其他种类不跟着动
    const kinds: readonly RetargetKind[] = scope.refKind
      ? baseKinds.filter((k) => k === scope.refKind)
      : baseKinds
    // chip 选在摘录上：交集为空不是「没有引用」，是指向带 locator 的出处改不得，须说清哪件事
    if (kinds.length === 0) {
      app.toast(t('ui.mount.retargetCites'), 'warn')
      return
    }
    const onlyFromIds = new Set(scope.ids)
    const edgesNow = kb.relationsTo(fromId)
    const totalNow = retargetEdgeCount(edgesNow, { kinds: baseKinds })
    const scopedNow = retargetEdgeCount(edgesNow, { kinds, onlyFromIds })
    if (scopedNow === 0) {
      app.toast(t('ui.mount.retargetEmpty'), 'warn')
      return
    }
    openNameChoice({
      layers,
      forest: kb.roots(),
      kind: surface === 'members' ? 'tag' : 'ref',
      allowCreate: false,
      excludeIds: [fromId],
      anchor,
      trigger,
      title: t('ui.mount.retargetPickTitle', { count: scopedNow, total: totalNow }),
      emptyText: t('ui.mount.retargetPickEmpty'),
      idPrefix: 'retarget',
      onPick: (pick) => {
        // 反链栏 kind:'ref' 给 {kind:'block'}；成员栏 kind:'tag' 给 {kind:'tag'}；'create' 不选
        const toId = pick.kind === 'create' ? '' : pick.id
        if (!toId) return
        // 走编辑器的写入口：它把事务的 undo 捕获并进当前动作袋，finishUndoEntry 记成一步。
        // 直接 kb.tx 只改内存、不记撤销（上一版 ⌘Z 无效的坑）。
        const ed = spec.edSource() ?? deps.getMainEd()
        ed.beginUndoEntry()
        let done = false
        let count = 0
        let blocked = 0
        try {
          ed.write((tx) => {
            const edges = kb.relationsTo(fromId)
            const plan = planRetarget(fromId, toId, { edges, find: (id) => kb.get(id), kinds, onlyFromIds })
            if (plan.blocked.length > 0 || plan.total === 0) {
              blocked = plan.blocked.length
              return
            }
            applyRetargetPlan(plan, tx)
            count = plan.total
            done = true
          }, ed)
        } finally {
          ed.finishUndoEntry('other')
        }
        if (!done) {
          app.toast(
            t(blocked > 0 ? 'ui.mount.retargetBlocked' : 'ui.mount.retargetEmpty'),
            'warn',
          )
          return
        }
        app.toast(t('ui.mount.retargetDone', { count }), 'ok')
        spec.renderSurface()
      },
    })
  }


  function createMountArea(spec: MountSurface): MountArea {
    let entry: MountSurfaceEntry | undefined
    const area = new MountArea({
      store: blocks,
      write: editorRun(run, spec.edSource),
      kb,
      createDerivedStream: deps.createDerivedStream,
      owners,
      journalMounts: () => journalMounts(),
      ...(deps.libraryId ? { repoId: deps.libraryId } : {}),
      ...(deps.folds ? { folds: deps.folds } : {}),
      ...(spec.foldScope ? { foldScope: spec.foldScope } : {}),
      host: spec.host,
      initialTab: spec.initialTab,
      // 面能力：预览面不接批量选择（判据在 `MountSurface.selectable`）
      selectable: spec.selectable !== false,
      // 面能力：预览面恒按默认视图呈现（判据在 `MountSurface.defaultView`）
      defaultView: spec.defaultView === true,
      onChange: () => {
        syncSections()
        scheduleSave()
        scheduleBadge()
      },
      // 焦点进挂载区 ⇒ 活动编辑器就是那一个（键位走命令层，认的是它）；预览类面可自带一份槽
      onFocus: spec.focus ? (editor) => spec.focus!.onFocus(editor) : (editor) => deps.setEd(editor),
      ...(spec.focus
        ? {
            onDispose: () => {
              const ed = area.blockEditor
              if (ed) spec.focus!.onDispose(ed)
            },
          }
        : {}),
      invoke: (name, args) => {
        void deps.getRegistry().invoke(name, args, spec.via)
      },
      toast: (text, kind) => app.toast(text, kind),
      // 与正文同一套事件（点引用/块标/右键菜单/`#`·`@` 补全），装配层只给这一份
      wire: (editor, change) => deps.wireEditor(editor, change, spec.via, spec.inlineViewBodies),
      onAddTab: (id) => addLocalQueryTab(id, spec),
      onMaterializeTab: (id, source, _anchor, opts) => materializeDerivedTab(id, source, opts, spec),
      // 镜头面板的浮层外壳：右槽（`dock`）向主内容一侧开，不盖住这一栏的行
      surface: spec.viewSurface,
      // 镜头面板是宿主面：里面的目录格开菜单住在面板之上，不拆面板
      openPopover: (render, anchor, trigger, placement, onClose) =>
        layers.openPopover(render, anchor, onClose, trigger, placement, { hostsMenus: true, align: 'right' }),
      closePopover: () => layers.closePopover(),
      conditionDeps: (hostBlock) => conditionDeps(hostBlock),
      openDirMenu: (o) => openDirMenu(layers, o),
      openSelectionMenu: (ids, anchor, trigger, action) => openViewSelectionMenu(ids, anchor, trigger, action),
      onRetarget: (surface, anchor, trigger, scope) => handleRetarget(spec, surface, anchor, trigger, scope),
      // 大纲分支的切换下拉：与视图宿主那条同一个菜单（装配层现画行，这里只给锚点）
      derivedKind: (hostBlock, source) => {
        const mountHost = mountHostOf(hostBlock)
        return readMountView(deps.prefs().mountViews, mountHost, source)
      },
      setDerivedKind: (hostBlock, source, kind) => setDerivedKind(hostBlock, source, kind),
      derivedGroup: (hostBlock, source) => {
        const mk = mountViewKey(mountHostOf(hostBlock), source)
        return deps.prefs().mountGroups[mk] ?? ''
      },
      setDerivedGroup: (hostBlock, source, key) => {
        const mk = mountViewKey(mountHostOf(hostBlock), source)
        if (key === '') delete deps.prefs().mountGroups[mk]
        else deps.prefs().mountGroups[mk] = key
        deps.scheduleDeviceSave()
        // 设备状态是一格、按宿主同刷（与看法切换同一条）
        renderMountHost(hostBlock)
      },
      setDerivedLens: (hostRef, source, patch) => {
        const args: Record<string, unknown> = { host: hostRef, source }
        if (patch.where !== undefined) args.where = patch.where
        if (patch.filter !== undefined) args.filter = patch.filter
        if (patch.sort !== undefined) args.sort = patch.sort
        if (patch.showPaths !== undefined) args.showPaths = patch.showPaths
        if (patch.calendar !== undefined) args.calendar = patch.calendar
        if (patch.displayProps !== undefined) args.displayProps = patch.displayProps
        if (patch.cards !== undefined) args.cards = patch.cards
        void deps.getRegistry().invoke('core.mount/set-derived-lens', args, spec.via)
        // 条目写入之后**这一面**要跟上（块宿主的 `_mounts` 与日记宿主的 prefs 不是同一条订阅）
        spec.renderSurface()
        return true
      },
      onRemoveTab: (mountHost, tabId) => {
        void deps.getRegistry().invoke('core.mount/remove', { host: mountHost, tabId }, spec.via)
        // 摘完当场重排：栏是模型/设备状态里的一格，DOM 不会自己知道
        renderMounts()
      },
      /**
       * **改名**：浮层贴着那一栏弹，输入框里先填当前名字（改一半能看见原样）。
       *
       * 与 `core.view/rename` 同一条形状：输入 → 命令（可撤销、落盘只有一处）→ 当场重排。
       * 空名字在 `renderNamePrompt` 里就挡住（提交按钮不响应），命令层再挡一次。
       */
      onRenameTab: (mountHost, tabId, trigger) => {
        const cur = owners.entriesOf(mountHost).find((e) => e.id === tabId)
        if (!cur || cur.kind !== 'local') return
        layers.openPopover(
          (box) =>
            renderNamePrompt(box, {
              title: t('ui.mount.rename'),
              value: cur.label,
              placeholder: t('ui.mount.newTabName'),
              submitText: t('ui.mount.renameApply'),
              cancelText: t('ui.mount.renameCancel'),
              onSubmit: (label) => {
                layers.closePopover()
                void deps.getRegistry().invoke('core.mount/rename', { host: mountHost, tabId, label }, spec.via)
                // 栏名是模型/设备状态里的一格，DOM 不会自己知道（与摘掉同一笔重排）
                renderMounts()
              },
              onCancel: () => layers.closePopover(),
            }),
          () => (trigger.isConnected ? trigger.getBoundingClientRect() : null),
        )
      },
      onMoveTab: (mountHost, tabId, targetId, place) => {
        void deps.getRegistry().invoke('core.mount/move', { host: mountHost, tabId, targetId, place }, spec.via)
        // 顺序是那一格数组的顺序 ⇒ 写完整排一次（与摘掉同一条重排路径）
        renderMounts()
      },
      /** 非大纲那一栏的视图体：local ⇒ 拥有者就是这一栏（配置住在它自己身上） */
      createView: (mountHostBlock, entry, derivedRecords, derivedSort) => {
        const mountHost = mountHostOf(mountHostBlock)
        if (entry.kind === 'local') {
          const owner: ViewOwnerRef = { kind: 'tab', host: mountHost, tabId: entry.id }
          // 表面与写事务 source 都按这台挂载区自己的口径：右槽卡的栏体写的是卡里的编辑器
          return asBody(
            createView(owner, mountHostBlock, undefined, undefined, {
              surface: spec.viewSurface,
              source: spec.edSource,
            }),
          )
        }
        if (entry.kind === 'derived') {
          /**
           * **派生栏**：借用视图宿主的渲染器，但不给它拥有者。
           * 看法来自设备状态、数据现算、抬头与「⋯」由挂载区画（那一台不画自己的抬头）。
           */
          const kind = readMountView(deps.prefs().mountViews, mountHost, entry.source)
          if (kind === 'outline' || !derivedRecords) return null
          const explainKey =
            entry.source === 'refs'
              ? 'ui.mount.why.refs'
              : entry.source === 'created'
                ? 'ui.mount.why.created'
                : entry.source === 'members'
                  ? 'ui.mount.why.members'
                  : entry.source === 'membersRefs'
                    ? 'ui.mount.why.membersRefs'
                    : entry.source === 'same'
                      ? 'ui.mount.why.same'
                      : 'ui.mount.why.mentions'
          return asBody(
            createView({ kind: 'block', blockId: mountHostBlock.id }, mountHostBlock, undefined, {
              // 哪个非大纲看法，烤进这份派生模式里（配置由视图宿主现造，不落盘）
              kind,
              /**
               * 列表/表格与大纲读**同一份 chips**（挂在挂载区实例上）：两处各算各的
               * 就会出现两批行。⚠️ 经**注册表**晚读、不引上面那个 `area`：
               * 挂载区的构造函数会当场画第一屏，设备状态里存着表格看法时，这条路
               * 在 `area` 还没初始化完就走进来（构造期状态必是空筛选，缺省值即真值）。
               */
              // 派生视图必须由挂载区给出同一行窗口；漏接时宁可落到不支持，也不静默跑全量查询
              records: derivedRecords,
              displayProps: entry.displayProps ?? derivedDisplayProps(entry.source),
              ...(entry.displayProps ? { displayOverride: entry.displayProps } : {}),
              // 分组键与看法同层（设备状态）；下拉由挂载区抬头画，这里只带渲染用的键
              groupBy: deps.prefs().mountGroups[mountViewKey(mountHost, entry.source)] ?? '',
              ...(entry.calendar ? { calendar: entry.calendar } : {}),
              ...(entry.cards ? { cards: entry.cards } : {}),
              sort: () => derivedSort?.() ?? entry.sort,
              ...(entry.source === 'refs' || entry.source === 'members'
                ? {
                    retarget: (ids: readonly string[], el: HTMLElement) =>
                      handleRetarget(spec, entry.source === 'refs' ? 'refs' : 'members', el.getBoundingClientRect(), el, { ids }),
                  }
                : {}),
              setKind: (k) => setDerivedKind(mountHostBlock, entry.source, k),
              // 粒度钻取走镜头格（与 setSort 同一条）：写伪视图的 set-calendar 在派生栏查不到条目、静默拒绝
              setCalendarMode: (calendar) => {
                void deps
                  .getRegistry()
                  .invoke('core.mount/set-derived-lens', { host: mountHost, source: entry.source, calendar }, spec.via)
                spec.renderSurface()
              },
              calendarAnchor: anchorBoxFor(mountHostBlock.id, entry.source),
              setSort: (sort) => {
                void deps
                  .getRegistry()
                  .invoke(
                    'core.mount/set-derived-lens',
                    { host: mountHost, source: entry.source, sort },
                    spec.via,
                  )
                spec.renderSurface()
              },
              explain: t(explainKey),
            }, { surface: spec.viewSurface, source: spec.edSource }),
          )
        }
        return null
      },
      expanded: spec.expanded,
      showEmptyState: spec.showEmptyState,
      plainSummary: spec.plainSummary,
      foldless: spec.foldless,
      // 退册：窗口关闭/段收走/peek 换实例后，注册表不能留下死引用
      onDispose: () => {
        if (entry) mountSurfaces.delete(entry)
      },
    })
    entry = { area, host: spec.host }
    mountSurfaces.add(entry)
    return area
  }

  /**
   * 中心段尾的那一台：宿主固定为段根，其余差异按中心表面的口径给。
   */
  function createMount(host: Block): MountInstance {
    const hostId = host.id
    const area = createMountArea({
      // 空天壳的宿主不在库里：用同一日期造一个只读投影给挂载区读（entries/反链按 id 查）
      host: () => blocks.find(hostId) ?? (isJournal(host) ? mkJournalBlock(journalDate(host)) : undefined),
      // 睡着的那一台仍是这一块面板的写源：待收的编辑不该掉到正文那台编辑器上
      edSource: () =>
        (mountInstances.get(hostId) ?? parkedMounts.get(hostId))?.area.blockEditor ?? undefined,
      via: 'mount',
      viewSurface: 'mount',
      inlineViewBodies: false,
      expanded: expandedFor(host),
      // 日记流（瀑布流）里折叠的更早的天：摘要不报「反链 0 条」，只留展开入口。
      // 不按排列分叉——单列与横排/网格都是同一条流；**聚焦一整天不是流**（见 focusedJournal）。
      plainSummary: () => isJournal(host) && !focusedJournal(host) && !feedShellHost(host),
      // 无折叠面与默认展开同一份判据：今天/聚焦整天/普通块恒在 header；过去天走摘要档
      foldless: () => expandedFor(host),
      foldScope: () => `center:${hostId}`,
      refocus: refocusAfterMountOp,
      activate: (tabId) => mountInstances.get(hostId)?.area.activateTab(tabId),
      renderSurface: () => mountInstances.get(hostId)?.area.render(),
    })
    const view = wantsView(host) ? createView({ kind: 'block', blockId: host.id }, host) : null
    return { area, view, viewHostId: view ? hostId : '' }
  }

  /**
   * **侧槽窗口 body 尾部的那一台**：宿主钉在窗口这一块，不跟上下文展开的临时祖先走。
   * 右槽一律默认折叠：这一面的主任务是读/改这一块，查询面板是次要动作；摘要行仍报第一栏计数。
   * 用户显式展开后留在该实例（`setOpen` 是视图状态），再 reveal 不强制折回；中心段尾仍用 `expandedFor`。
   * 其余差异按「非中心表面」的 dock 档给（与中心共用同一份判定）；局部惰性：
   * 构造期还没有 area，回调在触发时才从闭包取。
   */
  function createWindowMountArea(block: Block, scopeKey?: string): MountArea {
    const hostId = block.id
    let area: MountArea | undefined
    area = createMountArea({
      host: () => blocks.find(hostId),
      edSource: () => area?.blockEditor ?? undefined,
      via: 'dock',
      viewSurface: 'dock',
      inlineViewBodies: true,
      expanded: false,
      // 右槽窗口维持摘要档：卡窄、面板是次要动作，默认折叠（与中心无折叠面分档）
      foldless: () => false,
      foldScope: () => `dock:${scopeKey ?? hostId}`,
      refocus: refocusAfterMountOp,
      activate: (tabId) => area?.activateTab(tabId),
      renderSurface: () => area?.render(),
    })
    return area
  }

  /**
   * **行尾徽标 hover 浮层＝另一个非中心表面**：与块底栏、侧槽窗口共用同一台 `createMountArea`。
   *
   * 宿主是**被 hover 的那个块**（不是段根）—— 这正是浮层能就地显示任意块反链的原因：
   * 块底那台按段根建，窗口按窗口块建，这里按徽标所属块建。差异只在这一个 getter。
   * `viewSurface` 复用 `dock` 档：都是「非中心表面」，几何／条件树状态各自记，
   * 不为此新增一档 `ViewSurface`（那会让每个按表面分派的地方都多一个分支）。
   *
   * ⚠️ 调用方必须**持久持有**返回的 `area`：浮层每次 hover 只把 `area.root` 搬家，
   *    不重建 DOM。重建一次就换一台 `EditableBlock` ⇒ 撤销栈、编辑期、焦点全丢。
   */
  function createRefPeekArea(
    target: () => string,
    focus?: { onFocus: (editor: BlockEditor) => void; onDispose: (editor: BlockEditor) => void },
    /** 虚拟宿主（未创建的 journal 天）：不在库里时给 MountArea 一个只读投影宿主 */
    hostOverride?: () => Block | undefined,
    showEmptyState = false,
  ): MountArea {
    let area: MountArea | null = null
    area = createMountArea({
      ...(focus ? { focus } : {}),
      host: () => hostOverride?.() ?? blocks.find(target()),
      edSource: () => area?.blockEditor ?? undefined,
      via: 'ref-peek',
      viewSurface: 'dock',
      inlineViewBodies: false,
      // 反链浮层首帧就在反链栏，不先画一遍页宿主的「成员」
      initialTab: derivedTabId('refs'),
      showEmptyState,
      expanded: true,
      foldless: () => true,
      foldScope: () => `peek:${target()}`,
      // 只答「谁引用了这一块」：批量去点徽标后的底部反链栏／右槽窗口（那里是持久面）
      selectable: false,
      // 预览永远给完整的一组引用：不跟随底部栏的看法/镜头/分组（它没有改回来的入口）
      defaultView: true,
      refocus: refocusAfterMountOp,
      activate: (tabId) => area?.activateTab(tabId),
      renderSurface: () => area?.render(),
    })
    return area
  }

  /**
   * **点行尾徽标的落点**：`focus-block` 已经把那个块变成段根 ⇒ 这一段的挂载区
   * 宿主跟着换成它，此刻激活 `derivedTabId('refs')` 才是「谁引用了这一块」。
   * 先 `renderMounts()` 是因为 zoom 后新段的实例可能还没建。
   */
  function activateRefsFor(hostId: string): void {
    renderMounts()
    mountInstances.get(hostId)?.area.activateTab(derivedTabId('refs'))
  }

  /** 挂载区里那个编辑器（写事务的 source）。焦点切过去之后 `ed` 就是它 */
  const edOfMount = (hostId: string) => mountInstances.get(hostId)?.area.blockEditor ?? undefined

  /** 视图体（`ViewHost`）也实现 `ViewBodyHost`：`mount/sync/dispose` 都在它身上 */
  const asBody = (vh: ViewHost): ViewBodyHost => ({
    root: vh.root,
    mount: () => vh.mount(),
    sync: () => vh.sync(),
    dispose: () => vh.dispose(),
    endPick: () => vh.endPick(),
    canPick: () => vh.canPick(),
    foldAll: () => vh.foldAll(),
  })

  /**
   * **「＋」＝新建一栏 local 查询**：不再弹菜单。
   *
   * 面板里的查询只属于这一块：不建块、不指向块、不提升。要一份可引用／可共享的查询，
   * 写「查询块」（内容对象），那是正文里的事。只剩一个动作还留一层菜单，只是让用户多点一次。
   *
   * 条件条在栏里，点一下就地展开。名字可以后改，条件不能后猜。
   * ⚠️ **不建块**：块数不变，⌘Z 可撤（建栏与应用条件是两笔，各自可撤）。
   */
  /**
   * **「＋」的新栏在哪个表面建，激活与焦点收尾就归哪个表面**。
   * `surface` 缺省＝中心段尾的手势（挂载区自己的「＋」回调都会带上来）。
   * 激活页签每个表面各记自己的：右槽建的栏不该把中心正看着的那栏切走。
   */
  function addLocalQueryTab(hostId: string, surface?: Pick<MountSurface, 'via' | 'activate' | 'refocus'>): void {
    const host = blocks.find(hostId)
    if (!host) return
    const mountHost = mountHostOf(host)
    const before = new Set(owners.entriesOf(mountHost).map((e) => e.id))
    /**
     * **出生条件为空**（永不命中），与查询块同一条口径：条件该由用户给。
     * 不按宿主预置「这一块之下」——它会暗中把结果圈在宿主里，用户加条件时
     * 以为在查全库；要那个范围就在条件树里选「在…之下 → 所在块」。
     */
    void deps
      .getRegistry()
      .invoke(
        'core.mount/add-local',
        { host: mountHost, label: t('ui.mount.localName'), spec: { where: { any: [] } } },
        surface?.via ?? 'mount',
      )
    const added = owners.entriesOf(mountHost).find((e) => !before.has(e.id))
    renderMounts()
    if (!added) return
    // 新栏当场切过去：建了不看，「点了没生效」的另一种长相
    ;(surface?.activate ?? ((tabId) => mountInstances.get(host.id)?.area.activateTab(tabId)))(added.id)
    ;(surface?.refocus ?? refocusAfterMountOp)()
  }

  /**
   * **建栏类手势收尾把焦点交回编辑器**。
   *
   * 为什么必须做：撤销的键位挂在 `editorTextFocus` 上——点过「＋」或「复制为查询栏」
   * 之后焦点留在按钮上，⌘Z 按了不进编辑器，「建栏可撤销」对用户不成立
   * （与条件树应用后的 `refocusBody` 同一条理由）。目标是**主编辑器**：键位与撤销
   * 都认它，焦点留在按钮或新栏的查询体上都不算交回去。
   */
  function refocusAfterMountOp(): void {
    deps.getMainEd().focusSelf()
  }

  /**
   * **「复制为查询栏」**：把一栏内置项物化成 local 栏。
   *
   * 模板在 core 的 `derivedTemplateOf`（内置 spec ＋ 本源默认列），这里只管写与激活：
   * 建出来就是普通用户栏——条件、视图、名字都能改；内置栏本体不动，它继续现算。
   * 走 `core.mount/add-local` 命令面（带 views），不另开写路径。
   * 维度不存在时模板是 `null` ⇒ 挂载区根本没给按钮，这里兜底返回。
   * `openTree`：物化完直接把新栏的条件树摊开——手势的承诺是「改条件」，
   * 让用户再点一次摘要 chip 才够到树，等于把承诺拆成两半。
   */
  function materializeDerivedTab(
    hostId: string,
    source: DerivedSource,
    opts?: { openTree?: boolean; lens?: DerivedLens },
    surface?: Pick<MountSurface, 'via' | 'activate' | 'refocus' | 'viewSurface'>,
  ): void {
    const host = blocks.find(hostId)
    if (!host) return
    const template = derivedTemplateOf(host, kb.roots(), source, opts?.lens)
    if (!template) return
    const mountHost = mountHostOf(host)
    const before = new Set(owners.entriesOf(mountHost).map((e) => e.id))
    void deps
      .getRegistry()
      .invoke(
        'core.mount/add-local',
        {
          // **占用内置栏的稳定 id**：合并规则让 local 替换对应的内置栏——
          // 「改条件」是原地升级（现算 → 可编辑），不是一栏变两栏
          id: derivedTabId(source),
          host: mountHost,
          label: t(BUILTIN_LABEL[source]),
          spec: template.spec,
          views: template.views,
          // 看法跟着这一栏物化前的样子走：原是大纲（缺省）就不给激活视图，
          // 缺省落回大纲——点条件句是来改条件的，不该顺手被换成表格；
          // 本源的派生列仍在视图列表里，要表格随时切得回来
          view:
            readMountView(deps.prefs().mountViews, mountHost, source) === 'table'
              ? (template.views[0]?.id ?? '')
              : '',
        },
        surface?.via ?? 'mount',
      )
    const added = owners.entriesOf(mountHost).find((e) => !before.has(e.id))
    renderMounts()
    if (!added) return
    // 新栏当场切过去：建了不看，「点了没生效」的另一种长相。激活项归发起面（与「＋」同一条）
    ;(surface?.activate ?? ((tabId) => mountInstances.get(hostId)?.area.activateTab(tabId)))(added.id)
    if (opts?.openTree === true) {
      // 条件树的开合状态按表面各记：发起面的树摊开，另一面不该跟着动
      openQueryTreeFor({ kind: 'tab', host: mountHost, tabId: added.id }, surface?.viewSurface ?? 'mount')
    }
    ;(surface?.refocus ?? refocusAfterMountOp)()
  }

  /** 把一段的挂载区对到当前状态（新建/复用/视图切换/挂回槽里） */
  function syncMountInSec(sec: HTMLElement, hostId: string, shellDate: string): void {
    const slot = sec.querySelector<HTMLElement>(':scope > .sec-mount')
    if (!slot) return
    const host = blocks.find(hostId) ?? (shellDate !== '' ? mkJournalBlock(shellDate) : undefined)
    if (!host) return
    let inst = mountInstances.get(hostId)
    if (!inst) {
      // 从会话缓存里叫醒：同一个块回来时复用同一台（激活栏/展开栈都在）
      const slept = parkedMounts.get(hostId)
      if (slept) {
        parkedMounts.delete(hostId)
        mountInstances.set(hostId, slept)
        inst = slept
      }
    }
    if (!inst) {
      inst = createMount(host)
      mountInstances.set(hostId, inst)
      // 新实例才装载一次（之后由它自己的 store 订阅跟进）
      if (inst.view) {
        inst.viewHostId = hostId
        inst.view.mount()
      }
    } else if (inst.view && !wantsView(host)) {
      /**
       * 切回默认看法：**摘掉视图宿主**（连同它订阅的编辑器），别藏一台还在跟着 store 重画的。
       * 段尾的挂载区留着 —— 它与视图是两件事。
       */
      if (inst.view.editor && deps.getEd() === inst.view.editor) deps.setEd(deps.getMainEd())
      inst.view.dispose()
      inst.view.root.remove()
      inst.view = null
      inst.viewHostId = ''
    } else if (!inst.view && wantsView(host)) {
      inst.view = createView({ kind: 'block', blockId: host.id }, host)
      inst.viewHostId = hostId
      inst.view.mount()
    } else {
      // 已经在位：画法变了（切了视图/增删了行）就换分支，没变只对齐数据
      inst.view?.sync()
      /**
       * **重排栏条**：加/摘一栏、换它的视图、改设备状态里的日记栏，都不会经过
       * `EditableBlock` 的 store 订阅（那订阅盯的是块，而这几件事写在
       * `_mounts`／`prefs` 上）。不补这一次，用户会看到「点了加、栏没出来」。
       */
      inst.area.refreshEntries()
    }
    // 睡着的那一台醒来前先对齐条目（加/摘栏、改名都写在 `_mounts`／`prefs` 上）
    if (inst.area.isParked()) inst.area.refreshEntries()
    if (inst.view && inst.view.root.parentElement !== slot) slot.appendChild(inst.view.root)
    if (inst.area.root.parentElement !== slot) slot.appendChild(inst.area.root)
    // 挂回文档之后再 resume：重排时量得到真实高度，滚动位才钉得住
    if (inst.area.isParked()) inst.area.resume()
  }

  /**
   * 按编辑器里**有段根的那些段**建/收实例，并把实例的 DOM 放进那一段的空槽。
   *
   * 只在「装载 / 换库 / 段集合变了」时调：DOM 节点自己带着编辑器与会话状态，
   * 这里做的是**搬**（appendChild 到新段），不是重建。
   * `rootIds` 给定时只对这几段做对齐（下滚追加的新段），不扫全屏也不 park 别的段。
   */
  function renderMounts(rootIds?: readonly string[]): void {
    /**
     * 换库 ⇒ 会话缓存里的块 id 全部失效：整批释放，别把旧库的面板搬到新库的段尾。
     * `ws` 是整体替换的（不是原地 mutate），比较对象身份即可。
     */
    const workspace = deps.getWs()
    if (mountWs !== workspace) {
      mountWs = workspace
      const live = [...mountInstances.values()]
      const parked = [...parkedMounts.values()]
      mountInstances.clear()
      parkedMounts.clear()
      for (const inst of live) disposeMount(inst)
      for (const inst of parked) disposeMount(inst)
    }
    const roots = mainEd.doc.roots
    // N>1 且不是日记流 ⇒ 没有「一个对象」可挂（查询结果列表、多页并排）
    const allow = mountsAllowedFor(roots)
    const shellHostIds = new Set(mainEd.shellCols.map((c) => journalId(c.date)))
    const shellDay = mainEd.shellCols.find((c) => c.kind === 'day' || c.kind === 'trash')
    if (rootIds !== undefined) {
      if (allow) {
        for (const id of rootIds) {
          const sec = mainEd.blockEl(id)?.parentElement
          if (!sec || !sec.classList.contains('sec')) continue
          syncMountInSec(sec, id, '')
          // 新建的实例 entries 还是空的：首次对齐条目（等价全量路径结尾的 refreshAllMountEntries）
          mountInstances.get(id)?.area.refreshEntries()
        }
      }
    } else {
      if (allow) {
        /**
         * ⚠️ **只认正文自己的段**（`:scope > .sec`）。
         *
         * 裸 `.sec` 会扫进**嵌套编辑岛**里的段：投影抬头那台编辑器、挂载区、查询结果
         * 都嵌在 `#editor` 里，它们也各自有 `.sec`，而 `data-sec` 是同一套块 id。
         * 于是「聚焦一个露面块／它的源块」时，这一段会被当成正文的段，把**段尾挂载区
         * 搬进它自己的身体里** ⇒ `appendChild` 抛「新子节点包含父节点」，整屏只画一半。
         *
         * 正文的段永远是 `container` 的直接子节点（`renderRows` 只 append 到 container）；
         * 岛里的段隔着 `.mount-editor`／`.queryview-editor` 等宿主，不会命中这一条。
         */
        for (const sec of mainEd.container.querySelectorAll<HTMLElement>(':scope > .sec')) {
          const shellDate = sec.dataset.shell ?? ''
          const hostId = shellDate !== '' ? journalId(shellDate) : (sec.dataset.sec || sec.dataset.secHost || '')
          if (hostId === '') continue
          syncMountInSec(sec, hostId, shellDate)
        }
      }
      /**
       * 离开这一屏的段尾面板**收进会话缓存**，不销毁。判据是**它还是不是这次的段根**，
       * 不是「这一轮有没有见到」：虚拟化窗口之外、以及导航去的另一块，都是「暂时离开」。
       * 销毁会把激活栏与撤销栈一起重置，还会让下次回来重查一遍候选装载。
       */
      for (const [id, inst] of mountInstances) {
        if (roots.some((r) => r.id === id) || shellHostIds.has(id)) continue
        parkMount(id, inst)
      }
      // 加/摘/改名/换序写在 `_mounts`／设备状态上，不经过各台的 store 订阅：按注册表对齐
      refreshAllMountEntries()
    }
    const focusedJournalId = roots.length === 1 && isJournal(roots[0]) ? roots[0].id : (shellDay ? journalId(shellDay.date) : null)
    /**
     * **进出「只聚焦一整天」时改一次展开档**。
     *
     * 段尾实例按宿主复用（共享会话态），所以从日记流跳进聚焦时拿到的仍是流里那台
     * 折叠实例；只改 `expanded` 初始值不会生效。反过来回到流里也要恢复当天默认档，
     * 否则聚焦时展开的历史天会一直摊在扫读面上。只在这一进一出改一次——用户在聚焦里
     * 手动收起后，后续重画不再强行展开。
     */
    if (focusedJournalId !== null && focusedMountId !== focusedJournalId) {
      mountInstances.get(focusedJournalId)?.area.setOpen(true)
    }
    if (focusedMountId !== null && focusedMountId !== focusedJournalId) {
      const prevHost = blocks.find(focusedMountId)
      if (prevHost) (mountInstances.get(focusedMountId) ?? parkedMounts.get(focusedMountId))?.area.setOpen(expandedFor(prevHost))
    }
    focusedMountId = focusedJournalId
    deps.syncChildCards()
  }

  /**
   * **这个拥有者的视图身体此刻有没有被某个表面画着**。
   *
   * 切视图/改配置只写拥有者的配置；屏幕跟上靠**每一台 ViewHost 自己订阅**。
   * 于是「要不要顺手把这一块打开」的判据就是这一句：没有表面在画它
   * （收藏块、children 源的激活视图只在打开时才画）⇒ 不打开就永远看不到结果。
   *
   * 判据落在 DOM 上（每台宿主的根带 `data-view-owner`＝拥有者的稳定键），
   * 不维护「哪些块正被画着」的登记表：登记表漏一次 dispose 就会永远说「画着」，
   * 而它不报错，只表现为「切了视图没反应」。块与 local tab 共用这一格。
   */
  function viewShown(owner: ViewOwnerRef): boolean {
    if (document.querySelector(`.queryview[data-view-owner="${viewOwnerKey(owner)}"]`)) return true
    // 导图节点也是一张「正在画这一块配置」的表面：它按 `_activeView` 现画视图身体／大纲树，
    // 配置写入后由它自己重画。不认这一格的话，把节点切成「大纲」（视图身体退场）后
    // `viewShown` 变假 ⇒ reveal 以为没人画它，把用户从导图 zoom 进这一块。
    if (owner.kind !== 'block') return false
    const node = document.querySelector(`.vm-node[data-block-id="${owner.blockId}"]`)
    return Boolean(node && node.getClientRects().length > 0)
  }

  // 首次装载：装配完就把每一段的挂载区放上去（之后由 loadPage / store 订阅跟进）
  renderMounts()

  return {
    renderMounts,
    refreshMountSummaries,
    retainMounts,
    createWindowMountArea,
    createRefPeekArea,
    activateRefsFor,
    recordRecentColor,
    renderDrawer,
    scheduleDrawer,
    pickRefValue,
    pickChoiceValue,
    pickTagValue,
    tagLabel,
    openPropertiesDrawer,
    isDrawerOriginPress,
    openBlockConfig,
    openPosterSource,
    mountBlockView,
    mountEmbedView,
    viewShown,
    /**
     * **属性段的读写能力包工厂**（抽屉与正文里的定义投影同源）：给一个
     * 主体取值函数，返回同一套 picker／命令接线（写完重画跟着那个主体走）。
     * 行内投影宿主用它把能力钉在身体自己的块上——判据与写路径只有一份，
     * 壳各自包 chrome 与「写完谁重画」。
     */
    propDeps: makePropertiesDeps,
  }
}
