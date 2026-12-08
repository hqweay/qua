/**
 * AI 第二刀：**模型回复 → 一组待执行的自动化步骤**（纯判据，零 I/O）。
 *
 * ## 为什么产物是 `AutomationStep[]`
 *
 * 审阅面和真正执行的对象必须是同一个东西。模型给的是「要做什么」，本地只把它
 * 收窄成「哪个块、哪个命令、哪些已经解析好的参数」；用户改的也是这张步骤表，
 * 点执行后原样交给 `runAutomationSteps`——一笔事务、一次撤销、零翻译层。
 *
 * ## 为什么收窄在这里做
 *
 * 写侧的判据（`stepGuard`）只认已声明的 prop def id、已存在的 tag id、合法值与
 * 白名单图标；而模型只会说名字和自由文本。这层负责把名字换成 id、把自由文本
 * 验成形，过不了的直接丢掉，绝不把「没认出来」交给下游去猜。
 *
 * ## 不做的事
 *
 * 不建标签、不建字段、不建选项。模型觉得缺什么，只能写进 `drafts` 草稿行；
 * 草稿不进 `steps`，因此不可能被「执行」按钮误写进库。
 */
import type { AutomationStep } from '../automation/automation.ts'
import { valuesOk, type PropKind } from '../props/props.ts'
import { extractJson } from './icon-proposals.ts'
import { iconFromModelText, type IconCatalog } from './icon-value.ts'

/** 一块喂给模型的项（正文投影，调用方负责截断） */
export interface AiApplyItem {
  id: string
  text: string
}

/** 模型只许从这些候选里挑 id——「先查后指」的本地读面 */
export interface AiApplyCandidates {
  tags: readonly { id: string; name: string }[]
  propDefs: readonly {
    id: string
    label: string
    kind: PropKind
    choices: readonly { id: string; label: string }[]
  }[]
  iconCatalog: IconCatalog
}

/** 一次提案的结果：可执行步骤 ＋ 只供人看的草稿行 */
export interface AiApplyProposal {
  steps: AutomationStep[]
  drafts: string[]
  /** 模型给了但本地判掉的数（不静默：审阅面要说一句） */
  skipped: number
}

/** 成本闸：一次调用最多收下多少条 */
export const AI_APPLY_MAX_STEPS = 40
export const AI_APPLY_MAX_DRAFTS = 8

const STEP_CMDS = ['core.tags/add', 'core.props/set-value', 'core.block/set-icon'] as const

function record(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function list(parsed: unknown, key: string): unknown[] {
  const obj = record(parsed)
  if (!obj) return []
  const raw = obj[key]
  return Array.isArray(raw) ? raw : []
}

/** 问模型的提示词：候选只给 id + 名字，输出只要步骤和草稿，不要解释 */
export function buildApplyStepsPrompt(
  items: readonly AiApplyItem[],
  c: AiApplyCandidates,
): { system: string; user: string } {
  const system =
    'You prepare outline edits for a person to review. Reply with JSON only, an object ' +
    '{"steps": [...], "drafts": [...]}. Each step is one of: ' +
    '{"id": blockId, "cmd": "core.tags/add", "tagId": tagId} | ' +
    '{"id": blockId, "cmd": "core.props/set-value", "propId": propId, "value": value} | ' +
    '{"id": blockId, "cmd": "core.block/set-icon", "icon": "lucide:<name>" or one emoji}. ' +
    'Use only block ids, tag ids, prop ids and choice ids from the input; never invent an id. ' +
    'For a select property the value must be a choice id. ' +
    'If a tag, field or choice is missing, put a short Chinese suggestion in "drafts" instead of creating it. ' +
    'Skip blocks you cannot judge. Do not explain.'
  const user = JSON.stringify({
    blocks: items.map((i) => ({ id: i.id, text: i.text })),
    tags: c.tags,
    properties: c.propDefs,
  })
  return { system, user }
}

/**
 * 把模型回复收成步骤。任何一格不合规就丢掉那一条——不猜 id、不猜值、不建新身份。
 */
export function parseApplySteps(
  text: string,
  ids: readonly string[],
  c: AiApplyCandidates,
): AiApplyProposal {
  const parsed = extractJson(text)
  const known = new Set(ids)
  const tags = new Set(c.tags.map((t) => t.id))
  const defs = new Map(c.propDefs.map((d) => [d.id, d]))
  const steps: AutomationStep[] = []
  let skipped = 0

  for (const raw of list(parsed, 'steps')) {
    if (steps.length >= AI_APPLY_MAX_STEPS) break
    const s = record(raw)
    if (!s) continue
    const blockId = str(s.id ?? s.blockId)
    const cmd = str(s.cmd)
    if (!known.has(blockId) || !(STEP_CMDS as readonly string[]).includes(cmd)) {
      skipped++
      continue
    }
    let step: AutomationStep | null = null
    if (cmd === 'core.tags/add') {
      const tagId = str(s.tagId)
      if (tags.has(tagId)) step = { cmd, args: { blockId, tagId } }
    } else if (cmd === 'core.props/set-value') {
      const propId = str(s.propId)
      const def = defs.get(propId)
      const value = s.value
      if (def && value !== undefined && value !== null) {
        const ok =
          def.kind === 'select'
            ? typeof value === 'string' && def.choices.some((x) => x.id === value)
            : valuesOk(def.kind as PropKind, value)
        if (ok) step = { cmd, args: { blockId, propId, value: value as string | number | boolean } }
      }
    } else {
      const icon = str(s.icon)
      const candidate = icon === '' ? null : iconFromModelText(icon, c.iconCatalog)
      if (candidate && candidate.icon !== null) step = { cmd, args: { blockId, icon: candidate.icon } }
    }
    if (step) steps.push(step)
    else skipped++
  }

  const drafts: string[] = []
  for (const raw of list(parsed, 'drafts')) {
    if (drafts.length >= AI_APPLY_MAX_DRAFTS) break
    const line = str(raw)
    if (line !== '') drafts.push(line)
  }
  return { steps, drafts, skipped }
}

/**
 * 一次性提案 → 可复用规则：把步骤里的字面量 `blockId` 换成运行时目标。
 *
 * 不换的话，存下来的规则每次都写回当时那几块——用户选中新块跑它，看到的却是旧块被改，
 * 而且不报错。规则回答的是「对当前目标做什么」，不是「重放那一夜的整理」。
 */
export function stepsAsReusableRule(steps: readonly AutomationStep[]): AutomationStep[] {
  return steps.map((s) => ({
    cmd: s.cmd,
    args: Object.fromEntries(
      Object.entries(s.args).map(([key, value]) => [
        key,
        key === 'blockId' && typeof value === 'string' && value !== '' ? { ref: 'target' } : value,
      ]),
    ) as AutomationStep['args'],
  }))
}
