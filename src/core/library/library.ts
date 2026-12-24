/**
 * 资料库：和大纲同一个库、互不混入的一片文档。
 *
 * · 文档／文件夹是块，露面是 `doc`／`folder`（不戴 `page`）⇒ 大纲的页清单、候选与目录看不见它们；
 *   名字就是正文第一行，不进全局地址空间，两边可以重名。
 * · 目录是一张入口表，与大纲的「目录」同一种记录（`_docTree`：按记录同步、同级序是分数键），
 *   挂在自己的隐藏单例块上，两张表互不相干。
 */
import { DOC_TREE_PROP, buildDocTree, docTreeEntriesOf, walkDocTree, type DocTree, type DocTreeEntry, type DocTreeNode } from '../doctree/doc-tree.ts'
import { derivedId } from '../model/ids.ts'
import { DOC_MODE_PROP, LISTS_PROP, hasList, isDeleted, mkBlock, type Block } from '../model/model.ts'
import { plainText } from '../model/runs.ts'
import { applyStyle } from '../model/style.ts'
import { walkForest } from '../model/walk.ts'

/** 入口表的宿主，同时是「我的资料库」这一层自己 */
export const LIBRARY_ROOT_ID = derivedId('core', 'library-root')

export const isLibraryDoc = (b: Block | undefined): boolean => hasList(b, 'doc')
export const isLibraryFolder = (b: Block | undefined): boolean => b?.id === LIBRARY_ROOT_ID || hasList(b, 'folder')
export const isLibraryItem = (b: Block | undefined): boolean => isLibraryDoc(b) || hasList(b, 'folder')

export const libraryTitleOf = (b: Block | undefined): string => (b ? plainText(b.content).trim() : '')

export function mkLibraryDoc(title: string): Block {
  const first = mkBlock('')
  applyStyle(first, 'p')
  return { ...mkBlock(title), children: [first], props: { [LISTS_PROP]: ['doc'], [DOC_MODE_PROP]: true } }
}

export function mkLibraryFolder(title: string): Block {
  return { ...mkBlock(title), children: [], props: { [LISTS_PROP]: ['folder'] } }
}

export function mkLibraryRoot(now: number): Block {
  return { id: LIBRARY_ROOT_ID, content: [], children: [], created: now, modified: now, props: { [DOC_TREE_PROP]: [] } }
}

export function buildLibraryTree(entries: readonly DocTreeEntry[], get: (id: string) => Block | undefined): DocTree {
  return buildDocTree(liftOrphans(entries, get), { get, targets: () => [], isTarget: isLibraryItem })
}

/**
 * 上级文件夹没了（单独恢复了里面一篇、另一台设备删了它）⇒ 还活着的提到最近一层活着的文件夹，
 * 否则文档还在、却哪一页都找不到。只改读法不改记录：文件夹恢复后各回原位。
 */
function liftOrphans(entries: readonly DocTreeEntry[], get: (id: string) => Block | undefined): DocTreeEntry[] {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const alive = new Set(entries.filter((e) => isLibraryItem(get(e.ref))).map((e) => e.id))
  return entries.flatMap((e) => {
    if (!alive.has(e.id)) return []
    let parent = e.parent
    for (const seen = new Set<string>(); byId.has(parent) && !alive.has(parent) && !seen.has(parent); ) {
      seen.add(parent)
      parent = byId.get(parent)!.parent
    }
    return [parent === e.parent ? e : { ...e, parent }]
  })
}

/** `get` 要含软删：入口表的宿主就算进了回收站（另一端的旧版本删的），文档也得找得到 */
export const libraryEntriesOf = (get: (id: string) => Block | undefined): DocTreeEntry[] => docTreeEntriesOf(get(LIBRARY_ROOT_ID))

/** 一个文件夹里直接放着什么；`LIBRARY_ROOT_ID` ＝ 第一层；不在树上 ⇒ null */
export function libraryKidsOf(tree: DocTree, folderId: string): readonly DocTreeNode[] | null {
  return folderId === LIBRARY_ROOT_ID ? tree.roots : (tree.byRef.get(folderId)?.[0]?.kids ?? null)
}

/** 这几行连同下面所有还活着的块（删文件夹＝里面的一起进回收站） */
export function librarySubtreeRefs(nodes: readonly DocTreeNode[]): string[] {
  const out: string[] = []
  walkDocTree(nodes, (n) => void (n.block && out.push(n.ref)))
  return [...new Set(out)]
}

/** 卡片上的摘要：正文头几段有字的，压成几行 */
export function libraryExcerpt(doc: Block, max = 160): string {
  const parts: string[] = []
  let len = 0
  walkForest(doc.children, (b) => {
    if (len >= max || isDeleted(b)) return false
    const text = plainText(b.content).replace(/\s+/g, ' ').trim()
    if (text !== '') {
      parts.push(text)
      len += text.length
    }
  })
  return parts.join('\n').slice(0, max)
}
