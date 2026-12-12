/**
 * 文档模式的**发现**：不是控件，是一次邀请。
 *
 * 文档契约不住顶栏：状态是父级大纲里的角标，动作是块菜单里的动词，
 * 高频切换走 `⌘⇧O`。这里只负责「用户已经写出一篇文章的形状，但还没开文档」时
 * 给一次非阻塞的邀请——点了才写 `_docMode`，不自动改数据。
 *
 * 判据只读**直接子块**的显式行样式：≥3 行且至少 60% 是 `p/h`。这是「看起来像文章」
 * 的最低证据，不猜更深层，也不因为一两条列表就反复打扰；同一块同一会话只问一次。
 */
import {
  activeView,
  docModeAvailability,
  docModeOf,
  liveChildren,
  locate,
  styleOf,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { CtxKeys } from '../../core/index.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

export interface DocModeOfferDeps {
  getMainEd: () => BlockEditor
  getRegistry: () => Registry
  uiCtx: () => CtxKeys
  /** 中心这一刻真的在编辑器上（表面 tab 打开时编辑器被藏起，邀请不该冒出来） */
  isEditorVisible: () => boolean
  toast: (text: string, action: { label: string; run: () => void }) => void
}

export function setupDocModeOffer(deps: DocModeOfferDeps): {
  maybeOffer: () => void
  scheduleOffer: () => void
} {
  /** 同一块同一会话只邀请一次：拒绝也是一次回答，不追问。 */
  const offered = new Set<string>()
  let timer: number | null = null

  function maybeOffer(): void {
    const ed = deps.getMainEd()
    if (!ed) return
    if (!deps.isEditorVisible()) return
    const id = ed.doc.focusRootId
    if (!id || offered.has(id)) return
    const root = locate(ed.doc, id)?.block ?? ed.store.find(id)
    if (!root || docModeOf(root)) return
    // 表格/卡片激活时文档模式休眠：这一屏不是大纲，邀请没有落点。
    if (activeView(root) !== null) return
    if (!docModeAvailability(root).available) return

    const kids = liveChildren(root)
    if (kids.length < 3) return
    let prose = 0
    for (const kid of kids) {
      const style = styleOf(kid)
      if (style === 'p' || style === 'h') prose++
    }
    if (prose < 3 || prose / kids.length < 0.6) return

    offered.add(id)
    deps.toast(t('ui.doc.offerHint'), {
      label: t('ui.doc.offerAction'),
      run: () => {
        void deps
          .getRegistry()
          .invoke('core.block/toggle-doc-mode', { blockId: id }, 'toast', deps.uiCtx())
      },
    })
  }

  function scheduleOffer(): void {
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      maybeOffer()
    }, 900)
  }

  return { maybeOffer, scheduleOffer }
}
