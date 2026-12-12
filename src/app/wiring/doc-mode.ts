/**
 * 中心顶栏的**文档模式两态**：只在「有中心聚焦根 ＋ 大纲激活」时露面，
 * 写的是**聚焦根**的 `_docMode`。
 *
 * 呈现本身不在这里派生——编辑器只按 `focusSurface` ＋ 单根算出 `presentation`
 * （见 `BlockEditor.syncPresentation`），这里只把它的结果画成一颗两态按钮。
 */
import { activeView, locate } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { CtxKeys } from '../../core/index.ts'
import type { Chrome } from '../../ui/chrome/chrome.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

export interface DocModeDeps {
  chrome: () => Chrome
  getMainEd: () => BlockEditor
  getRegistry: () => Registry
  uiCtx: () => CtxKeys
}

export function setupDocMode(deps: DocModeDeps): { refresh: () => void } {
  const button = deps.chrome().centerDocModeEl

  const focusRoot = (): { id: string; doc: boolean } | null => {
    const ed = deps.getMainEd()
    if (!ed) return null
    const id = ed.doc.focusRootId
    if (!id) return null
    const root = locate(ed.doc, id)?.block ?? ed.store.find(id)
    if (!root) return null
    // 非大纲视图（表格／卡片）激活时文档模式休眠：开关也不出现
    if (activeView(root) !== null) return null
    return { id, doc: ed.presentation === 'document' }
  }

  function refresh(): void {
    const target = focusRoot()
    button.hidden = target === null
    if (!target) return
    button.dataset.mode = target.doc ? 'document' : 'outline'
    button.setAttribute('aria-pressed', target.doc ? 'true' : 'false')
    button.textContent = t(target.doc ? 'ui.doc.modeDocument' : 'ui.doc.modeOutline')
    button.dataset.tip = t('ui.doc.toggleTip')
    button.setAttribute('aria-label', t('ui.doc.toggleTip'))
  }

  button.addEventListener('click', () => {
    const target = focusRoot()
    if (!target) return
    deps.getRegistry().invoke('core.block/toggle-doc-mode', { blockId: target.id }, 'topbar', deps.uiCtx())
  })

  return { refresh }
}
