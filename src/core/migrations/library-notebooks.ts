/**
 * 旧资料库的笔记本 → 现在的资料库（用户点一下才搬，一步可撤销）。
 *
 * 旧版的笔记本与文档是大纲里的页：目录挂在 `_docTree`，排版种类记在子块的开放属性 `lf`。
 * 块 id 不变，别处对它们的引用照旧指得到。
 */
import { buildDocTree, type DocTreeEntry, type DocTreeNode } from '../doctree/doc-tree.ts'
import { uuidv7Hex } from '../model/ids.ts'
import { CODE_TEXT_PROP, DOC_MODE_PROP, LANG_PROP, LISTS_PROP, hasList, mkBlock, writeBlockContent, type Block } from '../model/model.ts'
import { plainText } from '../model/runs.ts'
import { applyStyle } from '../model/style.ts'
import { CODE_TYPE, QUOTE_TYPE, setBlockType } from '../model/types.ts'
import { TASK_STATUS_DONE_ID, TASK_STATUS_PROP_ID, TASK_STATUS_TODO_ID } from '../props/props.ts'
import { EMBED_PROP } from '../views/embed.ts'
import { buildLibraryTree, libraryRefusal, placeInLibrary, type LibraryTree } from '../library/library.ts'

const NOTEBOOK = 'lfNotebook'
const LF = 'lf'

export const isLegacyNotebook = (b: Block): boolean => hasList(b, 'page') && b.props?.[NOTEBOOK] === true

export interface LegacyPlan {
  /** 变成文档的旧页（笔记本也是：下面装着东西的文档） */
  docs: string[]
  /** 新资料库的位置表，与大纲目录剩下的入口表 */
  library: DocTreeEntry[]
  outline: DocTreeEntry[]
}

export function planLegacyLibrary(o: {
  notebooks: readonly Block[]
  outline: readonly DocTreeEntry[]
  library: readonly DocTreeEntry[]
  get: (id: string) => Block | undefined
}): LegacyPlan {
  const tree = buildDocTree(o.outline, { get: o.get, targets: () => [] })
  const plan: LegacyPlan = { docs: [], library: [...o.library], outline: [...o.outline] }
  const seen = new Set<string>()
  const gone = new Set<string>()
  // 搬完它们才算资料库的东西；算同级次序时先当成是
  const libraryTree = (): LibraryTree =>
    buildLibraryTree(plan.library, (id) => (seen.has(id) ? { ...o.get(id)!, props: { [LISTS_PROP]: ['doc'] } } : o.get(id)))
  const put = (ref: string, parent: string): void => {
    if (!seen.has(ref)) {
      seen.add(ref)
      plan.docs.push(ref)
    }
    // 旧目录里放了几处的，照样放几处；放进自己里面的、同一处重复的跳过
    if (libraryRefusal(libraryTree(), ref, parent) === null) plan.library = placeInLibrary(plan.library, libraryTree(), { id: uuidv7Hex(), ref }, { parent })
  }
  const visit = (nodes: readonly DocTreeNode[], parent: string): void => {
    for (const n of nodes) {
      // 目录里的标签不是旧资料库的文档：原样留在大纲，不能换成资料库条目
      if (n.block && !hasList(n.block, 'page')) continue
      gone.add(n.id)
      if (n.block) put(n.ref, parent)
      visit(n.kids, n.block ? n.ref : parent)
    }
  }
  for (const nb of o.notebooks) {
    if (seen.has(nb.id)) continue
    const node = tree.byRef.get(nb.id)?.[0]
    if (node) visit([node], '')
    else put(nb.id, '')
  }
  plan.outline = plan.outline.filter((e) => !gone.has(e.id))
  return plan
}

/** 旧页 → 文档：名字只住正文，不再占大纲的地址 */
export function legacyPageInto(b: Block, title: string): void {
  const { _aliases: _a, _display: _d, _icon: icon, [NOTEBOOK]: _n, [LISTS_PROP]: rawLists, ...rest } = b.props ?? {}
  if (plainText(b.content).trim() === '') writeBlockContent(b, mkBlock(title).content)
  const previous = Array.isArray(rawLists) ? rawLists.filter((x): x is string => typeof x === 'string') : []
  const lists = [...previous.filter((x) => x !== 'page' && x !== 'doc'), 'doc']
  b.props = {
    ...rest,
    ...(icon !== undefined && icon !== 'lucide:notebook' ? { _icon: icon } : {}),
    [LISTS_PROP]: lists,
    [DOC_MODE_PROP]: true,
  }
}

export interface LegacyHeadingMove {
  id: string
  parent: string
  index: number
}

/**
 * 旧长文的 h1/h2/h3 是平级兄弟；新模型按标题祖先推导级别，不搬成嵌套就会全落到同一级。
 * 返回需要移进前一个标题下的块（只移动会变父的，原顺序不变）。
 */
export function planLegacyHeadings(docId: string, children: readonly Block[]): LegacyHeadingMove[] {
  const stack: { id: string; level: number }[] = []
  const counts = new Map<string, number>()
  const moves: LegacyHeadingMove[] = []
  for (const b of children) {
    const raw = b.props?.[LF]
    const kind = raw && typeof raw === 'object' && 'k' in raw ? (raw as { k?: unknown }).k : undefined
    const level = kind === 'h1' ? 1 : kind === 'h2' ? 2 : kind === 'h3' ? 3 : 0
    if (level > 0) while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop()
    const parent = stack[stack.length - 1]?.id ?? docId
    if (parent !== docId) {
      if (!counts.has(parent)) counts.set(parent, children.find((c) => c.id === parent)?.children.length ?? 0)
      const index = counts.get(parent)!
      moves.push({ id: b.id, parent, index })
      counts.set(parent, index + 1)
    }
    if (level > 0) stack.push({ id: b.id, level })
  }
  return moves
}

export const hasLegacyKind = (b: Block): boolean => b.props?.[LF] !== undefined

/** 旧排版种类 → 真实的块样式与类型；返回要补插的子块（引述的正文住在子块里） */
export function legacyKindInto(b: Block, exists: (id: string) => boolean): Block | null {
  const meta = b.props?.[LF] as { k?: string; ref?: string; checked?: boolean; lang?: string } | undefined
  if (!meta) return null
  const { [LF]: _lf, ...rest } = b.props ?? {}
  b.props = rest
  switch (meta.k) {
    case 'h1': case 'h2': case 'h3':
      applyStyle(b, 'h')
      return null
    case 'ul': case 'ol':
      applyStyle(b, meta.k)
      return null
    case 'task':
      b.props = { ...b.props, [TASK_STATUS_PROP_ID]: meta.checked ? TASK_STATUS_DONE_ID : TASK_STATUS_TODO_ID }
      return null
    case 'code': {
      const text = plainText(b.content)
      setBlockType(b, CODE_TYPE)
      writeBlockContent(b, [])
      b.props = { ...b.props, [CODE_TEXT_PROP]: text, ...(meta.lang ? { [LANG_PROP]: meta.lang } : {}) }
      return null
    }
    case 'quote': {
      const inner = mkBlock('')
      writeBlockContent(inner, b.content)
      setBlockType(b, QUOTE_TYPE)
      writeBlockContent(b, [])
      return inner
    }
    case 'ref':
      if (meta.ref && exists(meta.ref)) b.props = { ...b.props, [EMBED_PROP]: { block: meta.ref, view: '' } }
      else applyStyle(b, 'p')
      return null
    default:
      applyStyle(b, 'p')
      return null
  }
}
