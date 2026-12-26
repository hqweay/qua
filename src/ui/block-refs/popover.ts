/**
 * **行尾引用数徽标的 hover 浮层** —— `ui/surface` 的第一个消费者（预设：hover 反链）。
 *
 * 内容仍然是第三个 `MountSurface`（同一台 `MountArea`，可编辑的反链块列）；
 * 本文件不再自己实现生命周期，只负责**发意图**：
 *   · 指针在徽标上 / 在浮层里 ⇒ `pointer` 持有者；
 *   · 浮层拿到键盘焦点 ⇒ 由 Surface 自己发 `focus`；
 *   · 拖动把手 ⇒ 由 Surface 自己发 `gesture`；
 *   · 锚点（徽标矩形）⇒ 一条 `anchor` 约束；拖过之后 ⇒ 一条更强的 `at`。
 *
 * 于是上一版那套 `peek / pinned / dismiss` 三段状态机整个消失了：它本来只是
 * 「持有者集合里有几个人」。锚点消失也不再特判 —— 约束集空了 `solve` 返回 null，
 * Surface 自己退场；用户拖过则 `at` 还在，浮面留在原地。
 *
 * ⚠️ `area` 持久，浮层壳可以反复建：内容是**借**给 Surface 的，退场原样归还，
 *    撤销栈／编辑期／焦点不会因为换了一个壳而丢。
 */
import { t } from '../../core/infra/msg.ts'
import { derivedTabId } from '../../core/views/mount.ts'
import { createPeekSurface } from './peek-surface.ts'
import type { Constraint, Surface } from '../surface/types.ts'
import type { MountArea } from '../chrome/mount-area.ts'
import { liveRefBadgeOf } from '../../view/editor/block-dom.ts'
import { PEEK_CHIP_SHOW_DELAY, PEEK_HIDE_GRACE } from './peek-intent.ts'
import type { RefsReadyOwner } from './refs-ready.ts'

export interface RefPeekDeps {
  /** 第三个表面（装配层给）；返回值的生命周期由本组件持有 */
  createArea: (target: () => string) => MountArea
  /** 反链候选的 readiness（与块链接预览共用同一条闸，每面各持一份代次） */
  ready: RefsReadyOwner
  /** 点徽标：zoom 到宿主并激活底部反链栏（本组件只负责先把浮面收掉） */
  openAtBar: (hostId: string) => void
}

export interface RefPeek {
  /** 事件层点徽标时调：收浮面 → 交给装配层去底部反链 */
  openAtBar: (hostId: string) => void
  close: () => void
  dispose: () => void
}

