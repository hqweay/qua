/**
 * **摘录出处槽**（`_cite`）的形状判据与派生边。
 *
 * 钉住四件事：
 *   ① 合法形状：PDF（单／多 span）与 EPUB CFI 都过，且只读不猜；
 *   ② 坏形状一律拒：空书 id、未知 kind、page 0、空 rects、非有限数、非对象；
 *   ③ 写闸登记：`systemPropViolation('_cite', …)` 与判据同一份（漏登记 ⇒ 写不进去）；
 *   ④ `cites` 不进改指：`RetargetKind` 在类型上就排掉它（出处带 locator，改指＝伪造页码）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CITE_PROP, citeOf, citeTargetOf, isCiteValue, isRegionLocator, mkExcerptBlock, plainText, rebuild, type Block, type CiteRef, type CiteLocator, type CiteSpan, type RetargetKind } from '../src/core/index.ts'
import { citeChipOf } from '../src/core/views/cite-chip.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { textRuns } from '../src/core/model/runs.ts'

type Assert<T extends true> = T
/** 编译期断言：`cites` 不是可改指的 kind。 */
export type CitesIsNotRetargetable = Assert<'cites' extends RetargetKind ? false : true>

const block = (extra: Partial<Block> = {}): Block => ({
  id: 'quote',
  content: textRuns('一句引文'),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

const pdf = (spans: readonly CiteSpan[]): CiteRef => ({
  block: 'book',
  locator: { kind: 'pdf', spans },
})

/** 一处出处（不带 block）：用于直接试 `isRegionLocator` 与就地写坏值 */
const pdfLocator = (source?: string): CiteLocator =>
  ({ kind: 'pdf', spans: [{ page: 1, rects: [rect] }], ...(source === undefined ? {} : { source }) }) as CiteLocator

const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.02 }

test('合法：PDF 单 span／跨页多 span／EPUB CFI 都过', () => {
  assert.equal(isCiteValue(pdf([{ page: 42, rects: [rect] }])), true)
  assert.equal(isCiteValue(pdf([{ page: 42, rects: [rect, { ...rect, y: 0.9 }] }, { page: 43, rects: [rect] }])), true)
  assert.equal(isCiteValue({ block: 'book', locator: { kind: 'epub', cfi: 'epubcfi(/6/4[chap01]!/4/2,/1:0,/1:12)' } }), true)
})

test('出处来源：区域框选写 source:region，划选省略；判据读出处，不读块类型', () => {
  // 框选来源：OCR 文字摘录也是普通文本块，靠这一格留住框
  assert.equal(isCiteValue({ block: 'book', locator: pdfLocator('region') }), true)
  assert.equal(isRegionLocator(pdfLocator('region')), true)
  assert.equal(isRegionLocator(pdfLocator()), false, '缺省＝文字划选：填色高亮')
  assert.equal(isRegionLocator(pdfLocator('text')), false)
  assert.equal(isRegionLocator({ kind: 'epub', cfi: 'epubcfi(/6/2)' }), false, '流式排版没有区域框')
})

test('坏 source 一律拒：写闸与读判据同一份', () => {
  for (const source of ['page', '', 1, null, {}]) {
    const bad = { block: 'book', locator: { kind: 'pdf', spans: [{ page: 1, rects: [rect] }], source } }
    assert.equal(isCiteValue(bad), false)
    assert.equal(systemPropViolation(CITE_PROP, bad), 'invalid value for system prop "_cite"')
  }
})

test('坏形状一律拒：写闸与读判据同一份', () => {
  const bad: unknown[] = [
    null,
    [],
    'epubcfi(…)',
    { block: '', locator: { kind: 'epub', cfi: 'epubcfi(/6/2)' } },
    { block: 'book' },
    { block: 'book', locator: { kind: 'mobi', cfi: 'x' } },
    { block: 'book', locator: { kind: 'epub', cfi: '   ' } },
    { block: 'book', locator: { kind: 'pdf', spans: [] } },
    { block: 'book', locator: { kind: 'pdf', spans: [{ page: 0, rects: [rect] }] } },
    { block: 'book', locator: { kind: 'pdf', spans: [{ page: 1.5, rects: [rect] }] } },
    { block: 'book', locator: { kind: 'pdf', spans: [{ page: 1, rects: [] }] } },
    { block: 'book', locator: { kind: 'pdf', spans: [{ page: 1, rects: [{ x: 0, y: 0, w: 0, h: 0.1 }] }] } },
    { block: 'book', locator: { kind: 'pdf', spans: [{ page: 1, rects: [{ x: 0, y: 0, w: Number.NaN, h: 0.1 }] }] } },
  ]
  for (const v of bad) {
    assert.equal(isCiteValue(v), false)
    assert.equal(systemPropViolation(CITE_PROP, v), 'invalid value for system prop "_cite"')
  }
  const good = pdf([{ page: 1, rects: [rect] }])
  assert.equal(systemPropViolation(CITE_PROP, good), null)
})

test('citeOf／citeTargetOf：缺槽或坏值返回 null，不静默指一个不存在的书', () => {
  assert.equal(citeOf(block()), null)
  assert.equal(citeTargetOf(block()), null)
  const good = pdf([{ page: 42, rects: [rect] }])
  assert.equal(citeTargetOf(block({ props: { [CITE_PROP]: good } })), 'book')
  assert.deepEqual(citeOf(block({ props: { [CITE_PROP]: good } })), good)
  assert.equal(citeTargetOf(block({ props: { [CITE_PROP]: { block: '', locator: good.locator } } })), null)
})


test('出处 chip：跨页页码、离开书页带书名、书删了变 dangling', () => {
  const excerpt = block({
    id: 'ex',
    props: { [CITE_PROP]: pdf([{ page: 42, rects: [rect] }, { page: 43, rects: [rect] }]) },
  })
  const book = block({ id: 'book', content: textRuns('JVM 面试题'), children: [excerpt] })
  const inBook = citeChipOf(excerpt, rebuild([book]))
  assert.equal(inBook?.label, 'p.42–43')
  assert.equal(inBook?.context, '', '还在书页里：不重复书名')
  assert.equal(inBook?.dangling, false)

  const page = block({ id: 'page', content: textRuns('主题页'), children: [excerpt] })
  const away = citeChipOf(excerpt, rebuild([book, page]))
  assert.equal(away?.context, 'JVM 面试题', '摘录被拖到别处：前缀书名说明来路')

  const gone = citeChipOf(excerpt, rebuild([page]))
  assert.equal(gone?.dangling, true)
  assert.equal(gone?.label, '原文已删除')

  const epub = block({ id: 'ex2', props: { [CITE_PROP]: { block: 'book', locator: { kind: 'epub', cfi: 'epubcfi(/6/4!/4/2)' } } } })
  assert.equal(citeChipOf(epub, rebuild([book, block({ id: 'p2', children: [epub] })]))?.label, '原文')

  const md = block({ id: 'ex3', props: { [CITE_PROP]: { block: 'book', locator: { kind: 'md', start: 2, end: 8 } } } })
  assert.equal(citeChipOf(md, rebuild([book, block({ id: 'p3', children: [md] })]))?.label, '原文')
})

test('Markdown 区间：半开非空、整数偏移；坏值一律拒', () => {
  const good = { block: 'doc', locator: { kind: 'md', start: 2, end: 8 } }
  assert.equal(isCiteValue(good), true)
  assert.equal(systemPropViolation(CITE_PROP, good), null)
  assert.equal(isCiteValue({ block: 'doc', locator: { kind: 'md', start: 0, end: 1 } }), true, '0 起合法')
  const bad = [
    { block: 'doc', locator: { kind: 'md', start: 3, end: 3 } },
    { block: 'doc', locator: { kind: 'md', start: 4, end: 3 } },
    { block: 'doc', locator: { kind: 'md', start: -1, end: 3 } },
    { block: 'doc', locator: { kind: 'md', start: 1.5, end: 3 } },
    { block: 'doc', locator: { kind: 'md', start: '1', end: 3 } },
    { block: 'doc', locator: { kind: 'md', start: 1 } },
  ]
  for (const value of bad) {
    assert.equal(isCiteValue(value), false, JSON.stringify(value))
    assert.equal(systemPropViolation(CITE_PROP, value), 'invalid value for system prop "_cite"')
  }
})

test('视频时刻：合法 at 接受（含小数），负数／非有限／非数一律拒', () => {
  const good = { block: 'video', locator: { kind: 'video', at: 83.4 } }
  assert.equal(isCiteValue(good), true)
  assert.equal(systemPropViolation(CITE_PROP, good), null)
  assert.equal(isCiteValue({ block: 'video', locator: { kind: 'video', at: 0 } }), true, '0 秒合法')
  for (const at of [-1, Number.NaN, Number.POSITIVE_INFINITY, '12', undefined, null]) {
    const bad = { block: 'video', locator: { kind: 'video', at } }
    assert.equal(isCiteValue(bad), false)
    assert.equal(systemPropViolation(CITE_PROP, bad), 'invalid value for system prop "_cite"')
  }
  assert.equal(isCiteValue({ block: 'video', locator: { kind: 'video' } }), false, '缺 at 不是合法 locator')
})

test('出处 chip：视频时刻按 mm:ss 显示，跨分钟进位、过一小时带小时、只到秒', () => {
  const video = block({ id: 'video', content: textRuns('讲座') })
  const labelOf = (at: number): string | undefined => {
    const note = block({
      id: `note-${at}`,
      props: { [CITE_PROP]: { block: 'video', locator: { kind: 'video', at } } },
    })
    return citeChipOf(note, rebuild([video]))?.label
  }
  assert.equal(labelOf(0), '00:00')
  assert.equal(labelOf(83.4), '01:23', '小数向下取整到秒')
  assert.equal(labelOf(59.9), '00:59')
  assert.equal(labelOf(60), '01:00')
  assert.equal(labelOf(3723), '1:02:03')
})

test('mkExcerptBlock：批注＝摘录的第一个空子块，子块自己不带出处', () => {
  const md = mkExcerptBlock('doc', { kind: 'md', start: 0, end: 4 }, '引文')
  assert.deepEqual(citeOf(md.excerpt)?.locator, { kind: 'md', start: 0, end: 4 })
  const locator: CiteLocator = { kind: 'pdf', spans: [{ page: 3, rects: [rect] }] }
  const plain = mkExcerptBlock('book', locator, '一句引文')
  assert.equal(plainText(plain.excerpt.content), '一句引文')
  assert.deepEqual(citeOf(plain.excerpt), { block: 'book', locator })
  assert.equal(plain.anno, null, '不带批注时不预配子块')
  assert.equal(plain.excerpt.children.length, 0)

  const withAnno = mkExcerptBlock('book', locator, '一句引文', { annotate: true })
  assert.equal(withAnno.excerpt.children.length, 1, '批注子块在摘录子树里（位置即归属）')
  assert.equal(withAnno.anno, withAnno.excerpt.children[0], '返回的子块就是子树里那一个')
  assert.equal(plainText(withAnno.anno!.content), '', '子块出生为空：光标落进去之后才有内容')
  assert.equal(citeOf(withAnno.anno!), null, '子块是读者的话，不继承出处槽')
  assert.equal(citeTargetOf(withAnno.anno!), null, '子块不产生 cites 边')

  // 区域图摘录：空正文 + 资产 props 与批注子块可同车
  const region = mkExcerptBlock('book', { kind: 'pdf', spans: [{ page: 1, rects: [rect] }], source: 'region' }, '', {
    props: { _asset: 'hash1' },
    annotate: true,
  })
  assert.equal(region.excerpt.props?.['_asset'], 'hash1')
  assert.equal(isRegionLocator(citeOf(region.excerpt)!.locator), true)
  assert.equal(region.excerpt.children.length, 1)
})
