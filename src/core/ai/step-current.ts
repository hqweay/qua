/**
 * **「现状 → 提案」的读侧投影**（纯函数，零 I/O）：审阅面要不要默认保留一格。
 *
 * 写侧默认保守：一格已经有值且提案不同 ⇒ 那一步默认不勾，用户勾上才覆盖。
 * 新增标签是加元素、不是覆盖，所以永远不占这个默认；图标与属性值才需要判断。
 *
 * 为什么不在 UI 里现算：现值、选项 id → 名字、标签 id → 名字这些判据都已经各有一份，
 * 放到这里注入依赖、单测钉住，改一个显示面不会算出第三种答案。
 */
import type { AutomationStep } from '../automation/automation.ts'
import { sameValue } from '../infra/same-value.ts'
import { propValueText } from '../props/value-display.ts'
import type { PropKind } from '../props/props.ts'

export type AiStepCurrent =
  | { kind: 'icon'; value: string }
  | { kind: 'text'; display: string }

export interface AiStepCurrentView {
  current?: AiStepCurrent
  /** 已有值且与提案不同：审阅面默认保留，用户勾选才覆盖 */
  conflict: boolean
}

export interface AiStepCurrentDeps {
  blockProps(blockId: string): Record<string, unknown> | undefined
  propDef(propId: string): { id: string; kind: PropKind } | undefined
  choices(propId: string): readonly { id: string; label: string }[]
  tagName(tagId: string): string
}

function textOf(raw: unknown, def: { id: string; kind: PropKind } | undefined, deps: AiStepCurrentDeps): string {
  const one = (v: unknown): string =>
    typeof v === 'string' && def ? propValueText(def, v, { choices: deps.choices }) ?? v : String(v)
  return Array.isArray(raw) ? raw.map(one).join('、') : one(raw)
}

/** 一步的现值及是否占用「已有值」——审的是同一步，不能另算一套 */
export function stepCurrentView(step: AutomationStep, deps: AiStepCurrentDeps): AiStepCurrentView {
  const blockId = String(step.args.blockId ?? '')
  const props = deps.blockProps(blockId)
  if (step.cmd === 'core.block/set-icon') {
    const raw = typeof props?._icon === 'string' ? props._icon : ''
    const proposed = String(step.args.icon ?? '')
    return { current: { kind: 'icon', value: raw }, conflict: raw !== '' && raw !== proposed }
  }
  if (step.cmd === 'core.props/set-value') {
    const propId = String(step.args.propId ?? '')
    const raw = props?.[propId]
    if (raw === undefined || raw === null || raw === '') return { conflict: false }
    const def = deps.propDef(propId)
    return {
      current: { kind: 'text', display: textOf(raw, def, deps) },
      conflict: !sameValue(raw, step.args.value),
    }
  }
  if (step.cmd === 'core.props/clear-value') {
    const propId = String(step.args.propId ?? '')
    const raw = props?.[propId]
    if (raw === undefined || raw === null || raw === '') return { conflict: false }
    const def = deps.propDef(propId)
    // 删掉一个已有值＝与现状不同 ⇒ 占「已有值默认保留」，用户勾上才清
    return { current: { kind: 'text', display: textOf(raw, def, deps) }, conflict: true }
  }
  if (step.cmd === 'core.tags/add') {
    const ids = Array.isArray(props?._tags) ? props._tags.filter((x): x is string => typeof x === 'string') : []
    return {
      current: ids.length > 0 ? { kind: 'text', display: ids.map(deps.tagName).join('、') } : undefined,
      conflict: false,
    }
  }
  if (step.cmd === 'core.tags/remove') {
    const ids = Array.isArray(props?._tags) ? props._tags.filter((x): x is string => typeof x === 'string') : []
    const tagId = String(step.args.tagId ?? '')
    // 摘标签永远是「加/减元素」，不占「已有值默认保留」那套；已不在场时不报冲突（执行是幂等 no-op）
    if (!ids.includes(tagId)) return { conflict: false }
    return { current: { kind: 'text', display: deps.tagName(tagId) }, conflict: false }
  }
  return { conflict: false }
}

/**
 * 审阅结束后重新对账：哪些格在这段时间里被别人填上/改掉了。
 * `approvedOverwrites` 是用户在审阅面明确勾选过的那几步，允许覆盖，不算过期。
 */
export function newlyConflictedSteps(
  steps: readonly AutomationStep[],
  approvedOverwrites: readonly number[],
  deps: AiStepCurrentDeps,
): number[] {
  const approved = new Set(approvedOverwrites)
  const stale: number[] = []
  for (let i = 0; i < steps.length; i++) {
    if (stepCurrentView(steps[i]!, deps).conflict && !approved.has(i)) stale.push(i)
  }
  return stale
}
