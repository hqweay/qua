/**
 * 文本动作模板：固定词汇、单遍替换、渲染成文本流。
 *
 * 这里钉的是能失败的行为：未知令牌/畸形写法在保存面被说出；剪贴板的尾换行被吃掉、
 * 内换行保留（逐行建成多块）；剪贴板里的 `{{…}}` 不再展开；渲染为空不是一个静默 no-op。
 * 建树本身归 `template-forest.test.ts`——渲染只回答「这一串是什么字」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  renderTextTemplate,
  textTemplateIssue,
  textTemplateNeedsClipboard,
  TextTemplateError,
} from '../src/core/automation/text-template.ts'

const at = new Date(2026, 11, 13, 9, 5, 7).getTime()
const base = { nowMs: at, locale: 'en-US' }

test('字面文本原样返回；{{{{ 是字面 {{', () => {
  assert.equal(renderTextTemplate('hello', base), 'hello')
  assert.equal(renderTextTemplate('{{{{now}}', base), '{{now}}')
})

test('now / today 的默认写法与显式写法', () => {
  assert.equal(renderTextTemplate('{{now}}', base), '09:05')
  assert.equal(renderTextTemplate('{{today}}', base), '2026-12-13')
  assert.equal(renderTextTemplate('{{now:yyyy-MM-dd HH:mm:ss}}', base), '2026-12-13 09:05:07')
  assert.equal(renderTextTemplate('{{ today }}', base), '2026-12-13', '令牌名两侧空白可省')
})

test('selection 与 clipboard 是冻结输入；剪贴板尾换行只吃一个', () => {
  assert.equal(
    renderTextTemplate('**{{selection}}** / {{clipboard}}', { ...base, selectionText: '选中', clipboardText: '贴\n' }),
    '**选中** / 贴',
  )
  assert.equal(
    renderTextTemplate('{{clipboard}}', { ...base, clipboardText: '{{today}}' }),
    '{{today}}',
    '单遍替换：剪贴板里的令牌不再展开',
  )
})

test('换行是结构，不是语法错误：模板与剪贴板都可多行', () => {
  assert.equal(textTemplateIssue('a\nb'), null)
  assert.equal(textTemplateIssue('站会\n  {{today}}\n  '), null)
  assert.equal(
    renderTextTemplate('{{today}}\n  {{selection}}', { ...base, selectionText: '选中' }),
    '2026-12-13\n  选中',
  )
  assert.equal(
    renderTextTemplate('{{clipboard}}', { ...base, clipboardText: 'a\nb' }),
    'a\nb',
    '剪贴板内换行留给建树，渲染不拒绝',
  )
})

test('保存面能说出未知令牌、带写法的只读令牌与畸形写法', () => {
  assert.deepEqual(textTemplateIssue('{{foo}}'), { code: 'unknown-token', token: 'foo' })
  assert.deepEqual(textTemplateIssue('{{selection:HH}}'), { code: 'unexpected-pattern', token: 'selection' })
  assert.deepEqual(textTemplateIssue('{{cursor:x}}'), { code: 'unexpected-pattern', token: 'cursor' })
  assert.equal(textTemplateIssue('{{now:yyyy Nope}}')?.code, 'bad-pattern')
  assert.equal(textTemplateIssue('{{today:HH:mm}}')?.code, 'bad-pattern', 'today 不接受时分')
  assert.deepEqual(textTemplateIssue('{{now'), { code: 'unterminated' })
  assert.deepEqual(textTemplateIssue('{{}}'), { code: 'empty-token' })
  assert.equal(textTemplateIssue('{{now}} {{today}} {{selection}} {{clipboard}} {{cursor}}'), null)
})

test('{{cursor}} 是作者期记号：渲染成给定占位串，不产生用户可见文字', () => {
  assert.equal(renderTextTemplate('{{cursor}}待补', { ...base, cursor: 'M' }), 'M待补')
  assert.equal(renderTextTemplate('a {{cursor}} b', { ...base, cursor: '' }), 'a  b', '不给占位串就等于删掉')
  // 只写一个光标记号也是合法模板（留一个空块），不能报 empty
  assert.equal(renderTextTemplate('{{cursor}}', { ...base, cursor: 'M' }), 'M')
})

test('渲染为空不是 no-op：空串与纯空白都拒', () => {
  assert.throws(
    () => renderTextTemplate('{{clipboard}}', { ...base, clipboardText: '' }),
    (e: unknown) => e instanceof TextTemplateError && e.failure.code === 'empty',
  )
  assert.throws(
    () => renderTextTemplate('{{selection}}', { ...base, selectionText: '' }),
    (e: unknown) => e instanceof TextTemplateError && e.failure.code === 'empty',
  )
  assert.throws(
    () => renderTextTemplate('  \n  ', base),
    (e: unknown) => e instanceof TextTemplateError && e.failure.code === 'empty',
    '只有空白与换行 ⇒ 没有可插入的东西',
  )
})

test('要不要读剪贴板只看模板词汇', () => {
  assert.equal(textTemplateNeedsClipboard('> {{now}} {{clipboard}}'), true)
  assert.equal(textTemplateNeedsClipboard('> {{now}}'), false)
  assert.equal(textTemplateNeedsClipboard('{{clipboard'), false, '畸形模板交给保存闸，不在这里猜')
})
