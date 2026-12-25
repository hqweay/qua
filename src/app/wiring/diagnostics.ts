/**
 * 诊断装配：DOM 统计、调试菜单与给截图脚本/检查台的口子（`window.__qua`）。
 *
 * 测试面（`DEV_SURFACE`）才挂 `__qua`：诊断口能直接调 `invoke`（含换库、清存储），
 * 产品构建里这个入口根本不存在。
 */
import {
  allPropDefs,
  allTags,
  buildAdjacency,
  childDisplayProps,
  refDisplayFollowOverride,
  refDisplayFollowsRef,
  refsInheritDisplay,
  nextTransparentRef,
  passThroughRefTarget,
  resolveTagIds,
  tagsById,
  childrenIn,
  choiceDisplayLabel,
  danglingOf,
  declaredFieldIds,
  displayNameOf,
  dockKey,
  type DockEntry,
  type FieldRow,
  findInForest,
  flatten,
  hasList,
  identityTags,
  isJournal,
  journalDate,
  listsOf,
  aliasesOf,
  foldStateOf,
  membersOf,
  parentsOf,
  prop,
  propKindOf,
  refRunKind,
  resolveRef,
  tagIdsOf,
  tagMemberIds,
  treeProbe,
  surfaceRefKey,
  type Block,
  type CtxKeys,
  type SurfaceRef,
} from '../../core/index.ts'
import type { BlockProps } from '../../core/model/model.ts'
import { readRuns } from '../../view/editor/dom-text.ts'
import { assetRowCount, assetViewOf, assetsAvailable } from '../../view/asset-views.ts'
import { t } from '../../core/infra/msg.ts'
import { walkForest } from '../../core/model/walk.ts'
import { CARD_ARROW, markDescriptors, plainText, type RunWithId } from '../../core/model/runs.ts'
import { DISPLAY_PROP } from '../../core/index.ts'
import type { App, FixtureName, MenuRequest, PanelKind, Registry } from '../../core/commands/index.ts'
import type { LoadedWorkspace, Prefs, ThemeMode, Workspace, WorkspaceStore } from '../../core/infra/workspace.ts'
import { createBadge } from '../../ui/chrome/badge.ts'
import { SearchFace, type SearchFaceDeps } from '../../ui/search/search-face.ts'
import { BLOCK_MENU_WIDTH, type Layers, type Row } from '../../ui/overlay/layers.ts'
import type { Chrome } from '../../ui/chrome/chrome.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

/**
 * 诊断面上的一张卡：扁平 key（与 DOM 的 `data-card-id`、收起表同一份身份）。
 * 盘展开一层（成员也是扁平 key）——盘要是不可见，「收进去的那几张」就是盲区，
 * 断言问不到盘里有什么。
 */
function dockEntryKey(e: DockEntry): string | { tray: string; title: string | null; cards: string[] } {
  if (e.kind !== 'tray') return dockKey(e)
  // `tray` 字段存**完整 key**（`tray:<id>`，与 DOM 的 data-card-id 同一串）——
  // 拿它拼选择器别再加前缀（双前缀查无此人，红因看起来像「盘没建出来」）
  return { tray: dockKey(e), title: e.title ?? null, cards: e.cards.map(dockKey) }
}

/**
 * 测试面开关取**编译期常量**（vite.config 的 `__QUA_DEV_SURFACE__`）而不是
 * 经 deps 传布尔：产品构建里它折叠成假，`if (DEV_SURFACE)` 的调试菜单行、
 * `__qua` 门面连字符串一起被摇出产物——经参数传的值参与不了摇树。
 */
const DEV_SURFACE = __QUA_DEV_SURFACE__

/** 导航点的诊断投影：块取 id、面取 `surface:<key>`（给断言看「能退到哪」） */
type NavPointSnapshot = { kind: 'block'; id: string; feed: boolean } | { kind: 'surface'; ref: SurfaceRef }
const navSnapshotOf = (point: NavPointSnapshot): string =>
  point.kind === 'block' ? point.id : `surface:${surfaceRefKey(point.ref)}`

export type DiagnosticsDeps = {
  store: WorkspaceStore | null
  boot: LoadedWorkspace
  /** 只读门面：探针的属性区与属性面板同一口径（含 `_childProps` 声明链） */
  kb: {
    fieldsOf(id: string): readonly FieldRow[]
    get(id: string): Block | undefined
    parentOf(id: string): Block | undefined
    roots(): readonly Block[]
  }
  /** 启动态是**活的**：重建本地库之后要当场从只读翻回可写，所以传 getter 而不是值 */
  getReadOnly: () => boolean
  getBootNotice: () => string | null
  prefs: () => Prefs
  resolvedTheme: () => 'light' | 'dark'
  applyChrome: () => void
  chrome: Chrome
  badge: ReturnType<typeof createBadge>
  scheduleDeviceSave: () => void
  scheduleBadge: () => void
  getLastOps: () => import('../../core/kb/types.ts').Op[]
  registry: Registry
  app: App
  layers: Layers
  editorEl: HTMLElement
  shortId: (id: string) => string
  activeBlock: () => Block
  pageTitle: (p: Block) => string
  nav: { back: readonly NavPointSnapshot[]; forward: readonly NavPointSnapshot[] }
  /** 导航装载的读数（计数只增；`samples` 是最近 50 次的毫秒数） */
  navProbe: {
    openCalls: number
    loadAttempts: number
    failures: number
    openMs: number
    openCount: number
    samples: number[]
  }
  uiCtx: () => CtxKeys
  showMenu: (req: MenuRequest) => void
  openDrawerFor: (kind: PanelKind) => void
  stateMenuBtn: HTMLElement
  /** 壳有没有更新检查（web 宿主没有 ⇒ 调试菜单不摆这一行） */
  updatesAvailable: boolean
  /** `ed` 随焦点切换；`ws` 换库整体替换——一律现取 */
  getWs: () => Workspace
  getMainEd: () => BlockEditor
  getEd: () => BlockEditor
  setEd: (ed: BlockEditor) => void
  setQuiet: (v: boolean) => void
  /** 搜索门面（自检用；产品路径不经过它） */
  getSearch?: () => SearchProbe | undefined
  /**
   * 搜索面依赖（自检用；产品路径从 `surface` 那一份拿）。
   * 给 `searchFaceCycle` 造一台**脱开 tab** 的面，验「挂 → 卸 → 再挂」。
   */
  searchFaceDeps?: () => SearchFaceDeps
  /** 测试面：注入 OCR 文本/待定态（浏览器无桌面 OCR 桥，自检用） */
  ocrTest?: {
    setTexts: (texts: Record<string, string>) => void
    setPending: (hashes: readonly string[]) => void
    openPanel?: (hash: string, label: string, text: string) => void
  }
}

