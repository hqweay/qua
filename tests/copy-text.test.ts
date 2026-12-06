/**
 * 块复制的投影按块类型说话：正文、代码身体、露面指针各读各的。
 * 这些分叉一旦collapse回「正文即一切」，用户会看到代码丢身体、镜像复制空串。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CODE_TEXT_PROP,
  CODE_TYPE,
  EMBED_PROP,
  mkBlock,
  setBlockType,
  textRuns,
} from '../src/core/index.ts'
import { copySourceIdOf, outlineRootsOf } from '../src/view/editor/copy-text.ts'
import { markdownOutlineOfRoots } from '../src/core/index.ts'

const findOf = (blocks: readonly Block[]) => (id: string) => blocks.find((b) => b.id === id)

/** 一份块序列 → 大纲 Markdown（与产品路径同两步：挑根 → 序列化） */
const outlineOf = (
  ids: readonly string[],
  find: (id: string) => Block | undefined,
  parentOf: (id: string) => string | null | undefined,
): string => {
  const roots = outlineRootsOf(ids, find, parentOf)
  return roots.length === 0 ? '' : markdownOutlineOfRoots(roots, { find })
}


test('代码块复制得到标题与代码，不再二选一', () => {
  const b = mkBlock('代码题')
  setBlockType(b, CODE_TYPE)
  b.props = { ...b.props, [CODE_TEXT_PROP]: 'const x = 1' }
  assert.equal(outlineOf([b.id], findOf([b]), () => undefined), '- 代码题\n  ```\n  const x = 1\n  ```')
})

test('露面复制指向源 id，文本不冒充源正文', () => {
  const src = mkBlock('')
  src.content = textRuns('源标题')
  const host = mkBlock('')
  host.props = { ...host.props, [EMBED_PROP]: { block: src.id, view: '' } }
  const find = findOf([host, src])
  assert.equal(copySourceIdOf(host), src.id)
  assert.match(outlineOf([host.id], find, () => undefined), /\[源标题\]\(qua:\/\/block\//)
  assert.notEqual(outlineOf([host.id], find, () => undefined), '源标题')
})

test('普通块仍复制正文', () => {
  const b = mkBlock('')
  b.content = textRuns('一行字')
  assert.equal(outlineOf([b.id], findOf([b]), () => undefined), '- 一行字')
})

test('正文里的行内原子不会被复制丢掉：引用、链接、图片都在', () => {
  const target = mkBlock('同步')
  const host = mkBlock([
    { t: 'ref', id: 'run-1', to: target.id },
    ...textRuns('一下'),
  ])
  const find = findOf([host, target])
  assert.equal(outlineOf([host.id], find, () => undefined), '- 同步一下')

  // 链接与图片是同一条判据下的另外两种原子：复制读显示文本/文件名快照
  const mixed = mkBlock([
    ...textRuns('看图 '),
    { t: 'link', id: 'run-2', v: '文档', url: 'https://example.com' },
    ...textRuns(' '),
    { t: 'asset', id: 'run-3', asset: 'abc123', label: '截图.png' },
  ])
  assert.equal(
    outlineOf([mixed.id], findOf([mixed]), () => undefined),
    '- 看图 [文档](<https://example.com>) ![截图.png](qua-asset://abc123)',
  )
})

test('悬空引用回落到插入时的名字快照，不静默丢失', () => {
  const host = mkBlock([
    { t: 'ref', id: 'run-4', to: 'gone', label: '被删的页' },
    ...textRuns('一下'),
  ])
  assert.equal(outlineOf([host.id], findOf([host]), () => undefined), '- 被删的页一下')
})

/* ------------------------------------------------- 大纲 Markdown（多块） */

/**
 * 投影分两步：`outlineRootsOf` 挑最上层根，`markdownOutlineOfRoots` 序列化。
 * 序列化器是 core 里那个与「复制为 Markdown（大纲）」共用的，所以这里断言的是
 * 「复制出去是不是标准 Markdown」——bullet、缩进、代码围栏、镜像链接都在里面。
 */
const tree = (): { root: Block; find: (id: string) => Block | undefined; parentOf: (id: string) => string | null | undefined } => {
  const child = mkBlock('子块')
  const grand = mkBlock('孙块')
  child.children = [grand]
  const sibling = mkBlock('兄弟块')
  const root = mkBlock('父块')
  root.children = [child, sibling]
  const all = [root, child, grand, sibling]
  const byId = new Map(all.map((b) => [b.id, b]))
  const parent = new Map([
    [child.id, root.id],
    [grand.id, child.id],
    [sibling.id, root.id],
  ])
  return {
    root,
    find: (id) => byId.get(id),
    parentOf: (id) => parent.get(id),
  }
}

test('大纲复制是 Markdown：bullet ＋ 两格嵌套，子树随块', () => {
  const { root, find, parentOf } = tree()
  assert.equal(outlineOf([root.id], find, parentOf), '- 父块\n  - 子块\n    - 孙块\n  - 兄弟块')
})

test('同时选中父子只从最上层根展开一次，不重复抄子块', () => {
  const { root, find, parentOf } = tree()
  const childId = root.children[0]!.id
  assert.equal(outlineOf([root.id, childId], find, parentOf), '- 父块\n  - 子块\n    - 孙块\n  - 兄弟块')
})

test('多棵互不相连的选中各自成根，按传入顺序', () => {
  const { root, find, parentOf } = tree()
  const other = mkBlock('另一棵树')
  const withOther = (id: string) => (id === other.id ? other : find(id))
  assert.equal(outlineOf([other.id, root.id], withOther, parentOf), '- 另一棵树\n- 父块\n  - 子块\n    - 孙块\n  - 兄弟块')
})

test('祖先链成环时不死循环', () => {
  const a = mkBlock('A')
  const b = mkBlock('B')
  const ring = new Map([[a.id, b.id], [b.id, a.id]])
  const find = (id: string) => [a, b].find((x) => x.id === id)
  assert.equal(outlineOf([a.id], find, (id) => ring.get(id)), '- A')
})

test('空集合与不存在的 id 得到空串', () => {
  const { find, parentOf } = tree()
  assert.equal(outlineOf([], find, parentOf), '')
  assert.equal(outlineOf(['missing'], find, parentOf), '')
})

test('代码块带围栏、镜像给源链接：复制与导出用同一份序列化规则', () => {
  const code = mkBlock('示例')
  setBlockType(code, CODE_TYPE)
  code.props = { ...code.props, [CODE_TEXT_PROP]: 'const x = 1' }
  const source = mkBlock('源标题')
  const mirror = mkBlock('')
  mirror.props = { ...mirror.props, [EMBED_PROP]: { block: source.id, view: '' } }
  const find = (id: string) => [code, source, mirror].find((b) => b.id === id)
  const text = outlineOf([code.id, mirror.id], find, () => undefined)
  // 围栏缩在代码块自己的 bullet 下：这是列表里嵌代码块的标准写法
  assert.match(text, /- 示例\n  ```\n  const x = 1\n  ```/, `代码围栏应在：${JSON.stringify(text)}`)
  assert.match(text, /\[源标题\]\(qua:\/\/block\//, `镜像应给源链接：${JSON.stringify(text)}`)
})
