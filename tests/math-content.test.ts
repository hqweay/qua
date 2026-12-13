/**
 * 数学块的内容不变量：只许动公式 run，新增文字 run 一律拒。
 *
 * 这是输入面（`isReadonlyBlock`）之外的模型面守卫：命令、合并、同步都不能把
 * 一段字塞进「行就是公式」的块。旧块里已有的文字允许保留（不因一次改源而炸）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mathContentAddsText } from '../src/core/model/types.ts'
import { mathRunOf, textRuns } from '../src/core/model/runs.ts'

test('公式块新增文字 ⇒ 违规', () => {
  assert.equal(mathContentAddsText([mathRunOf('x', true)], [textRuns('说明')[0]!, mathRunOf('x', true)]), true)
})

test('只改 TeX 源 ⇒ 不违规', () => {
  const before = mathRunOf('x', true)
  assert.equal(mathContentAddsText([before], [{ ...before, tex: 'x+1' }]), false)
})

test('旧块已有文字，保留并改源 ⇒ 不违规（旧形状不因改源而炸）', () => {
  assert.equal(mathContentAddsText([textRuns('说明')[0]!, mathRunOf('x', true)], [textRuns('说明')[0]!, mathRunOf('y', true)]), false)
})

test('改写旧文字 ⇒ 违规（文字 run 的键变了）', () => {
  assert.equal(mathContentAddsText([textRuns('说明')[0]!, mathRunOf('x', true)], [textRuns('改写')[0]!, mathRunOf('x', true)]), true)
})

test('删掉旧文字 ⇒ 不违规（清理方向放行）', () => {
  assert.equal(mathContentAddsText([textRuns('说明')[0]!, mathRunOf('x', true)], [mathRunOf('x', true)]), false)
})
