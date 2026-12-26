/** 资料库：独立身份与目录、落盘来回、和大纲互不可见。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LIBRARY_ROOT_ID,
  buildLibraryTree,
  derivedEntriesOf,
  hasIdentity,
  identityTags,
  isLibraryDoc,
  isRecordHost,
  libraryBelow,
  libraryExcerpt,
  libraryGoneWith,
  libraryKidsOf,
  libraryRefusal,
  libraryTitleOf,
  listsOf,
  mkBlock,
  mkLibraryDoc,
  mkLibraryRoot,
  mkPageBlock,
  mountsAllowedFor,
  moveInLibrary,
  placeInLibrary,
  takeFromLibrary,
  type Block,
  type DocTreeEntry,
  type LibraryNode,
  type LibraryTree,
} from '../src/core/index.ts'
import { docTreeEntriesOf } from '../src/core/doctree/doc-tree.ts'
import { blockMenuCtxOf } from '../src/core/identity/block-ctx.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { migrateWorkspace } from '../src/core/migrations/workspace.ts'
import { rowsToWorkspace, workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION, parseWorkspaceValue } from '../src/core/storage/shape.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { readIdentityRows } from '../src/kernel/library/reads.ts'

function sample(): { blocks: Block[]; doc: Block; folder: Block; get: (id: string) => Block | undefined; entries: DocTreeEntry[] } {
  const folder = mkLibraryDoc('读书笔记')
  const doc = mkLibraryDoc('每周复盘')
  doc.children = [mkBlock('第一段'), mkBlock(''), mkBlock('第二段')]
  const root = mkLibraryRoot(1)
  const all = new Map([folder, doc, root].map((b) => [b.id, b]))
  const get = (id: string): Block | undefined => all.get(id)
  let entries = placeInLibrary([], buildLibraryTree([], get), { id: 'e1', ref: folder.id }, { parent: '' })
  entries = placeInLibrary(entries, buildLibraryTree(entries, get), { id: 'e2', ref: doc.id }, { parent: folder.id })
  root.props = { _docTree: entries }
  return { blocks: [mkPageBlock('每周复盘'), folder, doc, root], doc, folder, get, entries }
}

/** 用名字搭一片资料库：`甲/乙` ＝ 乙放在甲下面。入口 id 就是写法本身（`/` 换成 `>`） */
function forest(...places: string[]) {
  const docs = new Map<string, Block>()
  for (const name of places.flatMap((p) => p.split('/'))) if (!docs.has(name)) docs.set(name, { ...mkLibraryDoc(name), id: name })
  const dead = new Set<string>()
  const get = (id: string): Block | undefined => (dead.has(id) ? undefined : docs.get(id))
  let entries: DocTreeEntry[] = places.map((p, i) => ({ id: p.replace('/', '>'), ref: p.split('/').at(-1)!, parent: p.split('/').at(-2) ?? '', ord: `a${i}` }))
  const tree = (): LibraryTree => buildLibraryTree(entries, get)
  const show = (nodes: readonly LibraryNode[] = tree().roots): string => nodes.map((n) => n.ref + (n.kids.length > 0 ? `(${show(n.kids)})` : '')).join(' ')
  return { dead, tree, show, edit: (f: (e: DocTreeEntry[], t: LibraryTree) => DocTreeEntry[]) => void (entries = f(entries, tree())), entries: () => entries }
}

test('文档有自己的身份：不是页、不进大纲的外观标记，也不会被当普通行摘掉；下面装了东西仍是同一种', () => {
  const { doc, folder } = sample()
  assert.ok(isLibraryDoc(doc) && isLibraryDoc(folder))
  assert.deepEqual([listsOf(doc), listsOf(folder)], [['doc'], ['doc']])
  assert.deepEqual([identityTags(doc), identityTags(folder)], [[], []])
  assert.ok(hasIdentity(doc) && hasIdentity(folder), '引用旧资产只剩引用时，有身份的块不能被摘掉')
  assert.ok(isRecordHost(mkLibraryRoot(1)), '目录宿主对大纲不可见')
  assert.equal(libraryTitleOf(doc), '每周复盘', '名字就是正文，和大纲里的页可以重名')
})