/** 自检只读的那几格；用窄类型避免 diagnostics 依赖 app 层实现 */
export interface SearchProbe {
  status: () => string
  mode: () => string
  query: (text: string, limit?: number) => Promise<unknown>
  rebuild: () => Promise<void>
}

/** `searchFaceCycle` 的报告：全是可直接 JSON 化的数字/字符串/布尔 */
export interface SearchFaceCycleReport {
  compact: boolean
  /** 订阅 / 退订调用次数（面 + 右列编辑器共用同一个计数口径） */
  subscribeCalls: number
  unsubscribeCalls: number
  /** 第一次挂载、装好结果之后仍活着的订阅数 */
  activeBeforeUnmount: number
  /** 卸载之后**必须归零**（面与右列编辑器都退订） */
  activeAfterUnmount: number
  /** 再挂之后：与 `activeBeforeUnmount` 相等才说明没有重复订阅 */
  activeAfterRemount: number
  /** 卸载期间根真的离开了宿主 */
  detachedWhileUnmounted: boolean
  /** 卸载后右列编辑器 DOM 是否摘净（不留第二份） */
  editorsAfterUnmount: number
  /** 再挂之后的 DOM 计数：每项都该是 1 */
  roots: number
  lists: number
  previews: number
  editors: number
  /** 紧凑形态不摆「晋升为查询块」；tab 形态摆 */
  promote: boolean
  /** 右列在不在（`data-preview`＝`1`） */
  previewFlag: string
  /** 词 / 行数 / 选中在挂—卸—挂前后必须一致 */
  termBefore: string
  termAfter: string
  rowsBefore: number
  rowsAfter: number
  selectedBefore: string
  selectedAfter: string
  /** 卸载时排着的那一枪防抖**不许补发**（两边相等） */
  queriesBeforeWait: number
  queriesAfterWait: number
}

/**
 * **自检专用**：把一台搜索面在临时宿主里「挂 → 卸 → 再挂」一遍，把副作用计数报回来。
 *
 * 为什么住在诊断面：产品路径只需要 `mount(host)`；这里要观察「有没有重复订阅 / 有没有
 * 漏掉的定时器 / 右列编辑器有没有泄漏」，那是测试关心的事，不该进组件 API。
 *
 * ⚠️ 宿主 `hidden`（不参与布局）：这条路验的是**结构与生命周期**，不是像素。
 *    编辑器构造时量到的尺寸是 0，但不会被断言，也不会影响状态。
 */
async function cycleSearchFace(
  build: () => SearchFaceDeps,
  compact: boolean,
  term: string,
): Promise<SearchFaceCycleReport> {
  const host = document.createElement('div')
  host.hidden = true
  document.body.appendChild(host)

  const base = build()
  let subscribeCalls = 0
  let unsubscribeCalls = 0
  let active = 0
  let queries = 0
  /**
   * 影子 store：只影子 `subscribe`（数「同一时刻有几条活订阅」）。
   * 用 `Object.create` 保留整条原型链，编辑器与面上的其它调用仍命中真实现。
   */
  const store = Object.create(base.store) as SearchFaceDeps['store']
  store.subscribe = (fn) => {
    subscribeCalls++
    active++
    const off = base.store.subscribe(fn)
    let done = false
    return () => {
      if (done) return
      done = true
      active--
      unsubscribeCalls++
      off()
    }
  }
  const query: SearchFaceDeps['query'] = (text, limit) => {
    queries++
    return base.query(text, limit)
  }

  const face = new SearchFace({ ...base, store, query, compact })
  const inputOf = () => host.querySelector<HTMLInputElement>('.search-face-input')
  // 只数**当前层**的行：换列表时旧层留一帧影子（`.search-list-ghost`），影子不是行
  const rowsOf = () => host.querySelectorAll('.search-list-layer .search-row').length
  const snapshot = () => ({
    term: inputOf()?.value ?? '',
    rows: rowsOf(),
    selected:
      host.querySelector('.search-list-layer .search-row[data-selected="1"]')?.getAttribute('data-search-row') ?? '',
  })

  face.setTerm(term)
  face.mount(host)
  /**
   * 查询是异步的：等到**命中行**（行里带 `<mark>`）出现再快照。
   *
   * ⚠️ 不能等「有行」——构造器先画了「最近更新」（20 条），而查询还没回来；那个瞬间
   * 快照会把最近更新当成命中结果（实测：前 20 后 1，看起来像「重挂丢了行」）。
   */
  for (let i = 0; i < 40 && host.querySelector('.search-row mark') === null; i++) {
    await new Promise((r) => window.setTimeout(r, 50))
  }
  const before = snapshot()
  const activeBeforeUnmount = active

  // 排一枪防抖（值不变也会重启计时器），然后**立刻**卸载：这一枪不该在卸下之后补发
  inputOf()?.dispatchEvent(new Event('input', { bubbles: true }))
  const queriesBeforeWait = queries
  face.unmount()
  const detachedWhileUnmounted = host.querySelector('.search-face') === null
  const editorsAfterUnmount = face.root.querySelectorAll('.search-face-preview-editor .blk').length
  const activeAfterUnmount = active
  await new Promise((r) => window.setTimeout(r, 300))
  const queriesAfterWait = queries

  face.mount(host)
  await new Promise((r) => window.setTimeout(r, 50))
  const after = snapshot()
  const roots = host.querySelectorAll('.search-face').length
  const lists = host.querySelectorAll('.search-face-list').length
  const previews = host.querySelectorAll('.search-face-preview').length
  const editors = host.querySelectorAll('.search-face-preview-editor .blk').length
  const previewFlag = host.querySelector('.search-face-body')?.getAttribute('data-preview') ?? ''
  const promote = host.querySelector('.search-face-promote') !== null
  const activeAfterRemount = active

  face.dispose()
  host.remove()

  return {
    compact,
    subscribeCalls,
    unsubscribeCalls,
    activeBeforeUnmount,
    activeAfterUnmount,
    activeAfterRemount,
    detachedWhileUnmounted,
    editorsAfterUnmount,
    roots,
    lists,
    previews,
    editors,
    promote,
    previewFlag,
    termBefore: before.term,
    termAfter: after.term,
    rowsBefore: before.rows,
    rowsAfter: after.rows,
    selectedBefore: before.selected,
    selectedAfter: after.selected,
    queriesBeforeWait,
    queriesAfterWait,
  }
}

