/**
 * 导出类 handler：只报「导出哪一块、哪种格式」，装载与剪贴板都在 App 门面里。
 *
 * 目标集走 `targetsOfThisCall`：显式目标（记录面批量菜单）→ 块选区（正文多选）→
 * 显式 `blockId`（块菜单）；三档都没有才退当前页。**不退光标**，也不吃跨块文字选区
 * ——命令面板里的「导出」是导这一页，不是导用户正在划的字。
 */
import { foldStateOf, type FoldState } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { App, Handler } from '../../core/infra/ports.ts'
import type { RowFilterInput } from '../../view/editor/row-projection.ts'
import { S, targetsOfThisCall } from './shared.ts'

/**
 * **调用那一刻的呈现快照**（活动编辑器现拍：折叠走 `foldStateOf` 含聚焦根豁免，
 * 筛选走行投影的现行规格＋保护集——与屏上所见同一份答案）。
 * 一样都没开 ⇒ `undefined`（导出的回落＝全展开、不筛）。
 * 记录面（显式目标集／`surface:'record'`）不拍：那里的折叠住在宿主实例里、
 * 不在活动编辑器的 Doc 上，拍过来会把正文的折叠误用到记录行上。
 */
const presentationOf = (
  app: App,
): { folded?: FoldState; bodyFolded?: FoldState; filter?: RowFilterInput } | undefined => {
  const out: { folded?: FoldState; bodyFolded?: FoldState; filter?: RowFilterInput } = {}
  const doc = app.ed.doc
  if (doc) {
    const folded = foldStateOf(doc)
    if (Object.keys(folded).length > 0) out.folded = folded
    if (doc.bodyFolded !== undefined && Object.keys(doc.bodyFolded).length > 0) out.bodyFolded = doc.bodyFolded
  }
  const spec = app.ed.rowsProjection?.filterSpec() ?? null
  if (spec) out.filter = { ...spec, protect: app.ed.rowsProjection?.protectNow() }
  return Object.keys(out).length > 0 ? out : undefined
}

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
    const call = targetsOfThisCall(a, app, { caret: false, textCoverage: false })
    const targets = call?.ids ?? []
    // 一块和一组走同一条渲染：`copyImage` 的导出面本来就按根序列叠多棵子树
    const ids = targets.length > 0 ? targets : [app.activePageId()].filter((id) => id !== '')
    if (ids.length === 0) {
      app.toast(t('err.exportNoPage'), 'warn')
      return false
    }
    const fromRecord = call?.from === 'explicit' || S(a.surface) === 'record'
    app.copyImage(ids, fromRecord ? undefined : presentationOf(app))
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
