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
import { openAiReviewPending, type AiReviewLivePending, type AiReviewLivePreview, type AiReviewOpenOpts } from './ai-review.ts'
import type { Layers } from './layers.ts'
import { createMarkdownStreamRenderer } from './assistant-markdown.ts'

export interface AiTextReady {
  text: string
  /** 插入为子块（宿主写库并提示）；点完浮层自关 */
  onInsert: () => void
  /** 复制全文（宿主写剪贴板并提示）；浮层留着，方便再插入 */
  onCopy: () => void
}

export type AiTextPendingOpts = AiReviewOpenOpts
export type AiTextPending = AiReviewLivePending<AiTextReady>

/** 先开进度面，结果回来就在同一处换成全文——不用瞬时 toast 报一个长请求 */
export function openAiTextPending(o: AiTextPendingOpts): AiTextPending {
  return openAiReviewPending<AiTextReady>({
    ...o,
    dataPrefix: 'aiText',
    title: 'ui.ai.text.title',
    draggable: true,
    createPendingPreview: createTextPreview,
  })
}

function createTextPreview(host: HTMLElement, layers: Layers): AiReviewLivePreview<AiTextReady> {
  const body = document.createElement('div')
  body.className = 'ai-text-body batch-markdown'
  body.dataset.aiTextBody = ''
  const footer = host.querySelector<HTMLElement>('.icon-proposals-footer')!
  host.insertBefore(body, footer)
  const stream = createMarkdownStreamRenderer(body)
  return {
    update: (text) => stream.update(text),
    finish(ready) {
      const top = body.scrollTop
      const offsets = Array.from(body.querySelectorAll<HTMLElement>('.md-table'), table => [table, table.scrollLeft] as const)
      stream.finish(ready.text)
      host.dataset.aiTextReady = ''
      host.querySelector('.icon-proposals-status')?.remove()
      showTextActions(footer, ready, layers, body)
      body.scrollTop = top
      for (const [table, left] of offsets) if (table.isConnected) table.scrollLeft = left
    },
    dispose: () => stream.reset(),
  }
}

function showTextActions(
  footer: HTMLElement,
  ready: AiTextReady,
  layers: Layers,
  body: HTMLElement,
): void {
  const formatted = document.createDocumentFragment()
  let view: 'formatted' | 'source' = 'formatted'
  const source = document.createElement('button')
  source.type = 'button'
  source.className = 'ui-btn'
  source.dataset.aiTextSource = ''
  source.setAttribute('aria-pressed', 'false')
  source.textContent = t('ui.ai.text.source')
  source.addEventListener('click', () => {
    const top = body.scrollTop
    view = view === 'formatted' ? 'source' : 'formatted'
    if (view === 'source') {
      while (body.firstChild) formatted.append(body.firstChild)
      body.classList.remove('batch-markdown')
      body.textContent = ready.text
    } else {
      body.classList.add('batch-markdown')
      body.replaceChildren(formatted)
    }
    source.setAttribute('aria-pressed', String(view === 'source'))
    source.textContent = t(view === 'source' ? 'ui.ai.text.formatted' : 'ui.ai.text.source')
    body.scrollTop = top
  })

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
  footer.replaceChildren(source, insert, copy, close)
}
