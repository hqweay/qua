/**
 * **浮层渲染**：触发表（`/` 命令 · `#` 标签 · `@` 页块）＋ 划选气泡 ＋ 菜单入口（palette/menu/slash）。
 * 三个触发字符共用**一个**浮层组件，差别只在「列什么行」；「选中之后做什么」由 `pickRow`
 * 按行的 `pick` 决定——浮层不认识插入语义。
 *
 * 会话状态（`triggerCh`／`stageTag`／`lastQuery`）住本片，经 `triggerState` 读写：
 * 编辑器事件表与「关闭所有浮层」要从外面清它——状态只此一份，不许复制成两份。
 * 森林与 registry 都是**现取**的：换库之后这里必须看到新库；装配顺序晚于本片的也照此办理。
 */
import { canPickAimed } from '../../ui/query/row-pick.ts'
import { MENU_WIDTHS, paletteRows, rowsFromBindings, type PickMods, type Row, type RowPick } from '../../ui/overlay/layers.ts'
import {
  createTriggers,
  memberResultOf,
  type MemberTagRef,
  type SlashAutomationEntry,
  type TriggerDeps,
} from '../../app/retrieval/triggers.ts'
import { resultCountFooter } from '../../app/retrieval/hash-ranking.ts'
import { compactHashRows, hashFooter, type HashFooterMode, type HashKeyLabels } from '../../app/retrieval/compact-rows.ts'
import { createHashLoader, type HashLoader } from '../../app/boot/hash-load.ts'
import type { QueryLoadDeps } from '../../app/boot/query-load.ts'
import { pagePickerRows } from '../../app/retrieval/mention-rows.ts'
import { selectionRefRows } from '../../app/retrieval/selection-ref-rows.ts'
import { keyLabel, resolveBindings, type Binding } from '../../core/infra/bindings.ts'
import { type ActsOn, type MenuRequest, type MenuTarget, type Registry } from '../../core/commands/index.ts'
import { blockLabel, searchPathLabel, primaryAliasOf, type Block, blockMenuCtxOf, findInForest, presentedHeadingLevelAt, inboundRefCount, selectionTargetsOf, todayISO, type ColorAxis, type CtxKeys, type PageMode, type TriggerChar } from '../../core/index.ts'
import { blockStamps } from '../../ui/block-ui/system-section.ts'
import { markCurrentShapeRows, markDocModeRows } from '../retrieval/menu-shape.ts'
import { mergeMenuRows } from '../retrieval/menu-rows.ts'
import { hashTagKeyAction, type HashTagKeyMode } from '../retrieval/tag-keys.ts'
import { projectManualAutomations, type AutomationEntry } from '../../core/automation/projection.ts'
import { Layers } from '../../ui/overlay/layers.ts'
import { PreviewPane, type PreviewPaneDeps } from '../../ui/search/preview-pane.ts'
import { claimHighlightKey } from '../../ui/search/highlight-key.ts'
import { assetMetaOf } from '../../view/asset-views.ts'
import { promptRefName } from './ref-name.ts'
import type { AcceptPick, BlockEditor } from '../../view/editor/editor.ts'
import type { TriggerQuery } from '../../view/editor/editor-events.ts'
import type { Prefs, Workspace } from '../../core/infra/workspace.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import { t } from '../../core/infra/msg.ts'
import { nameTermsMatch } from '../../core/search/pinyin-match.ts'
import { markNameParts } from '../../core/search/query.ts'
import { aiRecipeLabel, allAiRecipes, enabledAiRecipes } from '../../core/ai/recipe.ts'

/** 被否掉的触发出现：Esc／点外关掉浮层后字还留着，判定再认出这一次就不弹 */
type TriggerDismissed = Pick<TriggerQuery, 'blockId' | 'ch' | 'from' | 'instanceOnly'>

/** 划选气泡与触发浮层的「此刻」状态：编辑器事件表（triggerQuery）与 closeLayers 经它读写 */
export interface TriggerState {
  triggerCh: TriggerChar | null
  readonly stageTag: MemberTagRef | null
  /**
   * 「插入时命名」那一步开着：编辑器上报的触发一律忽略。
   * 与 `stageTag` 同一条理由——此刻焦点在浮层，正文不该有输入；不挡的话
   * 第一段的状态机会把刚关掉的候选面又弹回来（盖住命名框）。
   */
  refNameStage: boolean
  lastQuery: string
  /** 上一次 `#` 触发是否为 `##` 成员模式（退格删 `#` 时即使查询词未变也要重刷） */
  lastInstanceOnly: boolean
  /** 最近一次上报的触发（关浮层时要靠它认出「否掉的是哪一次」；词没了 ⇒ null） */
  lastHit: TriggerQuery | null
  /** 被否掉的出现；`null` ＝ 没有有效的否决（词删了／另起了一次触发都会清掉） */
  dismissed: TriggerDismissed | null
}

/**
 * 一次 `#`/`##` 选择的写入落点：正文（当前块）与镜像尾部只差这一格；
 * 行源、快捷键语义、异步补载、总量页脚全部共用。
 */
export interface HashPickLanding {
  /** 落点身份：异步回包与跨块打开时按它判「还是不是这一面」 */
  key: string
  /** 镜像尾部的触发文本与还焦点归它自己；正文没有这一格 */
  mirror?: boolean
  apply: (ch: TriggerChar, pick: AcceptPick) => boolean
  restore?: () => void
  anchor: () => DOMRect | null
}

/** 镜像标题/尾部的 `#`/`##` 触发请求：打开或刷新共享选择器，只换写入落点 */
export interface MirrorTriggerRequest {
  hostId: string
  targetId: string
  ch: '#'
  anchor: DOMRect
  query: string
  instanceOnly: boolean
  /** 镜像尾部可走 `#`/`##`；标题行（别名模式）只走单个 `#`，不弹 `@` */
  surface?: 'tail' | 'title'
  apply: (ch: TriggerChar, pick: AcceptPick) => boolean
  restore: () => void
}

export interface RetrievalDeps {
  ws: Workspace
  kb: MemoryKb
  layers: Layers
  libraryFoldersAbove: (id: string) => readonly Block[]
  uiCtx: () => CtxKeys
  keyHints: () => Map<string, string>
  isMac: () => boolean
  prefs: () => Prefs
  getEd: () => BlockEditor
  wirePreview: PreviewPaneDeps['wire']
  getRegistry: () => Registry
  /** 面板晚于本片装配：最近色记账走闭包 */
  getPanels: () => { recordRecentColor(slot: string): void }
  scheduleDeviceSave: () => void
  /**
   * **右键菜单的行改写**（装配层最后一刀）：把「视图…／视图选项」两行改成级联子层。
   * 行仍由绑定表产出，顺序与分组不动；子层的行/表单由视图菜单那一份现算。
   * 视图菜单晚于本片装配 ⇒ 闭包现取，不在构造期求值。
   */
  decorateBlockMenuRows?: (rows: Row[]) => Row[]
  /** 工作集按需补全依赖（桌面部分装载时传入；Web 单库省略） */
  queryLoad?: QueryLoadDeps
  /** 当前库标识（切库时自动失效游标与在途异步结果） */
  libraryKey?: () => string
  /** 当前编辑器是否处于 IME 组合期（组合期不让异步旧响应覆盖浮层） */
  isComposing?: () => boolean
}

