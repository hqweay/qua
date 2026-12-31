import { aiRecipeLabel, EXTRACT_TODOS_RECIPE_ID, resolveAiRecipe } from '../ai/recipe.ts'
import { todayISO } from '../identity/journal.ts'
import { hasTag, tagIdsOf } from '../identity/tags.ts'
import { hasList, isDeleted, type Block } from '../model/model.ts'
import type { Prefs, TagPin } from '../storage/prefs.ts'
import { automationName, firstMatchingBranch, hasManualTrigger, readAutomation } from './automation.ts'
import type { ProjectionKb } from './projection.ts'
import { manualRunGuards, matchesAutomationWhen } from './run.ts'

export interface TagAction {
  tagId: string
  title: string
  recipeId: string
  automationId?: string
  disabled?: true
}

type TagActionPrefs = Pick<Prefs, 'tagPins' | 'aiRecipes'>
type TagActionKb = Pick<ProjectionKb, 'get' | 'matchesSpec'>

// 固定、解除与同步均整份替换映射，按其身份复用逆向索引，避免每次输入都重扫固定项。
const tagsByRule = new WeakMap<Prefs['tagPins'], Map<string, string[]>>()

export function affectedActionTags(pins: Prefs['tagPins'], ids: readonly string[]): Set<string> {
  let byRule = tagsByRule.get(pins)
  if (!byRule) {
    byRule = new Map()
    for (const [tagId, pin] of Object.entries(pins)) {
      if (!('automationId' in pin)) continue
      const tags = byRule.get(pin.automationId)
      if (tags) tags.push(tagId)
      else byRule.set(pin.automationId, [tagId])
    }
    tagsByRule.set(pins, byRule)
  }
  const changed = new Set<string>()
  for (const id of ids) {
    if (Object.hasOwn(pins, id)) changed.add(id)
    for (const tag of byRule.get(id) ?? []) changed.add(tag)
  }
  return changed
}

export function tagActionOf(
  kb: TagActionKb,
  prefs: TagActionPrefs,
  tagId: string,
  pin: TagPin,
  target?: Block,
  today?: string,
): TagAction | null {
  const tag = kb.get(tagId)
  if (!tag || isDeleted(tag) || !hasList(tag, 'tag')) return null
  const recipeId = EXTRACT_TODOS_RECIPE_ID
  if ('recipeId' in pin) {
    if (pin.recipeId !== recipeId) return null
    const recipe = resolveAiRecipe(prefs.aiRecipes, recipeId)
    return recipe && { tagId, recipeId, title: aiRecipeLabel(recipe) }
  }
  const rule = kb.get(pin.automationId)
  if (!rule || isDeleted(rule)) return null
  const def = readAutomation(rule)
  if (!def || !hasManualTrigger(def)) return null
  if (target) {
    if (!def.enabled) return null
    const branch = firstMatchingBranch(def.branches, (when) => {
      // 精确归属在行上已有答案。查询器为整库筛选建立成员集合，每个可见行重建一次会放大高扇出标签的代价。
      if ('tag' in when && (typeof when.tag === 'string' || !when.tag.desc)) {
        const id = typeof when.tag === 'string' ? when.tag : when.tag.id
        return hasTag(target, id) && (id === tagId || kb.get(id) !== undefined)
      }
      return matchesAutomationWhen(kb, when, target, { today: today ?? todayISO() })
    })
    if (branch?.recipeId !== recipeId || !manualRunGuards(def, branch, rule.id, target.id).ok) return null
  } else if (!def.branches.some((branch) => branch.recipeId === recipeId)) return null
  return { tagId, recipeId, automationId: rule.id, title: automationName(rule) || rule.id, ...(!def.enabled && { disabled: true }) }
}

export function tagActionChoices(kb: ProjectionKb, prefs: TagActionPrefs, tagId: string): TagAction[] {
  const recipe = tagActionOf(kb, prefs, tagId, { recipeId: EXTRACT_TODOS_RECIPE_ID })
  if (!recipe) return []
  const choices = [recipe]
  for (const rule of kb.automations()) {
    const action = tagActionOf(kb, prefs, tagId, { automationId: rule.id })
    if (action) choices.push(action)
  }
  return choices
}

export function tagActionsForBlock(kb: TagActionKb, prefs: TagActionPrefs, block: Block, today?: string): TagAction[] {
  const actions: TagAction[] = []
  if (isDeleted(block)) return actions
  for (const tagId of tagIdsOf(block)) {
    const pin = prefs.tagPins[tagId]
    if (!pin) continue
    const action = tagActionOf(kb, prefs, tagId, pin, block, today)
    if (action && !actions.some((a) => a.recipeId === action.recipeId)) actions.push(action)
  }
  return actions
}
