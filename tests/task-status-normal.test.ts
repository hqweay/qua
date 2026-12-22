/**
 * **任务状态是普通 select**：没有 closure 用途、没有 `_check`、没有勾选框/划线，
 * 默认 ⌘↵ 走快捷键槽的 `core.props/cycle`。
 *
 * 这条是「退场」的负向判据：旧语义若从任何一条路径回来（系统键登记、命令表、
 * 静态键位、DOM 属性、CSS 划线），这里就红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  TASK_STATUS_ABANDONED_ID,
  TASK_STATUS_DONE_ID,
  TASK_STATUS_DOING_ID,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  choicesOf,
  nextCycleValue,
} from '../src/core/index.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { ALL_COMMANDS } from '../src/core/commands/decls.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { taskStatusVocabulary } from '../src/core/fixtures/task-vocabulary.ts'

test('任务状态定义：固定 propId、四条选项、缺省待办，没有用途/勾选框映射', () => {
  const def = taskStatusVocabulary()
  assert.equal(def.id, TASK_STATUS_PROP_ID)
  assert.deepEqual(
    choicesOf(def).map((c) => c.id),
    [TASK_STATUS_TODO_ID, TASK_STATUS_DOING_ID, TASK_STATUS_DONE_ID, TASK_STATUS_ABANDONED_ID],
  )
  assert.equal(def.props?._default, TASK_STATUS_TODO_ID)
  assert.equal(def.props?._uiPosition, 'block-left')
  assert.equal('_use' in (def.props ?? {}), false)
  assert.equal('_check' in (def.props ?? {}), false)
})

test('cycle 写选项：未填从第一项、按数组序循环、末项回绕', () => {
  const def = taskStatusVocabulary()
  assert.deepEqual(nextCycleValue(def, undefined), { ok: true, value: TASK_STATUS_TODO_ID })
  assert.deepEqual(nextCycleValue(def, TASK_STATUS_TODO_ID), { ok: true, value: TASK_STATUS_DOING_ID })
  assert.deepEqual(nextCycleValue(def, TASK_STATUS_DOING_ID), { ok: true, value: TASK_STATUS_DONE_ID })
  assert.deepEqual(nextCycleValue(def, TASK_STATUS_DONE_ID), { ok: true, value: TASK_STATUS_ABANDONED_ID })
  assert.deepEqual(nextCycleValue(def, TASK_STATUS_ABANDONED_ID), { ok: true, value: TASK_STATUS_TODO_ID })
})

test('`_check` 不再是登记的系统键（旧库按作废/重 seed 处理）', () => {
  assert.equal(systemPropViolation('_check', { on: 'a', off: 'b' }), 'unregistered system prop "_check" — add it to core/system-props.ts')
})

test('命令面：closure 的三条命令与 set-choice-check 都不在', () => {
  const names = new Set(ALL_COMMANDS.map((d) => d.name))
  for (const gone of [
    'core.editor/toggle-closure',
    'core.editor/clear-closure',
    'core.editor/toggle-closure-selected-blocks',
    'core.props/set-choice-check',
  ]) {
    assert.equal(names.has(gone), false, `${gone} 应已退场`)
  }
})

test('键位：⌘↵ 没有常驻静态绑定（默认键由种子库态覆盖提供，仅原子引用选中/镜像元素框选态接管）', () => {
  const hits = BINDINGS.filter(
    (b) =>
      b.kind === 'keymap' &&
      b.key === 'mod+enter' &&
      b.when !== 'refNavSelected' &&
      b.when !== 'mirrorElementSelected',
  )
  assert.deepEqual(hits, [], '静态表里不许再有第二个常驻 ⌘↵ owner')
})

test('视觉/DOM：没有 data-closure / data-todo / closure 划线', () => {
  for (const file of [
    'src/styles/blocks.css',
    'src/styles/view-table.css',
    'src/view/editor/block-dom.ts',
    'src/view/editor/run-dom.ts',
  ]) {
    const body = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.equal(/data-closure|data-todo|dataset\.closure|dataset\.todo/.test(body), false, `${file} 不应再有 closure 契约`)
  }
})
