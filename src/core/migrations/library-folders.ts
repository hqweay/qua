/**
 * 资料库的「文件夹」→ 普通文档（一次性）。
 *
 * 旧形状有两处不同：文件夹是另一种块（露面 `folder`，没有正文）；位置表的 `parent` 指上级那一行，
 * 不是上级那一篇，所以一篇放在两处时下面的东西对不上。
 * 补出来的空段落用推算的 id：两台设备各升级一次，合起来仍是同一段。
 */
import { derivedId } from '../model/ids.ts'

export const folderBodyId = (folder: string): string => derivedId('library-body', folder)

interface OldEntry {
  id: string
  ref: string
  parent: string
}

/** 上级一行的 id → 那一行指的文档；已经是文档 id 的原样留着（再跑一遍不变） */
export function entryParentsToDocs<T extends OldEntry>(entries: readonly T[]): T[] {
  const refOf = new Map(entries.map((e) => [e.id, e.ref]))
  return entries.map((e) => (refOf.has(e.parent) ? { ...e, parent: refOf.get(e.parent)! } : e))
}

type Raw = Record<string, unknown>
const isRaw = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v)
const isOldEntry = (v: unknown): v is OldEntry & Raw => isRaw(v) && typeof v.id === 'string' && typeof v.ref === 'string' && typeof v.parent === 'string'

/** 浏览器端的整库字节：资料库的块都在第一层 */
export function foldersToDocsInBlocks(blocks: readonly unknown[], libraryRoot: string): unknown[] {
  return blocks.map((b) => {
    if (!isRaw(b) || !isRaw(b.props)) return b
    const props = b.props
    if (b.id === libraryRoot && Array.isArray(props._docTree)) {
      return { ...b, props: { ...props, _docTree: entryParentsToDocs(props._docTree.filter(isOldEntry)) } }
    }
    if (!Array.isArray(props._lists) || !props._lists.includes('folder') || typeof b.id !== 'string') return b
    const children = Array.isArray(b.children) ? b.children : []
    const body = { id: folderBodyId(b.id), content: [], children: [], created: b.created, modified: b.modified, props: { _style: 'p' } }
    return {
      ...b,
      children: children.length > 0 ? children : [body],
      props: { ...props, _lists: [...new Set(props._lists.map((x) => (x === 'folder' ? 'doc' : x)))], _docMode: true },
    }
  })
}
