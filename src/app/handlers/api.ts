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
}
