import test from 'node:test'
import assert from 'node:assert/strict'
import { migrateMathBlocks } from '../../src/core/migrations/math-body.ts'
import { mathRunOf, textRuns, type Run } from '../../src/core/model/runs.ts'
import type { Block } from '../../src/core/model/model.ts'

const mk = (content: Run[]): Block => ({
  id: 'b1',
  content,
  children: [],
  props: { _type: 'core/math' },
  created: 1,
  modified: 1,
})

test('旧数学块：文字成为标题，display MathRun 搬进 _math', () => {
  const block = mk([textRuns('欧拉恒等式')[0]!, mathRunOf('e^{i\\pi}+1=0', true)])
  const [m] = migrateMathBlocks([block])
  assert.ok(m)
  assert.equal(m.before.content.length, 2)
  assert.equal(m.after.props?._math, 'e^{i\\pi}+1=0')
  assert.equal(m.after.content.length, 1)
  assert.equal(m.after.content[0]!.t, 'text')
  assert.equal(block.props?._math, 'e^{i\\pi}+1=0', '就地迁移（工作集是同一个块对象）')
})

test('旧数学块：只有公式时标题留空，不造第二个 body', () => {
  const block = mk([mathRunOf('x', true)])
  const [m] = migrateMathBlocks([block])
  assert.ok(m)
  assert.equal(block.content.length, 0)
  assert.equal(block.props?._math, 'x')
})

test('已有 _math / 行内公式：不迁移', () => {
  const done = mk([textRuns('标题')[0]!])
  done.props = { ...(done.props ?? {}), _math: 'x' }
  const inline = mk([textRuns('说明')[0]!, mathRunOf('y', false)])
  assert.equal(migrateMathBlocks([done, inline]).length, 0)
})
