/**
 * **状态图标左键入口的解析**：点击发生在哪条属性定义上，就由哪条自动化的 click 触发器认领。
 *
 * 只做读侧解析与写侧唯一性判据；执行仍走 `automation/run` 的手动运行链。
 * 一个状态图标至多一条**启用**规则：有两条时不挑先后（不是优先级问题），点击回退到
 * 原有取值菜单，避免一次点击跑出两条互不相关的写入。
 */
import type { Block } from '../model/model.ts'
import { clickPropOf, isClickTrigger, readAutomation, type AutomationDef } from './automation.ts'

export interface ClickRuleMatch {
  ruleId: string
  def: AutomationDef
  propId: string
}

export type ClickRuleLookup =
  | { kind: 'none' }
  | { kind: 'one'; rule: ClickRuleMatch }
  | { kind: 'conflict'; ruleIds: readonly string[] }

/** 当前属性图标该由哪条启用规则处理（无规则／唯一／多条冲突三态） */
export function clickRuleFor(automations: readonly Block[], propId: string): ClickRuleLookup {
  const matches: ClickRuleMatch[] = []
  for (const block of automations) {
    const def = readAutomation(block)
    if (!def || !def.enabled) continue
    const tr = def.triggers.find(isClickTrigger)
    if (!tr || tr.propId !== propId) continue
    matches.push({ ruleId: block.id, def, propId })
  }
  if (matches.length === 0) return { kind: 'none' }
  if (matches.length === 1) return { kind: 'one', rule: matches[0]! }
  return { kind: 'conflict', ruleIds: matches.map((m) => m.ruleId) }
}

/**
 * 写侧唯一性：候选定义启用且带点击触发器时，返回已占用同一状态图标的另一条规则 id。
 * 停用的规则不占位——停用后另一条可以接管；启用时再冲突才拒绝。
 */
export function clickRuleConflict(
  automations: readonly Block[],
  selfId: string,
  def: AutomationDef,
): string | null {
  if (!def.enabled) return null
  const propId = clickPropOf(def)
  if (propId === undefined) return null
  for (const block of automations) {
    if (block.id === selfId) continue
    const other = readAutomation(block)
    if (!other || !other.enabled) continue
    if (clickPropOf(other) === propId) return block.id
  }
  return null
}