export function setupRetrieval(deps: RetrievalDeps) {
  const { ws, kb, layers, uiCtx, keyHints, isMac, prefs, getEd, getRegistry, getPanels, scheduleDeviceSave } = deps

  /** 右键菜单里启用的 AI 配方（库态）；缺省＝全部内置（core 一份派生，不在此另写名单） */
  const aiMenuRecipes = (): readonly ReturnType<typeof allAiRecipes>[number][] =>
    enabledAiRecipes(prefs().aiRecipes, prefs().aiMenuRecipes)

  /**
   * 投影行的灰态说明拼法（四处消费者共用：面板普通/未固定、右键菜单级联、斜杠行）：
   * 可运行 ⇒ 空串不占提示位；不可运行 ⇒ 说明为什么现在不能跑。
   * 与运行前拦截的 toast 共用同一组文案 id——两个答案迟早会分叉的地方只留一份拼法。
   */
  const blockedHint = (e: AutomationEntry): string =>
    e.reason ? t(`ui.automation.blocked.${e.reason}`, { name: e.title }) : ''

  /**
   * **自动化的面板投影**（派生的动态命令，不是第二张命令表）：
   * 目标＝此刻聚焦的那一块；不适用灰掉并说明——发现性靠它，不是靠隐藏。
   * 灰行的 hint 与运行前拦截的 toast 共用同一组文案 id（两个答案不许分叉）。
   */
  const automationPaletteRows = (): Row[] => {
    const ed = getEd()
    const targetId = ed.sel?.aBlock ?? ed.caretBlock() ?? undefined
    // 多选面：选中的根块作为显式目标集（已去重父子），不与单目标混用
    const grouped = selectionTargetsOf(ed.bsel, '')
    const targetIds = grouped && grouped.ids.length > 1 ? grouped.ids : undefined
    const entries = projectManualAutomations(kb, targetId, targetIds, ed.sel?.aBlock, todayISO())
    const runArgs = (e: AutomationEntry): Record<string, unknown> =>
      targetIds
        ? { automationId: e.automationId, targetIds }
        : { automationId: e.automationId, ...(targetId !== undefined ? { blockId: targetId } : {}) }
    const runCmd = targetIds ? 'core.automation/run-targets' : 'core.automation/run'
    const group = `palette/${t('menu.cat.automation')}`
    const pins = prefs().palettePins
    const byId = new Map(entries.map((e) => [e.automationId, e]))
    const pinned = pins.map((id) => byId.get(id)).filter((e): e is AutomationEntry => e !== undefined)
    // 空 pins ＝ 未整理：全部平铺（兼容旧库/新用户）。一旦有固定，主列表只留固定项。
    const curated = pinned.length > 0
    const shown = curated ? pinned : entries
    const rows: Row[] = shown.map((e, i) => ({
      id: e.id,
      label: e.title,
      // 灰行的 hint 说的是「为什么现在不能跑」；可运行的行不占提示位
      hint: blockedHint(e),
      icon: e.icon,
      order: curated ? i : undefined,
      group,
      command: runCmd,
      args: runArgs(e),
      disabled: !e.runnable,
    }))
    if (curated) {
      const unpinned = entries.filter((e) => !pins.includes(e.automationId))
      // 未固定的动作不在浏览列表里铺，但按名字搜时仍要出现——完整索引靠搜索兜底
      for (const [i, e] of unpinned.entries()) {
        rows.push({
          id: e.id,
          label: e.title,
          hint: blockedHint(e),
          icon: e.icon,
          group,
          order: 500 + i,
          searchOnly: true,
          command: runCmd,
          args: runArgs(e),
          disabled: !e.runnable,
        })
      }
      if (unpinned.length > 0) {
        rows.push({
          id: 'automation/more',
          label: t('ui.automation.more'),
          hint: targetId === undefined && targetIds === undefined ? t('ui.automation.blocked.noTarget') : t('ui.automation.moreHint'),
          icon: 'lucide:chevron-right',
          group,
          order: 999,
          command: 'core.automation/menu',
          args: targetId !== undefined ? { blockId: targetId } : {},
          disabled: targetId === undefined && targetIds === undefined,
        })
      }
    }
    return rows
  }

  /**
   * **块菜单「我的自动化…」**（命令 `core.automation/menu`）：对给定块列出手动自动化。
   *
   * 可运行的行走 `core.automation/run`；停用/条件不满足/没步骤/坏定义**不是死行**——
   * 行走 `core.block/focus-block` 打开定义去修（同一份投影，只是状态不同）。
   * 事件-only 不在投影里（没有手动触发＝不是手动动作）。
   */
  /**
   * 这一块（或这一组选中的块）能跑哪些手动自动化 —— **菜单行的数据，不是动作**。
   *
   * 同一份行既做「我的自动化…」的级联子菜单（Hover 即开，与复制/位置那些静态前缀
   * 一条路），也做命令面板与键位入口打开的独立浮层：**两处列同一批动作，就不该有
   * 两份构造**。差别只在「谁当容器」，行本身与选中后跑哪条命令完全一致。
   */
  const automationRows = (blockId: string | undefined): Row[] => {
    const editor = getEd()
    const grouped = selectionTargetsOf(editor.bsel, blockId ?? '')
    const targetIds = grouped && grouped.ids.length > 1 ? grouped.ids : undefined
    const entries = projectManualAutomations(kb, blockId, targetIds, editor.sel?.aBlock, todayISO())
    const rows: Row[] = entries.map((e) => ({
      id: `automation/${e.automationId}`,
      label: e.title,
      icon: e.icon,
      hint: blockedHint(e),
      ...(e.runnable
        ? targetIds
          ? { command: 'core.automation/run-targets', args: { automationId: e.automationId, targetIds } }
          : { command: 'core.automation/run', args: { automationId: e.automationId, ...(blockId !== undefined ? { blockId } : {}) } }
        : { command: 'core.block/focus-block', args: { blockId: e.automationId } }),
    }))
    rows.push({
      id: 'automation/new',
      label: t('cmd.automation.create'),
      icon: 'lucide:plus',
      ...(entries.length === 0 ? { hint: t('ui.automation.menuEmptyHint') } : {}),
      command: 'core.automation/create',
    })
    return rows
  }

  /**
 * **斜杠菜单的显式自动化行**：只有用户在自动化身体上亲手加入（库态 `slashPins`）
 * 的手动自动化才出现——没加入的一条不列（不学面板「空名单列全部」：斜杠是打字路径，
 * 全量铺开等于把库里的规则名全倒进正文输入流）。可运行性与面板/右键菜单共用
 * `projectManualAutomations` 一份投影：不可运行的保留灰态行并说明原因，
 * 名单里有的规则停用后不该无声消失（与面板同一条发现性口径）。
 * 查询按规则名子串滤（空查询列全部已加入项）；目标＝正在打字的块，选中后由
 * `core.automation/run` 的 handler 按当前块/块选区解析，不在这里预先算。
 */
const slashAutomationEntries = (query: string): SlashAutomationEntry[] => {
  const pins = prefs().slashPins
  if (pins.length === 0) return []
  const editor = getEd()
  // 斜杠必然在正文焦点里：目标就是光标块（回退到选区锚点那档在斜杠路径恒假，不留）
  const caretBlockId = editor.caretBlock() ?? undefined
  const grouped = selectionTargetsOf(editor.bsel, caretBlockId ?? '')
  const targetIds = grouped && grouped.ids.length > 1 ? grouped.ids : undefined
  const q = query.trim().toLowerCase()
  return projectManualAutomations(kb, caretBlockId, targetIds, caretBlockId, todayISO())
    .filter((e) => pins.includes(e.automationId))
    .filter((e) => q === '' || nameTermsMatch(e.title, query))
    .map((e) => ({
      automationId: e.automationId,
      label: e.title,
      icon: e.icon,
      hint: blockedHint(e),
      disabled: !e.runnable,
    }))
}

const openAutomationMenu = (blockId: string): void => {
    if (blockId === '' || !kb.get(blockId)) return
    layers.openMenu({
      rows: automationRows(blockId),
      anchor: () => (getEd().blockEl(blockId)?.getBoundingClientRect() ?? null),
      title: t('menu.cat.automation'),
      width: MENU_WIDTHS.standard,
      searchable: false,
      focusSearch: false,
      onPick: (row) => {
        if (!row.command) return
        void getRegistry().invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'menu')
      },
    })
  }

  // 会话状态（唯一持有者；外面经 triggerState 读写，不许复制成两份）
  let triggerCh: TriggerChar | null = null
  let stageTag: MemberTagRef | null = null
  let refNameStage = false
  let lastQuery = ''
  let lastInstanceOnly = false
  let lastHit: TriggerQuery | null = null
  let dismissed: TriggerDismissed | null = null
  /** 异步补全请求代次：换词、换模式、关浮层、选中、切库都会递增，旧响应一律丢弃 */
  let asyncSeq = 0
  let memberQuery = ''
  /** 正文 `#` 触发/镜像尾部 `#` 共用的落点（只换写入落点，其余一份） */
  const editorLanding: HashPickLanding = {
    key: 'editor',
    apply: (ch, pick) => getEd().triggers.acceptTrigger({ ch, pick }),
    anchor: () => getEd().caretRect(),
  }
  let activeLanding: HashPickLanding = editorLanding
  let activeInstanceOnly = false
  const hashLoader: HashLoader | null = deps.queryLoad
    ? createHashLoader(deps.queryLoad, { libraryKey: deps.libraryKey })
    : null
  const isPartialWorkset = (): boolean =>
    Boolean(deps.queryLoad?.client && deps.queryLoad.workset && deps.queryLoad.store.partial)

  // 只为最终显示的候选沿索引取路径；新建／命令行没有来源，不画第二行。
  function triggerRows(ch: TriggerChar, raw: Row[]): Row[] {
    if (ch === '/') return raw
    const rows = ch === '#' ? compactHashRows(raw) : raw
    const label = (b: Block) => searchPathLabel(b, (id) => kb.get(id)).replace(/\s+/g, ' ').trim()
    return rows.map((row) => {
      const pick = row.pick
      if (!pick || !('id' in pick)) return row
      const path = kb.pathOf(pick.id)
      const root = path[0]
      if (!root) return row
      // 实例的名称可能直接来自含引用的正文；仅标真正存在的引用原子，不改写落笔值或普通名字。
      const target = path.at(-1)!
      const canonical = ch === '#' ? blockLabel(target, (id) => kb.get(id)) : ''
      const marked = ch === '#' ? searchPathLabel(target, (id) => kb.get(id)) : ''
      const markedLabel = marked === canonical ? row.label
        : row.label === canonical ? marked : row.label === `#${canonical}` ? `#${marked}` : row.label
      const query = stageTag ? memberQuery : lastQuery
      const display = markedLabel === row.label ? row : {
        ...row, parts: row.parts?.length ? markNameParts(markedLabel, query) : [{ text: markedLabel }],
      }
      const ancestors = [...deps.libraryFoldersAbove(root.id), ...path.slice(0, -1)]
      const sourcePath = ancestors.length
        ? ancestors.map(label).join(' / ')
        : primaryAliasOf(path.at(-1)).split('/').slice(0, -1).filter(Boolean).join(' / ')
      return sourcePath ? { ...display, sourcePath } : display
    })
  }

  /** 复用全局搜索预览；不创建另一套编辑管线，也不给预览写入权。 */
  function pickerPreview(host: HTMLElement, term: () => string) {
    const owner = getEd()
    let id = ''
    let paintedId: string | null = null
    let paintedTerm = ''
    let frame = 0
    const pane = new PreviewPane(host, {
      kb, store: owner.store,
      write: () => { throw new Error('Read-only retrieval preview') },
      wire: deps.wirePreview,
      targetId: () => id,
      onDrop: () => { id = '' }, onEdit: () => {}, onFocus: () => {}, onDispose: () => {},
      returnFocus: () => owner.focusSelf({ preventScroll: true }),
      noteOf: () => undefined,
      readOnly: true, highlightKey: claimHighlightKey('retrieval-match'),
    })
    host.appendChild(pane.root)
    pane.root.addEventListener('mousedown', (e) => e.preventDefault())
    pane.mount()
    return {
      update(row: Row | undefined, visible: boolean) {
        id = visible && row?.pick && 'id' in row.pick ? row.pick.id : ''
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          const query = term()
          if (id === paintedId && query === paintedTerm) return
          paintedId = id
          paintedTerm = query
          pane.sync(query)
          for (const child of pane.root.children) if (child instanceof HTMLElement) child.inert = true
        })
      },
      dispose() { cancelAnimationFrame(frame); pane.dispose() },
    }
  }

  function matchedTagIdsFromRows(rows: readonly Row[]): string[] {
    const out: string[] = []
    for (const r of rows) {
      if (r.pick?.kind === 'tag' && r.group === 'retrieval/2-tag') out.push(r.pick.id)
    }
    return out
  }

  function scheduleHashLoad(query: string, instanceOnly: boolean, initialRows: readonly Row[], landing: HashPickLanding): void {
    if (!hashLoader || !isPartialWorkset()) return
    if (!instanceOnly && query.trim() === '') return
    const token = ++asyncSeq
    const gen = layers.generation()
    const lib = deps.libraryKey?.() ?? ''
    const isCurrent = (): boolean =>
      token === asyncSeq &&
      layers.open &&
      layers.generation() === gen &&
      activeLanding.key === landing.key &&
      triggerCh === '#' &&
      !stageTag &&
      !refNameStage &&
      lastQuery === query &&
      lastInstanceOnly === instanceOnly &&
      (deps.libraryKey?.() ?? '') === lib &&
      !(deps.isComposing?.() ?? false)
    const trigger = triggers.get('#')
    if (!trigger?.result) return
    const apply = (complete: boolean): void => {
      if (!isCurrent()) return
      const next = trigger.result!(query, { instanceOnly, complete })
      layers.setRowsPreservingActive(triggerRows('#', next.rows))
      layers.setFooter(hashFooterOf(next, instanceOnly ? 'instance' : 'tag'))
    }
    void hashLoader.ensureHash({
      query,
      instanceOnly,
      matchedTagIds: matchedTagIdsFromRows(initialRows),
      isCurrent,
      onProgress: (p) => apply(p.complete),
    })
  }

  /**
   * **否决此刻的触发出现**：Esc／点外关掉浮层时字还留着（Esc 的口径——那段字
   * 就是纯文本），继续打字不该把浮层弹回来。判定是纯文本的，它认不出「已被否掉」，
   * 所以这里记下「哪一块的哪个偏移上那次触发被否了」；词没了（删了／被选中替换）
   * 自然失效，不专门清。
   */
  function dismissCurrent(): void {
    if (!lastHit) return
    const { blockId, ch, from, instanceOnly } = lastHit
    dismissed = { blockId, ch, from, ...(instanceOnly ? { instanceOnly: true } : {}) }
  }
