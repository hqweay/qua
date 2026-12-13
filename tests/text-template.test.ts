/**
 * 文本动作模板：固定词汇、单遍替换、单行边界。
 *
 * 这里钉的是能失败的行为：未知令牌/畸形写法在保存面被说出；剪贴板的尾换行被吃掉、
 * 内部换行仍被拒绝；剪贴板里的 `{{…}}` 不再展开；渲染为空不是一个静默 no-op。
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

test('保存面能说出未知令牌、带写法的只读令牌、畸形写法与换行', () => {
  assert.deepEqual(textTemplateIssue('{{foo}}'), { code: 'unknown-token', token: 'foo' })
  assert.deepEqual(textTemplateIssue('{{selection:HH}}'), { code: 'unexpected-pattern', token: 'selection' })
  assert.equal(textTemplateIssue('{{now:yyyy Nope}}')?.code, 'bad-pattern')
  assert.equal(textTemplateIssue('{{today:HH:mm}}')?.code, 'bad-pattern', 'today 不接受时分')
  assert.deepEqual(textTemplateIssue('a\nb'), { code: 'multiline' })
  assert.deepEqual(textTemplateIssue('{{now'), { code: 'unterminated' })
  assert.deepEqual(textTemplateIssue('{{}}'), { code: 'empty-token' })
  assert.equal(textTemplateIssue('{{now}} {{today}} {{selection}} {{clipboard}}'), null)
})

test('剪贴板内部换行仍拒绝；渲染为空不是 no-op', () => {
  assert.throws(
    () => renderTextTemplate('{{clipboard}}', { ...base, clipboardText: 'a\nb' }),
    (e: unknown) => e instanceof TextTemplateError && e.failure.code === 'multiline',
  )
  assert.throws(
    () => renderTextTemplate('{{clipboard}}', { ...base, clipboardText: '' }),
    (e: unknown) => e instanceof TextTemplateError && e.failure.code === 'empty',
  )
  assert.throws(
    () => renderTextTemplate('{{selection}}', { ...base, selectionText: '' }),
    (e: unknown) => e instanceof TextTemplateError && e.failure.code === 'empty',
  )
})

test('要不要读剪贴板只看模板词汇', () => {
  assert.equal(textTemplateNeedsClipboard('> {{now}} {{clipboard}}'), true)
  assert.equal(textTemplateNeedsClipboard('> {{now}}'), false)
  assert.equal(textTemplateNeedsClipboard('{{clipboard'), false, '畸形模板交给保存闸，不在这里猜')
})