test('文档下面不挂大纲的反链面板；普通页照旧', () => {
  assert.equal(mountsAllowedFor([sample().doc]), false)
  const page = mkPageBlock('页')
  assert.equal(mountsAllowedFor([page]), true)
  assert.ok(derivedEntriesOf(page).length > 0)
})

test('目录：文档套文档，摘要念正文', () => {
  const { entries, get, folder, doc } = sample()
  const tree = buildLibraryTree(entries, get)
  assert.deepEqual(libraryKidsOf(tree, LIBRARY_ROOT_ID)?.map((n) => n.ref), [folder.id])
  assert.deepEqual(libraryKidsOf(tree, folder.id)?.map((n) => n.ref), [doc.id])
  assert.equal(libraryKidsOf(tree, 'nope'), null)
  assert.equal(libraryExcerpt(doc), '第一段\n第二段')
})

test('镜像：两处是同一篇，在哪一处往下加，两处都有', () => {
  const f = forest('读书', '读书/城市', '城市/威尼斯', '工作')
  f.edit((e, t) => placeInLibrary(e, t, { id: 'k', ref: '城市' }, { parent: '工作' }))
  assert.equal(f.show(), '读书(城市(威尼斯)) 工作(城市(威尼斯))')
  f.edit((e, t) => placeInLibrary(e, t, { id: 'n', ref: '威尼斯' }, { parent: '读书' }))
  assert.equal(f.tree().byRef.get('威尼斯')?.length, 2, '算的是放了几处，不是画了几行')
  const ids: string[] = []
  const walk = (nodes: readonly LibraryNode[]): void => nodes.forEach((n) => (ids.push(n.id), walk(n.kids)))
  walk(f.tree().roots)
  assert.equal(new Set(ids).size, ids.length, '画出来的每一行身份不同：展开一处不会连带另一处')
  for (const id of ids) assert.equal(f.tree().byId.get(id)?.id, id)
})

test('不能放进自己里面，隔几层、经过另一处也不行；同一处不放两次', () => {
  const f = forest('甲', '甲/乙', '乙/丙', '丁')
  f.edit((e, t) => placeInLibrary(e, t, { id: 'k', ref: '乙' }, { parent: '丁' }))
  assert.equal(libraryRefusal(f.tree(), '甲', '丙'), 'cycle')
  assert.equal(libraryRefusal(f.tree(), '丁', '丙'), 'cycle', '丁经过镜像的乙也装着丙')
  assert.equal(libraryRefusal(f.tree(), '甲', '甲'), 'cycle')
  assert.equal(libraryRefusal(f.tree(), '乙', '丁'), 'duplicate')
  assert.equal(libraryRefusal(f.tree(), '乙', '丁', 'k'), null, '在原处换次序不算重复')
  assert.equal(libraryRefusal(f.tree(), '丙', ''), null)
})

test('挪动只动这一处；移出只撤这一处；同级次序夹得进去', () => {
  const f = forest('甲', '乙', '丙', '甲/丁', '乙/丁')
  f.edit((e, t) => moveInLibrary(e, t, '甲>丁', { parent: '', near: { entry: '乙', place: 'before' } }))
  assert.equal(f.show(), '甲 丁 乙(丁) 丙')
  f.edit((e) => takeFromLibrary(e, '甲>丁'))
  assert.equal(f.show(), '甲 乙(丁) 丙')
  f.edit((e, t) => moveInLibrary(e, t, '丙', { parent: '', near: { entry: '甲', place: 'before' } }))
  assert.equal(f.show(), '丙 甲 乙(丁)')
})

