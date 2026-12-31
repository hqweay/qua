/**
 * **一台视图编辑器的完整事件表**（`viewEvents` 是唯一一份）＋ 它的接线器
 * （`wireViewEditor`：挂载区、查询结果、侧槽窗口都走它——按落点挑几支的接法漏接不报错，
 * 所以这里不存在「挑几支」的分支）。
 *
 * 装配层的行身体两台缓存（查询体／露面体）也住这里：它们是「一台编辑器一份」的实例态。
 * 本片闭包经 deps 注入——`setEd` 之所以存在：露面体里获得焦点的编辑器成为「活动编辑器」，
 * 这是装配层的单槽语义，不是本片的状态。
 */
import { masksOf } from '../../core/cards/masks.ts'
import { clickModsOf } from '../../core/index.ts'
import { createRowBodyCache, type RowBody } from '../../view/editor/row-bodies.ts'
import type { PasteLinkCandidate } from '../../view/editor/clipboard-link.ts'
import { mountCodeBody } from '../../view/editor/code-body.ts'
import type { WidgetPort } from '../../view/editor/code-projections/widget.ts'
import { drawAssetBody } from '../../view/editor/asset-body.ts'
import { drawMathBody } from '../../view/math-body.ts'
import { mountEmbedBody } from '../../ui/block-ui/embed-body.ts'
import { remeasureBlockInLiveEditors, type BlockEditor, type RowBodyOverrides, type Run, type ViewEvents } from '../../view/editor/editor.ts'
import { assetViewOf, formatBytesOf, sourceViewOf } from '../../view/asset-views.ts'
import { assetViewUsable, isImageMime } from '../../core/infra/assets.ts'
import {
  CALLOUT_PROP,
  assetSourceOf,
  calloutTypeOf,
  calloutTypesOf,
  liveCalloutTypes,
  belowFieldsRows,
  blockLabel,
  cardinalityOf,
  choiceDisplayLabel,
  allChoicesOf,
  choicesFor,
  CODE_LANG_DECLS,
  canonicalLang,
  codeLangLabel,
  displayNameOf,
  embedBodyOf,
  findByAlias,
  iconOf,
  isBlankWritableSlot,
  isDeleted,
  isFolded,
  isPropDef,
  journalDate,
  LANG_PROP,
  openAxisOf,
  planManageFields,
  prop,
  embedRefOf,
  traceEmbed,
  isAutoMirrorAliasRoot,
  mirrorRenamedPrimaryAlias,
  primaryAliasOf,
  normalizeAlias,
  writeRename,
  prependMirrorHeadContent,
  appendMirrorTailContent,
  plainLen,
  writeBlockContent,
  withMirrorFolded,
  sameFoldState,
  singleValueOf,
  todayISO,
  valueListOf,
  type BelowFields,
  type Block,
  type TriggerChar,
  type CtxKeys,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { aliasClaimBlockReason, deferAliasGate } from '../../core/kb/alias-gate.ts'
import { resolveKey } from '../../core/infra/bindings.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import { codeWrapsOf, readingFractionOf, subjectRelationOrderKey } from '../../core/storage/prefs.ts'
import { openChoicePicker } from '../../app/choice-picker.ts'
import { openCalloutTypeCreator, openCalloutTypesManager } from '../../ui/overlay/callout-types.ts'
import { renderPropsLine } from '../../ui/block-ui/props-line.ts'
import { createAutomationBody } from '../../ui/automation/automation-body.ts'
import { datePicker } from '../../ui/overlay/date-picker.ts'
import { DefConfigSection } from '../../ui/block-ui/def-config-section.ts'
import { DeclaredFieldsSection } from '../../ui/block-ui/declared-fields-section.ts'
import { PropsDraftState } from '../../ui/block-ui/props-add-form.ts'
import { ManageFieldsSection } from '../../ui/block-ui/manage-fields.ts'
import { repaintGate } from '../../ui/block-ui/repaint-gate.ts'
import { runTargetRows } from '../../app/retrieval/run-target-rows.ts'
import { resultCountFooter } from '../../app/retrieval/hash-ranking.ts'
import { automationName, readAutomation, firstMatchingBranch } from '../../core/automation/automation.ts'
import { actionIdOf, keymapSettingsRows } from '../../core/infra/bindings.ts'
import { aiRecipeLabel, allAiRecipes } from '../../core/ai/recipe.ts'
import { matchesAutomationWhen, targetWhens } from '../../core/automation/run.ts'
import { tagActionsForBlock } from '../../core/automation/tag-actions.ts'
import type { TagActionControls } from '../../view/editor/field-affordance.ts'
import { type Registry, type MenuRequest } from '../../core/commands/index.ts'
import { BLOCK_MENU_WIDTH, Layers, MENU_WIDTHS, type Row } from '../../ui/overlay/layers.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { MirrorTriggerRequest } from '../../app/wiring/retrieval.ts'

export interface EditorEventsDeps {
  widgetPort: WidgetPort
  /** 远程媒体封面（按块与地址查；未问到 ⇒ 空串，问到后由 media wiring 重画） */
  mediaCover: (blockId: string, url: string) => string
  /** 这台机器能不能内联播媒体（web 无壳时远程视频退化为浏览器打开） */
  mediaCanPlay: () => boolean
  setEd: (e: BlockEditor) => void
  getRegistry: () => Registry
  layers: Layers
  blocks: import('../../core/model/store.ts').BlockStore
  run: Run
  kb: MemoryKb
  kbGet: (id: string) => Block | undefined
  assets: ReturnType<typeof import('../../app/wiring/assets.ts').setupAssets>
  clipboard: {
    readFlavors(): Promise<{ refs: unknown; text: string }>
    readText(): Promise<string>
    remember(c: { ids: string[]; text: string }): void
    resolvePastedLink?: (fallback: PasteLinkCandidate) => Promise<PasteLinkCandidate>
  }
  getPopovers: () => ReturnType<typeof import('../../app/wiring/atom-popovers.ts').setupAtomPopovers>
  refPeek: ReturnType<typeof import('../../ui/block-refs/popover.ts').createRefPeek>
  openTrigger: (ch: TriggerChar, query: string, anchor: DOMRect | (() => DOMRect | null) | null, title?: string, instanceOnly?: boolean) => void
  refreshTrigger?: (ch: TriggerChar, query: string, instanceOnly?: boolean) => void
  /** 镜像标题/尾部 `#`/`##`：复用正文同一份触发选择器，只换写入落点 */
  openMirrorTrigger: (req: MirrorTriggerRequest) => void
  closeMirrorTrigger: () => void
  refreshSelectionBar: () => void
  showMenu: (req: MenuRequest) => void
  triggerState: import('../../app/wiring/retrieval.ts').TriggerState
  triggers: {
    get(ch: TriggerChar):
      | {
          source(query: string): Row[]
          result?(
            query: string,
            opts?: { instanceOnly?: boolean; complete?: boolean },
          ): { rows: Row[]; shown: number; total: number; complete?: boolean }
          title: string
          emptyText: string
        }
      | undefined
  }
  openPropsLineMenu: (blockId: string, anchor: DOMRect) => void
  propsLineModeOf: (blockId: string) => { effective: 'summary' | 'list'; covered: boolean }
  /** 主体行下管理档的「待填」展开了没有（会话态；与 `propsLineModeOf` 是两条轴） */
  managePendingOpenOf: (blockId: string) => boolean
  /** 展开 ⇄ 收起主体行下管理档的待填栏（调用方负责重画那一行） */
  toggleManagePending: (blockId: string) => void
  refLabelOf: (targetId: string) => string
  repaintBlock: (blockId: string) => void
  viewMenus: {
    openEmbedViewMenu(host: Block): void
    openAutomationWhenBuilder(automationId: string, branchIndex?: number): void
    openAutomationParentBuilder(automationId: string, triggerIndex: number): void
  }
  shortId: (id: string) => string
  /** 当前偏好（活引用；面板固定等库态格从这里读） */
  prefs: () => import('../../core/storage/prefs.ts').Prefs
  libraryId: () => string
  scheduleDeviceSave: () => void
  getPanels: () => Pick<ReturnType<typeof import('../../app/wiring/panels.ts').setupPanels>, 'mountBlockView' | 'mountEmbedView' | 'propDeps'>
  getApp: () => import('../../core/infra/ports.ts').App
  focusSourceInMain: (blockId: string) => void
  /** 打开/挂载一块前补子树（工作集：裸块的 children 还没读） */
  loadDocThen: (ids: readonly string[], then: () => void) => void
  /** 面包屑分隔符的同级选择器（第二行光标路径与行首上下文共用这一口） */
  crumbSiblings?: ViewEvents['crumbSiblings']
  /** 当前中心编辑器是不是只装了这一块且它是内容块（右键删除要提示退出聚焦） */
  isFocusRoot: (id: string) => boolean
  uiCtx: () => CtxKeys
  isMac: () => boolean
  /**
   * 自动化的目标集（**全库口径**）：条件命中的块大多还没装进工作集。
   * 解析完会把命中块装进工作集（点其中一块要能跑），所以调用方可以直接按 id 取块。
   */
  resolveAutomationTargets: (automationId: string) => Promise<readonly string[]>
  /** 把这些目标块（连一层子级）装进工作集：写步骤要真实的兄弟序 */
  loadAutomationTargetsBlocks: (ids: readonly string[]) => Promise<void>
}

/** 运行选择器最多铺几行（命中可能很多；列表只预装这一段） */
const RUN_PICK_ROWS = 50

export function createEditorEvents(deps: EditorEventsDeps) {
  const { getRegistry, layers, blocks, run, getPanels, getApp, focusSourceInMain, kb, kbGet, assets, clipboard, showMenu, triggerState, openPropsLineMenu, propsLineModeOf, managePendingOpenOf, toggleManagePending, refLabelOf, repaintBlock, viewMenus, getPopovers, refPeek, prefs, setEd, openTrigger, refreshTrigger, openMirrorTrigger, closeMirrorTrigger, refreshSelectionBar, triggers, isFocusRoot, uiCtx, isMac, resolveAutomationTargets, loadAutomationTargetsBlocks } = deps

  /**
   * **块下属性行的唯一渲染器**：编辑器（正文／编辑岛）与读态卡片共用这一份。
   *
   * 两个调用点各配一遍时，输入会各漂各的：密度（摘要/一栏一行）、「怎么排」入口、
   * 显示白名单任一处不齐，进编辑那一下属性行就换内容/换形状（实测：读卡摘要、
   * 编辑态一栏一行 ⇒ 卡片高度跳一行）。渲染器一份，输入由装配层给同一份。
   *
   * 改档写的是设备偏好：写点会发一条失效信号（见 `props-line.ts`），读态卡按
   * 那一张重画——所以读态也带 `⋯`，点了当场跟变。
   */
  const propsDensity = (id: string, result: boolean) => result ? 'summary' : propsLineModeOf(id).effective
  const propsLineRenderer = (block: Block, data: BelowFields, into: HTMLElement, result = false): void => {
    renderPropsLine(block.id, data, into, {
      inspect: (id, propId) => getApp().openPropertiesDrawer(id, propId),
      refLabel: refLabelOf,
      openRef: (to, event, el) => getPopovers().handleRefClick({ to }, clickModsOf(event), el),
      openUrl: (url) => {
        assets.openExternalUrl(url)
      },
      density: propsDensity(block.id, result),
      ...(result ? { cap: 6 } : {
        onSetMode: (id, next) => getApp().setPropsLineMode(id, next),
        onMenu: (id, anchor) => openPropsLineMenu(id, anchor),
      }),
    })
  }

  const tagActionKb = { get: (id: string) => blocks.find(id), matchesSpec: kb.matchesSpec.bind(kb) }
  const tagActions: TagActionControls = {
    forBlock: (block) => tagActionsForBlock(tagActionKb, prefs(), block),
    run: (hostId, action) => {
      const app = getApp()
      if (app.ed.composingNow()) return
      app.ed.commitLeavingLine()
      app.openTagAction(hostId, action.tagId, action.recipeId, action.automationId)
    },
  }

  /* ---- 编辑器无关的身体挂载（升到面级：静态面与各编辑岛共用同一批实例） ---- */

  /**
   * **自动化身体的运行选择器**（运行按钮的落点）：打开的就是**「如果」的命中集**——
   * 有条件 ⇒ 第一行「全部运行 · N」（补收存量），下面列每一块命中（单跑其中一块）；
   * 没条件 ⇒ 每块都算数，全库可搜（同「关联到…」一族），没有「全部」（那是全库）。
   * 单跑与批跑从两颗按钮统一成一个面：规则的候选从来就是条件的命中。
   *
   * ⚠️ 命中集是**全库**的（工作集里往往只装了当前视图那几块）：候选由库读面流式解析，
   *    `deps.resolveAutomationTargets` 异步算回来。命中的块随之装进工作集——点其中
   *    一块要能跑。
   */
  const pickRunTarget = (automationId: string): void => {
    const block = kb.get(automationId)
    const def = block ? readAutomation(block) : null
    /** 目标命中哪条分支：这一支是 AI 分支就出提案，否则跑固定步骤 */
    const recipeForTarget = (blockId: string): string | undefined => {
      if (!def) return undefined
      const target = kb.get(blockId)
      if (!target) return undefined
      const branch = firstMatchingBranch(def.branches, (when) =>
        matchesAutomationWhen(kb, when, target, { blockLocalTags: true, today: todayISO() }),
      )
      return branch?.recipeId
    }
    const runOne = (blockId: string): void => {
      const recipeId = recipeForTarget(blockId)
      if (recipeId !== undefined) {
        // 手动点运行＝显式授权，不再弹「调用前确认」；审阅面照旧
        void (async () => {
          await loadAutomationTargetsBlocks([blockId])
          getApp().openAiRecipeSteps([blockId], recipeId)
        })()
        return
      }
      void getRegistry().invoke('core.automation/run', { automationId, blockId }, 'ui')
    }
    const whens = def ? targetWhens(def) : []
    if (whens.length === 0) {
      const rows = runTargetRows({ kb, automationId })
      layers.openMenu({
        rows: rows(''),
        title: t('ui.automation.runPickTitle'),
        anchor: null,
        searchable: true,
        focusSearch: true,
        placeholder: t('ui.automation.runPickPlaceholder'),
        emptyText: t('ui.automation.runPickEmpty'),
        onQuery: (q) => layers.setRows(rows(q)),
        onPick: (row) => runOne(row.id),
      })
      return
    }
    const rowOf = (id: string): Row | null => {
      const b = kb.get(id)
      if (!b) return null
      const trail = kb
        .pathOf(id)
        .slice(0, -1)
        .map((x) => blockLabel(x, kbGet))
        .filter((x) => x !== '')
      return {
        id,
        label: blockLabel(b, kbGet),
        hint: trail.length > 0 ? trail.join(' › ') : '',
        icon: iconOf(b) ?? '',
        group: 'pick/1-match',
      }
    }
    /** 先开一张「正在找」的面：目标集要从库里读，可能不止一页 */
    layers.openMenu({
      rows: [{ id: 'run/loading', label: t('ui.automation.runPickLoading'), icon: 'lucide:loader-circle', disabled: true }],
      title: t('ui.automation.runPickTitle'),
      width: MENU_WIDTHS.standard,
      anchor: null,
      searchable: false,
      focusSearch: false,
      emptyText: t('ui.automation.runPickNoMatch'),
      onPick: (row) => {
        if (row.id === 'run/all') {
          const ids = resolved
          if (ids === null) return
          void (async () => {
            /** 开跑前把**全部**命中装进来：写与撤销都按块对象走（列表只预装了前几行） */
            await loadAutomationTargetsBlocks(ids)
            void getRegistry().invoke('core.automation/run-batch', { automationId, targetIds: [...ids] }, 'ui')
          })()
          return
        }
        if (row.id === 'run/loading' || row.id === 'run/more') return
        runOne(row.id)
      },
    })
    const gen = layers.generation()
    let resolved: readonly string[] | null = null
    void (async () => {
      let ids: readonly string[]
      try {
        ids = await resolveAutomationTargets(automationId)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (layers.generation() === gen) {
          // 先换空态文案再清行：反过来的话会先画一帧「没有块满足条件」
          layers.setEmptyText(t('ui.automation.runPickFailed', { message: msg }))
          layers.setRows([])
        }
        return
      }
      if (layers.generation() !== gen) return
      resolved = ids
      /** 列表只铺前一段：命中可能很多，而整库装回来会把「看一眼 N」变成一次全量装载 */
      const preview = ids.slice(0, RUN_PICK_ROWS)
      await loadAutomationTargetsBlocks(preview)
      if (layers.generation() !== gen) return
      const rows: Row[] = []
      if (ids.length > 0) {
        if (def?.branches.some((b) => b.recipeId !== undefined)) {
          // AI 分支的提案要逐条审：批量运行会绕过审阅，所以不提供这一行
          rows.push({
            id: 'run/all-ai',
            label: t('ui.automation.runAllAiHint'),
            icon: 'lucide:sparkles',
            disabled: true,
          })
        } else {
          rows.push({
            id: 'run/all',
            label: t('ui.automation.runAllRow', { count: ids.length }),
            tip: t('ui.automation.runAllRowHint'),
            icon: 'lucide:zap',
          })
        }
      }
      for (const id of preview) {
        const row = rowOf(id)
        if (row) rows.push(row)
      }
      if (ids.length > preview.length) {
        // 列表是预览：说清还有多少，别让「只有 50 行」读成「只命中 50 块」
        rows.push({
          id: 'run/more',
          label: t('ui.automation.runPickMore', { count: ids.length - preview.length }),
          group: 'pick/1-match',
          disabled: true,
        })
      }
      layers.setRows(rows)
    })()
  }

  /**
   * **自动化身体的挂载**（编辑器无关，缓存归调用方）：定义编辑是**多次小写**，
   * 调用方必须用行身体缓存装它——行重画（外来编辑/撤销）不能把它重建一次，
   * 输入焦点与展开的行内输入框都要活下来。
   */
  const mountAutomationBody = (block: Block, into: HTMLElement): RowBody => {
    // 步骤参数格与属性区共用同一份 picker（图标目录只有一份）
    const caps = getPanels().propDeps(() => kb.get(block.id) ?? undefined)
    const body = createAutomationBody({
      blockId: block.id,
      getBlock: () => kb.get(block.id),
      kb,
      subscribe: (fn) => blocks.subscribe(fn),
      openMenu: (rows, onPick, title, keepOpen) => {
        layers.openMenu({ rows, title, onPick, anchor: null, width: MENU_WIDTHS.standard, searchable: false, focusSearch: false, keepOpen })
        return { setRows: (next) => layers.setRows(next) }
      },
      pickIcon: caps.pickIcon,
      // 日期弹窗（与斜杠菜单「日期」同一 monthGrid 原语）：锚到值格元素本身，滚动时浮层跟着走
      pickDate: (anchorEl, onPick, initial) => {
        layers.openPopover(
          (host) => {
            // 与抬头快跳同一副外壳（见 .popover.datepick-pop 的复位）：同一原语、同一张脸
            host.classList.add('datepick-pop')
            host.appendChild(
              datePicker({
                ...(initial !== undefined ? { initial } : {}),
                onPick: (date) => {
                  layers.closePopover()
                  onPick(date)
                },
              }),
            )
          },
          () => anchorEl.getBoundingClientRect(),
          undefined,
          { el: anchorEl },
        )
      },
      // 值格上的小编辑浮层（偏移／时刻）：内容归自动化身体造，这里只管开、关与跟随锚点
      toast: caps.toast,
      openAnchoredPopover: (anchorEl, build) => {
        layers.openPopover(
          (host) => build(host, () => layers.closePopover()),
          () => anchorEl.getBoundingClientRect(),
          undefined,
          { el: anchorEl },
        )
      },
      onRun: () => pickRunTarget(block.id),
      // 分支可以挂任意配方：步骤配方出提案，文本配方走审阅后插入（入口只按 output 分派）
      recipes: () =>
        allAiRecipes(prefs().aiRecipes).map((r) => ({
          id: r.id,
          name: aiRecipeLabel(r),
          output: r.output === 'text' ? ('text' as const) : ('steps' as const),
        })),
      defaultRecipeId: () => {
        // 切到 AI 模式先给一份步骤配方；文本配方仍可在配方菜单里选
        const recipes = allAiRecipes(prefs().aiRecipes).filter((r) => r.output !== 'text')
        return recipes.find((r) => r.id === 'builtin/organize')?.id ?? recipes[0]?.id ?? ''
      },
      onToggle: (on) => {
        void getRegistry().invoke('core.automation/toggle-enabled', { automationId: block.id, on }, 'ui')
      },
      pinned: () => prefs().palettePins.includes(block.id),
      onPin: (on) => {
        void getRegistry().invoke('core.automation/pin', { automationId: block.id, on }, 'ui')
      },
      slashPinned: () => prefs().slashPins.includes(block.id),
      onSlashPin: (on) => {
        void getRegistry().invoke('core.automation/slash-pin', { automationId: block.id, on }, 'ui')
      },
      // 键位格读值走设置页同一份清单（keymapSettingsRows）：身体显的与设置页列的是同一个生效键，不另算一份
      keyHint: () => {
        const id = actionIdOf('core.automation/run', { automationId: block.id })
        return keymapSettingsRows().find((r) => r.id === id)?.keys[0] ?? null
      },
      // 深链：查询词用自动化名（与投影行标题同源），目标行用动作身份——落页高亮该行、焦点落检索框
      onOpenKeySettings: () => {
        void getRegistry().invoke(
          'core.settings/open',
          {
            section: 'keys',
            keysQuery: automationName(block) || block.id,
            keysActionId: actionIdOf('core.automation/run', { automationId: block.id }),
          },
          'ui',
        )
      },
      writeDef: (def) => {
        void getRegistry().invoke('core.automation/set-def', { automationId: block.id, def }, 'ui')
      },
      editWhen: (branchIndex) => viewMenus.openAutomationWhenBuilder(block.id, branchIndex),
      editParentFilter: (triggerIndex) => viewMenus.openAutomationParentBuilder(block.id, triggerIndex),
      pickBlock: (title, onPick) => {
        const rows = runTargetRows({ kb, automationId: block.id })
        layers.openMenu({
          rows: rows(''),
          title,
          anchor: null,
          searchable: true,
          focusSearch: true,
          placeholder: t('ui.automation.runPickPlaceholder'),
          emptyText: t('ui.automation.runPickEmpty'),
          onQuery: (q) => layers.setRows(rows(q)),
          onPick: (row) => onPick(row.id),
        })
      },
    })
    into.appendChild(body.root)
    return { root: body.root, dispose: () => body.dispose() }
  }

  /**
   * **定义块／标签正文的挂载**（编辑器无关，缓存归调用方）：把「它是什么」的定义
   * 拿掉只剩名字 ⇒ 名字下面画定义——定义块挂值配置段（格式／基数／候选域／选项），
   * 标签挂字段声明段（非空才画，行判据不画就没身体）。
   *
   * 内容**每次模型变化后现画**：段组件的 render() 返回新鲜元素，与抽屉同一条
   * 新鲜度契约（面板也是每次 store 变化整卡重建）。订阅**不按 id 过滤**：段的
   * 内容读跨块派生（选项是定义块的子块、chip 名字与选项名是别的块的投影），
   * 只认本块 id 会漏外部改动 ⇒ 防抖到与抽屉同一档（60ms）再画。
   * 能力包（picker／命令接线）与面板同源（`panels.propDeps`）。
   */
  const mountDefBody = (block: Block, into: HTMLElement): RowBody => {
    const caps = getPanels().propDeps(() => kb.get(block.id) ?? undefined)
    const holder = document.createElement('div')
    holder.className = 'blk-def-body'
    into.appendChild(holder)
    const section: { render(): HTMLElement | null } = isPropDef(block)
      ? new DefConfigSection({
          def: () => kb.get(block.id) ?? undefined,
          repaint: () => render(),
          repaintNow: () => render(),
          choices: caps.choices,
          setFormat: caps.setFormat,
          setRollup: caps.setRollup,
          setFormula: caps.setFormula,
          editFormula: caps.editFormula,
          setTarget: caps.setTarget,
          setTargetProp: caps.setTargetProp,
          setUnit: caps.setUnit,
          editCondition: caps.editCondition,
          defs: caps.defs,
          setRefDomain: caps.setRefDomain,
          setKind: caps.setKind,
          promoteDef: caps.promoteDef,
          declaringTagIds: caps.declaringTagIds,
          demoteDef: caps.demoteDef,
          pickOwnerTag: caps.pickOwnerTag,
          pickRefTag: caps.pickRefTag,
          pickRefAnchor: caps.pickRefAnchor,
          pickRefQuery: caps.pickRefQuery,
          blockById: (id) => kb.get(id),
          shortId: caps.shortId,
          openRef: caps.openRef,
          tagName: caps.tagName,
          pickIcon: caps.pickIcon,
          recentColors: caps.recentColors,
        })
      : (() => {
          const declared = new DeclaredFieldsSection({
            owner: () => kb.get(block.id) ?? undefined,
            repaint: () => render(),
            // 投影宿主没有「这一块自己的值」段，草稿行互斥不存在 ⇒ 一具身体一份开合状态
            draft: new PropsDraftState(),
            declaredFields: caps.declaredFields,
            danglingDeclaredFields: caps.danglingDeclaredFields,
            shortId: caps.shortId,
            undeclareField: caps.undeclareField,
            moveDeclaredProp: caps.moveDeclaredProp,
            setDeclaredPropHidden: caps.setDeclaredPropHidden,
            setRepresentative: caps.setRepresentative,
            promoteDef: caps.promoteDef,
            copyExclusiveDef: caps.copyExclusiveDef,
            declareProp: caps.declareProp,
            createDeclaredDef: caps.createDeclaredDef,
            form: {
              defs: caps.defs,
              rows: caps.rows,
              tags: caps.tags,
              fieldDeclarations: caps.fieldDeclarations,
              tagName: caps.tagName,
              toast: caps.toast,
              openDirMenu: caps.openDirMenu,
            },
            openRef: caps.openRef,
            choices: caps.choices,
            tagName: caps.tagName,
            pickIcon: caps.pickIcon,
            recentColors: caps.recentColors,
          })
          return { render: () => declared.render(caps.propLabels()) }
        })()
    const render = (): void => {
      const el = section.render()
      holder.replaceChildren()
      if (el) holder.appendChild(el)
      // 声明清空的一拍：身体还没被行重画摘掉，先藏自己（不留一个空壳）
      holder.hidden = el === null
    }
    let timer: number | null = null
    const off = blocks.subscribe(() => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        render()
      }, 60)
    })
    render()
    return {
      root: holder,
      dispose: () => {
        off()
        if (timer !== null) window.clearTimeout(timer)
        timer = null
      },
    }
  }

  /**
   * **代码块那一枚徽章的菜单**（编辑器无关，via 归调用面）：换行 ＋ 语言。
   *
   * 语言行由 `core/infra/code-lang.ts` 那张表生成（与块菜单里那一族行同源），
   * 当前语言打勾。换行是**一行级联**（折行／横向滚动），行上的右列写着这一块此刻
   * 是哪一档，判据是 `codeWrapsOf`——与读写两面同一份，勾选态不会与屏幕分叉。
   *
   * 为什么级联而不是两条平铺：语言单子几十行，换行平铺在末尾要滚到底才看得见、
   * 放最前又会把「换语言」这个主用途压下去；一行级联把「这一块的源怎么读」
   * 留在首屏，同时不占语言列表的位置。
   */
  const codeLangMenuOf =
    (via: string) =>
    (blockId: string, anchor: DOMRect, trigger: HTMLElement): void => {
      const b = kb.get(blockId)
      const current = canonicalLang(b ? prop<string>(b, LANG_PROP) : undefined)
      const wraps = codeWrapsOf(prefs(), blockId)
      layers.openMenu({
        rows: [
          {
            id: 'wrap',
            label: t('menu.label.wrap'),
            // 与语言行同一档：空串＝空白占位（缺省会画 `·`，那只是命令行占位）
            icon: '',
            // 右列就是状态：点开之前先读到当前是哪一档
            hint: wraps ? t('ui.code.wrap') : t('ui.code.noWrap'),
            children: [
              { id: 'wrap/on', label: t('ui.code.wrap'), icon: wraps ? 'lucide:check' : '' },
              { id: 'wrap/off', label: t('ui.code.noWrap'), icon: wraps ? '' : 'lucide:check' },
            ],
          },
          ...CODE_LANG_DECLS.map((d) => ({
            id: `lang/${d.id}`,
            label: codeLangLabel(d.id),
            // 勾选态是「这一块此刻是什么」：同一张单子既能读也能改。
            // 未选中的行给空串（占位不留 `·`）：一列 `·` 只是噪声，勾只该出现在一行上
            icon: d.id === current ? 'lucide:check' : '',
            group: 'codeLang/1',
          })),
        ],
        anchor,
        trigger,
        title: t('menu.title.code'),
        // 语言名是最长的一行（15 字）＋图标列，260 已含余量：compact 档（原手写 260 收成档名）
        width: 'compact',
        searchable: true,
        onPick: (row) => {
          if (row.id.startsWith('wrap/')) {
            // 这不是一条命令：写的是**读者偏好**（设备态），与语言写入（块内容）两条路
            getApp().setCodeWrap(blockId, row.id === 'wrap/on')
            return
          }
          const lang = row.id.slice('lang/'.length)
          void getRegistry().invoke('core.block/set-lang', { blockId, lang }, via)
        },
      })
    }

