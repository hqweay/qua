/** 旧资料库的笔记本搬进新资料库：身份、目录与排版都换成现在的形状。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLibraryTree, codeTextOf, blockTypeOf, isLibraryDoc, isLibraryFolder, libraryTitleOf, listsOf, mkBlock, mkPageBlock, styleOf, type Block, type DocTreeEntry,
} from '../../src/core/index.ts'
import { isLegacyNotebook, legacyKindInto, legacyPageInto, planLegacyHeadings, planLegacyLibrary } from '../../src/core/migrations/library-notebooks.ts'

const lf = (text: string, meta: Record<string, unknown>): Block => mkBlock(text, { props: { lf: meta } })

function old() {
  const nb = mkPageBlock('Houdini')
  nb.props = { ...nb.props, lfNotebook: true, _icon: 'lucide:notebook' }
  const map = mkPageBlock('Houdini/学习地图')
  const pyro = mkPageBlock('Houdini/学习地图/Pyro')
  const plain = mkPageBlock('每周复盘')
  // 旧版把叶子名写在正文里，地址带着上级
  for (const [b, leaf] of [[nb, 'Houdini'], [map, '学习地图'], [pyro, 'Pyro']] as const) b.content = mkBlock(leaf).content
  const outline: DocTreeEntry[] = [
    { id: 'a', ref: nb.id, parent: '', ord: 'a0' },
    { id: 'b', ref: map.id, parent: 'a', ord: 'a0' },
    { id: 'c', ref: pyro.id, parent: 'b', ord: 'a0' },
    { id: 'd', ref: plain.id, parent: '', ord: 'a1' },
  ]
  const blocks = new Map([nb, map, pyro, plain].map((b) => [b.id, b]))
  return { nb, map, pyro, plain, outline, blocks }
}

test('笔记本变文件夹、文档变文档；有下级的文档装进同名文件夹；别的大纲目录不动', () => {
  const { nb, map, pyro, plain, outline, blocks } = old()
  assert.ok(isLegacyNotebook(nb) && !isLegacyNotebook(plain))
  const plan = planLegacyLibrary({ notebooks: [nb], outline, library: [], get: (id) => blocks.get(id), titleOf: () => '学习地图' })
  assert.deepEqual([plan.folders, plan.docs, plan.outline.map((e) => e.ref)], [[nb.id], [map.id, pyro.id], [plain.id]])
  for (const f of plan.extraFolders) blocks.set(f.id, f)
  legacyPageInto(nb, 'folder', 'Houdini')
  legacyPageInto(map, 'doc', '学习地图')
  legacyPageInto(pyro, 'doc', 'Pyro')
  assert.ok(isLibraryFolder(nb) && isLibraryDoc(map) && libraryTitleOf(pyro) === 'Pyro')
  assert.deepEqual([listsOf(map), map.props?._aliases, nb.props?.lfNotebook, nb.props?._icon], [['doc'], undefined, undefined, undefined])
  const tree = buildLibraryTree(plan.library, (id) => blocks.get(id))
  const inner = tree.roots[0]!.kids[0]!
  assert.deepEqual([tree.roots.map((n) => n.ref), inner.ref, inner.kids.map((n) => n.ref)], [[nb.id], plan.extraFolders[0]!.id, [map.id, pyro.id]])
})

test('旧笔记本下的标签不搬成文档；页兼标签时只换 page 露面', () => {
  const nb = mkPageBlock('Houdini')
  nb.props = { ...nb.props, lfNotebook: true }
  const doc = mkPageBlock('Houdini/文档')
  doc.content = mkBlock('文档').content
  const tag = mkBlock('标签', { props: { _lists: ['tag'] } })
  const both = mkPageBlock('双身份')
  both.props = { ...both.props, _lists: ['page', 'tag'] }
  const blocks = new Map([nb, doc, tag, both].map((b) => [b.id, b]))
  const outline: DocTreeEntry[] = [
    { id: 'a', ref: nb.id, parent: '', ord: 'a0' },
    { id: 'b', ref: doc.id, parent: 'a', ord: 'a0' },
    { id: 'c', ref: tag.id, parent: 'a', ord: 'a1' },
  ]
  const plan = planLegacyLibrary({ notebooks: [nb], outline, library: [], get: (id) => blocks.get(id), titleOf: () => '文档' })
  assert.deepEqual([plan.folders, plan.docs], [[nb.id], [doc.id]])
  assert.deepEqual(plan.outline.map((e) => e.ref), [tag.id])
  assert.equal(plan.library.some((e) => e.ref === tag.id), false)
  legacyPageInto(both, 'doc', '双身份')
  assert.deepEqual(listsOf(both), ['tag', 'doc'])
})

test('旧长文标题按 h1/h2/h3 搬成嵌套，段落跟着最近的标题', () => {
  const doc = mkPageBlock('长文')
  const h1 = lf('一级', { k: 'h1' })
  const p1 = lf('正文一', { k: 'p' })
  const h2 = lf('二级', { k: 'h2' })
  const p2 = lf('正文二', { k: 'p' })
  const h3 = lf('三级', { k: 'h3' })
  const p3 = lf('正文三', { k: 'p' })
  const h1b = lf('又一个一级', { k: 'h1' })
  const moves = planLegacyHeadings(doc.id, [h1, p1, h2, p2, h3, p3, h1b])
  assert.deepEqual(moves, [
    { id: p1.id, parent: h1.id, index: 0 },
    { id: h2.id, parent: h1.id, index: 1 },
    { id: p2.id, parent: h2.id, index: 0 },
    { id: h3.id, parent: h2.id, index: 1 },
    { id: p3.id, parent: h3.id, index: 0 },
  ])
})

test('旧排版种类换成真实的样式与类型，字一个不丢', () => {
  const h = lf('标题', { k: 'h2' })
  const code = lf('a = 1', { k: 'code', lang: 'vex' })
  const quote = lf('一句话', { k: 'quote' })
  const ref = lf('', { k: 'ref', ref: 'x'.repeat(32) })
  const lost = lf('', { k: 'ref', ref: 'gone' })
  for (const b of [h, code, ref, lost]) assert.equal(legacyKindInto(b, (id) => id !== 'gone'), null)
  const inner = legacyKindInto(quote, () => true)
  assert.deepEqual([styleOf(h), blockTypeOf(code), codeTextOf(code), blockTypeOf(quote)], ['h', 'core/code', 'a = 1', 'core/quote'])
  assert.equal(inner?.content.map((r) => ('v' in r ? r.v : '')).join(''), '一句话')
  assert.deepEqual([ref.props?._embed, styleOf(lost)], [{ block: 'x'.repeat(32), view: '' }, 'p'])
  for (const b of [h, code, quote, ref, lost]) assert.equal(b.props?.lf, undefined)
})
