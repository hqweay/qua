/**
 * **AI 文本配方的审阅面**：「正在问模型」→「模型回的全文」在同一张浮层里就地换。
 *
 * 与步骤审阅面同构，动作不同：这里没有要执行的步骤，审的是模型的话本身。
 * 主动作是插入为子块（进库），复制是次出口；关掉浮层即不落盘。
 * 本组件不碰数据库：插入与复制都由宿主回调落地，回调失败与否由宿主自己提示。
 *
 * 样式复用提案浮层那一族（`icon-proposals-*`）：几何与层级已经验过，不为一份
 * 新表另造一套类名；契约靠 `data-ai-text-*` 区分。
 */
import { t } from '../../core/infra/msg.ts'
import type { Layers } from './layers.ts'

export interface AiTextReady {
  text: string
  /** 插入为子块（宿主写库并提示）；点完浮层自关 */
  onInsert: () => void
  /** 复制全文（宿主写剪贴板并提示）；浮层留着，方便再插入 */
  onCopy: () => void
}

export interface AiTextPendingOpts {
  layers: Layers
  anchor: DOMRect | null
  trigger?: HTMLElement
  count: number
  onCancel: () => void
}

export interface AiTextPending {
  fill(ready: AiTextReady): boolean
  fail(text: string, onRetry?: () => void): boolean
}

/** 先开进度面，结果回来就在同一处换成全文——不用瞬时 toast 报一个长请求 */
export function openAiTextPending(o: AiTextPendingOpts): AiTextPending {
  let host: HTMLElement | null = null
  let closed = false
  o.layers.openPopover(
    (box) => {
      host = box
      renderPending(box, o.count, o.layers)
    },
    o.anchor,
    () => {
      closed = true
      o.onCancel()
    },
    o.trigger ? { el: o.trigger } : undefined,
  )
  return {
    fill: (ready) => {
      if (closed || !host) return false
      host.removeAttribute('aria-busy')
      host.replaceChildren()
      renderText(host, ready, o.layers)
      return true
    },
    fail: (text, onRetry) => {
      if (closed || !host) return false
      host.removeAttribute('aria-busy')
      host.replaceChildren()
      renderFailure(host, text, onRetry, o.layers)
      return true
    },
  }
}

function renderPending(host: HTMLElement, count: number, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.setAttribute('aria-busy', 'true')
  host.dataset.aiTextPending = ''
  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.text.title')
  const status = document.createElement('p')
  status.className = 'icon-proposals-hint icon-proposals-status'
  status.textContent = t('ui.ai.steps.pending', { n: String(count) })
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'ui-btn'
  cancel.dataset.aiTextCancel = ''
  cancel.textContent = t('ui.ai.steps.cancel')
  cancel.addEventListener('click', () => layers.closePopover())
  footer.append(cancel)
  host.append(title, status, footer)
}

function renderFailure(host: HTMLElement, text: string, onRetry: (() => void) | undefined, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.dataset.aiTextFailure = ''
  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.text.title')
  const hint = document.createElement('p')
  hint.className = 'icon-proposals-hint'
  hint.textContent = text
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  if (onRetry) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'ui-btn'
    retry.dataset.aiTextRetry = ''
    retry.textContent = t('ui.ai.steps.retry')
    retry.addEventListener('click', () => {
      layers.closePopover()
      onRetry()
    })
    footer.append(retry)
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'ui-btn'
  close.dataset.aiTextClose = ''
  close.textContent = t('ui.ai.steps.close')
  close.addEventListener('click', () => layers.closePopover())
  footer.append(close)
  host.append(title, hint, footer)
}

function renderText(host: HTMLElement, ready: AiTextReady, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.dataset.aiTextReady = ''
  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.text.title')
  const body = document.createElement('div')
  body.className = 'ai-text-body'
  body.dataset.aiTextBody = ''
  body.textContent = ready.text

  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const insert = document.createElement('button')
  insert.type = 'button'
  insert.className = 'ui-btn icon-proposals-apply'
  insert.dataset.aiTextInsert = ''
  insert.textContent = t('ui.ai.text.insertChild')
  insert.addEventListener('click', () => {
    layers.closePopover()
    ready.onInsert()
  })
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = 'ui-btn'
  copy.dataset.aiTextCopy = ''
  copy.textContent = t('ui.ai.text.copy')
  copy.addEventListener('click', () => ready.onCopy())
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'ui-btn'
  close.dataset.aiTextClose = ''
  close.textContent = t('ui.ai.steps.close')
  close.addEventListener('click', () => layers.closePopover())
  footer.append(insert, copy, close)
  host.append(title, body, footer)
}
