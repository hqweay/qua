/**
 * **块链接的悬浮预览（block peek）**：hover 任意块链接 → 同一浮面里先看目标块本身，
 * 按住 Shift 看它的反链。浮面的身份是**目标**，Shift 只换「看目标的哪一面」。
 *
 * 与行尾徽标的反链浮层（`popover.ts` 的 `createRefPeek`，原样保留）共用 `ui/surface`
 * 的五维（持有者／锚点约束／翻转／拖拽 pin／Esc／焦点栈），是同一浮面模型的一个
 * 新预设——不另造 popover、不另起第二套 dismiss。两个 lens 的身体实例都持久：
 * 块 = `BlockPane`（真 `EditableBlock`），反链 = 同一台 `MountArea` 的 refs 栏；
 * 切换只切 `hidden` + `reflow`，不 dispose/重建，撤销栈与选区不丢。
 *
 * 委托口径：`data-ref-to` 唯一判据（`peekTargetOf`），但分两条意图通道：
 *   · **隐式**：正文引用要**停住** 600ms 才开（指针移动超过几个像素就重排计时）；
 *     扫读一行时连续 move 一路把计时推后，停住才到点。已开着面时换目标走同一把尺
 *     （停住才切，路过不切、进浮面取消待切）——不按「上一张开着」直切，那样路过
 *     第二个引用就会偷换内容、还会抢走正要进浮面的指针。行尾归属 chip（`data-tag-id`）
 *     不走隐式——它是每行都有的归属标记，不是「去读的内容」。
 *   · **显式**：按住 ⌘/Ctrl 指向任何引用（含归属 chip）立即开，不等待；
 *     悬停后按下修饰键也同样立即开。
 * `Shift` 另管一面（反链），由 `shiftHeld` 独立采样（keydown/keyup/blur 不是只读
 * mouseover），打开（与换目标）时读它定面。进反链是单向的：按下 Shift 就地换过去，
 * 松开不切回（回块面只发生在换目标时）。切 lens 有两道准入——焦点不在浮面内、
 * 也不在任何可编辑面/输入控件（否则会摘掉正在聚焦的元素、或把文本选择当成手势），
 * 不满足就等失焦再试。拖拽/划选（buttons !== 0）与控件命中区都不弹。
 * 外部 pointerdown/滚动/打字取消，取消后等下一次 `pointermove` 重新武装。
 * pin（焦点进入/拖动）之后不跟随新链接、新目标，也不切 lens，只显式收。
 *
 * hover 打开零写入、零导航、零焦点变化；点进浮面之后才编辑，走与正文同一条
 * 写入口，关闭先 `flush()` 再还焦点。点击行为完全不归这里（Shift+点击仍是右槽）。
 */
import { isDeleted, isJournal, journalDateLabel, mkJournalBlock, type Block } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { derivedTabId } from '../../core/views/mount.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { MountArea } from '../chrome/mount-area.ts'
import { captureFocus, type FocusReturn } from '../overlay/focus-return.ts'
import { createPeekSurface } from './peek-surface.ts'
import type { Constraint, Surface } from '../surface/types.ts'
import type { BlockPane } from './block-pane.ts'
import { PendingDayPreview } from './pending-day-preview.ts'
import { peekPathText, peekTargetOf, type PeekTarget } from './peek-target.ts'
import {
  PEEK_DWELL_SLOP,
  PEEK_EXPLICIT_DELAY,
  PEEK_HIDE_GRACE,
  PEEK_REF_SHOW_DELAY,
  peekModifierHeld,
} from './peek-intent.ts'
import type { RefsReadyOwner } from './refs-ready.ts'

/** 浮面在看目标的哪一面：同一浮面、两个持久身体、外加上未创建日期的只读反链预览 */
type Lens = 'block' | 'refs' | 'pending'

export interface BlockPeekDeps {
  /** 块 lens 的编辑器壳（装配层建；生命周期归本组件，`dispose` 时一并拆） */
  pane: BlockPane
  /** 祖先链（根 → 自身）；路径行用，去掉末尾自己只剩祖先 */
  pathOf: (id: string) => readonly Block[]
  /** 这一块叫什么（目标名进 aria-label、祖先名进路径行） */
  labelOf: (block: Block) => string
  /** 按 id 现读块（判存在/软删） */
  blockOf: (id: string) => Block | undefined
  /** 目标不在工作集时装载（装好走回调） */
  ensureDoc: (ids: readonly string[], then: () => void) => void
  /** 这一块的子树读全了没有（裸块 `children: []` 与真叶子同形，只能问这个） */
  docReady: (id: string) => boolean
  /** 反链候选的 readiness（与徽标浮层共用同一条闸，每面各持一份代次） */
  ready: RefsReadyOwner
  /** 装载失败状态里的「打开」动作 */
  openBlock: (id: string) => void
  /** 当前中心根：目标就是它时块 lens 不弹（已在眼前，不画第二份）；Shift 有反链仍弹反链镜 */
  activeId: () => string
  /** 焦点还不回去（来源元素已不在）时回正文的落点 */
  focusMain: () => void
  /** 关浮面时把活动编辑器槽还回去（`faceEditorSlot.onDispose` 那一份；两台编辑器各还各的） */
  releaseEditor: (editor: BlockEditor) => void
  /**
   * 反链 lens 的面（装配层给；与徽标浮层同一台 `MountArea` 的建法）。
   * `target` getter 与块 pane 共用同一个「当前目标」；`focus` 给这一面自己的槽钩子。
   */
  createRefsArea: (
    target: () => string,
    focus: { onFocus: (editor: BlockEditor) => void; onDispose: (editor: BlockEditor) => void },
    hostOverride?: () => Block | undefined,
  ) => MountArea
  /** 反链面编辑器的槽钩子（与块 pane 同一份 `faceEditorSlot`，关面后活动编辑器不能停在隐藏那台上） */
  refsFocus: { onFocus: (editor: BlockEditor) => void; onDispose: (editor: BlockEditor) => void }
  /** 这块被指向的次数（块面底部提示与当前根的 refs-only 判据，与徽标同一口径） */
  incomingCount: (id: string) => number
  /**
   * 这一天在目录里是否真的还没创建（无 journal 记录）。
   * 工作集里「未装载」与「未创建」都会让 blockOf 落空；只有前者走正常装载，后者才走只读 pending 预览。
   */
  isUncreatedDate: (date: string) => boolean
  /**
   * 用户明确点击 pending 预览的写作入口时，把这一天连同可写首子块一起物化。
   * 只由这一处显式动作触发；hover/关面不会调用。
   */
  materializeDay: (date: string) => void
}

