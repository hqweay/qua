/**
 * 编辑区块拖进助手输入区的落点：只把真实内部拖拽的块 id 整组交给助手，
 * 原块不移动、不编辑、不进撤销；接收方在 `textarea.batch-question` 上监听
 * `qua-assistant-add`，`preventDefault()` 表示材料已收下。
 *
 * 复用 `view/dnd.ts` 的同一次拖拽记忆与 `bindDropTarget`：悬停期只有记忆可读，
 * 落手时还要核对载荷 id 与活动拖拽一致、所有 id 都在当前库，外部/跨库伪造一律拒绝。
 */
import { ASSISTANT_ADD_EVENT } from '../../core/ai/assistant-material.ts'
import { t } from '../../core/infra/msg.ts'
import {
  bindDropTarget,
  currentDraggedBlockIds,
  currentDraggedId,
  hasBlockPayload,
  isBlockId,
} from '../../view/dnd.ts'

export { ASSISTANT_ADD_EVENT }

export interface AssistantBlocksDetail {
  kind: 'blocks'
  ids: string[]
  inline: true
}

export interface AssistantDropDeps {
  /** 这个 id 是不是当前库里的块：拒绝别的库或伪造 id */
  hasBlock: (id: string) => boolean
}

export interface AssistantDropInput {
  /** 落手期 `dataTransfer` 读出的块 id（悬停期传活动拖拽 id） */
  payloadId: string | null
  /** `view/dnd.ts` 记着的当前块拖拽 id */
  activeId: string | null
  /** `view/dnd.ts` 记着的本次拖拽整组（含多选最上层根） */
  group: readonly string[]
  hasBlock: (id: string) => boolean
}

/**
 * 把一次落手解析成要交给助手的整组 id；不是本次内部真实拖拽、载荷不匹配、
 * 形状不对、重复或不在当前库时返回 `null`（整组拒绝，不静默过滤半组）。
 */
export function assistantDropBlocks(o: AssistantDropInput): string[] | null {
  const { payloadId, activeId, group, hasBlock } = o
  if (!isBlockId(payloadId) || activeId !== payloadId) return null
  const source = group.length > 0 ? group : [payloadId]
  const seen = new Set<string>()
  const ids: string[] = []
  for (const id of source) {
    if (!isBlockId(id) || seen.has(id) || !hasBlock(id)) return null
    seen.add(id)
    ids.push(id)
  }
  return ids.length > 0 ? ids : null
}

/**
 * 对面板的问题输入框派发接收事件；返回 `true` 仅当接收方调用了 `preventDefault()`。
 * `ids` 复制一份再交出去，接收方改 detail 不会反过来改拖拽记忆。
 */
export function offerAssistantBlocks(question: EventTarget, ids: readonly string[]): boolean {
  const detail: AssistantBlocksDetail = { kind: 'blocks', ids: [...ids], inline: true }
  const event = new CustomEvent<AssistantBlocksDetail>(ASSISTANT_ADD_EVENT, {
    cancelable: true,
    bubbles: true,
    detail,
  })
  return !question.dispatchEvent(event)
}

function questionOf(composer: HTMLElement): HTMLTextAreaElement | null {
  const question = composer.querySelector<HTMLTextAreaElement>('textarea.batch-question')
  if (!question || question.disabled || question.hidden) return null
  const panel = composer.closest<HTMLElement>('.ai-batch')
  if (!panel || panel.hidden || composer.hidden) return null
  return question
}

function hintText(): string {
  const n = Math.max(1, currentDraggedBlockIds().length)
  return t('ui.dnd.assistantBlocks', { n })
}

function bindComposer(composer: HTMLElement, deps: AssistantDropDeps): () => void {
  let marked = false
  const unmark = (): void => {
    if (!marked) return
    delete composer.dataset.assistantDrop
    marked = false
  }
  const dropContext = (id: string): { question: HTMLTextAreaElement; ids: string[] } | null => {
    const question = questionOf(composer)
    if (!question) return null
    const ids = assistantDropBlocks({
      payloadId: id,
      activeId: currentDraggedId(),
      group: currentDraggedBlockIds(),
      hasBlock: deps.hasBlock,
    })
    return ids ? { question, ids } : null
  }

  const unbindTarget = bindDropTarget(composer, {
    kind: 'block',
    accept: (id) => dropContext(id) !== null,
    targetId: () => null,
    hint: () => hintText(),
    // 助手只收引用、不搬走原文：光标用 copy，与落手语义一致
    effect: () => 'copy',
    mark: () => {
      marked = true
      composer.dataset.assistantDrop = '1'
    },
    unmark,
    onDrop: (id) => {
      const context = dropContext(id)
      if (!context) return
      offerAssistantBlocks(context.question, context.ids)
    },
  })

  // 被拒/外部伪造的块载荷不许落成 textarea 里的块 id 文本；已接受的落点已 preventDefault
  const swallow = (e: DragEvent): void => {
    if (e.defaultPrevented || !hasBlockPayload(e.dataTransfer)) return
    e.preventDefault()
    if (e.type === 'dragover') {
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
    } else {
      e.stopPropagation()
    }
  }
  composer.addEventListener('dragover', swallow)
  composer.addEventListener('drop', swallow)

  // 拖拽可能在 composer 之外结束（Esc / 别处 drop），清掉残留高亮
  document.addEventListener('dragend', unmark, true)
  document.addEventListener('drop', unmark, true)
  window.addEventListener('blur', unmark)

  return () => {
    unbindTarget()
    composer.removeEventListener('dragover', swallow)
    composer.removeEventListener('drop', swallow)
    document.removeEventListener('dragend', unmark, true)
    document.removeEventListener('drop', unmark, true)
    window.removeEventListener('blur', unmark)
    unmark()
  }
}

function touchesComposer(records: MutationRecord[], root: HTMLElement): boolean {
  for (const record of records) {
    const target = record.target
    if (target instanceof Element && target.closest('.ai-batch')) return true
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (!(node instanceof Element)) continue
      if (node.matches('.ai-batch, .batch-composer')) return true
      if (target === root && node.querySelector('.ai-batch, .batch-composer')) return true
    }
  }
  return false
}

/** 监听 `.ai-batch .batch-composer` 的挂载/卸载并绑定落点；返回解绑函数 */
export function setupAssistantDrop(deps: AssistantDropDeps): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {}
  }
  const root = document.body ?? document.documentElement
  if (!root) return () => {}

  const bound = new Map<HTMLElement, () => void>()
  const sync = (): void => {
    const current = new Set<HTMLElement>()
    for (const composer of document.querySelectorAll<HTMLElement>('.ai-batch .batch-composer')) {
      current.add(composer)
      if (bound.has(composer)) continue
      bound.set(composer, bindComposer(composer, deps))
    }
    for (const [composer, dispose] of [...bound]) {
      if (current.has(composer)) continue
      dispose()
      bound.delete(composer)
    }
  }

  sync()
  const observer = new MutationObserver((records) => {
    if (touchesComposer(records, root)) sync()
  })
  // 挂载/卸载更新绑定；同步过滤掉编辑器内部重渲染（target 不在面板内、节点也不匹配），
  // 不会为每次子树变更扫整棵 body。
  observer.observe(root, { childList: true, subtree: true })

  return () => {
    observer.disconnect()
    for (const dispose of bound.values()) dispose()
    bound.clear()
  }
}
