import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanTabTitle, resolveTabTitle } from '../src/core/views/tab-title.ts'

test('页签自定义名：清洗首尾空白、保留中间空格；空串与全空白 ⇒ undefined（清除覆盖）', () => {
  assert.equal(cleanTabTitle('  我的工作台  '), '我的工作台')
  assert.equal(cleanTabTitle('写作 · 第三稿'), '写作 · 第三稿')
  assert.equal(cleanTabTitle(''), undefined)
  assert.equal(cleanTabTitle('   \t\n '), undefined)
})

test('页签标题解析：自定义名优先；未设置/清除/全空白回退默认名', () => {
  assert.equal(resolveTabTitle('我的工作台', '欢迎使用相'), '我的工作台')
  assert.equal(resolveTabTitle(undefined, '欢迎使用相'), '欢迎使用相')
  assert.equal(resolveTabTitle('', '欢迎使用相'), '欢迎使用相')
  assert.equal(resolveTabTitle('   ', '欢迎使用相'), '欢迎使用相')
  assert.equal(resolveTabTitle('  日记  归档 ', '日记流'), '日记  归档')
})

test('页签标题解析：底层目标改名后覆盖名仍保留（覆盖名不是底层块的第二份名字）', () => {
  const custom = cleanTabTitle(' 我的工作台 ')
  assert.equal(resolveTabTitle(custom, '旧页名'), '我的工作台')
  assert.equal(resolveTabTitle(custom, '改名后的页'), '我的工作台')
  assert.equal(resolveTabTitle(cleanTabTitle(''), '改名后的页'), '改名后的页')
  assert.equal(resolveTabTitle(undefined, '日记流'), '日记流')
  assert.equal(resolveTabTitle(undefined, '回收站'), '回收站')
})
