/**
 * 转为数学块：换骨架不丢内容。
 *
 * 数学块装得下「行（标题）＋ 公式源（`_math`）＋ 子块」。曾经准入只看 `content`：
 * 代码块的正文在 `_code`、图片块的身体在 `_asset`，行是空的就一路放行，
 * 换骨架时被 `setBlockType` 静默清掉。这里钉三件事：
 *   ① 文字留作标题、代码正文搬进公式源，谁都不丢；
 *   ② 整行一枚数学 run 仍升成公式身体（原有的一步到位）；
 *   ③ 图片身体没处安放 ⇒ 菜单准入与写入口一致拒绝，一个字节都不动。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CODE_TYPE,
  MATH_TYPE,
  blockMenuCtxOf,
  blockTypeOf,
  canBecomeMathBlock,
  convertBlockToMath,
  mathRunOf,
  mkBlock,
  plainText,
} from '../src/core/index.ts'

const ctxOf = (b: ReturnType<typeof mkBlock>) =>
  blockMenuCtxOf(b, [b], { isDocRoot: false, isForestRoot: false })

test('文本段落转数学块：正文留在行上作标题，公式源空；子块原样保留', () => {
  const b = mkBlock('一段正文')
  const child = mkBlock('子块')
  b.children.push(child)

  assert.equal(canBecomeMathBlock(b), true)
  assert.equal(convertBlockToMath(b), true)
  assert.equal(blockTypeOf(b), MATH_TYPE)
  assert.equal(plainText(b.content), '一段正文', '原文不丢')
  assert.equal(b.props?._math, undefined, '空公式不留空壳键')
  assert.equal(b.children[0], child, '子块跟着块走')
})

test('整行只有一枚数学 run：升成公式身体，行清空', () => {
  const b = mkBlock([mathRunOf(' y^2 ')])

  assert.equal(convertBlockToMath(b), true)
  assert.equal(blockTypeOf(b), MATH_TYPE)
  assert.equal(b.props?._math, 'y^2', '源搬进 _math（trim）')
  assert.equal(b.content.length, 0, '标题清空，不重复一份公式')
})

test('代码块转数学块：标题留在行上，代码正文搬进公式源，旧身体键清掉', () => {
  const b = mkBlock('草稿', {
    props: { _type: CODE_TYPE, _code: '\\frac{1}{2}', _lang: 'tex' },
  })

  assert.equal(canBecomeMathBlock(b), true)
  assert.equal(convertBlockToMath(b), true)
  assert.equal(blockTypeOf(b), MATH_TYPE)
  assert.equal(plainText(b.content), '草稿')
  assert.equal(b.props?._math, '\\frac{1}{2}')
  assert.equal(b.props?._code, undefined, '代码正文已搬走，不留旧解释')
  assert.equal(b.props?._lang, undefined)
})

test('空代码块转数学块：无内容可丢，得到空公式', () => {
  const b = mkBlock('', { props: { _type: CODE_TYPE } })

  assert.equal(convertBlockToMath(b), true)
  assert.equal(blockTypeOf(b), MATH_TYPE)
  assert.equal(b.props?._math, undefined)
})

test('图片块（_asset）转数学块：不给转，资产引用不动', () => {
  const hash = 'a'.repeat(64)
  const b = mkBlock('', { props: { _type: 'core/asset', _asset: hash } })
  const before = JSON.stringify(b)

  assert.equal(canBecomeMathBlock(b), false)
  assert.equal(convertBlockToMath(b), false)
  assert.equal(JSON.stringify(b), before, '拒绝时一个字节都不动')
  assert.equal(ctxOf(b).blockCanBecomeMath, false, '菜单准入与写入口同一判据')
})

test('外部文件引用块（_ref）同样不给转', () => {
  const b = mkBlock('', {
    props: {
      _type: 'core/asset',
      _ref: { root: 'root1', path: 'a.png', mime: 'image/png', size: 1, mtime: 1 },
    },
  })
  const before = JSON.stringify(b)

  assert.equal(canBecomeMathBlock(b), false)
  assert.equal(convertBlockToMath(b), false)
  assert.equal(JSON.stringify(b), before)
})

test('已是数学块 / 身份块：不能再转', () => {
  const math = mkBlock('标题', { props: { _type: MATH_TYPE, _math: 'x' } })
  assert.equal(canBecomeMathBlock(math), false)
  assert.equal(convertBlockToMath(math), false)

  const page = mkBlock('', { props: { _lists: ['page'], _aliases: ['某页'] } })
  assert.equal(canBecomeMathBlock(page), false)
  assert.equal(convertBlockToMath(page), false)
})

test('菜单上下文：带正文的代码块能转（无损），图片块不能', () => {
  const code = mkBlock('', { props: { _type: CODE_TYPE, _code: 'x^2' } })
  assert.equal(ctxOf(code).blockCanBecomeMath, true)

  const image = mkBlock('', { props: { _type: 'core/asset', _asset: 'b'.repeat(64) } })
  assert.equal(ctxOf(image).blockCanBecomeMath, false)
})
