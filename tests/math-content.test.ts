/**
 * 数学块的行是标题，身体是 `_math`；旧形状的 display MathRun 不许再进 content。
 * 行内 `$…$`（display 缺省）仍合法——它是标题/正文里的 1 格原子，不是第二份身体。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mathContentHasDisplay } from '../src/core/model/types.ts'
import { mathRunOf, textRuns } from '../src/core/model/runs.ts'
import { authoredTextOf, type Block } from '../src/core/model/model.ts'
import { blockLabel } from '../src/core/relations/ref.ts'

test('content 里有 display MathRun ⇒ 旧身体形状', () => {
  assert.equal(mathContentHasDisplay([mathRunOf('x', true)]), true)
})

test('只有行内 MathRun ⇒ 合法（标题里的公式原子）', () => {
  assert.equal(mathContentHasDisplay([textRuns('说明')[0]!, mathRunOf('x', false)]), false)
})

test('纯标题文字 / 空内容 ⇒ 合法', () => {
  assert.equal(mathContentHasDisplay(textRuns('标题')), false)
  assert.equal(mathContentHasDisplay([]), false)
})

test('作者文本与标签都读 _math 身体；标题优先于公式', () => {
  const block: Block = {
    id: 'm1',
    content: textRuns('欧拉恒等式'),
    children: [],
    props: { _type: 'core/math', _math: 'e^{i\\pi}+1=0' },
    created: 1,
    modified: 1,
  }
  assert.match(authoredTextOf(block), /欧拉恒等式/)
  assert.match(authoredTextOf(block), /e\^\{i\\pi\}\+1=0/)
  assert.equal(blockLabel(block), '欧拉恒等式')
  const untitled: Block = { ...block, content: [] }
  assert.equal(blockLabel(untitled), 'e^{i\\pi}+1=0')
})