/* ------------------------------------------------------------ 浮层渲染 */

/**
 * **触发表**：`/` 命令源 · `#` 标签源 · `@` 页块源。
 *
 * 三个触发字符共用**一个**浮层组件（`layers.openMenu`），差别只在「列什么行」；
 * 「选中之后做什么」由下面 `pickRow` 按行的 `pick` 决定——浮层不认识插入语义。
 *
 * ⚠️ 森林是**现取**的（`() => ws.blocks`）：换库之后这里必须看到新库。
 * ⚠️ `#` 行画三枚键位徽标（`↵`／`⌥↵`／`⇧↵`）：所有行默认
 *    `↵` 块标签、`⌥↵` 行内标签（见 `pickRow`）。
 */
const triggerDeps: TriggerDeps = {
  forest: () => ws.blocks,
  ctx: uiCtx,
  keyHints,
  shortcutHint: `↵ ${isMac() ? '⌥↵' : 'Alt+↵'} ${isMac() ? '⇧↵' : 'Shift+↵'}`,
  // `@` 新建页行的第二落点徽标：⌥↵ 建普通块（与划选转引用同键同义）
  newPageAltHint: t('ui.retrieval.newPageAlt', { key: isMac() ? '⌥↵' : 'Alt+↵' }),
  // `@` 候选排除「正在打字的这一块」：它自己的正文含着查询词，点它＝引用自己
  selfBlockId: () => getEd().caretBlock() ?? getEd().sel?.aBlock ?? null,
  // 块行的反链数：主编辑器的 store 即共享关系索引，查表 O(这一块的边数)
  refCount: (id) => inboundRefCount(getEd().store.index, id),
  // `@` 候选的「最近选中」排序信号（设备态选择历史；不是最近修改）
  recentIds: () => prefs().recentMentions ?? [],
  // 斜杠尾部的显式自动化行（名单与投影现算：换库/增删规则后这里必须看到新库）
  slashAutomations: (q) => slashAutomationEntries(q),
  // 待办快捷键：默认库的切换待办自动化绑在 mod+enter；键帽走同一份键位字形
  todoKeyHint: keyLabel('mod+enter', isMac()),
  // 首屏「完整菜单（旧版）」入口：原地换成全量旧列表
  slashFull: showSlashFull,
}

const triggers = createTriggers(triggerDeps)

const hashKeys = (): HashKeyLabels => {
  const mac = isMac()
  return {
    enter: mac ? '↵' : 'Enter',
    alt: mac ? '⌥↵' : 'Alt+↵',
    shift: mac ? '⇧↵' : 'Shift+↵',
  }
}
const hashFooterOf = (stats: Parameters<typeof resultCountFooter>[0], mode: HashFooterMode): string =>
  hashFooter(resultCountFooter(stats), mode, hashKeys())

