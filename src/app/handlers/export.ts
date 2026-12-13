/**
 * 导出类 handler：只报「导出哪一块、哪种格式」，装载与剪贴板都在 App 门面里。
 *
 * 命令面板不带参数 ⇒ 当前页；块菜单带目标 ⇒ 目标块（大纲只是多根大纲序列化，
 * 与「复制块正文」同一份子树，只是换 Markdown 那一味）。
 */
import { t } from '../../core/infra/msg.ts'
import type { Handler } from '../../core/infra/ports.ts'
import { S, targetIdsOf } from './shared.ts'

export const EXPORT_HANDLERS: Record<string, Handler> = {
  'core.export/markdown-outline': (a, app) => {
    const targets = [...new Set([...targetIdsOf(a.targetIds), ...(S(a.blockId) ? [S(a.blockId)] : [])])]
    if (targets.length > 0) {
      app.copyBlocks(targets, { markdown: true })
      return true
    }
    const id = app.activePageId()
    if (id === '') {
      app.toast(t('err.exportNoPage'), 'warn')
      return false
    }
    app.copyMarkdown(id, 'markdown-outline')
    return true
  },
  'core.export/image': (a, app) => {
    const targets = [...new Set([...targetIdsOf(a.targetIds), ...(S(a.blockId) ? [S(a.blockId)] : [])])]
    const ids = targets.length > 0 ? targets : [app.activePageId()].filter((id) => id !== '')
    if (ids.length === 0) {
      app.toast(t('err.exportNoPage'), 'warn')
      return false
    }
    app.copyImage(ids)
    return true
  },
  'core.export/markdown-document': (_a, app) => {
    const id = app.activePageId()
    if (id === '') {
      app.toast(t('err.exportNoPage'), 'warn')
      return false
    }
    app.copyMarkdown(id, 'markdown-document')
    return true
  },
}