/**
 * **自检专用**：用一份会失败的查询造一台紧凑搜索面，验「失败是状态、不是空结果」。
 *
 * 为什么住在诊断面而不是冒烟里现 import 组件：构建产物的冒烟伺服的是 `dist/`，
 * `import('/src/ui/search/search-face.ts')` 在产物里根本没有这个模块。测试关心的是
 * 「查询失败时这一面怎么读」，那是组件行为，不该由冒烟自己重装一份依赖表——那既会漂，
 * 也测不到装配层真正给的那组依赖。
 */
async function probeSearchFailure(build: () => SearchFaceDeps): Promise<{
  errorVisible: boolean
  errorText: string
  listText: string
  listHasNote: boolean
}> {
  const host = document.createElement('div')
  host.hidden = true
  document.body.appendChild(host)
  const face = new SearchFace({
    ...build(),
    query: () => Promise.reject(new Error('forced search failure')),
    compact: true,
  })
  face.mount(host)
  face.setTerm('bad')
  await new Promise((r) => window.setTimeout(r, 60))
  const error = host.querySelector('.search-face-error')
  const list = host.querySelector('.search-face-list')
  const out = {
    errorVisible: error instanceof HTMLElement && !error.hidden,
    errorText: error?.textContent ?? '',
    listText: list?.textContent ?? '',
    listHasNote: Boolean(list?.querySelector('.search-face-note')),
  }
  face.dispose()
  host.remove()
  return out
}


/** 诊断面的两个派生枚举：格式段（投影坐标）与原子 run（plain 坐标；**整片森林**，与旧库级数组同口径） */
function markSegments(ed: BlockEditor): { type: string; blockId: string; start: number; end: number }[] {
  const out: { type: string; blockId: string; start: number; end: number }[] = []
  for (const b of flatten({ roots: ed.store.blocks })) {
    let proj = 0
    for (const r of b.content) {
      if (r.t !== 'text') continue
      for (const type of markDescriptors(r.marks)) {
        out.push({ type, blockId: b.id, start: proj, end: proj + r.v.length })
      }
      proj += r.v.length
    }
  }
  return out
}

function atomicRuns(ed: BlockEditor): { blockId: string; run: RunWithId; start: number; end: number }[] {
  const out: { blockId: string; run: RunWithId; start: number; end: number }[] = []
  for (const b of flatten({ roots: ed.store.blocks })) {
    let off = 0
    for (const r of b.content) {
      if (r.t !== 'text') out.push({ blockId: b.id, run: r, start: off, end: off + 1 })
      off += r.t === 'text' ? r.v.length : 1
    }
  }
  return out
}

