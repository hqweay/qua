/**
 * 库字节（localStorage Workspace）的一次性形状迁移：旧版本 → 目标版本。
 *
 * v55 → v56：`RefRun` 新增互斥风味 `'tag'`；v56 → v57：新增 `'obj'`（均只抬版本）。
 * v57 → v58：历史 `flavor:'#'` 显式合并——标签类/普通目标 → `tag`，实例目标 → `obj`
 * （保住原屏幕呈现）；其余风味一个字节不动。v59 → v60：资料库的文件夹并进文档。正式版随迁移步整段删除。
 */
import { LIBRARY_ROOT_ID } from '../library/library.ts'
import { foldersToDocsInBlocks } from './library-folders.ts'
import { mergeLegacyRefFlavor } from './ref-flavor-legacy.ts'

type RawRecord = Record<string, unknown>

function asRecord(v: unknown): RawRecord | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as RawRecord) : null
}

/** 遍历未校验的旧林：只认 id + `_lists`/`_tags`，决定历史 `#` 合并成显式风味 */
function legacyTargetKinds(blocks: readonly unknown[]): Map<string, 'tag' | 'obj'> {
  const kinds = new Map<string, 'tag' | 'obj'>()
  const stack: unknown[] = [...blocks]
  while (stack.length > 0) {
    const b = asRecord(stack.pop())
    if (!b) continue
    if (Array.isArray(b.children)) for (const c of b.children) stack.push(c)
    if (typeof b.id !== 'string' || b.id === '') continue
    const props = asRecord(b.props)
    if (!props) continue
    const lists = props._lists
    if (Array.isArray(lists) && lists.includes('tag')) {
      kinds.set(b.id, 'tag')
      continue
    }
    const tags = props._tags
    if (Array.isArray(tags) && tags.length > 0) kinds.set(b.id, 'obj')
  }
  return kinds
}

function mergeLegacyBlocks(blocks: readonly unknown[], kinds: Map<string, 'tag' | 'obj'>): unknown[] {
  const rewrite = (node: unknown): unknown => {
    const b = asRecord(node)
    if (!b) return node
    const content = mergeLegacyRefFlavor(b.content, (id) => kinds.get(id))
    const children = Array.isArray(b.children) ? b.children.map((child) => rewrite(child)) : b.children
    if (content === b.content && children === b.children) return node
    return {
      ...b,
      ...(content !== b.content ? { content } : {}),
      ...(children !== b.children ? { children } : {}),
    }
  }
  return blocks.map((b) => rewrite(b))
}

export function migrateWorkspace(raw: unknown, target: number): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const ws = raw as Record<string, unknown>
  let cur = ws
  if (cur.version === 55 && target >= 56) cur = { ...cur, version: 56 }
  if (cur.version === 56 && target >= 57) cur = { ...cur, version: 57 }
  if (cur.version === 57 && target >= 58) {
    cur = Array.isArray(cur.blocks)
      ? { ...cur, version: 58, blocks: mergeLegacyBlocks(cur.blocks, legacyTargetKinds(cur.blocks)) }
      : { ...cur, version: 58 }
  }
  if (cur.version === 58 && target >= 59) cur = { ...cur, version: 59 }
  if (cur.version === 59 && target >= 60) {
    cur = { ...cur, version: 60, ...(Array.isArray(cur.blocks) ? { blocks: foldersToDocsInBlocks(cur.blocks, LIBRARY_ROOT_ID) } : {}) }
  }
  if (cur.version === 60 && target >= 61) cur = { ...cur, version: 61 }
  if (cur.version === 61 && target >= 62) cur = { ...cur, version: 62 }
  if (cur.version === 62 && target >= 63) cur = { ...cur, version: 63 }
  if (cur.version === 63 && target >= 64) cur = { ...cur, version: 64 }
  return cur === ws ? raw : cur
}
