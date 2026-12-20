/**
 * **可见行投影的失效边界**（`RowProjection` 的纯单测）。
 *
 * 这块逻辑原来住在编辑器里，只能靠探针间验；抽出来之后把四个失效轴逐条钉住：
 *   ① 内容（`revision`）**不**换行数组，只让筛选结果重算；
 *   ② 结构（`structureRevision`）换行集合；
 *   ③ 折叠态（`folded` 换对象）改变可见行但**不**改活块数；
 *   ④ 画不画身体（`withBody`）也参与失效；
 * 外加行索引/行位置/「编辑现场保护」/「传递型展开」四条读法。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, plainText, type Block, type Doc } from '../src/core/index.ts'
import { RowProjection, type RowFilter } from '../src/view/editor/row-projection.ts'

const mk = (id: string, text = '', children: Block[] = []): Block => {
  const b = mkBlock(text)
  b.id = id
  b.children = children
  return b
}

function harness(roots: Block[]) {
  let doc: Doc = { roots }
  let structureRevision = 0
  let revision = 0
  let propsRevision = 0
  let filter: RowFilter | null = null
  let focused = false
  let caret: string | null = null
  let pinned: ReadonlySet<string> = new Set()
  let withBody = false
  const probe = { rowsCalls: 0, rowsAllCalls: 0 }
  const projection = new RowProjection({
    doc: () => doc,
    revisions: () => ({ structureRevision, revision, propsRevision }),
    filter: () => filter,
    focused: () => focused,
    caret: () => caret,
    pinned: () => pinned,
    withBody: () => withBody,
    probe,
  })
  return {
    projection,
    probe,
    setDoc(next: Doc) {
      doc = next
    },
    currentDoc: () => doc,
    contentChanged() {
      revision++
    },
    structureChanged() {
      structureRevision++
    },
    propsChanged() {
      propsRevision++
    },
    setFilter(next: RowFilter | null) {
      filter = next
    },
    setFocused(next: boolean) {
      focused = next
    },
    setCaret(next: string | null) {
      caret = next
    },
    setPinned(next: readonly string[]) {
      pinned = new Set(next)
    },
    setWithBody(next: boolean) {
      withBody = next
    },
  }
}

test('① 内容改动不换行数组（行里是活引用），筛选结果才按 revision 重算', () => {
  const root = mk('p', '页面', [mk('c1', '普通'), mk('c2', '含 hit')])
  const h = harness([root])
  const before = h.projection.rows()
  assert.equal(before.length, 3)

  h.contentChanged()
  const after = h.projection.rows()
  assert.equal(after, before, '内容改动复用同一份行数组')
  assert.equal(h.projection.blockCount, 3)

  let calls = 0
  h.setFilter((b) => {
    calls++
    // 不命中给 neutral（当上下文候选），不是 drop——drop 是「连整棵子树排除」的语义
    return plainText(b.content).includes('hit') ? 'keep' : 'neutral'
  })
  const first = h.projection.rows()
  assert.deepEqual(first.map((r) => r.block.id), ['p', 'c2'], '命中行 + 祖先链上下文')
  const callsAfterFirst = calls
  assert.ok(callsAfterFirst > 0)

  assert.equal(h.projection.rows(), first, '无改动时筛选结果按代复用')
  assert.equal(calls, callsAfterFirst, '复用时不重新调判据')

  h.contentChanged()
  h.projection.rows()
  assert.ok(calls > callsAfterFirst, '内容改动让筛选重算')
})

test('② 结构修订换行集合；活块数跟着换代', () => {
  const root = mk('p', '页面', [mk('c1')])
  const h = harness([root])
  assert.equal(h.projection.rows().length, 2)
  assert.equal(h.projection.blockCount, 2)

  root.children.push(mk('c2'))
  h.structureChanged()
  const rows = h.projection.rows()
  assert.deepEqual(rows.map((r) => r.block.id), ['p', 'c1', 'c2'])
  assert.equal(h.projection.blockCount, 3)
})

test('③ 折叠态换对象：可见行减少，但活块数不变', () => {
  const root = mk('p', '页面', [mk('c1'), mk('c2')])
  const h = harness([root])
  assert.equal(h.projection.rows().length, 3)

  h.setDoc({ ...h.currentDoc(), folded: { p: true } })
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['p'], '折叠子树不产出可见行')
  assert.equal(h.projection.blockCount, 3, 'flatten 口径含折叠隐藏的块')

  h.setDoc({ ...h.currentDoc(), folded: {} })
  assert.equal(h.projection.rows().length, 3, '展开回来')
})

test('④ 画不画身体参与失效（同一份 Doc 换 withBody 也要重投影）', () => {
  const root = mk('p', '页面', [mk('c1')])
  const h = harness([root])
  const a = h.projection.rows()
  h.setWithBody(true)
  const b = h.projection.rows()
  assert.notEqual(b, a, 'withBody 变 ⇒ 投影换代')
})
test('⑤ 属性改动换行集合：给行内的块激活视图，子块行当场让位（不画两遍）', () => {
  const owner = mk('owner', '容器', [mk('c1'), mk('c2')])
  const h = harness([mk('p', '页面', [owner])])
  h.setWithBody(true)
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['p', 'owner', 'c1', 'c2'])

  // 写 _views/_activeView 是 prop op：只推 propsRevision，不推结构与内容修订号
  owner.props = { _views: [{ id: 'v1', kind: 'cards' }], _activeView: 'v1' }
  h.propsChanged()
  assert.equal(h.projection.rowOf('owner')?.hasChildren, false, 'rowOf 读换代后的行，不读上一代 rowIndex')
  assert.deepEqual(
    h.projection.rows().map((r) => r.block.id),
    ['p', 'owner'],
    '子块行让位给视图身体；刷新前后必须是同一批行',
  )
})

test('行索引/行位置/编辑现场保护：不是整页豁免，失焦后保护清空', () => {
  const root = mk('p', '页面', [mk('c1', '甲'), mk('c2', '乙'), mk('c3', '丙')])
  const h = harness([root])
  h.projection.rows()

  assert.equal(h.projection.rowOf('c2')?.depth, 1)
  assert.equal(h.projection.rowPosition('p'), 0)
  assert.equal(h.projection.rowPosition('c1'), 1)
  assert.equal(h.projection.rowPosition('nope'), undefined)

  // 筛选要藏掉三个孩子；编辑现场只保住光标链与工作集，不把整页放回来
  h.setFilter((b) => (b.id === 'p' ? 'keep' : 'drop'))
  h.setFocused(true)
  h.setCaret('c1')
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['p', 'c1'], '只保光标链，不展开整页')

  h.setPinned(['c2'])
  assert.deepEqual(
    h.projection.rows().map((r) => r.block.id),
    ['p', 'c1', 'c2'],
    '当前编辑会话动过的块也保，未参与编辑的 c3 仍被筛掉',
  )

  h.setFocused(false)
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['p'], '失焦后临时豁免全部收回')
})

test('传递型引用命中：临时展开折叠的根，整棵子树作为上下文；显式 drop 仍优先', () => {
  const target = mk('t', '目标')
  const child = mk('c', '子', [mk('s', '孙')])
  const hop = mk('hop', '')
  hop.content = [{ id: 'r1', t: 'ref', to: target.id }]
  hop.children = [child]
  const page = mk('p', '页', [hop])
  const h = harness([page])
  h.setDoc({ ...h.currentDoc(), folded: { hop: true } })

  // 没有展开规则：折叠的 hop 只画自己
  h.setFilter((b) => (b.id === 'hop' ? 'keep' : 'neutral'))
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['p', 'hop'])

  // 命中行是传递型引用 ⇒ 临时展开它，子树作为上下文出现
  h.setFilter({
    verdict: (b) => (b.id === 'hop' ? 'keep' : 'neutral'),
    expandRoots: (b) => b.id === 'hop',
  })
  assert.deepEqual(
    h.projection.rows().map((r) => r.block.id),
    ['p', 'hop', 'c', 's'],
    '折叠不看 doc.folded 之外的持久状态；过滤投影临时展开命中根',
  )
  assert.equal(h.projection.baselineCount(), 4, '结果计数的分母用同一份展开后的基线')

  // 子树里被显式排除的子块仍然不画（context 不覆盖 drop）
  h.setFilter({
    verdict: (b) => (b.id === 'hop' ? 'keep' : b.id === 'c' ? 'drop' : 'neutral'),
    expandRoots: (b) => b.id === 'hop',
  })
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['p', 'hop'])
})

test('关联型引用命中：不展开子块（扩展规则只认传递型）', () => {
  const target = mk('t', '目标')
  const child = mk('c', '子')
  const assoc = mk('assoc', '')
  assoc.content = [{ t: 'text', v: 'see ' }, { id: 'r2', t: 'ref', to: target.id }]
  assoc.children = [child]
  const page = mk('p', '页', [assoc])
  const h = harness([page])
  h.setFilter({
    verdict: (b) => (b.id === 'assoc' ? 'keep' : 'neutral'),
    expandRoots: (b) => b.id === 'assoc',
  })
  assert.deepEqual(
    h.projection.rows().map((r) => r.block.id),
    ['p', 'assoc'],
    '有关联字的引用不是传递型，子块不自动展开',
  )
})


test('返回的行数组只读复用：rowsAll 与 rows 同一代共享同一份原始数组', () => {
  const root = mk('p', '页面', [mk('c1')])
  const h = harness([root])
  const all = h.projection.rowsAll()
  const visible = h.projection.rows()
  assert.equal(visible, all, '无筛选时两者是同一份数组')
  assert.equal(h.probe.rowsAllCalls, 1)
  assert.equal(h.probe.rowsCalls, 1)
})

test('追加根的增量投影：新增行与全量重算逐项一致，旧行/位置/活块数一起长', () => {
  const first = mk('d1', '', [mk('c1', '甲'), mk('c2', '乙', [mk('g1', '孙')])])
  const second = mk('d2', '', [mk('c3', '丙')])
  const h = harness([first])
  const before = h.projection.rows()
  assert.equal(before.length, 4)
  assert.equal(h.projection.blockCount, 4)

  const prevDoc = h.currentDoc()
  const nextDoc: Doc = { roots: [first, second] }
  h.setDoc(nextDoc)
  const added = h.projection.appendRoots(prevDoc, nextDoc)
  assert.ok(added, '纯追加满足增量条件')
  assert.deepEqual(added.map((r) => r.block.id), ['d2', 'c3'], '只算新增根的可见行')
  assert.deepEqual(h.projection.rows().map((r) => r.block.id), ['d1', 'c1', 'c2', 'g1', 'd2', 'c3'], '与全量先序一致')
  assert.equal(h.projection.blockCount, 6)
  assert.equal(h.projection.rowPosition('c3'), 5)
  assert.equal(h.projection.rowOf('g1')?.depth, 2)

  // 反向验证：同一份新文档走全量投影，行 id/深度/序号逐项一致
  const fresh = harness([first, second])
  assert.deepEqual(
    h.projection.rows().map((r) => [r.block.id, r.depth, r.listNumber]),
    fresh.projection.rows().map((r) => [r.block.id, r.depth, r.listNumber]),
  )
  assert.equal(h.projection.blockCount, fresh.projection.blockCount)

  // 筛选在场 ⇒ 增量不猜，交给全量
  h.setFilter(() => 'keep')
  assert.equal(h.projection.appendRoots(nextDoc, { roots: [first, second, mk('d3')] }), null)
})