test('删一篇：下面只放在这里的跟着走，别处还放着的留下', () => {
  const f = forest('甲', '甲/乙', '甲/丙', '丁', '丁/乙', '丙/戊')
  assert.deepEqual(libraryGoneWith(f.tree(), ['甲']).sort(), ['丙', '戊', '甲'].sort())
  assert.deepEqual([...libraryBelow(f.tree(), '甲')].sort(), ['丙', '乙', '戊'].sort())
  for (const id of ['甲', '丙', '戊']) f.dead.add(id)
  assert.equal(f.show(), '丁(乙)')
  f.dead.clear()
  assert.equal(f.show(), '甲(乙 丙(戊)) 丁(乙)', '恢复后各回原位')
})

test('两台设备各把一篇拖进另一篇：合起来是个环，也都还找得到，每台算出同一个答案', () => {
  const loop: DocTreeEntry[] = [
    { id: 'x', ref: '甲', parent: '乙', ord: 'a0' },
    { id: 'y', ref: '乙', parent: '甲', ord: 'a0' },
    { id: 'a', ref: '丙', parent: '甲', ord: 'a1' },
  ]
  const show = (entries: DocTreeEntry[]): string => {
    const f = forest('甲', '乙', '丙')
    f.edit(() => entries)
    return f.show()
  }
  assert.equal(show(loop), '甲(乙 丙)')
  assert.equal(show([...loop].reverse()), '甲(乙 丙)')
})

test('随便怎么放、删、合并：每一篇活着的都走得到，没有一行装着自己，也不会无限展开', () => {
  let seed = 7
  const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 300; round++) {
    const names = ['甲', '乙', '丙', '丁', '戊', '己']
    const f = forest(...names)
    f.edit(() => Array.from({ length: 4 + rnd(8) }, (_, i) => ({ id: `e${rnd(99)}-${i}`, ref: names[rnd(6)]!, parent: rnd(4) === 0 ? '' : names[rnd(6)]!, ord: `a${rnd(5)}` })))
    for (const n of names) if (rnd(5) === 0) f.dead.add(n)
    const seen = new Set<string>()
    const walk = (nodes: readonly LibraryNode[], above: readonly string[]): void => {
      for (const n of nodes) {
        assert.ok(!above.includes(n.ref) && !f.dead.has(n.ref), `第 ${round} 轮：${f.show()}`)
        seen.add(n.ref)
        walk(n.kids, [...above, n.ref])
      }
    }
    walk(f.tree().roots, [])
    const alive = new Set(f.entries().map((e) => e.ref).filter((r) => !f.dead.has(r)))
    assert.deepEqual([...seen].sort(), [...alive].sort(), `第 ${round} 轮：${JSON.stringify(f.entries())}`)
  }
})

test('几篇互相交错地放：行数会成倍涨，建树不许跟着涨', () => {
  const places = ['r0']
  for (let i = 1; i <= 24; i++) places.push(`r${i - 1}/a${i}`, `r${i - 1}/b${i}`, `a${i}/r${i}`, `b${i}/r${i}`)
  const t0 = performance.now()
  assert.equal(forest(...places).tree().byRef.get('r24')?.length, 2)
  assert.ok(performance.now() - t0 < 500)
})

test('大纲的页放不进资料库的目录', () => {
  const page = mkPageBlock('页')
  const tree = buildLibraryTree([{ id: 'x', ref: page.id, parent: '', ord: 'a0' }], (id) => (id === page.id ? page : undefined))
  assert.deepEqual(tree.roots, [])
})

test('落盘来回：没有地址的文档不算坏库（回归：重开后整库被判损坏）', () => {
  const { blocks } = sample()
  const ws = { version: WORKSPACE_VERSION, blocks, activeId: blocks[0]!.id, savedAt: 1 }
  assert.equal(parseWorkspaceValue(structuredClone(ws)).status, 'ok')
  const nameless = mkPageBlock('x')
  nameless.props = { _lists: ['page'] }
  assert.equal(parseWorkspaceValue({ ...ws, blocks: [nameless] }).status, 'corrupt', '大纲的页仍必须有地址')
})

