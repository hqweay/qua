/**
 * 维护入口：只碰派生表，不碰内容。
 * 重建是异步的，handler 只发起；报数与失败提示都在 App 门面里收口。
 */
import type { Handler } from '../../core/infra/ports.ts'

export const STORAGE_HANDLERS: Record<string, Handler> = {
  'core/storage/reindex-derived': (_args, app) => {
    app.reindexDerived()
    return true
  },
}
