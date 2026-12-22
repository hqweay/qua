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
import { aiReviewTitle, openAiReviewPending, type AiReviewOpenOpts, type AiReviewPending } from './ai-review.ts'
import type { Layers } from './layers.ts'

export interface AiTextReady {
  text: string
  /** 插入为子块（宿主写库并提示）；点完浮层自关 */
  onInsert: () => void
  /** 复制全文（宿主写剪贴板并提示）；浮层留着，方便再插入 */
  onCopy: () => void
}

export type AiTextPendingOpts = AiReviewOpenOpts
export type AiTextPending = AiReviewPending<AiTextReady>

/** 先开进度面，结果回来就在同一处换成全文——不用瞬时 toast 报一个长请求 */
export function openAiTextPending(o: AiTextPendingOpts): AiTextPending {
  return openAiReviewPending<AiTextReady>({
    ...o,
    dataPrefix: 'aiText',
    title: 'ui.ai.text.title',
    draggable: true,
    render: renderText,
  })
}

function renderText(host: HTMLElement, ready: AiTextReady, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.dataset.aiTextReady = ''
  const title = aiReviewTitle(host, 'ui.ai.text.title', { layers, dataKey: 'aiTextDrag' })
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
