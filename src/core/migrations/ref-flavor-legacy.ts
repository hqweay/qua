/**
 * 历史 `flavor:'#'` 的一次性合并（唯一落点）。
 *
 * 当前模型只认 `tag`/`obj`；旧数据里的 `#` 只在升级迁移里被读一次、改写成显式风味。
 * 正式版删迁移步时删除本文件（连同 `migrations/workspace.ts` 与 `electron/library/migrations.ts` 的 v31）。
 */
export const LEGACY_REF_FLAVOR = '#' as const

/**
 * 把内容里历史 `flavor:'#'` 改写成显式风味。
 *
 * 目标是标签类或普通/缺失目标 ⇒ `tag`（保住 `#名` 呈现）；目标是实例（有归属）⇒ `obj`。
 * 工作区与桌面库的升级迁移共用这一份规则。
 */
export function mergeLegacyRefFlavor(
  content: unknown,
  targetKindOf: (id: string) => 'tag' | 'obj' | 'page' | undefined,
): unknown {
  if (!Array.isArray(content)) return content
  let changed = false
  const out = content.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const run = item as Record<string, unknown>
    if (run.t !== 'ref' || run.flavor !== LEGACY_REF_FLAVOR) return item
    const to = typeof run.to === 'string' ? run.to : ''
    changed = true
    return { ...run, flavor: targetKindOf(to) === 'obj' ? 'obj' : 'tag' }
  })
  return changed ? out : content
}
