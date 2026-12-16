/**
 * 可固定入口目录：左右槽小卡的「添加卡片」与顶栏的「添加到顶栏」共用同一份来源。
 *
 * 三类来源：
 *   · 带 `tile` 声明且不需要必填参数的命令（`CommandDecl.tile` 是唯一的「可固定」声明）；
 *   · 手动自动化 → 绑定 `automationId` 的 `core.automation/run` 调用；
 *   · AI 配方 → 绑定 `recipeId` 的步骤/文本配方调用。
 * 绑定调用把参数存进条目（`DockEntry.cmd.args`），名字与图标在渲染时从目标对象现算。
 */
import {
  blockLabel,
  prop,
  type DockEntry,
} from '../../core/index.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import { t } from '../../core/infra/msg.ts'
import { automationName, readAutomation } from '../../core/automation/automation.ts'
import { aiRecipeLabel, allAiRecipes } from '../../core/ai/recipe.ts'

export interface PinnableItem {
  id: string
  entry: DockEntry
  title: string
  icon: string
  group: string
}

export interface PinnableDeps {
  getRegistry: () => Registry
  kb: MemoryKb
  prefs: () => Prefs
}

function commandTileIcon(deps: PinnableDeps, command: string): string {
  return deps.getRegistry().decl(command)?.tile?.icon ?? 'lucide:circle-help'
}

export function pinnableEntries(deps: PinnableDeps): PinnableItem[] {
  const out: PinnableItem[] = []
  for (const decl of deps.getRegistry().list()) {
    if (!decl.tile || decl.hidden) continue
    const args = decl.args as { required?: unknown } | undefined
    if (Array.isArray(args?.required) && args.required.length > 0) continue
    out.push({
      id: `cmd/${decl.name}`,
      entry: { kind: 'cmd', command: decl.name },
      title: decl.title,
      icon: decl.tile.icon,
      group: `palette/${decl.category}`,
    })
  }
  for (const block of deps.kb.automations()) {
    const def = readAutomation(block)
    if (!def || !def.triggers.some((tr) => tr === 'manual')) continue
    const title = automationName(block) || blockLabel(block, (id) => deps.kb.get(id))
    const explicit = prop<string>(block, '_icon')
    out.push({
      id: `automation/${block.id}`,
      entry: { kind: 'cmd', command: 'core.automation/run', args: { automationId: block.id } },
      title,
      icon: explicit || commandTileIcon(deps, 'core.automation/run'),
      group: `palette/${t('menu.cat.automation')}`,
    })
  }
  for (const recipe of allAiRecipes(deps.prefs().aiRecipes)) {
    const command = recipe.output === 'text' ? 'core.ai/summarize' : 'core.ai/apply-recipe'
    const explicit = typeof recipe.icon === 'string' && recipe.icon.trim() !== '' ? recipe.icon.trim() : ''
    out.push({
      id: `recipe/${recipe.id}`,
      entry: { kind: 'cmd', command, args: { recipeId: recipe.id } },
      title: aiRecipeLabel(recipe),
      icon: explicit || commandTileIcon(deps, command),
      group: `palette/${t('ui.ai.recipes')}`,
    })
  }
  return out
}
