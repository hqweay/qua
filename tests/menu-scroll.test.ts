import test from 'node:test'
import assert from 'node:assert/strict'
import { scrollHintState } from '../src/ui/overlay/menu-scroll.ts'

test('菜单滚动提示：装得下不亮；只在还有内容的那一侧亮；到顶/到底各自熄灭', () => {
  assert.deepEqual(scrollHintState(0, 300, 300), { above: false, below: false }, '刚好装下：两侧都不亮')
  assert.deepEqual(scrollHintState(0, 300, 709), { above: false, below: true }, '在顶部：只提示下面还有')
  assert.deepEqual(scrollHintState(409, 300, 709), { above: true, below: false }, '到底：只剩上面还有')
  assert.deepEqual(scrollHintState(200, 300, 709), { above: true, below: true }, '在中间：两侧都有')
  assert.deepEqual(scrollHintState(0, 300, 300.8), { above: false, below: false }, '亚像素取整误差不算溢出')
})
