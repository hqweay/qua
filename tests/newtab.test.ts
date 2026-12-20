/**
 * 空白页签的起步动作表：四条都是既有命令，名字／图标有命令声明可读（不许缺一行静默消失）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NEW_TAB_ACTIONS } from '../src/core/views/newtab.ts'
import { ALL_COMMANDS } from '../src/core/commands/decls.ts'

test('新页签起步动作：四行既有命令按固定顺序，且每行都有可读名字与图标', () => {
  assert.deepEqual([...NEW_TAB_ACTIONS], [
    'core.page/new',
    'core.journal/today',
    'core.search/open',
    'core.command-palette/show',
  ])
  for (const command of NEW_TAB_ACTIONS) {
    const decl = ALL_COMMANDS.find((d) => d.name === command)
    assert.ok(decl, `${command} 必须在命令声明里（否则这一行静默消失）`)
    assert.notEqual(decl.title.trim(), '', `${command} 要有标题供行文案`)
    assert.ok(decl.tile?.icon, `${command} 要有 tile 图标供行图标`)
    assert.ok(!decl.hidden, `${command} 不能是隐藏命令`)
  }
})
