/**
 * 鼠标划选行内切片：模型切片（首元素/单原子/部分选区/跨块）与剪贴板载荷往返。
 * 目标身份、类型与混排顺序都在这里钉住；外部纯文本投影仍由 copyTextOf 负责。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCopyHtml, freshInlineLines, inlinePayloadFromHtml, mdFromHtml, refsFromHtml, tagPayloadFromHtml } from '../src/view/editor/clipboard-flavor.ts'
import { inlineSelectionSnapshot } from '../src/view/editor/clipboard-selection.ts'
import { mkBlock, type Block, type Doc, type Run } from '../src/core/index.ts'

const blocks = (): { source: Block; page: Block; tag: Block } => {
  const page = mkBlock('目标', { props: { _aliases: ['目标页'] } })
  const tag = mkBlock('标签', { props: { _aliases: ['标签名'], _lists: ['tag'] } })
  const source = mkBlock([
    { t: 'text', v: '前' },
    { id: 'r-page', t: 'ref', to: page.id, label: '旧页快照', anchor: '本处叫法' },
    { t: 'text', v: '中' },
    { id: 'r-tag', t: 'ref', to: tag.id, flavor: '#', label: '旧标签快照' },
    { t: 'text', v: '后' },
  ])
  return { source, page, tag }
}

const findOf = (all: readonly Block[]) => (id: string) => all.find((b) => b.id === id)

test('首元素就是原子：选区从原子开始仍保留类型、目标与后续混排', () => {
  const { source, page, tag } = blocks()
  const find = findOf([source, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 1, hBlock: source.id, hOff: 4,
  }, find)
  assert.ok(snap)
  assert.equal(snap.hasAtom, true)
  assert.deepEqual(snap.ids, [source.id])
  const line = snap.lines[0]!
  assert.deepEqual(line.map((r) => r.t), ['ref', 'text', 'ref'])
  assert.deepEqual(line.map((r) => (r.t === 'ref' ? r.to : r.t === 'text' ? r.v : '')), [page.id, '中', tag.id])
  assert.equal(line[0]!.t, 'ref')
  assert.equal((line[0] as Extract<Run, { t: 'ref' }>).flavor, undefined, '普通块引用不是标签口味')
  assert.equal((line[2] as Extract<Run, { t: 'ref' }>).flavor, '#', '行内标签的 # 口味要保留')
  assert.equal(snap.text, '本处叫法中#标签名', '外部纯文本投影仍按现解析名 + 标签 #')
})

test('单原子选区：只带一枚原子也能读出载荷，不误判为空选区', () => {
  const { source, page, tag } = blocks()
  const find = findOf([source, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 3, hBlock: source.id, hOff: 4,
  }, find)
  assert.ok(snap)
  assert.equal(snap.hasAtom, true)
  assert.equal(snap.lines.length, 1)
  assert.equal(snap.lines[0]!.length, 1)
  assert.equal(snap.lines[0]![0]!.t, 'ref')
  assert.equal((snap.lines[0]![0] as Extract<Run, { t: 'ref' }>).to, tag.id)
  assert.equal(snap.text, '#标签名')
})

test('部分选区：文本只取范围内切片、原子整枚带出，顺序与原混排一致', () => {
  const { source, page, tag } = blocks()
  const find = findOf([source, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 0, hBlock: source.id, hOff: 3,
  }, find)
  assert.ok(snap)
  const line = snap.lines[0]!
  assert.deepEqual(line.map((r) => (r.t === 'text' ? r.v : r.t)), ['前', 'ref', '中'])
  assert.equal((line[1] as Extract<Run, { t: 'ref' }>).to, page.id)
  assert.equal(line[0]!.t, 'text')
  assert.equal((line[0] as Extract<Run, { t: 'text' }>).v, '前')
  assert.equal((line[2] as Extract<Run, { t: 'text' }>).v, '中')
})

test('纯文字选区没有原子 ⇒ 快照 hasAtom=false（复制端应放行原生）', () => {
  const { source, page, tag } = blocks()
  const find = findOf([source, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 0, hBlock: source.id, hOff: 1,
  }, find)
  assert.ok(snap)
  assert.equal(snap.hasAtom, false)
  assert.equal(snap.lines[0]![0]!.t, 'text')
})

test('跨块选区：每块一段、按文档序排列，外部投影用换行连接', () => {
  const { source, page, tag } = blocks()
  const second = mkBlock([{ t: 'text', v: '乙' }])
  const find = findOf([source, second, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source, second] } satisfies Doc, {
    aBlock: source.id, aOff: 1, hBlock: second.id, hOff: 1,
  }, find)
  assert.ok(snap)
  assert.deepEqual(snap.ids, [source.id, second.id])
  assert.equal(snap.lines.length, 2)
  assert.equal(snap.lines[0]![0]!.t, 'ref')
  assert.equal(snap.lines[1]![0]!.t, 'text')
  assert.equal(snap.text, '本处叫法中#标签名后\n乙')
})

test('载荷经 HTML 注释往返：目标身份/口味/锚文本/顺序完整，且不被其它读口误认', () => {
  const { source, page, tag } = blocks()
  const find = findOf([source, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 1, hBlock: source.id, hOff: 4,
  }, find)
  assert.ok(snap)
  const html = buildCopyHtml(snap.text, { kind: 'inline', lines: snap.lines })
  const back = inlinePayloadFromHtml(html)
  assert.ok(back)
  assert.deepEqual(back.lines, snap.lines)
  assert.equal(refsFromHtml(html), null, '行内切片不能读成块引用/移动')
  assert.equal(tagPayloadFromHtml(html), null, '行内切片不能读成标签归属')
  assert.equal(mdFromHtml(html), null, '行内切片不能读成 Markdown 源')
})

test('显式 flavor:tag/obj 划选复制粘贴往返保留（执行前 id 换新、目标与旧 # 不串）', () => {
  const target = mkBlock('实例', { props: { _tags: ['parent'] } })
  const source = mkBlock([
    { id: 'r-explicit', t: 'ref', to: target.id, flavor: 'tag', label: '实例' },
    { t: 'text', v: ' ' },
    { id: 'r-history', t: 'ref', to: target.id, flavor: '#', label: '实例' },
    { t: 'text', v: ' ' },
    { id: 'r-capsule', t: 'ref', to: target.id, flavor: 'obj', label: '实例' },
  ])
  const find = findOf([source, target])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 0, hBlock: source.id, hOff: 5,
  }, find)
  assert.ok(snap)
  assert.equal(snap.text, '#实例 实例 实例', '显式 tag 带 #；历史 # 与显式 obj 指向实例都按胶囊无 #')
  const html = buildCopyHtml(snap.text, { kind: 'inline', lines: snap.lines })
  const back = inlinePayloadFromHtml(html)
  assert.ok(back)
  assert.deepEqual(back.lines[0]!.filter((r) => r.t === 'ref').map((r) => (r as Extract<Run, { t: 'ref' }>).flavor), ['tag', '#', 'obj'])
  const fresh = freshInlineLines(back.lines)
  assert.deepEqual(fresh[0]!.filter((r) => r.t === 'ref').map((r) => (r as Extract<Run, { t: 'ref' }>).flavor), ['tag', '#', 'obj'])
})

test('坏形状载荷退回 null（不写半截）：未知 run、空行集、畸形 marks/id', () => {
  const valid = buildCopyHtml('好', { kind: 'inline', lines: [[{ id: 'r1', t: 'ref', to: 't1' }]] })
  assert.ok(inlinePayloadFromHtml(valid))
  for (const lines of [
    [],
    [[]],
    [[{ id: 'r1', t: 'unknown' }]],
    [[{ id: 'bad id', t: 'ref', to: 't1' }]],
    [[{ t: 'text', v: 'x', marks: 'bold' }]],
    [[{ id: 'r1', t: 'ref', flavor: 'other' }]],
  ]) {
    const html = buildCopyHtml('x', { kind: 'inline', lines } as never)
    assert.equal(inlinePayloadFromHtml(html), null, JSON.stringify(lines))
  }
})

test('粘贴前原子换新 run id：目标身份/顺序/marks 不动，两处粘贴不会共用同一 run id', () => {
  const { source, page, tag } = blocks()
  const find = findOf([source, page, tag])
  const snap = inlineSelectionSnapshot({ roots: [source] } satisfies Doc, {
    aBlock: source.id, aOff: 1, hBlock: source.id, hOff: 4,
  }, find)
  assert.ok(snap)
  const a = freshInlineLines(snap.lines)
  const b = freshInlineLines(snap.lines)
  const atomIds = (lines: Run[][]) => lines.flat().filter((r) => r.t !== 'text').map((r) => r.id)
  assert.deepEqual(atomIds(a).length, 2)
  assert.ok(atomIds(a).every((id) => !atomIds(snap.lines).includes(id)), '粘贴后的原子 id 不能复用剪贴板里的旧 id')
  assert.ok(atomIds(a).every((id, i) => id !== atomIds(b)[i]), '两次粘贴各拿各的新 id')
  const refs = (lines: Run[][]) => lines.flat().filter((r): r is Extract<Run, { t: 'ref' }> => r.t === 'ref')
  assert.deepEqual(refs(a).map((r) => [r.to, r.flavor ?? null, r.anchor ?? null]), [
    [page.id, null, '本处叫法'],
    [tag.id, '#', null],
  ])
  assert.deepEqual(a.map((line) => line.map((r) => (r.t === 'text' ? r.v : r.t))), [['ref', '中', 'ref']])
})
