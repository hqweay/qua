/** 资料库：独立身份与目录、落盘来回、和大纲互不可见。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LIBRARY_ROOT_ID,
  addDocTreeEntry,
  buildLibraryTree,
  derivedEntriesOf,
  docTreeRefusal,
  hasIdentity,
  identityTags,
  isLibraryDoc,
  isLibraryFolder,
  isRecordHost,
  libraryExcerpt,
  libraryKidsOf,
  librarySubtreeRefs,
  libraryTitleOf,
  listsOf,
  mkBlock,
  mkLibraryDoc,
  mkLibraryFolder,
  mkLibraryRoot,
  mkPageBlock,
  mountsAllowedFor,
  type Block,
  type DocTreeEntry,
} from '../src/core/index.ts'
import { blockMenuCtxOf } from '../src/core/identity/block-ctx.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { migrateWorkspace } from '../src/core/migrations/workspace.ts'
import { rowsToWorkspace, workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION, parseWorkspaceValue } from '../src/core/storage/shape.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { readIdentityRows } from '../src/kernel/library/reads.ts'

function sample(): { blocks: Block[]; doc: Block; folder: Block; get: (id: string) => Block | undefined; entries: DocTreeEntry[] } {
  const folder = mkLibraryFolder('读书笔记')
  const doc = mkLibraryDoc('每周复盘')
  doc.children = [mkBlock('第一段'), mkBlock(''), mkBlock('第二段')]
  const root = mkLibraryRoot(1)
  const all = new Map([folder, doc, root].map((b) => [b.id, b]))
  const get = (id: string): Block | undefined => all.get(id)
  let entries = addDocTreeEntry([], buildLibraryTree([], get), { id: 'e1', ref: folder.id }, { parent: '' })
  entries = addDocTreeEntry(entries, buildLibraryTree(entries, get), { id: 'e2', ref: doc.id }, { parent: 'e1' })
  root.props = { _docTree: entries }
  return { blocks: [mkPageBlock('每周复盘'), folder, doc, root], doc, folder, get, entries }
}

test('文档与文件夹有自己的身份：不是页、不进大纲的外观标记，也不会被当普通行摘掉', () => {
  const { doc, folder } = sample()
  assert.ok(isLibraryDoc(doc) && !isLibraryFolder(doc) && isLibraryFolder(folder))
  assert.deepEqual([listsOf(doc), listsOf(folder)], [['doc'], ['folder']])
  assert.deepEqual([identityTags(doc), identityTags(folder)], [[], []])
  assert.ok(hasIdentity(doc) && hasIdentity(folder))
  assert.ok(isRecordHost(mkLibraryRoot(1)), '目录宿主对大纲不可见')
  assert.equal(libraryTitleOf(doc), '每周复盘', '名字就是正文，和大纲里的页可以重名')
})

test('文档下面不挂大纲的反链面板；普通页照旧', () => {
  assert.equal(mountsAllowedFor([sample().doc]), false)
  const page = mkPageBlock('页')
  assert.equal(mountsAllowedFor([page]), true)
  assert.ok(derivedEntriesOf(page).length > 0)
})

test('目录：文件夹套文档，环被拒绝，删文件夹带走里面的', () => {
  const { entries, get, folder, doc } = sample()
  const tree = buildLibraryTree(entries, get)
  assert.deepEqual(libraryKidsOf(tree, LIBRARY_ROOT_ID)?.map((n) => n.ref), [folder.id])
  assert.deepEqual(libraryKidsOf(tree, folder.id)?.map((n) => n.ref), [doc.id])
  assert.equal(libraryKidsOf(tree, 'nope'), null)
  assert.deepEqual(docTreeRefusal(tree, folder.id, 'e2', 'e1'), { reason: 'cycle' })
  assert.deepEqual(librarySubtreeRefs(tree.roots), [folder.id, doc.id])
  assert.equal(libraryExcerpt(doc), '第一段\n第二段')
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

test('旧库（v58）无损抬到当前版本', () => {
  const ws = { version: 58, blocks: [mkPageBlock('旧页')], activeId: '', savedAt: 1 }
  const now = migrateWorkspace(structuredClone(ws), WORKSPACE_VERSION) as typeof ws
  assert.deepEqual(now, { ...ws, version: WORKSPACE_VERSION })
})

test('桌面库：存进去再读出来，启动时的身份清单里有文档、文件夹与目录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-library-docs-'))
  const opened = openSession(dir, { expectId: libraryId() })
  assert.equal(opened.status, 'ok')
  if (opened.status !== 'ok') return
  try {
    const { blocks, doc, folder, entries } = sample()
    saveContent(opened.session, workspaceToRowWrites({ version: WORKSPACE_VERSION, blocks, savedAt: 1, activeId: blocks[0]!.id }), { replace: true })
    const back = new Map(rowsToWorkspace(readIdentityRows(opened.session.db)).blocks.map((b) => [b.id, b]))
    assert.deepEqual([listsOf(back.get(doc.id)), listsOf(back.get(folder.id))], [['doc'], ['folder']])
    assert.deepEqual(back.get(LIBRARY_ROOT_ID)?.props?._docTree, entries)
  } finally {
    opened.session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('父文件夹没了、文档还在 ⇒ 提到最近一层活着的文件夹；记录不改，文件夹恢复后各回原位', () => {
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