/**
 * **一台视图编辑器的完整事件表**：正文、挂载区、查询结果**共用这一份**。
 *
 * 为什么收成一个函数：这些编辑器是同一种东西（`BlockEditor` ＋ 一份 roots），
 * 差别只在「装载谁」。三处各接一半 ⇒ 面板里点引用不跳、右键没有块菜单、「#」不弹补全，
 * 而这些漏接都不报错。改一处就该三处一起变。
 *
 * `change` 由调用方给：各自要刷的集合不同（正文还要刷空态提示与侧槽卡片）。
 * `editor` 传一个取值函数而不是实例：`ed` 是 `let`（焦点切走时会变）。
 */
function viewEvents(
  editor: () => BlockEditor,
  change: ViewEvents['change'],
  via: string,
  /** 这一面是不是「块的真实位置」（正文/侧槽窗口）：只有它把查询结果画在自己行下 */
  inlineViewBodies = false,
  /**
   * **装载这台编辑器的外层编辑器**（只有编辑岛有）：露面身体里的岛，壳却住在外层
   * 的装载里。菜单两条「在上下建块」要打在壳上 ⇒ 必须知道壳在哪台编辑器的 doc 里。
   */
  owner?: BlockEditor,
  /**
   * **宿主面的身体覆写**（卡片读态与岛共用一份缓存才有「收养不重建」）：
   * 给了就用它，没给的键回落到下面的自有缓存／扇门。见 `RowBodyOverrides`。
   */
  bodies?: RowBodyOverrides,
): ViewEvents {
  const active = () => editor()
  const resultOutline = () => active().container.matches('.mount-editor, .queryview-editor')
  /**
   * **把「当前编辑器」切到这一台**。
   *
   * `App.ed` 原本只由**焦点**驱动（`onFocus` → `setEd`），而右键块标**不产生焦点**——
   * 于是菜单里每一条位置命令（新建/上移/缩进/折叠）都落到**外层**那台上：
   * 它看不见镜像里那一块（源不在这一屏的装载里）⇒ 每条命令各自 `return null`，
   * 菜单照开、点了没反应。而「删除」因为单独写过分支是好的 ⇒ 半个菜单好用。
   *
   * 判据：**菜单开在谁身上，命令就作用于谁**。开菜单是一次显式意图，
   * 与点进去拿走焦点同等强度，所以这里主动切，而不是等焦点自己过来。
   */
  const adoptEditor = (): void => {
    if (editor() !== getApp().ed) setEd(editor())
  }
  /**
   * **行身体的实例缓存**（一台编辑器一份）：外来编辑会让整屏行重建，
   * 行内查询体不能随之销毁重建 —— 冻结/stale/滚动都要跨重画活下来。
   * 判据与实现见 `view/editor/row-bodies.ts`。
   */
  const viewBodies = createRowBodyCache((block, into) => {
    const vh = getPanels().mountBlockView(block, into, active, 'inline')
    return { root: vh.root, dispose: () => { vh.dispose(); vh.root.remove() } }
  })
  /**
   * **代码身体的实例缓存**：同一块跨行重画不重建；语言变了才换实例（投影要跟着换）。
   * 壳管读/写两态（默认读态、点开才有一台 CM6），这里只管实例生命周期与装配回调。
   */
  const codeBodies = createRowBodyCache(
    (block, into) => {
      const body = mountCodeBody({
        getEd: active,
        blockId: block.id,
        into,
        /**
         * **空选区归容器（块语义）**：岛内 capture 已经拦下 copy/cut，这里只把动作
         * 交回同一条命令——显式带 blockId，岛所在的编辑器不一定就是当前活动编辑器。
         */
        onCopyBlock: () => {
          void getRegistry().invoke('core.editor/copy-block', { blockId: block.id }, via)
        },
        onCutBlock: () => {
          void getRegistry().invoke('core.editor/cut-blocks', { blockId: block.id }, via)
        },
        onCopyBlockText: () => {
          void getRegistry().invoke('core.editor/copy-block-text', { blockId: block.id }, via)
        },
        // 岛里没有外层编辑器的菜单委托：右键回到同一张块菜单，目标显式进请求
        onContextMenu: (rect) => {
          const ed = active()
          ed.bsel.clearBlockSelection()
          showMenu({
            kind: 'menu',
            prefix: 'block/',
            anchor: rect,
            width: BLOCK_MENU_WIDTH,
            target: { blockId: block.id, surface: 'editor' },
          })
        },
        // ⌘↵：与正文同一条键位解析——这里只造事件，命令与参数由 resolveKey 决定
        onToggleTask: () => {
          const e = new KeyboardEvent('keydown', { key: 'Enter', metaKey: isMac(), ctrlKey: !isMac(), bubbles: true })
          const hit = resolveKey(e, uiCtx(), isMac()).hit
          if (hit?.command) {
            const args = (hit.args as Record<string, unknown> | undefined) ?? {}
            void getRegistry().invoke(hit.command, { ...args, blockId: block.id }, via)
          }
        },
        onExit: (dir) => getApp().leaveCodeIsland(dir),
        // 图里的内部链接按名字找目标：找不到给一句话，不「点了没反应」
        onInternalLink: (name) => {
          const target = findByAlias(active().store.blocks, name)
          if (target) void getRegistry().invoke('core.block/focus-block', { blockId: target.id }, via)
          else getApp().toast(t('ui.code.diagram.linkMissing', { name }), 'warn')
        },
        // 外部链接与正文外链同一扇门（壳在窗口那一头只放行白名单协议）
        onExternalLink: (url) => getApp().openExternal(url),
        // 读/写两态的高度不同：切换那一刻作废实测，虚拟化按新形状重估
        onModeChange: () => active().render.heights.forget(block.id),
        // HTML 块的 iframe 报了新高度：行高实测要跟上，虚拟化占位才不漂
        onResize: () => remeasureBlockInLiveEditors(block.id),
        // 折行判据（读写两面同一份）：偏好改了由 `refreshCodeBodies` 就地重读
        wrap: () => codeWrapsOf(prefs(), block.id),
        widget: deps.widgetPort,
      })
      return { root: body.root, dispose: () => body.dispose() }
    },
    (block) => `${block.id}\u0000${prop<string>(block, LANG_PROP) ?? ''}`,
  )
  /**
   * **自动化身体的运行选择器**（运行按钮的落点）：打开的就是**「如果」的命中集**——
   * 有条件 ⇒ 第一行「全部运行 · N」（补收存量），下面列每一块命中（单跑其中一块）；
   * 没条件 ⇒ 每块都算数，全库可搜（同「关联到…」一族），没有「全部」（那是全库）。
   * 单跑与批跑从两颗按钮统一成一个面：规则的候选从来就是条件的命中。
   */
  /**
   * **自动化身体的实例缓存**（与查询体同一条判据）：定义编辑是**多次小写**，
   * 行重画（外来编辑/撤销）不能把它重建一次——输入焦点与展开的行内输入框都要活下来。
   * 挂载本身编辑器无关（已升到面级，卡片静态面与岛共用实例），缓存归各编辑器。
   */
  const automationBodies = createRowBodyCache(mountAutomationBody)
  /**
   * **定义块／标签的正文投影**（与查询体／自动化体同一条判据）：
   * 把「它是什么」的定义拿掉只剩名字 ⇒ 名字下面画定义——定义块挂值配置段
   * （格式／基数／候选域／选项），标签挂字段声明段（非空才画，行判据不画就没身体）。
   *
   * 身体是缓存实例（行重画搬家不重建），内容**每次模型变化后现画**：段组件的
   * render() 返回新鲜元素，与抽屉同一条新鲜度契约（面板也是每次 store 变化
   * 整卡重建）。订阅**不按 id 过滤**：段的内容读跨块派生（选项是定义块的子块、
   * chip 名字与选项名是别的块的投影），只认本块 id 会漏外部改动 ⇒ 防抖到与
   * 抽屉同一档（60ms）再画。能力包（picker／命令接线）与面板同源
   * （`panels.propDeps`），写完重画跟着身体自己的块走。
   */
  const defBodies = createRowBodyCache(mountDefBody, (b) => `${b.id}\u0000${isPropDef(b) ? 'def' : 'declared'}`)
  /**
   * **主体行下管理档**（单主体屏的根行下面那一档：值段 ＋ 声明段）。
   *
   * 实例缓存与上面几个身体同一条判据：段内部有**只在该实例里活着**的东西
   * （声明 chip 展开的选项编辑器、草稿态），行重画重建一次就丢一次；
   * 而任何写入都会让行重建。所以实例属于块、DOM 随行搬。
   *
   * 内容是**投影不是缓存**：搬家时按此刻的真相重画一次（`refresh`）——旧块下属性行
   * 每次行重画都现画，这一档不能比它更旧。不这么做的症状：资产地址就绪只重画行、
   * 不推进块修订号（`asset-views.ts` 的 `onAssetsChange`）⇒ 行脸永远停在「图片不可用」。
   */
  const manageBodies = createRowBodyCache((block, into) => {
    const holder = document.createElement('div')
    holder.className = 'blk-manage-body'
    into.appendChild(holder)
    /**
     * 能力包与抽屉同源（`panels.propDeps`）：写路径、行的派生、显示名只有一份。
     * 主体取「此刻库里那一块」而不是闭包里的旧引用——撤销/换库之后旧对象已不在森林里。
     */
    const caps = getPanels().propDeps(() => kb.get(block.id))
    const section = new ManageFieldsSection(caps, {
      pendingOpen: () => managePendingOpenOf(block.id),
      onTogglePending: () => {
        toggleManagePending(block.id)
        // 估高跟着变：这一行要按新的行数重画（缓存会把实例搬回去，不重建）
        repaintBlock(block.id)
      },
      repaint: () => render(),
      // 折叠/展开改变根行高度：原位重测并回写占位（不换 DOM，段头焦点不丢）
      onCollapsedChange: () => remeasureBlockInLiveEditors(block.id),
    })
    const paint = (): void => {
      const b = kb.get(block.id)
      const el = b ? section.render(b) : null
      holder.replaceChildren()
      if (el) holder.appendChild(el)
      // 字段被清空/撤掉的那一拍：宿主先藏自己（行重画随后把这一格整块摘掉）
      holder.hidden = el === null
    }
    const render = repaintGate(holder, paint)
    render()
    return { root: holder, dispose: () => {}, refresh: render }
  })
  /**
   * **主体根行的管理档占几行**（虚拟化估高用）。
   *
   * 判据与挂载那一份是**同一个函数**（`planManageFields`，输入同一份 `fieldsOf`）：
   * 两处各算一遍，滚动条就会系统性偏小/偏大——那种偏差不报错，只在滚到底部时露出来。
   *
   * 只答「这一块」；「它是不是主体根」由 `view` 判（`focusRootOf` 已经在那一层）——
   * 这里再判一次就是第二份主体判据。内层编辑器拿不到这个回调（构造上不挂），
   * 所以「每个单根岛都长出一块面板」不会发生。
   *
   * ⚠️ 记忆一格：`applyWindow` 会为每一行问一次估高，根行几乎总在窗口里 ⇒
   *    没有记忆时每次滚动都要整库扫一遍定义块与标签块。键取「修订号 ＋ 块 ＋ 展开态」，
   *    三者任一变了就重算（内容改了 revision 一定变）。
   */
  let manageSlotsMemo: { rev: number; id: string; open: boolean; slots: number } | null = null
  const manageRowsOf = (id: string): number => {
    const open = managePendingOpenOf(id)
    const m = manageSlotsMemo
    if (m && m.rev === blocks.revision && m.id === id && m.open === open) return m.slots
    const b = kb.get(id)
    const slots = b ? (planManageFields(kb.fieldsOf(id), open)?.slots ?? 0) : 0
    manageSlotsMemo = { rev: blocks.revision, id, open, slots }
    return slots
  }
  /**
   * **露面身体的实例缓存**（与查询体同一条判据）：镜像的岛编辑器里住着这份装载
   * **自己的折叠表**（视图实例态），投影的 ViewHost 有订阅与冻结结果——
   * 行重画时重建一次就丢一次。缓存键是**「此刻该挂什么身体」的指纹**
   * （指针状态 ＋ 种类 ＋ 指针值）：行重画而判据没变 ⇒ 同一把钥匙 ⇒ 身体整棵搬过去；
   * 改指针、判据翻转（镜像 ⇄ 投影、跟随源换看法）、源被删（身体要换成一句实话）
   * ⇒ 新钥匙 ⇒ 按缓存的延后一拍语义拆旧挂新。
   */
  /** 已经为「这张露面 → 这个目标」请求过子树读（失败不重试；成功由标记判） */
  const embedSubtreeLoads = new Set<string>()
  /** 自动镜像目标未在工作集时请求过补装（同一宿主→目标只发一次） */
  const mirrorTargetLoads = new Set<string>()
  const embedBodyCache = createRowBodyCache(
    (block, into) => {
      /**
       * **露面身体要的是目标的子树**：工作集下引用块指向的目标常是按 id 预取进来的裸块，
       * 直接挂镜像就只剩根行。先补子树，装完重画这一行让身体按完整树重建。
       * 镜像的镜像沿露面链追到最终源：链上每一格都按同一份解析追（缺哪格补哪格）。
       * 失败（目标读不到）不重试：否则每次重画都发一批同样的请求。
       */
      const find = (id: string) => blocks.find(id)
      const tr = traceEmbed(block, find)
      const targetId = tr.status === 'ok' || tr.status === 'dangling' ? tr.targetId : undefined
      // 快照里软删的块已不在可见索引（`find` 返回 undefined）——别把它当成「还没加载」去补读
      const targetAll = targetId ? blocks.index.all.get(targetId) : undefined
      const deleted = Boolean(targetAll && isDeleted(targetAll))
      const loaded = targetId ? blocks.isLoaded(targetId) : false
      // 整库模式没有「未加载」：索引里没有就是真没有（删了或从未存在），不补读
      // 工作集模式：目标还不在内存（或只是裸块）⇒ 先补子树/补块
      if (
        targetId &&
        !deleted &&
        (blocks.partial || loaded) &&
        (!loaded || !blocks.childrenKnown(targetId))
      ) {
        const key = `${block.id}\u0000${targetId}`
        if (!embedSubtreeLoads.has(key)) {
          embedSubtreeLoads.add(key)
          deps.loadDocThen([targetId], () => {
            // 成功＝已加载且子树读全；失败或目标已删保留标记，不重试（否则回落成无限重画）
            if (blocks.isLoaded(targetId) && blocks.childrenKnown(targetId)) embedSubtreeLoads.delete(key)
            repaintBlock(block.id)
          })
        }
      }
      const holder = document.createElement('div')
      holder.className = 'blk-embed-holder'
      into.appendChild(holder)
      const dispose = mountEmbedBody(block, holder, {
        store: blocks,
        run,
        getEditor: active,
        keysBlocked: () => layers.anyOpen() && !layers.allowsEditorKeys(),
        // 岛里的菜单要够到壳：把「装载这份身体的编辑器」一起递进去（见 viewEvents 的 owner）
        wire: (ed2, change2) => wireViewEditor(ed2, change2, via, false, active()),
        onFocus: (next) => {
          setEd(next)
        },
        onChange: (kind) => change?.(kind as 'text' | 'struct' | 'view' | 'load'),
        // 投影＝同一台 ViewHost（surface 'embed'），绑定的是**这一次露面**
        mountView: (hostBlock, target, el, titleInto) => {
          const vh = getPanels().mountEmbedView(hostBlock, target, el, active, titleInto)
          return () => {
            vh.dispose()
            vh.root.remove()
          }
        },
        // 判据翻转（镜像 ⇄ 投影）只能靠重画那一行：身体是这一行的 DOM
        repaint: (id) => repaintBlock(id),
        invoke: (name, args, v) => void getRegistry().invoke(name, args, v ?? via),
        // 镜像首次继承源折叠态（含子树）；之后每宿主独立持久化在外层视图折叠表的前缀键里
        sourceFoldedOf: () => ({ ...(active().doc.folded ?? {}) }),
        mirrorFolds: {
          save: (hostId, folded) => {
            const ed = active()
            const cur = ed.doc.folded ?? {}
            const next = withMirrorFolded(cur, hostId, folded)
            if (sameFoldState(cur, next)) return
            ed.doc.folded = next
          },
        },
        prependMirrorHead: (hostId, text) => {
          const ed = active()
          const b = blocks.find(hostId)
          if (!ed || !b || !embedRefOf(b) || text === '') return false
          ed.beginUndoEntry()
          try {
            ed.write((tx) => {
              tx.patch(hostId, (live) => {
                writeBlockContent(live, prependMirrorHeadContent(live.content, text))
              })
            })
            ed.finishUndoEntry('insert')
          } catch (e) {
            ed.abortUndoEntry()
            throw e
          }
          ed.renderBlock(hostId)
          ed.placeCaretAndFocus(hostId, text.length)
          ed.emitChange('text', [hostId])
          return true
        },
        appendMirrorTail: (hostId, text) => {
          const ed = active()
          const b = blocks.find(hostId)
          if (!ed || !b || !embedRefOf(b) || text === '') return false
          ed.beginUndoEntry()
          try {
            ed.write((tx) => {
              tx.patch(hostId, (live) => {
                writeBlockContent(live, appendMirrorTailContent(live.content, text))
              })
            })
            ed.finishUndoEntry('insert')
          } catch (e) {
            ed.abortUndoEntry()
            throw e
          }
          ed.renderBlock(hostId)
          const after = blocks.find(hostId)
          ed.placeCaretAndFocus(hostId, after ? plainLen(after.content) : 0)
          ed.emitChange('text', [hostId])
          return true
        },
        enterMirrorHostChild: (hostId) => {
          const ed = active()
          const b = blocks.find(hostId)
          if (!ed || !b || !embedRefOf(b)) return false
          return ed.insert.insertChild(hostId) !== null
        },
        renameMirrorTarget: (hostId, targetId, nextLeaf) => {
          const ed = active()
          const host = blocks.find(hostId)
          const target = blocks.find(targetId)
          if (!ed || !host || !target || embedRefOf(host)?.block !== targetId || !isAutoMirrorAliasRoot(target)) {
            return false
          }
          const oldPrimary = primaryAliasOf(target)
          const nextFull = mirrorRenamedPrimaryAlias(oldPrimary, nextLeaf)
          if (nextFull === '' || normalizeAlias(nextFull) === normalizeAlias(oldPrimary)) return false
          const runRename = (): boolean => {
            const liveEd = active()
            const liveHost = blocks.find(hostId)
            const liveTarget = blocks.find(targetId)
            if (
              !liveEd ||
              !liveHost ||
              !liveTarget ||
              embedRefOf(liveHost)?.block !== targetId ||
              !isAutoMirrorAliasRoot(liveTarget)
            ) {
              return false
            }
            const curPrimary = primaryAliasOf(liveTarget)
            const blocked = aliasClaimBlockReason(blocks, nextFull)
            if (
              blocked !== undefined
            ) {
              getApp().toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
              return false
            }
            const state = blocks.aliasState(nextFull)
            if (state.kind === 'owned' && state.id !== liveTarget.id) {
              const holder = state.loaded ? blocks.find(state.id) : undefined
              if (holder) {
                getApp().nameTaken(liveTarget.id, nextFull, holder)
              } else {
                getApp().toast(t('ui.toast.aliasUnloaded'), 'warn')
              }
              return false
            }
            liveEd.beginUndoEntry()
            try {
              liveEd.write((tx) => {
                tx.patch(targetId, (b) => writeRename(b, curPrimary, nextFull))
              })
              liveEd.finishUndoEntry('other')
            } catch (e) {
              liveEd.abortUndoEntry()
              throw e
            }
            liveEd.renderBlock(targetId)
            liveEd.emitChange('text', [targetId])
            return true
          }
          if (deferAliasGate(blocks, nextFull, () => void runRename())) return true
          return runRename()
        },
        openMirrorTrigger: (req) => {
          const rowEd = active()
          openMirrorTrigger({
            ...req,
            apply: (ch, pick) => {
              // 别名模式只允许 `#` 把标签写到源块：不接受行内引用或往别名插任何 run
              if (req.surface === 'title') {
                const assign = pick.kind === 'tag' || (pick.kind === 'newTag' && pick.action === 'assign')
                if (ch !== '#' || !assign) return false
              }
              return rowEd.acceptMirrorHashPick(req.hostId, req.targetId, pick)
            },
          })
        },
        closeMirrorTrigger: () => closeMirrorTrigger(),
        dismissMenus: () => layers.closeMenu(),
      })
      return { root: holder, dispose }
    },
    (block) => {
      const find = (id: string) => blocks.find(id)
      const tr = traceEmbed(block, find)
      const target = tr.status === 'ok' && tr.target ? tr.target : undefined
      const kind = embedBodyOf(block, find)
      /**
       * **镜像的折叠态在岛里，不在这一行的 CSS 里**：折／展必须重挂身体
       * （岛是另一个编辑世界，它的折叠表由装载那一刻带进去），所以要进键。
       * 投影相反——它的折叠只是 CSS 藏结果面板，重挂会丢冻结结果与滚动位置，
       * **不许**进键。两个方向都写错一次才看得见，理由留在这里。
       */
      const mirrorFold = kind === 'mirror' && active() && isFolded(active().doc, block.id) ? 'f' : 'u'
      const derived = embedRefOf(block) ? 'm' : 'x'
      const autoPage = derived === 'm' && target !== undefined && isAutoMirrorAliasRoot(target) ? 'p' : 'n'
      return [
        block.id,
        derived,
        autoPage,
        tr.status,
        tr.targetId,
        target && isDeleted(target) ? 'deleted' : '',
        kind,
        tr.view,
        // 子树读全了没有：裸块挂出来的身体是「只有根行」的，装完必须换一把钥匙重建
        target ? (blocks.childrenKnown(target.id) ? 'k' : 'u') : 'm',
        mirrorFold,
      ].join(':')
    },
  )
  /**
   * **gutter 取值菜单的共用打开器**：右键入口与左键未命中自动化的兜底共用。
   * 行由装配层现画（选项身份/作用域只有库读得准），选中后走 `core.props/set-value`。
   *
   * **推迟到本轮事件之后开**：gutter 的入口走 `mousedown`（避免先挪光标），
   * 而浮层的「点别处关」监听也挂在 `document` 的 `mousedown` 上 —— 同步开会
   * 让同一个事件在冒泡到 `document` 时把刚开的菜单关掉（表现为「点了没反应」）。
   * 必须用**宏任务**：Chromium 在同一个 mousedown 的各监听器之间会清微任务，
   * `queueMicrotask` 仍早于 document 那个监听器（实测点了没反应）。
   */
  const openGutterMenu = (blockId: string, propId: string, anchor: DOMRect): void => {
    const block = kb.get(blockId)
    const def = kb.get(propId)
    if (!block || !def) return
    const current =
      cardinalityOf(def) === 'many'
        ? valueListOf(block.props?.[propId])
        : singleValueOf(block.props?.[propId])
    setTimeout(() =>
      openChoicePicker({
        layers,
        def,
        choices: choicesFor(propId, kb.roots()),
        current,
        anchor,
        labelOf: (c) => choiceDisplayLabel(c, def),
        onCreate: (label) => {
          void getRegistry().invoke('core.props/create-choice-and-set', { blockId, propId, label }, via)
          return allChoicesOf(kb.get(propId) ?? def).find((c) => c.label.trim() === label.trim())?.id ?? ''
        },
        onPick: (next) => {
          void getRegistry().invoke('core.props/set-value', { blockId, propId, value: next }, via)
        },
      }),
    )
  }

  return {
    change,
    // 划选气泡（顶部工具栏作废后的落点）：选区一变就重算「该不该在、装哪几颗」
    selChange: () => {
      refreshSelectionBar()
    },
    /**
     * 编辑器报「此刻在敲什么」：同一个触发字符继续打字就只换行（浮层不重建、不抢焦点），
     * 换成另一个字符（或从关闭状态敲下）才重新打开。
     */
    triggerQuery: (hit, rect) => {
      // 第二段（成员搜索）／插入时命名开着：行由浮层自己的输入框驱动，编辑器这边的
      // 上报一律忽略（此刻焦点在浮层，正文不该有输入；这条守卫防的是浮层被阶段一
      // 的状态机夺走——刚关掉的候选面弹回来盖住命名框）
      if (triggerState.stageTag || triggerState.refNameStage) return
      if (hit === null) {
        // 触发词没了（删了／光标挪到没有触发词的地方）：否决记录随之失效——
        // 那次出现已经不存在，留着它反而会误伤「在同一位置重新敲触发字符」
        triggerState.lastHit = null
        triggerState.dismissed = null
        if (triggerState.triggerCh) {
          triggerState.triggerCh = null
          triggerState.lastInstanceOnly = false
          layers.closeMenu()
        }
        return
      }
      triggerState.lastHit = hit
      const d = triggerState.dismissed
      if (
        d &&
        d.blockId === hit.blockId &&
        d.ch === hit.ch &&
        d.from === hit.from &&
        Boolean(d.instanceOnly) === Boolean(hit.instanceOnly)
      ) {
        // 被否掉的这一次（Esc／点外关掉、字留着当纯文本）：继续打字不复活浮层
        if (triggerState.triggerCh) {
          triggerState.triggerCh = null
          triggerState.lastInstanceOnly = false
          layers.closeMenu()
        }
        return
      }
      // 另起了一次触发（不同块／不同字符／不同位置／`#`↔`##` 模式切换）：旧否决不再有效
      triggerState.dismissed = null
      const trigger = triggers.get(hit.ch)
      if (!trigger) return
      const nextInstanceOnly = hit.ch === '#' && hit.instanceOnly === true
      if (triggerState.triggerCh === hit.ch && layers.open) {
        if (hit.query !== triggerState.lastQuery || nextInstanceOnly !== triggerState.lastInstanceOnly) {
          if (refreshTrigger) {
            refreshTrigger(hit.ch, hit.query, nextInstanceOnly)
          } else {
            triggerState.lastQuery = hit.query
            triggerState.lastInstanceOnly = nextInstanceOnly
            const res = trigger.result ? trigger.result(hit.query, { instanceOnly: nextInstanceOnly }) : undefined
            layers.setRows(res ? res.rows : trigger.source(hit.query))
            if (hit.ch === '#') {
              layers.setTitle(nextInstanceOnly ? t('ui.retrieval.instanceTitle') : trigger.title)
              layers.setEmptyText(nextInstanceOnly ? t('ui.retrieval.instanceEmpty') : trigger.emptyText)
              layers.setFooter(resultCountFooter(res))
            }
          }
        }
        return
      }
      // The caret can scroll into view after typing. Keep the menu on the live caret,
      // but never follow a different editor or block.
      const triggerEditor = active()
      const anchor = () => triggerEditor.caretBlock() === hit.blockId ? triggerEditor.caretRect() : null
      openTrigger(hit.ch, hit.query, anchor() ? anchor : rect, undefined, nextInstanceOnly)
    },
    refClick: (ref, mods, el) => getPopovers().handleRefClick(ref, mods, el),
    refFields: (runId, el) => getPopovers().handleRefFields(runId, el),
    tagFields: (hostId, tagId, el) => getPopovers().handleTagFields(hostId, tagId, el),
    subjectRelationOrder: (id, side) => prefs().subjectRelationOrders[subjectRelationOrderKey(deps.libraryId(), id, side)] ?? [],
    reorderSubjectRelations: (id, side, ids) => {
      const orders = prefs().subjectRelationOrders
      const key = subjectRelationOrderKey(deps.libraryId(), id, side)
      if (sameValue(orders[key] ?? [], ids)) return
      if (ids.length < 2) delete orders[key]
      else orders[key] = [...ids]
      deps.scheduleDeviceSave()
    },
    tagActions: {
      forBlock: tagActions.forBlock,
      run: (hostId, action) => {
        adoptEditor()
        tagActions.run(hostId, action)
      },
    },
    /** 行尾引用数徽标：不弹预览，zoom 到本体并打开底部反链栏（预览归 hover） */
    refCountClick: (id) => refPeek.openAtBar(id),
    /** 行尾冲突徽章：打开「哪几处两版、各留哪一版」的浮层（浮层归装配层，这里只转发） */
    conflictClick: (blockId) => getApp().openConflictPopover(blockId),
    /**
     * **资产此刻的样子**：所有编辑器实例共用这一个函数，于是同一张图在
     * 正文／挂载区／查询结果／侧槽里长得一样（同一份答案，不是四份实现）。
     * 字节缺失 ⇒ `missing`，资产库打不开 ⇒ `unavailable`；两者都不抛错、不空白。
     */
    assetView: assetViewOf,
    /**
     * 非引用的行内原子被点：图片默认开 lightbox，`⌥` 才看详情；
     * 缺失/不可用**不开空 lightbox**，直接给详情（那里面说清为什么没有图）。
     */
    cardTags: () => {
      const { autoTag, tagBoth, tagUnder } = prefs().cardPrefs
      return autoTag ? { both: tagBoth, under: tagUnder } : null
    },
    clozePick: (blockId, cloze) => void getRegistry().invoke('core.card/pick-cloze', { blockId, cloze }, 'view'),
    onAtomClick: (atom, el, mods) => getPopovers().handleAtomClick(atom, el, mods, via),
    /** 右键一枚行内原子：引用改锚文本、标签摘归属、图看详情——三类身份三组动作 */
    atomMenu: (hit, el, rect) => {
      adoptEditor()
      getPopovers().handleAtomMenu(hit, el, rect)
    },
    /** 右键被备注的文本：打开（浮窗）／侧栏／删除——「对这一处做什么」 */
    annoMenu: (hit, rect) => getPopovers().handleAnnoMenu(hit, rect),
    onCopy: (ids, text) => {
      clipboard.remember({ ids: [...ids], text })
    },
    onPastedLinkTitle: (runId) => {
      getApp().autoFetchLinkTitle(runId)
    },
    ...(clipboard.resolvePastedLink
      ? { resolvePastedLink: (fallback: PasteLinkCandidate) => clipboard.resolvePastedLink!(fallback) }
      : {}),
    /** 标签引用的 paste 与 drop 共用门面那一条写路径（一批一步撤销、值不覆盖） */
    pasteTag: (payload, ids) => getApp().pasteTag([...ids], payload),
    tagLabel: (id) => {
      const b = kbGet(id) ?? blocks.find(id)
      return b ? displayNameOf(b) : id
    },
    /**
     * 粘贴图片：落点在事件里已经捕获，这里只管校验 → 入库 → 放下。
     * 失败一律有文案（用户刚按了粘贴，「什么都没发生」是最糟的反馈）。
     * 一次粘贴的**每一张**都放（从前只取第一张，其余静默丢）。
     */
    onPasteImage: async (files, point, opts) => {
      await getApp().insertDroppedFiles(files, point ?? undefined, { anchor: opts?.anchor })
    },
    /**
     * 拖入文件：落点由事件层松手时捕获。有路径可引用的文件先弹选择器问拷贝还是链接，
     * 否则直接拷贝（判定在资产装配层）。没接这条路的编辑器才走未支持文案（见视图层）。
     */
    onDropFiles: async (files, point, opts) => {
      await getApp().insertDroppedFiles(files, point ?? undefined, { anchor: opts?.anchor })
    },
    /**
     * **正文里的露面身体**（镜像／投影）：同一套分派在正文、挂载区、侧槽里都走这里
     * （实例缓存见上方 `embedBodyCache`——身体跨行重画活下来）。
     *
     * 身体里是另一台编辑器或一张表 ⇒ 返回卸载函数（外层换 DOM 之前必须调用）。
     * `onFocus` 把「活动编辑器」切到里层：键位走命令层，认的是当前这一台。
     */
    embedBody: (block, into) => embedBodyCache(block, into),
    /** 代码块的 CM6 岛（实例缓存同上；静态投影面不接这条回调） */
    codeBody: (block, into) => codeBodies(block, into),
    /**
     * **数学块的身体**（`_math` 的 KaTeX 投影）：没有实例、没有 dispose；
     * 点击交给同一条 `open-math` 命令，源浮层与块菜单走同一个入口。
     */
    mathBody: (block, into) =>
      drawMathBody(block, into, {
        onEdit: (id) => void getRegistry().invoke('core.editor/open-math', { blockId: id }, 'view', uiCtx()),
      }),
    /**
     * **媒体/文件块的身体**：图片、书、本地视频/音频与远程视频共用这一份分派；
     * 没有编辑器实例、没有 dispose，原地播放器仍住独立一层（`ui/media/media-stage.ts`）。
     */
    assetBody: (block, into) =>
      drawAssetBody(block, into, {
        onResize: (w) => void getRegistry().invoke('core.block/set-asset-width', { blockId: block.id, width: w }, 'menu'),
        /**
         * 点图开 lightbox：与行内原子同一条手势（114 D9 的「左键＝打开」）。
         * 落点用图自己那张矩形——浮层贴着它出现，读者一眼知道放大的是哪一张。
         */
        onOpen: (anchor) => {
          const source = assetSourceOf(block)
          const view = source ? sourceViewOf(source) : null
          if (!view || !assetViewUsable(view) || !isImageMime(view.mime)) return
          const dims = view.w && view.h ? `${view.w}×${view.h}` : ''
          const size = view.size !== undefined ? formatBytesOf(view.size) : ''
          getPopovers().openLightbox(
            {
              url: view.url,
              subtitle: [dims, size].filter((x) => x !== '').join(' · '),
              next: {
                label: t(masksOf(block).length > 0 ? 'ui.mask.edit' : 'cmd.card.masks'),
                icon: 'lucide:rectangle-ellipsis',
                run: () => void getRegistry().invoke('core.card/masks', { blockId: block.id }, 'menu'),
              },
            },
            anchor,
          )
        },
        /** 书卡：点它进这本书的阅读面（书不是另一台编辑器，不进实例缓存） */
        onOpenBook: (id) => getApp().openReader(id),
        bookProgress: (id) => readingFractionOf(prefs().readingProgress[id]),
        /** 媒体卡（本地视频/音频与远程视频）：点它进原地播放层 */
        onOpenMedia: (id) => getApp().openPlayer(id),
        onSetCover: (id, trigger) => void getApp().openMediaCoverPicker(id, trigger),
        canPlayMedia: () => deps.mediaCanPlay(),
        remoteCover: (id, url) => deps.mediaCover(id, url),
        onOpenExternal: (url) => void getApp().openExternal(url),
        /** 无来源媒体草稿的原地输入：粘贴自动识别，或按钮选文件 */
        onMediaInput: (id, value) => void getApp().submitMediaInput(id, value),
        onMediaInputFiles: (id, files) => getApp().fillMediaDraftFiles(id, files),
        onMediaPickFile: (id, mode) => getApp().pickMediaFile(id, mode),
        /** 外部来源不可用时的三个恢复动作（选文件/弹目录归装配层） */
        onRetry: (id) => getApp().retryExternalBlock(id),
        onRelink: (id) => void getApp().relinkExternalBlock(id),
        onReimport: (id) => void getApp().reimportExternalBlock(id),
        onRelocateRoot: (id) => void getApp().relocateRootForBlock(id),
        /** 来源互转与打开（路径解析归主进程；web 无此能力时按钮不出现） */
        onCopyIntoLibrary: (id) => void getApp().copyAssetIntoLibrary(id),
        onReferenceLocally: (id) => void getApp().referenceAssetLocally(id),
        onOpenFile: (id) => void getApp().openAssetFile(id),
        onExportFile: (id) => void getApp().exportAssetFile(id),
      }),
    /**
     * **正文里的查询体**：与段尾宿主同一台 `ViewHost`，只是贴在查询块那一行下面。
     *
     * 只给「块的真实位置」这两种表面（正文、右槽窗口）：里层编辑器
     * （挂载区／露面的镜像／查询结果自己）不挂这条 —— 那一层画的是**结果行**，
     * 不是结果行自己的位置。深度 1 由**有没有这个回调**在构造上固定，
     * 不是运行时用 visited 集合拦。
     */
    ...(inlineViewBodies || bodies
      ? {
          viewBody: bodies?.viewBody ?? ((block: Block, into: HTMLElement) => viewBodies(block, into)),
          /** **自动化块的三段式身体**：与查询体同一扇门（只给「块的真实位置」），同一缓存纪律 */
          automationBody: bodies?.automationBody ?? ((block: Block, into: HTMLElement) => automationBodies(block, into)),
          /** **定义块／标签的正文投影**：与查询体同一扇门、同一缓存纪律（见上面 `defBodies`） */
          defBody: bodies?.defBody ?? ((block: Block, into: HTMLElement) => defBodies(block, into)),
          /**
           * **主体行下的管理档**：只给「块的真实位置」（`inlineViewBodies`）。
           * 卡片子树编辑岛只借了宿主面的身体缓存（`bodies`），它画的是卡片投影的同一份
           * 行集，不是单主体屏——挂上管理档会退回「声明/自有」整段，卡片高度当场跳。
           */
          ...(inlineViewBodies
            ? {
                manageProps: (block: Block, into: HTMLElement) => manageBodies(block, into),
                /**
                 * 管理档的行数（估高）：与挂载那一份同一个 `planManageFields`。
                 * 同一扇门给：内层编辑器没有管理档，就不该按它有来估高。
                 */
                manageRows: (id: string) => manageRowsOf(id),
              }
            : {}),
        }
      : {}),
    /**
     * **单主体屏根行的封面**：拖拽/键盘只报「要写哪个值」，写回、撤销、落盘与重画
     * 全走 `App.setBlockCover`（与配置弹窗的 `ctx.write` 同一条 `writeProps` 落点）。
     */
    coverHeight: (blockId, height) => {
      getApp().setBlockCover(blockId, { height })
    },
    coverY: (blockId, y) => {
      getApp().setBlockCover(blockId, { y })
    },
    coverConfigure: (blockId, anchor) => {
      getApp().openBlockConfig(blockId, { anchor })
    },
    coverClear: (blockId) => {
      getApp().setBlockCover(blockId, { enabled: false })
    },
    /**
     * **块下属性区**：值文本、密度与点击都在这一层（`view` 不 import `ui`）。
     *
     * 档位与「这块有没有就地展开」在这里现算（渲染器不认识偏好）：
     * 两者合成**这一块此刻的排布**，与虚拟化的估高（`propsRows`）吃同一份判据。
     * 点一项 ⇒ 打开属性面板并聚焦那一栏；点 `+N` ⇒ 就地展开；写入仍走同一条命令。
     */
    propsLine: (block, data, into) => propsLineRenderer(block, data, into, resultOutline()),
    /**
     * **块下属性区画几行**（虚拟化估高用）：与上面那次渲染同一个判据
     * （`belowFieldsRows`），所以「可见区」与「占位」不会各算一遍而漂。
     */
    propsRows: (id: string, data: BelowFields) => belowFieldsRows(data, propsDensity(id, resultOutline())),
    // 空天格子里落笔：复盘格中心＝物化并回到复盘；单日/回收站格中心＝物化/恢复并进这一天；
    // Shift/⌘＝同一天开右槽/新 tab（显式开到别的面 ⇒ 按「打开这一天」物化）。
    shellWrite: (date, place, kind = 'review') => {
      if (place && place !== 'center') {
        void getApp().openJournal(date, place)
        const axis = openAxisOf(place)
        if (axis) getApp().axisTo(axis)
      } else void getApp().journalShellWrite(date, kind)
    },
    // 剪切味的源块已都不在（已按正文降级粘贴）：给一句实话，不让 ⌘V 看起来没发生
    clipboardNotice: (kind) => {
      if (kind === 'move-source-gone') getApp().toast(t('ui.toast.moveSourceGone'), 'warn')
    },
    /**
     * **段落不能有子块**：确认后把这一段转成列表项，并继续原动作。
     * 转换与继续在 `convertParagraphAnd` 里收成一个命令分组（一步撤销）。
     */
    paragraphAsParent: (parentId, retry) => {
      const ed = editor()
      layers.confirm({
        title: t('ui.style.paragraphParentTitle'),
        body: t('ui.style.paragraphParentBody'),
        confirmLabel: t('ui.style.paragraphParentConfirm'),
        onConfirm: () => ed.convertParagraphAnd(parentId, retry),
      })
    },
    /** 标题井号数与派生级别不一致：只提示，不落级别（DM16） */
    styleNotice: (kind, level) => {
      if (kind === 'heading-level-mismatch') {
        getApp().toast(t('ui.style.headingLevelMismatch', { level: String(level) }), 'info')
      }
    },
    // **左键点块标 ＝ 聚焦/zoom**。与面包屑那一格同一条命令，
    // 所以「点块标进去」与「点面包屑出来」共用一套语义，没有第二种入口。
    focusBlock: (blockId) => void getRegistry().invoke('core.block/focus-block', { blockId }, via),
    /** 自动镜像目标未装载：按宿主去重补装，装完重画宿主行让它从普通引用变成镜像 */
    mirrorTargetLoad: (hostId, targetId) => {
      if (!blocks.partial) return
      if (blocks.isLoaded(targetId) && blocks.childrenKnown(targetId)) return
      const key = `${hostId}\u0000${targetId}`
      if (mirrorTargetLoads.has(key)) return
      mirrorTargetLoads.add(key)
      deps.loadDocThen([targetId], () => {
        if (blocks.isLoaded(targetId) && blocks.childrenKnown(targetId)) mirrorTargetLoads.delete(key)
        repaintBlock(hostId)
      })
    },
    /** 右键点普通 select 的 gutter 图标：总是开取值菜单 */
    pickChoice: (blockId, propId, anchor) => openGutterMenu(blockId, propId, anchor),
    /** 左键点普通 select 的 gutter 图标：先让唯一点击自动化处理，没命中才开菜单 */
    clickGutter: (blockId, propId, anchor) => {
      const r = getRegistry().invoke('core.automation/run-click', { blockId, propId }, via)
      if (r.handled) return
      openGutterMenu(blockId, propId, anchor)
    },
    /**
     * 点导轨段不再走命令层：折叠表是**每台编辑器一份**的视图实例态，
     * 镜像岛与源同屏时走「活动编辑器」就会点了镜像的线、折了源——
     * 编辑器桥直调行所属的那一台（见 `editor.ts` 的桥注释）。
     * `core.editor/toggle-children-collapse` 仍是命令面（面板／键位），作用于聚焦编辑器。
     */
    // 块标／面包屑的打开：落点（Shift＝右槽，⌘/Ctrl＝新 tab，普通＝中心）由唯一路由分流
    openBlock: (blockId, place) => getApp().openBlock(blockId, place),
    ...(deps.crumbSiblings ? { crumbSiblings: deps.crumbSiblings } : {}),
    // 结构动作后光标不可见的兜底：所有编辑器共用同一份实现（判据在 focusSourceInMain）
    focusSource: (blockId) => focusSourceInMain(blockId),
    /**
     * **身体块行头的折叠按钮**：只折身体那一格（`bodyFolded`），不碰子块。
     *
     * 用**画这一行的那台**编辑器（预览／挂载区里的行不归当前活动那台）：
     * 折叠表是每台编辑器一份的视图实例态，走「活动编辑器」会折错行。
     */
    blockAction: (act, id, owner) => {
      if (act === 'wide') {
        getApp().openBlock(id, 'tabWide')
        return
      }
      if (act !== 'body-fold') return
      const target = owner ?? active()
      // 点行头控件不是正文编辑：程序化点击不会把焦点交给按钮，先把光标面让出来
      if (document.activeElement === target.container) target.container.blur()
      target.toggleBodyCollapse(id)
    },
    /** 图片工具条的“图内文字”：smart 动作归命令层（有文本复制，没有就识别并开面板） */
    maskAction: (blockId) => void getRegistry().invoke('core.card/masks', { blockId }, 'menu'),
    ocrAction: (blockId) => void getRegistry().invoke('core.image/ocr', { blockId }, 'menu'),
    /**
     * **代码块的语言徽章**：点开一张语言单子，选中即写 `_lang`。
     *
     * 行由 `core/infra/code-lang.ts` 那张表生成（与块菜单里那一族行同源），
     * 当前语言打勾；命令带显式 `blockId`，不靠「光标在哪一块」猜——
     * 徽章在标题行尾，点它不保证光标已经落进这一块。
     *
     * 单子可搜索：语言表是几十行，按名字过滤比滚动快一个数量级。
     * （挂载编辑器无关，升在面级；这里按本面的 via 绑定。）
     */
    codeLangMenu: codeLangMenuOf(via),
    /**
     * **引述块的类型徽章**：点开类型单，选中即写 `_callout`；末尾两行是
     * 「新建类型…」（建好并应用到**这一块**，一笔撤销）与「管理类型…」。
     *
     * 行由类型表现读（与徽章同源）：用户自定义的类型与内置的排在同一个单子里。
     * 类型多到一屏放不下时给搜索框（判据是「这一层有多少行」）。
     */
    /** 摘录出处 chip：打开书的阅读面并跳到位置（引擎不认识这一层，装配层给） */
    openCite: (blockId) => getApp().openCite(blockId),
    calloutMenu: (blockId, anchor, trigger) => {
      const b = kb.get(blockId)
      const types = calloutTypesOf((id) => kb.get(id))
      const live = liveCalloutTypes(types)
      const current = calloutTypeOf(b ? prop<string>(b, CALLOUT_PROP) : undefined, types)
      layers.openMenu({
        rows: [
          ...live.map((v) => ({
            id: `callout/t/${v.id}`,
            label: v.label,
            icon: v.icon,
            // 勾只出现在一行上：未选中行给空串，不留一列 `·` 噪声
            hint: v.id === current.id ? '✓' : '',
            group: 'callout/1',
          })),
          { id: 'callout/new', label: t('ui.callout.newType'), icon: 'lucide:plus', group: 'callout/2' },
          { id: 'callout/manage', label: t('ui.callout.manageTypes'), icon: 'lucide:settings-2', group: 'callout/2' },
        ],
        anchor,
        trigger,
        title: t('ui.callout.typeTitle'),
        width: 260,
        // 十几个类型按名字找比滚动快；短单子不因此多一个输入框
        searchable: live.length > 12,
        onPick: (row) => {
          const liveAnchor = (): DOMRect | null =>
            trigger.isConnected ? trigger.getBoundingClientRect() : null
          if (row.id === 'callout/new') {
            openCalloutTypeCreator({
              layers,
              anchor: liveAnchor,
              title: t('ui.callout.newTypeTitle'),
              submitText: t('ui.callout.create'),
              onSubmit: (label) => {
                void getRegistry().invoke('core.callout/create-and-apply', { blockId, label }, via)
                // 提交即走：命令失败会 toast，输入框留着只会让人再点一次
                layers.closePopover()
              },
            })
            return
          }
          if (row.id === 'callout/manage') {
            openCalloutTypesManager({
              layers,
              anchor: liveAnchor,
              types: () => calloutTypesOf((id) => kb.get(id)),
              dispatch: (command, args) => void getRegistry().invoke(command, args ?? {}, via),
            })
            return
          }
          const variant = row.id.slice('callout/t/'.length)
          void getRegistry().invoke('core.block/set-callout', { blockId, variant }, via)
        },
      })
    },
    blockMenu: (blockId, rect, appearanceHost, trigger, offset) => {
      // 菜单开在这一台身上 ⇒ 命令也作用在这一台（右键不产生焦点，不能等 onFocus）
      adoptEditor()
      const ed = active()
      const appearanceBlock = appearanceHost ? blocks.find(appearanceHost) : undefined
      const appearanceTrace = appearanceBlock ? traceEmbed(appearanceBlock, (id) => blocks.find(id)) : null
      const appearanceTargetId = appearanceTrace?.status === 'ok' ? appearanceTrace.targetId : ''
      /** 右键落在宿主行本身／岛根行：删除块打的是本处宿主；更深子块仍按子块自己删 */
      const appearanceRoot = Boolean(
        appearanceHost && (blockId === appearanceHost || (appearanceTargetId !== '' && blockId === appearanceTargetId)),
      )
      /**
       * **选区在场时不清它**：同一张菜单的「复制 / 删除 / 缩进」在选区态要多作用于整组——
       * 选区就是这次调用的目标集，清掉它等于把用户刚选的三块悄悄换成一块。
       * 菜单行由 `when` 决定在场与否（选区独有的几行用 `blockSelection`），
       * 命令自己读选区决定规模；这里只负责「这算不算对选区的操作」。
       */
      const inTextCoverage = ed.bsel.textCoveredIds().includes(blockId)
      if (!ed.bsel.inBlockSelection(blockId) && !inTextCoverage) ed.bsel.clearBlockSelection()
      /**
       * **真光标放进目标块**，而不是只把模型选区指过去：块菜单的命令落点是
       * 「当前光标块」（`curBlock` ⇒ `caretBlock()` ⇒ `sel.aBlock`），而菜单关闭时
       * 焦点归还会把打开前快照的 DOM 选区还原回来、选区同步跟着把 `sel` 冲回
       * 原光标块 —— 只写模型的那次赋值活不到命令执行。光标真的落在目标块上，
       * 快照与归还就都围着它转，菜单项无论怎么触发都打在同一块上。
       *
       * 落点偏移：右键由视图层按点击坐标算好（`offset`，块标在正文左侧几何上即 0）
       * ——菜单里依光标的动作按真实点击位置算，而不是一律块首；只有只读投影行等
       * 量不到落点时才缺席，回落既有口径（同块保留原偏移、异块归 0）。
       */
      // 右键落在跨块文字覆盖的块上（块标／gutter）时保留覆盖目标：块菜单命令按整组做，
      // 若在这里落一次光标，跨块 Range 会被换成单块插入点，覆盖目标当场丢失。
      if (!inTextCoverage) {
        ed.placeCaret(blockId, offset ?? (ed.sel?.aBlock === blockId ? (ed.sel?.aOff ?? 0) : 0))
      }
      const soleDay = ed.soleDayOf(blockId)
      showMenu({
        kind: 'menu',
        prefix: 'block/',
        anchor: rect,
        width: BLOCK_MENU_WIDTH,
        // 目标进请求：命令拿到显式 blockId，不再靠「活动编辑器的光标」猜；
        // 编辑器面的 ctx 仍是这一台（右键前光标已落进目标块）。
        target: { blockId, surface: 'editor' },
        // 同一块再右键一次＝收起（toggle）：触发元素只是落点，稳定判据用块 key——
        // 行会被 placeCaret/重渲染换节点，只靠元素身份 toggle 会断成「关了又开」。
        ...(trigger ? { trigger } : {}),
        triggerKey: `block:${blockId}`,
        // 右键落在露面行上（投影行的绑源块标／镜像岛里的源行）：菜单开在源上，
        // 附**这一次露面自己的入口**——露面块 id 只有打开这一刻才知道，走现算追加项。
        // 「看法」必须有：镜像行没有任何别的路径够到指针菜单（跟随源／固定大纲／命名视图），
        // 而菜单里那个「视图…」是**源块**的视图菜单——从镜像行切它改的是源，不是这一次露面。
        // 删除块走普通块那一行（同一文案与一步体验）：宿主行/岛根行的目标在 onPick 里改判到壳，
        // 子块仍删子块自己；不再另摆「移除这次露面」——同一个删除动作不出现两种说法。
        // 聚焦的唯一内容根另有一档：删完会退出聚焦到父块，行上预告后果——
        // 不弹确认框（代价按连带算，空块零连带），但点在删除前就知道屏幕上会发生什么。
        // 一天的最后一个块是第三档：**只有它本来就是空槽时**删除才是空转（写入口会补回
        // 等价空块，日期行只读）⇒ 保留「写明原因、点不动」一行；有内容／子树／属性时
        // 走普通「删除」，写漏斗同笔补空槽＝清空今天。
        ...(appearanceHost
          ? {
              /**
               * **删掉绑定表里那两条「新建块」**：它们被 `stampTarget` 灌成**源**的 id
               * （块标绑源），而源可能是森林顶层的块 ⇒ 落点退成「给源加子块」，
               * 与字面不符。下面两条显式项把目标改成**壳**。
               */
              omitCommands: ['core.editor/insert-block', 'core.editor/insert-block-before'],
              extraRows: [
                /**
                 * **在这一次露面这一行的上下建块**（2026-11-26）。
                 *
                 * 为什么需要：露面行的正文槽是 `display:none`（它的名字由身体首行承担），
                 * 光标**永远进不去** ⇒ Enter／`⌘⇧↵`／菜单里那两条结构项全部落空，
                 * 只剩「删除」可用（它有单独分支）。而露面块**占着一个真实的位置**
                 * （父＋序号都在），「在这一行旁边加一行」是个成立的动作。
                 *
                 * ⚠️ **落点是壳，不是源**：
                 *   · 壳有位置（父＋序号），**总能建**；
                 *   · 源可能是**森林顶层**的块 —— 那里没有兄弟位（`insertSiteOf` 会退成
                 *     「首个子块」），于是「在下方新建块」会静默变成「给源加子块」，
                 *     与字面不符（实测）；
                 *   · 用户点的是「这一页的这一行」，新块就该出现在它旁边。
                 *
                 * 源自己的结构由**镜像身体里那台岛编辑器**负责：在岛里按 Enter 就是给源加块，
                 * 那两条入口语义不同、各有各的落点，不该合成一条。
                 */
                {
                  id: 'appearance-insert-above',
                  label: t('menu.label.insertAbove'),
                  group: 'block/3-appearance',
                  command: 'core.editor/insert-block-before',
                  args: { blockId: appearanceHost },
                },
                {
                  id: 'appearance-insert-below',
                  label: t('menu.label.insertBelow'),
                  group: 'block/3-appearance',
                  command: 'core.editor/insert-block',
                  args: { type: 'paragraph', blockId: appearanceHost },
                },
                {
                  id: 'appearance-views',
                  label: t('ui.embed.viewMenuRow'),
                  tip: t('ui.embed.viewChoiceHint'),
                  group: 'block/0-open',
                  // 这一行的级联子层要认**露面壳**（指针在壳上）；不写就只有 `blockId`
                  // 默认的源块，子层会去改源。`onPick` 仍留给「没有子层时」的旧口径。
                  args: { blockId: appearanceHost },
                },
              ],
            }
          : isFocusRoot(blockId)
            ? {
                omitCommands: ['core.block/delete'],
                extraRows: [
                  {
                    id: 'delete-focus-root',
                    label: t('menu.delete.focusRoot'),
                    hint: t('menu.delete.focusRootHint'),
                    group: 'block/6-delete',
                    command: 'core.block/delete',
                    danger: true,
                  },
                ],
              }
            : soleDay && journalDate(soleDay) === todayISO() && isBlankWritableSlot(blocks.find(blockId))
              ? {
                  omitCommands: ['core.block/delete'],
                  extraRows: [
                    {
                      id: 'delete-day-last',
                      label: t('menu.label.delete'),
                      hint: t('menu.delete.dayLastHint'),
                      group: 'block/6-delete',
                      disabled: true,
                      danger: true,
                    },
                  ],
                }
              : {}),
        onPick: (row) => {
          if (row.id === 'appearance-views') {
            const embed = appearanceHost ? blocks.find(appearanceHost) : undefined
            if (embed) viewMenus.openEmbedViewMenu(embed)
            return
          }
          /**
           * **露面行的两条「在上下建块」不能走 `App.ed`**：壳住在外层编辑器里，
           * 而菜单可能是岛里开的（`App.ed` = 岛）⇒ 命令的 `locate` 在岛里找不到壳，
           * 静默早退（实测：菜单点了没反应）。直接走**看得见壳**那台编辑器的插入 API
           * —— 与命令 handler 同一对调用（`insertBlockBefore` / `insertBlockAfter(id, '')`），
           * 不另算一份落点。
           *
           * 谁看得见壳：
           *   · 岛里开的菜单 ⇒ `owner`（装载这份身体的编辑器）；
           *   · 外层开的菜单（投影的宿主块标）⇒ 开菜单的这台自己。
           * `getApp().ed` 在这里不可靠：`blockMenu` 为了光标去 `placeCaret(源)`，
           * 源不在外层时会顺手把活动编辑器切进岛里的标题行（实测）。
           */
          if (appearanceHost && (row.id === 'appearance-insert-above' || row.id === 'appearance-insert-below')) {
            const opener = editor()
            const target = owner ?? (opener.rowOf(appearanceHost) ? opener : getApp().ed)
            if (!target.rowOf(appearanceHost)) return
            if (row.id === 'appearance-insert-above') target.insert.insertBlockBefore(appearanceHost, { reuseBlank: false })
            else target.insert.insertBlockAfter(appearanceHost, '', { reuseBlank: false })
            return
          }
          if (!row.command) return
          const args = (row.args as Record<string, unknown> | undefined) ?? {}
          if (appearanceRoot && row.command === 'core.block/delete') {
            void getRegistry().invoke(row.command, { ...args, blockId: appearanceHost! }, 'menu')
            return
          }
          void getRegistry().invoke(row.command, args, 'menu')
        },
      })
    },
  }
}

