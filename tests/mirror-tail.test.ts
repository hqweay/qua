/**
 * 镜像尾部输入与宿主隔离折叠态：无标签/键盘 → 路径、不改源正文、粘贴/IME 文本规整、
 * 多处摆放/侧槽快照互不串且重读不重置。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  appendMirrorTailContent,
  appendMirrorTailRuns,
  prependMirrorHeadContent,
  applyFoldDeltaToSnapshot,
  cloneFoldSnapshot,
  diffFoldSnapshots,
  inheritedMirrorFolded,
  mirrorFoldMarker,
  mirrorFoldPrefix,
  mirrorSubtreeIds,
  mirrorTailArrowShouldEnter,
  mirrorTailMouseShouldLand,
  mirrorTailPasteText,
  mirrorTailTagQuery,
  readMirrorFolded,
  sourceFoldedForMirror,
  withMirrorFolded,
  type Block,
  type FoldSnapshot,
  type FoldState,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { normalizePrefs } from '../src/core/storage/prefs.ts'

const mk = (id: string, content: Block['content'], children: Block[] = []): Block => ({
  id,
  content,
  children,
  created: 1000,
  modified: 1000,
})
const ref = (to: string) => ({ id: `r-${to}`, t: 'ref' as const, to })
const isMirror = (b: Block): boolean => b.content.length === 1 && b.content[0]?.t === 'ref' && b.content[0].to === 't'

test('引用前输入/粘贴/IME 文本：只前置宿主内容，源内容不变；删回单引用恢复镜像', () => {
  const host = mk('h', [ref('t')])
  const hostBefore = host.content.map((r) => ({ ...r }))
  const typed = prependMirrorHeadContent(host.content, '一')
  assert.equal(typed[0]?.t, 'text')
  assert.equal(typed[0]?.t === 'text' ? typed[0].v : '', '一')
  assert.equal(typed[1]?.t, 'ref', '宿主原引用在后')
  assert.equal(isMirror({ ...host, content: typed }), false)
  assert.deepEqual(host.content, hostBefore, '前置纯函数不改入参')
  assert.deepEqual(prependMirrorHeadContent([ref('t')], ''), [ref('t')], '空串不改内容')
  assert.equal(isMirror({ ...host, content: [ref('t')] }), true, '删回单枚引用恢复镜像资格')
})

test('引用后输入/粘贴/IME 文本：只追宿主内容，源内容不变；删回单引用恢复镜像', () => {
  const source = mk('s', textRuns('源正文'))
  const sourceBefore = JSON.stringify(source)
  const host = mk('h', [ref('t')])
  const hostBefore = host.content.map((r) => ({ ...r }))
  // 普通输入 / IME 终文走同一份追加：宿主内容变成引用+文本，源块一字未动
  const typed = appendMirrorTailContent(host.content, '123')
  assert.equal(isMirror({ ...host, content: typed }), false)
  assert.equal(typed[0]?.t, 'ref')
  assert.equal(typed[1]?.t === 'text' ? typed[1].v : '', '123')
  assert.deepEqual(host.content, hostBefore, '追加纯函数不改入参（宿主内容由事务写）')
  assert.equal(JSON.stringify(source), sourceBefore, '绝不修改源正文')
  // 粘贴把换行折成空格，其余字保留；只追加在宿主
  assert.equal(mirrorTailPasteText('第一行\r\n第二行\n第三行'), '第一行 第二行 第三行')
  const pasted = appendMirrorTailContent(host.content, mirrorTailPasteText('粘贴\n文本'))
  const tail = pasted[1]
  assert.equal(tail?.t === 'text' ? tail.v : '', '粘贴 文本')
  // 删掉附文（回到单枚普通引用）恢复镜像资格
  assert.equal(isMirror({ ...host, content: [ref('t')] }), true)
})

test('镜像尾部 `#`/`##` 触发：与正文同语法，取消/未选不写任何内容（不残留）', () => {
  assert.deepEqual(mirrorTailTagQuery('#'), { query: '', instanceOnly: false })
  assert.deepEqual(mirrorTailTagQuery('##'), { query: '', instanceOnly: true })
  assert.deepEqual(mirrorTailTagQuery('#Brain'), { query: 'Brain', instanceOnly: false })
  assert.deepEqual(mirrorTailTagQuery('##看番'), { query: '看番', instanceOnly: true })
  assert.equal(mirrorTailTagQuery('###'), null, '### 留给 Markdown，不切成员模式')
  assert.equal(mirrorTailTagQuery('#Brain,'), null, '标点结束查询')
  assert.equal(mirrorTailTagQuery('普通文字'), null)
  // 标签/行内落源块与宿主是另一条命令；这里只钉输入路由：`#` 不走宿主文本追加
  const host = mk('h', [ref('t')])
  assert.deepEqual(appendMirrorTailContent(host.content, ''), [ref('t')], '取消不产生附文')
})

test('镜像尾部行内引用追加在宿主引用之后：退回普通引用，撤销回单引用恢复镜像', () => {
  const host = mk('h', [ref('t')])
  assert.equal(isMirror(host), true)
  const linked = { ...host, content: appendMirrorTailRuns(host.content, [{ id: 'a1', t: 'ref' as const, to: 'g1', flavor: 'tag' as const, label: '标签' }]) }
  assert.equal(isMirror(linked), false, '多了一枚行内引用就不再是镜像')
  assert.equal(linked.content[0]?.t, 'ref', '宿主原引用在首位')
  assert.equal(linked.content[1]?.t === 'ref' ? linked.content[1].flavor : '', 'tag')
  const capsule = { ...host, content: appendMirrorTailRuns(host.content, [{ id: 'a2', t: 'ref' as const, to: 'r1', flavor: 'obj' as const, label: '成员' }]) }
  assert.equal(isMirror(capsule), false, '## 实例胶囊同样退回普通引用')
  assert.equal(isMirror({ ...capsule, content: [ref('t')] }), true, '撤销删掉追加行内引用后恢复镜像')
})

test('键盘右移进尾部：无标签直接进；标签导航接管时不抢、退出后进；子块正文不抢', () => {
  const base = { key: 'ArrowRight', rootRow: true, txAtEnd: true, tagNavAfter: false }
  assert.equal(mirrorTailArrowShouldEnter(base), true, '无标签/无导航：正文末尾 → 进尾部')
  assert.equal(mirrorTailArrowShouldEnter({ ...base, rootRow: false }), false, '源正文子块不抢')
  assert.equal(mirrorTailArrowShouldEnter({ ...base, txAtEnd: false }), false, '源正文内部不抢')
  assert.equal(mirrorTailArrowShouldEnter({ ...base, tagNavAfter: true }), false, '标签导航选中时不抢')
  assert.equal(mirrorTailArrowShouldEnter({ ...base, shiftKey: true }), false)
  assert.equal(mirrorTailArrowShouldEnter({ ...base, composing: true }), false, 'IME 组合期不抢')
  assert.equal(mirrorTailArrowShouldEnter({ ...base, key: 'ArrowLeft' }), false)
})

test('鼠标落尾部：无标签根行空白可进；源正文/标签/子块行不抢', () => {
  assert.equal(mirrorTailMouseShouldLand({ rootRow: true, onInteractive: false }), true)
  assert.equal(mirrorTailMouseShouldLand({ rootRow: true, onInteractive: true }), false, '点源正文内部不改走宿主')
  assert.equal(mirrorTailMouseShouldLand({ rootRow: false, onInteractive: false }), false, '子块行不抢')
})

test('镜像折叠继承：首次只拷源对应子树（含子项）；无记录先继承、有记录用独立快照', () => {
  const target = mk('t', textRuns('目标'), [mk('c1', textRuns('子1')), mk('c2', textRuns('子2'))])
  const subtree = mirrorSubtreeIds(target)
  assert.deepEqual([...subtree].sort(), ['c1', 'c2', 't'])
  const sourceFold: FoldState = { t: true, c1: true, other: true }
  const host1 = 'mirror-host-1'
  const host2 = 'mirror-host-2'
  // 首次两处都继承源子树折叠位（含子项），不拷无关块
  assert.deepEqual(inheritedMirrorFolded(sourceFold, host1, subtree), { t: true, c1: true })
  assert.deepEqual(inheritedMirrorFolded(sourceFold, host2, subtree), { t: true, c1: true })
  // host1 独立折叠后：只有 host1 读自己的快照，host2 仍继承源；源位保持
  const with1 = withMirrorFolded(sourceFold, host1, { c2: true })
  assert.deepEqual(readMirrorFolded(with1, host1), { c2: true })
  assert.equal(readMirrorFolded(with1, host2), undefined)
  assert.deepEqual(inheritedMirrorFolded(with1, host2, subtree), { t: true, c1: true })
  assert.equal(with1.t, true, '源折叠位没被镜像快照清掉')
  // 两个宿主写同一张表互不串：空快照用标记位区分「独立展开」
  const with2 = withMirrorFolded(with1, host2, {})
  assert.deepEqual(readMirrorFolded(with2, host1), { c2: true })
  assert.deepEqual(readMirrorFolded(with2, host2), {})
  assert.equal(with2[mirrorFoldMarker(host1)], true)
  assert.equal(with2[mirrorFoldPrefix(host1) + 'c2'], true)
  assert.equal(sourceFoldedForMirror(with2, subtree).t, true)
})

test('侧槽多份摆放持久化：各自折叠快照互不串、重画/重读后不丢', () => {
  const host = 'h-mirror'
  const baseFold: FoldState = { target: true, child: true }
  const snapshotA: FoldSnapshot = { folded: { ...baseFold }, bodyFolded: {} }
  const snapshotB = cloneFoldSnapshot(snapshotA)
  // 用真实 delta 路径模拟窗口编辑器：只提交自己快照的差量
  const ownA: FoldState = { child: true, extra: true }
  const foldedHostA = withMirrorFolded({ ...baseFold }, host, ownA)
  const deltaA = diffFoldSnapshots(snapshotA, { folded: foldedHostA, bodyFolded: {} })
  const nextA = applyFoldDeltaToSnapshot(snapshotA, deltaA)
  const nextB = applyFoldDeltaToSnapshot(snapshotB, { folded: {}, bodyFolded: {} })
  // A 的快照含 hostA 前缀键，B 没有；A 源键仍在；B 保持原样
  assert.deepEqual(readMirrorFolded(nextA.folded, host), ownA)
  assert.equal(readMirrorFolded(nextB.folded, host), undefined)
  assert.equal(nextB.folded.target, true)
  assert.deepEqual(readMirrorFolded(nextA.folded, 'other-host'), undefined)
  // 模拟重画/重读：把保存的快照重新当作外层折叠表读回同一宿主独立态，不被源重置
  const rereadA = inheritedMirrorFolded(nextA.folded, host, new Set(['target', 'child', 'extra']))
  assert.deepEqual(rereadA, ownA)
  // 未独立记录的宿主（同一快照）仍继承源
  const inheritedB = inheritedMirrorFolded(nextA.folded, 'fresh-host', new Set(['target', 'child']))
  assert.deepEqual(inheritedB, { target: true, child: true })
})

test('侧槽 windowFolds 归一保留镜像前缀键与空快照标记（重开/重绘不重置）', () => {
  const host = 'h-fold'
  const key = `right:tab1:${host}`
  const folded: FoldState = { [mirrorFoldMarker(host)]: true, [`${mirrorFoldPrefix(host)}child`]: true }
  const prefs = normalizePrefs({ dock: { windowFolds: { [key]: { folded, bodyFolded: {} } } } } as never)
  const saved = prefs.dock.windowFolds[key]
  assert.ok(saved, '带宿主前缀折叠位的窗口快照不被当作空表丢掉')
  assert.equal(saved.folded[mirrorFoldMarker(host)], true)
  assert.equal(readMirrorFolded(saved.folded, host)?.child, true)
})

test('镜像首尾样式：真实可编辑首尾格 + 减少动效；镜像判据与首尾契约存在', () => {
  const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')
  assert.match(css, /\.blk \.blk-flow > \.mirror-head-slot\s*\{[^}]*display:\s*contents/)
  assert.match(css, /\.blk \.blk-flow \.mirror-head\s*\{[^}]*display:\s*inline-block/)
  assert.match(css, /\.blk \.blk-flow \.mirror-head:empty\s*\{[^}]*min-width:/)
  assert.match(css, /\.blk \.blk-flow \.mirror-tail\s*\{[^}]*display:\s*inline-block/)
  assert.match(css, /\.blk \.blk-flow \.mirror-tail:empty\s*\{[^}]*min-width:/)
})