/**
 * 划选气泡：**选区存在就在它上方浮一排格式按钮，选区塌了就消失**。
 *
 * 这是「顶部工具栏」的替代品（2026-10-19）。为什么改成这样：
 *   · 中性现代的口径是 chrome 极弱 —— 一排常驻按钮是**最重**的 chrome；
 *   · 加粗/高亮这类命令**只对选区有意义**（光标态按下去没有任何效果），
 *     常驻等于长期摆着几个点不动的按钮；把「有没有选区」做成**唯一开关**，
 *     可用性靠 `when` 表达（「这次怎么显示」归查询或绑定，不是给块加字段）。
 *
 * ⚠️ 气泡**不进 `layers.open`**（那是菜单/命令面板的模态状态）：它在的时候用户还能打字，
 *    Esc 也不该关它 —— 关它的唯一条件是「选区没了」。
 */
/**
 * 「关联到…」搜索窗开着的时候，划选气泡要**挂起**。
 *
 * 为什么必须显式挂起：气泡的层级 `--ui-z-selbar` 比菜单的 `--ui-z-menu` 高，而它唯一的关闭条件是
 * 「选区没了」——浮层抢焦点并不必然清掉模型选区，于是气泡会盖在搜索结果上面。
 * 这里是「选区存在期间常驻」那条纪律的**唯一例外**：用户此刻在与同一个选区做决定。
 */
let selectionRefPickerOpen = false

/**
 * 划选气泡当前展开的颜色值轴。
 *
 * 为什么由装配层持有：`core.anno/pick-*` 是命令，命令只说「要选值了」，
 * 浮层与它的展开态归装配层（`showRefPicker` 同一条分工）；气泡每次刷新都重建 DOM，
 * 把状态塞进 DOM 会随重建丢掉。选区一塌就在这里清掉，不另设超时或关闭按钮。
 */
let selColorAxis: ColorAxis | null = null
/** 当前气泡锚定的编辑器；焦点/选区转到别处时据此只收自己的气泡 */
let selBarEditor: BlockEditor | null = null

/** 选区已不属于编辑上下文（或选区塌了）：撤气泡与展开态，不动模型选区 */
function dismissSelectionBar(): void {
  selBarEditor = null
  layers.closeSelectionBar('editor')
  selColorAxis = null
}

/** 同一轴再点一次＝收起；不写库、不进撤销 */
function toggleColorAxis(axis: ColorAxis): void {
  selColorAxis = selColorAxis === axis ? null : axis
  refreshSelectionBar()
}

function refreshSelectionBar(): void {
  if (selectionRefPickerOpen) {
    dismissSelectionBar()
    return
  }
  /**
   * ⚠️ **先量选区、再算上下文**：`uiCtx()` 是整条 when 键空间（含整库展平、格式
   * 与块数），而选区塌了／没有矩形时气泡根本不会开。把它放在 `uiCtx()` 前面，
   * 光标每动一次（每一次按键都会发 selectionchange）就不必付那份代价。
   */
  const rect = getEd().selectionRect()
  // 气泡开着时不要被「菜单打开」这类状态误关：选区还在就该在
  if (!rect) {
    dismissSelectionBar()
    return
  }
  const ctx = uiCtx()
  const rows = rowsFromBindings(resolveBindings('selection', ctx), keyHints())
  if (rows.length === 0) {
    dismissSelectionBar()
    return
  }
  const barEditor = getEd()
  selBarEditor = barEditor
  layers.openSelectionBar('editor', {
    rows,
    anchor: () => barEditor.selectionBarRect(),
    activeMarks: new Set(barEditor.marksAtSel()),
    expandedAxis: selColorAxis,
    recentColors: prefs().recentColors,
    onPick: (row) => {
      if (row.command) getRegistry().invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'selection', ctx)
      // 色盘的两条通道：`-live`（拖动实时上色）只发命令——收轴或重建气泡都会销毁那枚
      // input，面板后面的 input/change 就全落空；`-custom`（面板关掉）只记账最近色，
      // 格式命令在 input 里已经实时发过，这里重画一次把按压态与最近段跟上
      if (row.id.endsWith('-live')) return
      if (row.id.endsWith('-custom')) {
        const slot = (row.args as { slot?: unknown } | undefined)?.slot
        if (typeof slot === 'string') getPanels().recordRecentColor(slot)
        refreshSelectionBar()
        return
      }
      // 值用完即收：色点和入口都走同一条 onPick，只有真正选了值才收二级
      if (row.command === 'core.anno/set-ink' || row.command === 'core.anno/set-bg') selColorAxis = null
      // 命令改了格式 ⇒ 气泡的**按压态**要跟着变（高亮那颗该亮起来）。
      // 不重刷的话，点完加粗按钮看不出"已经加粗了"。
      refreshSelectionBar()
    },
  })
}

/**
 * **「关联到…」**：划选气泡一键按钮旁边的逃逸口。
 *
 * 一键直达是高频路径（同名地址／没有就建页，零决策），只有「想关联别的页或块」
 * 才展开这里。首项预选、↵ 即完成，且首项恒等价于那颗一键按钮 ⇒ 逃逸口不额外
 * 收一次决策的税。查询词预填选中的字且全选，直接打字就是改写。
 *
 * ⚠️ 冻结的是**模型选区**（`ed.sel`），不是 DOM Range：浮层要抢焦点让用户打字，
 *    原生 Range 会塌；模型选区不会，命令写入也只认它。取消时用 `setSel` 整段还回去。
 * ⚠️ 搜索过程零写入：行源只读，所有落库发生在 `onPick` 那一笔命令事务里。
 */
function showSelectionRefPicker(): void {
  const spot = getEd().selectionSpot()
  if (!spot) return
  // getter 跨调用不保窄化：先取一份再展开（模型选区，不是 DOM Range）
  const curSel = getEd().sel
  const frozenSel = curSel ? { ...curSel } : null
  const anchor = getEd().selectionRect()
  const rows = selectionRefRows({ kb, selfId: spot.blockId })
  /** `closeMenu` 在 `onPick` 之前回调 `onClose`；下一帧靠它区分「取消」与「已选」 */
  let picked = false
  selectionRefPickerOpen = true
  dismissSelectionBar()
  layers.openMenu({
    rows: rows(spot.text),
    anchor,
    title: t('ui.selRef.title'),
    width: 480,
    searchable: true,
    focusSearch: true,
    initialQuery: spot.text,
    placeholder: t('ui.selRef.placeholder'),
    emptyText: t('ui.selRef.empty'),
    onQuery: (q) => layers.setRows(rows(q)),
    onPick: (row, mods) => {
      const pick = row.pick
      if (!pick) return
      picked = true
      const args: Record<string, unknown> = {}
      if (pick.kind === 'newPage') {
        // ↵ 不带 create ⇒ 与一键默认同义；⌥↵ 强制建普通块
        if (mods.altKey) args.create = 'block'
      } else if (pick.kind === 'block' || pick.kind === 'page' || pick.kind === 'tag') {
        args.to = pick.id
      } else return
      getRegistry().invoke('core.editor/selection-to-ref', args, 'selection', uiCtx())
    },
    onClose: () => {
      selectionRefPickerOpen = false
      /** 同步还模型选区：`closeMenu` 先回调这里、再调 `onPick`，命令紧接着要读它 */
      if (frozenSel) getEd().setSel(frozenSel)
      refreshSelectionBar()
      /**
       * 取消（Esc／点外）还要把整段选区**投影回 DOM**：焦点归还触发的那一轮
       * `selectionchange` 会把浏览器原生 Range 折叠，而气泡靠 `selectionRect()`
       * 定位 —— 只还模型选区的话用户看到的是「Esc 之后选区没了」。等这一轮
       * 抖动过去再投一次；选中路径上 `picked` 已置真，别去动刚落好的光标。
       */
      requestAnimationFrame(() => {
        if (picked) return
        if (frozenSel) getEd().setSel(frozenSel)
        refreshSelectionBar()
      })
    },
  })
}

/**
 * 斜杠菜单当前是不是「完整菜单（旧版）」口径（设计稿 03）：首屏默认常用六项，
 * 点底部入口/按旧习惯继续打字时切到全量或全量过滤。关菜单复位。
 */
let slashFull = false

function slashFooter(full: boolean): string {
  return t(full ? 'ui.slash.fullFooter' : 'ui.slash.footer')
}

/**
 * 首屏「完整菜单（旧版，命令全保留）」：原地把同一张菜单换成全量旧列表（不清输入、不重开）。
 * 从触发源现取全量行，旧命令一条不少。
 */
