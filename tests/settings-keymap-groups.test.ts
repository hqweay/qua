
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupKeySettingsRows } from '../src/ui/settings/keymap-groups.ts'
import { Registry } from '../src/core/commands/registry.ts'
import { setKeyActions, keymapSettingsRows, actionIdOf, type KeyAction } from '../src/core/infra/bindings.ts'
import type { CommandDecl } from '../src/core/infra/ports.ts'
import { t } from '../src/core/infra/msg.ts'

test('快捷键分组：真实登记 owner 优先于相同类别/名字、插件稳定置底，卸载即移除', () => {
  const reg = new Registry({ toast: () => {}, ed: { probe: { compositionSeq: [] } } } as never, {}, [])
  const mk = (name: string, category: string, owner?: CommandDecl['pluginOwner']): CommandDecl => ({
    name, title: name, capability: owner ? 'plugin' : 'read', undoable: false, version: '1', category,
    ...(owner ? { pluginOwner: owner } : {}),
  })
  const offB = reg.register(mk('custom.action/b', t('menu.cat.editor'), { id: 'b', name: '同名工具' }), () => true)
  reg.register(mk('plugin.fake/core-shaped', t('menu.cat.editor'), { id: 'a', name: '同名工具' }), () => true)
  reg.register(mk('core.editor/insert', t('menu.cat.editor')), () => true)
  reg.register(mk('plugin.fake/no-owner', t('menu.cat.plugin')), () => true)
  const project = () => {
    const actions: KeyAction[] = reg.list().map((d) => ({
      id: actionIdOf(d.name), command: d.name, title: d.title, category: d.category, pluginOwner: d.pluginOwner,
      defaultKey: null, scope: 'device',
    }))
    setKeyActions(actions)
    return groupKeySettingsRows(keymapSettingsRows())
  }
  const groups = project()
  assert.deepEqual(groups.map((g) => g.id), ['ui.settings.keysGroup.edit', 'plugin:a', 'plugin:b', 'plugin-unknown-owner'])
  assert.deepEqual(groups.slice(1,3).map((g) => g.label), ['同名工具 · a', '同名工具 · b'])
  assert.deepEqual(groups[1]?.items.map((r) => r.command), ['plugin.fake/core-shaped'])
  assert.deepEqual(groups[2]?.items.map((r) => r.command), ['custom.action/b'])
  offB()
  assert.deepEqual(project().map((g) => g.id), ['ui.settings.keysGroup.edit', 'plugin:a', 'plugin-unknown-owner'])
})

