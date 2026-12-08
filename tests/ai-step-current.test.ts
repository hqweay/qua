/**
 * 审阅面的「现状 → 提案」投影：已有值默认保留，新增标签不占覆盖语义。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepCurrentView, type AiStepCurrentDeps } from '../src/core/ai/step-current.ts'

const deps = (props: Record<string, unknown>): AiStepCurrentDeps => ({
  blockProps: () => props,
  propDef: (id) => (id === 'state' ? { id, kind: 'select' } : undefined),
  choices: () => [{ id: 'done', label: '已完成' }],
  tagName: (id) => (id === 't1' ? '项目A' : id),
})

test('图标：已有且不同 ⇒ 默认保留；空值或同值不占覆盖', () => {
  const step = { cmd: 'core.block/set-icon', args: { blockId: 'b', icon: 'lucide:flag' } } as const
  assert.deepEqual(stepCurrentView(step, deps({ _icon: 'lucide:rocket' })), {
    current: { kind: 'icon', value: 'lucide:rocket' },
    conflict: true,
  })
  assert.deepEqual(stepCurrentView(step, deps({ _icon: 'lucide:flag' })).conflict, false)
  assert.deepEqual(stepCurrentView(step, deps({})).conflict, false)
})

test('属性：id 翻成人话，值不同才算覆盖', () => {
  const step = { cmd: 'core.props/set-value', args: { blockId: 'b', propId: 'state', value: 'todo' } } as const
  assert.deepEqual(stepCurrentView(step, deps({ state: 'done' })), {
    current: { kind: 'text', display: '已完成' },
    conflict: true,
  })
  assert.deepEqual(stepCurrentView(step, deps({ state: 'todo' })).conflict, false)
  assert.deepEqual(stepCurrentView(step, deps({})).conflict, false)
})

test('打标签是加元素：露出现状但不要求覆盖', () => {
  const step = { cmd: 'core.tags/add', args: { blockId: 'b', tagId: 't2' } } as const
  const r = stepCurrentView(step, deps({ _tags: ['t1'] }))
  assert.deepEqual(r, { current: { kind: 'text', display: '项目A' }, conflict: false })
})
