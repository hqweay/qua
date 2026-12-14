/**
 * 导出类 handler：只报「导出哪一块、哪种格式」，装载与剪贴板都在 App 门面里。
 *
 * 目标集走 `targetsOfThisCall`：显式目标（记录面批量菜单）→ 块选区（正文多选）→
 * 显式 `blockId`（块菜单）；三档都没有才退当前页。**不退光标**，也不吃跨块文字选区
 * ——命令面板里的「导出」是导这一页，不是导用户正在划的字。
 */
import { t } from '../../core/infra/msg.ts'
import type { Handler } from '../../core/infra/ports.ts'
import { targetsOfThisCall } from './shared.ts'

export const EXPORT_HANDLERS: Record<string, Handler> = {
  'core.export/markdown-outline': (a, app) => {
    const targets = targetsOfThisCall(a, app, { caret: false, textCoverage: false })?.ids ?? []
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
    const targets = targetsOfThisCall(a, app, { caret: false, textCoverage: false })?.ids ?? []
    // 一块和一组走同一条渲染：`copyImage` 的导出面本来就按根序列叠多棵子树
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
