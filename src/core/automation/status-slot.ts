/**
 * **任务状态规则**：一条普通的手工自动化——手动触发、启用、兜底分支里
 * `core.props/cycle` 指向任务状态属性。
 *
 * 它就是一条库数据（住自动化块、可编辑、可删除），不是系统内建的默认行为；
 * 这里只提供造定义的构造函数，装配层按需要把它写进库。
 */
import type { Block } from '../model/model.ts'
import { TASK_STATUS_PROP_ID } from '../props/props.ts'
import { canonicalAutomation, mkAutomationBlock, type AutomationDef } from './automation.ts'

/** 普通手动规则：启用、兜底分支（无 `when`）→ cycle 任务状态 */
export function statusSlotDef(): AutomationDef {
  return {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }] }],
  }
}

/** 规则块（名字是内容，由调用方本地化后传入） */
export function statusSlotBlock(name: string): Block {
  return mkAutomationBlock({
    name,
    icon: 'lucide:circle-check',
    def: canonicalAutomation(statusSlotDef()),
  })
}
