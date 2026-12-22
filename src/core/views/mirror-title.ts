/**
 * **自动镜像别名根行**：纯判据（无 DOM）——只认「有 `page` 或 `tag` 露面、非日记、有别名
 * 且未选显示文本」的源块。普通块、无别名块、`_display === 'text'` 都不进这条路。
 *
 * 标题编辑只改源主别名叶子（保留层级前缀，如 `A/B` 改 `C` 得 `A/C`），不碰源正文或宿主引用。
 * 同步编辑处数只用全库真值：整库模式或已命中的派生表缓存，且必须包含当前宿主；否则 `null`。
 */
import { DISPLAY_PROP, aliasesOf, hasList, primaryAliasOf, prop, type Block } from '../model/model.ts'
import { aliasLeaf } from '../identity/alias.ts'
import { isJournal } from '../identity/journal.ts'
import type { RelationEdge } from '../relations/relations.ts'
import { refSourcesOf } from './ref-sources.ts'

export function isAutoMirrorAliasRoot(target: Block | undefined): boolean {
  if (!target) return false
  if (isJournal(target)) return false
  if (!hasList(target, 'page') && !hasList(target, 'tag')) return false
  if (aliasesOf(target).length === 0) return false
  return prop<string>(target, DISPLAY_PROP) !== 'text'
}

export function mirrorTitleLeaf(target: Block): string {
  return aliasLeaf(primaryAliasOf(target))
}

/**
 * 把「用户编辑的叶子名」拼回完整主别名（保留层级前缀）。
 * 空或纯空白返回 `''`，由调用方回退并拒绝写入。
 */
export function mirrorRenamedPrimaryAlias(primary: string, nextLeaf: string): string {
  const leaf = nextLeaf.trim()
  if (leaf === '') return ''
  const raw = primary.trim()
  const at = raw.lastIndexOf('/')
  if (at < 0) return leaf
  return `${raw.slice(0, at + 1)}${leaf}`
}

/**
 * 同步编辑提示的真实处数（原页 1 + 全库引用/露面计数）。
 *
 * 未知（工作集未缓存全库边，或缓存尚未包含当前宿主）一律返回 `null`——
 * 绝不拿工作集子集或硬编码数字冒充。
 */
export function mirrorSyncEditCount(input: {
  known: boolean
  edges: readonly RelationEdge[]
  hostId: string
  targetId: string
}): number | null {
  if (!input.known || input.hostId === input.targetId) return null
  const hasHost = input.edges.some(
    (e) => e.from === input.hostId && e.to === input.targetId && (e.kind === 'inline' || e.kind === 'embed'),
  )
  if (!hasHost) return null
  const total = refSourcesOf(input.edges).total
  return total > 0 ? 1 + total : null
}
