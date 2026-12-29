/**
 * AI 审阅浮层的共用骨架：「正在问模型」→ 结果（步骤表／全文）在同一张浮层里就地换。
 *
 * 两个审阅面只差标题文案、DOM 契约前缀与结果渲染；进度/失败/取消/重试/拖拽脱锚
 * 这些生命周期只有一份。契约靠 `data-ai-steps-*`／`data-ai-text-*` 区分。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { fixedSpace } from '../../view/fixed-space.ts'
import type { Layers } from './layers.ts'

export interface AiReviewOpenOpts {
  layers: Layers
  anchor: (() => DOMRect | null) | null
  trigger?: HTMLElement
  count: number
  /** 实际将发送的字符数（system + user）；让成本在调用那一刻可见 */
  chars: number
  /** 配方名与模型名等本次运行上下文；作为普通文本展示。 */
  contextLabel?: string
  onCancel: () => void
}

export interface AiReviewPending<Ready> {
  fill(ready: Ready): boolean
  fail(text: string, onRetry?: () => void): boolean
}

export interface AiReviewLivePending<Ready> extends AiReviewPending<Ready> {
  preview(text: string): void
}

export interface AiReviewLivePreview<Ready> {
  update(text: string): void
  finish(ready: Ready): void
  dispose(): void
}

export type AiReviewPendingOpts<Ready> = AiReviewOpenOpts & {
  /** DOM 契约前缀：`aiSteps` / `aiText` */
  dataPrefix: 'aiSteps' | 'aiText'
  /** 标题文案 id */
  title: MsgId
  /** 标题可拖拽脱锚（长内容审阅面要让开正文） */
  draggable?: boolean
  /** 参数格是开放目录（标签/字段/选项），菜单住在审阅浮层之上，不拆浮层 */
  hostsMenus?: boolean
} & (
  | { createPendingPreview(host: HTMLElement, layers: Layers): AiReviewLivePreview<Ready>; render?: never }
  | { render(host: HTMLElement, ready: Ready, layers: Layers, contextLabel?: string): void; createPendingPreview?: never }
)

/** 先开进度面，结果回来就在同一处换成结果——不用瞬时 toast 报一个长请求 */
export function openAiReviewPending<Ready>(o: AiReviewPendingOpts<Ready>): AiReviewLivePending<Ready> {
  let host: HTMLElement | null = null
  let phase: 'pending' | 'finished' | 'closed' = 'pending'
  let livePreview: AiReviewLivePreview<Ready> | null = null
  const disposePreview = (): void => {
    livePreview?.dispose()
    livePreview = null
  }
  o.layers.openPopover(
    (box) => {
      host = box
      renderPending(box, o)
      livePreview = o.createPendingPreview?.(box, o.layers) ?? null
    },
    // 后台配方的目标不一定已经渲染；没有初始几何锚点时，审阅仍要独立显示，不能当成目标消失关闭。
    o.anchor?.() ? o.anchor : null,
    () => {
      const cancel = phase === 'pending'
      phase = 'closed'
      disposePreview()
      if (cancel) o.onCancel()
    },
    o.trigger ? { el: o.trigger } : undefined,
    undefined,
    o.hostsMenus ? { hostsMenus: true } : undefined,
  )
  return {
    preview: (text) => {
      if (phase !== 'pending' || !livePreview) return
      livePreview.update(text)
    },
    fill: (ready) => {
      if (phase !== 'pending' || !host) return false
      phase = 'finished'
      host.removeAttribute('aria-busy')
      delete host.dataset[`${o.dataPrefix}Pending`]
      if (livePreview) {
        livePreview.finish(ready)
        livePreview = null
      } else o.render?.(host, ready, o.layers, o.contextLabel)
      return true
    },
    fail: (text, onRetry) => {
      if (phase !== 'pending' || !host) return false
      phase = 'finished'
      disposePreview()
      host.removeAttribute('aria-busy')
      delete host.dataset[`${o.dataPrefix}Pending`]
      host.replaceChildren()
      renderFailure(host, o, text, onRetry)
      return true
    },
  }
}