function showSlashFull(): void {
  const trigger = triggers.get('/')
  if (!trigger || !layers.open) return
  slashFull = true
  layers.setTitle(t('menu.title.slash'))
  layers.setRows(trigger.source('', { full: true }), undefined, true)
  layers.setFooter(slashFooter(true))
}

/**
 * **打开检索浮层**（三个触发字符共用这一个入口）。
 *
 * 行为与原来的斜杠菜单同形：不抢焦点（`focusSearch:false`）、`searchable:false`
 * ——打字继续进 `.tx`，`triggerQuery` 每次上报就来 `setRows`。
 */
function openTrigger(
  ch: TriggerChar,
  query: string,
  anchor: DOMRect | (() => DOMRect | null) | null,
  title?: string,
  instanceOnly = false,
  landing: HashPickLanding = editorLanding,
): void {
  const trigger = triggers.get(ch)
  if (!trigger) return
  asyncSeq += 1
  triggerCh = ch
  if (ch === '/') slashFull = false
  lastQuery = query
  lastInstanceOnly = instanceOnly
  activeInstanceOnly = ch === '#' && instanceOnly
  activeLanding = landing
  const needAsync = ch === '#' && isPartialWorkset() && (instanceOnly || query.trim() !== '')
  const initialComplete = !needAsync
  const res = trigger.result ? trigger.result(query, { instanceOnly, complete: initialComplete }) : undefined
  const rawRows = res
    ? res.rows
    : trigger.source(query, ch === '/' ? { full: slashFull } : undefined)
  const rows = triggerRows(ch, rawRows)
  const resolvedTitle =
    title ?? (ch === '#' && instanceOnly ? t('ui.retrieval.instanceTitle') : trigger.title)
  const emptyText =
    ch === '#' && instanceOnly ? t('ui.retrieval.instanceEmpty') : trigger.emptyText
  const footer =
    ch === '@'
      ? t('ui.refPicker.shiftHint', { key: isMac() ? '⇧↵' : 'Shift+↵' })
      : ch === '#'
        ? hashFooterOf(res, instanceOnly ? 'instance' : 'tag')
        : ch === '/'
          ? slashFooter(slashFull)
          : resultCountFooter(res)
  layers.openMenu({
    rows,
    anchor,
    title: resolvedTitle,
    width: MENU_WIDTHS.standard,
    searchable: false,
    focusSearch: false,
    emptyText,
    footer,
    ...(ch === '#' ? { layout: 'compact' as const } : {}),
    ...(ch === '/' ? {} : { retrievalPreview: (host: HTMLElement) => pickerPreview(host, () => lastQuery) }),
    // ⚠️ `ch` 走闭包而不是读全局：`closeMenu` 会在 `onPick` 之前回调 `onClose` 把状态清掉，
    //    读全局就会读到「已经没开着了」，于是这次选中什么都不做（真实踩过）。
    onPick: (row, mods) =>
      pickRow(ch, row, mods, { instanceOnly: ch === '#' && activeInstanceOnly }, landing),
    onClose: () => {
      // Esc／点外关掉而字还留着 ⇒ 否决这次出现：继续打字不复活（Esc 的口径）。
      // 选中一行的路径也会先走这里，但 pickRow 当场清掉否决——抹词之后留否决
      // 会误伤「在同一位置重新敲触发字符」；别靠「下一发上报是 null」来失效它，
      // 下一次输入往往直接就是新命中，中间没有 null 上报。
      asyncSeq += 1
      if (!landing.mirror) dismissCurrent()
      triggerCh = null
      slashFull = false
      lastInstanceOnly = false
      if (activeLanding.key === landing.key) activeLanding = editorLanding
      landing.restore?.()
    },
  })
  if (needAsync) scheduleHashLoad(query, instanceOnly, rawRows, landing)
}

/** 浮层已开且同字符更新查询／模式（`#` ↔ `##`） */
function refreshTrigger(
  ch: TriggerChar,
  query: string,
  instanceOnly = false,
  landing: HashPickLanding = editorLanding,
): void {
  const trigger = triggers.get(ch)
  if (!trigger || !layers.open) return
  asyncSeq += 1
  lastQuery = query
  lastInstanceOnly = instanceOnly
  activeInstanceOnly = ch === '#' && instanceOnly
  activeLanding = landing
  const needAsync = ch === '#' && isPartialWorkset() && (instanceOnly || query.trim() !== '')
  const res = trigger.result ? trigger.result(query, { instanceOnly, complete: !needAsync }) : undefined
  const rawRows = res
    ? res.rows
    : trigger.source(query, ch === '/' ? { full: slashFull } : undefined)
  const rows = triggerRows(ch, rawRows)
  layers.setRows(rows)
  if (ch === '#') {
    layers.setTitle(instanceOnly ? t('ui.retrieval.instanceTitle') : trigger.title)
    layers.setEmptyText(instanceOnly ? t('ui.retrieval.instanceEmpty') : trigger.emptyText)
    layers.setFooter(hashFooterOf(res, instanceOnly ? 'instance' : 'tag'))
    if (needAsync) scheduleHashLoad(query, instanceOnly, rawRows, landing)
  }
}

/** 镜像标题/尾部的打开或刷新入口：与正文共用上面同一份触发会话与选择器 */
function openMirrorTrigger(req: MirrorTriggerRequest): void {
  const ch = req.ch
  const instanceOnly = req.instanceOnly
  const landing: HashPickLanding = {
    key: `mirror:${req.surface ?? 'tail'}:${req.hostId}:${req.targetId}:${ch}`,
    mirror: true,
    apply: (pickCh, pick) => req.apply(pickCh, pick),
    restore: req.restore,
    anchor: () => req.anchor,
  }
  if (
    layers.open &&
    activeLanding.key === landing.key &&
    triggerCh === ch &&
    !stageTag &&
    !refNameStage
  ) {
    if (req.query !== lastQuery || instanceOnly !== lastInstanceOnly) {
      refreshTrigger(ch, req.query, instanceOnly, landing)
    } else {
      activeLanding = landing
      activeInstanceOnly = instanceOnly
    }
    return
  }
  if (layers.open) layers.closeMenu()
  openTrigger(ch, req.query, req.anchor, undefined, instanceOnly, landing)
}

function closeMirrorTrigger(): void {
  if (layers.open && activeLanding.mirror) layers.closeMenu()
}

/**
 * **`#` 的第二段：成员搜索**（⇧↵ 选中一个标签后进入）。
 *
 * 与第一段（`openTrigger`）的分工：第一段的查询词是**块内文本**（打字继续进 `.tx`），
 * 第二段的查询词住**浮层自己的输入框**（`focusSearch`＋`onQuery`）——`#` 触发词不能含空格，
 * 「标签名 ＋ 成员搜索」没法共用同一段正文；也不该共用：第二段是**浮层的状态**，
 * 关掉就回到打字（块内 `#玩具` 原样保留，触发判据还活着，继续打字自动重开第一段）。
 *
 * 落点仍走 `pickRow` ⇒ `acceptTrigger` 同一笔事务：抹掉 `#玩具`、（需要时）建记录、插露面。
 */
function openMemberStage(tag: MemberTagRef, landing: HashPickLanding = editorLanding): void {
  asyncSeq += 1
  stageTag = tag
  triggerCh = null
  memberQuery = ''
  activeLanding = landing
  const needAsync = Boolean(hashLoader && isPartialWorkset() && tag.tagId)
  const initial = memberResultOf(tag, '', triggerDeps, { complete: !needAsync })
  layers.openMenu({
    rows: triggerRows('#', initial.rows),
    anchor: landing.anchor() ?? getEd().caretRect(),
    title: t('ui.retrieval.memberTitle', { name: tag.name }),
    width: MENU_WIDTHS.standard,
    searchable: true,
    focusSearch: true,
    emptyText: t('ui.retrieval.memberEmpty'),
    footer: hashFooterOf(initial, 'instance'),
    layout: 'compact',
    retrievalPreview: (host) => pickerPreview(host, () => memberQuery),
    onPick: (row, mods) => {
      asyncSeq += 1
      stageTag = null
      pickRow('#', row, mods, { member: true }, landing)
    },
    onQuery: (q) => {
      memberQuery = q
      const next = memberResultOf(tag, q, triggerDeps, { complete: !needAsync })
      layers.setRows(triggerRows('#', next.rows))
      layers.setFooter(hashFooterOf(next, 'instance'))
      if (needAsync && tag.tagId) scheduleMemberLoad(tag, q, landing)
    },
    onClose: () => {
      // 第二段 Esc 时第一段那串 `#名` 还在正文里：同样否决，回到正文继续打字不复活
      asyncSeq += 1
      if (!landing.mirror) dismissCurrent()
      stageTag = null
      if (activeLanding.key === landing.key) activeLanding = editorLanding
      landing.restore?.()
    },
  })
  if (needAsync && tag.tagId) scheduleMemberLoad(tag, '', landing)
}