export function createRefPeek(deps: RefPeekDeps): RefPeek {
  let area: MountArea | null = null
  let surface: Surface | null = null
  let loadedHost = ''
  let hostId = ''
  let anchorEl: HTMLElement | null = null
  /** 锚点所在表面：同一块在正文/侧槽/浮面各有一枚徽标，重画后先在本面里找，别跨面乱跳 */
  let anchorScope: Element | null = null
  /** 上一次锚点中心：旧节点被摘掉后，多个候选里取离它最近的那一枚 */
  let anchorNear: { x: number; y: number } | null = null
  /** 指针在浮面上（页滚动时锚点行可能被虚拟化暂时摘掉，用它把面顶住） */
  let pointerOnSurface = false
  /** 拖过的落点：跨 hover 记住，下次开还是那个位置（工作区级 pin 的前身） */
  let movedAt: { x: number; y: number } | null = null
  let showTimer = 0
  let hideTimer = 0

  const anchorScopeOf = (el: HTMLElement): Element | null => el.closest('[contenteditable="true"], .mount-editor, #editor, .surface')

  const armHideRelease = (): void => {
    clearTimeout(hideTimer)
    hideTimer = window.setTimeout(() => {
      hideTimer = 0
      if (pointerOnSurface) return
      surface?.holders.release('chip')
    }, PEEK_HIDE_GRACE)
  }

  const areaOf = (): MountArea => {
    area ??= deps.createArea(() => loadedHost)
    return area
  }

  /** 约束是**每次现取快照**：锚点会动、会被重画、会消失 */
  const constraints = (): readonly Constraint[] => {
    const live = anchorEl ? liveRefBadgeOf(anchorEl, hostId, { scope: anchorScope, near: anchorNear }) : null
    const list: Constraint[] = []
    if (live?.isConnected) {
      if (live !== anchorEl) {
        anchorEl = live
        anchorScope = anchorScopeOf(live)
      }
      const r = live.getBoundingClientRect()
      anchorNear = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      list.push({ kind: 'anchor', rect: { x: r.left, y: r.top, w: r.width, h: r.height }, prefer: 'below', gap: 0, flip: true })
    } else if (
      !movedAt &&
      surface?.el.isConnected &&
      (pointerOnSurface || surface.el.contains(document.activeElement))
    ) {
      // 滚动中的虚拟化重画会把锚点行暂时摘掉；指针/焦点还在浮面上就还有存在的理由，用当前落位顶住
      const r = surface.el.getBoundingClientRect()
      list.push({ kind: 'at', x: r.left, y: r.top })
    }
    if (movedAt) list.push({ kind: 'at', x: movedAt.x, y: movedAt.y })
    return list
  }

  /** 候选没穷尽时不开面：这道闸与块链接预览共用 refs-ready，失败/换目标都只在一处判 */
  const open = (): void => {
    showTimer = 0
    if (!hostId) return
    const id = hostId
    deps.ready.whenReady(id, () => {
      if (hostId === id) paint(id)
    })
  }

  const paint = (id: string): void => {
    const a = areaOf()
    if (loadedHost !== id) {
      loadedHost = id
      a.render()
    }
    a.activateTab(derivedTabId('refs'))
    if (surface?.el.isConnected) {
      surface.reflow()
      surface.holders.set('chip', 'pointer')
      return
    }

    surface = createPeekSurface({
      content: a.root,
      constraints,
      title: t('ui.mount.refs'),
      onMoved: (x, y) => {
        movedAt = { x, y }
      },
      onDismiss: () => {
        clearTimeout(showTimer)
        clearTimeout(hideTimer)
        showTimer = 0
        hideTimer = 0
        pointerOnSurface = false
        surface = null
        hostId = ''
        anchorEl = null
        anchorScope = null
        anchorNear = null
        deps.ready.invalidate()
      },
      onPointerEnter: () => {
        clearTimeout(hideTimer)
        hideTimer = 0
        pointerOnSurface = true
      },
      onPointerLeave: () => {
        pointerOnSurface = false
        armHideRelease()
      },
    })
    surface.el.classList.add('ref-peek')
    // `.ref-peek` 带的 min-width / body padding 会影响尺寸：初始求解在 class 之前量过，补一次重解
    surface.reflow()
  }

  /** 全局委托，不逐枚 chip 绑事件：徽标随块行重画是常态，逐绑必漏 */
  const onOver = (e: MouseEvent): void => {
    if (e.buttons !== 0) return
    const el = (e.target as Element | null)?.closest?.('[data-ref-count-for]')
    if (!(el instanceof HTMLElement) || el.closest('.block-peek, .ref-peek')) return
    const id = el.dataset.refCountFor ?? ''
    if (id === '') return
    clearTimeout(hideTimer)
    hideTimer = 0
    const sameTarget = id === hostId
    const sameAnchor = el === anchorEl
    if (sameTarget && sameAnchor && surface?.el.isConnected) {
      surface.holders.set('chip', 'pointer')
      return
    }
    if (!sameTarget) deps.ready.invalidate()
    hostId = id
    anchorEl = el
    anchorScope = anchorScopeOf(el)
    const r = el.getBoundingClientRect()
    anchorNear = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    clearTimeout(showTimer)
    showTimer = 0
    if (surface?.el.isConnected) {
      // 浮面已开着：换目标换内容；同一目标只换锚点（例如同一块在另一台编辑器的徽标）
      if (!sameTarget) open()
      else {
        surface.reflow()
        surface.holders.set('chip', 'pointer')
      }
      return
    }
    showTimer = window.setTimeout(open, PEEK_CHIP_SHOW_DELAY)
  }

  const onOut = (e: MouseEvent): void => {
    const el = (e.target as Element | null)?.closest?.('[data-ref-count-for]')
    if (!(el instanceof HTMLElement)) return
    const next = e.relatedTarget
    if (next instanceof Node && (el.contains(next) || surface?.el.contains(next))) return
    clearTimeout(showTimer)
    showTimer = 0
    armHideRelease()
  }

  document.addEventListener('mouseover', onOver)
  document.addEventListener('mouseout', onOut)

  const close = (): void => {
    clearTimeout(showTimer)
    clearTimeout(hideTimer)
    showTimer = 0
    hideTimer = 0
    deps.ready.invalidate()
    surface?.dismiss()
  }

  return {
    openAtBar: (id: string): void => {
      close()
      deps.openAtBar(id)
    },
    close,
    dispose: (): void => {
      deps.ready.dispose()
      close()
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
    },
  }
}
