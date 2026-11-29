/**
 * **默认状态槽**（决策 407 的「方案 2」）：一个键绑到槽 `status`，
 * 槽内一条无 `when` 的兜底规则，步骤是 `core.props/cycle` 指向任务状态。
 *
 * 规则是**库数据**（住自动化块、可编辑、可删除），不是代码里的内建 toggle：
 * 用户删掉它之后不自动重建，靠库设置标记 `status-slot-installed` 记住「已经装过」。
 *
 * 这里只造定义/块与判重，不碰事务与设置端口——装配层负责一次性 ensure。
 */
import type { Block } from '../model/model.ts'
import { TASK_STATUS_PROP_ID } from '../props/props.ts'
import { canonicalAutomation, mkAutomationBlock, readAutomation, type AutomationDef } from './automation.ts'

/** 快捷键槽名：与设置里的「快捷键：status」同一份身份 */
export const STATUS_SLOT = 'status'

/** 库设置里的一次性标记：装过就不再自动重建（用户删除是最终决定） */
export const STATUS_SLOT_INSTALLED_KEY = 'status-slot-installed'

/** 默认规则：手动触发、启用、无 `when`（兜底）→ cycle 任务状态 */
export function statusSlotDef(): AutomationDef {
  return {
    enabled: true,
    triggers: ['manual'],
    shortcut: { slot: STATUS_SLOT, priority: 100 },
    steps: [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }],
  }
}

/** 默认规则块（名字是内容，由调用方本地化后传入） */
export function statusSlotBlock(name: string): Block {
  return mkAutomationBlock({
    name,
    icon: 'lucide:circle-check',
    def: canonicalAutomation(statusSlotDef()),
  })
}

/** 库里已经有没有这个槽的规则（只看形状，不看启用） */
export function hasStatusSlot(automations: readonly Block[]): boolean {
  return automations.some((b) => readAutomation(b)?.shortcut?.slot === STATUS_SLOT)
}

/** 槽的默认键：只有默认槽自带；其余槽由用户在设置里绑 */
export function shortcutDefaultKey(slot: string): string | null {
  return slot === STATUS_SLOT ? 'mod+enter' : null
}

export interface StatusSlotInstall {
  /** 库设置标记是否已在（装过就不再动） */
  installed: () => Promise<boolean>
  /** 当前库里的自动化块 */
  automations: () => readonly Block[]
  /** 建一条默认规则块（装配层负责事务/落盘） */
  create: (name: string) => void
  /** 写入一次性标记；失败返回 false（下次启动会看到规则已在，只补标记） */
  markInstalled: () => Promise<boolean>
  /** 规则块的显示名（内容，装配层按当前语言给） */
  name: string
}

export type StatusSlotInstallResult = 'installed' | 'existing' | 'skipped' | 'unmarked'

/**
 * 一次性安装：标记已在 ⇒ 跳过（用户删掉规则后不重建）；
 * 没有标记 ⇒ 缺规则就建一条，然后写标记。
 */
export async function installStatusSlotOnce(deps: StatusSlotInstall): Promise<StatusSlotInstallResult> {
  if (await deps.installed()) return 'skipped'
  const created = !hasStatusSlot(deps.automations())
  if (created) deps.create(deps.name)
  return (await deps.markInstalled()) ? (created ? 'installed' : 'existing') : 'unmarked'
}