function scheduleMemberLoad(tag: MemberTagRef, query: string, landing: HashPickLanding = editorLanding): void {
  if (!hashLoader || !isPartialWorkset() || !tag.tagId) return
  const token = ++asyncSeq
  const gen = layers.generation()
  const lib = deps.libraryKey?.() ?? ''
  const tagId = tag.tagId
  const isCurrent = (): boolean =>
    token === asyncSeq &&
    layers.open &&
    layers.generation() === gen &&
    activeLanding.key === landing.key &&
    stageTag?.tagId === tagId &&
    memberQuery === query &&
    (deps.libraryKey?.() ?? '') === lib &&
    !(deps.isComposing?.() ?? false)
  void hashLoader.ensureMembers({
    tagId,
    isCurrent,
    onProgress: (p) => {
      if (!isCurrent()) return
      const next = memberResultOf(tag, query, triggerDeps, { complete: p.complete })
      layers.setRowsPreservingActive(triggerRows('#', next.rows))
      layers.setFooter(hashFooterOf(next, 'instance'))
    },
  })
}

/** `@` 里能「插入并命名」的行：页、标签与块（新建页/新建标签各自身份另有落点） */
type NamedRefPick = Extract<RowPick, { kind: 'page' } | { kind: 'block' } | { kind: 'tag' }>

/**
 * **`@` 选中页/块且按了 ⇧↵：插入前问这一处显示什么**（`ref-name.ts` 的那个面）。
 *
 * 名字与插入是**同一笔事务**（`acceptTrigger` 带 `anchor`，与别名点名同一条路）：
 * 不经过「先插再改」，撤销一次就回到插入前。
 * 预填＝普通插入会显示的名字；原样提交／留空 ⇒ 不写 anchor（继续跟随目标改名）。
 * Esc／点外 ⇒ 取消这次插入（`@词` 原样留在正文里，与第一段 Esc 同一口径）。
 */
function openRefNameStage(ch: TriggerChar, pick: NamedRefPick): void {
  const currentAnchor = pick.kind === 'page' || pick.kind === 'tag' ? pick.anchor : undefined
  refNameStage = true
  triggerCh = null
  promptRefName(layers, {
    base: currentAnchor ?? pick.name,
    currentAnchor,
    anchor: getEd().caretRect(),
    onAdopt: (anchor) => {
      refNameStage = false
      getEd().triggers.acceptTrigger({
        ch,
        pick: { kind: 'ref', to: pick.id, label: pick.name, ...(anchor === '' ? {} : { anchor }) },
      })
    },
    onCancel: () => {
      refNameStage = false
      dismissCurrent()
    },
  })
}

/**
 * **页候选浮层**（「新建页」这个键打开的那一面）：输入即找页，`↵` 落第一行。
 *
 * 与 `@` 共用同一份行投影（`pagePickerRows`）与同一颗输入外观，差别只在**没有插入点**：
 * 选中一页＝打开它，选中「新建页面」＝建它并打开——都不往任何块里写引用。
 *
 * 名字先于页：取消（Esc／点外）一个字节都不写，所以「新建页」不再先造一个未命名页、
 * 再靠改名把它变成想要的页。建页与 `@` 是同一个构造（`core.page/create`）。
 */
function openPagePicker(initialMode?: PageMode): void {
  // 与 `showMenu` 同一条：被别的面取代时 `openMenu` 不回调 `onClose`，状态得在这里清
  triggerCh = null
  /**
   * 新建页的两种模式：浮层里一行两态，**不是两个命令**。
   * 默认＝本库上次用的模式（库态偏好）；首次＝大纲。选中的模式随建页那次一起记住。
   */
  let mode: PageMode = initialMode ?? prefs().pageMode ?? 'outline'
  let query = ''
  const modeRow = (): Row => ({
    id: 'page-picker/mode',
    label: t('ui.page.modeRow', { mode: t(mode === 'document' ? 'ui.doc.modeDocument' : 'ui.doc.modeOutline') }),
    hint: t('ui.page.modeHint'),
    icon: mode === 'document' ? 'lucide:file-text' : 'lucide:list',
    keepOpen: true,
    onActivate: () => {
      mode = mode === 'document' ? 'outline' : 'document'
      layers.setRows(buildRows(query))
    },
  })
  const buildRows = (q: string): Row[] => [modeRow(), ...pagePickerRows(q, triggerDeps)]
  layers.openMenu({
    rows: buildRows(''),
    anchor: null,
    title: t('ui.page.pickerTitle'),
    width: MENU_WIDTHS.standard,
    searchable: true,
    focusSearch: true,
    placeholder: t('ui.page.pickerPlaceholder'),
    emptyText: t('ui.page.pickerEmpty'),
    onQuery: (q) => {
      query = q
      layers.setRows(buildRows(q))
    },
    onPick: (row) => {
      const pick = row.pick
      if (!pick) return
      if (pick.kind === 'page') getRegistry().invoke('core.page/open', { pageId: pick.id })
      // 「新建页面」行：同名的普通块／标签已经存在时也走这一条——与 `@` 的
      // 「找到或创建」同一语义（地址全局唯一，不建第二个同名块）
      else if (pick.kind === 'newPage') {
        prefs().pageMode = mode
        scheduleDeviceSave()
        getRegistry().invoke('core.page/create', { name: pick.name, mode })
      }
    },
  })
}

/**
 * **选中之后做什么**：浮层只报「选中了谁 ＋ 按了什么键」，落点在这里决定。
 *
 * `#` 只检索标签与页面：`↵` 把选中的原 blockId 作为块标签归到本块
 * （写 `_tags`，保留原 ID/页面/归属），`⌥↵` 显式行内标签，`⇧↵` 保留成员选择／创建。
 * `##` 独立检索全部成员：`↵` 插入 `flavor:'obj'` 实例胶囊引用（不贴块标签、不改目标身份、不建页），
 * `⌥↵` 显式行内标签，`⇧↵` 保留成员选择／创建。
 *
 * ⚠️ `⌘Enter` 已归「切换待办」，所以这里**不用** ⌘／Ctrl 做归类。
 */