/**
 * **给任何一台视图编辑器接上与正文同一套事件**（`viewEvents` 是唯一一份）。
 *
   * 挂载区、查询结果、侧槽窗口都走它——事件表按落点挑几支的接法漏接不报错
   * （右键没菜单、`#` 不弹补全、撞名没提示），所以这里不存在「挑几支」的分支。
   *
   * 宿主面的身体覆写取 `editor.rowBodies`（编辑器实例上的构造选项）：不经各宿主
   * 重写的 `wire` lambda 逐层传参——少写一个可选参就静默丢。
   */
function wireViewEditor(
  editor: BlockEditor,
  change: ViewEvents['change'],
  via: string,
  /** 这个表面是不是「正文」：只有正文与右槽窗口渲染块的行内结果 */
  inlineViewBodies = false,
  /** 编辑岛的装载者（壳在它那台 doc 里）；非岛的表面不传 */
  owner?: BlockEditor,
): void {
  editor.events = viewEvents(() => editor, change, via, inlineViewBodies, owner, editor.rowBodies)
}

  /**
   * **面级身体挂载的出口**：面板/宿主给静态面（卡片读态）养身体用的同一批挂载。
   * 缓存归调用方（一个面一份实例），挂载本身编辑器无关。
   */
  return {
    viewEvents,
    wireViewEditor,
    /** 读态面（卡片）画块下属性行用：与编辑器同一份渲染器/同一份输入 */
    propsLine: propsLineRenderer,
    rowBodyMounts: {
      tagActions: {
        ...tagActions,
        menu: (blockId: string, tagId: string, el: HTMLElement, rect: DOMRect) =>
          getPopovers().handleAtomMenu({ blockId, tagId, to: tagId }, el, rect),
      },
      automationBody: mountAutomationBody,
      defBody: mountDefBody,
      codeLangMenu: codeLangMenuOf,
    },
  }
}
