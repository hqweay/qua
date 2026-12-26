/**
 * 快捷便签「本会话自建空块」的回收判据：只有真空行才算空。
 *
 * 贴图把空行原地变成图片块（有身体、无正文），旧的「纯文本为空且无子块」判法
 * 会把它读成空块，关窗时当垃圾回收掉——用户刚贴进去的图随之消失。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isBlankPlaceholder, mkBlock } from '../src/core/index.ts'

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')

test('isBlankPlaceholder：空行是空，贴图变身后的图片块不是空', () => {
  assert.equal(isBlankPlaceholder(mkBlock('')), true, '纯空行可回收')
  assert.equal(isBlankPlaceholder(mkBlock('字')), false)
  const image = mkBlock('', { props: { _type: 'core/asset' } })
  assert.equal(isBlankPlaceholder(image), false, '有身体的图片块不能当空块回收')
})

test('快捷便签的自建空块判据走唯一一份 isBlankPlaceholder，不另写纯文本判法', () => {
  assert.match(
    main,
    /const isOwnedEmpty = \(id: string\): boolean => \{[\s\S]*?return b !== undefined && !isDeleted\(b\) && isBlankPlaceholder\(b\)/,
    '回收只能问 isBlankPlaceholder：正文为空不代表块为空（图片/身体/子块）',
  )
})
