/**
 * 维护入口：重建全部索引与库内无引用资产清理（都不碰内容表）。
 * 完成是异步的，handler 只发起；报数与失败提示都在 App 门面里收口。
 */
import type { Handler } from '../../core/infra/ports.ts'

export const STORAGE_HANDLERS: Record<string, Handler> = {
  'core/storage/rebuild-indexes': (_args, app) => {
    app.rebuildIndexes()
    return true
  },
  'core/diagnostics/clean-unused-assets': (_args, app) => {
    app.cleanUnusedAssets()
    return true
  },
}
