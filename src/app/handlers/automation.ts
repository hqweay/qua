/**
 * 自动化与树结构的 handler。
 *
 * `core.tree/*` 是**id 绑定**的机器形状（`core.editor/insert-block` 绑光标，
 * 不可当步骤用）；参数由自动化步骤与机器接口给，面板裸按只会「未处理」⇒ 不进面板。
 */
import type { Handler } from '../../core/infra/ports.ts'
import { tagPinOf } from '../../core/storage/prefs.ts'
import { curBlock, S, targetsOfThisCall } from './shared.ts'

export const AUTOMATION_HANDLERS: Record<string, Handler> = {
  'core.automation/create': (a, app) => {
    if (a.tagId !== undefined && !S(a.tagId)) return false
    return app.createAutomation(S(a.name), S(a.tagId) || undefined) !== ''
  },
  /**
   * 块菜单「我的自动化…」：目标优先用菜单请求显式给的 `blockId`（记录面没有光标）；
   * 没有才退回当前块（键位/斜杠兜底）。打开菜单本身不写库。
   */
  'core.automation/menu': (a, app) => {
    const blockId = S(a.blockId) || curBlock(app)
    if (!blockId) return false
    app.openAutomationMenu(blockId)
    return true
  },
  /** 固定到命令面板：库态偏好，跟库同步；不写块、不入撤销栈 */
  'core.automation/pin': (a, app) => {
    const automationId = S(a.automationId)
    if (automationId === '') return false
    return app.setAutomationPinned(automationId, a.on !== false)
  },
  /** 加入/移出斜杠菜单：库态偏好，跟库同步；不写块、不入撤销栈 */
  'core.automation/slash-pin': (a, app) => {
    const automationId = S(a.automationId)
    if (automationId === '') return false
    return app.setAutomationSlashPinned(automationId, a.on !== false)
  },
  'core.automation/tag-pin': ({ tagId, on, ...raw }, app) => {
    if (typeof tagId !== 'string' || !tagId || (on !== undefined && typeof on !== 'boolean')) return false
    if (on === false) return Object.keys(raw).length === 0 && app.setAutomationTagPin(tagId, null)
    const pin = tagPinOf(raw)
    return pin !== null && app.setAutomationTagPin(tagId, pin)
  },
  /**
   * 手动链目标：显式 `blockId` 优先（菜单/面板给的）；没有就看块选区——
   * 多选走 `run-targets`（整批一步撤销），单选/无选区仍走当前块。
   *
   * ⚠️ 一个动作有多个入口时，新目标来源要逐入口接：这里读块选区，命令面板按
   *   `args.targetIds` 传同一份 `selectedRootIds()`。键位入口没有 args，只能由
   *   handler 读运行时状态；少接一处时两边各自成立，只在切换入口时暴露
   *   （面板能跑多选、⌘↵ 只跑当前块，写进的数据还都是对的——测试也抓不到）。
   *   判据住在 `shared.ts` 的 `targetBlock` 产地，别为每个入口各造一条命令。
   */
  'core.automation/run-click': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (blockId === '' || propId === '') return false
    return app.runAutomationOnClick(blockId, propId)
  },
  'core.automation/run': (a, app) => {
    const automationId = S(a.automationId)
    if (automationId === '') return false
    /**
     * 目标与其它块命令同一份判据：显式 targetIds → 块选区（菜单灌进来的 blockId
     * 只有落在选区里才算选区）→ 跨块文字覆盖 → 单块/光标。多块走整批（一步撤销），
     * 单块仍走光标路径（输入包在触发那一刻定格）。
     */
    const t0 = targetsOfThisCall(a, app)
    if (!t0) return false
    if (t0.from !== 'single' && t0.ids.length > 1) return app.runAutomationTargets(automationId, t0.ids) !== null
    return app.runAutomationAtCaret(automationId, t0.ids[0] ?? curBlock(app) ?? undefined)
  },
  /** 显式目标集（多选）：args.targetIds 已由面板按 selectedRootIds 去重父子 */
  'core.automation/run-targets': (a, app) => {
    const automationId = S(a.automationId)
    const ids = a.targetIds
    if (automationId === '' || !Array.isArray(ids) || ids.length === 0) return false
    return app.runAutomationTargets(automationId, ids.map(String)) !== null
  },
  /** 批量运行：选择器算好的全库目标集按 `args.targetIds` 传入；缺省退回内存工作集口径 */
  'core.automation/run-batch': (a, app) => {
    const automationId = S(a.automationId)
    if (automationId === '') return false
    const ids = a.targetIds
    const targets = Array.isArray(ids) ? ids.map(String) : undefined
    return app.runAutomationBatch(automationId, targets) !== null
  },
  'core.automation/toggle-enabled': (a, app) => {
    const automationId = S(a.automationId)
    if (automationId === '') return false
    return app.toggleAutomation(automationId, a.on === undefined ? undefined : a.on === true)
  },
  'core.automation/set-def': (a, app) => {
    const automationId = S(a.automationId)
    const def = a.def
    if (automationId === '' || !def || typeof def !== 'object') return false
    return app.setAutomationDef(automationId, def as import('../../core/automation/automation.ts').AutomationDef)
  },
  'core.tree/move': (a, app) => {
    const blockId = S(a.blockId)
    if (blockId === '') return false
    const parent = S(a.parentId)
    const position = typeof a.position === 'number' && Number.isFinite(a.position) ? a.position : undefined
    return app.treeMove(blockId, parent === '' ? null : parent, position)
  },
}