test('旧库（v59）的文件夹并进文档：补一段空正文，位置表的上级改指文档；跑两遍还是一样', () => {
  const folder = { ...mkBlock('读书'), props: { _lists: ['folder'], _icon: 'lucide:book' } }
  const doc = mkLibraryDoc('城市')
  const root = { ...mkLibraryRoot(1), props: { _docTree: [{ id: 'e1', ref: folder.id, parent: '', ord: 'a0' }, { id: 'e2', ref: doc.id, parent: 'e1', ord: 'a0' }] } }
  const up = (v: unknown) => migrateWorkspace({ ...(v as object), version: 59 }, WORKSPACE_VERSION) as { version: number; blocks: Block[] }
  const now = up({ blocks: [folder, doc, root], activeId: '', savedAt: 1 })
  const [f, d, r] = now.blocks as [Block, Block, Block]
  assert.deepEqual([listsOf(f), f.props?._docMode, f.props?._icon, f.children.length, f.children[0]?.props], [['doc'], true, 'lucide:book', 1, { _style: 'p' }])
  assert.deepEqual(d, doc)
  assert.deepEqual(docTreeEntriesOf(r).map((e) => e.parent), ['', folder.id])
  assert.deepEqual(up(now), now)
  assert.equal(parseWorkspaceValue(now).status, 'ok')
})

test('旧库（v58）无损抬到当前版本', () => {
  const ws = { version: 58, blocks: [mkPageBlock('旧页')], activeId: '', savedAt: 1 }
  const now = migrateWorkspace(structuredClone(ws), WORKSPACE_VERSION) as typeof ws
  assert.deepEqual(now, { ...ws, version: WORKSPACE_VERSION })
})

test('桌面库：存进去再读出来，启动时的身份清单里有文档与目录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-library-docs-'))
  const opened = openSession(dir, { expectId: libraryId() })
  assert.equal(opened.status, 'ok')
  if (opened.status !== 'ok') return
  try {
    const { blocks, doc, folder, entries } = sample()
    saveContent(opened.session, workspaceToRowWrites({ version: WORKSPACE_VERSION, blocks, savedAt: 1, activeId: blocks[0]!.id }), { replace: true })
    const back = new Map(rowsToWorkspace(readIdentityRows(opened.session.db)).blocks.map((b) => [b.id, b]))
    assert.deepEqual([listsOf(back.get(doc.id)), listsOf(back.get(folder.id))], [['doc'], ['doc']])
    assert.deepEqual(back.get(LIBRARY_ROOT_ID)?.props?._docTree, entries)
  } finally {
    opened.session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('上级没了、文档还在 ⇒ 提到最近一层活着的；记录不改，上级恢复后各回原位', () => {
  const { entries, get, folder, doc } = sample()
  const without = (id: string) => (id === folder.id ? undefined : get(id))
  assert.deepEqual(buildLibraryTree(entries, without).roots.map((n) => n.ref), [doc.id])
  assert.deepEqual(buildLibraryTree(entries, get).byRef.get(folder.id)?.[0]?.kids.map((n) => n.ref), [doc.id])
})

test('块菜单：资料库的文档认得出自己，「标记为页／标签」据此不出现', () => {
  const { doc, folder } = sample()
  const inLibrary = (b: Block) => blockMenuCtxOf(b, [], { isDocRoot: true, isForestRoot: true }).blockInLibraryTree
  assert.deepEqual([inLibrary(doc), inLibrary(folder), inLibrary(mkPageBlock('页'))], [true, true, false])
  for (const command of ['core.block/as-page', 'core.block/as-tag']) {
    const row = BINDINGS.find((b) => 'command' in b && b.command === command && b.kind === 'menu')
    assert.match(String(row?.when), /!blockInLibraryTree/)
  }
})
