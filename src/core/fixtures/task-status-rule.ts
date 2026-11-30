/**
 * 任务状态规则：一条**普通**自动化（手动、启用、兜底分支 → cycle 任务状态）。
 *
 * 它就是一条库数据（住自动化块、可编辑、可删除），种子只负责提供初值。
 * id 由造块时生成、不固定；种子把生成的 id 交给装配层写库态键位覆盖，
 * 效果与用户在设置里自己绑键完全一样，删了就删了。
 */
import type { Block } from '../model/model.ts'
import { TASK_STATUS_PROP_ID } from '../props/props.ts'
import { canonicalAutomation, mkAutomationBlock, type AutomationDef } from '../automation/automation.ts'

/** 普通手动规则：启用、兜底分支（无 `when`）→ cycle 任务状态 */
export function taskStatusRuleDef(): AutomationDef {
  return {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }] }],
  }
}

/** 规则块（名字是内容，由调用方本地化后传入） */
export function taskStatusRule(name: string): Block {
  return mkAutomationBlock({
    name,
    icon: 'lucide:circle-check',
    def: canonicalAutomation(taskStatusRuleDef()),
  })
}

/** 这条规则在库态键位表里的身份（`bindingIdOf` 的同形写法） */
export function taskRuleKeyId(automationId: string): string {
  return `core.automation/run|${JSON.stringify({ automationId })}`
}