function pickRow(
  ch: TriggerChar,
  row: Row,
  mods: PickMods,
  mode: HashTagKeyMode = {},
  landing: HashPickLanding = editorLanding,
): void {
  const pick = row.pick
  // 浮层已关：从这里往后「现在开着的是谁」一律清掉（同一笔动作只发生一次）
  triggerCh = null
  // 选中即落笔：除进入第二段成员搜索外，触发字符这一路马上被抹掉——
  // 「否决这一次出现」只服务 Esc／点外关掉而字还留着的路径；字没了还留着否决，
  // 下一次在同一位置敲同一个触发字符就会被误伤（浮层死）
  dismissed = null
  if (!pick) return

  // 命令行：先把 `/查询词` 让出来，再走命令 —— 命令自己决定落在哪一格（与原来同形）
  if (pick.kind === 'command') {
    const id = getEd().caretBlock()
    if (id) getEd().triggers.dropTrigger(id)
    if (pick.command) getRegistry().invoke(pick.command, (pick.args as Record<string, unknown>) ?? {}, 'slash', uiCtx())
    return
  }

  if (pick.kind === 'page' || pick.kind === 'block') {
    // 选中即记账：`@` 里引用过谁 = 候选「同档内最近优先」的信号（设备态，不进库）
    noteRecentMention(pick.id)
    // ⇧↵ ＝ 插入并命名：先在光标处问「这一处显示什么」，名字随插入一笔落下。
    // ↵ 不变（普通插入），所以常用路径不多一步。
    if (mods.shiftKey) {
      openRefNameStage(ch, pick)
      return
    }
    // 别名点名（页／块同一口径）带 `anchor`：行显的就是它，落进正文读同一个名字，
    // 用户打的字不被补全换成另一个词；主名与正文命中不带——引用继续跟随块名。
    landing.apply(ch, {
      kind: 'ref',
      to: pick.id,
      label: pick.name,
      ...(pick.anchor ? { anchor: pick.anchor } : {}),
    })
    return
  }

  /**
   * `@` 域的标签行：与页/块同一落点——普通引用（无 flavor），不晋升、不当类别写。
   * `⇧` 与页/块共用「插入并命名」那一格，域内语法一致；`⌥` 在 `@` 域没有归类义，不理会。
   */
  if (ch === '@' && pick.kind === 'tag') {
    noteRecentMention(pick.id)
    if (mods.shiftKey) {
      openRefNameStage(ch, pick)
      return
    }
    landing.apply(ch, {
      kind: 'ref',
      to: pick.id,
      label: pick.name,
      ...(pick.anchor ? { anchor: pick.anchor } : {}),
    })
    return
  }

  // `@` 无同名页：当场建页（或复用同名地址）并在原位插引用；同一笔事务。
  // ⌥↵ 是另一条路：不建页，以查询词造一个普通块——与划选转引用的强制建块同键同义
  if (pick.kind === 'newPage' && mods.altKey) {
    landing.apply(ch, { kind: 'newBlock', name: pick.name })
    return
  }
  if (pick.kind === 'newPage') {
    landing.apply(ch, { kind: 'newPage', name: pick.name })
    return
  }

  /**
   * `#` / `##` 候选行的按键分派住在 `app/retrieval/tag-keys.ts`（纯判据，可单测）：
   * 所有行 `↵` 默认按原 id 归类、`⌥↵` 行内标签、`⇧↵` 实例选择／创建（newTag 为同名实例）；
   * 仅成员二级选中已有实例保持引用，不晋升。
   */
  if (ch === '#') {
    const action = hashTagKeyAction(pick, mods, mode)
    if (action?.kind === 'newTag') {
      landing.apply(ch, { kind: 'newTag', name: action.name, action: action.action })
      return
    }
    if (action?.kind === 'member') {
      openMemberStage({ tagId: action.tagId, name: action.name }, landing)
      return
    }
    if (action?.kind === 'assign') {
      landing.apply(ch, { kind: 'tag', id: action.id, name: action.name })
      return
    }
    if (action?.kind === 'ref') {
      landing.apply(ch, action)
      return
    }
  }

  /**
   * 第二段的新建实例行：名字＝用户在浮层里输入的文本，标签＝第二段锚定的那一个。
   * （tagId 直用、失效不做——判据在 `acceptTrigger`，这里只传话。）
   */
  if (pick.kind === 'newObj') {
    if (!pick.tagId) return
    landing.apply(ch, { kind: 'newObj', name: pick.name, tagId: pick.tagId })
    return
  }
}

/** 「最近执行」名单的封顶数（与 `normalizePrefs` 的裁剪一致；两处只此一处语义，改一起改） */
const RECENT_COMMANDS_MAX = 12

/**
 * 记一笔「最近执行」（设备态，不进库）：只认**从面板成功执行**的命令——
 * 失败与「未处理」不进名单。最新在前、去重、封顶；名单只是面板顶部的「再来一次」。
 */
function noteRecentCommand(name: string): void {
  const prev = prefs().recentCommands ?? []
  if (prev[0] === name) return
  prefs().recentCommands = [name, ...prev.filter((n) => n !== name)].slice(0, RECENT_COMMANDS_MAX)
  scheduleDeviceSave()
}

/** `@` 最近选中的封顶数（与 `normalizePrefs` 的裁剪一致；改一起改） */
const RECENT_MENTIONS_MAX = 50

/**
 * 记一笔「在 `@` 里选中了谁」（设备态，不进库）。
 *
 * 只记**真的插入了引用的那一下**（页行／块行、含 ⇧↵ 命名那条路）——新建页与新建块
 * 不属于「曾经选过它」。最新在前、去重、封顶；候选取它做同档内排序。
 */
function noteRecentMention(id: string): void {
  if (id === '') return
  const prev = prefs().recentMentions ?? []
  if (prev[0] === id) return
  prefs().recentMentions = [id, ...prev.filter((n) => n !== id)].slice(0, RECENT_MENTIONS_MAX)
  scheduleDeviceSave()
}

/**
 * 这一次菜单的上下文。
 *
 * 有 target 且来自记录面时，块级键从 target 块现算，光标／选区／提及一律置空
 * （记录面没有这些东西）。编辑器面的 target 不重算：右键前光标已落进那块，
 * 活动编辑器的 ctx 就是它。
 */
function menuCtxOf(req: MenuRequest): CtxKeys {
  const base = req.ctx ?? uiCtx()
  if (!req.target) return base
  const b = findInForest(ws.blocks, req.target.blockId)
  if (!b) return base
  const record = req.target.surface === 'record'
  /**
   * 编辑器面的右键目标通常是光标已经落进去的那块；但只读块（日记天、定义块…）
   * 不接光标，`placeCaret` 会拒绝移动选区，此时 base 里还是上一块的光标上下文。
   * 目标块的键一律从目标本身重算，不依赖「光标刚好在它上面」。
   */
  if (!record && base.blockId === b.id) return base
  const ed = getEd()
  return {
    ...base,
    ...blockMenuCtxOf(b, ws.blocks, {
      isDocRoot: !record && ed.doc.roots.some((x) => x.id === b.id),
      isForestRoot: ws.blocks.some((x) => x.id === b.id),
      assetMimeOf: (hash) => assetMetaOf(hash)?.mime,
    }),
    // 记录面没有光标/选区/提及命中：这些键必须压成「没有」，不能借正文那一刻的状态
    ...(record
      ? {
          blockSelection: false,
          blockSelectionCount: 0,
          selectionEmpty: true,
          selectionCount: 0,
          selectionRef: false,
          selectionClozes: false,
          mentionHit: false,
        }
      : {}),
  }
}

/** 这一行能在这个表面执行吗：`actsOn` 分域（子菜单行读自己的 `actsOn`）。 */
function rowAllowed(b: Binding, surface: MenuTarget['surface'] | undefined): boolean {
  if (surface !== 'record') return true
  const actsOn: ActsOn =
    b.actsOn ?? (b.command ? (getRegistry().decl(b.command)?.actsOn ?? 'editor') : 'editor')
  return actsOn === 'block'
}

/**
 * 把菜单的目标块盖进每一行 args。
 *
 * **行自带的 args 优先**：露面的两行（「移除这次露面」）要指露面块，而不是被右键的源块。
 * 命令因此永远拿到显式目标，不再从「活动编辑器的光标」猜。
 */
function stampTarget(row: Row, target: MenuTarget | undefined): Row {
  if (!target) return row
  const own =
    row.args && typeof row.args === 'object' && !Array.isArray(row.args)
      ? (row.args as Record<string, unknown>)
      : {}
  return { ...row, args: { blockId: target.blockId, ...own } }
}