export function setupDiagnostics(deps: DiagnosticsDeps) {
  const {
    store,
    boot,
    getReadOnly,
    getBootNotice,
    prefs,
    resolvedTheme,
    applyChrome,
    chrome,
    badge,
    scheduleDeviceSave,
    scheduleBadge,
    getLastOps,
    registry,
    app,
    layers,
    editorEl,
    shortId,
    activeBlock,
    pageTitle,
    nav,
    uiCtx,
    showMenu,
    openDrawerFor,
    stateMenuBtn,
  } = deps
  const mainEd = deps.getMainEd()

  /** DOM 统计（角标与诊断面板的证据源） */
  function domStats(): { blocks: number; domBlocks: number; domNodes: number } {
    /**
     * ⚠️ 只数**主编辑器自己的**行：挂载区／查询视图／嵌入体的 DOM 也落在 `#editor`
     * 里面（段尾槽／行内身体），但它们渲染的是**别的块集合的**投影（别的视图、
     * 镜像的源子树）。混进来会让「虚拟化少挂了几个」「DOM 行＝块数」这类断言
     * 算进它们那一份，读数与块数对不上。
     */
    const own = (sel: string): number =>
      [...editorEl.querySelectorAll(sel)].filter((el) => !el.closest('.mount, .queryview, .blk-embed-body')).length
    return {
      // 行投影缓存顺带记下的活块数（口径同 `flatten(doc).length`），读侧 O(1)
      blocks: mainEd.docBlockCount,
      domBlocks: own('.blk'),
      domNodes: own('*'),
    }
  }

  /* ------------------------------------------------------------ 菜单的菜单 */

  /**
   * 调试菜单：**正式软件不暴露的开关都在这里**（2026-10-20）。
   *
   * 原先甲乙丙／明暗是顶栏常驻按钮；正式软件不需要它们常驻，挪进调试菜单。
   * ⇒ 挪进这里。判据：**它是诊断面，不是产品面** —— 与右下角的角标同一性质
   * （`ui/badge.ts` 的注释已经写明「将来应当整体降级成一个可关的诊断插件」）。
   *
   * ⚠️ 入口按钮原先在 `index.html` 里带 `hidden` 且**没有任何代码取消它** ⇒ 是个死入口。
   *    现在让它默认可见，否则这些开关搬进来也点不到。
   * ⚠️ 命令仍然经 `registry.invoke`（不是直改 `prefs()`）：主题是真命令，
   * 走命令面才能撤销/审计/被机器接口调到（命令是唯一写入口，UI 只是它的一个调用者）。
   * ⚠️ **皮肤三行已删**：内建只有一种样式，`core.view/set-skin` 整条命令撤掉。
   */
  stateMenuBtn.addEventListener('click', () => {
    const th = prefs().theme
    // 当前档位用图标位的 `check`（不用 hint：hint 会被推到行最右，离标签太远，读不出"这是勾选"）
    const pick = (on: boolean, icon: string): string => (on ? 'lucide:check' : icon)
    // ⚠️ 这两类的 hint 一律给**空串**：渲染器的兜底是「没有 hint ⇒ 显示命令名」，
    //    调试菜单里列 `core.view/set-theme` 只会挡视线（那是诊断信息，不是给用户看的）。
    const rows: Row[] = [
      { id: 'theme-system', label: t('ui.theme.mode.system'), hint: '', icon: pick(th === 'system', 'lucide:monitor'), group: 'dbg/1-theme', command: 'core.view/set-theme', args: { mode: 'system' } },
      { id: 'theme-light', label: t('ui.theme.mode.light'), hint: '', icon: pick(th === 'light', 'lucide:sun'), group: 'dbg/1-theme', command: 'core.view/set-theme', args: { mode: 'light' } },
      { id: 'theme-dark', label: t('ui.theme.mode.dark'), hint: '', icon: pick(th === 'dark', 'lucide:moon'), group: 'dbg/1-theme', command: 'core.view/set-theme', args: { mode: 'dark' } },
      // 诊断面自己的动作也走同一条命令，不在菜单里再造一次复制逻辑
      { id: 'copy-diagnostics', label: t('cmd.diagnostics.copy-report'), hint: '', icon: 'lucide:clipboard-copy', group: 'dbg/4-diag', command: 'core/diagnostics/copy-report' },
      { id: 'clean-unused-assets', label: t('cmd.diagnostics.clean-unused-assets'), hint: '', icon: 'lucide:broom', group: 'dbg/4-diag', command: 'core/diagnostics/clean-unused-assets' },
    ]
      if (deps.updatesAvailable) {
        rows.push({
          id: 'check-updates',
          label: t('cmd.updates.check'),
          hint: '',
          icon: 'lucide:refresh-cw',
          group: 'dbg/4-diag',
          command: 'core/updates/check',
        })
      }
    /**
     * 演示状态那几行**只在测试面存在**：它们换的是整份库（并立刻落盘）。
     * 产品构建里那一行根本没注册，摆出来点下去只会得到「命令未注册」—— 不如不摆。
     */
    if (DEV_SURFACE) {
      rows.push(
        // 演示状态
        { id: 'seed', label: t('ui.stateMenu.seed'), hint: t('ui.stateMenu.seedHint'), icon: 'lucide:book-open', group: 'dbg/2-state', command: 'dev.fixture/load', args: { state: 'seed' } },
        // 冷启动：看「第一次打开 app」那一屏到底长什么样（不用清 localStorage 再刷新）
        { id: 'boot', label: t('ui.stateMenu.boot'), hint: t('ui.stateMenu.bootHint'), icon: 'lucide:sunrise', group: 'dbg/2-state', command: 'dev.fixture/load', args: { state: 'boot' } },
        { id: 'degraded', label: t('ui.state.degraded'), hint: t('ui.stateMenu.degradedHint'), icon: 'lucide:triangle-alert', group: 'dbg/2-state', command: 'dev.fixture/load', args: { state: 'degraded' } },
        { id: 'sparse', label: t('ui.state.sparse'), hint: t('ui.stateMenu.sparseHint'), icon: 'lucide:square-dashed', group: 'dbg/2-state', command: 'dev.fixture/load', args: { state: 'sparse' } },
        { id: 'empty', label: t('ui.state.empty'), hint: t('ui.stateMenu.emptyHint'), icon: 'lucide:square', group: 'dbg/2-state', command: 'dev.fixture/load', args: { state: 'empty' } },
      )
      /**
       * **恢复空库**：把用户自己的库清成「只有今天一行」，与上面那几个「演示状态」
       * 不是同一件事 —— 它真落盘、旧块 id 全部作废，所以只在可写态给出来
       * （只读态的出路是下面那行「备份并重建」）。
       */
      if (!getReadOnly()) {
        rows.push({
          id: 'blank',
          label: t('ui.dbg.blank'),
          tip: t('ui.dbg.blankHint'),
          icon: 'lucide:eraser',
          group: 'dbg/3-data',
          command: 'dev.workspace/blank',
        })
      }
      /**
       * 只读态下的出路。**只在真的读不出来时出现**：
       *   · `corrupt` 是唯一「重建能解决」的那一档（`too-new` 该升级，`storage-error` 重建也写不进去）；
       *   · 重建成功后 `getReadOnly()` 变假 ⇒ 这一行自己消失，不会留着一个「点第二次又备份又清空」的按钮。
       */
      if (boot.status === 'corrupt' && getReadOnly()) {
        rows.push({
          id: 'recover',
          label: t('ui.dbg.recover'),
          tip: t('ui.dbg.recoverHint'),
          icon: 'lucide:life-buoy',
          group: 'dbg/3-data',
          command: 'dev.workspace/reset',
        })
      }
    }
    layers.openMenu({
      rows,
      anchor: stateMenuBtn.getBoundingClientRect(),
      // 同一颗按钮再点一次＝收起（toggle）
      trigger: stateMenuBtn,
      title: t('menu.title.debugMenu'),
      width: BLOCK_MENU_WIDTH,
      searchable: false,
      focusSearch: false,
      onPick: (row) => {
        if (row.command) registry.invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'menu', uiCtx())
      },
    })
  })

  /* ------------------------------------------------------------ 给截图脚本/检查台的口子 */

  /**
   * api 的构造走**表达式级**分叉（rollup 只折叠表达式、不折叠 if 语句）：
   * 产品构建里这一整只对象连同里面的命令名串被摇出产物；经 `if` 包住的话，
   * 赋值折掉了、字面量还会留下（实测踩过）。
   */
  const api = DEV_SURFACE
    ? {
    snapshot() {
      const st = domStats()
      const ws = deps.getWs()
      return {
        ...st,
        mounted: mainEd.mounted.size,
        // 行内内容住块上：诊断面给「格式段数/原子枚数」两个派生计数（口径同 marks()/atoms()）
        marks: markSegments(mainEd).length,
        atoms: atomicRuns(mainEd).length,
        theme: prefs().theme,
        resolvedTheme: resolvedTheme(),
        themeMode: prefs().theme,
        composing: mainEd.probe.isComposing,
        virtualize: mainEd.virtualize,
        activePage: pageTitle(activeBlock()),
        // 导航历史断言要认「当前对象」本身（页名可能重复/为空）
        activeId: ws.activeId,
        // ⚠️ 「页数」＝ `page` 角色的块数（journal 不算页）；顶层块总数另给 `topBlocks`
        pageCount: flatten({ roots: ws.blocks }).filter((b) => hasList(b, 'page')).length,
        topBlocks: ws.blocks.length,
        totalBlocks: flatten({ roots: ws.blocks }).length,
        journalDate: isJournal(activeBlock()) ? journalDate(activeBlock()) : '',
        undoDepth: mainEd.undo.depth(),
        redoDepth: mainEd.undo.redoDepth(),
        lastCommand: registry.last,
        /**
         * **正文那台编辑器的光标**。它与下面的 `activeSelection` 是两个事实：
         * 命令层认的是「活动编辑器」（点进挂载区／镜像岛／代码岛就换了一台），
         * 而正文那台的光标停在原处不动。断言要分清「光标真的到了那里」与
         * 「正文还停在原处」——把两者混成一个字段，读到的是后者、看起来像前者失灵。
         */
        selection: mainEd.sel,
        /** 活动编辑器（`deps.getEd()`）的光标：命令层此刻作用于哪一块就看它 */
        activeSelection: deps.getEd().sel,
        /** 活动编辑器是不是正文那台（不是 ⇒ 上面两个字段会不同，那不是 bug） */
        activeIsMain: deps.getEd() === mainEd,
        blockSelection: mainEd.bsel.hasBlockSelection(),
        blockSelectionCount: mainEd.bsel.blockSelectionCount(),
        hasLocalStorage: boot.status !== 'storage-error',
        readOnly: getReadOnly(),
        bootNotice: getBootNotice(),
        storageKind: store?.kind ?? 'kernel',
        /**
         * **资产库**：`available` 与 `keys` 是两个不同的事实。
         * 「图显示不出来」的两种原因（字节不在库／库打不开）在 DOM 上长得一样，
         * 断言必须能问到库这一层才分得清。
         */
        assets: { available: assetsAvailable(), rows: assetRowCount() },
        /**
         * 三槽的设备状态（**诊断面**）：钉住清单与宽度都在 prefs 里，
         * 断言要能区分「落盘了没有」与「页面里渲染了没有」。
         */
        dock: {
          /**
           * 卡片是**扁平 key** 列表（与 DOM 的 `data-card-id`、收起表同一份身份）。
           * 盘展开一层：`{tray, title, cards}`——盘要是也不可见，「收进去的那几张」
           * 就成了诊断面上的盲区（断言问不到盘里有什么）。
           */
          left: {
            open: prefs().dock.left.open,
            width: prefs().dock.left.width,
            cards: prefs().dock.left.tabs.map((t) => t.cards.map(dockEntryKey)).flat(),
          },
          right: {
            open: prefs().dock.right.open,
            width: prefs().dock.right.width,
            cards: prefs().dock.right.tabs.map((t) => t.cards.map(dockEntryKey)).flat(),
          },
          collapsed: [...Object.keys(prefs().dock.collapsedCards)],
          pinned: [...Object.keys(prefs().dock.pinnedCards)],
          tabs: {
            left: prefs().dock.left.tabs.map((t) => ({ id: t.id, title: t.title, icon: t.icon ?? '', active: t.id === prefs().dock.left.activeTab, cards: t.cards.map(dockEntryKey), solo: t.solo })),
            right: prefs().dock.right.tabs.map((t) => ({ id: t.id, title: t.title, icon: t.icon ?? '', active: t.id === prefs().dock.right.activeTab, cards: t.cards.map(dockEntryKey), solo: t.solo })),
          },
        },
        // 导航历史（不是 undo 栈）：给断言看「能退到哪 / 能进到哪」
        nav: { back: nav.back.map(navSnapshotOf), forward: nav.forward.map(navSnapshotOf), canGoBack: nav.back.length > 0, canGoForward: nav.forward.length > 0 },
      }
    },
    text() {
      return flatten(mainEd.doc).map((b) => plainText(b.content))
    },
    /**
     * **整片森林**（区别于 `blocks()`：那个只给当前视图装载的子树）。
     *
     * ⚠️ 必须真的走**整片森林**：早先这里是 `ws.blocks.map(...)`——只映射了森林顶层，
     *    而注释写着「整片森林」。那个不一致长期没被发现，只因为当时几乎所有东西
     *    都恰好住在顶层；内容改成落进当天之后，「按 id 在 allBlocks 里找一个刚建的页」
     *    会**静默找不到**（页在库里，只是不在顶层）。
     * ⇒ 判据：注释说什么就做什么。这里用 `walkForest`，与其余读路径同一个入口。
     */
    allBlocks() {
      const out: {
        id: string
        text: string
        roles: string[]
        aliases: string[]
        lists: string[]
        display: string | null
        props: BlockProps | null
      }[] = []
      walkForest(deps.getWs().blocks, (b) => {
        out.push({
          id: b.id,
          text: plainText(b.content),
          roles: identityTags(b),
          // 地址与露面是两套语义，诊断面要能分别读（`roles` 只给外观认的身份种类）
          aliases: aliasesOf(b),
          lists: listsOf(b),
          display: prop<string>(b, DISPLAY_PROP) ?? null,
          // 值层的形状断言要读属性袋（多值是数组还是被压成字符串，只有它能证）
          props: b.props ?? null,
        })
      })
      return out
    },
    /** 字段定义（诊断面）：id ＝ propId、正文 ＝ label、谁声明了它 */
    propDefs() {
      const ws = deps.getWs()
      return allPropDefs(ws.blocks).map((d) => ({
        id: d.id,
        label: plainText(d.content),
        kind: propKindOf(d),
        declaredBy: allTags(ws.blocks).filter((t) => declaredFieldIds(t).includes(d.id)).map((t) => t.id),
      }))
    },
    /**
     * **子块行内属性的解析链诊断**：给定一个块，逐步回答「声明沿哪条链来」。
     * 透传（正文只有一枚引用）/标签链/父块声明，每一环的命中与否都在输出里。
     */
    childPropsDiag(blockId: string) {
      const kb = deps.kb
      const block = kb.get(blockId)
      if (!block) return { err: 'block not found' }
      const forest = kb.roots()
      const parent = kb.parentOf(blockId) ?? null
      const parentChain: unknown[] = []
      // 沿解析链走一遍（与 childDisplayPropsResolved 同序），每环记录命中
      let cur: Block | null | undefined = parent
      const seen = new Set<string>()
      const resolved: string[] = []
      let depth = 0
      while (cur && !seen.has(cur.id) && depth < 8) {
        seen.add(cur.id)
        depth += 1
        const own = childDisplayProps(cur)
        const passTarget = passThroughRefTarget(cur)
        const target = passTarget ? kb.get(passTarget) : undefined
        const override = refDisplayFollowOverride(cur)
        const sourcePolicy = refsInheritDisplay(target)
        const follow = refDisplayFollowsRef(cur, target)
        parentChain.push({
          at: depth,
          id: cur.id.slice(-6),
          text:
            (cur.content ?? [])
              .map((r) => (r.t === 'ref' ? '[[ref→' + String(r.to ?? '').slice(-6) + ']]' : r.t === 'text' ? r.v : ''))
              .join('')
              .slice(0, 20) || 'empty',
          ownDecl: own,
          viaPassThrough: passTarget !== null && follow,
          // 这一跳的策略来源：站点覆盖 > 源块默认 > true。停住时也分得清是谁停的
          ...(passTarget !== null
            ? {
                refPolicy: {
                  override: override === undefined ? 'follow-source' : override,
                  source: sourcePolicy,
                  effective: follow,
                },
              }
            : {}),
          ...(passTarget !== null && !follow
            ? { stoppedAt: override === false ? 'refDisplayFollowOff' : 'refDisplayInheritOff' }
            : {}),
        })
        for (const p of own) if (!resolved.includes(p)) resolved.push(p)
        for (const t of resolveTagIds(cur, tagsById(forest))) {
          const tagDecl = childDisplayProps(t)
          if (tagDecl.length) parentChain.push({ at: depth, viaTag: displayNameOf(t), ownDecl: tagDecl })
          for (const p of tagDecl) if (!resolved.includes(p)) resolved.push(p)
        }
        cur = nextTransparentRef(cur, kb, { seen, follow: refDisplayFollowsRef })
      }
      return {
        block: blockId.slice(-6),
        parent: parent ? parent.id.slice(-6) : null,
        parentChain,
        resolved,
        fieldsNow: kb.fieldsOf(blockId).map((r) => r.propId),
      }
    },
    /** 一个块的属性区（**派生**：声明 ∪ 自有；同一 propId 只一行） */
    fields(blockId: string) {
      const ws = deps.getWs()
      const b = findInForest(ws.blocks, blockId)
      if (!b) return []
      // 与属性面板同一口径（`kb.fieldsOf`：含父块/标签的 `_childProps` 声明链）——
      // 探针读到「另一个答案」比没有桥更糟
      return deps.kb.fieldsOf(b.id).map((r) => ({
        propId: r.propId,
        label: r.label,
        kind: r.kind,
        value: r.value ?? null,
        filled: r.filled,
        // 派生标记与目标：探针要能回答「这格是公式/汇总算的、时长还是裸数、分母是多少」，
        // 不然只能靠 DOM 文本反推（文本对了也分不清是哪个标记在起作用）
        format: r.format ?? null,
        duration: r.duration === true,
        unit: r.unit ?? null,
        formula: r.formula === true,
        rollup: r.rollup === true,
        target: r.target ?? null,
        sources: r.sources.map((s) => s.id),
        // `select` 的两格：探针要能回答「这个块此刻能选什么」，而不是靠 DOM 反推
        choices: (r.choices ?? []).map((c) => ({
          id: c.id,
          label: r.def ? choiceDisplayLabel(c, r.def) : '',
        })),
        currentChoiceLabel: r.currentChoiceLabel ?? null,
        currentChoiceDeleted: r.currentChoiceDeleted === true,
      }))
    },
    /** 直接上级／下级（诊断面；同一条边两个读法） */
    tagParents(tagId: string) {
      const b = findInForest(deps.getWs().blocks, tagId)
      return b ? parentsOf(b, buildAdjacency(deps.getWs().blocks)).map((x) => x.id) : []
    },
    tagChildren(tagId: string) {
      const b = findInForest(deps.getWs().blocks, tagId)
      return b ? childrenIn(b.id, buildAdjacency(deps.getWs().blocks)).map((x) => x.id) : []
    },
    /** 悬空上级（两种状态合并；`revivable` ＝ 在回收站里，**清不掉**） */
    tagDanglingParents(tagId: string) {
      const b = findInForest(deps.getWs().blocks, tagId)
      if (!b) return []
      const d = danglingOf(b, buildAdjacency(deps.getWs().blocks))
      return [...d.revivable, ...d.gone]
    },
    /** 悬空上级的两态（诊断面：回收站里的与真没了的必须分得开） */
    tagDanglingStates(tagId: string) {
      const b = findInForest(deps.getWs().blocks, tagId)
      return b ? danglingOf(b, buildAdjacency(deps.getWs().blocks)) : { revivable: [], gone: [] }
    },
    /** 成员（**含算作**：自己的成员 ∪ 后代标签的成员） */
    tagMembersDeep(tagId: string) {
      return [...membersOf(tagId, deps.getWs().blocks)]
    },
    /** 打了某个标签的块 id（标签的成员列表＝标签块的入向边） */
    tagMembers(tagId: string) {
      return [...tagMemberIds(tagId, deps.getWs().blocks)]
    },
    /** 删掉一枚行内原子（显式动作；那条边跟着没了） */
    removeAtom(runId: string) {
      mainEd.removeRun(runId)
    },
    blocks() {
      return flatten(mainEd.doc).map((b) => ({
        id: b.id,
        text: plainText(b.content),
        /**
         * 诊断面的字段名保持 `collapsed`（冒烟按它断言）；值来自**这一屏生效的**折叠表
         * （`foldStateOf`：聚焦根自己不折 —— 断言要看「屏幕上的样子」而不是落盘的那份）。
         */
        collapsed: foldStateOf(mainEd.doc)[b.id] === true,
        children: b.children.length,
        // 角色进诊断面（journal 行是只读日期，测试要能把它挑出来）
        roles: identityTags(b),
        // 标签归属也进诊断面：它是块级字段，DOM 里只剩渲染出来的 chip
        tags: tagIdsOf(b),
      }))
    },
    /**
     * 格式段（**派生视图**）：格式住在 run 上，这里把它投影回「块内 plain 区间」的形状，
     * 断言不需要认识 run。一段 ＝ 一个带该格式的 run 在块内的覆盖区间。
     */
    marks() {
      return markSegments(mainEd)
    },
    /**
     * 行内原子（**派生视图**）：从各块内容里枚举原子 run，标出它住的块与 plain 区间。
     * ⚠️ `label` 与 `state` 给的是**解析后的**结果（不是落盘的快照）：
     *   探针要能回答「现在显示的是什么」，否则断言就只是在复读过期的名字快照。
     */
    atoms() {
      return atomicRuns(mainEd).map((a) => {
        const run = a.run
        /**
         * `label` 与 `state` 都是**现算**的（不是落盘的快照）：
         * 引用要回答「目标现在叫什么、还在不在」，资产要回答「字节在不在、库里有没有」。
         * 探针读不到落盘的旧值，断言才不是「复读过期的真相」。
         */
        const v =
          run.t === 'ref'
            ? resolveRef((id) => mainEd.store.find(id), run)
            : run.t === 'asset'
              ? { label: run.label ?? run.asset.slice(0, 8), state: assetViewOf(run.asset).state }
              : run.t === 'math'
                ? { label: run.tex, state: 'resolved' as const }
                : run.t === 'card'
                  ? { label: CARD_ARROW[run.dir], state: 'resolved' as const }
                : { label: run.v, state: 'resolved' as const }
        return {
          id: run.id,
          kind: run.t === 'ref' ? refRunKind(run) : run.t,
          label: v.label,
          rawLabel: run.t === 'ref' ? run.label ?? '' : run.t === 'asset' ? run.label ?? '' : '',
          blockId: a.blockId,
          start: a.start,
          end: a.end,
          state: v.state,
          ...(run.t === 'asset' ? { asset: run.asset } : {}),
          target: run.t === 'ref' && run.to ? { kind: 'page', id: run.to } : null,
        }
      })
    },
    shortId: (id: string) => shortId(id),
    ctxKeys: () => uiCtx(),
    pages: () => app.listPages(),
    invoke: (name: string, args: Record<string, unknown> = {}, via = 'api') => registry.invoke(name, args, via, uiCtx()),
    commandLog: () => registry.log.map((l) => l.name),
    quiet: (v: boolean) => {
      deps.setQuiet(v)
    },
    setTheme: (mode: ThemeMode) => {
      prefs().theme = mode
      applyChrome()
      chrome.renderDebugState()
      scheduleDeviceSave()
      scheduleBadge()
    },
    loadState: (s: FixtureName) => registry.invoke('dev.fixture/load', { state: s }, 'api'),
    focusBlock: (blockId: string, off = 0) => {
      deps.setEd(mainEd)
      /**
       * **换块聚焦是一次编辑边界**（先交上一块再落光标）。
       * `placeCaret` 只是把插入点挪过去，不会替你结束上一块的那个编辑期——
       * 少这一步，「敲完字直接点另一块」那个边界就永远不来了。
       */
      const prev = mainEd.sel?.aBlock ?? mainEd.caretBlock()
      if (prev && prev !== blockId) mainEd.commitEdit(prev)
      mainEd.focusSelf()
      mainEd.focusAt(blockId, off)
    },
    /**
     * 把焦点给编辑器：有模型选区就还原它，没有就落到第一个可编辑行。
     *
     * ⚠️ **先 focus 再 placeCaret**：`focus()` 在「此前没有焦点」时会把光标重置到容器开头
     *    （Contenteditable 默认行为）——不补一次 placeCaret，光标会停在只读的日期行上，
     *    连带把 ⌘A 的全选范围也缩到那一行。
     * ⚠️ 冷启动**不**走这里：打开 app 时没有任何块处于聚焦态；这是一个显式动作的入口。
     */
    focus: () => {
      deps.setEd(mainEd)
      const keep = mainEd.sel
      if (keep) {
        mainEd.focusSelf()
        mainEd.focusAt(keep.aBlock, keep.aOff)
        if (mainEd.caretInWritableTx()) return
      }
      mainEd.focusFirstWritable()
    },
    openPalette: () => registry.invoke('core.command-palette/show', {}, 'api'),
    openBlockMenu: (blockId: string) => {
      const el = deps.getEd().blockEl(blockId)
      showMenu({ kind: 'menu', prefix: 'block/', anchor: el?.getBoundingClientRect() ?? null, width: BLOCK_MENU_WIDTH, ctx: uiCtx() })
    },
    openSlash: () => showMenu({ kind: 'slash', anchor: deps.getEd().caretRect(), query: '' }),
    themeMode: () => prefs().theme,
    resolvedTheme: () => resolvedTheme(),
    openPanel: (kind: PanelKind) => openDrawerFor(kind),
    setVirtualize: (on: boolean, radius = 12) => app.setVirtualize(on, radius),
    badgePanel: (open: boolean) => {
      // 角标的开合是**设备状态**（下次冷启动按它恢复），不是库的内容
      prefs().badgeOpen = open
      badge.toggle(open)
      scheduleDeviceSave()
    },
    /**
     * 自检用：清掉落盘的那一份（**只清存储，不动当前内存库**）。
     * 演示状态切换不再调它：`loadState` 换库后会经由 `scheduleSave` 覆盖写，
     * 「先清后写」在异步批次下会多一次无谓的写序（曾是同步全量 save 时代的口径）。
     */
    clearStorage: () => void store?.clear(),
    /**
     * 自检用：**最近一次事务**产出的 op（诊断面板不用它，只为「一次动作几条 op」留证据）。
     * 只读副本：调用方改数组不该影响这里记着的那一份。
     *
     * ⚠️ op 里的位置是**前兄弟 id**（`prev`），不是下标。断言要看「落在第几位」时，
     * 用下面 `lastOpPositions()` 的**派生**位置——把 `prev` 换算成下标是读侧的事，
     * 绝不能把它塞回 op 形状里（那会让「op 记什么」有两个答案）。
     */
    lastOps: () => getLastOps(),
    /**
     * **性能基线读数**（诊断探针用）：树读路径、行投影、窗口化、store 的计数器。
     *
     * 计数自进程启动累计；探针在动作前后各读一次再相减。这里只做快照，
     * 不在产品路径上读这些数。
     */
    perf: () => ({
      tree: { ...treeProbe },
      editor: { ...mainEd.perfProbe },
      render: { ...mainEd.render.probe },
      store: { ...mainEd.store.probe },
      nav: { ...deps.navProbe, samples: [...deps.navProbe.samples] },
      revision: mainEd.store.revision,
      flattenStacks: [...treeProbe.flattenStacks],
    }),
    /** 记录接下来 N 次 `flatten` 的调用栈（诊断探针用来定「这 28 遍是谁走的」） */
    perfCaptureFlatten: (n = 20) => {
      treeProbe.flattenStacks.length = 0
      treeProbe.captureFlatten = n
    },
    /** 清零上面那组计数器（探针在每个测量段开始时调） */
    perfReset: () => {
      treeProbe.flattenCalls = 0
      treeProbe.visibleRowsCalls = 0
      treeProbe.locateCalls = 0
      treeProbe.pathToCalls = 0
      treeProbe.captureFlatten = 0
      treeProbe.flattenStacks.length = 0
      for (const k of Object.keys(mainEd.perfProbe) as (keyof typeof mainEd.perfProbe)[]) mainEd.perfProbe[k] = 0
      for (const k of Object.keys(mainEd.render.probe) as (keyof typeof mainEd.render.probe)[]) mainEd.render.probe[k] = 0
      mainEd.store.probe.rebuildCount = 0
      mainEd.store.probe.notifyCount = 0
      deps.navProbe.openCalls = 0
      deps.navProbe.loadAttempts = 0
      deps.navProbe.failures = 0
      deps.navProbe.openMs = 0
      deps.navProbe.openCount = 0
      deps.navProbe.samples.length = 0
    },
    /**
     * 自检用：把最近一次事务的 op 位置**派生**成下标（`prev` 现在排在兄弟列表第几位）。
     *
     * 为什么要派生而不是让 op 存下标：op 是**持久化历史**，下标只对「那一刻的列表」有意义
     * （同一个下标在短列表上落到别处且不报错）。读侧换算不产生第二份真相。
     * `-1` ＝ 前兄弟已经不在可见树里（悬空锚点）。
     */
    lastOpPositions: () =>
      getLastOps().map((op) => {
        if (op.e !== 'block' || op.op !== 'upsert') return -1
        const { parent, prev } = op.value
        if (parent === undefined && prev === undefined) return -1
        const parentBlock = parent ? findInForest(deps.getWs().blocks, parent) : null
        const list = parent ? (parentBlock?.children ?? []) : deps.getWs().blocks
        if (prev === null) return 0
        if (typeof prev !== 'string') return -1
        const i = list.findIndex((b) => b.id === prev)
        return i < 0 ? -1 : i + 1
      }),
    /**
     * 自检用：**让读数层读一个 `.tx`**（DOM → run 序列）。
     *
     * 为什么要开这个口子：「标签 chip 不进正文」这类契约，落点是 `view/dom-text.ts`
     * 的 `readRuns`。而 chip 所在的 `.tx` 不可编辑，任何「打字再看 content」的测法都
     * **走不到**那条路（实测：删掉读数分支，断言照样绿）——只有直接调读数层才验得到。
     */
    readRuns: (tx: HTMLElement) => {
      const blk = tx.closest<HTMLElement>('.blk')
      const id = blk?.dataset.blockId
      const prev = id ? (findInForest(deps.getWs().blocks, id)?.content ?? []) : []
      return readRuns(tx, prev)
    },
    __editor: mainEd,
    /** 当前活动编辑器（键位/命令认的那一台）；测试面用它读里层编辑器的组合态 */
    activeEditor: () => deps.getEd(),
    /** 搜索状态与查询（自检用；产品路径是 ⌘K 浮层） */
    search: {
      status: () => deps.getSearch?.()?.status() ?? 'pending',
      mode: () => deps.getSearch?.()?.mode() ?? 'scan',
      query: (text: string, limit = 20) => deps.getSearch?.()?.query(text, limit) ?? Promise.resolve({ hits: [], mode: 'scan' }),
      rebuild: () => deps.getSearch?.()?.rebuild() ?? Promise.resolve(),
    },
    /**
     * 搜索面生命周期自检：紧凑 / tab 两轮「挂 → 卸 → 再挂」。
     * 没接依赖就回 `null`（不是所有装配都会给这一份）。
     */
    searchFaceCycle: async (term: string) => {
      const build = deps.searchFaceDeps
      if (!build) return null
      const compact = await cycleSearchFace(build, true, term)
      const tab = await cycleSearchFace(build, false, term)
      return { compact, tab }
    },
    /** 搜索面失败态自检：报错在框下、结果列表不冒充空结果（见 `probeSearchFailure`） */
    searchFaceFailure: async () => {
      const build = deps.searchFaceDeps
      if (!build) return null
      return probeSearchFailure(build)
    },
    __registry: registry,
    __layers: layers,
    /**
     * **带外改动**（只在测试面）：把森林改成你给的样子，然后照常宣布一次。
     *
     * 为什么需要它：有些状态**没有生产入口**——例如「真删」（块从森林里消失，
     * 而不是进回收站）。回收站的「悬空两态」要靠它区分；而那条断言验的是
     * **读路径怎么判**，不是删除命令本身。
     *
     * ⚠️ 它不是第二条写路径：它不产 op、不落盘，且**只在 `DEV_SURFACE` 下存在**。
     *    用它改完必须**立刻**断言，不能拿来模拟「用户做了一件事」。
     */
    forceForest: (mutate: (forest: Block[]) => void) => {
      mutate(mainEd.store.blocks)
      // 森林被整体换掉 ⇒ 走 `reset` 的同一条语义（整库重建索引＋全量通知）。
      // 之前走 `apply([], 'diagnostics')`：零 op 通知被订阅者当「没变化」——
      // 行内视图宿主（表格/卡片身体）不重画，规模断言量到旧的那一份。
      mainEd.store.reset(mainEd.store.blocks)
    },
    ocrTest: deps.ocrTest ?? null,
  } : undefined

  // ⚠️ 只在测试面挂上去：诊断口能直接调 `invoke`（含换库、清存储），
  //    接上真库之后留在产品构建里＝把「一键清掉真实数据」放在用户的 F12 里。
  if (api) window.__qua = api

  return { domStats, api }
}

type QuaApi = ReturnType<typeof setupDiagnostics>['api']

declare global {
  interface Window {
    /** 只在测试面存在（`DEV_SURFACE`）；产品构建里这个键根本不会被赋值 */
    __qua: QuaApi
  }
}
