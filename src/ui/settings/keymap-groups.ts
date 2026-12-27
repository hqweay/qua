/**
 * 快捷键按真实命令目录归组。插件所有权来自注册时的宿主元数据，不解析命令名字。
 * 顺序与显示独立：内置分类固定；插件按 owner id 排序并用 manifest 名称显示。
 */
import type { KeymapSettingsRow } from '../../core/infra/bindings.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'

export interface KeySettingsGroup {
  id: string
  label: string
  items: KeymapSettingsRow[]
  plugin?: boolean
}

const BUILTIN_GROUPS: readonly { title: MsgId; categories: readonly MsgId[] }[] = [
  { title: 'ui.settings.keysGroup.edit', categories: ['menu.cat.editor'] },
  { title: 'ui.settings.keysGroup.format', categories: ['menu.cat.format', 'menu.cat.inline'] },
  { title: 'menu.cat.history', categories: ['menu.cat.history'] },
  { title: 'ui.settings.keysGroup.search', categories: [] },
  { title: 'ui.settings.keysGroup.pages', categories: ['menu.cat.page', 'menu.cat.journal'] },
  { title: 'ui.settings.keysGroup.views', categories: ['menu.cat.view', 'menu.cat.layer', 'menu.cat.mount'] },
  { title: 'ui.settings.keysGroup.props', categories: ['menu.cat.props'] },
  { title: 'ui.settings.keysGroup.ai', categories: ['menu.cat.automation'] },
  { title: 'ui.settings.keysGroup.cards', categories: ['menu.cat.card', 'menu.cat.widget'] },
  { title: 'ui.settings.keysGroup.tools', categories: ['menu.cat.export'] },
  { title: 'ui.settings.keysGroup.dev', categories: ['menu.cat.diag', 'menu.cat.dev'] },
  { title: 'ui.settings.keysGroup.other', categories: [] },
]

export function groupKeySettingsRows(rows: readonly KeymapSettingsRow[]): KeySettingsGroup[] {
  const builtins = new Map<string, KeySettingsGroup>(
    BUILTIN_GROUPS.map(({ title }) => [title, { id: title, label: t(title), items: [] }]),
  )
  const categoryGroups = new Map(BUILTIN_GROUPS.flatMap(({ title, categories }) => categories.map((c) => [t(c), title] as const)))
  const plugins = new Map<string, KeySettingsGroup>()
  const unowned: KeySettingsGroup = { id: 'plugin-unknown-owner', label: t('ui.settings.keysGroup.unownedPlugin'), items: [], plugin: true }
  for (const row of rows) {
    if (row.pluginOwner) {
      const owner = row.pluginOwner
      let group = plugins.get(owner.id)
      if (!group) {
        group = { id: `plugin:${owner.id}`, label: owner.name || owner.id, items: [], plugin: true }
        plugins.set(owner.id, group)
      }
      group.items.push(row)
      continue
    }
    if (row.pluginOwner === null || row.category === t('menu.cat.plugin')) {
      unowned.items.push(row)
      continue
    }
    const family = row.command.startsWith('core.') ? row.command.slice(5).split('/')[0] ?? '' : ''
    const group = ['search', 'find', 'command-palette', 'ref'].includes(family) ? 'ui.settings.keysGroup.search'
      : ['ai', 'automation'].includes(family) ? 'ui.settings.keysGroup.ai'
        : categoryGroups.get(row.category ?? '') ?? 'ui.settings.keysGroup.other'
    builtins.get(group)!.items.push(row)
  }
  const nameCounts = new Map<string, number>()
  for (const group of plugins.values()) nameCounts.set(group.label, (nameCounts.get(group.label) ?? 0) + 1)
  for (const [ownerId, group] of plugins) {
    if ((nameCounts.get(group.label) ?? 0) > 1) group.label += ` · ${ownerId}`
  }
  return [...builtins.values(), ...[...plugins.values()].sort((a, b) => a.id.localeCompare(b.id)), unowned].filter((g) => g.items.length > 0)
}