export interface BlockPeek {
  close: () => void
  dispose: () => void
}

export function createBlockPeek(deps: BlockPeekDeps): BlockPeek {
  /* ---------------- content（持久：壳可反复建，身体实例不销毁） ---------------- */
  const content = document.createElement('div')
  content.className = 'block-peek'
  const headEl = document.createElement('div')
  headEl.className = 'block-peek-head'
  const pathEl = document.createElement('div')
  pathEl.className = 'block-peek-path ui-ellipsis'
  const contextEl = document.createElement('div')
  contextEl.className = 'block-peek-context ui-ellipsis'
  headEl.append(pathEl, contextEl)
  const bodyEl = document.createElement('div')
  bodyEl.className = 'block-peek-body'
  const refsEl = document.createElement('div')
  refsEl.className = 'block-peek-refs'
  refsEl.hidden = true
  const pendingView = new PendingDayPreview()
  const statusEl = document.createElement('div')
  statusEl.className = 'block-peek-status'
  const statusText = document.createElement('span')
  statusText.className = 'block-peek-status-text'
  const openBtn = document.createElement('button')
  openBtn.type = 'button'
  openBtn.className = 'block-peek-open no-drag'
  openBtn.textContent = t('ui.peek.open')
  statusEl.append(statusText, openBtn)
  statusEl.hidden = true
  bodyEl.append(pendingView.el, deps.pane.el, refsEl, statusEl)
  const hintEl = document.createElement('div')
  hintEl.className = 'block-peek-hint'
  hintEl.hidden = true
  content.append(headEl, bodyEl, hintEl)

  /* ---------------- 状态 ---------------- */
  let surface: Surface | null = null
  /** 当前显示的目标（空串＝没开） */
  let openId = ''
  /** 待开的目标（停住计时中） */
  let pendingId = ''
  /** 待开目标的上下文行（重排计时时原样带回） */
  let pendingContext = ''
  /** 指针此刻落在一个可预览的引用上（含归属 chip）；控件/空白为 null */
  let pointerHit: PeekTarget | null = null
  /** 停住计时的原点：指针最后一次移动的位置 */
  let dwellX = 0
  let dwellY = 0
  /** 正在看哪一面 */
  let lens: Lens = 'block'
  /** 正在预览的未创建日期（空串＝不是 pending 预览） */
  let openPendingDate = ''
  /** 当前目标的上下文行（pending 点进编辑后原样带回） */
  let openContext = ''
  /** pending 物化后等真实块面装载完成，把焦点落进第一条可写行 */
  let focusAfterLoad = false
  /** 待开目标若是未创建日期，记下它的日期（重排计时时原样带回） */
  let pendingDate = ''
  /** 块 lens 的编辑器是否已经挂进过 bodyEl（懒挂载；pending 预览永远不挂） */
  let paneMounted = false
  /** 反链面（第一次进入反链镜才建，之后持久） */
  let refsArea: MountArea | null = null
  /** 当前 hover 的锚点元素（判「同一锚点穿梭」与约束现取矩形） */
  let hoverEl: HTMLElement | null = null
  /** 判过「已删、不弹」的那枚锚点：指针不动就别反复开-关闪 */
  let suppressedEl: HTMLElement | null = null
  let pinned = false
  /** 焦点此刻在浮面里（归还焦点的判据在关浮面那一刻读它） */
  let focusInside = false
  /** 指针此刻在不在浮面上：滚轮落在不可滚的抬头时，scroll 的 target 在浮面外，但人还在看它 */
  let pointerOnSurface = false
  /** 拖过/冻结的落点（只活在本张浮面内，dismiss 即清——不跨关闭记忆） */
  let movedAt: { x: number; y: number } | null = null
  let focusReturn: FocusReturn | null = null
  /** 取消后下一次 pointermove 才重新武装：防点击后指针还停在原地、浮面立刻复弹 */
  let armed = true
  /**
   * Shift 的物理状态独立采样：mouseover 读不到「停住计时期间才按下」那一刻，
   * keydown/keyup（忽略 repeat）更新，窗口失焦复位；打开与切 lens 都读它。
   */
  let shiftHeld = false
  let pointerKind = 'mouse'
  /** 异步装载的代次：晚到的回调必须认得出自己已经过期（取消/换目标/关面都加一） */
  let gen = 0
  let showTimer = 0
  let hideTimer = 0
  let disposed = false

  const paneEl = deps.pane.el

  /* ---------------- head / status / hint ---------------- */

  const paintHead = (id: string, context: string, pendingDay = ''): void => {
    if (pendingDay !== '') {
      pathEl.textContent = ''
      pathEl.title = ''
      pathEl.hidden = true
      contextEl.textContent = ''
      contextEl.hidden = true
      headEl.hidden = true
      return
    }
    const ancestors = deps.pathOf(id).slice(0, -1)
    const { text, title } = peekPathText(ancestors.map((b) => deps.labelOf(b)))
    pathEl.textContent = text
    pathEl.title = title
    pathEl.hidden = text === ''
    contextEl.textContent = context
    contextEl.hidden = context === ''
    headEl.hidden = pathEl.hidden && contextEl.hidden
  }

  /** 手势提示只在块面、且这块真有反链时出现；切到反链镜（或失败/加载态）就收 */
  const paintHint = (): void => {
    const count = openId === '' ? 0 : deps.incomingCount(openId)
    const show = lens === 'block' && statusEl.hidden && !paneEl.hidden && count > 0
    hintEl.hidden = !show
    if (show) hintEl.textContent = t('ui.peek.refsHint', { count })
  }

  const showStatus = (text: string, withOpen: boolean): void => {
    statusText.textContent = text
    openBtn.hidden = !withOpen
    pendingView.hide()
    statusEl.hidden = false
    paneEl.hidden = true
    refsEl.hidden = true
    paintHint()
  }

  const showBlock = (): void => {
    pendingView.hide()
    statusEl.hidden = true
    const host = openId === '' ? undefined : deps.blockOf(openId)
    const withMount = host !== undefined && isJournal(host)
    paneEl.hidden = false
    refsEl.hidden = !withMount
    refsEl.classList.toggle('is-live-mount', withMount)
    paintHint()
    if (withMount) ensureRefsArea().render()
  }

  /** 未创建日期的启动头和真实挂载区（可交互的底部查询面板）；loading 时先只画头，面板等齐再出现 */
  const showPending = (loading: boolean, withMount: boolean): void => {
    statusEl.hidden = true
    paneEl.hidden = true
    refsEl.hidden = true
    refsEl.classList.toggle('is-live-mount', withMount)
    paintHint()
    pendingView.render(openPendingDate, loading)
    if (withMount) {
      const area = ensureRefsArea()
      refsEl.hidden = false
      area.render()
      area.activateTab(derivedTabId('refs'))
    }
  }

  /** 反链镜的真正露出：只在数据齐了之后走一次，不让半截行先上屏再被装载重排 */
  const paintRefs = (): void => {
    // 先露出再建/渲染：编辑器在 display:none 子树里建成时量不到行、点不落焦（与块面同口径）
    pendingView.hide()
    paneEl.hidden = true
    refsEl.hidden = false
    refsEl.classList.remove('is-live-mount')
    statusEl.hidden = true
    const area = ensureRefsArea()
    area.render()
    area.activateTab(derivedTabId('refs'))
    paintHint()
  }

  /**
   * 反链镜：候选没穷尽时先站在 pending（与裸块装载同一格 loading），齐了只画一次。
   * 直接画半截边集 ⇒ 冷启动第一帧几行、装载完又多几行且换了序，
   * 用户看到的就是「加载然后排序」——那是把待定当真值，不是动画能盖掉的。
   */
  const showRefs = (): void => {
    const id = openId
    deps.ready.whenReady(
      id,
      () => {
        if (openId !== id || lens !== 'refs') return
        paintRefs()
        surface?.reflow()
      },
      () => showStatus(t('ui.peek.loading'), false),
    )
  }

  openBtn.addEventListener('click', () => {
    const id = openId
    surface?.dismiss()
    if (id) deps.openBlock(id)
  })

  /* ---------------- 约束（每次现取；at 比 anchor 强） ---------------- */

  const constraints = (): readonly Constraint[] => {
    if (movedAt) return [{ kind: 'at', x: movedAt.x, y: movedAt.y }]
    if (hoverEl?.isConnected) {
      const r = hoverEl.getBoundingClientRect()
      return [
        {
          kind: 'anchor',
          rect: { x: r.left, y: r.top, w: r.width, h: r.height },
          prefer: 'below',
          flip: true,
        },
      ]
    }
    // 滚动中的虚拟化重画会把锚点行整颗换掉，此刻 anchor 取不到；但指针还在浮面上，
    // 它就仍有存在的理由。用当前落位临时顶住，别让 solve 的空集把浮面当场收掉——
    // 「点进去拿到 at 才不收」是拿副作用当修复：hover 预览本就不该抢焦点。
    if (pointerOnSurface && surface?.el.isConnected) {
      const r = surface.el.getBoundingClientRect()
      return [{ kind: 'at', x: r.left, y: r.top }]
    }
    return []
  }

  /* ---------------- 开面 / 换目标 / 失败态 ---------------- */

  const ensurePaneMounted = (): void => {
    if (paneMounted) return
    paneMounted = true
    deps.pane.mount()
  }

  /** 按当前（或刚切到的）lens 把已装载的目标画出来；隐藏的那面不动，下次显示时再装 */
  const showLens = (id: string): void => {
    if (surface) surface.el.dataset.lens = lens
    if (lens === 'pending') return
    if (lens === 'refs') {
      showRefs()
      return
    }
    ensurePaneMounted()
    if (deps.pane.load(id)) showBlock()
    else showStatus(t('ui.peek.missing'), true)
  }

  /**
   * 装载总入口：已在场直接画，不在场先 pending、装好再画（画哪一面读回调时的 lens——
   * 加载途中切了 Shift 不必重走装载）、装不到给「打开」。目标已删 ⇒ 不弹（记一枚抑制锚点）。
   */
  const focusPaneIfArmed = (): void => {
    if (!focusAfterLoad || lens !== 'block') return
    if (!statusEl.hidden || paneEl.hidden) return
    focusAfterLoad = false
    deps.pane.editor?.focusFirstWritable()
    surface?.reflow()
  }

  const loadTarget = (id: string, context: string, pendingDay = '', focusAfter = false): void => {
    const g = gen
    openPendingDate = pendingDay
    openContext = context
    focusAfterLoad = pendingDay === '' && focusAfter
    paintHead(id, context, pendingDay)
    if (pendingDay !== '') {
      lens = 'pending'
      if (surface) surface.el.dataset.lens = 'pending'
      // 从块预览切过来时先把那块的在途编辑落下；首次打开 pending 不碰编辑器
      if (paneMounted) deps.pane.flush()
      showPending(true, false)
      surface?.reflow()
      const host = mkJournalBlock(pendingDay)
      deps.ready.whenReady(
        id,
        () => {
          if (disposed || g !== gen || openId !== id || openPendingDate !== pendingDay) return
          if (!surface) return
          showPending(false, true)
          surface.reflow()
        },
        undefined,
        host,
      )
      return
    }
    pendingView.hide()
    ensurePaneMounted()
    const here = deps.blockOf(id)
    if (here && isDeleted(here)) {
      suppressedEl = hoverEl
      surface?.dismiss()
      return
    }
    // 「在场」不等于「子树读全」：冷启动按 id 取来的目标只有自己那一行，
    // children: [] 和真叶子一模一样 —— 不补装就画出一屏没有子块的预览。
    if (here && deps.docReady(id)) {
      showLens(id)
      surface?.reflow()
      focusPaneIfArmed()
      return
    }
    // 没装齐：先清掉上一张脸（失败态不画着别的目标的行），再显示 pending
    deps.pane.load(id)
    showStatus(t('ui.peek.loading'), false)
    surface?.reflow()
    deps.ensureDoc([id], () => {
      // 晚到的装载不得覆盖新目标、不得在取消后重开（反链派生装载同理：只认当前这一代）
      if (disposed || g !== gen || openId !== id) return
      const b = deps.blockOf(id)
      if (b && isDeleted(b)) {
        suppressedEl = hoverEl
        surface?.dismiss()
        return
      }
      // 补装没把子树读全 ⇒ 报「加载不到」，不拿裸块冒充完整预览（也不再递归重装）
      if (!b || !deps.docReady(id)) {
        showStatus(t('ui.peek.missing'), true)
      } else {
        showLens(id)
      }
      surface?.reflow()
      focusPaneIfArmed()
    })
  }

  const ensureSurface = (id: string, pendingDay = ''): Surface => {
    if (surface?.el.isConnected) return surface
    focusReturn = captureFocus()
    surface = createPeekSurface({
      content,
      constraints,
      // 标题留空：路径已在 head 里，不重复第二份目标名
      title: '',
      onMoved: (x, y) => {
        movedAt = { x, y }
        pinned = true
      },
      onDismiss: onSurfaceDismiss,
      onPointerEnter: () => {
        clearTimeout(hideTimer)
        hideTimer = 0
        pointerOnSurface = true
        // 进了浮面＝在看现在这张：待切的目标作废，别在用户读它时把内容换走
        clearShow()
      },
      onPointerLeave: () => {
        pointerOnSurface = false
        // 指针离开浮面同样要排释放：chip 不能只在「离开触发」时释放——
        // 触发→浮面→离开这条路不补排，chip 就没人放、浮面永远不走
        if (!pinned) armHideRelease()
      },
    })
    surface.el.classList.add('block-peek')
    surface.el.dataset.lens = lens
    const block = pendingDay === '' ? deps.blockOf(id) : undefined
    surface.el.setAttribute('aria-label', pendingDay === '' ? (block ? deps.labelOf(block) : '') : journalDateLabel(pendingDay))
    surface.el.addEventListener('focusin', () => {
      focusInside = true
      if (pinned || !surface) return
      pinned = true
      // 焦点进入即冻结位置：正文因这次编辑重画摘掉锚点时，不能在编辑途中自关
      const r = surface.el.getBoundingClientRect()
      surface.moveTo(r.left, r.top)
    })
    surface.el.addEventListener('focusout', (e) => {
      if (e.relatedTarget instanceof Node && surface?.el.contains(e.relatedTarget)) return
      focusInside = false
    })
    return surface
  }

  /** 反链面只建一次：实例持久，创建时刻浮面/content 已在文档里 */
  const ensureRefsArea = (): MountArea => {
    if (!refsArea) {
      // 与块 pane 共用同一个 target getter（当前目标）：切目标时两面认同一个「现在看谁」。
      // pending 日期没有库内宿主，用虚拟 journal 块让同一台 MountArea 照常渲染；物化后回落真实块。
      refsArea = deps.createRefsArea(
        () => openId,
        deps.refsFocus,
        () => (openPendingDate !== '' ? mkJournalBlock(openPendingDate) : undefined),
      )
      refsEl.appendChild(refsArea.root)
    }
    return refsArea
  }

  function onSurfaceDismiss(): void {
    const el = surface?.el ?? null
    const wasFocusInside = focusInside || Boolean(el?.contains(document.activeElement))
    const fr = focusReturn
    const paneEd = deps.pane.editor
    const refsEd = refsArea?.blockEditor ?? null
    // 先把内部状态归零，再调外部清理。flush / 焦点归还 / 槽回收任一抛错，
    // 都不能把 pinned 留成 true——那会让此后所有 hover 静默失效、再也弹不出预览。
    surface = null
    focusInside = false
    pointerOnSurface = false
    focusReturn = null
    const wasPending = openPendingDate !== ''
    openId = ''
    pendingId = ''
    pendingContext = ''
    pendingDate = ''
    openPendingDate = ''
    openContext = ''
    focusAfterLoad = false
    pointerHit = null
    lens = 'block'
    pinned = false
    movedAt = null
    hoverEl = null
    // 关面即解除武装：焦点归还/正文重绘会在静止指针下换一枚新节点、合成 mouseover——
    // 不解除的话 Esc 关掉的浮面会立刻对着光标下的另一枚链接重新打开
    armed = false
    refsEl.hidden = true
    refsEl.classList.remove('is-live-mount')
    hintEl.hidden = true
    statusEl.hidden = true
    pendingView.hide()
    paneEl.hidden = false
    gen++
    deps.ready.invalidate()

    // 外部 Esc/外点收起时 Surface 已先摘壳：在册编辑器 DOM 仍可读，补一次 flush 落最后一笔。
    // pending 预览尚未进入编辑器，跳过（否则会碰上一张块预览留下的编辑器实例）
    if (!wasPending && paneMounted) deps.pane.flush()
    const restored = fr?.restore(el)
    // 两台编辑器都可能被槽认过：各还各的（槽只认自己那台，另一台是 no-op）
    if (paneEd) deps.releaseEditor(paneEd)
    if (refsEd) deps.releaseEditor(refsEd)
    if (!restored && wasFocusInside) deps.focusMain()
  }

  /** 想要的那一面：pending 日期只读反链预览优先；其余由 Shift 决定；当前根没有块面（只有反链镜），且没反链时整只不弹 */
  const wantedLens = (id: string, pendingDay = ''): Lens | null => {
    if (pendingDay !== '') return id === deps.activeId() ? null : 'pending'
    if (id === deps.activeId()) {
      if (!shiftHeld || deps.incomingCount(id) === 0) return null
      return 'refs'
    }
    return shiftHeld ? 'refs' : 'block'
  }

  const ariaLabelFor = (id: string, want: Lens, pendingDay = ''): string => {
    if (want === 'pending' && pendingDay !== '') return journalDateLabel(pendingDay)
    const block = want === 'pending' ? undefined : deps.blockOf(id)
    return block ? deps.labelOf(block) : ''
  }

  /**
   * 写作入口被明确点击：物化这一天，同一浮面换成正常可编辑块面并把焦点落进首行。
   * hover 本身从不走到这里；点击后的编辑走 BlockPane 同一台编辑器与同一写入口。
   */
  const activatePending = (): void => {
    if (disposed || !surface || openPendingDate === '' || lens !== 'pending') return
    const date = openPendingDate
    const id = openId
    const context = openContext
    deps.materializeDay(date)
    if (disposed || !surface || openId !== id || openPendingDate !== date) return
    gen++
    deps.ready.invalidate()
    openPendingDate = ''
    lens = 'block'
    pendingView.hide()
    surface.el.dataset.lens = 'block'
    surface.el.setAttribute('aria-label', ariaLabelFor(id, 'block'))
    loadTarget(id, context, '', true)
  }
  pendingView.setOnActivate(() => activatePending())

  /** 停住到点（或显式修饰键）后的正式开面；已开着时换目标走同一条 */
  const openFor = (id: string, context: string, pendingDay = ''): void => {
    if (disposed || pinned) return
    const want = wantedLens(id, pendingDay)
    if (!want) return
    gen++
    deps.ready.invalidate()
    openId = id
    lens = want
    const s = ensureSurface(id, want === 'pending' ? pendingDay : '')
    surface?.holders.set('chip', 'pointer')
    s.el.setAttribute('aria-label', ariaLabelFor(id, want, pendingDay))
    loadTarget(id, context, want === 'pending' ? pendingDay : '')
  }

  /** 浮面已开着时换目标：同一张壳内换内容（只装将要看的那一面），不关再开 */
  const switchTarget = (id: string, context: string, want: Lens, pendingDay = ''): boolean => {
    if (want === 'pending' && pendingDay === '') return false
    if (id === deps.activeId() && (want === 'pending' || want === 'block' || deps.incomingCount(id) === 0)) return false
    gen++
    deps.ready.invalidate()
    openId = id
    lens = want
    openPendingDate = want === 'pending' ? pendingDay : ''
    surface?.el.setAttribute('aria-label', ariaLabelFor(id, want, pendingDay))
    loadTarget(id, context, want === 'pending' ? pendingDay : '')
    return true
  }

  /**
   * 原地切 lens（同一浮面、两个身体只切 hidden）。pin 住时不切（不跟随）。
   * 焦点在浮面内一律不切（会摘掉正在聚焦的元素）；跟着指针来的换面还要躲开
   * 可编辑焦点（那多半是 Shift+拖的文本选择），但 Shift **键按下**是明确意图，
   * 写作时焦点本来就在正文里，不能因此把反链镜锁死。
   */
  const trySwitchLens = (next: Lens, fromKey = false): void => {
    if (!surface || next === lens || pinned) return
    if (lens === 'pending' || openPendingDate !== '' || next === 'pending') return
    if (openId === deps.activeId() && next === 'block') return
    const ae = document.activeElement
    if (ae instanceof HTMLElement && surface.el.contains(ae)) return
    // Shift 键按下是明确意图，不是文本选择；只有跟着指针来的换面才要躲开可编辑焦点。
    // 把两者混成一条 ⇒ 在正常写作状态（焦点就在正文里）按 Shift 永远切不动。
    if (
      !fromKey &&
      ae instanceof HTMLElement &&
      (ae.isContentEditable || ae.closest('input, textarea, select'))
    ) {
      return
    }
    lens = next
    surface.el.dataset.lens = next
    showLens(openId)
    surface.reflow()
  }

  /* ---------------- 定时器收尾 ---------------- */

  const clearTimers = (): void => {
    clearTimeout(showTimer)
    showTimer = 0
    clearTimeout(hideTimer)
    hideTimer = 0
  }

  /** 只取消「待开」：锚点与已开的面不动（指针在同一块里穿梭、或浮面开着时要用） */
  const clearShow = (): void => {
    clearTimeout(showTimer)
    showTimer = 0
    pendingId = ''
    pendingContext = ''
    pendingDate = ''
  }

  /** 取消「待开」并（未 pin 时）收浮面；hover 锚点一并清掉，等下一次 move 重新认 */
  const cancelHover = (dismissOpen: boolean): void => {
    clearTimers()
    pendingId = ''
    pendingContext = ''
    pendingDate = ''
    hoverEl = null
    pointerHit = null
    if (dismissOpen && surface && !pinned) surface.dismiss()
  }

  const releaseChip = (): void => {
    hideTimer = 0
    surface?.holders.release('chip')
  }

  /** 离开宽限统一入口：触发与浮面都排这一条，别各写一份计时（漏一条路径就是泄漏） */
  const armHideRelease = (): void => {
    clearTimeout(hideTimer)
    hideTimer = window.setTimeout(releaseChip, PEEK_HIDE_GRACE)
  }

  /* ---------------- 委托：hover 一条路 ---------------- */

  /** 触摸设备没有 hover 就不武装（tap ＝ 打开，语义不硬套） */
  const noHoverMedia = window.matchMedia?.('(hover: none)').matches ?? false

  const pendingDayOf = (hit: PeekTarget): string =>
    hit.pendingDate !== undefined && deps.isUncreatedDate(hit.pendingDate) ? hit.pendingDate : ''

  const armShow = (id: string, context: string, pendingDay: string, delay: number, x: number, y: number): void => {
    clearTimeout(showTimer)
    pendingId = id
    pendingContext = context
    pendingDate = pendingDay
    dwellX = x
    dwellY = y
    showTimer = window.setTimeout(() => {
      showTimer = 0
      const day = pendingDate
      pendingId = ''
      pendingContext = ''
      pendingDate = ''
      openFor(id, context, day)
    }, delay)
  }

  /**
   * 指针此刻落在一个引用上（含归属 chip）；控件/空白传 null。
   *
   * 「指针在哪」与「预览锚在哪」是两件事：hover 一个归属 chip（普通 hover 不弹）
   * 也要记下指针位置，按下 ⌘ 才能立即预览它；而浮面开着时对照组件的指针移动
   * 不能把锚点摘掉（否则 constraints 空集会把面当场收掉）。
   */
  const setPointerHit = (hit: PeekTarget | null): void => {
    pointerHit = hit
    if (!hit) {
      clearShow()
      if (!surface && !pinned) hoverEl = null
    }
  }

  const startHover = (hit: PeekTarget, explicit: boolean, x: number, y: number): void => {
    if (disposed || pinned || !armed) return
    if (pointerKind === 'touch' || noHoverMedia) return
    if (hit.el === suppressedEl) return
    clearTimeout(hideTimer)
    hideTimer = 0
    hoverEl = hit.el
    suppressedEl = null
    const day = pendingDayOf(hit)
    if (surface) {
      if (hit.id === openId) {
        // 同目标换锚点：位置跟到新锚点，上下文行跟着这一枚走（同块的日历项时刻不同）；
        // 按住 Shift 时就地进反链镜（松开不切回——回块面只发生在换目标时）
        paintHead(hit.id, hit.context, day)
        surface.holders.set('chip', 'pointer')
        surface.reflow()
        if (shiftHeld) trySwitchLens('refs')
        return
      }
      // 热切换与冷开同一把尺：停住才切（路过不切、进浮面取消）。直切会让扫读者
      // 路过的第二个引用偷走内容、也会抢在指针进浮面前换面。显式修饰键仍零等待。
      if (explicit) {
        const want = wantedLens(hit.id, day)
        if (want) switchTarget(hit.id, hit.context, want, want === 'pending' ? day : '')
        return
      }
      armShow(hit.id, hit.context, day, PEEK_REF_SHOW_DELAY, x, y)
      return
    }
    armShow(hit.id, hit.context, day, explicit ? PEEK_EXPLICIT_DELAY : PEEK_REF_SHOW_DELAY, x, y)
  }

  /**
   * 指针落在一个引用上的统一决策：归属 chip 只走显式通道（普通 hover 不弹），
   * 控件/空白由 `setPointerHit(null)` 先一步拦掉。`mouseover` 与 `pointermove`
   * 的补认共用这一份，免得两条路各判一次、迟早漂移。
   */
  const considerTarget = (hit: PeekTarget, e: MouseEvent | PointerEvent): void => {
    if (pinned) return
    const explicit = peekModifierHeld(e)
    const same = hit.el === pointerHit?.el
    if (!same) clearShow()
    setPointerHit(hit)
    if (e.buttons !== 0) return
    // 归属 chip 的普通 hover 只记指针位置，不弹、也不移动已开面的锚点
    if (!explicit && hit.ownership) return
    if (same) {
      if (surface) {
        surface.holders.set('chip', 'pointer')
        // 从浮面回到同一触发：刚在 pointerleave 排的释放作废，人还在这枚引用上
        clearTimeout(hideTimer)
        hideTimer = 0
      }
      return
    }
    startHover(hit, explicit, e.clientX, e.clientY)
  }

  const onOver = (e: MouseEvent): void => {
    shiftHeld = e.shiftKey
    if (surface?.el.contains(e.target as Node)) return
    const hit = peekTargetOf(e.target instanceof Element ? e.target : null, { allowOwnership: true })
    if (!hit) {
      setPointerHit(null)
      return
    }
    considerTarget(hit, e)
  }

  const onOut = (e: MouseEvent): void => {
    if (pinned) return
    // 离开判定要从控件内部也能找回它所在的引用；打开时控件仍然赢（见 peekTargetOf）
    const hit = peekTargetOf(e.target instanceof Element ? e.target : null, {
      allowOwnership: true,
      allowControl: true,
    })
    if (!hit) return
    const next = e.relatedTarget
    if (next instanceof Node && (hit.el.contains(next) || surface?.el.contains(next))) return
    if (hit.el === suppressedEl) suppressedEl = null
    if (hit.el === pointerHit?.el) pointerHit = null
    if (hit.el !== hoverEl) return
    hoverEl = null
    if (!surface) {
      clearShow()
      return
    }
    // 离开当前触发：待切的目标作废，并排上关面宽限（统一入口，与浮面离开同一条）
    clearShow()
    armHideRelease()
  }

  /**
   * pointermove 只做三件事：记指针种类与 Shift、取消后重新武装、重排停住计时。
   *
   * **停住判定**：计时从「最后一次移动」起算——指针在锚点内移动超过
   * `PEEK_DWELL_SLOP` 就整段重来。扫过一行时每个 mouseover 都排了计时，
   * 但连续 move 一路把它推后；停下来不再产生 move，计时才到点。
   */
  const onMove = (e: PointerEvent): void => {
    pointerKind = e.pointerType || 'mouse'
    shiftHeld = e.shiftKey
    if (pointerKind === 'touch') {
      cancelHover(true)
      armed = false
      return
    }
    armed = true
    if (surface?.el.contains(e.target as Node)) return
    if (e.buttons !== 0) {
      // 拖拽/划选：手上有动作，不武装、不待开
      if (pendingId) clearShow()
      return
    }
    if (pinned) return
    // 待开（含热切换待切）先走停住重排——浮面开着时同样适用，不能被 surface 短路掉
    if (pendingId) {
      const dx = e.clientX - dwellX
      const dy = e.clientY - dwellY
      if (dx * dx + dy * dy <= PEEK_DWELL_SLOP * PEEK_DWELL_SLOP) return
      dwellX = e.clientX
      dwellY = e.clientY
      if (peekModifierHeld(e)) {
        const id = pendingId
        const context = pendingContext
        const day = pendingDate
        clearShow()
        openFor(id, context, day)
      } else {
        armShow(pendingId, pendingContext, pendingDate, PEEK_REF_SHOW_DELAY, e.clientX, e.clientY)
      }
      return
    }
    if (surface) return
    // 补认：指针本来就在引用上（监听前已停住 / 从控件回来没有 mouseover）
    const hit = peekTargetOf(e.target instanceof Element ? e.target : null, { allowOwnership: true })
    if (!hit) {
      if (pointerHit) setPointerHit(null)
      return
    }
    if (hit.el === pointerHit?.el) {
      // 没有待开、也没有浮面（上面两支已排除）：上一次 startHover 可能被 `armed=false`
      // 拒掉——关面后指针底下换出了新节点，浏览器合成一次 mouseover，但真正能开面的是
      // 这一次 pointermove。现在已重新武装，按同一判据补排。
      if (peekModifierHeld(e)) {
        // 显式意图：停在这枚引用上按下修饰键，不必等 mouseover，当场兑现。
        // 归属 chip 的普通 hover 没有待开计时，走的就是这一支。
        if (hit.el !== suppressedEl) {
          clearTimeout(hideTimer)
          hideTimer = 0
          suppressedEl = null
          hoverEl = hit.el
          openFor(hit.id, hit.context, pendingDayOf(hit))
        }
      } else if (!hit.ownership) {
        startHover(hit, false, e.clientX, e.clientY)
      }
      return
    }
    considerTarget(hit, e)
  }

  /** 只对外部动作取消：浮面内的按下/滚动是编辑与内容自己滚，不收 */
  const onDown = (e: PointerEvent): void => {
    pointerKind = e.pointerType || 'mouse'
    if (e.shiftKey) shiftHeld = true
    if (surface?.el.contains(e.target as Node)) return
    // 只在浮面开着时 flush：关着的编辑器 DOM 可能是旧的，无条件 flush 会把旧正文写回模型
    if (surface && openPendingDate === '' && paneMounted) deps.pane.flush()
    cancelHover(true)
    armed = false
  }

  const onScroll = (e: Event): void => {
    // 滚轮落在浮面不可滚的抬头/提示上时，滚的是页面 ⇒ scroll 的 target 在浮面外；
    // 指针还在浮面上就是「仍在看它」的证据，不能拿事件落点判离开（位置由 reflow 跟着锚点走）。
    if (pointerOnSurface || surface?.el.contains(e.target as Node)) return
    if (pinned) return
    cancelHover(true)
  }

  const hasBlockSelection = (ed: BlockEditor | null): boolean =>
    !!ed && ed.bsel.blockSelectionIds().length > 0

  /**
   * Shift 采样与按键收尾同一条监听：
   *   · Shift 按下（忽略 repeat）原地换到反链镜；松开只记物理状态、不切回；
   *   · Esc 先给编辑器、未被消费时浮面才收：本监听在装配时（先于任何一张浮面创建）
   *     注册，capture 序排在 Surface 自己的 Esc 处理之前——编辑器有块选区在身时
   *     只 `preventDefault`（Surface 见到已阻止默认就退场），让气泡派发退掉选区；
   *   · 打字不在浮面内时顺手收掉未 pin 的预览——悬停层不该在用户打字时盖着正文。
   */
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Shift' && !e.repeat) {
      shiftHeld = true
      trySwitchLens('refs', true)
      // 还没浮面但指针正停在某枚锚点上（当前根普通 hover 被拒开的那种）：按下 Shift 排开反链面。
      // 仍走停住计时：Shift 是文本修饰键，按下不等于「现在就要看」。
      if (!surface && !showTimer && hoverEl && !pinned && armed) {
        const hit = peekTargetOf(hoverEl)
        if (hit) {
          const r = hoverEl.getBoundingClientRect()
          armShow(hit.id, hit.context, pendingDayOf(hit), PEEK_REF_SHOW_DELAY, r.left + r.width / 2, r.top + r.height / 2)
        }
      }
      return
    }
    if (e.key === 'Escape') {
      if (e.defaultPrevented || !surface || !surface.el.contains(document.activeElement)) return
      if (hasBlockSelection(deps.pane.editor) || hasBlockSelection(refsArea?.blockEditor ?? null)) {
        e.preventDefault()
      }
      return
    }
    const pureModifier = ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)
    if (pureModifier || e.ctrlKey || e.metaKey || e.altKey) return
    const typing =
      e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter'
    if (!typing) return
    if (surface?.el.contains(document.activeElement)) return
    cancelHover(true)
  }

  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key !== 'Shift') return
    // 松开 Shift 不切回块面：进反链是单向的（用户要看反链时松开手≠要退回去）；
    // 回块面发生在「换到新目标」时，由那时按没按 Shift 决定
    shiftHeld = false
  }

  /**
   * 失焦后重试被准入挡下的换面（焦点还在可编辑面里时那次没切成，出去了就补）。
   * ⚠️ 相关目标落在浮面内时不重试：那是「正在进入浮面」的途中——重试的微任务可能
   * 抢在 focusin 之前把面切走并藏起正要落焦的那一面，焦点就掉到 body 上了。
   */
  const onFocusOut = (e: FocusEvent): void => {
    if (!surface) return
    if (e.relatedTarget instanceof Node && surface.el.contains(e.relatedTarget)) return
    // 只补切进反链：松开 Shift 不切回（切回只发生在换目标时）
    queueMicrotask(() => {
      if (shiftHeld) trySwitchLens('refs', true)
    })
  }

  const onBlur = (): void => {
    shiftHeld = false
  }

  document.addEventListener('mouseover', onOver)
  document.addEventListener('mouseout', onOut)
  document.addEventListener('pointermove', onMove, { passive: true })
  document.addEventListener('pointerdown', onDown, { capture: true })
  document.addEventListener('keydown', onKey, { capture: true })
  document.addEventListener('keyup', onKeyUp)
  document.addEventListener('focusout', onFocusOut)
  window.addEventListener('blur', onBlur)
  window.addEventListener('scroll', onScroll, { capture: true, passive: true })

  const close = (): void => {
    clearTimers()
    pendingId = ''
    pendingContext = ''
    pendingDate = ''
    openContext = ''
    focusAfterLoad = false
    pointerHit = null
    hoverEl = null
    surface?.dismiss()
  }

  return {
    close,
    dispose: (): void => {
      if (disposed) return
      disposed = true
      deps.ready.dispose()
      close()
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerdown', onDown, { capture: true })
      document.removeEventListener('keydown', onKey, { capture: true })
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('scroll', onScroll, { capture: true })
      refsArea?.dispose()
      deps.pane.dispose()
    },
  }
}
