/**
 * 导出类 handler：只报「导出哪一块、哪种格式」，装载与剪贴板都在 App 门面里。
 *
 * 当前入口是命令面板；导出的对象是**当前页**。块级导出等真实需求出现再加参数，
 * 不先造一个「可以导出任意块」的入口（那会把「当前对象是谁」的问题带进命令层）。
 */
import { t } from '../../core/infra/msg.ts'
import type { Handler } from '../../core/infra/ports.ts'

export const EXPORT_HANDLERS: Record<string, Handler> = {
  'core.export/markdown-outline': (_a, app) => {
    const id = app.activePageId()
    if (id === '') {
      app.toast(t('err.exportNoPage'), 'warn')
      return false
    }
    app.copyMarkdown(id, 'markdown-outline')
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
