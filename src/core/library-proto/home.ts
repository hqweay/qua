/**
 * 资料库首页视图模型：目录树（笔记本 → 页面 → 子页）+ 所有页面块 → 首页投影。
 *
 * 规则（只读、纯函数）：
 *   · 目录树里带 `lfNotebook` 或带下级页面的顶层页＝笔记本；
 *   · 笔记本下面的页面/子页都是它的文档（`parentId` 记住子页归属）；
 *   · 没进目录树的页面（以及不带笔记本的顶层页）落进虚拟「未分组」，不改数据。
 */
import type { DocTree, DocTreeNode } from '../doctree/doc-tree.ts'
import { primaryAliasOf } from '../identity/alias.ts'
import { tagIdsOf } from '../identity/tags.ts'
import { hasList, prop, type Block } from '../model/model.ts'
import { LF_NOTEBOOK_PROP } from './longform.ts'

export const UNSORTED_NOTEBOOK_ID = 'unsorted'

export interface LibDocVM {
  id: string
  title: string
  notebookId: string
  /** 文档在目录树里的入口 id；虚拟未分组里的页面为 null */
  nodeId: string | null
  /** 上级文档（子页）的块 id；顶层为 null */
  parentId: string | null
  updatedAt: number
  subpages: number
  excerpt: string
  /** 页面上的标签 id（侧栏「标签」筛选共用） */
  tags: readonly string[]
}

export interface LibNotebookVM {
  id: string
  blockId: string | null
  nodeId: string | null
  name: string
  docIds: string[]
  virtual: boolean
}

export interface LibHomeVM {
  notebooks: LibNotebookVM[]
  docs: LibDocVM[]
  unsortedId: string | null
}

export interface ProjectHomeOpts {
  /** 读页面子块：取正文首几行做预览（页面卡/纸叠卡上的摘录） */
  childrenOf?: (id: string) => readonly Block[]
  /** 标签归属：默认读 `_tags` */
  tagsOf?: (b: Block) => readonly string[]
}

/** 页地址的显示叶子：`Houdini 学习/Pyro 参数` → `Pyro 参数`。 */
export function leafName(alias: string): string {
  const parts = alias.split('/')
  return parts[parts.length - 1] ?? alias
}

export function libDocTitle(b: Block): string {
  return leafName(primaryAliasOf(b))
}

const isLivePage = (b: Block | undefined): b is Block => b !== undefined && hasList(b, 'page')

const bodyText = (b: Block): string => b.content.map((r) => (r.t === 'text' ? r.v : '')).join('').trim()

/** 文档摘要：正文头两段非空文字优先，其次页面描述；压成一行、限 150 字。 */
function excerptOf(b: Block, childrenOf?: (id: string) => readonly Block[]): string {
  const parts: string[] = []
  if (childrenOf) {
    for (const kid of childrenOf(b.id)) {
      const meta = prop<{ k?: string }>(kid, 'lf')
      if (meta && meta.k === 'ref') continue
      const text = bodyText(kid)
      if (text !== '') parts.push(text)
      if (parts.length >= 2 || parts.join(' ').length >= 120) break
    }
  }
  let out = parts.join(' ')
  if (out === '') out = bodyText(b)
  if (out === leafName(primaryAliasOf(b))) out = ''
  return out.replace(/\s+/g, ' ').slice(0, 150)
}

export function projectLibraryHome(
  tree: DocTree,
  pages: readonly Block[],
  _get: (id: string) => Block | undefined,
  unsortedName: string,
  opts: ProjectHomeOpts = {},
): LibHomeVM {
  const notebooks: LibNotebookVM[] = []
  const docs: LibDocVM[] = []
  const placed = new Set<string>()
  const tagsOf = opts.tagsOf ?? tagIdsOf

  const mkDoc = (node: DocTreeNode, notebookId: string, parentId: string | null): LibDocVM | null => {
    const b = node.block
    if (!isLivePage(b) || placed.has(b.id)) return null
    placed.add(b.id)
    const kidPages = node.kids.filter((k) => isLivePage(k.block)).length
    return {
      id: b.id,
      title: libDocTitle(b),
      notebookId,
      nodeId: node.id,
      parentId,
      updatedAt: b.modified ?? b.created ?? 0,
      subpages: kidPages,
      excerpt: excerptOf(b, opts.childrenOf),
      tags: [...tagsOf(b)],
    }
  }

  const collectDocs = (nodes: readonly DocTreeNode[], notebookId: string, parentId: string | null, out: string[]): void => {
    for (const n of nodes) {
      const doc = mkDoc(n, notebookId, parentId)
      if (!doc) continue
      docs.push(doc)
      out.push(doc.id)
      collectDocs(n.kids, notebookId, doc.id, out)
    }
  }

  for (const root of tree.roots) {
    const b = root.block
    if (!isLivePage(b)) continue
    const liveKids = root.kids.filter((k) => isLivePage(k.block))
    const explicitNotebook = prop(b, LF_NOTEBOOK_PROP) === true
    if (explicitNotebook || liveKids.length > 0) {
      placed.add(b.id)
      const docIds: string[] = []
      const id = `nb:${b.id}`
      collectDocs(root.kids, id, null, docIds)
      notebooks.push({ id, blockId: b.id, nodeId: root.id, name: libDocTitle(b), docIds, virtual: false })
    } else {
      const doc = mkDoc(root, UNSORTED_NOTEBOOK_ID, null)
      if (doc) docs.push(doc)
    }
  }

  for (const b of pages) {
    if (!isLivePage(b) || placed.has(b.id)) continue
    placed.add(b.id)
    docs.push({
      id: b.id,
      title: libDocTitle(b),
      notebookId: UNSORTED_NOTEBOOK_ID,
      nodeId: null,
      parentId: null,
      updatedAt: b.modified ?? b.created ?? 0,
      subpages: 0,
      excerpt: excerptOf(b, opts.childrenOf),
      tags: [...tagsOf(b)],
    })
  }

  const unsorted = docs.filter((d) => d.notebookId === UNSORTED_NOTEBOOK_ID).sort((a, b) => b.updatedAt - a.updatedAt)
  let unsortedId: string | null = null
  if (unsorted.length > 0) {
    unsortedId = UNSORTED_NOTEBOOK_ID
    notebooks.push({
      id: UNSORTED_NOTEBOOK_ID,
      blockId: null,
      nodeId: null,
      name: unsortedName,
      docIds: unsorted.map((d) => d.id),
      virtual: true,
    })
  }
  return { notebooks, docs, unsortedId }
}
