/**
 * **块链接的悬浮预览（block peek）**：hover 任意块链接 → 同一浮面里画目标块的真编辑器。
 *
 * 与行尾徽标的反链浮层（`popover.ts` 的 `createRefPeek`，原样保留）共用 `ui/surface`
 * 的五维（持有者／锚点约束／翻转／拖拽 pin／Esc／焦点栈），是同一浮面模型的一个
 * 新预设——不另造 popover、不另起第二套 dismiss。
 *
 * 这条线只回答三件事：
 *   · 委托：`data-ref-to` 唯一判据（`peekTargetOf`），150ms 意图延迟、240ms 宽限，
 *     外部 pointerdown/滚动/打字取消，取消后等下一次 `pointermove` 重新武装；
 *   · 浮面：锚点每次现取矩形、head（路径+上下文）与块身体同住一个持久 content，
 *     换目标只换根、同目标换锚点只 reflow，不重建壳；
 *   · pin：焦点进入或拖动之后 `pinned`——不再跟随新链接/新目标，只显式收
 *     （Esc／关闭钮／外点）。焦点进入同时把落位冻结成 `at`：正文因这次编辑
 *     重画摘掉锚点时，浮面不能在编辑途中自己关。
 *
 * hover 打开零写入、零导航、零焦点变化；点进浮面之后才编辑，走与正文同一条
 * 写入口（pane 的 `write`），关闭先 `flush()` 再还焦点。
 */
import { isDeleted, type Block } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import { captureFocus, type FocusReturn } from '../overlay/focus-return.ts'
import { createSurface } from '../surface/surface.ts'
import type { Constraint, Surface } from '../surface/types.ts'
import type { BlockPane } from './block-pane.ts'
import { peekPathText, peekTargetOf, type PeekTarget } from './peek-target.ts'