/** 审阅浮层标题 */
export function aiReviewTitle(host: HTMLElement, title: MsgId, drag?: { layers: Layers; dataKey: string }): HTMLElement {
  const el = document.createElement('div')
  el.className = 'icon-proposals-title'
  el.textContent = t(title)
  if (drag) attachDrag(el, host, drag.layers, drag.dataKey)
  return el
}

export function aiReviewContext(label: string | undefined): HTMLElement | null {
  const text = label?.trim()
  if (!text) return null
  const el = document.createElement('span')
  el.className = 'ui-ellipsis'
  el.dataset.aiReviewContext = ''
  el.textContent = text
  el.title = text
  return el
}

/**
 * 标题即拖拽把手：拖过 3px 就向 Layers「脱锚」一次（此后滚动不再把它弹回锚点），
 * 位置钳在视口内让标题永远抓得回来。审阅面盖着正文时，挪开它才能边看边决定。
 */
function attachDrag(handle: HTMLElement, box: HTMLElement, layers: Layers, dataKey: string): void {
  handle.dataset[dataKey] = ''
  handle.classList.add('ai-pop-drag')
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    const startX = e.clientX
    const startY = e.clientY
    const startLeft = box.offsetLeft
    const startTop = box.offsetTop
    let detached = false
    const move = (ev: PointerEvent): void => {
      const { vw, vh, scale } = fixedSpace(box)
      const dx = (ev.clientX - startX) / scale
      const dy = (ev.clientY - startY) / scale
      if (!detached && Math.hypot(dx, dy) < 3) return
      if (!detached) {
        detached = true
        layers.detachPopover()
      }
      const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
      box.style.left = CSS.px(clamp(startLeft + dx, 8, Math.max(8, vw - 80))).toString()
      box.style.top = CSS.px(clamp(startTop + dy, 8, Math.max(8, vh - 40))).toString()
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  })
}

function renderPending<Ready>(host: HTMLElement, o: AiReviewPendingOpts<Ready>): void {
  host.classList.add('icon-proposals')
  host.setAttribute('aria-busy', 'true')
  host.dataset[`${o.dataPrefix}Pending`] = ''
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'ui-btn'
  cancel.dataset[`${o.dataPrefix}Cancel`] = ''
  cancel.textContent = t('ui.ai.steps.cancel')
  cancel.addEventListener('click', () => o.layers.closePopover())
  footer.append(cancel)
  const drag = o.draggable ? { layers: o.layers, dataKey: `${o.dataPrefix}Drag` } : undefined
  host.append(aiReviewTitle(host, o.title, drag))
  const context = aiReviewContext(o.contextLabel)
  if (context) host.append(context)
  host.append(pendingStatus(o), footer)
}

function pendingStatus(o: AiReviewOpenOpts): HTMLElement {
  const status = document.createElement('p')
  status.className = 'icon-proposals-hint icon-proposals-status'
  status.textContent = t('ui.ai.steps.pendingChars', { n: String(o.count), chars: String(o.chars) })
  return status
}

function renderFailure<Ready>(
  host: HTMLElement,
  o: AiReviewPendingOpts<Ready>,
  text: string,
  onRetry: (() => void) | undefined,
): void {
  host.classList.add('icon-proposals')
  host.dataset[`${o.dataPrefix}Failure`] = ''
  const hint = document.createElement('p')
  hint.className = 'icon-proposals-hint'
  hint.textContent = text
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  if (onRetry) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'ui-btn'
    retry.dataset[`${o.dataPrefix}Retry`] = ''
    retry.textContent = t('ui.ai.steps.retry')
    retry.addEventListener('click', () => {
      o.layers.closePopover()
      onRetry()
    })
    footer.append(retry)
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'ui-btn'
  close.dataset[`${o.dataPrefix}Close`] = ''
  close.textContent = t('ui.ai.steps.close')
  close.addEventListener('click', () => o.layers.closePopover())
  footer.append(close)
  const drag = o.draggable ? { layers: o.layers, dataKey: `${o.dataPrefix}Drag` } : undefined
  host.append(aiReviewTitle(host, o.title, drag))
  const context = aiReviewContext(o.contextLabel)
  if (context) host.append(context)
  host.append(hint, footer)
}
