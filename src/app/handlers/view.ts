/**
 * 视图 / 浮层 / 诊断 handler：皮肤三档、槽开关、虚拟化、菜单与面板。
 *
 * 这里只表达意图——真正换 token、开浮层、画面板都由门面交装配层落地。
 */
import { t } from '../../core/infra/msg.ts'
import type { Anchor, Handler } from '../../core/infra/ports.ts'
import { isSettingsSection } from '../../core/views/surface.ts'
import { BLOCK_MENU_WIDTH } from '../../ui/overlay/layers.ts'
import { curBlock, S, idsOfThisCall } from './shared.ts'

export const VIEW_HANDLERS: Record<string, Handler> = {
  /* ---- zoom ---- */
  'core.block/focus-block': (a, app) => {
    // 缺省目标是**光标所在块**（块菜单就是这么调的：它不传 args）
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : app.ed.caretBlock()
    if (!id) return false
    // `newTab` 来自修饰键点击（⌘+click）：开一张新 tab，不换当前 tab 的落点
    if (a.newTab === true) return app.openInNewTab(id, a.feed === true)
    // `feed` 只来自历史回放：普通块标/面包屑/引用点击不带它，一律单块聚焦
    // `restore` 只来自面包屑/历史这类「返回」入口：用这个视图最后一次的位置
    app.zoomTo(id, a.feed === true, a.restore === true ? 'saved' : undefined)
    return true
  },
  'core.ref/open-selected': (a, app) => {
    const hit = app.ed.tagNav.selectedTarget()
    if (!hit) return false
    const place = a.newTab === true ? 'tab' : 'center'
    const target = hit.to && app.ed.store.find(hit.to) ? hit.to : undefined
    if (target) {
      app.ed.commitLeavingLine()
      app.openBlock(target, place)
      return true
    }
    if (hit.kind === 'atom' && hit.date) {
      app.ed.commitLeavingLine()
      app.openJournal(hit.date, place)
      return true
    }
    // 悬空引用仍处于原子选中态：吞掉打开键，避免 Enter 拆块或 Space 敲入空格
    return true
  },
  'core.block/zoom-out': (_a, app) => {
    app.zoomOut()
    return true
  },
  // 默认左键仍是「打开目标本身」；这条是显式的上下文导航，落点与定位都归门面
  'core.block/open-parent': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : app.ed.caretBlock()
    if (!id) return false
    return app.openParent(id)
  },
  /* ---- tab ---- */
  'core.tab/new': (_a, app) => app.newTab(),
  'core.tab/close': (a, app) => app.closeTab(typeof a.tabId === 'string' && a.tabId !== '' ? a.tabId : undefined),
  'core.tab/next': (_a, app) => app.nextTab(),
  'core.tab/prev': (_a, app) => app.prevTab(),
  // 批量关闭的锚缺省是当前页签（命令面板不带参也能用；页签菜单带被右键的那张）
  'core.tab/close-others': (a, app) => app.closeOtherTabs(typeof a.tabId === 'string' && a.tabId !== '' ? a.tabId : undefined),
  'core.tab/close-all': (_a, app) => app.closeAllTabs(),
  'core.tab/close-left': (a, app) => app.closeLeftTabs(typeof a.tabId === 'string' && a.tabId !== '' ? a.tabId : undefined),
  'core.tab/close-right': (a, app) => app.closeRightTabs(typeof a.tabId === 'string' && a.tabId !== '' ? a.tabId : undefined),
  'core.split/right': (_a, app) => app.splitWith('right'),
  'core.split/down': (_a, app) => app.splitWith('bottom'),
  'core.split/close': (_a, app) => app.closeSplitPane(),
  'core.split/only': (_a, app) => app.onlySplitPane(),
  'core.split/focus-next': (_a, app) => app.focusNextPane(),
  'core.split/place': (a, app) => {
    const side = a.side
    if (side !== 'left' && side !== 'right' && side !== 'top' && side !== 'bottom') return false
    return typeof a.tabId === 'string' && a.tabId !== '' && app.splitPlace(a.tabId, side)
  },
  'core.tab/reopen-closed': (a, app) => app.reopenClosedTab(typeof a.key === 'string' && a.key !== '' ? a.key : undefined),
  'core.tab/recently-closed': (a, app) => app.showClosedTabs(a.anchor as Anchor | undefined),
  'core.tab/toggle-vertical': (_a, app) => app.toggleVerticalTabs(),
  'core.tab/toggle-rail': (_a, app) => app.toggleTabRail(),
  'core.tab/toggle-pin': (a, app) => app.togglePinTab(typeof a.tabId === 'string' && a.tabId !== '' ? a.tabId : undefined),
  'core.tab/rename': (a, app) =>
    app.renameTab(typeof a.tabId === 'string' && a.tabId !== '' ? a.tabId : undefined, typeof a.title === 'string' ? a.title : ''),
  // 阅读面：目标缺省＝光标所在块（块菜单/命令面板可能不带 id）
  'core.reader/open': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : (app.ed.caretBlock() ?? '')
    return id !== '' && app.openReader(id)
  },
  'core.reader/close': (_a, app) => app.closeReader(),
  'core.player/open': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : (app.ed.caretBlock() ?? '')
    return id !== '' && app.openPlayer(id, typeof a.at === 'number' ? a.at : undefined)
  },
  'core.player/close': (_a, app) => app.closePlayer(),
  'core.reader/cancel-region': (_a, app) => app.cancelReaderRegion(),
  'core.reader/dock-book': (_a, app) => app.openReaderInDock(),
  // 系统面（派生/工具面）：在当前页签导航过去；id 归两张目录守卫，不认识的在这里挡下
  'core.surface/open': (a, app) => {
    const id = typeof a.id === 'string' ? a.id : ''
    if (!id) return false
    return app.openSurface({ kind: a.kind === 'utility' ? 'utility' : 'derived', id })
  },
  // 设置：工具面直开（⌘, 与命令面板共用这一条；目录守卫在 openSurface 里）
  // 带 section 的入口（同步）在下一行：同一个面，不同页
  'core.note/quick': (_a, app) => app.openQuickNote(),
  'core.settings/shortcuts': (_a, app) => app.openSurface({ kind: 'utility', id: 'settings' }, { section: 'keys', keysQuery: '' }),
  'core.settings/open': (a, app) =>
    app.openSurface(
      { kind: 'utility', id: 'settings' },
      isSettingsSection(a.section)
        ? {
            section: a.section,
            // 深链意图（自动化卡键位格）：查询词＋目标行原样往下带，落页那一刻由设置面消费
            ...(typeof a.keysQuery === 'string' && a.keysQuery !== '' ? { keysQuery: a.keysQuery } : {}),
            ...(typeof a.keysActionId === 'string' && a.keysActionId !== '' ? { keysActionId: a.keysActionId } : {}),
          }
        : undefined,
    ),
  'core.sync/open': (_a, app) => app.openSurface({ kind: 'utility', id: 'settings' }, { section: 'sync' }),
  // 调试菜单那一行与顶栏红点、设置·关于共用主进程同一次检查
  'core/updates/check': (_a, app) => app.checkUpdates(),
  /**
   * 移动到…：先选块（光标 / 选区），再弹目标选择器。
   *
   * 块选区有多个块时**只搬第一个**（v1）：多块跨父搬运要处理「同一棵子树里的多块」
   * 与「搬完顺序」两件事，那是拖拽版一起做的事（`待办-拖拽一条缝.md`）。
   * 现在不静默搬一半——明确只搬光标那一块。
   */
  'core.block/move-to': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : (app.ed.caretBlock() ?? '')
    if (!id) return false
    /**
     * 带 `targetId` ＝ **直接点名目标**（脚本、将来的拖拽版、以及验收都走这条）；
     * 不带 ＝ 弹选择器让用户挑。两条最终落到同一个 `moveBlockTo`，
     * 所以「怎么选目标」不影响「怎么搬」。
     */
    const target = typeof a.targetId === 'string' ? a.targetId : ''
    if (target !== '') {
      app.moveBlockTo(id, target)
      return true
    }
    app.showMovePicker(id)
    return true
  },
  /**
   * 看属性：打开属性抽屉（钉在这一块上的任务面）。
   *
   * ⚠️ **不动槽、不换中心**：显式入口的落点是抽屉，不是右槽——能力不依赖
   *    任何面板是否在场。侧槽开关只归 `core.dock/*`（zoom 之后 `dock.right.open`
   *    一字不变，这条分界由 T1b 钉住；「看属性」同样不碰它）。
   */
  'core.block/inspect': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : app.ed.caretBlock()
    if (!id) return false
    // 块下属性行点的是**某一项**：带上 propId，抽屉直接聚焦那一栏
    const propId = typeof a.propId === 'string' && a.propId !== '' ? a.propId : undefined
    app.openPropertiesDrawer(id, propId)
    return true
  },

  /* ---- 视图 ---- */
  'core.view/toggle-theme': (_a, app) => {
    app.toggleTheme()
    return true
  },
  'core.view/set-theme': (a, app) => {
    app.setTheme(S(a.mode, 'system'))
    return true
  },
  'core.view/set-theme-preset': (a, app) => {
    app.setThemePreset(S(a.variant, 'light'), S(a.themeId, ''))
    return true
  },
  'core.view/set-locale': (a, app) => {
    app.setLocale(S(a.locale, 'zh'))
    return true
  },
  'core.view/set-props-density': (a, app) => {
    app.setPropsDensity(S(a.density, 'summary'))
    return true
  },
  'core.view/set-props-line-mode': (a, app) => {
    const blockId = S(a.blockId)
    if (!blockId) return false
    app.setPropsLineMode(blockId, S(a.mode, ''))
    return true
  },
  'core.doctree/show': (_a, app) => app.showDocTree(),
  'core.longlib/open': (_a, app) => app.showLongLibrary(),
  'core.doctree/collect': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    return ids !== null && app.collectToDocTree(ids)
  },
  'core.doctree/add-page': (_a, app) => app.collectToDocTree([app.activePageId()]),
  'core.doctree/locate': (_a, app) => app.locateInDocTree(),
  'core.dock/toggle-left': (_a, app) => {
    app.toggleDock('left')
    return true
  },
  'core.dock/toggle-right': (_a, app) => {
    app.toggleDock('right')
    return true
  },
  /* 槽头按钮的键盘入口：与按钮同一处实现，命令只是「按侧」的具名包装 */
  'core.dock/fold-all-left': (_a, app) => {
    app.toggleDockFoldAll('left')
    return true
  },
  'core.dock/fold-all-right': (_a, app) => {
    app.toggleDockFoldAll('right')
    return true
  },
  'core.dock/add-card-left': (_a, app) => {
    app.openDockGallery('left')
    return true
  },
  'core.dock/add-card-right': (_a, app) => {
    app.openDockGallery('right')
    return true
  },
  /* ---- 档位轴（进一档两档循环；Esc 沿轴退一档，到底不动）---- */
  'core.view/axis-up': (_a, app) => {
    app.axisStep(1)
    return true
  },
  'core.view/axis-down': (_a, app) => {
    app.axisStep(-1)
    return true
  },
  'core.view/axis-to': (a, app) => {
    // 已撤的档位明确拒绝，不静默换算成宽屏：旧调用不该假装生效
    if (a.mode !== 'wide') return false
    return app.axisTo('wide')
  },
  /**
   * 在侧槽打开一个块：**不换中心、不入历史**。
   * 缺省目标是光标所在块（块菜单不传 args）；`side` 缺省右槽（Shift+点的落点）。
   */
  'core.dock/open-block': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : curBlock(app)
    if (!id) return false
    app.openInDock(id, a.side === 'left' ? 'left' : 'right')
    return true
  },
  /**
   * 加到快捷：只写侧槽的设备状态，块内容与那张窗口卡都不动。
   * 缺省目标是光标所在块（块菜单不传 args），缺省落在左槽。
   */
  'core.dock/add-shortcut': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : curBlock(app)
    if (!id) return false
    return app.addShortcut(id, a.side === 'right' ? 'right' : 'left')
  },
  // 置顶当前块已打开的窗口；`side` 给定时只动那一侧的摆放；目标没开窗口 ⇒ false
  'core.dock/top-window': (a, app) => {
    const id = typeof a.blockId === 'string' && a.blockId !== '' ? a.blockId : curBlock(app)
    if (!id) return false
    const side = a.side === 'left' || a.side === 'right' ? a.side : undefined
    return app.topWindow(id, side)
  },
  /* ---- 浮层 ---- */
  'core.command-palette/show': (_a, app) => {
    // 抬头不画：面板的头是输入框（`layer-input`），「命令面板 · 一切命令可搜…」这类
    // 解释性文本在界面之外没有信息增量——搜索能到哪些命令，按下去才知道。
    app.showMenu({ kind: 'palette', anchor: null })
    return true
  },
  'core.menu/block': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    if (!id) return false
    const el = app.ed.blockEl(id)
    app.showMenu({
      kind: 'menu',
      prefix: 'block/',
      anchor: () => (el?.isConnected ? el.getBoundingClientRect() : (app.ed.blockEl(id)?.getBoundingClientRect() ?? null)),
      width: BLOCK_MENU_WIDTH,
      // 这一块不在正文里（记录面/别处）⇒ 目标 ctx 走块级那一份
      target: { blockId: id, surface: el ? 'editor' : 'record' },
    })
    return true
  },
  'core.menu/slash': (_a, app) => {
    app.showMenu({ kind: 'slash', anchor: () => app.ed.caretRect(), title: t('menu.title.slash'), query: '' })
    return true
  },
  'core.layer/close': (_a, app) => {
    app.closeLayers()
    return true
  },

  /* ---- 诊断 ---- */
  'core/context-keys/inspect': (_a, app) => {
    app.showPanel('context')
    return true
  },
  'core/bindings/list': (_a, app) => {
    app.showPanel('bindings')
    return true
  },
  'core/help/shortcuts': (_a, app) => {
    app.showPanel('shortcuts')
    return true
  },
  'core/debug/dump-model': (_a, app) => {
    app.showPanel('model')
    return true
  },
  'core/diagnostics/copy-report': (_a, app) => {
    app.copyDiagnostics()
    return true
  },
}
