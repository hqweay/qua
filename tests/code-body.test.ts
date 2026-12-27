/**
 * 代码身体壳的**纯判据**：单击/拖选阈值、投影选择、插入即写态的意图登记。
 * 壳的 DOM 生命周期（焦点、失焦卸载、⌘Z 走应用栈）靠真机验收；这里钉
 * 「错了也不报错」的口径——阈值漂移、投影分派错了语言、插入落不进写态。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CLICK_EDIT_MAX_DRAG, isClickEditGesture, resolveEditOffset } from '../src/view/editor/code-body.ts'
import { codeFaceOf } from '../src/core/infra/code-lang.ts'
import { MERMAID_TEMPLATE } from '../src/core/index.ts'

test('单击进写态、拖选不进：位移阈值是 4px，斜向按直线距离算', () => {
  assert.equal(isClickEditGesture(0, 0), true)
  assert.equal(isClickEditGesture(2, 2), true, '直线距离 ≈ 2.83 < 4，是单击')
  assert.equal(isClickEditGesture(3, 2), true, '直线距离 ≈ 3.6 < 4，仍是单击')
})

test('阈值边界：直线距离到 4px 及以上不进写态（拖选的原生划选要保住）', () => {
  assert.equal(isClickEditGesture(CLICK_EDIT_MAX_DRAG, 0), false, '横向拖满阈值是拖选')
  assert.equal(isClickEditGesture(0, CLICK_EDIT_MAX_DRAG), false)
  assert.equal(isClickEditGesture(3, 3), false, '直线距离 ≈ 4.24 ≥ 4，是拖选')
})

test('投影选择：图表语言给图表，其余（含未知与空）一律代码文本', () => {
  assert.equal(codeFaceOf('mermaid'), 'mermaid')
  assert.equal(codeFaceOf('Mermaid'), 'mermaid', '语言归一不挑大小写')
  assert.equal(codeFaceOf('qua-sql'), 'sql')
  for (const pasted of ['sql', 'mysql', 'postgres', 'sqlite']) {
    assert.equal(codeFaceOf(pasted), 'text', `贴进来的 ${pasted} 片段只高亮，不会拿去查自己的库`)
  }
  assert.equal(codeFaceOf('ts'), 'text')
  assert.equal(codeFaceOf('plain'), 'text')
  assert.equal(codeFaceOf(''), 'text')
  assert.equal(codeFaceOf('brainfuck'), 'text', '不认识的语言按代码文本画，不炸')
})

test('进写态的焦点落点：点哪用哪；点不出的（图标/键盘/图表）用上次位置；从没编辑过从开头开始', () => {
  assert.equal(resolveEditOffset(12, 30), 12, '点击映射给的点位优先')
  assert.equal(resolveEditOffset(undefined, 30), 30, '没有点位落上次位置')
  assert.equal(resolveEditOffset(undefined, undefined), 0, '从没编辑过从开头开始')
  assert.equal(resolveEditOffset(undefined, 0), 0, '上次位置是开头也是合法落点')
})

test('图表插入模板：非空、多行（流程图源至少两行），落身体不落标题', () => {
  assert.ok(MERMAID_TEMPLATE.trim() !== '')
  assert.ok(MERMAID_TEMPLATE.includes('\n'), '模板至少一个节点定义行')
  assert.ok(MERMAID_TEMPLATE.startsWith('flowchart'), '模板本身必须是合法 Mermaid 源')
})
