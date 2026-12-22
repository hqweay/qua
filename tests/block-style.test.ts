/**
 * 行样式（`_style`）的写判据与派生值。
 *
 * 钉的是会静默出错的三类：
 *   · 新块缺省只走一个判据（标题后 ↵ 回当前面缺省正文、列表续写、拆行保留原样式）；
 *   · `p` 是叶子：加子块的动作被拒（缩进／拖入），有子块的块不能转 `p`；
 *   · 级别与编号不落盘：先序一趟算出标题级别与连续 `ol` 序号，深度变化时计数器要重置。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyDefaultStyle,
  canSetBlockStyle,
  defaultStyleFor,
  docModeAvailability,
  docModeOf,
  DOC_MODE_PROP,
  ASSET_TYPE,
  DIVIDER_TYPE,
  presentedHeadingLevelAt,
  presentedHeadingOffsetOf,
  unstyledDirectChildren,
  dropMove,
  indentMove,
  mkBlock,
  rowMarkerTextOf,
  rowStyleMetaOf,
  setBlockStyle,
  startOf,
  styleOf,
  visibleRows,
  type Block,
  type BlockStyle,
  type Doc,
} from '../src/core/index.ts'

const styled = (text: string, style: BlockStyle): Block =>
  mkBlock(text, style === 'ul' ? {} : { props: { _style: style } })

const docOf = (roots: Block[]): Doc => ({ roots })

test('defaultStyleFor：Enter 在标题/段落/列表/空列表项上', () => {
  const h = styled('标题', 'h')
  const p = styled('段落', 'p')
  const ul = styled('项', 'ul')
  const ol = styled('项', 'ol')
  assert.equal(defaultStyleFor({ op: 'enter', current: h }), 'ul', '大纲里标题后回普通大纲块，不把后续行拖进段落')
  assert.equal(defaultStyleFor({ op: 'enter', current: h, document: true }), 'p', '文档模式里标题后是段落')
  assert.equal(defaultStyleFor({ op: 'enter', current: h, root: true }), 'ul', '大纲根是标题时新块同样回大纲缺省')
  assert.equal(defaultStyleFor({ op: 'enter', current: p }), 'p', '显式段落继续段落')
  assert.equal(defaultStyleFor({ op: 'enter', current: p, document: true }), 'p')
  assert.equal(defaultStyleFor({ op: 'enter', current: ul }), 'ul')
  assert.equal(defaultStyleFor({ op: 'enter', current: ol }), 'ol')
  assert.equal(defaultStyleFor({ op: 'enter', current: mkBlock('') }), 'ul', '缺省大纲的空行继续出项目符号')
  assert.equal(defaultStyleFor({ op: 'enter', current: mkBlock('', { props: { _style: 'ul' } }) }), 'p', '显式空列表项结束列表')
  assert.equal(defaultStyleFor({ op: 'enter', current: styled('', 'ol') }), 'p')
  // 空列表项但有子块：Enter 是建子块，仍按列表续写，不结束列表
  const withChild = styled('', 'ul')
  withChild.children = [mkBlock('x')]
  assert.equal(defaultStyleFor({ op: 'enter', current: withChild }), 'ul')
})

test('defaultStyleFor：显式插入/粘贴/补位与 ＋ 继承', () => {
  const h = styled('标题', 'h')
  const ol = styled('项', 'ol')
  for (const op of ['insert', 'paste', 'blank'] as const) {
    assert.equal(defaultStyleFor({ op }), 'ul', `${op} 在大纲回缺省`)
    assert.equal(defaultStyleFor({ op, document: true }), 'p', `${op} 在文档模式回段落`)
  }
  assert.equal(defaultStyleFor({ op: 'enter', current: styled('根', 'ul'), document: true, root: true }), 'p', '文档模式里根自己的行样式不参与')
  assert.equal(defaultStyleFor({ op: 'enter', current: styled('列表', 'ul'), document: true }), 'ul', '正文里的列表项 ↵ 仍续列表')
  assert.equal(defaultStyleFor({ op: 'insert-child', prev: h }), 'h', '＋ 继承上一个兄弟')
  assert.equal(defaultStyleFor({ op: 'insert-child' }), 'ul')
  assert.equal(defaultStyleFor({ op: 'insert-child', parent: ol, document: true }), 'ol')
  assert.equal(defaultStyleFor({ op: 'insert-child', document: true }), 'p')
})

test('applyDefaultStyle：ul 不落键，其余写 _style', () => {
  const ul = mkBlock('a')
  applyDefaultStyle(ul, { op: 'insert' })
  assert.equal(ul.props?._style, undefined)
  assert.equal(styleOf(ul), 'ul')

  const p = mkBlock('b')
  applyDefaultStyle(p, { op: 'blank', document: true })
  assert.equal(styleOf(p), 'p')
})

test('setBlockStyle：正向可改，反向 p 闸拒绝有子块', () => {
  const b = mkBlock('x')
  assert.equal(canSetBlockStyle(b), true)
  assert.equal(setBlockStyle(b, 'h'), true)
  assert.equal(styleOf(b), 'h')
  assert.equal(setBlockStyle(b, 'p'), true)
  assert.equal(styleOf(b), 'p')
  assert.equal(setBlockStyle(b, 'ul'), true, '段落能转回项目符号')
  assert.equal(styleOf(b), 'ul')
  assert.equal(b.props?._style, undefined, 'ul 是缺省，删键而不是留显式值')

  const withChild = styled('父', 'h')
  withChild.children = [mkBlock('子')]
  assert.equal(setBlockStyle(withChild, 'p'), false, '已有子块不能转 p')
  assert.equal(styleOf(withChild), 'h', '拒绝时一个字节都不改')
  assert.equal(setBlockStyle(withChild, 'ol'), true, '有子块可转有序列表：子块跟着走')
  assert.equal(setBlockStyle(withChild, 'h'), true, '有子块可转标题：子块跟着走')
  assert.equal(withChild.children.length, 1, '换行样式不碰子块')
})

test('setBlockStyle：非正文骨架 / 身份块不挂样式；ol 转出清 _start', () => {
  const code = mkBlock('code', { props: { _type: 'core/code' } })
  assert.equal(canSetBlockStyle(code), false)
  assert.equal(setBlockStyle(code, 'h'), false)

  const page = mkBlock('页', { props: { _lists: ['page'], _aliases: ['页'] } })
  assert.equal(canSetBlockStyle(page), false)

  const ol = mkBlock('项', { props: { _style: 'ol', _start: 3 } })
  assert.equal(startOf(ol), 3)
  assert.equal(setBlockStyle(ol, 'ul'), true)
  assert.equal(startOf(ol), undefined, '离开 ol 就清掉起始数')
  assert.equal(ol.props?._style, undefined, 'ul 是缺省，不落键')
})

test('visibleRows：标题级别按标题祖先数派生，编号按同级连续 ol 现算', () => {
  const h1 = styled('H1', 'h')
  const p = styled('P', 'p')
  const ol1 = mkBlock('一', { props: { _style: 'ol', _start: 3 } })
  const ol2 = styled('二', 'ol')
  const ol3 = styled('三', 'ol')
  const gap = styled('断', 'ul')
  const ol4 = styled('四', 'ol')
  h1.children = [styled('H2', 'h')]
  const doc = docOf([h1, p, ol1, ol2, ol3, gap, ol4])
  const rows = visibleRows(doc)
  const at = (id: string) => rows.find((r) => r.block.id === id)!

  assert.equal(at(h1.id).headingLevel, 1)
  assert.equal(at(h1.children[0]!.id).headingLevel, 2, '标题的标题祖先数 +1')
  assert.equal(at(p.id).headingLevel, 0)
  assert.equal(at(ol1.id).listNumber, 3, '一段 ol 的首项读 _start')
  assert.equal(at(ol2.id).listNumber, 4)
  assert.equal(at(ol3.id).listNumber, 5)
  assert.equal(at(ol4.id).listNumber, 1, '中间隔了非 ol，新起一段')
  assert.deepEqual(at(ol1.id).listPath, [3], '顶层编号就是层级编号')
  assert.deepEqual(at(ol4.id).listPath, [1])
})

test('visibleRows：嵌套 ol 派生完整层级路径（供悬停提示），只拼 ol 祖先', () => {
  const one = styled('一', 'ol')
  const oneOne = styled('1.1', 'ol')
  const oneTwo = styled('1.2', 'ol')
  const oneOneOne = styled('1.1.1', 'ol')
  const bullet = styled('•', 'ul')
  const underBullet = styled('x', 'ol')
  const two = styled('二', 'ol')
  const twoOne = styled('2.1', 'ol')
  one.children = [oneOne, oneTwo]
  oneOne.children = [oneOneOne]
  oneTwo.children = [bullet]
  bullet.children = [underBullet]
  two.children = [twoOne]
  const rows = visibleRows(docOf([one, two]))
  const at = (id: string) => rows.find((r) => r.block.id === id)!

  assert.deepEqual(at(one.id).listPath, [1])
  assert.deepEqual(at(oneOne.id).listPath, [1, 1])
  assert.deepEqual(at(oneOneOne.id).listPath, [1, 1, 1], '三层各自贡献一段')
  assert.deepEqual(at(oneTwo.id).listPath, [1, 2])
  assert.deepEqual(
    at(underBullet.id).listPath,
    [1, 2, 1],
    '中间夹项目符号不占层级：只拼最近的有序祖先',
  )
  assert.deepEqual(at(two.id).listPath, [2])
  assert.deepEqual(at(twoOne.id).listPath, [2, 1])
  assert.equal(at(oneOne.id).listNumber, 1, 'listNumber 仍是同级段内序号')
})

test('visibleRows：嵌套段首读自己的 _start，不从父级序号续', () => {
  const parent = styled('父', 'ol')
  const first = mkBlock('子一', { props: { _style: 'ol', _start: 5 } })
  const second = styled('子二', 'ol')
  parent.children = [first, second]
  const rows = visibleRows(docOf([parent, styled('下一个', 'ol')]))
  const at = (id: string) => rows.find((r) => r.block.id === id)!
  assert.deepEqual(at(first.id).listPath, [1, 5])
  assert.deepEqual(at(second.id).listPath, [1, 6])
  assert.deepEqual(at(rows[3]!.block.id).listPath, [2], '父段的序号不串给下一棵子树')
})

test('visibleRows：父子都带 ol 时编号不能串到上一棵子树', () => {
  const x = styled('X', 'ol')
  const x1 = styled('X1', 'ol')
  x.children = [x1]
  const y = styled('Y', 'ul')
  const z = styled('Z', 'ul')
  const z1 = styled('Z1', 'ol')
  z.children = [z1]
  const rows = visibleRows(docOf([x, y, z]))
  const at = (id: string) => rows.find((r) => r.block.id === id)!
  assert.equal(at(x1.id).listNumber, 1)
  assert.equal(at(z1.id).listNumber, 1, 'X1 与 Z1 不同父，不是同一段有序列表')
})

test('rowStyleMetaOf：单行兜底与先序结果一致', () => {
  const h = styled('H', 'h')
  const h2 = styled('H2', 'h')
  h.children = [h2]
  const ol = mkBlock('一', { props: { _style: 'ol', _start: 7 } })
  ol.children = [styled('H3', 'h')]
  const doc = docOf([h, ol])
  assert.deepEqual(rowStyleMetaOf(doc, h2.id), { style: 'h', headingLevel: 2, listNumber: 0 })
  assert.deepEqual(rowStyleMetaOf(doc, ol.children[0]!.id), { style: 'h', headingLevel: 1, listNumber: 0 })
  assert.deepEqual(rowStyleMetaOf(doc, ol.id), { style: 'ol', headingLevel: 0, listNumber: 7, listPath: [7] })
})

test('rowStyleMetaOf：嵌套层级编号与先序结果一致', () => {
  const one = styled('一', 'ol')
  one.children = [styled('1.1', 'ul')]
  const two = styled('二', 'ol')
  const twoOne = styled('2.1', 'ol')
  two.children = [twoOne]
  const doc = docOf([one, two])
  const row = visibleRows(doc).find((r) => r.block.id === twoOne.id)!
  assert.deepEqual(rowStyleMetaOf(doc, twoOne.id), {
    style: 'ol',
    headingLevel: 0,
    listNumber: 1,
    listPath: [2, 1],
  })
  assert.deepEqual(rowStyleMetaOf(doc, twoOne.id)?.listPath, row.listPath)
})

test('rowMarkerTextOf：ul 圆点、ol 同级序号、p ¶、h Hn', () => {
  assert.equal(rowMarkerTextOf({ style: 'ul', headingLevel: 0, listNumber: 0 }), undefined)
  assert.equal(rowMarkerTextOf({ style: 'ol', headingLevel: 0, listNumber: 3 }), '3.')
  assert.equal(rowMarkerTextOf({ style: 'ol', headingLevel: 0, listNumber: 1 }), '1.')
  assert.equal(rowMarkerTextOf({ style: 'ol', headingLevel: 0, listNumber: 12 }), '12.')
  assert.equal(rowMarkerTextOf({ style: 'p', headingLevel: 0, listNumber: 0 }), '¶')
  assert.equal(rowMarkerTextOf({ style: 'h', headingLevel: 2, listNumber: 0 }), 'H2')
  assert.equal(rowMarkerTextOf({ style: 'h', headingLevel: 0, listNumber: 0 }), 'H1', '级别至少 1')
  assert.equal(rowMarkerTextOf({ style: 'ol', headingLevel: 0, listNumber: 0 }), undefined, '拿不到序号时退回圆点')
})

test('gutter 只写同级序号：完整路径留在 listPath，按需读', () => {
  const parent = styled('父', 'ol')
  const child = styled('子', 'ol')
  parent.children = [child]
  const rows = visibleRows(docOf([parent]))
  const at = (id: string) => rows.find((r) => r.block.id === id)!
  assert.equal(rowMarkerTextOf({ style: 'ol', headingLevel: 0, listNumber: at(child.id).listNumber ?? 0 }), '1.')
  assert.deepEqual(at(child.id).listPath, [1, 1], '路径仍在，但不进 gutter')
})

test('docModeOf：缺省关，只有显式 true 才开', () => {
  assert.equal(docModeOf(mkBlock('x')), false)
  assert.equal(docModeOf(mkBlock('x', { props: { [DOC_MODE_PROP]: false } })), false)
  assert.equal(docModeOf(mkBlock('x', { props: { [DOC_MODE_PROP]: true } })), true)
})

test('docModeAvailability：只有能装正文子块行的容器可开文档', () => {
  assert.deepEqual(docModeAvailability(mkBlock('普通')), { available: true })
  assert.deepEqual(docModeAvailability(mkBlock('页', { props: { _lists: ['page'] } })), { available: true }, '页是容器')
  assert.deepEqual(
    docModeAvailability(styled('段', 'p')),
    { available: false, reason: 'paragraph' },
    '段落是叶子，作为根没有正文行',
  )
  assert.deepEqual(
    docModeAvailability(mkBlock('标签', { props: { _lists: ['tag'] } })),
    { available: false, reason: 'identity' },
  )
  assert.deepEqual(
    docModeAvailability(mkBlock('日记', { props: { _date: '2026-12-12' } })),
    { available: false, reason: 'identity' },
  )
  assert.deepEqual(
    docModeAvailability(mkBlock('查询', { props: { _query: { where: {} } } })),
    { available: false, reason: 'body' },
  )
  assert.deepEqual(
    docModeAvailability(mkBlock('图', { props: { _type: ASSET_TYPE } })),
    { available: false, reason: 'body' },
  )
  assert.deepEqual(
    docModeAvailability(mkBlock('线', { props: { _type: DIVIDER_TYPE } })),
    { available: false, reason: 'body' },
  )
})

test('visibleRows：listDepth 只数列表祖先，不含根与自己', () => {
  const p = styled('段', 'p')
  const list = styled('列表', 'ul')
  const leaf = styled('子段', 'p')
  list.children = [leaf]
  p.children = [list]
  const rows = visibleRows(docOf([p]))
  assert.deepEqual(rows.map((r) => r.listDepth), [0, 0, 1], '根与正文行不数自己；段落在列表下时数到那一个列表')
  assert.deepEqual(rows.map((r) => r.depth), [0, 1, 2])
  const rows2 = visibleRows(docOf([styled('根', 'ul'), styled('项', 'ul')]))
  assert.deepEqual(rows2.map((r) => r.listDepth), [0, 0], '根自己不算')
})

test('presentedHeadingLevelAt：H1 只属于聚焦根，正文从 H2 起；非聚焦面顶层标题也封顶 H2', () => {
  const root = styled('标题', 'h')
  const h = styled('第一节', 'h')
  const h2 = styled('小节', 'h')
  h.children = [h2]
  root.children = [h]
  const focused: Doc = { roots: [root], focusRootId: root.id }
  assert.equal(presentedHeadingOffsetOf(focused), 0, '聚焦根本身是标题 ⇒ 偏移 0')
  assert.equal(presentedHeadingLevelAt(focused, root.id), 1)
  assert.equal(presentedHeadingLevelAt(focused, h.id), 2, '正文第一个标题是 H2')
  assert.equal(presentedHeadingLevelAt(focused, h2.id), 3)
  root.content = []
  assert.equal(presentedHeadingLevelAt(focused, h.id), 2, '根清空正文不改变标题级别')

  const page = mkBlock('页', { props: { _aliases: ['页'], _lists: ['page'] } })
  const section = styled('节', 'h')
  const sub = styled('小节', 'h')
  section.children = [sub]
  page.children = [section]
  const pageDoc: Doc = { roots: [page], focusRootId: page.id }
  assert.equal(presentedHeadingOffsetOf(pageDoc), 1, '根不是标题 ⇒ 正文偏移 1')
  assert.equal(presentedHeadingLevelAt(pageDoc, page.id), 1, '聚焦根可成为这一屏的标题')
  assert.equal(presentedHeadingLevelAt(pageDoc, section.id), 2, '页内顶层标题是 H2')
  assert.equal(presentedHeadingLevelAt(pageDoc, sub.id), 3, '嵌套一级落 H3')

  const top = styled('顶层', 'h')
  const second = styled('二级', 'h')
  top.children = [second]
  const feed: Doc = { roots: [top, styled('另一根', 'h')] }
  assert.equal(presentedHeadingOffsetOf(feed), 1, '多根/嵌入面没有聚焦根 ⇒ 偏移 1')
  assert.equal(presentedHeadingLevelAt(feed, top.id), 2, '非聚焦面顶层标题封顶 H2')
  assert.equal(presentedHeadingLevelAt(feed, second.id), 3)

  const outer = styled('更外层标题', 'h')
  outer.children = [root]
  const nested: Doc = { roots: [outer], focusRootId: root.id }
  assert.equal(presentedHeadingLevelAt(nested, root.id), 1, '聚焦根从 H1 起')
  assert.equal(presentedHeadingLevelAt(nested, h.id), 2, '聚焦嵌套块时不数聚焦根之上的标题祖先')
})

test('unstyledDirectChildren：只收没有显式样式、且本来能排版的直接子块', () => {
  const plain = styled('大纲项', 'ul') // 无显式键
  const explicit = styled('已定', 'p')
  const special = mkBlock('', { props: { _type: 'core/code' } })
  const deleted = mkBlock('删了')
  deleted.props = { ...(deleted.props ?? {}), _deletedAt: 1 }
  const root = mkBlock('根')
  root.children = [plain, explicit, special, deleted]
  assert.deepEqual(unstyledDirectChildren(root).map((b) => b.id), [plain.id])
})

test('p 叶子闸：缩进到 p 下与拖进 p 都拒绝（core 判据）', () => {
  const p = styled('段落', 'p')
  const moved = mkBlock('待缩')
  const ul = styled('列表', 'ul')
  const doc = docOf([p, moved, ul])
  assert.equal(indentMove(doc, moved.id), null, 'p 下不能缩进')
  assert.ok(indentMove(doc, ul.id), 'ul 下照常可缩进')

  const target = styled('目标段', 'p')
  const dragged = mkBlock('被拖')
  const d2 = docOf([target, dragged])
  assert.equal(dropMove(d2, dragged.id, target.id, 'inside'), null)
})
