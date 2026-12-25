import test from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/index.ts'
import { COLOR_SLOTS } from '../src/core/model/runs.ts'
import { canSetBlockStyle, fillOf } from '../src/core/model/style.ts'
import { SYSTEM_PROP_CHECKS } from '../src/core/props/system-props.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { migrateWorkspace } from '../src/core/migrations/workspace.ts'
import { markCurrentShapeRows } from '../src/app/retrieval/menu-shape.ts'

test('底色只认色板里的颜色；换成代码块后不画，值还留着', () => {
  const b = mkBlock('重点', { props: { _fill: 'red' } })
  assert.equal(fillOf(b), 'red')
  assert.equal(fillOf(mkBlock('x', { props: { _fill: '#ff0000' } })), undefined)
  const code = mkBlock('重点', { props: { _fill: 'red', _type: 'core/code' } })
  assert.equal(canSetBlockStyle(code), false)
  assert.equal(fillOf(code), undefined)
  assert.equal(SYSTEM_PROP_CHECKS._fill!('yellow'), true)
  assert.equal(SYSTEM_PROP_CHECKS._fill!('pink'), false)
})

test('每个颜色在斜杠和块菜单里各有一行，已选的那个打勾', () => {
  const rows = BINDINGS.filter((b) => b.command === 'core.block/set-fill')
  const colors = (kind: string): unknown[] => rows.filter((b) => b.kind === kind).map((b) => (b.args as { color: string }).color)
  assert.deepEqual(colors('slash'), [...COLOR_SLOTS, ''])
  assert.deepEqual(colors('menu'), [...COLOR_SLOTS, ''])
  const menu = rows.filter((b) => b.kind === 'menu').map((b) => ({ id: String(b.order), label: b.label!, command: b.command!, args: b.args }))
  const ticked = (props?: Record<string, unknown>) =>
    markCurrentShapeRows(menu, mkBlock('x', props ? { props } : {})).filter((r) => r.hint === '✓').map((r) => (r.args as { color: string }).color)
  assert.deepEqual(ticked({ _fill: 'blue' }), ['blue'])
  assert.deepEqual(ticked(), [])
})

test('上一版的库无损抬版', () => {
  const blocks = [mkBlock('原样')]
  assert.deepEqual(migrateWorkspace({ version: 63, blocks }, 64), { version: 64, blocks })
})
