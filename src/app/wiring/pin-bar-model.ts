/**
 * 入口（槽小卡与顶栏入口共用）的**呈现投影**：只有一份，两边不各写一套名字/脸的解析。
 *
 * 命令：带 `tile` 且不进面板的隐藏命令照旧走声明；带参数绑定的调用（自动化、
 * AI 配方）从**目标对象现算**名字与图标，目标没了就置灰说原因——绝不抄一份快照。
 */
import {
  ICON_PROP,
  blockLabel,
  iconOf,
  prop,
  type Block,
  type DockEntry,
} from '../../core/index.ts'
import type { Registry } from '../../core/commands/index.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import { aiRecipeLabel, resolveAiRecipe } from '../../core/ai/recipe.ts'
import { automationName } from '../../core/automation/automation.ts'
import { t } from '../../core/infra/msg.ts'
import { assetFaceIconName, assetKindOf } from '../../core/infra/assets.ts'
import { sourceMimeOf } from '../../view/asset-views.ts'
import { tileGlyph } from '../../ui/dock/dock.ts'

export interface EntryView {
  title: string
  icon: string
  glyph?: string
  missing: boolean
  disabled: boolean
}

export interface EntryViewDeps {
  getRegistry: () => Registry
  kb: MemoryKb
  prefs: () => Prefs
  canGoBack?: () => boolean
  canGoForward?: () => boolean
}

function declaredTileIcon(command: string, deps: EntryViewDeps): string | undefined {
  const decl = deps.getRegistry().decl(command)
  return decl?.tile?.icon
}

function boundCmdView(command: string, args: Record<string, unknown> | undefined, deps: EntryViewDeps): EntryView | null {
  if (!args) return null
  const fallbackIcon = declaredTileIcon(command, deps) ?? 'lucide:circle-help'
  if (command === 'core.automation/run' || command === 'core.automation/run-targets') {
    const automationId = typeof args.automationId === 'string' ? args.automationId : ''
    if (automationId === '') return { title: t('ui.pin.automationMissing'), icon: 'lucide:circle-help', missing: true, disabled: true }
    const block = deps.kb.get(automationId)
    if (!block) return { title: t('ui.pin.automationMissing'), icon: 'lucide:circle-help', missing: true, disabled: true }
    const title = automationName(block) || blockLabel(block, (id) => deps.kb.get(id))
    const explicit = prop<string>(block, '_icon')
    return {
      title,
      icon: explicit || fallbackIcon,
      ...(explicit ? {} : { glyph: tileGlyph(title) }),
      missing: false,
      disabled: false,
    }
  }
  if (command === 'core.ai/apply-recipe' || command === 'core.ai/summarize') {
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId : ''
    const recipe = recipeId === '' ? null : resolveAiRecipe(deps.prefs().aiRecipes, recipeId)
    if (!recipe) return { title: t('ui.pin.recipeMissing'), icon: 'lucide:circle-help', missing: true, disabled: true }
    const title = aiRecipeLabel(recipe)
    const explicit = typeof recipe.icon === 'string' && recipe.icon.trim() !== ''
    return {
      title,
      icon: explicit ? recipe.icon!.trim() : fallbackIcon,
      ...(explicit ? {} : { glyph: tileGlyph(title) }),
      missing: false,
      disabled: false,
    }
  }
  return null
}

export function cmdEntryView(command: string, args: Record<string, unknown> | undefined, deps: EntryViewDeps): EntryView {
  const bound = boundCmdView(command, args, deps)
  if (bound) return bound
  const decl = deps.getRegistry().decl(command)
  const ok = Boolean(decl?.tile) && decl?.hidden !== true
  let disabled = !ok
  if (ok && command === 'core.history/back' && deps.canGoBack) disabled = !deps.canGoBack()
  else if (ok && command === 'core.history/forward' && deps.canGoForward) disabled = !deps.canGoForward()
  return {
    title: ok ? decl!.title : t('ui.dock.tileMissing'),
    icon: ok ? decl!.tile!.icon : 'lucide:circle-help',
    missing: !ok,
    disabled,
  }
}

/**
 * 块的**身份图标**：用户没给显式 `_icon` 时，入口用块的身份回落（日记→日历、页→文件、
 * 图书→书脊、图片→图…）；普通块没有身份图标 ⇒ `undefined`（由调用方画统一箭头）。
 *
 * 与块标同一份判据：`iconOf` 管角色/类型，资产子类按 mime 分（库内字节看装载好的
 * 资产索引，外部引用看 `_ref.mime`）。
 */
export function blockIdentityIconOf(block: Block): string | undefined {
  const role = iconOf(block)
  if (role !== undefined) return role
  const mime = sourceMimeOf(block)
  const face = assetFaceIconName(mime)
  if (face !== undefined) return `lucide:${face}`
  return assetKindOf(mime) === 'video' ? 'lucide:video' : undefined
}

export function shortcutEntryView(blockId: string, deps: EntryViewDeps): EntryView {
  const target: Block | undefined = deps.kb.get(blockId)
  const label = target ? blockLabel(target, (id) => deps.kb.get(id)) : t('ui.dock.shortcutMissing')
  const face = target ? prop<string>(target, ICON_PROP) : undefined
  const explicit = typeof face === 'string' && face.trim() !== ''
  const identity = target && !explicit ? blockIdentityIconOf(target) : undefined
  return {
    title: label,
    icon: target ? (explicit ? face!.trim() : (identity ?? 'lucide:arrow-up-right')) : 'lucide:circle-help',
    ...(target && !explicit ? { glyph: tileGlyph(label) } : {}),
    missing: !target,
    disabled: false,
  }
}

export function trayEntryView(tray: Extract<DockEntry, { kind: 'tray' }>, deps?: EntryViewDeps): EntryView {
  const n = tray.cards.length
  const named = tray.title?.trim() ?? ''
  const title = named !== '' ? named : t('ui.pin.groupTitle', { n: String(n) })
  const explicit = tray.icon?.trim() ?? ''
  const first = tray.cards[0]
  const auto = explicit === '' && first && deps ? entryView(first, deps).icon : undefined
  return {
    title,
    icon: explicit || auto || 'lucide:boxes',
    missing: false,
    disabled: false,
  }
}

export function entryView(entry: DockEntry, deps: EntryViewDeps): EntryView {
  switch (entry.kind) {
    case 'cmd':
      return cmdEntryView(entry.command, entry.args, deps)
    case 'shortcut':
      return shortcutEntryView(entry.block, deps)
    case 'tray':
      return trayEntryView(entry, deps)
    default:
      return { title: t('ui.dock.tileMissing'), icon: 'lucide:circle-help', missing: true, disabled: true }
  }
}
