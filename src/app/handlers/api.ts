/**
 * 机器接口 handler：只把参数递给门面、把回执带回去（结果载荷经 `InvokeResult.result`）。
 * 显式参数、不读光标——这条命令的存在理由就是在没有界面焦点时也能跑。
 */
import type { Handler } from '../../core/infra/ports.ts'

export const API_HANDLERS: Record<string, Handler> = {
  'core.api/insert-markdown': (a, app) => app.apiInsertMarkdown(a),
  'core.api/find-blocks': (a, app) => app.apiFindBlocks(a),
  'core.api/ensure-property': (a, app) => app.apiEnsureProperty(a),
  'core.api/propose-run': (a, app) => app.apiProposeRun(a),
  'core.api/get-block': (a, app) => app.apiGetBlock(a),
  'core.api/render-markdown': (a, app) => app.apiRenderMarkdown(a),
  'core.api/read-asset': (a, app) => app.apiReadAsset(a),
  'core.api/update-block': (a, app) => app.apiUpdateBlock(a),
  'core.api/delete-block': (a, app) => app.apiDeleteBlock(a),
  'core.api/create-page': (a, app) => app.apiCreatePage(a),
  'core.api/ensure-journal': (a, app) => app.apiEnsureJournal(a),
  'core.api/create-query': (a, app) => app.apiCreateQuery(a),
  'core.api/move-block': (a, app) => app.apiMoveBlock(a),
  'core.api/ensure-tag': (a, app) => app.apiEnsureTag(a),
  'core.api/add-choice': (a, app) => app.apiAddChoice(a),
  'core.api/rename-property': (a, app) => app.apiRenameProperty(a),
}
