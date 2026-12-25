/**
 * chrome 装配：主题档位（含系统外观监听）、chrome 组件、诊断角标。
 *
 * 主题只记账不变色：颜色由 CSS 的 `@media (prefers-color-scheme: dark)` ＋
 * `light-dark()` 决定，JS 这边一行切类都不做。
 */
import { darkQuery, resolveTheme } from '../../core/infra/theme.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import { syncWhen, type SyncIndicatorState } from '../../core/sync/sync-status.ts'
import type { MenuOpts, Row } from '../../ui/overlay/layers.ts'
import type { CtxKeys } from '../../core/index.ts'
import { flatten } from '../../core/index.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { Prefs, Workspace } from '../../core/infra/workspace.ts'
import { isMarkable } from '../../core/model/runs.ts'
import { createBadge, type BadgeSnapshot } from '../../ui/chrome/badge.ts'
import { createChrome } from '../../ui/chrome/chrome.ts'
import { applyDockVisibility, applyDockWidth } from '../../ui/dock/dock.ts'
import { withDockMotion } from '../../ui/dock/dock-motion.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { ThemeAppearance } from '../../core/theme/api.ts'

export type ChromeDeps = {
  prefs: () => Prefs
  /** 当前生效主题（档位/OS + 用户选择 + 预览解析后的结果；只含 id/变体/定义，不直接碰 DOM） */
  themeAppearance: () => ThemeAppearance
  /** 把生效主题落到 DOM：写 `data-theme-preset`/`data-theme-resolved`、注入用户 CSS、起停 JS 沙箱 */
  applyThemeAppearance: (appearance: ThemeAppearance) => void
  /** 启动读盘的异常提示（没有异常为 null）；有则挂成常驻告警 */
  bootNotice: string | null
  bootReadOnly: boolean
  shortId: (id: string) => string
  uiCtx: () => CtxKeys
  getActiveBlock: () => import('../../core/index.ts').Block
  getPageTitle: (p: import('../../core/index.ts').Block) => string
  $: <T extends HTMLElement>(id: string) => T
  /** 换库会整体替换 `ws`，不能传值 */
  getWs: () => Workspace
  /** 角标启动时编辑器尚未装配；诊断快照只在装配完成后被调 */
  getMainEd: () => BlockEditor
  getRegistry: () => Registry
  /** 点面包屑：落点由唯一路由分流（普通＝返回；Shift＝右槽；⌘/Ctrl＝新 tab） */
  openBlock: (blockId: string, place: import('../../core/index.ts').OpenAction) => void
  /** 点面包屑分隔符：展开前一块的直接子块（与行首上下文同一颗 `›` 同一个口） */
  /** 资料库的文档：下面装了东西的画成文件夹（见 ChromeHandlers） */
  libraryIcon?: (id: string) => string | undefined
  openCrumbSiblings?: (parentId: string, nextId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /**
   * 这一侧槽**此刻**看得见吗（档位轴的 overlay 判据，纯判据在 core）。
   * 槽的开关与宽度都按它画——档位强制收起的槽，prefs 里仍是开着的也不能露面。
   */
  axisSlotOpen: (side: 'left' | 'right') => boolean
  /** DOM 统计（证据源在诊断分片；它晚于本节装配，现取） */
  getDomStats: () => { blocks: number; domBlocks: number; domNodes: number }
  /** OCR 队列读数（桌面才有；web 没有 OCR ⇒ `null`） */
  getOcrStats: () => { queued: number; done: number; failed: number } | null
  /** 顶栏同步指示器：状态 ＋ 浮层要读的几格（同一份运行态） */
  syncChrome: () => SyncChromeFacts
  /** 浮层里的「立即同步」：装配层起一次同步并刷新状态 */
  onSyncNow: () => void
  /** 浮层里的「同步设置」：落设置·连接页 */
  onOpenSyncSettings: () => void
  /** 浮层原语（与菜单同一份 `Layers`） */
  openMenu: (o: MenuOpts) => void
}

/** 顶栏同步指示器要的一屏事实（纯状态 ＋ 浮层三行） */
export interface SyncChromeFacts {
  state: SyncIndicatorState
  /** 上次同步时刻；`null` ＝ 从没同步过 */
  lastSyncAt: number | null
  /** 上次同步失败的原因；`null` ＝ 没有失败 */
  failure: string | null
  /** 未就绪时「下一步做什么」（字典键）；就绪为 null */
  hint: string | null
}

export function setupChrome(deps: ChromeDeps) {
  const { prefs, shortId, uiCtx } = deps

  /* ------------------------------------------------------------ 主题档位 */

  /** 系统外观：只用来**记账与诊断**，颜色本身由 CSS 决定 —— 不做 JS 切类 */
  const resolvedTheme = (): 'light' | 'dark' => resolveTheme(prefs().theme, darkQuery.matches)
  /** 系统「减少动态效果」：开启时强制按克制档呈现（设置里的动效档位不改写，只不生效） */
  const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  /** 启动完成前不碰 DOM 诊断（`ed` 还没建好） */
  let booted = false

  // **监听系统外观**：跟随系统档要按 OS 亮暗换亮/暗槽的主题（可能换 preset、注入的 CSS
  // 与 JS 沙箱）——只写数据属性/替换样式，不做 class 切换；同时刷新诊断与按钮文案。
  darkQuery.addEventListener('change', () => {
    applyChrome()
    chrome.renderDebugState()
    if (booted) scheduleBadge()
  })
  reduceQuery.addEventListener('change', () => applyChrome())

  /* ------------------------------------------------------------ 渲染 */

  /**
   * 把偏好写进 `body[data-*]`：主题档位、三槽开关。
   *
   * ⚠️ 这里**只写属性，不改 DOM 形状**（门禁 5：换肤前后 `data-depth` 序列一致）。
   * ⚠️ `data-theme` 记的是**档位**（system/light/dark），不是解析后的亮暗 —— 颜色由 CSS 取。
   * ⚠️ **不再有 `data-skin`**：内建只有一种样式，观感调 token 即可。
   */
  function applyChrome(): void {
    const theme = prefs().theme
    const appearance = deps.themeAppearance()
    const themeChanged = document.body.dataset.theme !== theme
    const writeTheme = (): void => {
      // 值没变就不写：同值写入照样惊动监听者（桌面壳据此重读一次整页颜色）
      const next = {
        theme,
        themeMode: theme,
        themePreset: appearance.themeId,
        themeResolved: appearance.variant,
        motion: reduceQuery.matches ? 'low' : prefs().motion,
      }
      for (const [k, v] of Object.entries(next)) if (document.body.dataset[k] !== v) document.body.dataset[k] = v
      deps.applyThemeAppearance(appearance)
    }
    // 换肤走 View Transitions 交叉溶解：整屏瞬间换色读作闪烁；老环境与
    // 减动效偏好都自动降级成直接写属性（这正是默认路径，不写兼容分支）。
    if (themeChanged && booted && typeof document.startViewTransition === 'function'
      && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // 连着切两次时前一次溶解会被跳过并拒绝：颜色已经写上了，不是错误
      const vt = document.startViewTransition(writeTheme)
      vt.ready.catch(() => {})
      vt.finished.catch(() => {})
    } else {
      writeTheme()
    }
    applyDocks()
  }

  /** 两侧槽的开合与宽度（窗口缩放只需要这一半，主题与视口宽度无关） */
  function applyDocks(): void {
    const open = { left: deps.axisSlotOpen('left'), right: deps.axisSlotOpen('right') }
    const appEl = deps.$('app')
    withDockMotion(booted, open, () => {
      applyDockVisibility(open)
      applyDockWidth(appEl, 'left', prefs().dock.left.width, open.left)
      applyDockWidth(appEl, 'right', prefs().dock.right.width, open.right)
    })
  }

  /**
   * 读一个 CSS 长度 token（`180px` → 180）。
   *
   * 回退值是**数字**而不是 `'180px'` 字面量（TS 里拼 px 会被门禁拦）；
   * 它只在样式没加载到（测试夹具/首帧）时兜底，正常路径永远读 token。
   */
  function cssLength(name: string, fallback: number): number {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    const n = Number.parseFloat(raw)
    return Number.isFinite(n) ? n : fallback
  }

  /** 槽宽下限：token `--ui-dock-min` */
  const dockMinWidth = (): number => cssLength('--ui-dock-min', 180)

  /** 没拖过时的默认宽（与 CSS 的 `--ui-dock-w-*` 同源） */
  const dockDefaultWidth = (side: 'left' | 'right'): number =>
    cssLength(`--ui-dock-w-${side}`, side === 'left' ? 236 : 360)

  /**
   * 另一侧**当前占的宽度**：关着的槽不占列（与 CSS 的列宽归零一致）。
   * 拖这一侧时要把它扣掉，否则两边都拖宽会把中心槽挤到 0。
   */
  function dockOtherWidth(side: 'left' | 'right'): number {
    const other = side === 'left' ? 'right' : 'left'
    const p = prefs().dock[other]
    if (!p.open) return 0
    return typeof p.width === 'number' ? p.width : dockDefaultWidth(other)
  }

  /** 槽宽上限：中心槽至少留 `--ui-center-min`。 */
  function dockMaxWidth(side: 'left' | 'right'): number {
    const min = dockMinWidth()
    const center = cssLength('--ui-center-min', 480)
    return Math.max(min, window.innerWidth - dockOtherWidth(side) - center)
  }

  // 视口跨过压缩区（839/840）时，inline 宽度要跟着交回 CSS / 重新写回
  window.addEventListener('resize', () => applyDocks())

  /* ------------------------------------------------------------ 贯通顶栏 */

  /** 顶栏只有窗口级 aria 标签；固定按钮已全部退出，入口都在用户可排的入口条里 */
  deps.$('topbar').setAttribute('aria-label', t('ui.topbar.label'))

  /* ------------------------------------------------------------ chrome 组件 */

  /**
   * 中心槽的 chrome（面包屑、空态提示、编辑器挂载点）。
   * ⚠️ **组件自持 DOM**：装配入口里不再出现那些元素的 `getElementById`。
   * ⚠️ 调试开关（皮肤/明暗）仍不常驻：它们挪进调试菜单，顶栏只放窗口级控件。
   */
  const chrome = createChrome({
    // 面包屑一格 ＝「回到这个祖先」：普通＝返回上次位置；Shift＝右槽；⌘/Ctrl＝新 tab
    onCrumb: (blockId, place) => deps.openBlock(blockId, place),
    ...(deps.openCrumbSiblings ? { onCrumbSiblings: deps.openCrumbSiblings } : {}),
    ...(deps.libraryIcon ? { libraryIcon: deps.libraryIcon } : {}),
  })

  const editorEl = chrome.editorEl

  // 只读还在生效，不许关掉；只是告知一声的可以关
  if (deps.bootNotice) chrome.showNotice(deps.bootNotice, deps.bootReadOnly ? undefined : () => chrome.showNotice(null))

  /* ------------------------------------------------------------ 角标（诊断面） */

  const badge = createBadge({
    shortId,
    /**
     * 角标本体的读数：只取七格。整库 `JSON.stringify`、格式/原子计数与上下文键
     * 都在下面的 `snapshot` 里——那些只在诊断面板展开时需要。
     */
    summary: () => {
      const mainEd = deps.getMainEd()
      return {
        ...deps.getDomStats(),
        mounted: mainEd.mounted.size,
        virtualize: mainEd.virtualize,
        theme: prefs().theme,
        composing: mainEd.probe.isComposing,
      }
    },
    snapshot: (): BadgeSnapshot => {
      const page = deps.getActiveBlock()
      const mainEd = deps.getMainEd()
      const ws = deps.getWs()
      return {
        ...deps.getDomStats(),
        mounted: mainEd.mounted.size,
        virtualize: mainEd.virtualize,
        radius: mainEd.radius,
        theme: prefs().theme,
        composing: mainEd.probe.isComposing,
        compositionSeq: mainEd.probe.compositionSeq,
        selection: mainEd.sel,
        blockSelection: mainEd.bsel.hasBlockSelection(),
        blockSelectionCount: mainEd.bsel.blockSelectionCount(),
        // 行内内容住块上：角标给两个派生计数（带格式的 run 数／原子 run 数；整片森林口径）
        marks: flatten({ roots: mainEd.store.blocks }).reduce((n, b) => n + b.content.filter((r) => isMarkable(r) && r.marks && Object.keys(r.marks).length > 0).length, 0),
        atoms: flatten({ roots: mainEd.store.blocks }).reduce((n, b) => n + b.content.filter((r) => r.t !== 'text').length, 0),
        undoDepth: mainEd.undo.depth(),
        redoDepth: mainEd.undo.redoDepth(),
        lastCommand: deps.getRegistry().last,
        pageTitle: deps.getPageTitle(page),
        pageCount: ws.blocks.length,
        storageKB: JSON.stringify(ws).length / 1024,
        savedAt: ws.savedAt,
        ctx: uiCtx(),
        keyTrace: mainEd.probe.keyTrace,
        ocr: deps.getOcrStats(),
      }
    },
  })

  const scheduleBadge = badge.schedule

  /* ------------------------------------------------------------ 同步指示器 */

  /**
   * **顶栏的同步状态**：一个图标＋状态色，点开是「上次同步／立即同步／同步设置」。
   *
   * 它只回答「现在同步得怎么样」；配置在设置·连接页，浮层里不重复一份表单——
   * 需要配置时给一条入口，不在两处各养一套解锁/生成钥匙的控件。
   */
  const SYNC_ICONS: Record<SyncIndicatorState['tone'], { icon: string; fallback: IconName }> = {
    syncing: { icon: 'lucide:refresh-cw', fallback: 'refresh-cw' },
    ok: { icon: 'lucide:cloud-check', fallback: 'cloud-check' },
    idle: { icon: 'lucide:cloud', fallback: 'cloud' },
    locked: { icon: 'lucide:lock', fallback: 'lock' },
    warning: { icon: 'lucide:cloud-alert', fallback: 'cloud-alert' },
    error: { icon: 'lucide:circle-alert', fallback: 'circle-alert' },
  }
  const syncEl = deps.$<HTMLButtonElement>('topbar-sync')

  const paintSync = (): void => {
    const st = deps.syncChrome().state
    syncEl.hidden = !st.visible
    if (!st.visible) return
    const spec = SYNC_ICONS[st.tone]
    renderIcon(syncEl, spec.icon, spec.fallback)
    syncEl.dataset.tone = st.tone
    syncEl.dataset.tip = t(st.label)
    syncEl.setAttribute('aria-label', t(st.label))
  }

  syncEl.addEventListener('click', () => {
    const facts = deps.syncChrome()
    if (!facts.state.visible) return
    const rows: Row[] = []
    if (facts.lastSyncAt === null) {
      rows.push({ id: 'last', label: t('ui.sync.never'), disabled: true })
    } else {
      const when = syncWhen(facts.lastSyncAt, Date.now())
      rows.push({ id: 'last', label: t('ui.sync.lastAt', { when: t(when.key, when.args) }), disabled: true })
    }
    if (facts.failure) {
      rows.push({ id: 'failure', label: t('ui.sync.failed', { reason: facts.failure }), disabled: true })
    }
    if (facts.hint) rows.push({ id: 'hint', label: facts.hint, disabled: true })
    rows.push({ id: 'sync', label: t('ui.sync.syncNow'), disabled: !facts.state.canSync })
    rows.push({ id: 'settings', label: t('ui.sync.popover.settings') })
    deps.openMenu({
      rows,
      anchor: syncEl.getBoundingClientRect(),
      width: 280,
      searchable: false,
      trigger: syncEl,
      onPick: (row) => {
        if (row.id === 'sync') deps.onSyncNow()
        else if (row.id === 'settings') deps.onOpenSyncSettings()
      },
    })
  })

  return {
    chrome,
    editorEl,
    applyChrome,
    /** 同步状态变了（启动问完、动作之后、窗口回焦）：重画顶栏那颗 */
    paintSync,
    resolvedTheme,
    dockMinWidth,
    dockMaxWidth,
    badge,
    scheduleBadge,
    /** 首屏装配完成：之后系统外观变化才联动角标 */
    markBooted: () => {
      booted = true
    },
  }
}