/** 悬停意图延迟：防扫过误触 */
const SHOW_DELAY = 150
/** 指针离开后的宽限：容许穿过锚点与浮面之间的空隙 */
const HIDE_GRACE = 240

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
  /** 装载失败状态里的「打开」动作 */
  openBlock: (id: string) => void
  /** 当前中心根：目标就是它时块 lens 不弹（已在眼前，不画第二份） */
  activeId: () => string
  /** 焦点还不回去（来源元素已不在）时回正文的落点 */
  focusMain: () => void
  /** 关浮面时把活动编辑器槽还回去（`faceEditorSlot.onDispose` 那一份） */
  releaseEditor: (editor: BlockEditor) => void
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
  bodyEl.append(deps.pane.el, statusEl)
  content.append(headEl, bodyEl)

  /* ---------------- 状态 ---------------- */
  let surface: Surface | null = null
  /** 当前显示的目标（空串＝没开） */
  let openId = ''
  /** 待开的目标（SHOW_DELAY 内在等） */
  let pendingId = ''
  /** 当前 hover 的锚点元素（判「同一锚点穿梭」与约束现取矩形） */
  let hoverEl: HTMLElement | null = null
  /** 判过「已删、不弹」的那枚锚点：指针不动就别反复开-关闪 */
  let suppressedEl: HTMLElement | null = null
  let pinned = false
  /** 焦点此刻在不在浮面里（归还焦点的判据在关浮面那一刻读它） */
  let focusInside = false
  /** 拖过/冻结的落点（只活在本张浮面内，dismiss 即清——不跨关闭记忆） */
  let movedAt: { x: number; y: number } | null = null
  let focusReturn: FocusReturn | null = null
  /** 取消后下一次 pointermove 才重新武装：防点击后指针还停在原地、浮面立刻复弹 */
  let armed = true
  let pointerKind = 'mouse'
  /** 异步装载的代次：晚到的回调必须认得出自己已经过期（取消/换目标/关面都加一） */
  let gen = 0
  let showTimer = 0
  let hideTimer = 0
  let disposed = false

  const paneEl = deps.pane.el

  /* ---------------- head / status ---------------- */

  const paintHead = (id: string, context: string): void => {
    const ancestors = deps.pathOf(id).slice(0, -1)
    const { text, title } = peekPathText(ancestors.map((b) => deps.labelOf(b)))
    pathEl.textContent = text
    pathEl.title = title
    pathEl.hidden = text === ''
    contextEl.textContent = context
    contextEl.hidden = context === ''
    headEl.hidden = pathEl.hidden && contextEl.hidden
  }

  const showStatus = (text: string, withOpen: boolean): void => {
    statusText.textContent = text
    openBtn.hidden = !withOpen
    statusEl.hidden = false
    paneEl.hidden = true
  }

  const showBlock = (): void => {
    statusEl.hidden = true
    paneEl.hidden = false
  }

  openBtn.addEventListener('click', () => {
    const id = openId
    surface?.dismiss()
    if (id) deps.openBlock(id)
  })

  /* ---------------- 约束（每次现取；at 比 anchor 强） ---------------- */

  const constraints = (): readonly Constraint[] => {
    if (movedAt) return [{ kind: 'at', x: movedAt.x, y: movedAt.y }]
    if (!hoverEl?.isConnected) return []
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

  /* ---------------- 开面 / 换目标 / 失败态 ---------------- */

  /** 装载总入口：已在场直接画，不在场先 pending、装好再画、装不到给「打开」。返回 false＝这块已删（不画） */
  const loadTarget = (id: string, context: string): void => {
    const g = gen
    paintHead(id, context)
    const here = deps.blockOf(id)
    if (here && !isDeleted(here)) {
      if (deps.pane.load(id)) showBlock()
      else showStatus(t('ui.peek.missing'), true)
      surface?.reflow()
      return
    }
    if (here && isDeleted(here)) {
      suppressedEl = hoverEl
      surface?.dismiss()
      return
    }
    // 不在场：先清掉上一张脸（失败态不画着别的目标的行），再显示 pending
    deps.pane.load(id)
    showStatus(t('ui.peek.loading'), false)
    surface?.reflow()
    deps.ensureDoc([id], () => {
      // 晚到的装载不得覆盖新目标、不得在取消后重开
      if (disposed || g !== gen || openId !== id) return
      const b = deps.blockOf(id)
      if (b && !isDeleted(b)) {
        if (deps.pane.load(id)) showBlock()
        else showStatus(t('ui.peek.missing'), true)
      } else if (b && isDeleted(b)) {
        suppressedEl = hoverEl
        surface?.dismiss()
        return
      } else {
        showStatus(t('ui.peek.missing'), true)
      }
      surface?.reflow()
    })
  }

  const ensureSurface = (id: string): Surface => {
    if (surface?.el.isConnected) return surface
    focusReturn = captureFocus()
    surface = createSurface({
      content,
      constraints,
      elevation: 1,
      focus: 'stack',
      draggable: true,
      // 标题留空：路径已在 head 里，不重复第二份目标名
      title: '',
      onMoved: (x, y) => {
        movedAt = { x, y }
        pinned = true
      },
      onDismiss: onSurfaceDismiss,
    })
    surface.el.classList.add('block-peek')
    surface.el.dataset.lens = 'block'
    const block = deps.blockOf(id)
    surface.el.setAttribute('aria-label', block ? deps.labelOf(block) : '')
    // 打开那一刻指针就在锚点上 ⇒ 至少一枚持有者，浮面才不会「没人要它」
    surface.holders.set('chip', 'pointer')
    surface.el.addEventListener('pointerenter', () => {
      clearTimeout(hideTimer)
      surface?.holders.set('surface', 'pointer')
    })
    surface.el.addEventListener('pointerleave', () => {
      surface?.holders.release('surface')
    })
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
    // 先挂载再建编辑器：content 已接进文档，此刻量 DOM 才准
    deps.pane.mount()
    return surface
  }

  function onSurfaceDismiss(): void {
    const el = surface?.el ?? null
    surface = null
    // 外部 Esc/外点收起时 Surface 已先摘壳：在册编辑器 DOM 仍可读，补一次 flush 落最后一笔
    deps.pane.flush()
    const wasFocusInside = focusInside || Boolean(el?.contains(document.activeElement))
    focusInside = false
    const fr = focusReturn
    focusReturn = null
    const restored = fr?.restore(el)
    const ed = deps.pane.editor
    if (ed) deps.releaseEditor(ed)
    if (!restored && wasFocusInside) deps.focusMain()
    openId = ''
    pendingId = ''
    pinned = false
    movedAt = null
    hoverEl = null
    gen++
  }

  /** 150ms 到点后的正式开面（或已开着时换目标） */
  const openFor = (id: string, context: string): void => {
    if (disposed || pinned) return
    // 就是当前中心根：已在眼前，不画第二份
    if (id === deps.activeId()) return
    gen++
    openId = id
    const s = ensureSurface(id)
    surface?.holders.set('chip', 'pointer')
    const block = deps.blockOf(id)
    s.el.setAttribute('aria-label', block ? deps.labelOf(block) : '')
    loadTarget(id, context)
  }

  /** 浮面已开着时换目标：同一张壳内换内容，不关再开 */
  const switchTarget = (id: string, context: string): void => {
    // 当前中心根本身不切（已在眼前）；开着的这张由离开锚点的宽限自然收
    if (id === deps.activeId()) return
    gen++
    openId = id
    const block = deps.blockOf(id)
    surface?.el.setAttribute('aria-label', block ? deps.labelOf(block) : '')
    loadTarget(id, context)
  }

  /* ---------------- 定时器收尾 ---------------- */

  const clearTimers = (): void => {
    clearTimeout(showTimer)
    showTimer = 0
    clearTimeout(hideTimer)
    hideTimer = 0
  }

  /** 取消「待开」并（未 pin 时）收浮面；hover 锚点一并清掉，等下一次 move 重新认 */
  const cancelHover = (dismissOpen: boolean): void => {
    clearTimers()
    pendingId = ''
    hoverEl = null
    if (dismissOpen && surface && !pinned) surface.dismiss()
  }

  const releaseChip = (): void => {
    hideTimer = 0
    surface?.holders.release('chip')
  }

  /* ---------------- 委托：hover 一条路 ---------------- */

  /** 触摸设备没有 hover 就不武装（tap ＝ 打开，语义不硬套） */
  const noHoverMedia = window.matchMedia?.('(hover: none)').matches ?? false

  const onHover = (hit: PeekTarget): void => {
    if (disposed || pinned || !armed) return
    if (pointerKind === 'touch' || noHoverMedia) return
    if (hit.el === suppressedEl) return
    clearTimeout(hideTimer)
    hideTimer = 0
    // 同一锚点内的子元素穿梭：不重排 show timer、不触发 hide（否则在引用内部移动永远差 150ms）
    if (hit.el === hoverEl) {
      if (surface) surface.holders.set('chip', 'pointer')
      return
    }
    hoverEl = hit.el
    suppressedEl = null
    if (surface) {
      if (hit.id === openId) {
        // 同目标换锚点：位置跟到新锚点，上下文行跟着这一枚走（同块的日历项时刻不同）
        paintHead(hit.id, hit.context)
        surface.holders.set('chip', 'pointer')
        surface.reflow()
        return
      }
      switchTarget(hit.id, hit.context)
      return
    }
    if (hit.id === deps.activeId()) return
    pendingId = hit.id
    clearTimeout(showTimer)
    const id = hit.id
    const context = hit.context
    showTimer = window.setTimeout(() => {
      showTimer = 0
      pendingId = ''
      openFor(id, context)
    }, SHOW_DELAY)
  }

  const onOver = (e: MouseEvent): void => {
    if (surface?.el.contains(e.target as Node)) return
    const hit = peekTargetOf(e.target instanceof Element ? e.target : null)
    if (hit) onHover(hit)
  }

  const onOut = (e: MouseEvent): void => {
    if (pinned) return
    const hit = peekTargetOf(e.target instanceof Element ? e.target : null)
    if (!hit) return
    const next = e.relatedTarget
    if (next instanceof Node && (hit.el.contains(next) || surface?.el.contains(next))) return
    if (hit.el === suppressedEl) suppressedEl = null
    if (hit.el !== hoverEl) return
    hoverEl = null
    if (!surface) {
      clearTimeout(showTimer)
      showTimer = 0
      pendingId = ''
      return
    }
    clearTimeout(hideTimer)
    hideTimer = window.setTimeout(releaseChip, HIDE_GRACE)
  }

  /** pointermove 只做两件事：记指针种类、取消后重新武装，并顺带补认停在同一链接上的那一次 */
  const onMove = (e: PointerEvent): void => {
    pointerKind = e.pointerType || 'mouse'
    if (pointerKind === 'touch') {
      cancelHover(true)
      armed = false
      return
    }
    armed = true
    if (pinned || surface?.el.contains(e.target as Node)) return
    if (surface || pendingId) return
    const hit = peekTargetOf(e.target instanceof Element ? e.target : null)
    if (hit && hit.el !== hoverEl) onHover(hit)
  }

  /** 只对外部动作取消：浮面内的按下/滚动是编辑与内容自己滚，不收 */
  const onDown = (e: PointerEvent): void => {
    pointerKind = e.pointerType || 'mouse'
    if (surface?.el.contains(e.target as Node)) return
    // 只在浮面开着时 flush：关着的编辑器 DOM 可能是旧的，无条件 flush 会把旧正文写回模型
    if (surface) deps.pane.flush()
    cancelHover(true)
    armed = false
  }

  const onScroll = (e: Event): void => {
    if (surface?.el.contains(e.target as Node)) return
    if (pinned) return
    cancelHover(true)
  }

  /**
   * Esc 先给编辑器、未被消费时浮面才收：本监听在装配时（先于任何一张浮面创建）
   * 注册，capture 序排在 Surface 自己的 Esc 处理之前——编辑器有块选区在身时
   * 只 `preventDefault`（Surface 见到已阻止默认就退场），让气泡派发退掉选区；
   * 下一发 Esc 没有选区了，照常收浮面。
   * 打字不在浮面内时顺手收掉未 pin 的预览——悬停层不该在用户打字时盖着正文。
   */
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented || !surface || !surface.el.contains(document.activeElement)) return
      const ed = deps.pane.editor
      if (ed && ed.bsel.blockSelectionIds().length > 0) e.preventDefault()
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

  document.addEventListener('mouseover', onOver)
  document.addEventListener('mouseout', onOut)
  document.addEventListener('pointermove', onMove, { passive: true })
  document.addEventListener('pointerdown', onDown, { capture: true })
  document.addEventListener('keydown', onKey, { capture: true })
  window.addEventListener('scroll', onScroll, { capture: true, passive: true })

  const close = (): void => {
    clearTimers()
    pendingId = ''
    hoverEl = null
    surface?.dismiss()
  }

  return {
    close,
    dispose: (): void => {
      if (disposed) return
      disposed = true
      close()
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerdown', onDown, { capture: true })
      document.removeEventListener('keydown', onKey, { capture: true })
      window.removeEventListener('scroll', onScroll, { capture: true })
      deps.pane.dispose()
    },
  }
}