function showMenu(req: MenuRequest): void {
  /**
   * 别的菜单取代检索浮层时把状态清掉：`openMenu` 换掉旧浮层不会回调 `onClose`，
   * 留着 `triggerCh` 会让下一次按键去改一个已经不在的浮层。
   */
  triggerCh = null
  if (req.kind === 'palette') {
    /**
     * 命令面板是**整窗级**的一面：它替换掉浮在下面的搜索面，而不是叠在上面
     * （两个搜索框同屏，谁也说不清哪一个在接按键）。宿主面默认不会被菜单拆掉
     * （见 `Layers.openMenu`），所以这条替换要在这里显式做。
     */
    layers.closePopover()
    const ctx = req.ctx ?? uiCtx()
    // 空查询带「最近执行」段、有查询词收起——收放判据在 `paletteRows`，这里只传话
    const buildRows = (q: string): Row[] =>
      paletteRows(getRegistry().list(), keyHints(), {
        recents: prefs().recentCommands,
        query: q,
        extra: automationPaletteRows(),
      })
    layers.openMenu({
      rows: buildRows(''),
      anchor: null,
      // 抬头不画（req.title 也不透传）：面板的头是输入框，解释性文本没有界面之外的信息增量
      // 独立面板：带微缩进场（菜单是即时出现——见 `.layer-panel` 的口径）
      panel: true,
      searchable: true,
      focusSearch: true,
      placeholder: t('ui.palette.placeholder'),
      emptyText: t('ui.palette.empty'),
      onQuery: (q) => layers.setRows(buildRows(q)),
      onPick: (row) => {
        if (!row.command) return
        const r = getRegistry().invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'palette', ctx)
        if (r.ok && r.handled) noteRecentCommand(row.command)
      },
    })
    return
  }
  if (req.kind === 'menu') {
    const ctx: CtxKeys = { ...menuCtxOf(req), blockInResults: req.target !== undefined && canPickAimed() }
    const surface = req.target?.surface
    const targetBlock = req.target?.blockId ? kb.get(req.target.blockId) : undefined
    const blockMenu = req.prefix === 'block/'
    const omitted = new Set(req.omitCommands ?? [])
    const withAutomations = (r: Row): Row =>
      r.command === 'core.automation/menu' ? { ...r, children: automationRows(req.target?.blockId) } : r
    const bound = rowsFromBindings(
      resolveBindings('menu', ctx, { prefix: req.prefix }).filter(
        // 子菜单行没有 command，只有 submenu——省略一个入口按「命令或子菜单」两者的 id 判
        (b) =>
          rowAllowed(b, surface) &&
          !(b.command && omitted.has(b.command)) &&
          !(b.submenu && omitted.has(b.submenu)) &&
          // 右键菜单的 AI 动作是配置出来的；一条都没启用就不摆这个空组
          !(b.submenu === 'blockAi/' && aiMenuRecipes().length === 0),
      ),
      keyHints(),
    )
      .map((r) => stampTarget(r, req.target))
      /**
       * **菜单右列只放键位，不放命令 id**。
       *
       * 渲染层在「没有 hint」时会回落成 `r.command`（面板靠那一档让人看得见能搜什么）；
       * 而菜单是给手用的，一串 `core.block/set-lang` 只是噪声——语言那一族几十行
       * 会让每一行都挂同一串字。这里显式给空串，把回落关在面板那一档。
       */
      .map((r) => ({ ...r, hint: r.hint ?? '' }))
      /**
       * **「我的自动化」是级联，不是「点一下再开一张」**：行上挂 `children`，
       * 渲染层就当它和其它 `submenu` 前缀一样——悬停即开、Esc 退一层。
       * 名单是按块现算的（每个块能跑的规则不一样），所以走动态 `children`
       * 而不是静态前缀；两者在渲染层是同一条路（见 `Layers.childrenOf`）。
       * 这一行住在哪一层由绑定表定，所以每一层取行时都过这一道。
       */
      .map(withAutomations)
    /**
     * 带 `group` 的 extraRows 归到**同组的末尾**；绑定表里还没有的这个组按组号插到
     * 正确位置（露面行的 `block/3-appearance` 不再掉到菜单最底）；无 `group` 的仍
     * append（原子/备注菜单整份都是这种，行为不变）。
     */
    const extra = (req.extraRows ?? []).map((r) => stampTarget(r, req.target))
    const rows: Row[] = mergeMenuRows(bound, extra)
    const finalRows = (() => {
      const marked = markDocModeRows(rows, targetBlock)
      return deps.decorateBlockMenuRows ? deps.decorateBlockMenuRows(marked) : marked
    })()
    layers.openMenu({
      rows: finalRows,
      anchor: req.anchor,
      ...(blockMenu && targetBlock && !ctx.blockSelection ? { blockStamps: blockStamps(targetBlock) } : {}),
      ...(req.trigger ? { trigger: req.trigger } : {}),
      ...(req.triggerKey ? { triggerKey: req.triggerKey } : {}),
      width: req.width,
      title: req.title,
      // 块菜单是「这一块的全部动作」（含删除与 AI 尾组）：按可用视口定高，
      // 常见窗口整张可见；短清单仍走 44vh 口径。
      fitViewport: blockMenu,
      // 搜索框只给点名的长清单（见 `MenuRequest.searchable`）：搜索框抢焦点，
      // 短菜单多它一次就是「弹出来先得按 Esc 才能用方向键」
      searchable: req.searchable === true,
      focusSearch: req.searchable === true,
      /**
       * **子菜单的行来源**：绑定表按前缀解析，与 root 行同一份 target 戳与 hint 口径。
       * 渲染层负责「怎么开」（级联/下钻），这里只回答「下一层有哪些行」。
       */
      resolveSubmenu: (row) => {
        if (!row.submenu) return []
        // AI 子菜单由配方卡头开关驱动；分发按产出去向，不按配方 id——
        // 新内置配方只加数据即有行，步骤走 apply-recipe，文本走 summarize
        if (row.submenu === 'blockAi/') {
          const recipes = aiMenuRecipes().map((r) =>
            stampTarget(
              {
                id: `ai-recipe/${r.id}`,
                label: aiRecipeLabel(r),
                icon: r.icon ?? 'lucide:sparkles',
                group: 'blockAi/1',
                command: r.output === 'text' ? 'core.ai/summarize' : 'core.ai/apply-recipe',
                args: { recipeId: r.id },
                hint: '',
              },
              req.target,
            ),
          )
          return recipes
        }
        const sub = resolveBindings('menu', ctx, { prefix: row.submenu }).filter(
          (b) => rowAllowed(b, surface) && !(b.command && omitted.has(b.command)),
        )
        const targetBlock = req.target?.blockId ? kb.get(req.target.blockId) : undefined
        const menuEd = getEd()
        const headingLevel = targetBlock
          ? presentedHeadingLevelAt(
              { roots: [...kb.roots()], focusRootId: menuEd.doc.focusRootId },
              targetBlock.id,
            )
          : undefined
        const shaped = markCurrentShapeRows(
          rowsFromBindings(sub, keyHints()).map((r) => withAutomations(stampTarget({ ...r, hint: r.hint ?? '' }, req.target))),
          targetBlock,
          headingLevel,
        )
        return markDocModeRows(shaped, targetBlock)
      },
      onPick: (row) => {
        req.before?.()
        if (req.onPick) req.onPick(row, row.command ? getRegistry().decl(row.command) : undefined)
        else if (row.command) getRegistry().invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'menu', ctx)
      },
    })
    return
  }
  if (req.kind === 'slash') openTrigger('/', req.query ?? '', req.anchor, req.title ?? t('menu.title.slashFilter'))
}


  /** 会话状态的唯一持有者：编辑器事件表与 closeLayers 经它读写（见 TriggerState） */
  const triggerState: TriggerState = {
    get triggerCh() { return triggerCh },
    set triggerCh(v) { triggerCh = v },
    get stageTag() { return stageTag },
    get refNameStage() { return refNameStage },
    set refNameStage(v) { refNameStage = v },
    get lastQuery() { return lastQuery },
    set lastQuery(v) { lastQuery = v },
    get lastInstanceOnly() { return lastInstanceOnly },
    set lastInstanceOnly(v) { lastInstanceOnly = v },
    get lastHit() { return lastHit },
    set lastHit(v) { lastHit = v },
    get dismissed() { return dismissed },
    set dismissed(v) { dismissed = v },
  }

  /**
   * 编辑上下文是「当前编辑器 + 它的选区」：焦点去了别的控件/浮层、或选区落到了
   * 别的编辑器/被浏览器清掉时，气泡必须退场。
   *
   * 例外是工具条自身（含颜色二级/原生色盘）：它们住在 `.selbar`，拿焦点是为了
   * 完成同一笔格式动作，不能把工具条拆掉（拆掉后 input/change 全落空）。
   * 组合期同样不动：编辑上下文仍然属于输入法，不抢走它的选区。
   */
  document.addEventListener('focusin', (e) => {
    const target = e.target
    if (!(target instanceof Node)) return
    if (target instanceof Element && target.closest('.selbar')) return
    const ed = getEd()
    if (ed.probe.isComposing) return
    if (selBarEditor === null) {
      // 浮层关闭把焦点还回编辑器时气泡已收掉：按当前（恢复后的）选区重新评判一次
      if (ed.container.contains(target)) refreshSelectionBar()
      return
    }
    if (ed === selBarEditor && ed.container.contains(target)) return
    dismissSelectionBar()
  })
  document.addEventListener('selectionchange', () => {
    if (selBarEditor === null) return
    const ed = getEd()
    if (ed.probe.isComposing) return
    const active = document.activeElement
    if (active instanceof Element && active.closest('.selbar')) return
    const s = document.getSelection()
    const inside = Boolean(s && s.rangeCount > 0 && s.anchorNode && ed.container.contains(s.anchorNode))
    if (ed !== selBarEditor || !inside) dismissSelectionBar()
  })

  return {
    triggers,
    triggerState,
    showMenu,
    openAutomationMenu,
    openTrigger,
    refreshTrigger,
    openMirrorTrigger,
    closeMirrorTrigger,
    openPagePicker,
    refreshSelectionBar,
    dismissSelectionBar,
    showSelectionRefPicker,
    toggleColorAxis,
  }
}
