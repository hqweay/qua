/**
 * 「晋升为查询块」的忠实性：搜索结果不能无声转成 `{text}`。
 *
 * 判据是领域规则（检索模式 ≠ 查询谓词），不是按钮样式：多词、拼音、别名/标签/属性
 * 命中都会让晋升后的查询块静默漏结果。这里把每种漏法各钉一条。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { faithfulTextPromotion } from '../../src/core/search/promotion.ts'

test('单词、字面、来自正文 ⇒ 可晋升', () => {
  assert.equal(faithfulTextPromotion('天气', '天气', [{ sources: ['content'] }]), true)
  assert.equal(faithfulTextPromotion('天气', '天气', [{ source: 'content' }]), true)
  assert.equal(faithfulTextPromotion('天气', '天气', []), true, '当前没结果也可以先存一份查询')
})

test('多词 ⇒ 不可晋升（{text} 不认 AND，只认一整段子串）', () => {
  assert.equal(faithfulTextPromotion('天气 游玩', '天气 游玩', [{ sources: ['content'] }]), false)
})

test('拼音命中 ⇒ 不可晋升（{text} 不认识发音）', () => {
  assert.equal(faithfulTextPromotion('rb', 'rb', [{ sources: ['alias'], byPinyin: true }]), false)
})

test('来源不是正文 ⇒ 不可晋升（别名/标签/属性/图内文字都不在 authoredTextOf 里）', () => {
  for (const source of ['alias', 'tag', 'prop', 'link', 'anchor', 'asset', 'ocr'] as const) {
    assert.equal(faithfulTextPromotion('游玩', '游玩', [{ source }]), false, source)
  }
})

test('多词跨来源（正文＋属性）⇒ 不可晋升（任何一条来源缺正文就不忠实）', () => {
  assert.equal(
    faithfulTextPromotion('天气 游玩', '天气 游玩', [{ sources: ['content', 'prop'] }]),
    false,
  )
  assert.equal(
    faithfulTextPromotion('天气', '天气', [
      { sources: ['content'] },
      { sources: ['tag'] },
    ]),
    false,
    '结果集里混进一条非正文命中也不忠实',
  )
})

test('输入已改、结果还没回来 ⇒ 不可晋升（不能拿旧结果回答新词）', () => {
  assert.equal(faithfulTextPromotion('天气好的', '天气', [{ sources: ['content'] }]), false)
  assert.equal(faithfulTextPromotion('', '', []), false)
})
